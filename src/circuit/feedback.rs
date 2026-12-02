//! Identify cycles in the wired graph and trace individual bus lanes through them.
//! Both oscillation diagnostics and live edits use the same lane traversal.
use super::{Circuit, ExtensionType, Fanout, Kind, Node, WiringTiming};
use crate::arithmetic::{self, ShiftType};
use crate::memory::Sampling;
use crate::signal::Signal;
use std::collections::{HashMap, HashSet, VecDeque};

pub(super) enum FeedbackControl {
    Select(Signal),
    Mux { select: Signal, select_bits: u8 },
    FixedCarries(u128),
}

impl Kind {
    pub(super) fn ram_write_pin(self, pin: usize) -> bool {
        self == Self::Ram && pin != 0
    }

    fn propagates_without_clock(self, pin: usize) -> bool {
        match self {
            Self::FlipFlop | Self::Register => self.clear_pin() == Some(pin),
            Self::Ram => pin == 0,
            _ => true,
        }
    }
}

impl Node {
    // Ignore paths a steady control or an independently fixed carry blocks.
    pub(super) fn routes_lane(
        &self,
        controls: &HashMap<usize, FeedbackControl>,
        out: usize,
        out_bit: usize,
        pin: usize,
        bit: usize,
    ) -> bool {
        let control = match controls.get(&self.first_output) {
            Some(FeedbackControl::Select(value)) => *value,
            Some(FeedbackControl::Mux {
                select,
                select_bits,
            }) => {
                if pin == self.select_pin() {
                    return select_bits & (1 << bit) != 0;
                }
                *select
            }
            Some(FeedbackControl::FixedCarries(fixed)) => {
                // A lower operand bit can only reach a higher bit through
                // every intervening carry. The flag is above all result bits.
                let through_output = if out == self.first_output {
                    u128::MAX >> (u128::BITS as usize - 1 - out_bit)
                } else {
                    u128::MAX
                };
                let above_input = (u128::MAX << bit) << 1;
                return fixed & above_input & through_output == 0;
            }
            None => return true,
        };
        if self.kind == Kind::Shifter && pin == 0 {
            // Shift a single marked data bit. A zero at the destination proves that
            // no compatible distance can carry this input lane onto the cycle.
            let marked = Signal {
                bits: 1 << bit,
                ..Signal::zero(self.width)
            };
            return arithmetic::shift(marked, control, self.width, self.shift_type).zeros()
                & (1 << out_bit)
                == 0;
        }
        let address = match self.kind {
            Kind::Multiplexer => pin,
            Kind::Demultiplexer | Kind::Decoder => out - self.first_output,
            Kind::BitSelector if pin == 0 => bit / usize::from(self.width),
            _ => return true,
        };
        (address as u128 & control.known) == control.ones()
    }

    fn mux_feedback_control(&self, select: Signal) -> FeedbackControl {
        let data = &self.inputs[..self.select_pin()];
        let mut select_bits = 0;
        for (address, &driver) in data.iter().enumerate() {
            if address as u128 & select.known != select.ones() {
                continue;
            }
            // A select lane matters only if toggling it can choose a different driver.
            for bit in 0..self.select_bits {
                if driver != data[address ^ (1 << bit)] {
                    select_bits |= 1 << bit;
                }
            }
        }
        FeedbackControl::Mux {
            select,
            select_bits,
        }
    }

    // Bit dependencies for feedback diagnostics and live topology edits.
    // Carries propagate upward. A carry or high-product output can depend
    // on every operand bit, even though the carry output itself is only one bit.
    fn arithmetic_input_lanes(
        &self,
        output: usize,
        bit: usize,
        pin: usize,
    ) -> std::ops::Range<usize> {
        let width = usize::from(self.input_pin_width(pin));
        match (self.kind, output) {
            (Kind::Adder | Kind::Subtractor | Kind::Multiplier | Kind::Negator, 0) => {
                0..(bit + 1).min(width)
            }
            (Kind::Absolute, _) if bit == 0 => 0..1,
            (Kind::Shifter, _) => match (pin, self.shift_type) {
                (0, ShiftType::LogicalLeft) => 0..bit + 1,
                (0, ShiftType::LogicalRight | ShiftType::ArithmeticRight) => bit..width,
                // The sign of an arithmetic right shift and the sole bit of a
                // one-bit rotation are copied at every possible distance.
                (1, ShiftType::ArithmeticRight) if bit + 1 == usize::from(self.width) => 0..0,
                (1, ShiftType::RotateLeft | ShiftType::RotateRight) if self.width == 1 => 0..0,
                _ => 0..width,
            },
            _ => 0..width,
        }
    }
}

impl Circuit {
    /// Transparent subcircuit ports can connect a shared junction back to itself.
    /// A cycle of junctions resolves the drives entering it once. Keep every
    /// junction observable and route downstream gates to the common output.
    pub(super) fn merge_driven_net_cycles(&mut self) {
        let mut groups = Vec::new();
        visit_node_cycles(
            &self.nodes,
            &self.owners,
            &self.sinks,
            |sink, _| self.nodes[sink].kind == Kind::ResolvedNet,
            |group| groups.push(group.to_vec()),
        );
        let mut aliases = HashMap::new();
        for group in groups {
            let slots: HashSet<_> = group.iter().map(|&i| self.nodes[i].first_output).collect();
            let mut drivers: Vec<_> = group
                .iter()
                .flat_map(|&i| self.nodes[i].inputs.iter().flatten().copied())
                .filter(|slot| !slots.contains(slot))
                .collect();
            // A circular chain of open ports retains its unknown value.
            if drivers.is_empty() {
                continue;
            }
            drivers.sort_unstable();
            drivers.dedup();
            let root = *group.iter().min_by_key(|&&i| &self.nodes[i].id).unwrap();
            let output = self.nodes[root].first_output;
            self.nodes[root].inputs = drivers.into_iter().map(Some).collect();
            for i in group {
                aliases.insert(self.nodes[i].first_output, output);
                if i != root {
                    self.nodes[i].inputs = Box::new([Some(output)]);
                }
            }
        }
        if aliases.is_empty() {
            return;
        }
        let mut wires = Vec::new();
        for (i, node) in self.nodes.iter_mut().enumerate() {
            for (pin, input) in node.inputs.iter_mut().enumerate() {
                if let Some(slot) = input {
                    *slot = *aliases.get(slot).unwrap_or(slot);
                    wires.push((*slot, i, pin));
                }
            }
        }
        self.sinks = Fanout::new(self.owners.len(), wires);
    }

    pub(super) fn index_feedback(&mut self) {
        let Self {
            nodes,
            owners,
            sinks,
            feedback,
            latches,
            ..
        } = self;
        visit_node_cycles(
            nodes,
            owners,
            sinks,
            |_, _| true,
            |component| {
                for &index in component {
                    feedback[index] = Some(component[0]);
                }
                latches.record_component(component, nodes, owners, sinks, feedback);
            },
        );
        if nodes
            .iter()
            .enumerate()
            .any(|(i, node)| node.kind.is_wiring() && feedback[i].is_some())
        {
            // A clock pin does not return the new stored word until sampling.
            // Only combinational cycles require the wiring to take a timed wave.
            let mut candidates = Vec::new();
            visit_node_cycles(
                nodes,
                owners,
                sinks,
                |sink, pin| nodes[sink].kind.propagates_without_clock(pin),
                |component| {
                    if component.iter().any(|&i| nodes[i].kind.is_wiring()) {
                        candidates.extend_from_slice(component);
                    }
                },
            );
            if candidates.is_empty() {
                return;
            }
            // A splitter output can drive another lane of its own input bus
            // without feeding itself. Such wiring must still settle before an edge.
            let mut bits = vec![0; owners.len()];
            for i in candidates {
                let node = &nodes[i];
                for (pin, slot) in node.output_slots().enumerate() {
                    bits[slot] = Signal::width_mask(node.output_pin_width(pin));
                }
            }
            let mut timed = HashMap::new();
            self.visit_feedback_lanes(
                &bits,
                &HashMap::new(),
                &HashMap::new(),
                &|sink, pin, _, _| self.nodes[sink].kind.propagates_without_clock(pin),
                |cycle| {
                    for &(slot, bit) in cycle {
                        let i = self.owners[slot];
                        let node = &self.nodes[i];
                        if node.kind.is_wiring() {
                            let masks = timed
                                .entry(i)
                                .or_insert_with(|| vec![0; node.output_count()]);
                            masks[slot - node.first_output] |= 1 << bit;
                        }
                    }
                },
            );
            for (i, masks) in timed {
                let node = &mut self.nodes[i];
                let timing = if masks
                    .iter()
                    .enumerate()
                    .all(|(pin, &mask)| mask == Signal::width_mask(node.output_pin_width(pin)))
                {
                    WiringTiming::Timed
                } else {
                    self.mixed_wiring_masks
                        .extend(node.output_slots().zip(masks));
                    WiringTiming::Mixed
                };
                node.wiring_timing = timing;
            }
        }
    }

    /// A mixed adapter visits both queues. Publish only the lanes belonging
    /// to this wave before latch resolution and downstream scheduling.
    pub(crate) fn select_wiring_changes(
        &self,
        staged: &mut Vec<(usize, Signal)>,
        levels: &[Signal],
        timed: bool,
    ) {
        if self.mixed_wiring_masks.is_empty() {
            return;
        }
        staged.retain_mut(|(slot, new)| {
            let Some(&feedback) = self.mixed_wiring_masks.get(slot) else {
                return true;
            };
            let mask = if timed { feedback } else { !feedback };
            let old = levels[*slot];
            new.known = (new.known & mask) | (old.known & !mask);
            new.bits = (new.bits & mask) | (old.bits & !mask);
            *new != old
        });
    }

    pub(super) fn feedback_bits(&self, groups: &[bool]) -> Vec<u128> {
        let mut bits = vec![0; self.owners.len()];
        for (i, node) in self.nodes.iter().enumerate() {
            if self.feedback[i].is_some_and(|group| groups[group]) {
                for pin in 0..node.output_count() {
                    bits[node.first_output + pin] = Signal::width_mask(node.output_pin_width(pin));
                }
            }
        }
        bits
    }

    pub(super) fn feedback_controls(
        &self,
        read: impl Fn(usize) -> Signal,
    ) -> HashMap<usize, FeedbackControl> {
        self.nodes
            .iter()
            .enumerate()
            .filter_map(|(i, node)| {
                self.feedback[i]?;
                let control = match node.kind {
                    Kind::Adder | Kind::Subtractor => {
                        let a = node.arithmetic_input(0, &read);
                        let b = node.arithmetic_input(1, &read);
                        let carry = node.arithmetic_input(2, &read);
                        let (b, carry) = if node.kind == Kind::Subtractor {
                            (b.invert(), carry.invert())
                        } else {
                            (b, carry)
                        };
                        let (_, _, fixed) = arithmetic::add_with_carries(a, b, carry, node.width);
                        FeedbackControl::FixedCarries(fixed)
                    }
                    Kind::Multiplexer => {
                        let select = node.inputs[node.select_pin()]
                            .map(&read)
                            .unwrap_or_default();
                        node.mux_feedback_control(select)
                    }
                    kind if kind.is_plexer() || kind == Kind::Shifter => {
                        let select = read(node.inputs[node.select_pin()]?);
                        if select.known == 0 {
                            return None;
                        }
                        FeedbackControl::Select(select)
                    }
                    _ => return None,
                };
                Some((node.first_output, control))
            })
            .collect()
    }

    pub(super) fn lane_inputs(
        &self,
        slot: usize,
        bit: usize,
        include_ram_writes: bool,
    ) -> impl Iterator<Item = (usize, usize, usize)> + Clone {
        let node = &self.nodes[self.owners[slot]];
        let (pins, first_pin, input_bit) = match node.kind {
            Kind::Joiner => (&node.inputs[bit..=bit], bit, 0),
            Kind::Splitter => (&node.inputs[..], 0, slot - node.first_output),
            Kind::Ram if !include_ram_writes => (&node.inputs[..1], 0, bit),
            Kind::BitExtender if bit < node.input_width.into() => (&node.inputs[..1], 0, bit),
            Kind::BitExtender => match node.extension_type {
                ExtensionType::Zero | ExtensionType::One => (&node.inputs[..0], 0, 0),
                ExtensionType::Sign => (&node.inputs[..1], 0, usize::from(node.input_width - 1)),
                ExtensionType::Input => (&node.inputs[1..], 1, 0),
            },
            _ => (&node.inputs[..], 0, bit),
        };
        pins.iter().enumerate().flat_map(move |(i, &input)| {
            let pin = first_pin + i;
            let lanes = match (node.kind, pin) {
                _ if node.kind.is_arithmetic() => {
                    node.arithmetic_input_lanes(slot - node.first_output, bit, pin)
                }
                (Kind::BitSelector, 0) => bit..usize::from(node.input_width),
                (Kind::BitSelector, _) if bit >= usize::from(node.input_width) => 0..0,
                _ if node.is_select_pin(pin) => 0..usize::from(node.select_bits),
                (Kind::Ram | Kind::Rom, 0) => 0..usize::from(node.input_width),
                (Kind::Transistor | Kind::ControlledBuffer, 1)
                | (Kind::Register, 1..)
                | (Kind::Ram, 2..) => 0..1,
                _ => input_bit..input_bit + 1,
            };
            let stride = if node.kind == Kind::BitSelector && pin == 0 {
                usize::from(node.width)
            } else {
                1
            };
            input.into_iter().flat_map(move |driver| {
                lanes
                    .clone()
                    .step_by(stride)
                    .map(move |lane| (pin, driver, lane))
            })
        })
    }

    // Start uncertain nodes at X and propagate only the bits already at their
    // committed level. A newly provable bit wakes its consumers. This computes
    // independent controls for all lanes together without seeding a cycle from
    // its own stored value or overlooking a transition still in flight.
    pub(super) fn fixed_levels(
        &self,
        levels: &[Signal],
        members: impl Iterator<Item = usize>,
        uncertain: impl Fn(usize) -> bool,
    ) -> HashMap<usize, Signal> {
        let mut queue: VecDeque<_> = members.collect();
        let mut pending: HashSet<_> = queue.iter().copied().collect();
        let mut fixed = HashMap::<usize, Signal>::new();
        let mut changes = Vec::new();
        while let Some(i) = queue.pop_front() {
            pending.remove(&i);
            let node = &self.nodes[i];
            if matches!(node.kind, Kind::Input | Kind::Clock) {
                continue;
            }
            node.evaluate(
                |slot| {
                    if uncertain(self.owners[slot]) {
                        fixed.get(&slot).copied().unwrap_or_default()
                    } else {
                        levels[slot]
                    }
                },
                Sampling::Hold,
                |slot, value| {
                    let current = levels[slot];
                    let equal = !value.changed_bits(current);
                    let mask = value.determined() & equal;
                    if mask != 0 && fixed.get(&slot).is_none_or(|s| s.determined() != mask) {
                        changes.push((
                            slot,
                            Signal {
                                known: value.known & mask,
                                bits: value.bits & mask,
                            },
                        ));
                    }
                },
            );
            for (slot, value) in changes.drain(..) {
                fixed.insert(slot, value);
                for &(sink, _) in self.sinks.for_slot(slot) {
                    if uncertain(sink) && pending.insert(sink) {
                        queue.push_back(sink);
                    }
                }
            }
        }
        fixed
    }

    pub(crate) fn oscillating_nodes(
        &self,
        levels: &[Signal],
        changed_bits: &[u128],
        changed_known: &HashMap<usize, u128>,
        written_ram: &HashMap<usize, u128>,
    ) -> Vec<String> {
        let mut members = vec![false; self.nodes.len()];
        // A known XOR/XNOR input repeated an even number of times cancels out.
        // A transition to or from X still affects the gate's output certainty.
        let active_input = |sink: usize, _pin: usize, driver: usize, bit: usize| {
            !self.nodes[sink].cancels_known_driver(driver)
                || changed_known
                    .get(&driver)
                    .is_some_and(|mask| mask & (1 << bit) != 0)
        };
        let controls = self.feedback_controls(|s| Signal {
            known: levels[s].known & !changed_bits[s],
            bits: levels[s].bits & !changed_bits[s],
        });
        self.visit_feedback_lanes(
            changed_bits,
            written_ram,
            &controls,
            &active_input,
            |component| {
                for &(slot, _) in component {
                    members[self.owners[slot]] = true;
                }
            },
        );
        self.nodes
            .iter()
            .zip(members)
            .filter(|(_, member)| *member)
            .map(|(node, _)| node.id.clone())
            .collect()
    }

    /// Find cycles among the selected signal bits. A joiner and splitter can
    /// connect two lanes of one bus without returning a bit to its own lane.
    pub(super) fn visit_feedback_lanes(
        &self,
        active_bits: &[u128],
        written_ram: &HashMap<usize, u128>,
        controls: &HashMap<usize, FeedbackControl>,
        active_input: &impl Fn(usize, usize, usize, usize) -> bool,
        mut visit: impl FnMut(&[(usize, usize)]),
    ) {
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
                let owner = self.owners[slot];
                let was_written = written_ram
                    .get(&owner)
                    .is_some_and(|mask| mask & (1 << bit) != 0);
                self.lane_inputs(slot, bit, was_written)
                    .filter(move |&(pin, s, b)| {
                        self.nodes[owner].routes_lane(controls, slot, bit, pin, b)
                            && active_input(owner, pin, s, b)
                    })
                    .filter_map(move |(_, s, b)| lane(s, b))
            },
            |i| {
                let (slot, bit) = lanes[i];
                let sinks = self
                    .sinks
                    .for_slot(slot)
                    .iter()
                    .filter(move |&&(sink, pin)| active_input(sink, pin, slot, bit));
                sinks.flat_map(move |&(sink, pin)| {
                    let node = &self.nodes[sink];
                    let (out, bits) = match node.kind {
                        kind if kind.is_arithmetic() => {
                            (node.first_output, 0..usize::from(node.width))
                        }
                        Kind::BitSelector if pin == 0 => {
                            let offset = bit % usize::from(node.width);
                            (node.first_output, offset..offset + 1)
                        }
                        Kind::BitSelector => (
                            node.first_output,
                            0..usize::from(node.width.min(node.input_width)),
                        ),
                        _ if node.is_select_pin(pin) => {
                            (node.first_output, 0..usize::from(node.width))
                        }
                        Kind::Joiner => (node.first_output, pin..pin + 1),
                        Kind::Splitter => (node.first_output + bit, 0..1),
                        Kind::Transistor | Kind::ControlledBuffer if pin == 1 => {
                            (node.first_output, 0..usize::from(node.width))
                        }
                        Kind::Register if pin != 0 => {
                            (node.first_output, 0..usize::from(node.width))
                        }
                        Kind::Ram if pin != 1 => (node.first_output, 0..usize::from(node.width)),
                        Kind::Rom => (node.first_output, 0..usize::from(node.width)),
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
                            (node.first_output, bits)
                        }
                        _ => (node.first_output, bit..bit + 1),
                    };
                    let outputs = if node.kind.is_arithmetic()
                        || matches!(
                            node.kind,
                            Kind::FlipFlop | Kind::Demultiplexer | Kind::Decoder
                        ) {
                        out..out + node.output_count()
                    } else {
                        out..out + 1
                    };
                    let mask = if node.kind.ram_write_pin(pin) {
                        written_ram.get(&sink).copied().unwrap_or_default()
                    } else {
                        u128::MAX
                    };
                    let bits = bits.filter(move |&b| mask & (1 << b) != 0);
                    outputs.flat_map(move |s| {
                        bits.clone().filter_map(move |b| {
                            if node.kind.is_arithmetic()
                                && (b >= usize::from(node.output_pin_width(s - node.first_output))
                                    || !node
                                        .arithmetic_input_lanes(s - node.first_output, b, pin)
                                        .contains(&bit))
                            {
                                return None;
                            }
                            node.routes_lane(controls, s, b, pin, bit)
                                .then(|| lane(s, b))
                                .flatten()
                        })
                    })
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

/// Traverse the node graph in both directions using the same destination-pin filter.
fn visit_node_cycles(
    nodes: &[Node],
    owners: &[usize],
    sinks: &Fanout,
    accepts_input: impl Fn(usize, usize) -> bool,
    visit: impl FnMut(&[usize]),
) {
    let accepts = &accepts_input;
    visit_feedback_components(
        nodes.len(),
        |i| {
            nodes[i]
                .inputs
                .iter()
                .enumerate()
                .filter(move |(pin, _)| accepts(i, *pin))
                .filter_map(|(_, &slot)| slot.map(|slot| owners[slot]))
        },
        |i| {
            sinks
                .for_slots(nodes[i].output_slots())
                .iter()
                .filter(|&&(sink, pin)| accepts(sink, pin))
                .map(|&(sink, _)| sink)
        },
        visit,
    );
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
