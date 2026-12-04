//! Compile validated JSON nodes and wires into integer indices for simulation.
//! Each node owns consecutive output slots. Inputs reference driver slots, and
//! the fan-out table maps each slot back to its destination nodes and pins.
mod edit;
mod feedback;
mod latch;
mod node;

use crate::arithmetic::{NumericType, ShiftType};
use crate::memory::{FlipFlopType, MemoryImage, Storage};
use crate::signal::Signal;
use latch::Latches;
use node::TransistorType;
pub(crate) use node::{ExtensionType, Kind, Node, WiringTiming};
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    ops::Range,
};

/// All destinations for consecutive output slots occupy one contiguous slice.
pub(crate) struct Fanout {
    offsets: Vec<usize>,
    pins: Vec<(usize, usize)>,
}

impl Fanout {
    fn new(slots: usize, wires: Vec<(usize, usize, usize)>) -> Self {
        let mut offsets = vec![0; slots + 1];
        for &(slot, _, _) in &wires {
            offsets[slot] += 1;
        }
        let mut end = 0;
        for offset in &mut offsets {
            end += *offset;
            *offset = end;
        }
        let mut pins = vec![(0, 0); wires.len()];
        // Fill backwards to preserve wire order within a slot. Each end then
        // points to the start of that slot, with the final offset as a sentinel.
        for (slot, target, pin) in wires.into_iter().rev() {
            offsets[slot] -= 1;
            pins[offsets[slot]] = (target, pin);
        }
        Self { offsets, pins }
    }

    pub(crate) fn for_slot(&self, slot: usize) -> &[(usize, usize)] {
        self.for_slots(slot..slot + 1)
    }

    fn for_slots(&self, slots: Range<usize>) -> &[(usize, usize)] {
        &self.pins[self.offsets[slots.start]..self.offsets[slots.end]]
    }
}

pub(crate) struct Circuit {
    pub(crate) nodes: Vec<Node>,
    pub(crate) by_id: HashMap<String, usize>,
    pub(crate) clocks: Vec<usize>,
    /// Destination (node, input pin) for each output pin.
    pub(crate) sinks: Fanout,
    pub(crate) owners: Vec<usize>,
    /// Members of the same feedback component share a representative node index.
    pub(crate) feedback: Vec<Option<usize>>,
    /// Feedback bits for each output slot of an adapter with mixed timing.
    mixed_wiring_masks: HashMap<usize, u128>,
    latches: Latches,
}

impl Circuit {
    pub(crate) fn input_setting(&self, id: &str, bits: &str) -> Result<(usize, Signal), String> {
        let &i = self
            .by_id
            .get(id)
            .ok_or_else(|| format!("Unknown input '{id}'"))?;
        let node = &self.nodes[i];
        if node.kind != Kind::Input {
            return Err(format!("'{id}' is not an input source"));
        }
        Ok((i, Signal::parse(bits, node.width)?))
    }

    pub(crate) fn parse(json: &str) -> Result<Self, String> {
        let spec: CircuitSpec = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let mut nodes = Vec::with_capacity(spec.nodes.len());
        let mut by_id = HashMap::with_capacity(spec.nodes.len());
        let mut clocks = Vec::new();
        let mut owners = Vec::new();
        // Store only connected driver pins on shared nets. The declared pin
        // count validates endpoints without requiring storage for floating pins.
        let mut net_drivers = HashMap::new();
        for (index, item) in spec.nodes.into_iter().enumerate() {
            if item.id.trim().is_empty() || by_id.insert(item.id.clone(), index).is_some() {
                return Err(format!("Empty or duplicate component ID '{}'", item.id));
            }

            let (mut node, input_count) = item.into_node(owners.len())?;
            if node.kind == Kind::ResolvedNet {
                net_drivers.insert(index, (input_count, BTreeMap::new()));
            } else {
                node.inputs = vec![None; input_count].into_boxed_slice();
            }
            if node.kind == Kind::Clock {
                clocks.push(index);
            }
            owners.resize(owners.len() + node.output_count(), index);
            nodes.push(node);
        }
        let mut wires = Vec::with_capacity(spec.wires.len().min(owners.len()));
        let mut linked_nets = false;
        for wire in spec.wires {
            let index = |id: &str| {
                by_id
                    .get(id)
                    .copied()
                    .ok_or_else(|| format!("Unknown component '{id}'"))
            };
            let driver = &nodes[index(&wire.from.node)?];
            if driver.kind.is_observer() || wire.from.pin >= driver.output_count() {
                return Err(format!(
                    "'{}' has no output pin {}",
                    driver.id, wire.from.pin
                ));
            }
            let slot = driver.first_output + wire.from.pin;
            let width = driver.output_pin_width(wire.from.pin);
            let driver_kind = driver.kind;
            let target = index(&wire.to.node)?;
            let sink = &mut nodes[target];
            if sink.kind == Kind::Probe {
                sink.width = width;
                sink.input_width = width;
            }
            let input_width = sink.input_pin_width(wire.to.pin);
            if width != input_width {
                return Err(format!(
                    "Cannot connect a {width}-bit output to a {input_width}-bit input"
                ));
            }
            let absent_pin = || format!("'{}' has no input pin {}", sink.id, wire.to.pin);
            let old = if let Some((count, pins)) = net_drivers.get_mut(&target) {
                linked_nets |= driver_kind == Kind::ResolvedNet;
                if wire.to.pin >= *count {
                    return Err(absent_pin());
                }
                pins.insert(wire.to.pin, slot)
            } else {
                sink.inputs
                    .get_mut(wire.to.pin)
                    .ok_or_else(absent_pin)?
                    .replace(slot)
            };
            if old.is_some() {
                return Err(format!(
                    "Input {} of '{}' already has a driver",
                    wire.to.pin, sink.id
                ));
            }
            wires.push((slot, target, wire.to.pin));
        }
        for (node, (_, drivers)) in net_drivers {
            nodes[node].inputs = drivers.into_values().map(Some).collect();
        }

        let mut circuit = Self {
            feedback: vec![None; nodes.len()],
            mixed_wiring_masks: HashMap::new(),
            latches: Latches::default(),
            nodes,
            by_id,
            clocks,
            sinks: Fanout::new(owners.len(), wires),
            owners,
        };
        if linked_nets {
            circuit.merge_driven_net_cycles();
        }
        circuit.index_feedback();
        Ok(circuit)
    }

    // Most live edits preserve node order. A removed or reordered node falls back
    // to the ID map so another node at the same position cannot inherit its state.
    pub(crate) fn index_with_hint(&self, id: &str, hint: usize) -> Option<usize> {
        if self.nodes.get(hint).is_some_and(|node| node.id == id) {
            Some(hint)
        } else {
            self.by_id.get(id).copied()
        }
    }
}

#[derive(Deserialize)]
struct CircuitSpec<'a> {
    #[serde(borrow)]
    nodes: Vec<NodeSpec<'a>>,
    #[serde(borrow)]
    wires: Vec<Wire<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeSpec<'a> {
    id: String,
    kind: Kind,
    width: u8,
    #[serde(default, deserialize_with = "present")]
    value: Option<String>,
    #[serde(default, deserialize_with = "present")]
    input_count: Option<usize>,
    #[serde(default, deserialize_with = "present")]
    input_width: Option<u8>,
    #[serde(default, deserialize_with = "present")]
    select_bits: Option<u8>,
    #[serde(default, deserialize_with = "present")]
    output_bits: Option<u8>,
    #[serde(default, deserialize_with = "present")]
    extension_type: Option<ExtensionType>,
    #[serde(default, deserialize_with = "present")]
    transistor_type: Option<TransistorType>,
    #[serde(default, deserialize_with = "present")]
    numeric_type: Option<NumericType>,
    #[serde(default, deserialize_with = "present")]
    shift_type: Option<ShiftType>,
    #[serde(default, deserialize_with = "present")]
    flip_flop_type: Option<FlipFlopType>,
    #[serde(default, deserialize_with = "present")]
    address_bits: Option<u8>,
    #[serde(borrow, default, deserialize_with = "present")]
    contents: Option<MemoryImage<'a>>,
}

// Missing settings take their defaults; an explicit null is invalid.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Pin<'a> {
    #[serde(borrow)]
    node: Cow<'a, str>,
    pin: usize,
}

#[derive(Deserialize)]
struct Wire<'a> {
    #[serde(borrow)]
    from: Pin<'a>,
    #[serde(borrow)]
    to: Pin<'a>,
}

impl NodeSpec<'_> {
    fn into_node(self, first_output: usize) -> Result<(Node, usize), String> {
        if !(1..=Signal::MAX_WIDTH).contains(&self.width)
            || (matches!(
                self.kind,
                Kind::Clock | Kind::Led | Kind::FlipFlop | Kind::Decoder
            ) && self.width != 1)
        {
            return Err(format!("Invalid pin width {} on '{}'", self.width, self.id));
        }
        if self.select_bits.is_some() && !self.kind.has_select_bits() {
            return Err(format!("Unexpected selectBits on '{}'", self.id));
        }
        if self.output_bits.is_some() && self.kind != Kind::BitSelector {
            return Err(format!(
                "Only a Bit Selector accepts outputBits on '{}'",
                self.id
            ));
        }
        let output_bits = self.output_bits.unwrap_or(1);
        if !(1..=Signal::MAX_WIDTH).contains(&output_bits) {
            return Err(format!(
                "Invalid output width {output_bits} on '{}'",
                self.id
            ));
        }
        let select_bits = if self.kind == Kind::BitSelector {
            let groups = self.width.div_ceil(output_bits);
            groups.next_power_of_two().ilog2().max(1) as u8
        } else {
            self.select_bits.unwrap_or(1)
        };
        if !(1..=7).contains(&select_bits) {
            return Err(format!("Select width must be 1–7 bits on '{}'", self.id));
        }
        if (self.input_width.is_some() || self.extension_type.is_some())
            && self.kind != Kind::BitExtender
        {
            return Err(format!(
                "Only a Bit Extender accepts inputWidth or extensionType on '{}'",
                self.id
            ));
        }
        if self.transistor_type.is_some() && self.kind != Kind::Transistor {
            return Err(format!(
                "Only a Transistor accepts transistorType on '{}'",
                self.id
            ));
        }
        if self.numeric_type.is_some() && self.kind != Kind::Comparator {
            return Err(format!(
                "Only a Comparator accepts numericType on '{}'",
                self.id
            ));
        }
        if self.shift_type.is_some() && self.kind != Kind::Shifter {
            return Err(format!("Only a Shifter accepts shiftType on '{}'", self.id));
        }
        if self.flip_flop_type.is_some() && self.kind != Kind::FlipFlop {
            return Err(format!(
                "Only a Flip-Flop accepts flipFlopType on '{}'",
                self.id
            ));
        }
        if (self.address_bits.is_some() || self.contents.is_some())
            && !matches!(self.kind, Kind::Ram | Kind::Rom)
        {
            return Err(format!(
                "Only RAM and ROM accept addressBits or contents on '{}'",
                self.id
            ));
        }
        let address_bits = self.address_bits.unwrap_or(8);
        if !(1..=24).contains(&address_bits) {
            return Err(format!(
                "Invalid address width {address_bits} on '{}'",
                self.id
            ));
        }
        let flip_flop_type = self.flip_flop_type.unwrap_or_default();
        let storage = Storage::new(self.kind, self.width, address_bits, self.contents)
            .map_err(|e| format!("{}: {e}", self.id))?;
        let input_width = match self.kind {
            Kind::Ram | Kind::Rom => address_bits,
            Kind::Decoder => select_bits,
            Kind::BitExtender => self.input_width.unwrap_or(8),
            Kind::Joiner => 1,
            _ => self.width,
        };
        if !(1..=Signal::MAX_WIDTH).contains(&input_width) {
            return Err(format!(
                "Invalid input width {input_width} on '{}'",
                self.id
            ));
        }
        let extension_type = self.extension_type.unwrap_or_default();
        let source = match self.kind {
            Kind::Input => match self.value {
                Some(bits) => {
                    Signal::parse(&bits, self.width).map_err(|e| format!("{}: {e}", self.id))?
                }
                None => Signal::zero(self.width),
            },
            Kind::Clock => Signal::ZERO,
            _ => Signal::X,
        };
        let inputs = self
            .kind
            .input_count(
                self.width,
                self.input_count,
                extension_type,
                flip_flop_type,
                select_bits,
            )
            .map_err(|e| format!("{}: {e}", self.id))?;
        let node = Node {
            id: self.id,
            kind: self.kind,
            wiring_timing: if self.kind.is_wiring() {
                WiringTiming::Immediate
            } else {
                WiringTiming::Timed
            },
            width: if self.kind == Kind::BitSelector {
                output_bits
            } else {
                self.width
            },
            input_width,
            select_bits,
            extension_type,
            transistor_type: self.transistor_type.unwrap_or_default(),
            numeric_type: self.numeric_type.unwrap_or_default(),
            shift_type: self.shift_type.unwrap_or_default(),
            flip_flop_type,
            storage,
            inputs: Box::default(),
            first_output,
            source,
        };
        Ok((node, inputs))
    }
}

#[cfg(test)]
mod tests {
    use super::Fanout;

    #[test]
    fn fanout_keeps_wire_order_within_each_slot() {
        let sinks = Fanout::new(4, vec![(2, 3, 1), (0, 4, 2), (2, 3, 0)]);
        assert_eq!(sinks.for_slots(0..3), [(4, 2), (3, 1), (3, 0)]);
        assert!(sinks.for_slot(1).is_empty());
        assert!(sinks.for_slot(3).is_empty());
    }
}
