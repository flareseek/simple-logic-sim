//! Restore the committed levels of compatible nodes when the editor changes the topology.
//! A newly closed feedback path starts unknown on just the lanes that it affects.
use super::{Circuit, Kind, Node, feedback::FeedbackControl};
use crate::memory::Sampling;
use crate::signal::Signal;
use std::collections::{HashMap, HashSet, VecDeque};

impl Kind {
    fn has_no_new_feedback_inputs<P: PartialEq, T: Ord>(
        self,
        before: impl Iterator<Item = (P, T)> + Clone,
        mut after: impl Iterator<Item = (P, T)> + Clone,
    ) -> bool {
        if before.clone().eq(after.clone()) {
            return true;
        }
        if !self.has_interchangeable_inputs() && self != Self::ResolvedNet {
            let mut existing = before;
            return after.all(|edge| existing.any(|old| old == edge));
        }
        // Gate pins are interchangeable. A repeated driver is idempotent for
        // AND/OR. On XOR/XNOR an even number of copies cancels a known driver.
        // Leaving an odd number of copies introduces feedback if it used to cancel.
        let sorted = |mut drivers: Vec<T>| {
            drivers.sort_unstable();
            drivers
        };
        let before = sorted(before.map(|(_, driver)| driver).collect());
        let after = sorted(after.map(|(_, driver)| driver).collect());
        let mut existing = before.chunk_by(|a, b| a == b);
        after.chunk_by(|a, b| a == b).all(|drivers| {
            existing.any(|old| {
                old[0] == drivers[0]
                    && (!matches!(self, Self::Xor | Self::Xnor)
                        || drivers.len().is_multiple_of(2)
                        || !old.len().is_multiple_of(2))
            })
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FeedbackPin {
    Numbered(usize),
    MuxSelect,
}

impl Node {
    // The select pin moves when a MUX is resized. Its old index can become
    // a data address or a new select pin can occupy an old data address.
    fn feedback_pin(&self, pin: usize) -> FeedbackPin {
        if self.kind == Kind::Multiplexer && pin == self.select_pin() {
            FeedbackPin::MuxSelect
        } else {
            FeedbackPin::Numbered(pin)
        }
    }

    // Compare the candidate's sources and stored words at the previous pins.
    // An edited memory image can change a control without changing any wires.
    fn retains_drive(&self, old: &Self, old_levels: &[Signal]) -> bool {
        if matches!(self.kind, Kind::Input | Kind::Clock) {
            return self.source == old_levels[old.first_output];
        }
        let mut unchanged = true;
        if let Some(storage) = &self.storage {
            storage.evaluate(
                old,
                |s| old_levels[s],
                Sampling::Hold,
                |s, value| unchanged &= value == old_levels[s],
            );
        }
        unchanged
    }
}

impl Circuit {
    fn feedback_inputs(&self, i: usize) -> impl Iterator<Item = (usize, (&str, usize))> + Clone {
        self.nodes[i]
            .inputs
            .iter()
            .enumerate()
            .filter_map(move |(pin, &input)| {
                let slot = input?;
                let driver = self.owners[slot];
                (!self.nodes[i].kind.ram_write_pin(pin)
                    && self.feedback[driver] == self.feedback[i])
                    .then(|| (pin, self.pin_id(slot)))
            })
    }

    fn pin_id(&self, slot: usize) -> (&str, usize) {
        let node = &self.nodes[self.owners[slot]];
        (&node.id, slot - node.first_output)
    }

    /// A resolved net represents a wiring junction in the editable circuit.
    /// Compare its physical drivers when a live edit inserts or removes it.
    fn net_drivers(&self, slot: usize) -> Option<&[Option<usize>]> {
        let node = &self.nodes[self.owners[slot]];
        (node.kind == Kind::ResolvedNet).then_some(&node.inputs)
    }

    fn physical_drivers(&self, slot: usize) -> impl Iterator<Item = usize> + Clone {
        let drivers = self.net_drivers(slot);
        drivers
            .is_none()
            .then_some(slot)
            .into_iter()
            .chain(drivers.unwrap_or_default().iter().flatten().copied())
    }

    // Adding a driver to an ordinary unconnected pin refines X and cannot invalidate
    // any settled bit. Follow the old wiring to find the nodes whose levels
    // could instead be stale after an edit or a pending propagation wave.
    fn stale_before_edit(
        &self,
        previous: &Self,
        retained: &[Option<usize>],
        old_levels: &[Signal],
        old_pending: &[bool],
    ) -> Vec<bool> {
        let mut stale = old_pending.to_vec();
        for (j, old) in previous.nodes.iter().enumerate() {
            let Some(i) = self.index_with_hint(&old.id, j) else {
                stale[j] = true;
                continue;
            };
            let node = &self.nodes[i];
            stale[j] |= retained[i] != Some(j)
                || !node.same_input_layout(old)
                || node.inputs.len() != old.inputs.len()
                || !node.retains_drive(old, old_levels)
                || old
                    .inputs
                    .iter()
                    .enumerate()
                    .any(|(pin, &before)| match before {
                        Some(s) => {
                            node.inputs[pin].is_none_or(|t| self.pin_id(t) != previous.pin_id(s))
                        }
                        None => {
                            matches!(
                                (node.kind, pin),
                                (Kind::Transistor, 0)
                                    | (Kind::ControlledBuffer, 1)
                                    | (
                                        Kind::Adder
                                            | Kind::Subtractor
                                            | Kind::Multiplier
                                            | Kind::Divider,
                                        2
                                    )
                            ) && node.inputs[pin].is_some()
                        }
                    });
        }
        previous.mark_downstream(&mut stale);
        stale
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
        for (i, node) in self.nodes.iter().enumerate() {
            let unchanged = retained[i].is_some_and(|j| {
                let old = &previous.nodes[j];
                !old_pending[j]
                    && node.same_input_layout(old)
                    && !self.feedback[i].is_some_and(|g| changed_groups[g])
                    && node.retains_drive(old, old_levels)
                    && node
                        .inputs
                        .iter()
                        .map(|p| p.map(|s| self.pin_id(s)))
                        .eq(old.inputs.iter().map(|p| p.map(|s| previous.pin_id(s))))
            });
            affected[i] = !unchanged;
        }
        self.mark_downstream(&mut affected);
        affected
    }

    fn mark_downstream(&self, affected: &mut [bool]) {
        let mut work: Vec<_> = (0..affected.len()).filter(|&i| affected[i]).collect();
        while let Some(i) = work.pop() {
            let node = &self.nodes[i];
            for &(sink, _) in self.sinks.for_slots(node.output_slots()) {
                if !affected[sink] {
                    affected[sink] = true;
                    work.push(sink);
                }
            }
        }
    }

    // Initialize new junctions and new drivers on existing junctions from
    // their retained inputs before an artificial X can reach a held latch.
    fn seed_new_bus_parts(
        &self,
        mut work: Vec<usize>,
        retained: &[Option<usize>],
        levels: &mut [Signal],
    ) {
        let mut fresh = vec![false; self.nodes.len()];
        let mut queue = VecDeque::new();
        while let Some(i) = work.pop() {
            if fresh[i] || retained[i].is_some() {
                continue;
            }
            fresh[i] = true;
            queue.push_back(i);
            work.extend(
                self.nodes[i]
                    .inputs
                    .iter()
                    .flatten()
                    .map(|&s| self.owners[s]),
            );
        }
        let mut pending = fresh.clone();
        let mut changes = Vec::new();
        while let Some(i) = queue.pop_front() {
            pending[i] = false;
            self.nodes[i].evaluate(
                |s| levels[s],
                Sampling::Hold,
                |s, value| {
                    if levels[s] != value {
                        changes.push((s, value));
                    }
                },
            );
            for (s, value) in changes.drain(..) {
                levels[s] = value;
                for &(sink, _) in self.sinks.for_slot(s) {
                    if fresh[sink] && !pending[sink] {
                        pending[sink] = true;
                        queue.push_back(sink);
                    }
                }
            }
        }
    }

    /// Seed compatible outputs and return the feedback groups with new input paths.
    fn copy_retained_levels(
        &self,
        previous: &Self,
        old_levels: &[Signal],
        retained: &[Option<usize>],
        levels: &mut [Signal],
    ) -> Vec<bool> {
        let mut new_feedback = vec![false; self.nodes.len()];
        let mut retains_storage = false;
        let mut new_bus_parts = Vec::new();
        for (i, &old) in retained.iter().enumerate() {
            let node = &self.nodes[i];
            if let Some(j) = old {
                levels[node.output_slots()]
                    .copy_from_slice(&old_levels[previous.nodes[j].output_slots()]);
            } else if matches!(node.kind, Kind::Input | Kind::Clock) {
                // New sources already have a drive level when connected. An
                // artificial X here could disturb live storage on the first wave.
                levels[node.first_output] = node.source;
            } else if node.kind == Kind::ResolvedNet
                || self
                    .sinks
                    .for_slots(node.output_slots())
                    .iter()
                    .any(|&(sink, _)| self.nodes[sink].kind == Kind::ResolvedNet)
            {
                new_bus_parts.push(i);
            }
            if let Some(group) = self.feedback[i] {
                let old_member = old.filter(|&j| previous.feedback[j].is_some());
                retains_storage |= old_member.is_some();
                let retained_feedback = old_member.is_some_and(|j| {
                    node.same_input_layout(&previous.nodes[j])
                        && node.kind.has_no_new_feedback_inputs(
                            previous.feedback_inputs(j),
                            self.feedback_inputs(i),
                        )
                });
                new_feedback[group] |= !retained_feedback;
            }
        }
        if retains_storage && !new_bus_parts.is_empty() {
            self.seed_new_bus_parts(new_bus_parts, retained, levels);
        }
        new_feedback
    }

    fn fixed_edit_controls(
        &self,
        levels: &[Signal],
        affected: impl Fn(usize) -> bool,
    ) -> (HashMap<usize, Signal>, HashMap<usize, FeedbackControl>) {
        let fixed = self.fixed_levels(
            levels,
            (0..self.nodes.len()).filter(|&i| affected(i)),
            &affected,
        );
        let controls = self.feedback_controls(|slot| {
            if affected(self.owners[slot]) {
                fixed.get(&slot).copied().unwrap_or_default()
            } else {
                levels[slot]
            }
        });
        (fixed, controls)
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
            .enumerate()
            .map(|(index, node)| {
                previous.index_with_hint(&node.id, index).filter(|&i| {
                    let old = &previous.nodes[i];
                    old.kind == node.kind
                        && old.width == node.width
                        && old.output_count() == node.output_count()
                })
            })
            .collect();
        let new_feedback = self.copy_retained_levels(previous, old_levels, &retained, levels);
        if !new_feedback.contains(&true) {
            return;
        }
        let stale = self.stale_before_edit(previous, &retained, old_levels, old_pending);
        let mut changed = vec![false; self.nodes.len()];
        for (i, &old) in retained.iter().enumerate() {
            if let (Some(j), Some(group)) = (old, self.feedback[i]) {
                changed[group] |= new_feedback[group] && stale[j];
            }
        }
        if !changed.contains(&true) {
            return;
        }

        // A new return path can introduce storage that the old circuit did not have.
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
        let mut old_controls = HashMap::new();
        let mut new_controls = HashMap::new();
        if old_groups.contains(&true) {
            let affected =
                self.edit_affected_nodes(previous, old_levels, old_pending, &retained, &changed);
            let old_affected = |j: usize| {
                self.index_with_hint(&previous.nodes[j].id, j)
                    .is_none_or(|i| affected[i])
            };
            let new_fixed;
            (new_fixed, new_controls) = self.fixed_edit_controls(levels, |i| affected[i]);
            let old_fixed;
            (old_fixed, old_controls) = previous.fixed_edit_controls(old_levels, old_affected);
            for (i, &old) in retained.iter().enumerate() {
                let Some(j) = old else {
                    // A freshly added, disabled transistor cannot create a new
                    // feedback path even if its source is wired back to Q.
                    if self.feedback[i].is_some_and(|g| changed[g]) {
                        let node = &self.nodes[i];
                        for slot in node.output_slots() {
                            if let Some(fixed) = new_fixed.get(&slot) {
                                blocked.push((slot, None, fixed.determined()));
                            }
                        }
                    }
                    continue;
                };
                if !self.feedback[i].is_some_and(|g| changed[g])
                    && !previous.feedback[j].is_some_and(|g| old_groups[g])
                {
                    continue;
                }
                let node = &self.nodes[i];
                for pin in 0..node.output_count() {
                    let slot = node.first_output + pin;
                    let old_slot = previous.nodes[j].first_output + pin;
                    let bits = if affected[i] {
                        new_fixed
                            .get(&slot)
                            .copied()
                            .unwrap_or_default()
                            .determined()
                            & old_fixed
                                .get(&old_slot)
                                .copied()
                                .unwrap_or_default()
                                .determined()
                    } else {
                        levels[slot].determined()
                    };
                    if bits != 0 {
                        blocked.push((slot, Some(old_slot), bits));
                    }
                }
            }
        }
        let mut candidates = HashSet::new();
        for (i, node) in self.nodes.iter().enumerate() {
            if !matches!(node.kind, Kind::Xor | Kind::Xnor)
                || !self.feedback[i].is_some_and(|group| changed[group])
            {
                continue;
            }
            for &slot in node.inputs.iter().flatten() {
                if node.cancels_known_driver(slot) {
                    candidates.insert((i, slot));
                }
            }
        }
        // The fast reset is safe for uniform gate wiring. A junction may have
        // been inserted into an existing return path, so compare its drivers.
        let requires_lane_comparison = |c: &Circuit, groups: &[bool]| {
            c.nodes.iter().enumerate().any(|(i, n)| {
                (matches!(
                    n.kind,
                    Kind::Joiner
                        | Kind::BitExtender
                        | Kind::Transistor
                        | Kind::ControlledBuffer
                        | Kind::ResolvedNet
                ) || n.kind.is_plexer()
                    || n.kind.is_arithmetic()
                    || n.storage.is_some())
                    && c.feedback[i].is_some_and(|g| groups[g])
            })
        };
        if blocked.is_empty()
            && candidates.is_empty()
            && !requires_lane_comparison(self, &changed)
            && !requires_lane_comparison(previous, &old_groups)
        {
            for (i, node) in self.nodes.iter().enumerate() {
                if self.feedback[i].is_some_and(|g| changed[g]) {
                    levels[node.output_slots()].fill(Signal::X);
                }
            }
            return;
        }
        let mut new_bits = self.feedback_bits(&changed);
        let mut old_bits = previous.feedback_bits(&old_groups);
        for (slot, old_slot, bits) in blocked {
            new_bits[slot] &= !bits;
            if let Some(old_slot) = old_slot {
                old_bits[old_slot] &= !bits;
            }
        }
        // Edits settle the asynchronous read paths before any clocked writes
        // are possible. Reconnecting a RAM write pin cannot close a read loop.
        let written_ram = HashMap::new();
        let mut old_cycles = HashMap::new();
        if old_groups.contains(&true) {
            previous.visit_feedback_lanes(
                &old_bits,
                &written_ram,
                &old_controls,
                &|_, _, _, _| true,
                |cycle| old_cycles.extend(cycle.iter().map(|&lane| (lane, cycle[0]))),
            );
        }
        let old_lane = |slot: usize, bit| {
            let i = self.owners[slot];
            retained[i].map(|j| {
                (
                    previous.nodes[j].first_output + (slot - self.nodes[i].first_output),
                    bit,
                )
            })
        };
        let cycle_is_retained = |cycle: &[(usize, usize)],
                                 active_input: &dyn Fn(usize, usize, usize, usize) -> bool,
                                 require_active_before: bool| {
            let members: HashSet<_> = cycle.iter().copied().collect();
            cycle.iter().all(|&(slot, bit)| {
                if self.net_drivers(slot).is_some() {
                    return true;
                }
                let Some((prior_slot, prior_bit)) = old_lane(slot, bit) else {
                    return false;
                };
                let Some(group) = old_cycles.get(&(prior_slot, prior_bit)) else {
                    return false;
                };
                let old_node = &previous.nodes[previous.owners[prior_slot]];
                let node = &self.nodes[self.owners[slot]];
                let before = previous
                    .lane_inputs(prior_slot, prior_bit, false)
                    .filter(|&(pin, s, b)| {
                        old_node.routes_lane(&old_controls, prior_slot, prior_bit, pin, b)
                            && old_cycles.get(&(s, b)) == Some(group)
                            && (!require_active_before || !old_node.cancels_known_driver(s))
                    })
                    .flat_map(|(pin, s, b)| previous.physical_drivers(s).map(move |d| (pin, d, b)))
                    .filter(|&(_, s, b)| old_cycles.get(&(s, b)) == Some(group))
                    .map(|(pin, s, b)| (old_node.feedback_pin(pin), Some((s, b))));
                let mut after = self
                    .lane_inputs(slot, bit, false)
                    .filter(|&(pin, s, b)| {
                        node.routes_lane(&new_controls, slot, bit, pin, b)
                            && active_input(self.owners[slot], pin, s, b)
                    })
                    .filter(|(_, s, b)| members.contains(&(*s, *b)))
                    .flat_map(|(pin, s, b)| self.physical_drivers(s).map(move |d| (pin, d, b)))
                    .filter(|&(_, s, b)| members.contains(&(s, b)))
                    .map(|(pin, s, b)| (node.feedback_pin(pin), old_lane(s, b)));
                // With no select feedback, a MUX can return the held bit through
                // any eligible data pin tied to the same physical driver.
                if node.kind == Kind::Multiplexer
                    && !before.clone().any(|(pin, _)| pin == FeedbackPin::MuxSelect)
                    && !after.clone().any(|(pin, _)| pin == FeedbackPin::MuxSelect)
                {
                    let drivers: HashSet<_> = before.map(|(_, driver)| driver).collect();
                    return after.all(|(_, driver)| drivers.contains(&driver));
                }
                node.kind.has_no_new_feedback_inputs(before, after)
            })
        };
        // An adapter can start copying a held bit onto two parity inputs.
        // Identify the storage that survives independently of such returns.
        // Only its known lanes may justify cancellation during a live edit.
        let mut canceled = HashSet::new();
        if !candidates.is_empty() && !old_cycles.is_empty() {
            let mut unsettled = old_pending.to_vec();
            if unsettled.contains(&true) {
                previous.mark_downstream(&mut unsettled);
            }
            let was_known = |slot, bit| {
                old_lane(slot, bit).is_some_and(|(s, b)| {
                    !unsettled[previous.owners[s]] && old_levels[s].known & (1u128 << b) != 0
                })
            };
            let active = |sink, _pin, driver, bit| {
                !candidates.contains(&(sink, driver)) || !was_known(driver, bit)
            };
            let mut anchors = HashSet::new();
            let mut unstable_groups = HashSet::new();
            self.visit_feedback_lanes(&new_bits, &written_ram, &new_controls, &active, |cycle| {
                if cycle_is_retained(cycle, &active, true) {
                    anchors.extend(cycle.iter().copied().filter(|&(s, b)| was_known(s, b)));
                } else {
                    unstable_groups.insert(self.feedback[self.owners[cycle[0].0]]);
                }
            });
            for (sink, driver) in candidates {
                if unstable_groups.contains(&self.feedback[sink]) {
                    continue;
                }
                let node = &self.nodes[self.owners[driver]];
                let width = node.output_pin_width(driver - node.first_output);
                for bit in 0..usize::from(width) {
                    let mut lane = (driver, bit);
                    let mut seen = HashSet::new();
                    while was_known(lane.0, lane.1) && seen.insert(lane) {
                        if anchors.contains(&lane) {
                            canceled.insert((sink, driver, bit));
                            break;
                        }
                        let node = &self.nodes[self.owners[lane.0]];
                        if !matches!(
                            node.kind,
                            Kind::Joiner | Kind::Splitter | Kind::BitExtender | Kind::Buffer
                        ) {
                            break;
                        }
                        let Some((_, s, b)) = self.lane_inputs(lane.0, lane.1, false).next() else {
                            break;
                        };
                        lane = (s, b);
                    }
                }
            }
        }
        let active = |sink, _pin, driver, bit| !canceled.contains(&(sink, driver, bit));
        self.visit_feedback_lanes(&new_bits, &written_ram, &new_controls, &active, |cycle| {
            if !cycle_is_retained(cycle, &active, false) {
                for &(slot, bit) in cycle {
                    levels[slot].known &= !(1 << bit);
                    levels[slot].bits &= !(1 << bit);
                }
            }
        });
    }
}
