use crate::signal::Signal;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(variant_identifier, rename_all = "UPPERCASE")]
pub(crate) enum Kind {
    #[serde(rename = "Input")]
    Input,
    #[serde(rename = "Output")]
    Output,
    #[serde(rename = "Probe")]
    Probe,
    Led,
    #[serde(rename = "Clock")]
    Clock,
    And,
    Or,
    Not,
    Nand,
    Nor,
    Xor,
    Xnor,
    #[serde(rename = "Splitter")]
    Splitter,
    #[serde(rename = "Joiner")]
    Joiner,
    #[serde(rename = "Bit Extender")]
    BitExtender,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(variant_identifier, rename_all = "lowercase")]
pub(crate) enum ExtensionType {
    Zero,
    One,
    #[default]
    Sign,
    Input,
}

impl Kind {
    fn controlling_inputs(self, level: Signal) -> u128 {
        match self {
            Self::And | Self::Nand => level.zeros(),
            Self::Or | Self::Nor => level.ones,
            _ => 0,
        }
    }

    fn forced_outputs(self, level: Signal) -> u128 {
        match self {
            Self::And | Self::Nor => level.zeros(),
            Self::Nand | Self::Or => level.ones,
            _ => 0,
        }
    }

    pub(crate) fn is_observer(self) -> bool {
        matches!(self, Self::Output | Self::Probe | Self::Led)
    }

    pub(crate) fn is_gate(self) -> bool {
        matches!(
            self,
            Self::And | Self::Or | Self::Not | Self::Nand | Self::Nor | Self::Xor | Self::Xnor
        )
    }

    fn same_feedback_inputs<T: Ord>(
        self,
        before: impl Iterator<Item = (usize, T)> + Clone,
        after: impl Iterator<Item = (usize, T)> + Clone,
    ) -> bool {
        if before.clone().eq(after.clone()) {
            return true;
        }
        if !self.is_gate() {
            return false;
        }
        // Gate pins are interchangeable. Repeating a driver also leaves AND
        // and OR (including their inverted forms) unchanged, even for X.
        let normalize = |mut drivers: Vec<T>| {
            drivers.sort_unstable();
            if matches!(self, Self::And | Self::Nand | Self::Or | Self::Nor) {
                drivers.dedup();
            }
            drivers
        };
        normalize(before.map(|(_, driver)| driver).collect())
            == normalize(after.map(|(_, driver)| driver).collect())
    }

    fn inputs(
        self,
        width: u8,
        count: Option<u8>,
        extension: ExtensionType,
    ) -> Result<usize, &'static str> {
        if let Some(count) = count {
            if !self.is_gate() || self == Self::Not {
                return Err("Input count is fixed for this component");
            }
            if !(2..=32).contains(&count) {
                return Err("Gate input count must be between 2 and 32");
            }
            return Ok(count.into());
        }
        Ok(match self {
            Self::Clock | Self::Input => 0,
            Self::Splitter | Self::Output | Self::Probe | Self::Led | Self::Not => 1,
            Self::Joiner => width.into(),
            Self::BitExtender => 1 + usize::from(extension == ExtensionType::Input),
            _ => 2,
        })
    }
}

#[derive(Deserialize)]
struct CircuitSpec {
    nodes: Vec<NodeSpec>,
    wires: Vec<Wire>,
}

#[derive(Deserialize)]
struct NodeSpec {
    id: String,
    kind: Kind,
    width: u8,
    value: Option<String>,
    #[serde(default, rename = "inputCount", deserialize_with = "present")]
    input_count: Option<u8>,
    #[serde(default, rename = "inputWidth", deserialize_with = "present")]
    input_width: Option<u8>,
    #[serde(default, rename = "extensionType", deserialize_with = "present")]
    extension_type: Option<ExtensionType>,
}

// Missing settings take their defaults; an explicit null is invalid.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Pin {
    node: String,
    pin: usize,
}

#[derive(Deserialize)]
struct Wire {
    from: Pin,
    to: Pin,
}

pub(crate) struct Node {
    pub(crate) id: String,
    pub(crate) kind: Kind,
    pub(crate) width: u8,
    /// Width of input pin zero. The Bit Extender's optional fill pin is always one bit.
    pub(crate) input_width: u8,
    pub(crate) extension_type: ExtensionType,
    pub(crate) inputs: Box<[Option<usize>]>,
    pub(crate) first: usize,
    pub(crate) source: Signal,
}

impl Node {
    fn same_input_layout(&self, old: &Self) -> bool {
        self.input_width == old.input_width && self.extension_type == old.extension_type
    }

    pub(crate) fn outputs(&self) -> usize {
        if self.kind == Kind::Splitter {
            self.width.into()
        } else {
            1
        }
    }
    pub(crate) fn output_width(&self) -> u8 {
        if self.kind == Kind::Splitter {
            1
        } else {
            self.width
        }
    }
}

pub(crate) struct Circuit {
    pub(crate) nodes: Vec<Node>,
    pub(crate) by_id: HashMap<String, usize>,
    pub(crate) clocks: Vec<usize>,
    /// Destination (node, input pin) for each output pin.
    pub(crate) sinks: Vec<Vec<(usize, usize)>>,
    pub(crate) owners: Vec<usize>,
    /// Members of the same feedback component share a representative node index.
    pub(crate) feedback: Vec<Option<usize>>,
    // Output pin -> (cross-coupled peer, isolated at the component level).
    latch_peers: HashMap<usize, Vec<(usize, bool)>>,
}

impl Circuit {
    pub(crate) fn parse(json: &str) -> Result<Self, String> {
        let spec: CircuitSpec = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let mut nodes = Vec::with_capacity(spec.nodes.len());
        let mut by_id = HashMap::with_capacity(spec.nodes.len());
        let mut clocks = Vec::new();
        let mut owners = Vec::new();
        for (index, item) in spec.nodes.into_iter().enumerate() {
            if item.id.trim().is_empty() || by_id.insert(item.id.clone(), index).is_some() {
                return Err(format!("Empty or duplicate component ID '{}'", item.id));
            }
            if !(1..=Signal::MAX_WIDTH).contains(&item.width)
                || (matches!(item.kind, Kind::Clock | Kind::Led) && item.width != 1)
            {
                return Err(format!("Invalid pin width {} on '{}'", item.width, item.id));
            }
            if (item.input_width.is_some() || item.extension_type.is_some())
                && item.kind != Kind::BitExtender
            {
                return Err(format!(
                    "Only a Bit Extender accepts inputWidth or extensionType on '{}'",
                    item.id
                ));
            }
            let input_width = match item.kind {
                Kind::BitExtender => item.input_width.unwrap_or(8),
                Kind::Joiner => 1,
                _ => item.width,
            };
            if !(1..=Signal::MAX_WIDTH).contains(&input_width) {
                return Err(format!(
                    "Invalid input width {input_width} on '{}'",
                    item.id
                ));
            }
            let extension_type = item.extension_type.unwrap_or_default();
            let source = match item.kind {
                Kind::Input => match item.value {
                    Some(bits) => {
                        Signal::parse(&bits, item.width).map_err(|e| format!("{}: {e}", item.id))?
                    }
                    None => Signal::zero(item.width),
                },
                Kind::Clock => {
                    clocks.push(index);
                    Signal::ZERO
                }
                _ => Signal::X,
            };
            let inputs = item
                .kind
                .inputs(item.width, item.input_count, extension_type)
                .map_err(|e| format!("{}: {e}", item.id))?;
            let node = Node {
                id: item.id,
                kind: item.kind,
                width: item.width,
                input_width,
                extension_type,
                inputs: vec![None; inputs].into_boxed_slice(),
                first: owners.len(),
                source,
            };
            owners.resize(owners.len() + node.outputs(), index);
            nodes.push(node);
        }
        let mut sinks = vec![Vec::new(); owners.len()];
        for wire in spec.wires {
            let index = |id: &str| {
                by_id
                    .get(id)
                    .copied()
                    .ok_or_else(|| format!("Unknown component '{id}'"))
            };
            let driver = &nodes[index(&wire.from.node)?];
            if driver.kind.is_observer() || wire.from.pin >= driver.outputs() {
                return Err(format!(
                    "'{}' has no output pin {}",
                    driver.id, wire.from.pin
                ));
            }
            let slot = driver.first + wire.from.pin;
            let width = driver.output_width();
            let target = index(&wire.to.node)?;
            let sink = &mut nodes[target];
            if sink.kind == Kind::Probe {
                sink.width = width;
                sink.input_width = width;
            }
            let input_width = if sink.kind == Kind::BitExtender && wire.to.pin == 1 {
                1
            } else {
                sink.input_width
            };
            let pin = sink
                .inputs
                .get_mut(wire.to.pin)
                .ok_or_else(|| format!("'{}' has no input pin {}", sink.id, wire.to.pin))?;
            if width != input_width {
                return Err(format!(
                    "Cannot connect a {width}-bit output to a {input_width}-bit input"
                ));
            }
            if pin.is_some() {
                return Err(format!(
                    "Input {} of '{}' already has a driver",
                    wire.to.pin, sink.id
                ));
            }
            *pin = Some(slot);
            sinks[slot].push((target, wire.to.pin));
        }
        let mut feedback = vec![None; nodes.len()];
        let mut latch_peers = HashMap::new();
        visit_feedback_components(
            nodes.len(),
            |i| nodes[i].inputs.iter().flatten().map(|&slot| owners[slot]),
            |i| {
                let node = &nodes[i];
                sinks[node.first..node.first + node.outputs()]
                    .iter()
                    .flatten()
                    .map(|&(sink, _)| sink)
            },
            |component| {
                for &i in component {
                    feedback[i] = Some(component[0]);
                }
                for &i in component {
                    let node = &nodes[i];
                    if !matches!(node.kind, Kind::Nand | Kind::Nor) {
                        continue;
                    }
                    for &slot in node.inputs.iter().flatten() {
                        let peer = owners[slot];
                        if is_latch_pair(node, &nodes[peer]) {
                            let peers = latch_peers.entry(node.first).or_insert_with(Vec::new);
                            let pair = (peer, component.len() == 2);
                            if !peers.contains(&pair) {
                                peers.push(pair);
                            }
                        }
                    }
                }
            },
        );
        Ok(Self {
            nodes,
            clocks,
            by_id,
            sinks,
            owners,
            feedback,
            latch_peers,
        })
    }

    fn feedback_inputs(&self, i: usize) -> impl Iterator<Item = (usize, (&str, usize))> + Clone {
        self.nodes[i]
            .inputs
            .iter()
            .enumerate()
            .filter_map(move |(pin, &input)| {
                let slot = input?;
                let driver = self.owners[slot];
                (self.feedback[driver] == self.feedback[i]).then(|| (pin, self.pin_id(slot)))
            })
    }

    fn pin_id(&self, slot: usize) -> (&str, usize) {
        let node = &self.nodes[self.owners[slot]];
        (&node.id, slot - node.first)
    }

    // An external control keeps its committed level only if neither the edit
    // nor a pending wave can affect it. Propagate those possibilities forward.
    fn edit_affected_nodes(
        &self,
        previous: &Self,
        old_levels: &[Signal],
        old_pending: &[bool],
        retained: &[Option<usize>],
        changed_groups: &[bool],
    ) -> Vec<bool> {
        let mut affected = vec![false; self.nodes.len()];
        let mut work = Vec::new();
        for (i, node) in self.nodes.iter().enumerate() {
            let unchanged = retained[i].is_some_and(|j| {
                let old = &previous.nodes[j];
                !old_pending[j]
                    && node.same_input_layout(old)
                    && !self.feedback[i].is_some_and(|g| changed_groups[g])
                    && (!matches!(node.kind, Kind::Input | Kind::Clock)
                        || node.source == old_levels[old.first])
                    && node
                        .inputs
                        .iter()
                        .map(|p| p.map(|s| self.pin_id(s)))
                        .eq(old.inputs.iter().map(|p| p.map(|s| previous.pin_id(s))))
            });
            if !unchanged {
                affected[i] = true;
                work.push(i);
            }
        }
        while let Some(i) = work.pop() {
            let node = &self.nodes[i];
            for &(sink, _) in self.sinks[node.first..node.first + node.outputs()]
                .iter()
                .flatten()
            {
                if !affected[sink] {
                    affected[sink] = true;
                    work.push(sink);
                }
            }
        }
        affected
    }

    pub(crate) fn restore_levels(
        &self,
        previous: &Self,
        old_levels: &[Signal],
        old_pending: &[bool],
        levels: &mut [Signal],
    ) {
        let retained: Vec<_> = self
            .nodes
            .iter()
            .map(|node| {
                previous.by_id.get(&node.id).copied().filter(|&i| {
                    previous.nodes[i].kind == node.kind && previous.nodes[i].width == node.width
                })
            })
            .collect();
        let mut changed = vec![false; self.nodes.len()];
        for (i, &old) in retained.iter().enumerate() {
            let node = &self.nodes[i];
            if let Some(j) = old {
                let start = previous.nodes[j].first;
                levels[node.first..node.first + node.outputs()]
                    .copy_from_slice(&old_levels[start..start + node.outputs()]);
            }
            if let Some(group) = self.feedback[i] {
                let same = old.is_some_and(|j| {
                    previous.feedback[j].is_some()
                        && node.same_input_layout(&previous.nodes[j])
                        && node.kind.same_feedback_inputs(
                            previous.feedback_inputs(j),
                            self.feedback_inputs(i),
                        )
                });
                changed[group] |= !same;
            }
        }
        if !changed.contains(&true) {
            return;
        }

        // A storage loop is new only if its own internal connections changed.
        // Compare exact lanes for the affected components so editing one bus
        // bit cannot erase state on a separate bit of the same component.
        let mut old_groups = vec![false; previous.nodes.len()];
        for (i, &old) in retained.iter().enumerate() {
            if self.feedback[i].is_some_and(|g| changed[g])
                && let Some(group) = old.and_then(|j| previous.feedback[j])
            {
                old_groups[group] = true;
            }
        }
        // A steady external control can block a new return path on some
        // or all lanes, e.g. Q -> AND(0, Q) -> reset. Only pre-existing
        // storage can be preserved, so skip this walk for entirely new loops.
        let mut blocked = Vec::new();
        if old_groups.contains(&true) {
            let affected =
                self.edit_affected_nodes(previous, old_levels, old_pending, &retained, &changed);
            for (i, &old) in retained.iter().enumerate() {
                let Some(j) = old else { continue };
                if !self.feedback[i].is_some_and(|g| changed[g])
                    && !previous.feedback[j].is_some_and(|g| old_groups[g])
                {
                    continue;
                }
                let node = &self.nodes[i];
                let old_slot = previous.nodes[j].first;
                let forced_level = node.kind.forced_outputs(old_levels[old_slot]);
                if forced_level == 0 {
                    continue;
                }
                let mut bits = 0;
                for (pin, &slot) in node.inputs.iter().enumerate() {
                    if let Some(slot) = slot
                        && let Some(&Some(old_input)) = previous.nodes[j].inputs.get(pin)
                        && self.pin_id(slot) == previous.pin_id(old_input)
                    {
                        let mut control =
                            forced_level & node.kind.controlling_inputs(old_levels[old_input]);
                        if !affected[self.owners[slot]] {
                            bits |= control;
                            continue;
                        }
                        while control != 0 {
                            let bit = control.trailing_zeros() as usize;
                            if self.stable_wire_lane(slot, bit, levels, |i| !affected[i])
                                && previous.stable_wire_lane(old_input, bit, old_levels, |j| {
                                    self.by_id
                                        .get(&previous.nodes[j].id)
                                        .is_some_and(|&i| !affected[i])
                                })
                            {
                                bits |= 1 << bit;
                            }
                            control &= control - 1;
                        }
                    }
                }
                if bits != 0 {
                    blocked.push((node.first, old_slot, bits));
                }
            }
        }
        // Uniform wiring can reset the whole changed component without
        // expanding wide buses if no source blocks an internal path.
        let uses_mapped_lanes = |c: &Circuit, groups: &[bool]| {
            c.nodes.iter().enumerate().any(|(i, n)| {
                matches!(n.kind, Kind::Joiner | Kind::BitExtender)
                    && c.feedback[i].is_some_and(|g| groups[g])
            })
        };
        if blocked.is_empty()
            && !uses_mapped_lanes(self, &changed)
            && !uses_mapped_lanes(previous, &old_groups)
        {
            for (i, node) in self.nodes.iter().enumerate() {
                if self.feedback[i].is_some_and(|g| changed[g]) {
                    levels[node.first..node.first + node.outputs()].fill(Signal::X);
                }
            }
            return;
        }
        let mut new_bits = self.feedback_bits(&changed);
        let mut old_bits = previous.feedback_bits(&old_groups);
        for (slot, old_slot, bits) in blocked {
            new_bits[slot] &= !bits;
            old_bits[old_slot] &= !bits;
        }
        let mut old_cycles = HashMap::new();
        if old_groups.contains(&true) {
            previous.visit_feedback_lanes(&old_bits, |cycle| {
                old_cycles.extend(cycle.iter().map(|&lane| (lane, cycle[0])));
            });
        }
        let old_lane = |slot: usize, bit| {
            let i = self.owners[slot];
            retained[i].map(|j| (previous.nodes[j].first + (slot - self.nodes[i].first), bit))
        };
        self.visit_feedback_lanes(&new_bits, |cycle| {
            let members: HashSet<_> = cycle.iter().copied().collect();
            let unchanged = cycle.iter().all(|&(slot, bit)| {
                let Some((prior_slot, prior_bit)) = old_lane(slot, bit) else {
                    return false;
                };
                let Some(group) = old_cycles.get(&(prior_slot, prior_bit)) else {
                    return false;
                };
                let before = previous
                    .lane_inputs(prior_slot, prior_bit)
                    .filter(|(_, s, b)| old_cycles.get(&(*s, *b)) == Some(group))
                    .map(|(pin, s, b)| (pin, Some((s, b))));
                let after = self
                    .lane_inputs(slot, bit)
                    .filter(|(_, s, b)| members.contains(&(*s, *b)))
                    .map(|(pin, s, b)| (pin, old_lane(s, b)));
                self.nodes[self.owners[slot]]
                    .kind
                    .same_feedback_inputs(before, after)
            });
            if !unchanged {
                for &(slot, bit) in cycle {
                    levels[slot].known &= !(1 << bit);
                    levels[slot].ones &= !(1 << bit);
                }
            }
        });
    }

    fn feedback_bits(&self, groups: &[bool]) -> Vec<u128> {
        let mut bits = vec![0; self.sinks.len()];
        for (i, node) in self.nodes.iter().enumerate() {
            if self.feedback[i].is_some_and(|group| groups[group]) {
                bits[node.first..node.first + node.outputs()]
                    .fill(Signal::zero(node.output_width()).known);
            }
        }
        bits
    }

    fn lane_inputs(
        &self,
        slot: usize,
        bit: usize,
    ) -> impl Iterator<Item = (usize, usize, usize)> + Clone {
        let node = &self.nodes[self.owners[slot]];
        let (pins, first_pin, input_bit) = match node.kind {
            Kind::Joiner => (&node.inputs[bit..=bit], bit, 0),
            Kind::Splitter => (&node.inputs[..], 0, slot - node.first),
            Kind::BitExtender if bit < node.input_width.into() => (&node.inputs[..1], 0, bit),
            Kind::BitExtender => match node.extension_type {
                ExtensionType::Zero | ExtensionType::One => (&node.inputs[..0], 0, 0),
                ExtensionType::Sign => (&node.inputs[..1], 0, usize::from(node.input_width - 1)),
                ExtensionType::Input => (&node.inputs[1..], 1, 0),
            },
            _ => (&node.inputs[..], 0, bit),
        };
        pins.iter()
            .enumerate()
            .filter_map(move |(i, &input)| input.map(|driver| (first_pin + i, driver, input_bit)))
    }

    // A wiring adapter can belong to a feedback component while carrying an
    // independent control on this lane. Every hop must already hold the
    // driver's level, otherwise a pending transition can still reach the gate.
    fn stable_wire_lane(
        &self,
        mut slot: usize,
        mut bit: usize,
        levels: &[Signal],
        stable: impl Fn(usize) -> bool,
    ) -> bool {
        let expected = levels[slot].bit(bit);
        if expected == Signal::X {
            return false;
        }
        let mut seen = HashSet::new();
        loop {
            if levels[slot].bit(bit) != expected {
                return false;
            }
            let i = self.owners[slot];
            if stable(i) {
                return true;
            }
            let node = &self.nodes[i];
            if !matches!(node.kind, Kind::Splitter | Kind::Joiner | Kind::BitExtender)
                || !seen.insert((slot, bit))
            {
                return false;
            }
            if let Some((_, driver, lane)) = self.lane_inputs(slot, bit).next() {
                (slot, bit) = (driver, lane);
            } else {
                return node.kind == Kind::BitExtender
                    && bit >= usize::from(node.input_width)
                    && match node.extension_type {
                        ExtensionType::Zero => expected == Signal::ZERO,
                        ExtensionType::One => expected == Signal::ZERO.invert(),
                        _ => false,
                    };
            }
        }
    }

    pub(crate) fn resolve_latch_races(&self, staged: &mut [(usize, Signal)], levels: &[Signal]) {
        if self.latch_peers.is_empty() {
            return;
        }
        for (slot, new) in staged {
            let Some(peers) = self.latch_peers.get(slot) else {
                continue;
            };
            let gate = &self.nodes[self.owners[*slot]];
            for &(peer, isolated) in peers {
                let peer = &self.nodes[peer];
                // Either gate can win a race out of the forbidden state (00
                // for NOR, 11 for NAND) without an assured control or complement.
                let signals = gate
                    .inputs
                    .iter()
                    .chain(peer.inputs.iter())
                    .flatten()
                    .map(|&s| levels[s]);
                let resolved = signals.fold(0, |mask, s| mask | gate.kind.controlling_inputs(s));
                let mut ambiguous = new.known & !resolved;
                if !isolated {
                    let mut bits = ambiguous;
                    while bits != 0 {
                        let bit = bits.trailing_zeros() as usize;
                        if self.control_depends_on_pair(gate, peer, bit, levels) {
                            ambiguous &= !(1 << bit);
                        }
                        bits &= bits - 1;
                    }
                }
                new.known &= !ambiguous;
                new.ones &= !ambiguous;
            }
        }
    }

    fn control_depends_on_pair(&self, a: &Node, b: &Node, bit: usize, levels: &[Signal]) -> bool {
        let group = self.feedback[self.owners[a.first]];
        let mut pending = Vec::new();
        for (gate, peer) in [(a, b), (b, a)] {
            pending.extend(
                gate.inputs
                    .iter()
                    .flatten()
                    .filter(|&&s| s != peer.first)
                    .map(|&s| (s, bit)),
            );
        }
        let mut seen = HashSet::new();
        while let Some((slot, lane)) = pending.pop() {
            let owner = self.owners[slot];
            if self.feedback[owner] != group || !seen.insert((slot, lane)) {
                continue;
            }
            if (slot == a.first || slot == b.first) && lane == bit {
                return true;
            }
            let node = &self.nodes[owner];
            // A controlling lane independent of the pair cuts this return path.
            let mask = 1u128 << lane;
            if node.kind.forced_outputs(levels[slot]) & mask != 0
                && node.inputs.iter().flatten().any(|&s| {
                    node.kind.controlling_inputs(levels[s]) & mask != 0
                        && self.stable_wire_lane(s, lane, levels, |i| self.feedback[i] != group)
                })
            {
                continue;
            }
            pending.extend(self.lane_inputs(slot, lane).map(|(_, s, b)| (s, b)));
        }
        false
    }

    pub(crate) fn oscillating_nodes(&self, changed_bits: &[u128]) -> Vec<String> {
        let mut members = vec![false; self.nodes.len()];
        self.visit_feedback_lanes(changed_bits, |component| {
            for &(slot, _) in component {
                members[self.owners[slot]] = true;
            }
        });
        self.nodes
            .iter()
            .zip(members)
            .filter(|(_, member)| *member)
            .map(|(node, _)| node.id.clone())
            .collect()
    }

    /// Find cycles among the selected signal bits. A joiner and splitter can
    /// connect two lanes of one bus without returning a bit to its own lane.
    fn visit_feedback_lanes(&self, active_bits: &[u128], mut visit: impl FnMut(&[(usize, usize)])) {
        let mut lanes = Vec::new();
        let mut first = Vec::with_capacity(active_bits.len());
        for (slot, &changed) in active_bits.iter().enumerate() {
            first.push(lanes.len());
            if self.feedback[self.owners[slot]].is_some() {
                let mut bits = changed;
                while bits != 0 {
                    lanes.push((slot, bits.trailing_zeros() as usize));
                    bits &= bits - 1;
                }
            }
        }
        let lane = |slot: usize, bit: usize| {
            let mask = 1u128 << bit;
            (self.feedback[self.owners[slot]].is_some() && active_bits[slot] & mask != 0)
                .then(|| first[slot] + (active_bits[slot] & (mask - 1)).count_ones() as usize)
        };
        let mut members = Vec::new();
        visit_feedback_components(
            lanes.len(),
            |i| {
                let (slot, bit) = lanes[i];
                self.lane_inputs(slot, bit)
                    .filter_map(move |(_, s, b)| lane(s, b))
            },
            |i| {
                let (slot, bit) = lanes[i];
                self.sinks[slot].iter().flat_map(move |&(sink, pin)| {
                    let node = &self.nodes[sink];
                    let (out, bits) = match node.kind {
                        Kind::Joiner => (node.first, pin..pin + 1),
                        Kind::Splitter => (node.first + bit, 0..1),
                        Kind::BitExtender => {
                            let in_width = usize::from(node.input_width);
                            let out_width = usize::from(node.width);
                            let bits = if pin == 1 {
                                in_width..out_width
                            } else if node.extension_type == ExtensionType::Sign
                                && bit + 1 == in_width
                            {
                                bit..out_width
                            } else {
                                bit..(bit + 1).min(out_width)
                            };
                            (node.first, bits)
                        }
                        _ => (node.first, bit..bit + 1),
                    };
                    bits.filter_map(move |b| lane(out, b))
                })
            },
            |component| {
                members.clear();
                members.extend(component.iter().map(|&i| lanes[i]));
                visit(&members);
            },
        );
    }
}

fn is_latch_pair(a: &Node, b: &Node) -> bool {
    if a.kind != b.kind || !matches!(a.kind, Kind::Nor | Kind::Nand) {
        return false;
    }
    let cross_coupled = |gate: &Node, peer: &Node| {
        !gate.inputs.contains(&Some(gate.first))
            && gate.inputs.contains(&Some(peer.first))
            && gate.inputs.iter().any(|&slot| slot != Some(peer.first))
    };
    cross_coupled(a, b) && cross_coupled(b, a)
}

/// Iterative Kosaraju traversal avoids growing the native or WASM stack on
/// deep circuits. Used for both component topology and changing signal lanes.
fn visit_feedback_components<I: Iterator<Item = usize>, O: Iterator<Item = usize>>(
    count: usize,
    inputs: impl Fn(usize) -> I,
    outputs: impl Fn(usize) -> O,
    mut visit: impl FnMut(&[usize]),
) {
    let mut visited = vec![false; count];
    let mut finish = Vec::with_capacity(count);
    let mut frames = Vec::new();
    for root in 0..count {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        frames.push((root, inputs(root)));
        while let Some((node, parents)) = frames.last_mut() {
            if let Some(parent) = parents.next() {
                if !visited[parent] {
                    visited[parent] = true;
                    frames.push((parent, inputs(parent)));
                }
            } else {
                finish.push(*node);
                frames.pop();
            }
        }
    }
    visited.fill(false);
    let mut stack = Vec::new();
    let mut component = Vec::new();
    for root in finish.into_iter().rev() {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        stack.push(root);
        while let Some(id) = stack.pop() {
            component.push(id);
            for other in outputs(id) {
                if !visited[other] {
                    visited[other] = true;
                    stack.push(other);
                }
            }
        }
        if component.len() > 1 || inputs(root).any(|parent| parent == root) {
            visit(&component);
        }
        component.clear();
    }
}
