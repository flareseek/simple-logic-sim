use logic_engine::Simulator;
use serde_json::{Value, json};

fn wire(from: &str, pin: usize, to: &str, input: usize) -> Value {
    json!({"from":{"node":from,"pin":pin},"to":{"node":to,"pin":input}})
}

fn simulator(nodes: Value, wires: Vec<Value>) -> Simulator {
    Simulator::new(&json!({"nodes":nodes,"wires":wires}).to_string()).unwrap()
}

fn run(sim: &mut Simulator, edges: u32, budget: u32) -> Value {
    serde_json::from_str(&sim.run_edges(edges, budget)).unwrap()
}

fn values(sim: &mut Simulator) -> Value {
    serde_json::from_str(&sim.take_changes()).unwrap()
}

fn trace(sim: &mut Simulator) -> Vec<Value> {
    serde_json::from_str(&sim.take_trace()).unwrap()
}

fn observe(sim: &mut Simulator, config: &Value) {
    sim.configure_observers(&config.to_string()).unwrap();
}

fn stateful() -> Simulator {
    simulator(
        json!([
            {"id":"clk","kind":"Clock","width":1},
            {"id":"ff","kind":"Flip-Flop","width":1,"flipFlopType":"t"},
            {"id":"one","kind":"Input","width":1,"value":"1"},
            {"id":"ram","kind":"RAM","addressBits":1,"width":1},
            {"id":"addr","kind":"Input","width":1,"value":"0"},
            {"id":"probe","kind":"Probe","width":1}
        ]),
        vec![
            wire("clk", 0, "ff", 1),
            wire("one", 0, "ff", 0),
            wire("clk", 0, "ram", 2),
            wire("one", 0, "ram", 3),
            wire("ff", 0, "ram", 1),
            wire("addr", 0, "ram", 0),
            wire("ram", 0, "probe", 0),
        ],
    )
}

#[test]
fn work_limited_batches_match_individual_settled_clock_edges_and_ram() {
    let mut step = stateful();
    let mut batch = stateful();
    assert_eq!(run(&mut batch, 0, 1)["status"], "running");
    for count in [1, 12, 29, 14] {
        while serde_json::from_str::<Value>(&step.advance(1)).unwrap()["status"] == "running" {}
        for _ in 0..count {
            step.toggle_clocks();
            while serde_json::from_str::<Value>(&step.advance(1)).unwrap()["status"] == "running" {}
        }
        let mut left = count;
        while left > 0 {
            let report = run(&mut batch, left, 3);
            let advanced = report["edgesAdvanced"].as_u64().unwrap() as u32;
            assert!(advanced <= 1);
            left -= advanced;
        }
        assert_eq!(values(&mut batch), values(&mut step));
    }
    let mut full = stateful();
    let report = run(&mut full, 56, 10_000);
    assert_eq!(report["status"], "stable");
    assert_eq!(report["edgesAdvanced"], 56);
    assert_eq!(values(&mut full)["ram"], json!(["1"]));
}

#[test]
fn a_clock_edge_that_starts_feedback_stops_the_batch_once() {
    let mut sim = simulator(
        json!([
            {"id":"clk","kind":"Clock","width":1},
            {"id":"osc","kind":"NAND","width":1}
        ]),
        vec![wire("clk", 0, "osc", 0), wire("osc", 0, "osc", 1)],
    );
    let rep = run(&mut sim, 100, 1000);
    assert_eq!(rep["loopNodes"], json!(["osc"]));
    assert_eq!(rep["status"], "oscillating");
    assert_eq!(rep["edgesAdvanced"], 1);
    assert_eq!(run(&mut sim, 100, 1000)["edgesAdvanced"], 0);
}

#[test]
fn trace_and_conditional_breakpoint_use_the_settled_selected_pins() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    let bus = json!({"address":{"node":"addr"},"data":{"node":"probe"},
                     "rw":{"node":"ff","pin":1},"strobe":{"node":"clk"}});
    observe(
        &mut sim,
        &json!({"bus":bus,"breakpoint":{"address":"0","rw":"read","data":"1"}}),
    );
    let report = run(&mut sim, 200, 10000);
    assert_eq!(report["edgesAdvanced"], 3);
    assert_eq!(report["stopReason"], "breakpoint");
    assert_eq!(
        trace(&mut sim),
        vec![
            json!({"edge":1,"address":"0","data":"0","rw":"0"}),
            json!({"edge":3,"address":"0","data":"1","rw":"1"})
        ]
    );
    assert!(trace(&mut sim).is_empty());
    let rep = run(&mut sim, 5, 100);
    assert_eq!(rep["edgesAdvanced"], 4);
    assert_eq!(rep["stopReason"], "breakpoint");
}

#[test]
fn trace_is_bounded_and_preserves_four_state_values() {
    let mut sim = simulator(
        json!([
            {"id":"clk","kind":"Clock","width":1}, {"id":"addr","kind":"Input","width":2,"value":"XZ"},
            {"id":"data","kind":"Input","width":4,"value":"Z01X"}
        ]),
        vec![],
    );
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"bus":{"address":{"node":"addr"},"data":{"node":"data"},"rw":{"node":"clk"}},
        "breakpoint":{"address":"00"}}),
    );
    assert_eq!(run(&mut sim, 300, 10000)["edgesAdvanced"], 300);
    let rows = trace(&mut sim);
    assert_eq!(rows.len(), 256);
    assert_eq!(
        rows[0],
        json!({"edge":45,"address":"XZ","data":"Z01X","rw":"1"})
    );
    assert_eq!(rows[255]["edge"], 300);
}

#[test]
fn trigger_fires_once_per_transition_in_step_and_run() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"trigger":{"signal":{"node":"ff","pin":1},"edge":"falling"}}),
    );
    sim.toggle_clocks();
    let manual: Value = serde_json::from_str(&sim.advance(100)).unwrap();
    assert_eq!(manual["stopReason"], "trigger");
    let batched = run(&mut sim, 16, 1000);
    assert_eq!(batched["edgesAdvanced"], 4);
    assert_eq!(batched["stopReason"], "trigger");
}

#[test]
fn audio_accepts_one_to_eight_bit_samples_and_only_one_bit_clocks() {
    let mut sim = simulator(
        json!([
            {"id":"clk","kind":"Clock","width":1},
            {"id":"sample","kind":"Input","width":8},
            {"id":"wide","kind":"Input","width":9}
        ]),
        vec![],
    );
    let audio = |sample, clock| json!({"audio":{"sample":{"node":sample},"clock":{"node":clock}}});
    for sample in ["clk", "sample"] {
        observe(&mut sim, &audio(sample, "clk"));
    }
    for config in [
        audio("wide", "clk"),
        audio("clk", "sample"),
        audio("absent", "clk"),
    ] {
        assert!(sim.configure_observers(&config.to_string()).is_err());
    }
}

#[test]
fn audio_captures_every_settled_rising_edge_in_a_batch() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"audio":{"sample":{"node":"probe"},"clock":{"node":"clk"}}}),
    );
    assert_eq!(run(&mut sim, 1, 1)["status"], "running");
    assert!(sim.take_audio().is_empty());
    assert_eq!(run(&mut sim, 8, 1000)["edgesAdvanced"], 8);
    assert_eq!(sim.take_audio(), [0, 255, 0, 255]);
    assert!(sim.take_audio().is_empty());
}

#[test]
fn audio_scales_pcm_and_requires_a_known_clock_transition_even_after_rearming() {
    let mut sim = simulator(
        json!([
            {"id":"strobe","kind":"Input","width":1,"value":"1"},
            {"id":"sample","kind":"Input","width":4,"value":"0101"}
        ]),
        vec![],
    );
    run(&mut sim, 0, 100);
    let config = json!({"audio":{"sample":{"node":"sample"},"clock":{"node":"strobe"}}});
    observe(&mut sim, &config);
    for level in ["X", "1", "Z", "1", "0", "1"] {
        sim.set_input("strobe", level).unwrap();
        run(&mut sim, 0, 100);
    }
    // Changing amplitude while the strobe stays high cannot produce a sample.
    sim.set_input("sample", "Z01X").unwrap();
    run(&mut sim, 0, 100);
    for level in ["0", "1"] {
        sim.set_input("strobe", level).unwrap();
        run(&mut sim, 0, 100);
    }
    assert_eq!(sim.take_audio(), [85, 128]);
    for level in ["0", "1"] {
        sim.set_input("strobe", level).unwrap();
        run(&mut sim, 0, 100);
    }
    observe(&mut sim, &config);
    assert!(sim.take_audio().is_empty());
    run(&mut sim, 2, 100);
    assert!(sim.take_audio().is_empty());
}

#[test]
fn timed_audio_advances_once_per_settled_edge_across_work_slices() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"audio":{"sample":{"node":"probe"},"clock":{"node":"clk"}}}),
    );
    let partial: Value = serde_json::from_str(&sim.run_timed_edges(7, 1)).unwrap();
    assert_eq!(partial["edgesAdvanced"], 0);
    assert!(sim.take_edge_audio().is_empty());
    let settled: Value = serde_json::from_str(&sim.run_timed_edges(7, 1000)).unwrap();
    assert_eq!(settled["edgesAdvanced"], 7);
    assert_eq!(sim.take_edge_audio(), [0, 0, 255, 255, 0, 0, 255]);
    assert!(sim.take_edge_audio().is_empty());
    assert_eq!(sim.take_audio(), [0, 255, 0, 255]);
    run(&mut sim, 2, 100);
    assert!(sim.take_edge_audio().is_empty());
    assert_eq!(sim.take_audio(), [0]);
    sim.run_timed_edges(1, 100);
    assert_eq!(sim.take_edge_audio(), [0]);
}

#[test]
fn timed_audio_holds_the_last_strobe_through_gaps_and_input_only_changes() {
    let mut sim = simulator(
        json!([{"id":"strobe","kind":"Input","width":1,"value":"0"},
               {"id":"sample","kind":"Input","width":4,"value":"0101"}]),
        vec![],
    );
    run(&mut sim, 0, 100);
    let config = json!({"audio":{"sample":{"node":"sample"},"clock":{"node":"strobe"}}});
    observe(&mut sim, &config);
    sim.run_timed_edges(4, 100);
    assert_eq!(sim.take_edge_audio(), [128; 4]);
    sim.set_input("strobe", "1").unwrap();
    sim.run_timed_edges(0, 100);
    assert!(sim.take_edge_audio().is_empty());
    assert_eq!(sim.take_audio(), [85]);
    sim.set_input("sample", "1111").unwrap();
    sim.run_timed_edges(10_000, 20_000);
    assert_eq!(sim.take_edge_audio(), vec![85; 8192]);
    sim.run_timed_edges(2, 100);
    observe(&mut sim, &config);
    assert!(sim.take_edge_audio().is_empty());
    sim.run_timed_edges(1, 100);
    assert_eq!(sim.take_edge_audio(), [128]);
}

#[test]
fn clock_target_resamples_the_held_dac_on_the_48khz_timeline() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    let config = json!({"audio":{"sample":{"node":"probe"},"clock":{"node":"clk"}}});
    observe(&mut sim, &config);
    sim.set_audio_clock_hz(36_000).unwrap();
    let mut samples = Vec::new();
    // At 72,000 edges per second, the first six 48 kHz samples fall at
    // master edges 1.5, 3, 4.5, 6, 7.5 and 9. Every other strobe changes Q.
    for count in [2, 1, 4, 2] {
        let partial: Value = serde_json::from_str(&sim.run_clocked_edges(count, 1)).unwrap();
        assert_eq!(partial["edgesAdvanced"], 0);
        sim.run_clocked_edges(count, 1000);
        samples.extend(sim.take_edge_audio());
    }
    assert_eq!(samples, [0, 255, 255, 0, 255, 0]);
    assert!(sim.take_audio().is_empty());
    sim.run_clocked_edges(2, 100);
    sim.set_audio_clock_hz(24_000).unwrap();
    assert!(sim.take_edge_audio().is_empty());
    sim.run_clocked_edges(4, 100);
    assert_eq!(sim.take_edge_audio(), [255, 0, 0, 255]);
}

#[test]
fn megahertz_audio_batches_preserve_fractional_phase_and_discard_stale_frames() {
    let mut sim = simulator(
        json!([{"id":"strobe","kind":"Input","width":1,"value":"0"},
               {"id":"sample","kind":"Input","width":8,"value":"01010101"}]),
        vec![],
    );
    let config = json!({"audio":{"sample":{"node":"sample"},"clock":{"node":"strobe"}}});
    run(&mut sim, 0, 100);
    observe(&mut sim, &config);
    sim.set_audio_clock_hz(1_789_773).unwrap();
    let first: Value = serde_json::from_str(&sim.run_clocked_edges(99_999, 100_000)).unwrap();
    assert_eq!(first["audioReady"], true);
    // ceil(512 * 2 * 1,789,773 / 48,000)
    assert_eq!(first["edgesAdvanced"], 38_182);
    assert_eq!(sim.take_edge_audio(), [128; 512]);
    sim.set_input("strobe", "1").unwrap();
    run(&mut sim, 0, 100);
    let next: Value = serde_json::from_str(&sim.run_clocked_edges(99_999, 100_000)).unwrap();
    assert_eq!(next["edgesAdvanced"], 38_182);
    assert_eq!(sim.take_edge_audio(), [85; 512]);
    sim.run_clocked_edges(100, 1000);
    sim.set_audio_clock_hz(0).unwrap();
    assert!(sim.take_edge_audio().is_empty());
    sim.run_timed_edges(2, 100);
    assert_eq!(sim.take_edge_audio(), [85; 2]);
}

#[test]
fn undrained_audio_retains_the_latest_samples_up_to_the_buffer_limit() {
    let mut sim = simulator(
        json!([{"id":"clk","kind":"Clock","width":1},{"id":"sample","kind":"Input","width":1,"value":"0"}]),
        vec![],
    );
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"audio":{"sample":{"node":"sample"},"clock":{"node":"clk"}}}),
    );
    run(&mut sim, 2, 100);
    sim.set_input("sample", "1").unwrap();
    assert_eq!(run(&mut sim, 16_384, 100_000)["edgesAdvanced"], 16_384);
    assert_eq!(sim.take_audio(), vec![255; 8192]);
}

#[test]
fn paced_batches_stop_at_audio_chunks_and_resume_with_the_next_sample() {
    let mut sim = stateful();
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"audio":{"sample":{"node":"probe"},"clock":{"node":"clk"}}}),
    );
    for expected_edges in [1023, 1024] {
        let report: Value = serde_json::from_str(&sim.run_to_output(10_000, 100_000)).unwrap();
        assert_eq!(report["edgesAdvanced"], expected_edges);
        assert_eq!(report["audioReady"], true);
        assert_eq!(sim.take_audio(), [0, 255].repeat(256));
    }
    let frame_only: Value = serde_json::from_str(&sim.run_to_frame(2048, 100_000)).unwrap();
    assert_eq!(frame_only["edgesAdvanced"], 2048);
    assert_eq!(sim.take_audio(), [0, 255].repeat(512));
    let both = json!({"audio":{"sample":{"node":"probe"},"clock":{"node":"clk"}},
                      "display":{"pixel":{"node":"probe"},"strobe":{"node":"clk"},"frame":{"node":"clk"}}});
    observe(&mut sim, &both);
    let report: Value = serde_json::from_str(&sim.run_to_output(10_000, 100_000)).unwrap();
    assert_eq!(report["frameReady"], true);
    assert_eq!(report["audioReady"], false);
    assert_eq!(sim.take_audio(), [0]);
}

#[test]
fn pixel_strobes_capture_in_order_and_frame_sync_starts_the_next_scan() {
    let mut sim = simulator(
        json!([
            {"id":"strobe","kind":"Clock","width":1},
            {"id":"sync","kind":"Input","width":1,"value":"0"},
            {"id":"rgb","kind":"Input","width":24,"value":"000100100011010001010110"}
        ]),
        vec![],
    );
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"display":{"pixel":{"node":"rgb"},"strobe":{"node":"strobe"},"frame":{"node":"sync"}}}),
    );
    assert!(sim.take_frame().is_empty());
    run(&mut sim, 2, 100);
    sim.set_input("rgb", "111111110000000011111111").unwrap();
    run(&mut sim, 2, 100);
    assert!(sim.take_frame().is_empty());
    sim.set_input("sync", "1").unwrap();
    run(&mut sim, 0, 100);
    let frame = sim.take_frame();
    assert_eq!(frame.len(), 256 * 240 * 4);
    assert_eq!(
        &frame[..12],
        &[0x12, 0x34, 0x56, 255, 255, 0, 255, 255, 0, 0, 0, 255]
    );
    assert!(sim.take_frame().is_empty());
}

#[test]
fn coincident_sync_and_strobe_start_a_new_frame_even_in_a_large_batch() {
    let mut sim = simulator(
        json!([
            {"id":"clock","kind":"Clock","width":1},
            {"id":"color","kind":"Input","width":16,"value":"1111100000000000"}
        ]),
        vec![],
    );
    run(&mut sim, 0, 100);
    observe(
        &mut sim,
        &json!({"display":{"pixel":{"node":"color"},"strobe":{"node":"clock"},"frame":{"node":"clock"}}}),
    );
    let report: Value = serde_json::from_str(&sim.run_to_frame(100, 1000)).unwrap();
    assert_eq!(report["edgesAdvanced"], 1);
    assert_eq!(&sim.take_frame()[..4], &[0, 0, 0, 255]);
    sim.set_input("color", "ZZZZZZZZZZZZZZZZ").unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&sim.run_to_frame(100, 1000)).unwrap()["edgesAdvanced"],
        2
    );
    assert_eq!(&sim.take_frame()[..4], &[255, 0, 0, 255]);
    sim.run_to_frame(100, 1000);
    assert_eq!(&sim.take_frame()[..4], &[255, 0, 255, 255]);
}

#[test]
fn invalid_bindings_leave_the_old_capture_running_and_edits_keep_the_clock_index() {
    let netlist = json!({"nodes":[{"id":"clk","kind":"Clock","width":1}],"wires":[]}).to_string();
    let config = json!({"bus":{"address":{"node":"clk"},"data":{"node":"clk"},"rw":{"node":"clk"},
                               "strobe":{"node":"clk"},"edge":"falling"}});
    let mut sim = Simulator::new(&netlist).unwrap();
    run(&mut sim, 0, 100);
    observe(&mut sim, &config);
    run(&mut sim, 1, 100);
    assert!(
        sim.configure_observers(r#"{"trigger":{"signal":{"node":"missing"},"edge":"rising"}}"#)
            .is_err()
    );
    run(&mut sim, 1, 100);
    assert_eq!(
        trace(&mut sim),
        vec![json!({"edge":2,"address":"0","data":"0","rw":"0"})]
    );
    let mut edited = sim.edited(&netlist).unwrap();
    run(&mut edited, 0, 100);
    observe(&mut edited, &config);
    run(&mut edited, 2, 100);
    assert_eq!(trace(&mut edited)[0]["edge"], 4);
    assert!(trace(&mut sim).is_empty());
}

#[test]
fn editing_during_a_budgeted_edge_preserves_its_count_and_trace_timestamp() {
    let circuit = json!({"nodes":[{"id":"clk","kind":"Clock","width":1}],"wires":[]}).to_string();
    let mut sim = Simulator::new(&circuit).unwrap();
    run(&mut sim, 0, 10);
    let partial = run(&mut sim, 1, 1);
    assert_eq!(partial["status"], "running");
    assert_eq!(partial["edgesAdvanced"], 0);

    let mut edited = sim.edited(&circuit).unwrap();
    let settled = run(&mut edited, 0, 10);
    assert_eq!(settled["edgesAdvanced"], 1);
    assert_eq!(values(&mut edited)["clk"], json!(["1"]));

    observe(
        &mut edited,
        &json!({"bus":{"address":{"node":"clk"},"data":{"node":"clk"},"rw":{"node":"clk"}}}),
    );
    run(&mut edited, 1, 10);
    assert_eq!(
        trace(&mut edited),
        vec![json!({"edge":2,"address":"0","data":"0","rw":"0"})]
    );
}

#[test]
fn ten_thousand_edges_match_step_across_input_changes_and_ram_banks() {
    let mut manual = stateful();
    let mut fast = stateful();
    for (address, edges) in [("0", 3333), ("1", 3334), ("0", 3333)] {
        for machine in [&mut manual, &mut fast] {
            machine.set_input("addr", address).unwrap();
            assert_eq!(run(machine, 0, 100)["status"], "stable");
        }
        for _ in 0..edges {
            manual.toggle_clocks();
            assert_eq!(run(&mut manual, 0, 100)["status"], "stable");
        }
        let mut remaining = edges;
        while remaining > 0 {
            let result = run(&mut fast, remaining, 257);
            remaining -= result["edgesAdvanced"].as_u64().unwrap() as u32;
        }
        assert_eq!(values(&mut fast), values(&mut manual));
    }
    for address in ["1", "0"] {
        for machine in [&mut manual, &mut fast] {
            machine.set_input("addr", address).unwrap();
            run(machine, 0, 100);
        }
        assert_eq!(values(&mut fast), values(&mut manual));
    }
}
