use crate::circuit::{Circuit, ExtensionType, Kind};
use crate::memory::{Sampling, StorageUpdate};
use crate::signal::Signal;
use serde::Serialize;
use std::borrow::Cow;
use std::collections::HashMap;

enum CheckpointState {
    // The first write captures a pin's checkpoint level. Untouched pins still match.
    Sparse {
        written: HashMap<usize, (Signal, u128)>,
        frontier: Vec<usize>,
    },
    Dense {
        levels: Vec<Signal>,
        changed_bits: Vec<u128>,
        pending: Vec<bool>,
    },
}

/// One checkpoint for Brent's cycle detection. Updating the distance on pin
/// writes gives exact comparisons without hashing or copying every wave.
struct Checkpoint {
    state: CheckpointState,
    count: usize,
    different: usize,
    changed_known: HashMap<usize, u128>,
    // Only hidden cells that currently differ from their checkpoint value.
    // None identifies a clock observation and Some(address) a stored word.
    storage: HashMap<(usize, Option<u32>), Signal>,
    // Union of RAM word lanes changed by writes since this checkpoint.
    written_ram: HashMap<usize, u128>,
    period_limit: u64,
    age: u64,
}

impl Checkpoint {
    fn new(levels: &[Signal], frontier: &[usize], pending: &[bool], period_limit: u64) -> Self {
        // The frontier estimates how many pins will change. Use a sparse log
        // below roughly 1/32 activity to avoid copying a mostly idle circuit.
        let state = if frontier.len() <= levels.len() / 32 {
            CheckpointState::Sparse {
                written: HashMap::new(),
                frontier: frontier.to_vec(),
            }
        } else {
            CheckpointState::Dense {
                levels: levels.to_vec(),
                changed_bits: vec![0; levels.len()],
                pending: pending.to_vec(),
            }
        };
        Self {
            state,
            count: frontier.len(),
            different: 0,
            changed_known: HashMap::new(),
            storage: HashMap::new(),
            written_ram: HashMap::new(),
            period_limit,
            age: 0,
        }
    }
    fn storage_write(&mut self, i: usize, address: Option<u32>, old: Signal, new: Signal) {
        if old != new {
            let key = (i, address);
            if *self.storage.entry(key).or_insert(old) == new {
                self.storage.remove(&key);
            }
        }
    }

    fn write(&mut self, slot: usize, old: Signal, new: Signal) {
        let (initial, changed_bits) = match &mut self.state {
            CheckpointState::Sparse { written, .. } => {
                let (initial, changed) = written.entry(slot).or_insert((old, 0));
                (*initial, changed)
            }
            CheckpointState::Dense {
                levels,
                changed_bits,
                ..
            } => (levels[slot], &mut changed_bits[slot]),
        };
        let known = old.known ^ new.known;
        *changed_bits |= known | (old.bits ^ new.bits);
        if known != 0 {
            *self.changed_known.entry(slot).or_default() |= known;
        }
        if old == initial {
            self.different += 1;
        } else if new == initial {
            self.different -= 1;
        }
    }

    fn changed_bits(&self, slots: usize) -> Cow<'_, [u128]> {
        match &self.state {
            CheckpointState::Sparse { written, .. } => {
                let mut masks = vec![0; slots];
                for (&slot, &(_, bits)) in written {
                    masks[slot] = bits;
                }
                Cow::Owned(masks)
            }
            CheckpointState::Dense { changed_bits, .. } => Cow::Borrowed(changed_bits),
        }
    }

    fn same_frontier(&self, frontier: &[usize], pending: &[bool]) -> bool {
        self.count == frontier.len()
            && match &self.state {
                CheckpointState::Sparse {
                    frontier: saved, ..
                } => saved.iter().all(|&i| pending[i]),
                CheckpointState::Dense { pending: saved, .. } => frontier.iter().all(|&i| saved[i]),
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
    wiring: Vec<usize>,
    cursor: usize,
    staged: Vec<(usize, Signal)>,
    storage_updates: Vec<(usize, StorageUpdate)>,
    sampling: Sampling,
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
                matches!(
                    n.kind,
                    Kind::Input
                        | Kind::Clock
                        | Kind::Transistor
                        | Kind::ControlledBuffer
                        | Kind::ResolvedNet
                        | Kind::BitSelector
                ) || n.kind.is_arithmetic()
                    || n.storage.is_some()
                    || (n.kind == Kind::BitExtender
                        && n.width > n.input_width
                        && matches!(n.extension_type, ExtensionType::Zero | ExtensionType::One))
            })
            .map(|(i, _)| i)
            .collect();
        let sampling = if frontier.iter().any(|&i| {
            matches!(
                circuit.nodes[i].kind,
                Kind::FlipFlop | Kind::Register | Kind::Ram
            )
        }) {
            Sampling::Hold
        } else {
            Sampling::Running
        };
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
            wiring: Vec::new(),
            cursor: 0,
            staged: Vec::new(),
            storage_updates: Vec::new(),
            sampling,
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
        for (i, node) in next.circuit.nodes.iter_mut().enumerate() {
            if let Some(storage) = &mut node.storage
                && let Some(j) = self.circuit.index_with_hint(&node.id, i)
            {
                let old = &self.circuit.nodes[j];
                if node.kind == old.kind
                    && node.width == old.width
                    && node.input_width == old.input_width
                    && node.flip_flop_type == old.flip_flop_type
                {
                    storage.restore(old.storage.as_ref().expect("storage component"));
                }
            }
        }
        next.circuit
            .restore_levels(&self.circuit, &self.levels, &self.pending, &mut next.levels);
        // Even unchanged drivers may have new connections. Resolve all passive
        // wiring before a held latch sees a newly inserted adapter's initial X.
        next.pending.fill(true);
        next.frontier.clear();
        for i in 0..next.circuit.nodes.len() {
            if next.circuit.is_immediate_wiring(i) {
                next.wiring.push(i);
            } else {
                next.frontier.push(i);
            }
        }
        next
    }

    fn restart_wave(&mut self) {
        // No partial round has been committed. Re-evaluate it in the same
        // sampling mode, including when an edit is still settling clock paths.
        self.cursor = 0;
        self.staged.clear();
        self.storage_updates.clear();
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
            let wave = if self.wiring.is_empty() {
                &self.frontier
            } else {
                &self.wiring
            };
            if wave.is_empty() || !self.loop_nodes.is_empty() {
                break;
            }
            let i = wave[self.cursor];
            let node = &self.circuit.nodes[i];
            let update = node.evaluate(
                |slot| self.levels[slot],
                self.sampling,
                |slot, new| {
                    if self.levels[slot] != new {
                        self.staged.push((slot, new));
                    }
                },
            );
            if let Some(update) = update {
                self.storage_updates.push((i, update));
            }
            evaluated += u32::from(node.kind.is_gate());
            self.cursor += 1;
            if self.cursor == wave.len() {
                self.commit_wave();
            }
        }
        let status = if !self.loop_nodes.is_empty() {
            "oscillating"
        } else if self.frontier.is_empty() && self.wiring.is_empty() {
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
        let wave = if self.wiring.is_empty() {
            &mut self.frontier
        } else {
            &mut self.wiring
        };
        for i in wave.drain(..) {
            self.pending[i] = false;
        }
        self.cursor = 0;
        for (i, change) in self.storage_updates.drain(..) {
            let node = &mut self.circuit.nodes[i];
            let storage = node.storage.as_mut().expect("storage component");
            if let Some(c) = &mut self.checkpoint {
                c.storage_write(i, None, storage.clock, change.clock);
                if let Some((address, value)) = change.write {
                    let old = storage.word(address, node.width);
                    c.storage_write(i, Some(address), old, value);
                    if node.kind == Kind::Ram {
                        *c.written_ram.entry(i).or_default() |=
                            (old.known ^ value.known) | (old.bits ^ value.bits);
                    }
                }
            }
            storage.commit(change, node.width);
        }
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
                } else if self.circuit.is_immediate_wiring(sink) {
                    // Wire junctions and bus lanes settle before gates sample an edge.
                    // Wiring on a combinational loop participates in its timed rounds.
                    schedule(sink, &mut self.pending, &mut self.wiring);
                } else {
                    schedule(sink, &mut self.pending, &mut self.frontier);
                }
            }
        }
        if !self.wiring.is_empty() {
            return;
        }
        self.check_feedback();
        if self.sampling != Sampling::Running
            && (self.frontier.is_empty() || !self.loop_nodes.is_empty())
        {
            self.finish_baseline();
        }
    }

    fn finish_baseline(&mut self) {
        // All combinational paths have settled (or completed a cycle). A newly
        // connected low clear must never erase a held word via a temporary X.
        let mut apply_clears = false;
        if self.sampling == Sampling::Hold {
            for (i, node) in self.circuit.nodes.iter().enumerate() {
                let pin = match node.kind {
                    Kind::FlipFlop => 2,
                    Kind::Register => 3,
                    _ => continue,
                };
                if node.inputs[pin].is_some_and(|s| self.levels[s] != Signal::ZERO) {
                    schedule(i, &mut self.pending, &mut self.frontier);
                    apply_clears = true;
                }
            }
        }
        self.sampling = if apply_clears {
            Sampling::ApplyClears
        } else {
            Sampling::Running
        };
        // A repeat in the preceding sampling mode is not evidence of a repeat
        // after enabling clear or capture. Resume the frontier in that case.
        self.checkpoint = None;
        self.loop_nodes.clear();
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
                && c.storage.is_empty()
                && c.same_frontier(&self.frontier, &self.pending)
            {
                self.loop_nodes = self.circuit.oscillating_nodes(
                    &self.levels,
                    &c.changed_bits(self.levels.len()),
                    &c.changed_known,
                    &c.written_ram,
                );
                return;
            }
            if c.age < c.period_limit {
                return;
            }
            next_limit = c.period_limit.saturating_mul(2);
        }
        self.checkpoint = Some(Checkpoint::new(
            &self.levels,
            &self.frontier,
            &self.pending,
            next_limit,
        ));
    }

    pub(crate) fn take_changes(&mut self) -> String {
        // Even a single-bit output needs eight bytes for `"":["0"]`, plus its ID.
        let mut bytes = Vec::with_capacity(2 + 8 * self.changes.len());
        bytes.push(b'{');
        for (index, i) in self.changes.drain(..).enumerate() {
            self.dirty[i] = false;
            let node = &self.circuit.nodes[i];
            // An observer reads the committed driver even when propagation pauses mid-cycle.
            // Its own unused signal slot supplies X when the input is disconnected.
            let first = if node.kind.is_observer() {
                node.inputs[0].unwrap_or(node.first)
            } else {
                node.first
            };
            if index != 0 {
                bytes.push(b',');
            }
            serde_json::to_writer(&mut bytes, &node.id).unwrap();
            bytes.extend_from_slice(b":[");
            for pin in 0..node.outputs() {
                if pin != 0 {
                    bytes.push(b',');
                }
                bytes.push(b'"');
                self.levels[first + pin].write_binary(node.output_width(pin), &mut bytes);
                bytes.push(b'"');
            }
            bytes.push(b']');
        }
        bytes.push(b'}');
        String::from_utf8(bytes).expect("JSON IDs and ASCII signal digits are UTF-8")
    }
}

fn schedule(i: usize, membership: &mut [bool], list: &mut Vec<usize>) {
    if !membership[i] {
        list.push(i);
        membership[i] = true;
    }
}
