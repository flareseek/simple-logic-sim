//! Detect cross-coupled NAND/NOR gates and resolve simultaneous releases per bus lane.
use super::{Circuit, Fanout, Kind, Node, TransistorType};
use crate::signal::Signal;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Latches {
    // Gate output -> peers and their transparent feedback paths.
    peers: HashMap<usize, Vec<LatchPeer>>,
    // Relay output -> the NAND/NOR gate driving its feedback path.
    sources: HashMap<usize, usize>,
    groups: HashMap<usize, Vec<usize>>,
}

impl Latches {
    pub(super) fn record_component(
        &mut self,
        component: &[usize],
        nodes: &[Node],
        owners: &[usize],
        sinks: &Fanout,
        feedback: &[Option<usize>],
    ) {
        // Follow a relay only when this group supplies a single feedback
        // signal to it. The external inputs determine its behavior at release.
        let internal = |slot: usize| feedback[owners[slot]] == Some(component[0]);
        let mut parents = HashMap::new();
        let mut single_driver_nets = HashMap::new();
        let mut chain = Vec::new();
        for &i in component {
            let gate = &nodes[i];
            if matches!(gate.latch_path_kind(), Kind::Nand | Kind::Nor) {
                chain.push(gate.first_output);
                while let Some(slot) = chain.pop() {
                    for &(sink, pin) in sinks.for_slot(slot) {
                        let next = &nodes[sink];
                        if !internal(next.first_output) {
                            continue;
                        }
                        let pass = match next.latch_path_kind() {
                            Kind::Buffer | Kind::Not => true,
                            Kind::Joiner | Kind::Splitter => next.width == 1,
                            Kind::BitExtender => pin == 0 && next.width == next.input_width,
                            Kind::And | Kind::Or | Kind::Xor | Kind::Xnor => {
                                let external_sides = next
                                    .inputs
                                    .iter()
                                    .all(|s| s.is_some_and(|s| s == slot || !internal(s)));
                                external_sides && !next.cancels_known_driver(slot)
                            }
                            Kind::Transistor | Kind::ControlledBuffer => {
                                pin == 0 && next.inputs[1].is_some_and(|en| !internal(en))
                            }
                            Kind::ResolvedNet => {
                                *single_driver_nets.entry(sink).or_insert_with(|| {
                                    next.inputs
                                        .iter()
                                        .flatten()
                                        .all(|&s| s == slot || !internal(s))
                                })
                            }
                            _ => false,
                        };
                        if pass && parents.insert(next.first_output, slot).is_none() {
                            self.sources.insert(next.first_output, gate.first_output);
                            chain.push(next.first_output);
                        }
                    }
                }
            }
        }
        let origin = |slot| self.sources.get(&slot).copied().unwrap_or(slot);
        let isolated = component
            .iter()
            .filter(|&&i| !parents.contains_key(&nodes[i].first_output))
            .count()
            == 2
            && !component.iter().any(|&i| {
                let n = &nodes[i];
                matches!(n.kind, Kind::Nand | Kind::Nor)
                    && n.inputs
                        .iter()
                        .flatten()
                        .any(|&s| origin(s) == n.first_output)
            });
        for &i in component {
            let node = &nodes[i];
            if !matches!(node.kind, Kind::Nand | Kind::Nor) {
                continue;
            }
            for &slot in node.inputs.iter().flatten() {
                let peer = owners[origin(slot)];
                if is_latch_pair(node, &nodes[peer], &origin) {
                    let peers = self.peers.entry(node.first_output).or_default();
                    if peers.iter().any(|link| link.node == peer) {
                        continue;
                    }
                    let directions = [(node, &nodes[peer]), (&nodes[peer], node)].map(|(a, b)| {
                        a.inputs
                            .iter()
                            .flatten()
                            .copied()
                            .filter(|&s| origin(s) == b.first_output)
                            .map(|slot| LatchPath::from_feedback_pin(slot, &parents, nodes, owners))
                            .collect()
                    });
                    peers.push(LatchPeer {
                        node: peer,
                        isolated,
                        directions,
                    });
                }
            }
        }
        if !isolated
            && component
                .iter()
                .any(|&i| self.peers.contains_key(&nodes[i].first_output))
        {
            self.groups.insert(component[0], component.to_vec());
        }
    }
}

impl Kind {
    fn controlling_inputs(self, level: Signal) -> u128 {
        match self {
            Self::And | Self::Nand => level.zeros(),
            Self::Or | Self::Nor => level.ones(),
            _ => 0,
        }
    }
}

impl Node {
    fn latch_path_kind(&self) -> Kind {
        if matches!(self.kind, Kind::Nand | Kind::Nor)
            && self.inputs[0].is_some()
            && self.inputs.iter().all(|&slot| slot == self.inputs[0])
        {
            Kind::Not
        } else {
            self.kind
        }
    }
}

struct LatchPeer {
    node: usize,
    isolated: bool,
    directions: [Vec<LatchPath>; 2],
}

#[derive(Default)]
struct LatchPath {
    enables: Vec<(usize, Signal)>,
    other_drivers: Vec<usize>,
    side_inputs: Vec<(Kind, usize)>,
    inverted: bool,
}

impl LatchPath {
    fn from_feedback_pin(
        mut slot: usize,
        parents: &HashMap<usize, usize>,
        nodes: &[Node],
        owners: &[usize],
    ) -> Self {
        let mut path = Self::default();
        while let Some(&parent) = parents.get(&slot) {
            let part = &nodes[owners[slot]];
            match part.latch_path_kind() {
                Kind::Not => path.inverted = !path.inverted,
                Kind::And | Kind::Or | Kind::Xor | Kind::Xnor => {
                    if part.kind == Kind::Xnor {
                        path.inverted = !path.inverted;
                    }
                    path.side_inputs.extend(
                        part.inputs
                            .iter()
                            .flatten()
                            .filter(|&&s| s != parent)
                            .map(|&s| (part.kind, s)),
                    );
                }
                Kind::ControlledBuffer | Kind::Transistor => {
                    let active = if part.kind == Kind::Transistor
                        && part.transistor_type == TransistorType::P
                    {
                        Signal::ZERO
                    } else {
                        Signal::ONE
                    };
                    path.enables
                        .push((part.inputs[1].expect("external enable"), active));
                }
                Kind::ResolvedNet => path.other_drivers.extend(
                    part.inputs
                        .iter()
                        .flatten()
                        .copied()
                        .filter(|&s| s != parent),
                ),
                _ => (),
            }
            slot = parent;
        }
        path
    }

    // A straightforward race requires positive feedback from the other gate.
    // A parallel path that could transmit its inverse can change the outcome.
    fn relay_masks(&self, levels: &[Signal]) -> (u128, u128) {
        if self.enables.iter().any(|&(en, on)| levels[en] != on) {
            return (0, 0);
        }
        let released = self
            .other_drivers
            .iter()
            .fold(u128::MAX, |mask, &s| mask & levels[s].floating_bits());
        let mut conducting = released;
        let mut possibly_conducting = released;
        let mut phase = Signal {
            known: u128::MAX,
            bits: if self.inverted { u128::MAX } else { 0 },
        };
        for &(kind, slot) in &self.side_inputs {
            let control = levels[slot];
            match kind {
                Kind::And => {
                    conducting &= control.ones();
                    possibly_conducting &= !control.zeros();
                }
                Kind::Or => {
                    conducting &= control.zeros();
                    possibly_conducting &= !control.ones();
                }
                Kind::Xor | Kind::Xnor => phase = phase.xor(control),
                _ => unreachable!(),
            }
        }
        (
            conducting & phase.zeros(),
            possibly_conducting & !phase.zeros(),
        )
    }
}

impl Circuit {
    pub(crate) fn resolve_latch_races(&self, staged: &mut [(usize, Signal)], levels: &[Signal]) {
        if self.latches.peers.is_empty() {
            return;
        }
        let mut fixed_groups = HashMap::new();
        for (slot, new) in staged {
            let Some(peers) = self.latches.peers.get(slot) else {
                continue;
            };
            let gate = &self.nodes[self.owners[*slot]];
            for link in peers {
                let peer = &self.nodes[link.node];
                // Either gate can win a race out of the forbidden state (00
                // for NOR, 11 for NAND) without an assured control or complement.
                let signals = gate
                    .inputs
                    .iter()
                    .chain(peer.inputs.iter())
                    .flatten()
                    .map(|&s| levels[s]);
                let resolved = signals.fold(0, |mask, s| mask | gate.kind.controlling_inputs(s));
                // Each gate needs at least one conducting path from its peer on
                // this bit. A disabled parallel path cannot break a direct wire.
                let mut ambiguous =
                    link.directions
                        .iter()
                        .fold(new.known & !resolved, |mask, paths| {
                            let mut follows = 0;
                            let mut opposes = 0;
                            for path in paths {
                                let (positive, negative) = path.relay_masks(levels);
                                follows |= positive;
                                opposes |= negative;
                            }
                            mask & follows & !opposes
                        });
                if !link.isolated && ambiguous != 0 {
                    let group = self.feedback[self.owners[*slot]]
                        .expect("latch belongs to a feedback group");
                    let fixed = fixed_groups.entry(group).or_insert_with(|| {
                        self.fixed_levels(
                            levels,
                            self.latches.groups[&group].iter().copied(),
                            |i| self.feedback[i] == Some(group),
                        )
                    });
                    let mut bits = ambiguous;
                    while bits != 0 {
                        let bit = bits.trailing_zeros() as usize;
                        if self.control_depends_on_pair(gate, peer, bit, fixed, levels) {
                            ambiguous &= !(1 << bit);
                        }
                        bits &= bits - 1;
                    }
                }
                new.known &= !ambiguous;
                new.bits &= !ambiguous;
            }
        }
    }

    fn control_depends_on_pair(
        &self,
        a: &Node,
        b: &Node,
        bit: usize,
        fixed: &HashMap<usize, Signal>,
        levels: &[Signal],
    ) -> bool {
        let group = self.feedback[self.owners[a.first_output]];
        let mut pending = Vec::new();
        for (gate, peer) in [(a, b), (b, a)] {
            pending.extend(
                gate.inputs
                    .iter()
                    .flatten()
                    .filter(|&&s| {
                        s != peer.first_output
                            && self.latches.sources.get(&s) != Some(&peer.first_output)
                    })
                    .map(|&s| (s, bit)),
            );
        }
        let mut seen = HashSet::new();
        while let Some((slot, lane)) = pending.pop() {
            let owner = self.owners[slot];
            if self.feedback[owner] != group || !seen.insert((slot, lane)) {
                continue;
            }
            if (slot == a.first_output || slot == b.first_output) && lane == bit {
                return true;
            }
            if fixed
                .get(&slot)
                .is_some_and(|s| s.determined() & (1u128 << lane) != 0)
            {
                continue;
            }
            pending.extend(self.lane_inputs(slot, lane, true).filter_map(|(_, s, b)| {
                // Known transitions on a repeated parity input cannot select a
                // winner when the latch releases. An X can still propagate.
                let canceled =
                    self.nodes[owner].cancels_known_driver(s) && levels[s].known & (1 << b) != 0;
                (!canceled).then_some((s, b))
            }));
        }
        false
    }
}

fn is_latch_pair(a: &Node, b: &Node, origin: &impl Fn(usize) -> usize) -> bool {
    if a.first_output == b.first_output
        || a.kind != b.kind
        || !matches!(a.kind, Kind::Nor | Kind::Nand)
    {
        return false;
    }
    let cross_coupled = |gate: &Node, peer: &Node| {
        let mut inputs = gate.inputs.iter().map(|slot| slot.map(origin));
        !gate.inputs.contains(&Some(gate.first_output))
            && inputs.clone().any(|s| s == Some(peer.first_output))
            && inputs.any(|s| s != Some(peer.first_output))
    };
    cross_coupled(a, b) && cross_coupled(b, a)
}
