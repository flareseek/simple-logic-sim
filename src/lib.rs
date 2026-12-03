//! Browser-independent, event-driven simulation of four-valued logic.
//! Geometry stays with the editor. Source edits preserve settled state, and
//! each budgeted advance commits complete, synchronous propagation rounds.
mod arithmetic;
mod circuit;
mod engine;
mod memory;
mod observe;
mod signal;

use circuit::Circuit;
use engine::{Engine, RunMode};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Simulator {
    engine: Engine,
}

impl Simulator {
    fn run_report(&mut self, max_edges: u32, work_budget: u32, mode: RunMode) -> String {
        serde_json::to_string(&self.engine.run_edges(max_edges, work_budget, mode)).unwrap()
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Simulator {
    /// Validates the topology and starts every signal at X. Source settings
    /// are propagated by the first advance; each newly loaded clock starts low.
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(circuit_json: &str) -> Result<Self, String> {
        Ok(Self {
            engine: Engine::new(Circuit::parse(circuit_json)?),
        })
    }

    /// Prepares an edited topology with the current clock phase and compatible
    /// live signals. The caller can settle the candidate before replacing this simulator.
    pub fn edited(&self, circuit_json: &str) -> Result<Self, String> {
        Ok(Self {
            engine: self.engine.edited(Circuit::parse(circuit_json)?),
        })
    }

    /// Use the live controller level when deciding which feedback paths retain state.
    pub fn edited_with_input(
        &self,
        circuit_json: &str,
        id: &str,
        value: &str,
    ) -> Result<Self, String> {
        let mut circuit = Circuit::parse(circuit_json)?;
        let (i, live) = circuit.input_setting(id, value)?;
        circuit.nodes[i].source = live;
        Ok(Self {
            engine: self.engine.edited(circuit),
        })
    }

    /// Export the settled sources, synchronous storage and absolute clock position.
    pub fn binary_state(&self) -> Result<String, String> {
        self.engine.binary_state()
    }

    /// Restore a handoff for this compiler-validated synchronous topology and settle
    /// combinational outputs without advancing the clock or generating observer events.
    pub fn restore_binary_state(&mut self, json: &str) -> Result<(), String> {
        self.engine.restore_binary_state(json)
    }

    /// Already scanned 0xRRGGBB pixels of the current frame. Length is the raster cursor.
    pub fn partial_raster(&self) -> Vec<u32> {
        self.engine
            .observers
            .as_ref()
            .map_or_else(Vec::new, |o| o.partial_raster())
    }

    pub fn restore_partial_raster(&mut self, pixels: &[u32]) -> Result<(), String> {
        match &mut self.engine.observers {
            Some(o) => o.restore_partial_raster(pixels),
            None if pixels.is_empty() => Ok(()),
            None => Err("No display configured".into()),
        }
    }

    /// Held DAC level, integer resampler phase and clock cycles per second.
    /// Without an audio observer the timeline is empty.
    pub fn audio_timeline(&self) -> Vec<f64> {
        self.engine
            .observers
            .as_ref()
            .map_or_else(Vec::new, |o| o.audio_timeline())
    }

    pub fn restore_audio_timeline(&mut self, timeline: &[f64]) -> Result<(), String> {
        match &mut self.engine.observers {
            Some(o) => o.restore_audio_timeline(timeline),
            None if timeline.is_empty() => Ok(()),
            None => Err("No audio configured".into()),
        }
    }

    pub fn set_input(&mut self, id: &str, value: &str) -> Result<(), String> {
        self.engine.set_input(id, value)
    }

    /// Schedule a common value for every listed source in one propagation wave.
    pub fn set_inputs(&mut self, ids: Vec<String>, value: &str) -> Result<(), String> {
        self.engine.set_inputs(&ids, value)
    }

    /// The caller settles current inputs before requesting a common clock edge.
    pub fn toggle_clocks(&mut self) {
        self.engine.toggle_clocks();
    }

    /// Returns status, logic-gate evaluations in this slice, and loop member IDs.
    pub fn advance(&mut self, budget: u32) -> String {
        self.run_edges(0, budget)
    }

    /// Settle pending inputs or a previously started edge, then toggle at most
    /// max_edges in total. Each node visit and each new edge costs one work
    /// unit. A slice may return mid-wave and resumes on the next call. Passing
    /// zero edges drains the current work without starting another edge.
    pub fn run_edges(&mut self, max_edges: u32, work_budget: u32) -> String {
        self.run_report(max_edges, work_budget, RunMode::EdgeLimit)
    }

    /// Like run_edges, also retain the held speaker level for each settled master
    /// edge. The host plays these levels at the selected clock edge rate.
    pub fn run_timed_edges(&mut self, max_edges: u32, work_budget: u32) -> String {
        self.run_report(max_edges, work_budget, RunMode::TimedEdges)
    }

    /// Start a new 48 kHz audio timeline at the given master clock cycles per
    /// second. Zero clears the timeline. Slower clocks use run_timed_edges.
    pub fn set_audio_clock_hz(&mut self, hz: u32) -> Result<(), String> {
        if hz != 0 && hz < observe::AUDIO_RATE / 2 {
            return Err("Clocked PCM capture requires at least 24000 Hz".into());
        }
        self.engine.set_audio_clock_hz(hz);
        Ok(())
    }

    /// Preserve the DAC level between strobes and resample it at 48 kHz. Return
    /// at 512 pending samples, the edge limit, a breakpoint or the work budget.
    pub fn run_clocked_edges(&mut self, max_edges: u32, work_budget: u32) -> String {
        self.run_report(max_edges, work_budget, RunMode::ClockedEdges)
    }

    /// Also return at the first completed raster frame so the host can pace playback.
    pub fn run_to_frame(&mut self, max_edges: u32, work_budget: u32) -> String {
        self.run_report(max_edges, work_budget, RunMode::Frame)
    }

    /// Also return at a completed frame or 512 pending mono audio samples.
    pub fn run_to_output(&mut self, max_edges: u32, work_budget: u32) -> String {
        self.run_report(max_edges, work_budget, RunMode::FrameOrAudio)
    }

    /// Compile signal references against this topology and baseline their
    /// current levels. Replacing a configuration starts a fresh capture.
    pub fn configure_observers(&mut self, configuration: &str) -> Result<(), String> {
        self.engine.configure_observers(configuration)
    }

    /// Drain up to 256 transactions, oldest first. All bus values are binary
    /// strings so unknowns, floating bits and wide addresses survive transport.
    pub fn take_trace(&mut self) -> String {
        self.engine.take_trace()
    }

    /// Latest completed 256×240 RGBA frame, or an empty buffer.
    pub fn take_frame(&mut self) -> Vec<u8> {
        self.engine.take_frame()
    }

    /// Drain pending unsigned 8-bit mono samples, oldest first. Capture keeps
    /// the newest 8192 samples when the host has not read them yet.
    pub fn take_audio(&mut self) -> Vec<u8> {
        self.engine.take_audio()
    }

    /// Drain held levels from timed edges or 48 kHz PCM from clocked edges.
    /// The newest 8192 are retained.
    pub fn take_edge_audio(&mut self) -> Vec<u8> {
        self.engine.take_edge_audio()
    }

    /// Returns the latest output pin values of every node changed since the
    /// last read. Output, Probe and LED components report their reading in position zero.
    pub fn take_changes(&mut self) -> String {
        self.engine.take_changes()
    }
}
