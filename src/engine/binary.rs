//! Transfer state at a settled boundary of a compiler-validated synchronous circuit.
//! The topology, initial ROM/RAM images and combinational logic stay in the engine.
use super::{Engine, Kind, Sampling, Signal};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BinaryState {
    high: bool,
    edges: u64,
    registers: BTreeMap<String, u32>,
    ram: BTreeMap<String, BTreeMap<u32, u32>>,
    inputs: BTreeMap<String, u32>,
}

fn word(value: u32, width: u8) -> Signal {
    Signal {
        known: Signal::width_mask(width),
        bits: u128::from(value),
    }
}

fn fits(value: u32, width: u8) -> bool {
    width <= 32 && u128::from(value) <= Signal::width_mask(width)
}

impl Engine {
    pub(crate) fn binary_state(&self) -> Result<String, String> {
        if self.status() != "stable" || self.edge_pending {
            return Err("Binary handoff requires a settled clock edge and inputs".into());
        }
        if self.edge_count > MAX_SAFE_INTEGER {
            return Err("Edge count exceeds the binary engine's precision".into());
        }
        let mut state = BinaryState {
            high: self.clock == Signal::ONE,
            edges: self.edge_count,
            registers: BTreeMap::new(),
            ram: BTreeMap::new(),
            inputs: BTreeMap::new(),
        };
        for node in &self.circuit.nodes {
            // Observers have an unused X slot of their own and read their driver directly.
            let first = if node.kind.is_observer() {
                node.inputs[0].unwrap_or(node.first_output)
            } else {
                node.first_output
            };
            for pin in 0..node.output_count() {
                let width = node.output_pin_width(pin);
                if width > 32 || self.levels[first + pin].known != Signal::width_mask(width) {
                    return Err(format!(
                        "Nonbinary or wide signal at '{}' pin {pin}",
                        node.id
                    ));
                }
            }
            if node.kind == Kind::Input {
                state
                    .inputs
                    .insert(node.id.clone(), node.source.bits as u32);
            }
            if let Some(storage) = &node.storage {
                match node.kind {
                    Kind::Register | Kind::FlipFlop => {
                        state
                            .registers
                            .insert(node.id.clone(), storage.word(0, node.width).bits as u32);
                    }
                    Kind::Ram | Kind::Rom => {
                        let writes = storage
                            .binary_overrides(node.width)
                            .ok_or_else(|| format!("Nonbinary memory word in '{}'", node.id))?;
                        if node.kind == Kind::Ram {
                            state.ram.insert(node.id.clone(), writes);
                        }
                    }
                    _ => unreachable!(),
                }
            }
        }
        serde_json::to_string(&state).map_err(|e| e.to_string())
    }

    pub(crate) fn restore_binary_state(&mut self, json: &str) -> Result<(), String> {
        let state: BinaryState = serde_json::from_str(json).map_err(|e| e.to_string())?;
        if state.edges > MAX_SAFE_INTEGER {
            return Err("Invalid binary edge count".into());
        }
        // Validate all IDs, widths and addresses before changing any live storage.
        let (mut inputs, mut registers, mut ram) = (0, 0, 0);
        for node in &self.circuit.nodes {
            let valid = match node.kind {
                Kind::Input => {
                    inputs += 1;
                    state
                        .inputs
                        .get(&node.id)
                        .is_some_and(|&v| fits(v, node.width))
                }
                Kind::Register | Kind::FlipFlop => {
                    registers += 1;
                    state
                        .registers
                        .get(&node.id)
                        .is_some_and(|&v| fits(v, node.width))
                }
                Kind::Ram => {
                    ram += 1;
                    node.width <= 32
                        && state.ram.get(&node.id).is_some_and(|words| {
                            words.iter().all(|(&address, &value)| {
                                address < (1 << node.input_width) && fits(value, node.width)
                            })
                        })
                }
                _ => true,
            };
            if !valid {
                return Err(format!("Invalid or missing binary state for '{}'", node.id));
            }
        }
        if (inputs, registers, ram) != (state.inputs.len(), state.registers.len(), state.ram.len())
        {
            return Err("Binary state refers to a component outside this circuit".into());
        }

        self.clock = if state.high {
            Signal::ONE
        } else {
            Signal::ZERO
        };
        self.edge_count = state.edges;
        self.edge_pending = false;
        self.restart_wave();
        self.waves.frontier.clear();
        self.waves.wiring.clear();
        self.waves.pending.fill(false);
        self.waves.mixed_wiring.clear();
        self.sampling = Sampling::Hold;
        for (i, node) in self.circuit.nodes.iter_mut().enumerate() {
            match node.kind {
                Kind::Clock => node.source = self.clock,
                Kind::Input => node.source = word(state.inputs[&node.id], node.width),
                Kind::Register | Kind::FlipFlop => {
                    let storage = node.storage.as_mut().unwrap();
                    storage.commit(
                        crate::memory::StorageUpdate {
                            clock: self.clock,
                            write: Some((0, word(state.registers[&node.id], node.width))),
                        },
                        node.width,
                    );
                }
                Kind::Ram => {
                    node.storage
                        .as_mut()
                        .unwrap()
                        .replace_binary_overrides(&state.ram[&node.id], node.width);
                }
                _ => {}
            }
            self.waves.schedule(i, node.wiring_timing);
        }
        // Scheduling every node under Hold establishes storage clock baselines without
        // sampling the stale levels that belonged to the other engine's last edge.
        while self.status() == "running" {
            self.propagate(u32::MAX);
        }
        if let Some(observers) = &mut self.observers {
            observers.baseline(&self.levels);
        }
        self.dirty.fill(true);
        self.changes = (0..self.circuit.nodes.len()).collect();
        Ok(())
    }
}
