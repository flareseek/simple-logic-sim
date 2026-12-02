//! Browser-independent, event-driven simulation of four-valued logic.
//! Geometry stays with the editor. Source edits preserve settled state, and
//! each budgeted advance commits complete, synchronous propagation rounds.
mod arithmetic;
mod circuit;
mod engine;
mod memory;
mod signal;

use circuit::Circuit;
use engine::Engine;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Simulator {
    engine: Engine,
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

    pub fn set_input(&mut self, id: &str, value: &str) -> Result<(), String> {
        self.engine.set_input(id, value)
    }

    /// The caller settles current inputs before requesting a common clock edge.
    pub fn toggle_clocks(&mut self) {
        self.engine.toggle_clocks();
    }

    /// Returns status, logic-gate evaluations in this slice, and loop member IDs.
    pub fn advance(&mut self, budget: u32) -> String {
        serde_json::to_string(&self.engine.advance(budget)).unwrap()
    }

    /// Returns the latest output pin values of every node changed since the
    /// last read. Output, Probe and LED components report their reading in position zero.
    pub fn take_changes(&mut self) -> String {
        self.engine.take_changes()
    }
}
