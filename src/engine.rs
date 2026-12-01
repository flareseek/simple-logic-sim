use crate::circuit::{Circuit, ExtensionType, Kind, Node};
use crate::signal::Signal;
use serde::Serialize;
use serde::ser::{SerializeMap, Serializer};

/// One checkpoint for Brent's cycle detection. Updating the distance on pin
/// writes gives exact comparisons without hashing or copying every wave.
struct Checkpoint {
    levels: Vec<Signal>,
    pending: Vec<bool>,
    count: usize,
    different: usize,
    changed_bits: Vec<u128>,
    period_limit: u64,
    age: u64,
}

impl Checkpoint {
    fn new(levels: &[Signal], pending: &[bool], count: usize, period_limit: u64) -> Self {
        Self {
            levels: levels.to_vec(),
            pending: pending.to_vec(),
            count,
            different: 0,
            changed_bits: vec![0; levels.len()],
            period_limit,
            age: 0,
        }
    }
    fn write(&mut self, slot: usize, old: Signal, new: Signal) {
        self.changed_bits[slot] |= (old.known ^ new.known) | (old.ones ^ new.ones);
        if old == self.levels[slot] {
            self.different += 1;
        } else if new == self.levels[slot] {
            self.different -= 1;
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report<'a> {
    status: &'static str,
    evaluated: u32,
    loop_nodes: &'a [String],
}

pub(crate) struct Engine {
    circuit: Circuit,
    clock: Signal,
    levels: Vec<Signal>,
    pending: Vec<bool>,
    frontier: Vec<usize>,
    cursor: usize,
    staged: Vec<(usize, Signal)>,
    dirty: Vec<bool>,
    changes: Vec<usize>,
    checkpoint: Option<Checkpoint>,
    loop_nodes: Vec<String>,
}

impl Engine {
    pub(crate) fn new(circuit: Circuit) -> Self {
        let n = circuit.nodes.len();
        let frontier: Vec<_> = circuit
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| {
                matches!(n.kind, Kind::Input | Kind::Clock)
                    || (n.kind == Kind::BitExtender
                        && n.width > n.input_width
                        && matches!(n.extension_type, ExtensionType::Zero | ExtensionType::One))
            })
            .map(|(i, _)| i)
            .collect();
        let mut pending = vec![false; n];
        for &i in &frontier {
            pending[i] = true;
        }
        Self {
            levels: vec![Signal::X; circuit.sinks.len()],
            circuit,
            clock: Signal::ZERO,
            pending,
            frontier,
            cursor: 0,
            staged: Vec::new(),
            dirty: vec![true; n],
            changes: (0..n).collect(),
            checkpoint: None,
            loop_nodes: Vec::new(),
        }
    }

    pub(crate) fn edited(&self, circuit: Circuit) -> Self {
        let mut next = Self::new(circuit);
        next.clock = self.clock;
        for &i in &next.circuit.clocks {
            next.circuit.nodes[i].source = self.clock;
        }
        next.circuit
            .restore_levels(&self.circuit, &self.levels, &self.pending, &mut next.levels);
        for i in 0..next.circuit.nodes.len() {
            // Wires may have been disconnected even when no driver changed.
            schedule(i, &mut next.pending, &mut next.frontier);
        }
        next
    }

    fn restart_wave(&mut self) {
        // No partial round has been committed. This also makes a source edit
        // between two budget slices equivalent to applying it at the boundary.
        self.cursor = 0;
        self.staged.clear();
        self.checkpoint = None;
        self.loop_nodes.clear();
    }

    pub(crate) fn set_input(&mut self, id: &str, bits: &str) -> Result<(), String> {
        let &i = self
            .circuit
            .by_id
            .get(id)
            .ok_or_else(|| format!("Unknown input '{id}'"))?;
        let node = &mut self.circuit.nodes[i];
        if node.kind != Kind::Input {
            return Err(format!("'{id}' is not an input source"));
        }
        let value = Signal::parse(bits, node.width)?;
        if value != node.source {
            node.source = value;
            self.restart_wave();
            schedule(i, &mut self.pending, &mut self.frontier);
        }
        Ok(())
    }

    pub(crate) fn toggle_clocks(&mut self) {
        self.clock = self.clock.invert();
        if self.circuit.clocks.is_empty() {
            return;
        }
        self.restart_wave();
        for &i in &self.circuit.clocks {
            let node = &mut self.circuit.nodes[i];
            node.source = self.clock;
            schedule(i, &mut self.pending, &mut self.frontier);
        }
    }

    pub(crate) fn advance(&mut self, budget: u32) -> Report<'_> {
        let mut evaluated = 0;
        for _ in 0..budget {
            if self.frontier.is_empty() || !self.loop_nodes.is_empty() {
                break;
            }
            let i = self.frontier[self.cursor];
            let node = &self.circuit.nodes[i];
            evaluate(node, &self.levels, &mut self.staged);
            evaluated += u32::from(node.kind.is_gate());
            self.cursor += 1;
            if self.cursor == self.frontier.len() {
                self.commit_wave();
            }
        }
        let status = if !self.loop_nodes.is_empty() {
            "oscillating"
        } else if self.frontier.is_empty() {
            "stable"
        } else {
            "running"
        };
        Report {
            status,
            evaluated,
            loop_nodes: &self.loop_nodes,
        }
    }

    fn commit_wave(&mut self) {
        self.circuit
            .resolve_latch_races(&mut self.staged, &self.levels);
        for i in self.frontier.drain(..) {
            self.pending[i] = false;
        }
        self.cursor = 0;
        for (slot, new) in self.staged.drain(..) {
            if self.levels[slot] == new {
                continue;
            }
            let owner = self.circuit.owners[slot];
            if let Some(checkpoint) = &mut self.checkpoint {
                checkpoint.write(slot, self.levels[slot], new);
            }
            self.levels[slot] = new;
            schedule(owner, &mut self.dirty, &mut self.changes);
            for &(sink, _) in &self.circuit.sinks[slot] {
                if self.circuit.nodes[sink].kind.is_observer() {
                    schedule(sink, &mut self.dirty, &mut self.changes);
                } else {
                    schedule(sink, &mut self.pending, &mut self.frontier);
                }
            }
        }
        self.check_feedback();
    }

    fn check_feedback(&mut self) {
        // Every self-sustaining cycle has at least one active member each wave.
        // DAG-only circuits and inactive latches pay no snapshot cost.
        if !self
            .frontier
            .iter()
            .any(|&i| self.circuit.feedback[i].is_some())
        {
            self.checkpoint = None;
            return;
        }
        let mut next_limit = 1;
        if let Some(c) = &mut self.checkpoint {
            c.age += 1;
            if c.different == 0
                && c.count == self.frontier.len()
                && self.frontier.iter().all(|&i| c.pending[i])
            {
                self.loop_nodes = self.circuit.oscillating_nodes(&c.changed_bits);
                return;
            }
            if c.age < c.period_limit {
                return;
            }
            next_limit = c.period_limit.saturating_mul(2);
        }
        self.checkpoint = Some(Checkpoint::new(
            &self.levels,
            &self.pending,
            self.frontier.len(),
            next_limit,
        ));
    }

    pub(crate) fn take_changes(&mut self) -> String {
        let mut bytes = Vec::new();
        let mut writer = serde_json::Serializer::new(&mut bytes);
        let mut map = writer.serialize_map(Some(self.changes.len())).unwrap();
        for i in self.changes.drain(..) {
            self.dirty[i] = false;
            let node = &self.circuit.nodes[i];
            // An observer reads the committed driver even when propagation pauses mid-cycle.
            // Its own unused signal slot supplies X when the input is disconnected.
            let first = if node.kind.is_observer() {
                node.inputs[0].unwrap_or(node.first)
            } else {
                node.first
            };
            let values: Vec<_> = self.levels[first..first + node.outputs()]
                .iter()
                .map(|s| s.binary(node.output_width()))
                .collect();
            map.serialize_entry(&node.id, &values).unwrap();
        }
        map.end().unwrap();
        String::from_utf8(bytes).expect("serde_json emits UTF-8")
    }
}

fn schedule(i: usize, membership: &mut [bool], list: &mut Vec<usize>) {
    if !membership[i] {
        list.push(i);
        membership[i] = true;
    }
}

fn evaluate(node: &Node, levels: &[Signal], staged: &mut Vec<(usize, Signal)>) {
    let input = |pin: usize| {
        node.inputs[pin]
            .map(|slot| levels[slot])
            .unwrap_or(Signal::X)
    };
    let fold_inputs =
        |op: fn(Signal, Signal) -> Signal| (1..node.inputs.len()).map(input).fold(input(0), op);
    let mut emit = |pin: usize, new: Signal| {
        let slot = node.first + pin;
        if levels[slot] != new {
            staged.push((slot, new));
        }
    };
    let out = match node.kind {
        Kind::Input | Kind::Clock => node.source,
        Kind::Output | Kind::Probe | Kind::Led => return,
        Kind::Not => input(0).invert(),
        Kind::And => fold_inputs(Signal::and),
        Kind::Nand => fold_inputs(Signal::and).invert(),
        Kind::Or => fold_inputs(Signal::or),
        Kind::Nor => fold_inputs(Signal::or).invert(),
        Kind::Xor => fold_inputs(Signal::xor),
        Kind::Xnor => fold_inputs(Signal::xor).invert(),
        Kind::BitExtender => {
            let data = input(0);
            let fill = match node.extension_type {
                ExtensionType::Zero => Signal::ZERO,
                ExtensionType::One => Signal::ZERO.invert(),
                ExtensionType::Sign => data.bit(usize::from(node.input_width - 1)),
                ExtensionType::Input => input(1),
            };
            data.resize(node.input_width, node.width, fill)
        }
        Kind::Splitter => {
            let bus = input(0);
            for i in 0..node.outputs() {
                emit(i, bus.bit(i));
            }
            return;
        }
        Kind::Joiner => {
            let mut bus = Signal::X;
            for i in 0..usize::from(node.width) {
                let bit = input(i);
                bus.ones |= bit.ones << i;
                bus.known |= bit.known << i;
            }
            bus
        }
    };
    emit(0, out);
}
