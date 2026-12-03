//! Schedule and commit simultaneous propagation waves, within each requested work budget.
mod binary;

use crate::circuit::{Circuit, ExtensionType, Kind, WiringTiming};
use crate::memory::{Sampling, StorageUpdate};
use crate::observe::{AudioTiming, Observers};
use crate::signal::Signal;
use serde::Serialize;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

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
        *changed_bits |= old.changed_bits(new);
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
    edges_advanced: u32,
    frame_ready: bool,
    audio_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    stop_reason: Option<&'static str>,
}

#[derive(Clone, Copy)]
pub(crate) enum RunMode {
    EdgeLimit,
    TimedEdges,
    ClockedEdges,
    Frame,
    FrameOrAudio,
}

struct Waves {
    pending: Vec<bool>,
    frontier: Vec<usize>,
    wiring: Vec<usize>,
    // Mixed adapters can be in both queues. Their timed visit remains pending
    // after their immediate lanes settle, including across partial advances.
    mixed_wiring: HashSet<usize>,
}

impl Waves {
    fn schedule(&mut self, i: usize, timing: WiringTiming) {
        match timing {
            WiringTiming::Immediate => schedule(i, &mut self.pending, &mut self.wiring),
            WiringTiming::Timed => schedule(i, &mut self.pending, &mut self.frontier),
            WiringTiming::Mixed => {
                schedule(i, &mut self.pending, &mut self.frontier);
                if self.mixed_wiring.insert(i) {
                    self.wiring.push(i);
                }
            }
        }
    }

    fn finish(&mut self) {
        let wave = if self.wiring.is_empty() {
            &mut self.frontier
        } else {
            &mut self.wiring
        };
        for i in wave.drain(..) {
            self.pending[i] = false;
        }
        for i in self.mixed_wiring.drain() {
            self.pending[i] = true;
        }
    }
}

/// Pre-encoded JSON object keys stay valid for the lifetime of one topology.
struct ChangeKeys {
    bytes: Vec<u8>,
    offsets: Vec<usize>,
}

impl ChangeKeys {
    fn new(circuit: &Circuit) -> Self {
        let mut bytes = Vec::new();
        let mut offsets = Vec::with_capacity(circuit.nodes.len() + 1);
        for node in &circuit.nodes {
            offsets.push(bytes.len());
            serde_json::to_writer(&mut bytes, &node.id).unwrap();
            bytes.extend_from_slice(b":[");
        }
        offsets.push(bytes.len());
        Self { bytes, offsets }
    }

    fn get(&self, index: usize) -> &[u8] {
        &self.bytes[self.offsets[index]..self.offsets[index + 1]]
    }
}

pub(crate) struct Engine {
    circuit: Circuit,
    clock: Signal,
    edge_count: u64,
    edge_pending: bool,
    pub(crate) observers: Option<Box<Observers>>,
    levels: Vec<Signal>,
    waves: Waves,
    cursor: usize,
    staged: Vec<(usize, Signal)>,
    storage_updates: Vec<(usize, StorageUpdate)>,
    sampling: Sampling,
    dirty: Vec<bool>,
    changes: Vec<usize>,
    change_keys: ChangeKeys,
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
        let mut waves = Waves {
            pending: vec![false; n],
            frontier,
            wiring: Vec::new(),
            mixed_wiring: HashSet::new(),
        };
        for &i in &waves.frontier {
            waves.pending[i] = true;
            if circuit.nodes[i].wiring_timing == WiringTiming::Mixed {
                waves.mixed_wiring.insert(i);
                waves.wiring.push(i);
            }
        }
        Self {
            levels: vec![Signal::X; circuit.owners.len()],
            change_keys: ChangeKeys::new(&circuit),
            circuit,
            clock: Signal::ZERO,
            edge_count: 0,
            edge_pending: false,
            observers: None,
            waves,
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
        next.edge_count = self.edge_count;
        next.edge_pending = self.edge_pending;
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
        next.circuit.restore_levels(
            &self.circuit,
            &self.levels,
            &self.waves.pending,
            &mut next.levels,
        );
        // Even unchanged drivers may have new connections. Resolve all passive
        // wiring before a held latch sees a newly inserted adapter's initial X.
        next.waves.pending.fill(false);
        next.waves.frontier.clear();
        next.waves.wiring.clear();
        next.waves.mixed_wiring.clear();
        for i in 0..next.circuit.nodes.len() {
            next.waves.schedule(i, next.circuit.nodes[i].wiring_timing);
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

    fn apply_inputs(&mut self, inputs: impl IntoIterator<Item = (usize, Signal)>) {
        let mut changed = false;
        for (i, value) in inputs {
            let node = &mut self.circuit.nodes[i];
            if value != node.source {
                node.source = value;
                self.waves.schedule(i, WiringTiming::Timed);
                changed = true;
            }
        }
        if changed {
            self.restart_wave();
        }
    }

    pub(crate) fn set_input(&mut self, id: &str, bits: &str) -> Result<(), String> {
        self.apply_inputs([self.circuit.input_setting(id, bits)?]);
        Ok(())
    }

    pub(crate) fn set_inputs(&mut self, ids: &[String], bits: &str) -> Result<(), String> {
        let inputs = ids
            .iter()
            .map(|id| self.circuit.input_setting(id, bits))
            .collect::<Result<Vec<_>, _>>()?;
        self.apply_inputs(inputs);
        Ok(())
    }

    pub(crate) fn toggle_clocks(&mut self) {
        self.clock = self.clock.invert();
        self.edge_pending = true;
        if self.circuit.clocks.is_empty() {
            return;
        }
        self.restart_wave();
        for &i in &self.circuit.clocks {
            let node = &mut self.circuit.nodes[i];
            node.source = self.clock;
            self.waves.schedule(i, WiringTiming::Timed);
        }
    }

    // Charge every node visit, including sources and zero-delay wiring.
    fn propagate(&mut self, budget: u32) -> (u32, u32) {
        let mut visited = 0;
        let mut evaluated = 0;
        for _ in 0..budget {
            let wave = if self.waves.wiring.is_empty() {
                &self.waves.frontier
            } else {
                &self.waves.wiring
            };
            if wave.is_empty() || !self.loop_nodes.is_empty() {
                break;
            }
            visited += 1;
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
        (visited, evaluated)
    }

    fn status(&self) -> &'static str {
        if !self.loop_nodes.is_empty() {
            "oscillating"
        } else if self.waves.frontier.is_empty() && self.waves.wiring.is_empty() {
            "stable"
        } else {
            "running"
        }
    }

    pub(crate) fn run_edges(
        &mut self,
        max_edges: u32,
        mut budget: u32,
        mode: RunMode,
    ) -> Report<'_> {
        let audio_timing = match mode {
            RunMode::TimedEdges => AudioTiming::MasterEdge,
            RunMode::ClockedEdges => AudioTiming::PlaybackClock,
            _ => AudioTiming::Strobe,
        };
        let mut edges_advanced = 0;
        let mut evaluated = 0;
        let mut stop_reason = None;
        loop {
            let (visits, gates) = self.propagate(budget);
            budget -= visits;
            evaluated += gates;
            let status = self.status();
            if status == "running" {
                break;
            }
            let edge = std::mem::take(&mut self.edge_pending);
            if edge {
                self.edge_count += 1;
                edges_advanced += 1;
            }
            if status == "oscillating" {
                break;
            }
            if (edge || visits > 0)
                && let Some(observers) = &mut self.observers
            {
                stop_reason = observers.sample(&self.levels, self.edge_count, edge, audio_timing);
            }
            if stop_reason.is_some()
                || edges_advanced >= max_edges
                || budget == 0
                || match mode {
                    RunMode::EdgeLimit | RunMode::TimedEdges => false,
                    RunMode::ClockedEdges => self
                        .observers
                        .as_ref()
                        .is_some_and(|o| o.audio_ready(audio_timing)),
                    RunMode::Frame => self.observers.as_ref().is_some_and(|o| o.frame_ready()),
                    RunMode::FrameOrAudio => self
                        .observers
                        .as_ref()
                        .is_some_and(|o| o.frame_ready() || o.audio_ready(audio_timing)),
                }
            {
                break;
            }
            // Even an empty circuit consumes a unit. This bounds slices when
            // the clock has no fanout and there are zero nodes to evaluate.
            self.toggle_clocks();
            budget -= 1;
        }
        Report {
            status: self.status(),
            evaluated,
            loop_nodes: &self.loop_nodes,
            edges_advanced,
            frame_ready: self.observers.as_ref().is_some_and(|o| o.frame_ready()),
            audio_ready: self
                .observers
                .as_ref()
                .is_some_and(|o| o.audio_ready(audio_timing)),
            stop_reason,
        }
    }

    pub(crate) fn configure_observers(&mut self, json: &str) -> Result<(), String> {
        self.observers = Observers::configure(json, &self.circuit, &self.levels)?;
        Ok(())
    }

    pub(crate) fn set_audio_clock_hz(&mut self, hz: u32) {
        if let Some(observers) = &mut self.observers {
            observers.set_audio_clock_hz(hz);
        }
    }

    pub(crate) fn take_trace(&mut self) -> String {
        self.observers
            .as_mut()
            .map_or_else(|| "[]".to_owned(), |o| o.take_trace())
    }

    pub(crate) fn take_frame(&mut self) -> Vec<u8> {
        self.observers
            .as_mut()
            .map_or_else(Vec::new, |o| o.take_frame())
    }

    pub(crate) fn take_audio(&mut self) -> Vec<u8> {
        self.observers
            .as_mut()
            .map_or_else(Vec::new, |o| o.take_audio())
    }

    pub(crate) fn take_edge_audio(&mut self) -> Vec<u8> {
        self.observers
            .as_mut()
            .map_or_else(Vec::new, |o| o.take_edge_audio())
    }

    fn commit_wave(&mut self) {
        self.circuit.select_wiring_changes(
            &mut self.staged,
            &self.levels,
            self.waves.wiring.is_empty(),
        );
        self.circuit
            .resolve_latch_races(&mut self.staged, &self.levels);
        self.waves.finish();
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
                        *c.written_ram.entry(i).or_default() |= old.changed_bits(value);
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
            for &(sink, _) in self.circuit.sinks.for_slot(slot) {
                if self.circuit.nodes[sink].kind.is_observer() {
                    schedule(sink, &mut self.dirty, &mut self.changes);
                } else {
                    self.waves
                        .schedule(sink, self.circuit.nodes[sink].wiring_timing);
                }
            }
        }
        if !self.waves.wiring.is_empty() {
            return;
        }
        self.check_feedback();
        if self.sampling != Sampling::Running
            && (self.waves.frontier.is_empty() || !self.loop_nodes.is_empty())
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
                if let Some(pin) = node.kind.clear_pin()
                    && node.inputs[pin].is_some_and(|s| self.levels[s] != Signal::ZERO)
                {
                    self.waves.schedule(i, WiringTiming::Timed);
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
            .waves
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
                && c.same_frontier(&self.waves.frontier, &self.waves.pending)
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
            &self.waves.frontier,
            &self.waves.pending,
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
                node.inputs[0].unwrap_or(node.first_output)
            } else {
                node.first_output
            };
            if index != 0 {
                bytes.push(b',');
            }
            bytes.extend_from_slice(self.change_keys.get(i));
            for pin in 0..node.output_count() {
                if pin != 0 {
                    bytes.push(b',');
                }
                bytes.push(b'"');
                self.levels[first + pin].write_binary(node.output_pin_width(pin), &mut bytes);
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
