use logic_engine::Simulator;
use serde_json::{Value, json};
use std::collections::HashMap;

fn node(id: &str, kind: &str, width: u8) -> Value {
    json!({ "id": id, "kind": kind, "width": width })
}
fn input(id: &str, bits: &str) -> Value {
    json!({ "id": id, "kind": "Input", "width": bits.len(), "value": bits })
}
fn gate(id: &str, kind: &str, width: u8, input_count: u8) -> Value {
    json!({ "id": id, "kind": kind, "width": width, "inputCount": input_count })
}
fn extender(id: &str, input_width: u8, width: u8, mode: &str) -> Value {
    json!({ "id": id, "kind": "Bit Extender", "width": width, "inputWidth": input_width, "extensionType": mode })
}
fn wire(a: &str, p: usize, b: &str, q: usize) -> Value {
    json!({ "from": { "node": a, "pin": p }, "to": { "node": b, "pin": q } })
}

struct Run {
    sim: Simulator,
    signals: HashMap<String, Vec<String>>,
}

impl Run {
    fn new(nodes: Vec<Value>, wires: Vec<Value>) -> Self {
        let doc = json!({ "nodes": nodes, "wires": wires });
        Self {
            sim: Simulator::new(&doc.to_string()).unwrap(),
            signals: HashMap::new(),
        }
    }
    fn settle(&mut self, budget: u32) -> (Value, u64) {
        let mut evaluated = 0;
        for _ in 0..1_000_000 {
            let report: Value = serde_json::from_str(&self.sim.advance(budget)).unwrap();
            evaluated += report["evaluated"].as_u64().unwrap();
            if report["status"] != "running" {
                self.signals.extend(
                    serde_json::from_str::<HashMap<String, Vec<String>>>(&self.sim.take_changes())
                        .unwrap(),
                );
                return (report, evaluated);
            }
        }
        panic!("Propagation never completed")
    }
    fn value(&self, id: &str) -> &str {
        &self.signals[id][0]
    }
    fn set(&mut self, id: &str, bits: &str) {
        self.sim.set_input(id, bits).unwrap();
    }
}

#[test]
fn transistor_switches_each_source_lane_for_both_polarities() {
    let source = "Z10X".repeat(32);
    let mut run = Run::new(
        vec![
            input("source", &source),
            input("gate", "0"),
            node("p", "Transistor", 128),
            json!({"id":"n","kind":"Transistor","width":128,"transistorType":"n"}),
            node("probe", "Probe", 1),
        ],
        vec![
            wire("source", 0, "p", 0),
            wire("source", 0, "n", 0),
            wire("gate", 0, "p", 1),
            wire("gate", 0, "n", 1),
            wire("n", 0, "probe", 0),
        ],
    );
    for (gate, p, n) in [
        ("0", "Z10X", "ZZZZ"),
        ("1", "ZZZZ", "Z10X"),
        ("X", "ZXXX", "ZXXX"),
        ("Z", "ZXXX", "ZXXX"),
    ] {
        run.set("gate", gate);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("p"), p.repeat(32));
        assert_eq!(run.value("n"), n.repeat(32));
        assert_eq!(run.value("probe"), n.repeat(32));
    }
}

#[test]
fn disconnected_switches_and_undriven_nets_start_floating() {
    let mut run = Run::new(
        vec![
            node("switch", "Transistor", 3),
            gate("net", "Resolved Net", 3, 2),
            node("probe", "Probe", 1),
        ],
        vec![],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("switch"), "ZZZ");
    assert_eq!(run.value("net"), "ZZZ");
    assert_eq!(run.value("probe"), "X");
}

#[test]
fn resolved_net_ignores_floating_drivers_and_marks_contention_per_bit() {
    let mut run = Run::new(
        vec![
            input("a", "Z01XZZ01"),
            input("b", "Z0101ZX0"),
            input("c", "ZZZZZ1ZZ"),
            json!({"id":"net","kind":"Resolved Net","width":8,"inputCount":300}),
        ],
        vec![
            wire("a", 0, "net", 0),
            wire("b", 0, "net", 1),
            wire("c", 0, "net", 299),
        ],
    );
    run.settle(1);
    assert_eq!(run.value("net"), "Z01X11XX");
    run.set("b", "ZZZZZZZZ");
    run.settle(1);
    assert_eq!(run.value("net"), "Z01XZ101");
}

#[test]
fn floating_bits_survive_adapters_and_observers_and_behave_as_unknown_at_gates() {
    let mut nodes = vec![
        input("data", "ZX10"),
        input("mask", "0101"),
        node("split", "Splitter", 4),
        node("join", "Joiner", 4),
        extender("sign", 4, 6, "sign"),
        node("lamp", "LED", 1),
        node("out", "Output", 6),
    ];
    let mut wires = vec![
        wire("data", 0, "split", 0),
        wire("split", 3, "lamp", 0),
        wire("join", 0, "sign", 0),
        wire("sign", 0, "out", 0),
    ];
    for pin in 0..4 {
        wires.push(wire("split", pin, "join", pin));
    }
    let cases = [
        ("NOT", "XX01"),
        ("AND", "0X00"),
        ("OR", "X111"),
        ("XOR", "XX11"),
    ];
    for (kind, _) in cases {
        nodes.push(node(kind, kind, 4));
        wires.push(wire("join", 0, kind, 0));
        if kind != "NOT" {
            wires.push(wire("mask", 0, kind, 1));
        }
    }
    let mut run = Run::new(nodes, wires);
    run.settle(1);
    assert_eq!(run.value("lamp"), "Z");
    assert_eq!(run.value("out"), "ZZZX10");
    for (kind, expected) in cases {
        assert_eq!(run.value(kind), expected, "{kind}");
    }
}

#[test]
fn transistor_validates_polarity_settings_and_pin_widths() {
    let parse = |nodes: Vec<Value>, wires: Vec<Value>| {
        Simulator::new(&json!({ "nodes": nodes, "wires": wires }).to_string())
    };
    for (kind, property, value) in [
        ("Input", "transistorType", json!("n")),
        ("Transistor", "transistorType", json!("bad")),
        ("Transistor", "transistorType", json!(0)),
        ("Transistor", "transistorType", json!({"p":null})),
        ("Transistor", "transistorType", Value::Null),
        ("Transistor", "inputCount", json!(2)),
        ("Resolved Net", "inputCount", json!(1)),
    ] {
        let mut spec = node("n", kind, 2);
        spec[property] = value;
        assert!(parse(vec![spec], vec![]).is_err());
    }
    for (bits, pin) in [("1", 0), ("10", 1), ("1", 2)] {
        assert!(
            parse(
                vec![input("src", bits), node("q", "Transistor", 2)],
                vec![wire("src", 0, "q", pin)]
            )
            .is_err()
        );
    }
    let net = gate("net", "Resolved Net", 3, 2);
    for wires in [
        vec![wire("a", 0, "net", 2)],
        vec![wire("a", 0, "net", 1), wire("b", 0, "net", 1)],
        vec![wire("small", 0, "net", 0)],
    ] {
        assert!(
            parse(
                vec![
                    net.clone(),
                    input("a", "010"),
                    input("b", "011"),
                    input("small", "0")
                ],
                wires
            )
            .is_err()
        );
    }
}

#[test]
fn editing_a_floating_source_into_feedback_starts_the_new_loop_unknown() {
    let nodes = vec![input("gate", "0"), node("p", "Transistor", 4)];
    let mut wires = vec![wire("gate", 0, "p", 1)];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    assert_eq!(run.value("p"), "ZZZZ");
    wires.push(wire("p", 0, "p", 0));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("p"), "XXXX");
}

#[test]
fn changing_floating_branches_on_a_shared_drain_preserves_a_latch() {
    let mut nodes = vec![
        input("set", "1"),
        input("off", "0"),
        input("on", "1"),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
        json!({"id":"pass","kind":"Transistor","width":1,"transistorType":"n"}),
    ];
    let base = vec![
        wire("set", 0, "nq", 0),
        wire("off", 0, "q", 0),
        wire("nq", 0, "q", 1),
        wire("q", 0, "pass", 0),
        wire("on", 0, "pass", 1),
    ];
    let mut wires = base.clone();
    wires.push(wire("pass", 0, "nq", 1));
    let mut run = Run::new(nodes.clone(), wires);
    run.settle(1);
    run.set("set", "0");
    nodes[0]["value"] = json!("0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    for branches in [&["spare"][..], &["other", "spare"], &["other"], &[]] {
        let mut parts = nodes.clone();
        let mut wires = base.clone();
        if branches.is_empty() {
            wires.push(wire("pass", 0, "nq", 1));
        } else {
            let net = branches.join("+");
            let net = format!("shared-{net}");
            parts.push(gate(&net, "Resolved Net", 1, (branches.len() + 1) as u8));
            wires.extend([wire("pass", 0, &net, 0), wire(&net, 0, "nq", 1)]);
            for (pin, &id) in branches.iter().enumerate() {
                parts.push(json!({"id":id,"kind":"Transistor","width":1,"transistorType":"n"}));
                // Even when wired to Q, a disabled branch cannot introduce storage.
                wires.extend([
                    wire("q", 0, id, 0),
                    wire("off", 0, id, 1),
                    wire(id, 0, &net, pin + 1),
                ]);
            }
        }
        run.sim = run
            .sim
            .edited(&json!({"nodes":parts,"wires":wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable", "{branches:?}");
        assert_eq!(
            (run.value("q"), run.value("nq")),
            ("1", "0"),
            "{branches:?}"
        );
    }
    // An enabled branch driving the opposite level must still contend with Q.
    nodes.push(json!({"id":"low","kind":"Transistor","width":1,"transistorType":"n"}));
    nodes.push(gate("conflict", "Resolved Net", 1, 2));
    let mut wires = base;
    wires.extend([
        wire("off", 0, "low", 0),
        wire("on", 0, "low", 1),
        wire("low", 0, "conflict", 0),
        wire("pass", 0, "conflict", 1),
        wire("conflict", 0, "nq", 1),
    ]);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("conflict"), "X");
}

#[test]
fn adding_a_released_driver_to_an_existing_shared_feedback_wire_preserves_q() {
    let mut nodes = vec![
        input("set", "0"),
        input("zero", "0"),
        input("released", "Z"),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
        gate("shared", "Resolved Net", 1, 2),
        input("enable", "0"),
    ];
    let mut wires = vec![
        wire("set", 0, "nq", 0),
        wire("zero", 0, "q", 0),
        wire("nq", 0, "q", 1),
        wire("q", 0, "shared", 0),
        wire("released", 0, "shared", 1),
        wire("shared", 0, "nq", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.set("set", "1");
    run.settle(1);
    run.set("set", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    nodes[5]["inputCount"] = json!(3);
    nodes.push(node("spare", "Controlled Buffer", 1));
    wires.extend([
        wire("spare", 0, "shared", 2),
        wire("zero", 0, "spare", 0),
        wire("enable", 0, "spare", 1),
    ]);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("spare"), "Z");
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    // Hold Q high while the spare drives zero, then release the bus again.
    run.set("set", "1");
    run.set("enable", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("shared"), "X");
    run.set("enable", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("shared"), "1");
    run.set("set", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
}

#[test]
fn newly_closing_an_enabled_return_through_a_shared_drain_starts_unknown() {
    let mut nodes = vec![
        input("on", "1"),
        input("off", "0"),
        input("select", "1"),
        node("q", "NOT", 1),
    ];
    for id in ["direct", "return"] {
        nodes.push(json!({"id":id,"kind":"Transistor","width":1,"transistorType":"n"}));
    }
    let mut wires = vec![
        wire("off", 0, "direct", 0),
        wire("select", 0, "direct", 1),
        wire("q", 0, "return", 0),
        wire("on", 0, "return", 1),
    ];
    let mut direct = wires.clone();
    direct.push(wire("direct", 0, "q", 0));
    let mut run = Run::new(nodes.clone(), direct);
    run.settle(1);
    assert_eq!(run.value("q"), "1");
    nodes[2]["value"] = json!("0");
    nodes.push(gate("net", "Resolved Net", 1, 2));
    wires.extend([
        wire("direct", 0, "net", 0),
        wire("return", 0, "net", 1),
        wire("net", 0, "q", 0),
    ]);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "X");
}

#[test]
fn feedback_diagnostics_follow_a_single_control_across_wide_bus_drivers() {
    for low_driver in [
        json!({"id":"n","kind":"Transistor","width":128,"transistorType":"n"}),
        node("n", "Controlled Buffer", 128),
    ] {
        let mut run = Run::new(
            vec![
                input("enable", "0"),
                input("vdd", &"1".repeat(128)),
                input("gnd", &"0".repeat(128)),
                node("control", "AND", 1),
                node("p", "Transistor", 128),
                low_driver,
                gate("drain", "Resolved Net", 128, 2),
                node("split", "Splitter", 128),
            ],
            vec![
                wire("enable", 0, "control", 0),
                wire("split", 127, "control", 1),
                wire("vdd", 0, "p", 0),
                wire("gnd", 0, "n", 0),
                wire("control", 0, "p", 1),
                wire("control", 0, "n", 1),
                wire("p", 0, "drain", 0),
                wire("n", 0, "drain", 1),
                wire("drain", 0, "split", 0),
            ],
        );
        assert_eq!(run.settle(16).0["status"], "stable");
        assert_eq!(run.value("drain"), "1".repeat(128));
        run.set("enable", "1");
        let report = run.settle(16).0;
        assert_eq!(
            report["loopNodes"],
            json!(["control", "p", "n", "drain", "split"])
        );
    }
}

#[test]
fn an_unknown_pulse_traveling_around_a_floating_net_is_detected_and_can_recover() {
    let mut run = Run::new(
        vec![
            input("off", "1"),
            input("extra", "Z"),
            node("p", "Transistor", 1),
            gate("net", "Resolved Net", 1, 2),
        ],
        vec![
            wire("off", 0, "p", 1),
            wire("net", 0, "p", 0),
            wire("extra", 0, "net", 0),
            wire("p", 0, "net", 1),
        ],
    );
    run.settle(4);
    run.set("off", "0");
    run.settle(4);
    assert_eq!(run.value("net"), "Z");
    run.set("extra", "X");
    run.sim.advance(1);
    run.set("extra", "Z");
    assert_eq!(run.settle(4).0["loopNodes"], json!(["p", "net"]));
    run.set("off", "1");
    assert_eq!(run.settle(4).0["status"], "stable");
    assert_eq!(run.value("net"), "Z");
}

#[test]
fn bit_extender_preserves_low_lanes_and_replicates_the_selected_fill() {
    for (mode, data, fill, expected) in [
        ("zero", "1X0", "1", "0001X0"),
        ("one", "0X1", "0", "1110X1"),
        ("sign", "1X0", "0", "1111X0"),
        ("sign", "0X1", "1", "0000X1"),
        ("sign", "X01", "1", "XXXX01"),
        ("input", "X01", "0", "000X01"),
        ("input", "1X0", "1", "1111X0"),
        ("input", "1X0", "X", "XXX1X0"),
    ] {
        let mut wires = vec![wire("data", 0, "ext", 0)];
        if mode == "input" {
            wires.push(wire("fill", 0, "ext", 1));
        }
        let mut run = Run::new(
            vec![
                input("data", data),
                input("fill", fill),
                extender("ext", 3, 6, mode),
            ],
            wires,
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("ext"), expected, "{mode}");
        if mode == "input" {
            run.set("fill", "1");
            run.settle(1);
            assert_eq!(run.value("ext"), format!("111{data}"));
        }
    }
}

#[test]
fn bit_extender_uses_eight_input_bits_and_sign_fill_by_default() {
    let mut run = Run::new(
        vec![input("data", "1X011010"), node("ext", "Bit Extender", 10)],
        vec![wire("data", 0, "ext", 0)],
    );
    run.settle(1);
    assert_eq!(run.value("ext"), "111X011010");
}

#[test]
fn bit_extender_handles_cold_floating_inputs_and_full_width_masks() {
    let mut run = Run::new(
        vec![
            extender("zero", 1, 128, "zero"),
            extender("one", 1, 128, "one"),
            input("wide", &format!("{}X01", "1".repeat(125))),
            extender("low", 128, 3, "input"),
            extender("same", 3, 3, "input"),
            input("fill", "X"),
        ],
        vec![
            wire("wide", 0, "low", 0),
            wire("fill", 0, "low", 1),
            wire("low", 0, "same", 0),
        ],
    );
    run.settle(1);
    assert_eq!(run.value("zero"), format!("{}X", "0".repeat(127)));
    assert_eq!(run.value("one"), format!("{}X", "1".repeat(127)));
    assert_eq!(run.value("low"), "X01");
    assert_eq!(run.value("same"), "X01");
}

#[test]
fn bit_extender_validates_settings_and_individual_pin_widths() {
    let parse = |nodes: Vec<Value>, wires: Vec<Value>| {
        Simulator::new(&json!({ "nodes": nodes, "wires": wires }).to_string())
    };
    let mut invalid_kind = node("ext", "Bit Extender", 8);
    invalid_kind["kind"] = json!({"Bit Extender": null});
    assert!(parse(vec![invalid_kind], vec![]).is_err());
    for (key, invalid) in [
        ("extensionType", json!("other")),
        ("extensionType", json!({"zero": null})),
        ("extensionType", Value::Null),
        ("inputWidth", json!(0)),
        ("inputWidth", json!(129)),
        ("inputWidth", json!(1.5)),
        ("inputWidth", Value::Null),
        ("inputWidth", json!("3")),
    ] {
        let mut spec = node("ext", "Bit Extender", 8);
        spec[key] = invalid;
        assert!(parse(vec![spec.clone()], vec![]).is_err(), "{spec}");
    }
    for (key, value) in [("extensionType", json!("sign")), ("inputWidth", json!(2))] {
        let mut spec = node("gate", "AND", 2);
        spec[key] = value;
        assert!(parse(vec![spec.clone()], vec![]).is_err(), "{spec}");
    }
    for (mode, pin, bits) in [
        ("one", 1, "1"),
        ("input", 1, "11"),
        ("input", 0, "111"),
        ("input", 2, "1"),
    ] {
        assert!(
            parse(
                vec![extender("ext", 2, 3, mode), input("src", bits)],
                vec![wire("src", 0, "ext", pin)]
            )
            .is_err()
        );
    }
}

#[test]
fn bit_extender_feedback_can_return_through_a_replicated_high_bit() {
    for (mode, feedback_pin) in [("sign", 0), ("input", 1)] {
        let mut run = Run::new(
            vec![
                input("en", "0"),
                node("osc", "NAND", 1),
                extender("ext", 1, 128, mode),
                node("split", "Splitter", 128),
            ],
            vec![
                wire("en", 0, "osc", 0),
                wire("osc", 0, "ext", feedback_pin),
                wire("ext", 0, "split", 0),
                wire("split", 127, "osc", 1),
            ],
        );
        assert_eq!(run.settle(4).0["status"], "stable");
        run.set("en", "1");
        let report = run.settle(4).0;
        assert_eq!(report["status"], "oscillating");
        assert_eq!(report["loopNodes"], json!(["osc", "ext", "split"]));
    }
}

#[test]
fn editing_bit_extender_fill_preserves_existing_loops_and_resets_new_ones() {
    for (return_bit, expected) in [(0, "00"), (1, "XX")] {
        let mut nodes = vec![
            input("enable", "0"),
            node("held", "AND", 1),
            extender("ext", 1, 2, "zero"),
            node("split", "Splitter", 2),
        ];
        let wires = vec![
            wire("enable", 0, "held", 0),
            wire("split", return_bit, "held", 1),
            wire("held", 0, "ext", 0),
            wire("ext", 0, "split", 0),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("enable", "1");
        run.settle(1);
        assert_eq!(run.value("ext"), "00");
        nodes[0]["value"] = json!("1");
        nodes[2]["extensionType"] = json!("sign");
        run.sim = run
            .sim
            .edited(&json!({"nodes":nodes, "wires":wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("ext"), expected);
    }
}

#[test]
fn changing_extension_fill_preserves_a_latch_behind_a_canceled_return_only() {
    for (kind, parity, asserted, neutral) in [("NOR", "XOR", "1", "0"), ("NAND", "XNOR", "0", "1")]
    {
        for (arity, oscillating, pending_reset, buffered) in [
            (2, false, false, false),
            (2, false, false, true),
            (3, false, false, false),
            (2, true, false, false),
            (2, false, true, false),
        ] {
            let mut nodes = vec![
                input("s", asserted),
                input("r", neutral),
                gate("q", kind, 1, 3),
                node("nq", kind, 1),
                extender("ext", 1, 2, "zero"),
                node("split", "Splitter", 2),
                gate("control", parity, 1, arity),
                input("enable", "0"),
                node("ring", "NAND", 1),
            ];
            let mut wires = vec![
                wire("r", 0, "q", 0),
                wire("nq", 0, "q", 1),
                wire("control", 0, "q", 2),
                wire("s", 0, "nq", 0),
                wire("q", 0, "nq", 1),
                wire("q", 0, "ext", 0),
                wire("ext", 0, "split", 0),
                wire("enable", 0, "ring", 0),
                wire("ring", 0, "ring", 1),
            ];
            let (source, lane) = if buffered {
                nodes.push(node("buf", "Buffer", 1));
                wires.push(wire("split", 1, "buf", 0));
                ("buf", 0)
            } else {
                ("split", 1)
            };
            wires.extend((0..usize::from(arity)).map(|pin| wire(source, lane, "control", pin)));
            let mut run = Run::new(nodes.clone(), wires.clone());
            run.settle(1);
            run.set("s", neutral);
            run.settle(1);
            assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));
            nodes[0]["value"] = json!(neutral);
            if oscillating {
                run.set("enable", "1");
                nodes[7]["value"] = json!("1");
                assert_eq!(run.settle(1).0["status"], "oscillating");
            }
            if pending_reset {
                run.set("r", "X");
                nodes[1]["value"] = json!("X");
            }
            nodes[4]["extensionType"] = json!("sign");
            run.sim = run
                .sim
                .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
                .unwrap();
            assert_eq!(
                run.settle(1).0["status"],
                if oscillating { "oscillating" } else { "stable" }
            );
            let expected = if arity == 2 && !pending_reset {
                (asserted, neutral)
            } else {
                ("X", "X")
            };
            assert_eq!(
                (run.value("q"), run.value("nq")),
                expected,
                "{kind}, {arity} inputs"
            );
        }
    }
    // With no prior stored bit, a newly closed XOR loop still starts unknown.
    let mut nodes = vec![
        extender("ext", 1, 2, "zero"),
        node("split", "Splitter", 2),
        node("q", "XOR", 1),
    ];
    let wires = vec![
        wire("ext", 0, "split", 0),
        wire("split", 1, "q", 0),
        wire("split", 1, "q", 1),
        wire("q", 0, "ext", 0),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    assert_eq!(run.value("q"), "0");
    nodes[0]["extensionType"] = json!("sign");
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "X");
}

#[test]
fn change_snapshots_use_each_edited_node_id_as_a_json_key() {
    let nested = r#"@part:["cpu","register"]"#;
    let renamed = "probe\\bus\n전압";
    let mut run = Run::new(vec![input(nested, "1"), input("old", "0")], vec![]);
    run.settle(10);
    assert_eq!(run.value(nested), "1");

    let edited = json!({"nodes": [input(renamed, "Z"), input(nested, "1")], "wires": []});
    let mut sim = run.sim.edited(&edited.to_string()).unwrap();
    sim.advance(10);
    let snapshot: Value = serde_json::from_str(&sim.take_changes()).unwrap();
    assert_eq!(snapshot, json!({(renamed): ["Z"], (nested): ["1"]}));

    sim.set_input(nested, "0").unwrap();
    sim.advance(10);
    let snapshot: Value = serde_json::from_str(&sim.take_changes()).unwrap();
    assert_eq!(snapshot, json!({(nested): ["0"]}));
}

#[test]
fn led_pixels_observe_the_driving_bit_in_the_same_wave() {
    let nodes = vec![
        input("source", "0"),
        node("pixel", "LED", 1),
        node("floating", "LED", 1),
    ];
    let mut run = Run::new(nodes.clone(), vec![wire("source", 0, "pixel", 0)]);
    for state in ["0", "1", "X", "1"] {
        run.set("source", state);
        let report: Value = serde_json::from_str(&run.sim.advance(1)).unwrap();
        assert_eq!(report["status"], "stable");
        let readings: Value = serde_json::from_str(&run.sim.take_changes()).unwrap();
        assert_eq!(readings["pixel"], json!([state]));
        if state == "0" {
            assert_eq!(readings["floating"], json!(["X"]));
        }
    }
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": []}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("pixel"), "X");
}

#[test]
fn led_pixels_accept_a_single_bit_input_and_cannot_drive_other_nodes() {
    for (nodes, wires, message) in [
        (vec![node("p", "LED", 2)], vec![], "width"),
        (
            vec![input("a", "01"), node("p", "LED", 1)],
            vec![wire("a", 0, "p", 0)],
            "2-bit",
        ),
        (
            vec![input("a", "0"), node("p", "LED", 1)],
            vec![wire("a", 0, "p", 1)],
            "no input pin",
        ),
        (
            vec![node("p", "LED", 1), node("q", "Output", 1)],
            vec![wire("p", 0, "q", 0)],
            "no output pin",
        ),
    ] {
        let err = Simulator::new(&json!({"nodes":nodes, "wires":wires}).to_string())
            .err()
            .unwrap();
        assert!(err.contains(message), "{err}");
    }
}

#[test]
fn probes_read_the_attached_pin_at_its_width_and_preserve_unknown_bits() {
    let mut run = Run::new(
        vec![
            input("bus", "10X0"),
            node("split", "Splitter", 4),
            node("whole", "Probe", 1),
            node("bit", "Probe", 4),
            node("floating", "Probe", 1),
        ],
        vec![
            wire("bus", 0, "split", 0),
            wire("split", 1, "bit", 0),
            wire("bus", 0, "whole", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("whole"), "10X0");
    assert_eq!(run.value("bit"), "X");
    assert_eq!(run.value("floating"), "X");
    run.set("bus", "0010");
    run.settle(1);
    assert_eq!(run.value("whole"), "0010");
    assert_eq!(run.value("bit"), "1");
    assert!(run.sim.set_input("bit", "0").is_err());
}

#[test]
fn a_probe_cannot_drive_a_wire() {
    let doc = json!({
        "nodes": [node("p", "Probe", 1), node("q", "Output", 1)],
        "wires": [wire("p", 0, "q", 0)],
    });
    let err = Simulator::new(&doc.to_string()).err().unwrap();
    assert!(err.contains("no output pin"), "{err}");
}

#[test]
fn terminals_show_the_paused_wire_level_when_an_oscillation_is_detected() {
    let mut run = Run::new(
        vec![
            input("en", "0"),
            node("q", "NAND", 1),
            node("p", "Probe", 1),
            node("out", "Output", 1),
        ],
        vec![
            wire("en", 0, "q", 0),
            wire("q", 0, "q", 1),
            wire("q", 0, "p", 0),
            wire("q", 0, "out", 0),
        ],
    );
    run.settle(1);
    assert_eq!(run.value("p"), "1");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["q"]));
    assert_eq!(run.value("p"), run.value("q"));
    assert_eq!(run.value("out"), run.value("q"));
}

#[test]
fn a_probe_reports_each_changed_source_pin_in_the_same_wave() {
    let mut run = Run::new(
        vec![
            input("bus", "00"),
            node("split", "Splitter", 2),
            node("low", "Probe", 1),
            node("high", "Probe", 1),
        ],
        vec![
            wire("bus", 0, "split", 0),
            wire("split", 0, "low", 0),
            wire("split", 1, "high", 0),
        ],
    );
    run.settle(1);
    run.set("bus", "X0");
    loop {
        let report: Value = serde_json::from_str(&run.sim.advance(1)).unwrap();
        let changes: HashMap<String, Vec<String>> =
            serde_json::from_str(&run.sim.take_changes()).unwrap();
        assert!(!changes.contains_key("low"));
        assert_eq!(
            changes.get("high").map(|p| &p[0]),
            changes.get("split").map(|p| &p[1])
        );
        run.signals.extend(changes);
        if report["status"] != "running" {
            break;
        }
    }
    assert_eq!(run.value("high"), "X");
}

#[test]
fn controlled_buffers_arbitrate_each_shared_bus_lane() {
    let width = 128;
    let mut run = Run::new(
        vec![
            input("a", &"01XZ".repeat(32)),
            input("b", &"0011".repeat(32)),
            input("en_a", "0"),
            input("en_b", "0"),
            node("drive_a", "Controlled Buffer", width),
            node("drive_b", "Controlled Buffer", width),
            node("open", "Controlled Buffer", width),
            gate("bus", "Resolved Net", width, 2),
            node("q", "Output", width),
        ],
        vec![
            wire("a", 0, "drive_a", 0),
            wire("en_a", 0, "drive_a", 1),
            wire("b", 0, "drive_b", 0),
            wire("en_b", 0, "drive_b", 1),
            wire("drive_a", 0, "bus", 0),
            wire("drive_b", 0, "bus", 1),
            wire("bus", 0, "q", 0),
        ],
    );
    for (ena, enb, expect_a, bus) in [
        ("0", "0", "ZZZZ", "ZZZZ"),
        ("1", "0", "01XX", "01XX"),
        ("1", "1", "01XX", "0XXX"),
        ("Z", "1", "ZZZZ", "0011"),
        ("X", "1", "XXXX", "XXXX"),
        ("0", "1", "ZZZZ", "0011"),
    ] {
        run.set("en_a", ena);
        run.set("en_b", enb);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("open"), "Z".repeat(128));
        assert_eq!(run.value("drive_a"), expect_a.repeat(32));
        assert_eq!(run.value("q"), bus.repeat(32));
        assert_eq!(run.value("a"), "01XZ".repeat(32));
    }
}

#[test]
fn a_released_driver_can_join_and_leave_a_held_latch_feedback_wire() {
    let nodes = vec![
        input("set", "1"),
        input("reset", "0"),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
    ];
    let mut wires = vec![
        wire("set", 0, "nq", 0),
        wire("reset", 0, "q", 0),
        wire("nq", 0, "q", 1),
    ];
    let mut original = wires.clone();
    original.push(wire("q", 0, "nq", 1));
    let mut run = Run::new(nodes.clone(), original.clone());
    run.settle(1);
    run.set("set", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    let mut nodes = nodes;
    nodes[0]["value"] = json!("0");
    let original = json!({"nodes": nodes,"wires":original});
    nodes.push(gate("bus", "Resolved Net", 1, 2));
    let mut with_buffer = nodes.clone();
    with_buffer.push(node("spare", "Controlled Buffer", 1));
    nodes.push(input("spare", "Z"));
    wires.extend([
        wire("q", 0, "bus", 0),
        wire("spare", 0, "bus", 1),
        wire("bus", 0, "nq", 1),
    ]);
    let with_input = json!({"nodes":nodes,"wires":wires});
    wires.push(wire("nq", 0, "spare", 0));
    for circuit in [
        with_input,
        original.clone(),
        json!({"nodes":with_buffer,"wires":wires}),
        original,
    ] {
        run.sim = run.sim.edited(&circuit.to_string()).unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    }
}

#[test]
fn probing_an_undriven_enable_preserves_the_latch_on_its_shared_bus() {
    let mut nodes = vec![
        input("set", "1"),
        input("zero", "0"),
        input("undriven-before", "Z"),
        node("spare", "Controlled Buffer", 1),
        gate("bus", "Resolved Net", 1, 2),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
    ];
    let mut wires = vec![
        wire("undriven-before", 0, "spare", 1),
        wire("zero", 0, "spare", 0),
        wire("spare", 0, "bus", 0),
        wire("q", 0, "bus", 1),
        wire("bus", 0, "nq", 1),
        wire("set", 0, "nq", 0),
        wire("zero", 0, "q", 0),
        wire("nq", 0, "q", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("set", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));

    // The editor names an undriven wire's synthetic source after its first sink.
    // A probe sorting before that sink changes the ID while the wire remains Z.
    nodes[0]["value"] = json!("0");
    nodes[2] = input("undriven-after", "Z");
    nodes.push(node("probe", "Probe", 1));
    wires[0] = wire("undriven-after", 0, "spare", 1);
    wires.push(wire("undriven-after", 0, "probe", 0));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes, "wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("probe"), "Z");
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
}

#[test]
fn buffer_drives_each_bus_lane_and_reads_floating_inputs_as_unknown() {
    let nodes = vec![
        input("a", &"01ZX".repeat(32)),
        node("buf", "Buffer", 128),
        node("out", "Output", 128),
    ];
    let mut wires = vec![wire("buf", 0, "out", 0)];
    let mut run = Run::new(nodes.clone(), wires.clone());
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("out"), "X".repeat(128));

    wires.push(wire("a", 0, "buf", 0));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("out"), "01XX".repeat(32));
    run.set("a", &"Z10X".repeat(32));
    let (report, evaluated) = run.settle(1);
    assert_eq!(report["status"], "stable");
    assert_eq!(evaluated, 1);
    assert_eq!(run.value("out"), "X10X".repeat(32));
}

#[test]
fn gates_match_all_three_valued_truth_tables() {
    let kinds = ["AND", "OR", "XOR", "NAND", "NOR", "XNOR", "NOT", "Buffer"];
    // Pairs are ordered 00, 01, 0X, 10, 11, 1X, X0, X1, XX.
    let results = [
        "00001X0XX",
        "01X111X1X",
        "01X10XXXX",
        "11110X1XX",
        "10X000X0X",
        "10X01XXXX",
        "111000XXX",
        "000111XXX",
    ];
    let mut nodes = vec![input("a", "0"), input("b", "0")];
    let mut wires = vec![];
    for kind in kinds {
        nodes.push(node(kind, kind, 1));
        wires.push(wire("a", 0, kind, 0));
        if !matches!(kind, "NOT" | "Buffer") {
            wires.push(wire("b", 0, kind, 1));
        }
    }
    let mut run = Run::new(nodes, wires);
    for (i, a) in ["0", "1", "X"].iter().enumerate() {
        for (j, b) in ["0", "1", "X"].iter().enumerate() {
            run.set("a", a);
            run.set("b", b);
            assert_eq!(run.settle(1).0["status"], "stable");
            for (kind, table) in kinds.iter().zip(results) {
                let idx = i * 3 + j;
                assert_eq!(run.value(kind), &table[idx..idx + 1], "{kind}({a}, {b})");
            }
        }
    }
}

#[test]
fn three_input_gates_fold_each_bit_of_all_buses() {
    let cases = [
        ("AND", "100000X0"),
        ("NAND", "011111X1"),
        ("OR", "110X1X11"),
        ("NOR", "001X0X00"),
        ("XOR", "100XXXX1"),
        ("XNOR", "011XXXX0"),
    ];
    let mut nodes = vec![
        input("a", "1100XX10"),
        input("b", "11000X10"),
        input("c", "100X10X1"),
    ];
    let mut wires = vec![];
    for (kind, _) in cases {
        nodes.push(gate(kind, kind, 8, 3));
        for (pin, source) in ["a", "b", "c"].into_iter().enumerate() {
            wires.push(wire(source, 0, kind, pin));
        }
    }
    let mut run = Run::new(nodes, wires);
    assert_eq!(run.settle(1).0["status"], "stable");
    for (kind, expected) in cases {
        assert_eq!(run.value(kind), expected, "{kind}");
    }
}

#[test]
fn only_configurable_gates_accept_an_integer_input_count_from_two_to_thirty_two() {
    let parse = |node| Simulator::new(&json!({"nodes": [node], "wires": []}).to_string());
    for count in [json!(1), json!(33), json!(2.5), json!("3"), Value::Null] {
        let mut invalid = node("gate", "AND", 1);
        invalid["inputCount"] = count;
        assert!(parse(invalid.clone()).is_err(), "{invalid}");
    }
    for kind in [
        "Input", "Output", "Clock", "Splitter", "Joiner", "NOT", "Buffer",
    ] {
        assert!(parse(gate("fixed", kind, 1, 2)).is_err(), "{kind}");
    }
    assert!(parse(gate("g", "AND", 1, 2)).is_ok());
}

#[test]
fn growing_and_shrinking_a_live_gate_recalculates_its_output() {
    let sources = [input("ones", "11"), input("mask", "10")];
    let nodes = |count| {
        [
            sources[0].clone(),
            sources[1].clone(),
            gate("g", "AND", 2, count),
        ]
    };
    let mut wires = vec![wire("ones", 0, "g", 0), wire("mask", 0, "g", 1)];
    let mut run = Run::new(nodes(2).to_vec(), wires.clone());
    run.settle(1);
    assert_eq!(run.value("g"), "10");
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes(32), "wires": wires}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("g"), "X0");
    for pin in 2..32 {
        wires.push(wire("ones", 0, "g", pin));
    }
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes(32), "wires": wires}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("g"), "10");
    assert!(
        run.sim
            .edited(&json!({"nodes": nodes(2), "wires": wires}).to_string())
            .is_err()
    );
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes(2), "wires": wires[..2]}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("g"), "10");
}

#[test]
fn wider_sr_latches_honor_every_control_and_resolve_simultaneous_release() {
    for (kind, asserted, neutral) in [("NOR", "1", "0"), ("NAND", "0", "1")] {
        let mut run = Run::new(
            vec![
                input("r", asserted),
                input("s", asserted),
                input("idle", neutral),
                gate("q", kind, 1, 3),
                gate("nq", kind, 1, 3),
            ],
            vec![
                wire("idle", 0, "q", 0),
                wire("r", 0, "q", 1),
                wire("nq", 0, "q", 2),
                wire("idle", 0, "nq", 0),
                wire("q", 0, "nq", 1),
                wire("s", 0, "nq", 2),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (neutral, neutral));
        run.set("r", neutral);
        run.set("s", neutral);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
        run.set("s", asserted);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));
    }
}

#[test]
fn bus_round_trip_preserves_top_bit_and_partial_unknowns() {
    for width in [32, 33, 64, 65, 127, 128] {
        let count = usize::from(width);
        let bits = format!("1{}X10", "0".repeat(count - 4));
        let nodes = vec![
            input("bus", &bits),
            node("split", "Splitter", width),
            node("join", "Joiner", width),
            node("out", "Output", width),
            node("zero", "Input", width),
            node("dangling", "NOT", width),
        ];
        let mut wires = vec![wire("bus", 0, "split", 0), wire("join", 0, "out", 0)];
        for p in 0..count {
            wires.push(wire("split", p, "join", p));
        }
        let mut run = Run::new(nodes, wires);
        assert_eq!(run.settle(2).0["status"], "stable");
        assert_eq!(run.value("out"), bits);
        assert_eq!(run.value("zero"), "0".repeat(count));
        assert_eq!(run.value("dangling"), "X".repeat(count));
        assert_eq!(run.signals["split"][count - 1], "1");
        assert_eq!(run.signals["split"][2], "X");
    }
}

#[test]
fn latch_holds_across_edits_for_both_gate_orders() {
    for reverse in [true, false] {
        let mut nodes = vec![
            input("set", "0"),
            input("reset", "1"),
            node("q", "NAND", 1),
            node("nq", "NAND", 1),
        ];
        if reverse {
            nodes.reverse();
        }
        let mut run = Run::new(
            nodes,
            vec![
                wire("set", 0, "q", 0),
                wire("nq", 0, "q", 1),
                wire("reset", 0, "nq", 0),
                wire("q", 0, "nq", 1),
            ],
        );
        for (s, r, q, nq) in [
            ("0", "1", "1", "0"),
            ("1", "1", "1", "0"),
            ("1", "0", "0", "1"),
            ("1", "1", "0", "1"),
        ] {
            run.set("set", s);
            run.set("reset", r);
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!((run.value("q"), run.value("nq")), (q, nq));
        }
    }
}

#[test]
fn oscillation_identifies_feedback_and_recovers_on_input_change() {
    let mut run = Run::new(
        vec![
            input("en", "0"),
            node("q", "NAND", 1),
            node("follower", "NOT", 1),
        ],
        vec![
            wire("en", 0, "q", 0),
            wire("q", 0, "q", 1),
            wire("q", 0, "follower", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "1");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["q"]));
    run.set("en", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "1");
}

#[test]
fn simultaneous_clocks_and_partial_round_visibility() {
    let mut run = Run::new(
        vec![
            node("a", "Clock", 1),
            node("b", "Clock", 1),
            node("x", "XOR", 1),
        ],
        vec![wire("a", 0, "x", 0), wire("b", 0, "x", 1)],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("a"), "0");
    for bit in ["1", "0", "1", "0"] {
        run.sim.toggle_clocks();
        let first: Value = serde_json::from_str(&run.sim.advance(1)).unwrap();
        assert_eq!(first["status"], "running");
        assert_eq!(run.sim.take_changes(), "{}");
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(
            (run.value("a"), run.value("b"), run.value("x")),
            (bit, bit, "0")
        );
    }
}

#[test]
fn adding_a_bus_adapter_on_a_held_latch_control_preserves_its_value() {
    for reused in [false, true] {
        let mut nodes = vec![
            input("s", "0"),
            input("r", "0"),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
        ];
        let adapters = [node("join", "Joiner", 2), node("split", "Splitter", 2)];
        if reused {
            nodes.extend(adapters.clone());
        }
        let mut wires = vec![
            wire("r", 0, "q", 0),
            wire("nq", 0, "q", 1),
            wire("s", 0, "nq", 0),
            wire("q", 0, "nq", 1),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.set("s", "1");
        run.settle(1);
        run.set("s", "0");
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
        if !reused {
            nodes.extend(adapters);
        }
        wires[0] = wire("split", 1, "q", 0);
        wires.extend([wire("r", 0, "join", 1), wire("join", 0, "split", 0)]);
        run.sim = run
            .sim
            .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(
            (run.value("q"), run.value("nq")),
            ("1", "0"),
            "reused {reused}"
        );
        run.set("r", "1");
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), ("0", "1"));
    }
}

#[test]
fn editing_a_held_latch_preserves_state_and_clock_phase_for_new_probes() {
    // Imported IDs may need JSON escaping in both wire endpoints.
    let q = "Q\"出力";
    let mut nodes = vec![
        input("s", "0"),
        input("r", "1"),
        node("clk", "Clock", 1),
        node(q, "NAND", 1),
        node("nq", "NAND", 1),
    ];
    let mut wires = vec![
        wire("s", 0, q, 0),
        wire("r", 0, "nq", 0),
        wire(q, 0, "nq", 1),
        wire("nq", 0, q, 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("s", "1");
    run.sim.toggle_clocks();
    run.settle(1);
    assert_eq!(run.value(q), "1");

    nodes[0]["value"] = json!("1");
    nodes.reverse();
    nodes.extend([node("new-clock", "Clock", 1), node("probe", "Output", 1)]);
    wires.push(wire(q, 0, "probe", 0));
    let document = json!({ "nodes": nodes, "wires": wires }).to_string();
    assert!(run.sim.edited(r#"{"nodes":[],"wires":42}"#).is_err());
    run.sim = run.sim.edited(&document).unwrap();
    run.signals.clear();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("probe"), run.value("nq")), ("1", "0"));
    assert_eq!((run.value("new-clock"), run.value("clk")), ("1", "1"));
    run.sim.toggle_clocks();
    run.settle(1);
    assert_eq!((run.value("new-clock"), run.value("clk")), ("0", "0"));

    run.sim = Simulator::new(&document).unwrap();
    run.settle(1);
    assert_eq!((run.value("probe"), run.value("clk")), ("X", "0"));
}

#[test]
fn wiring_a_latch_output_to_a_second_peer_input_keeps_the_stored_bit() {
    for (kind, asserted, neutral) in [("NOR", "1", "0"), ("NAND", "0", "1")] {
        let mut nodes = vec![
            input("set", asserted),
            input("reset", neutral),
            node("q", kind, 1),
            gate("nq", kind, 1, 3),
        ];
        let mut wires = vec![
            wire("set", 0, "nq", 0),
            wire("q", 0, "nq", 1),
            wire("reset", 0, "q", 0),
            wire("nq", 0, "q", 1),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("set", neutral);
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));

        nodes[0]["value"] = json!(neutral);
        wires.push(wire("q", 0, "nq", 2));
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));
    }
}

#[test]
fn repeating_a_parity_feedback_input_in_pairs_preserves_the_stored_bit() {
    for (parity, neutral) in [("XOR", "0"), ("XNOR", "1")] {
        let mut nodes = vec![
            input("set", "1"),
            input("neutral", neutral),
            input("zero", "0"),
            node("hold", "OR", 1),
            gate("feedback", parity, 1, 4),
        ];
        let mut wires = vec![
            wire("set", 0, "hold", 0),
            wire("feedback", 0, "hold", 1),
            wire("hold", 0, "feedback", 0),
            wire("neutral", 0, "feedback", 1),
            wire("zero", 0, "feedback", 2),
            wire("zero", 0, "feedback", 3),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("set", "0");
        run.settle(1);
        assert_eq!(run.value("hold"), "1");
        nodes[0]["value"] = json!("0");

        // Retarget one tunnel that drives both spare pins to the held bus.
        // Q XOR Q XOR Q has the same value and certainty as Q.
        for driver in ["hold", "zero"] {
            wires[4] = wire(driver, 0, "feedback", 2);
            wires[5] = wire(driver, 0, "feedback", 3);
            run.sim = run
                .sim
                .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
                .unwrap();
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!(
                (run.value("hold"), run.value("feedback")),
                ("1", "1"),
                "{parity}"
            );
        }
    }
}

#[test]
fn reconnecting_one_of_two_canceled_parity_inputs_starts_new_feedback_unknown() {
    for (kind, drive) in [("XOR", "1"), ("XNOR", "0")] {
        let mut nodes = vec![
            input("enable", "0"),
            input("drive", drive),
            input("zero", "0"),
            node("return", "AND", 1),
            gate("q", kind, 1, 3),
        ];
        let mut wires = vec![
            wire("enable", 0, "return", 0),
            wire("q", 0, "return", 1),
            wire("drive", 0, "q", 0),
            wire("return", 0, "q", 1),
            wire("return", 0, "q", 2),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("enable", "1");
        run.settle(1);
        assert_eq!((run.value("q"), run.value("return")), ("1", "1"));

        // Retarget a tunnel on the last input from the return bus to zero.
        // The two return inputs canceled. The remaining one now inverts Q.
        nodes[0]["value"] = json!("1");
        wires[4] = wire("zero", 0, "q", 2);
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable", "{kind}");
        assert_eq!((run.value("q"), run.value("return")), ("X", "X"));
    }
}

#[test]
fn removing_a_parallel_feedback_wire_keeps_bits_held_by_the_remaining_path() {
    for (kind, buffer, set, reset, hold_q, hold_nq, neutral) in [
        ("NOR", "OR", "10", "01", "1X", "0X", "00"),
        ("NAND", "AND", "01", "10", "0X", "1X", "11"),
    ] {
        let mut nodes = vec![
            input("set", set),
            input("reset", reset),
            input("neutral", neutral),
            node("q", kind, 2),
            gate("nq", kind, 2, 3),
            node("copy", buffer, 2),
        ];
        let mut wires = vec![
            wire("set", 0, "nq", 0),
            wire("reset", 0, "q", 0),
            wire("q", 0, "nq", 1),
            wire("nq", 0, "q", 1),
            wire("q", 0, "copy", 0),
            wire("neutral", 0, "copy", 1),
            wire("copy", 0, "nq", 2),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("set", neutral);
        run.set("reset", neutral);
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), (set, reset));
        nodes[0]["value"] = json!(neutral);
        nodes[1]["value"] = json!(neutral);

        // The floating pin can affect only the lane where Q is non-controlling.
        let parallel_return = wires.pop().unwrap();
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (hold_q, hold_nq));
        wires.push(parallel_return);
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (hold_q, hold_nq));
    }
}

#[test]
fn an_independent_oscillator_preserves_a_held_bit_when_adding_a_feedback_wire() {
    let mut nodes = vec![
        input("set", "1"),
        input("enable", "0"),
        gate("held", "OR", 1, 3),
        node("copy", "OR", 1),
        node("osc", "NAND", 1),
    ];
    let mut wires = vec![
        wire("set", 0, "held", 0),
        wire("held", 0, "held", 1),
        wire("held", 0, "copy", 0),
        wire("enable", 0, "osc", 0),
        wire("osc", 0, "osc", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("set", "0");
    run.set("enable", "1");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["osc"]));
    assert_eq!(run.value("held"), "1");

    nodes[0]["value"] = json!("0");
    nodes[1]["value"] = json!("1");
    wires.push(wire("copy", 0, "held", 2));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["loopNodes"], json!(["osc"]));
    assert_eq!(run.value("held"), "1");
}

#[test]
fn filling_a_floating_feedback_pin_during_a_pending_wave_cannot_store_a_stale_output() {
    let mut nodes = vec![input("force", "1"), node("q", "OR", 1)];
    let mut wires = vec![wire("force", 0, "q", 0)];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    assert_eq!(run.value("q"), "1");
    run.set("force", "0");
    let wave: Value = serde_json::from_str(&run.sim.advance(1)).unwrap();
    assert_eq!(wave["status"], "running");
    let changes: Value = serde_json::from_str(&run.sim.take_changes()).unwrap();
    assert_eq!(changes["force"][0], "0");
    assert!(changes.get("q").is_none());

    nodes[0]["value"] = json!("0");
    wires.push(wire("q", 0, "q", 1));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "X");
}

#[test]
fn newly_wired_feedback_cannot_inherit_an_old_combinational_output() {
    let nodes = vec![input("d", "0"), node("a", "NOT", 1), node("b", "NOT", 1)];
    let mut run = Run::new(
        nodes.clone(),
        vec![wire("d", 0, "a", 0), wire("a", 0, "b", 0)],
    );
    run.settle(1);
    assert_eq!((run.value("a"), run.value("b")), ("1", "0"));
    let loop_wires = vec![wire("b", 0, "a", 0), wire("a", 0, "b", 0)];
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":loop_wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("a"), run.value("b")), ("X", "X"));
}

#[test]
fn omitted_input_values_default_to_zero_but_explicit_null_is_invalid() {
    let mut source = node("source", "Input", 3);
    let mut run = Run::new(vec![source.clone()], vec![]);
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("source"), "000");

    source["value"] = Value::Null;
    let invalid = json!({ "nodes": [source], "wires": [] }).to_string();
    assert!(Simulator::new(&invalid).is_err());
    assert!(run.sim.edited(&invalid).is_err());
}

#[test]
fn batched_inputs_validate_every_source_before_scheduling_changes() {
    let mut run = Run::new(
        vec![
            input("a", "0"),
            input("b", "0"),
            input("wide", "00"),
            node("out", "Output", 1),
        ],
        vec![wire("a", 0, "out", 0)],
    );
    run.settle(1);
    for (last, bits) in [("missing", "1"), ("out", "1"), ("wide", "1"), ("b", "?")] {
        assert!(
            run.sim
                .set_inputs(vec!["a".into(), last.into()], bits)
                .is_err()
        );
        run.settle(1);
        assert_eq!((run.value("a"), run.value("out")), ("0", "0"));
    }
    run.sim
        .set_inputs(vec!["a".into(), "b".into()], "1")
        .unwrap();
    run.settle(1);
    assert_eq!(
        (run.value("a"), run.value("b"), run.value("out")),
        ("1", "1", "1")
    );
}

#[test]
fn bad_topologies_and_input_updates_return_errors() {
    let nodes = vec![
        input("a", "0"),
        input("b", "1"),
        node("x", "XOR", 1),
        node("bus", "Joiner", 8),
    ];
    for wires in [
        vec![wire("bus", 0, "x", 0)],
        vec![wire("a", 0, "x", 0), wire("b", 0, "x", 0)],
        vec![wire("a", 1, "x", 0)],
        vec![wire("ghost", 0, "x", 0)],
        vec![wire("x", 0, "b", 0)],
    ] {
        assert!(Simulator::new(&json!({"nodes":nodes,"wires":wires}).to_string()).is_err());
    }
    for nodes in [
        vec![node("a", "Clock", 2)],
        vec![input("a", "1"), input("a", "0")],
        vec![node("g", "AND", 0)],
        vec![node("wide", "AND", 129)],
        vec![input("a", "2")],
    ] {
        assert!(Simulator::new(&json!({"nodes":nodes,"wires":[]}).to_string()).is_err());
    }
    let mut run = Run::new(nodes, vec![]);
    for (id, bits) in [("missing", "0"), ("x", "0"), ("a", "01"), ("a", "a")] {
        assert!(run.sim.set_input(id, bits).is_err());
    }
}

#[test]
fn only_reachable_gates_run_and_deep_chains_finish_across_budgets() {
    let length = 12001;
    let mut nodes = vec![
        input("a", "1"),
        input("b", "0"),
        node("independent", "NOT", 1),
    ];
    let mut wires = vec![wire("b", 0, "independent", 0)];
    let mut prev = "a".to_string();
    for i in 0..length {
        let id = format!("g{i}");
        nodes.push(node(&id, "NOT", 1));
        wires.push(wire(&prev, 0, &id, 0));
        prev = id;
    }
    let mut run = Run::new(nodes, wires);
    assert_eq!(run.settle(127).0["status"], "stable");
    assert_eq!(run.value(&prev), "0");
    run.set("b", "1");
    assert_eq!(run.settle(100).1, 1);
    assert_eq!(run.sim.take_changes(), "{}");
    run.set("a", "0");
    assert_eq!(run.settle(17).1, length);
    assert_eq!(run.value(&prev), "1");
}

#[test]
fn four_stage_ripple_adder_matches_all_512_vectors() {
    let mut nodes = vec![
        input("a", "0000"),
        input("b", "0000"),
        input("cin", "0"),
        node("sa", "Splitter", 4),
        node("sb", "Splitter", 4),
        node("sum", "Joiner", 4),
    ];
    let mut wires = vec![wire("a", 0, "sa", 0), wire("b", 0, "sb", 0)];
    let mut carry = "cin".to_string();
    for bit in 0..4 {
        let [p, g, s, h, c] = ["p", "g", "s", "h", "c"].map(|prefix| format!("{prefix}{bit}"));
        for (id, kind) in [
            (&p, "XOR"),
            (&g, "AND"),
            (&s, "XOR"),
            (&h, "AND"),
            (&c, "OR"),
        ] {
            nodes.push(node(id, kind, 1));
        }
        wires.extend([
            wire("sa", bit, &p, 0),
            wire("sb", bit, &p, 1),
            wire("sa", bit, &g, 0),
            wire("sb", bit, &g, 1),
            wire(&p, 0, &s, 0),
            wire(&carry, 0, &s, 1),
            wire(&p, 0, &h, 0),
            wire(&carry, 0, &h, 1),
            wire(&g, 0, &c, 0),
            wire(&h, 0, &c, 1),
            wire(&s, 0, "sum", bit),
        ]);
        carry = c;
    }
    let mut run = Run::new(nodes, wires);
    for a in 0..16 {
        for b in 0..16 {
            for cin in 0..=1 {
                run.set("a", &format!("{a:04b}"));
                run.set("b", &format!("{b:04b}"));
                run.set("cin", &cin.to_string());
                assert_eq!(run.settle(3).0["status"], "stable");
                let expected = a + b + cin;
                assert_eq!(run.value("sum"), format!("{:04b}", expected & 15));
                assert_eq!(run.value(&carry), (expected >> 4).to_string());
            }
        }
    }
}

#[test]
fn full_width_gates_preserve_partial_certainty_at_every_position() {
    let a = "1X010011".repeat(16);
    let b = "X0110010".repeat(16);
    let expected = [
        ("AND", "X0010010"),
        ("OR", "1X110011"),
        ("XOR", "XX100001"),
        ("NAND", "X1101101"),
        ("NOR", "0X001100"),
        ("XNOR", "XX011110"),
        ("NOT", "0X101100"),
    ];
    let mut nodes = vec![input("a", &a), input("b", &b)];
    let mut wires = Vec::new();
    for (kind, _) in expected {
        nodes.push(node(kind, kind, 128));
        wires.push(wire("a", 0, kind, 0));
        if kind != "NOT" {
            wires.push(wire("b", 0, kind, 1));
        }
    }
    let mut run = Run::new(nodes, wires);
    let initial: HashMap<String, Vec<String>> =
        serde_json::from_str(&run.sim.take_changes()).unwrap();
    assert_eq!(initial.len(), 9);
    assert!(initial.values().all(|pins| pins[0] == "X".repeat(128)));
    assert_eq!(run.settle(2).0["status"], "stable");
    for (kind, bits) in expected {
        assert_eq!(run.value(kind), bits.repeat(16));
    }
    run.set("a", &format!("1{}", "0".repeat(127)));
    run.settle(2);
    assert_eq!(run.value("NOT"), format!("0{}", "1".repeat(127)));
}

#[test]
fn feedback_in_parallel_with_a_long_transient_awaits_a_full_state_repeat() {
    let mut nodes = vec![input("enable", "0"), node("q", "NAND", 1)];
    let mut wires = vec![wire("enable", 0, "q", 0), wire("q", 0, "q", 1)];
    let mut prev = "enable".to_string();
    for k in 0..257 {
        let id = format!("n{k}");
        nodes.push(node(&id, "NOT", 1));
        wires.push(wire(&prev, 0, &id, 0));
        prev = id;
    }
    let mut run = Run::new(nodes, wires);
    assert_eq!(run.settle(3).0["status"], "stable");
    assert_eq!(run.value(&prev), "1");
    run.set("enable", "1");
    let report = run.settle(3).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["q"]));
    assert_eq!(run.value(&prev), "0");
    run.set("enable", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value(&prev)), ("1", "1"));
}

#[test]
fn downstream_toggler_with_an_inactive_return_path_is_not_an_oscillating_loop() {
    // follower toggles with q. Its own return edge through AND(..., 0)
    // never changes, so follower belongs to a structural, inactive cycle.
    let mut run = Run::new(
        vec![
            input("en", "0"),
            input("zero", "0"),
            node("q", "NAND", 1),
            node("follower", "OR", 1),
            node("masked", "AND", 1),
        ],
        vec![
            wire("en", 0, "q", 0),
            wire("q", 0, "q", 1),
            wire("q", 0, "follower", 0),
            wire("masked", 0, "follower", 1),
            wire("follower", 0, "masked", 0),
            wire("zero", 0, "masked", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(run.value("masked"), "0");
    assert_eq!(report["loopNodes"], json!(["q"]));
}

#[test]
fn duplicated_xor_feedback_cannot_make_a_known_follower_an_oscillator() {
    for budget in [1, 64] {
        let mut run = Run::new(
            vec![
                input("enable", "0"),
                node("ring", "NAND", 1),
                gate("follower", "XOR", 1, 3),
                node("return", "AND", 1),
            ],
            vec![
                wire("enable", 0, "ring", 0),
                wire("ring", 0, "ring", 1),
                wire("ring", 0, "follower", 0),
                wire("return", 0, "follower", 1),
                wire("return", 0, "follower", 2),
                wire("enable", 0, "return", 0),
                wire("follower", 0, "return", 1),
            ],
        );
        assert_eq!(run.settle(budget).0["status"], "stable");
        assert_eq!(run.value("follower"), "1");
        run.set("enable", "1");
        let report = run.settle(budget).0;
        assert_eq!(report["status"], "oscillating");
        assert_eq!(report["loopNodes"], json!(["ring"]));
    }
}

#[test]
fn duplicated_xor_feedback_can_propagate_an_oscillating_unknown_bit() {
    let mut run = Run::new(
        vec![
            input("enable", "0"),
            input("pulse", "0"),
            gate("q", "XOR", 1, 3),
            node("return", "AND", 1),
        ],
        vec![
            wire("pulse", 0, "q", 0),
            wire("return", 0, "q", 1),
            wire("return", 0, "q", 2),
            wire("enable", 0, "return", 0),
            wire("q", 0, "return", 1),
        ],
    );
    run.settle(1);
    run.set("enable", "1");
    run.settle(1);
    assert_eq!(run.value("q"), "0");

    // A one-wave X pulse travels around the two gates after the pulse ends.
    run.set("pulse", "X");
    run.sim.advance(1);
    run.set("pulse", "0");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["q", "return"]));
}

#[test]
fn copying_an_oscillating_bit_to_another_lane_is_not_a_feedback_loop() {
    let mut run = Run::new(
        vec![
            input("en", "0"),
            node("osc", "NAND", 1),
            node("join", "Joiner", 2),
            node("split", "Splitter", 2),
        ],
        vec![
            wire("en", 0, "osc", 0),
            wire("osc", 0, "osc", 1),
            wire("osc", 0, "join", 0),
            wire("join", 0, "split", 0),
            wire("split", 0, "join", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("join"), "11");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["osc"]));
}

#[test]
fn an_oscillator_returning_through_the_highest_bus_bit_marks_its_adapters() {
    let mut run = Run::new(
        vec![
            input("en", "0"),
            node("osc", "NAND", 1),
            node("join", "Joiner", 128),
            node("split", "Splitter", 128),
        ],
        vec![
            wire("en", 0, "osc", 0),
            wire("osc", 0, "join", 127),
            wire("join", 0, "split", 0),
            wire("split", 127, "osc", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["osc", "join", "split"]));
}

#[test]
fn packing_a_latch_control_and_q_on_separate_lanes_preserves_sr_release() {
    let mut run = Run::new(
        vec![
            node("control", "Clock", 1),
            node("join", "Joiner", 2),
            node("split", "Splitter", 2),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
        ],
        vec![
            wire("control", 0, "join", 0),
            wire("q", 0, "join", 1),
            wire("join", 0, "split", 0),
            wire("split", 0, "q", 0),
            wire("split", 0, "nq", 0),
            wire("nq", 0, "q", 1),
            wire("q", 0, "nq", 1),
        ],
    );
    run.settle(1);
    run.sim.toggle_clocks();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("0", "0"));
    run.sim.toggle_clocks();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
}

#[test]
fn wiring_a_disabled_feedback_control_preserves_held_bits() {
    let mut nodes = vec![
        input("disable", "10"),
        input("zero", "00"),
        input("set", "11"),
        node("enable", "NOT", 2),
        node("reset", "AND", 2),
        node("q", "NOR", 2),
        node("nq", "NOR", 2),
    ];
    let mut wires = vec![
        wire("zero", 0, "reset", 0),
        wire("disable", 0, "enable", 0),
        wire("enable", 0, "reset", 1),
        wire("reset", 0, "q", 0),
        wire("set", 0, "nq", 0),
        wire("nq", 0, "q", 1),
        wire("q", 0, "nq", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("set", "00");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("11", "00"));
    nodes[2]["value"] = json!("00");

    // Close the path from Q through reset. Bit 1 is blocked by enable=0;
    // bit 0 gains a new feedback path and must start indeterminate.
    for driver in ["q", "zero"] {
        wires[0] = wire(driver, 0, "reset", 0);
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), ("1X", "0X"));
    }
    // The previous enable level is stale if its external driver changes
    // during the edit. Both lanes now gain a feedback path.
    nodes[0]["value"] = json!("00");
    wires[0] = wire("q", 0, "reset", 0);
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("XX", "XX"));
}

#[test]
fn a_new_latch_feedback_path_uses_the_edited_memory_word_as_its_enable() {
    for kind in ["ROM", "RAM"] {
        let mut nodes = vec![
            input("set", "11"),
            input("addr", "0"),
            json!({"id":"enable","kind":kind,"width":2,"addressBits":1}),
            node("reset", "AND", 2),
            node("q", "NOR", 2),
            node("nq", "NOR", 2),
        ];
        let mut wires = vec![
            wire("enable", 0, "reset", 1),
            wire("addr", 0, "enable", 0),
            wire("reset", 0, "q", 0),
            wire("set", 0, "nq", 0),
            wire("nq", 0, "q", 1),
            wire("q", 0, "nq", 1),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("set", "00");
        run.settle(1);
        assert_eq!(run.value("q"), "11");

        nodes[0]["value"] = json!("00");
        nodes[2]["contents"] = json!({"0":"01"});
        wires.push(wire("q", 0, "reset", 0));
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "1X", "{kind}");
    }
}

#[test]
fn wiring_feedback_masked_by_a_constant_extension_lane_preserves_a_latch() {
    let mut nodes = vec![
        input("set", "1"),
        extender("ext", 1, 2, "zero"),
        node("split", "Splitter", 2),
        node("reset", "AND", 1),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
    ];
    let mut wires = vec![
        wire("q", 0, "ext", 0),
        wire("ext", 0, "split", 0),
        wire("split", 1, "reset", 0),
        wire("reset", 0, "q", 0),
        wire("set", 0, "nq", 0),
        wire("nq", 0, "q", 1),
        wire("q", 0, "nq", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("set", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));

    nodes[0]["value"] = json!("0");
    wires.push(wire("q", 0, "reset", 1));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
}

#[test]
fn wiring_a_held_q_to_a_spare_control_bus_lane_preserves_the_latch() {
    let mut nodes = vec![
        input("s", "1"),
        input("r", "0"),
        node("join", "Joiner", 2),
        node("split", "Splitter", 2),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
    ];
    let mut wires = vec![
        wire("r", 0, "join", 0),
        wire("join", 0, "split", 0),
        wire("split", 0, "q", 0),
        wire("s", 0, "nq", 0),
        wire("nq", 0, "q", 1),
        wire("q", 0, "nq", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("s", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));

    nodes[0]["value"] = json!("0");
    wires.push(wire("q", 0, "join", 1));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("1", "0"));
    assert_eq!(run.value("join"), "10");
}

#[test]
fn closing_a_second_bus_lane_loop_keeps_the_first_lanes_stored_bit() {
    let mut nodes = vec![
        input("enable", "0"),
        node("join", "Joiner", 2),
        node("split", "Splitter", 2),
        gate("held", "AND", 1, 3),
    ];
    let mut wires = vec![
        wire("enable", 0, "held", 0),
        wire("split", 1, "held", 1),
        wire("held", 0, "join", 1),
        wire("join", 0, "split", 0),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("enable", "1");
    run.settle(1);
    assert_eq!(run.value("join"), "0X");
    nodes[0]["value"] = json!("1");
    wires.push(wire("split", 0, "join", 0));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("join"), "0X");

    // Remove the second loop and duplicate the first lane's feedback wire.
    // Neither change alters the already stored high lane.
    wires.pop();
    wires.push(wire("split", 1, "held", 2));
    run.sim = run
        .sim
        .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("join"), "0X");
}

#[test]
fn simultaneous_nor_latch_release_loses_only_the_ambiguous_bits() {
    // Bit 3 receives set and reset together. Bits 2 and 1 are individually
    // reset/set. Bit 0 starts uninitialized.
    for reverse in [false, true] {
        let mut nodes = vec![
            input("reset", "1100"),
            input("set", "1010"),
            input("en", "1111"),
            node("r", "AND", 4),
            node("s", "AND", 4),
            node("q", "NOR", 4),
            node("nq", "NOR", 4),
            node("probe", "Output", 4),
        ];
        if reverse {
            nodes.reverse();
        }
        let mut run = Run::new(
            nodes,
            vec![
                wire("reset", 0, "r", 0),
                wire("en", 0, "r", 1),
                wire("set", 0, "s", 0),
                wire("en", 0, "s", 1),
                wire("r", 0, "q", 0),
                wire("nq", 0, "q", 1),
                wire("q", 0, "nq", 0),
                wire("s", 0, "nq", 1),
                wire("q", 0, "probe", 0),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "001X");
        assert_eq!(run.value("nq"), "010X");
        run.set("en", "0000");
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "X01X");
        assert_eq!(run.value("nq"), "X10X");
        assert_eq!(run.value("probe"), "X01X");

        run.set("reset", "0000");
        run.set("set", "1111");
        run.set("en", "1111");
        assert_eq!(run.settle(2).0["status"], "stable");
        assert_eq!(run.value("q"), "1111");
        assert_eq!(run.value("nq"), "0000");

        // Deasserting only one of two asserted controls resolves the stored
        // value. Its later release must preserve that known state.
        run.set("reset", "1111");
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("set", "0000");
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("reset", "0000");
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "0000");
        assert_eq!(run.value("nq"), "1111");
    }
}

#[test]
fn logic_gates_relaying_latch_feedback_resolve_each_lane_by_its_controls() {
    for (kind, asserted, released) in [("NOR", "11", "00"), ("NAND", "00", "11")] {
        for (relay, controls, expected_q, expected_nq) in [
            ("AND", "10", "X0", "X1"),
            ("OR", "01", "X1", "X0"),
            ("XOR", "00", "XX", "XX"),
            ("XNOR", "11", "XX", "XX"),
        ] {
            let mut run = Run::new(
                vec![
                    input("both", asserted),
                    input("control", controls),
                    node("q", kind, 2),
                    node("nq", kind, 2),
                    node("relay", relay, 2),
                ],
                vec![
                    wire("both", 0, "q", 0),
                    wire("both", 0, "nq", 0),
                    wire("q", 0, "relay", 1),
                    wire("control", 0, "relay", 0),
                    wire("relay", 0, "nq", 1),
                    wire("nq", 0, "q", 1),
                ],
            );
            assert_eq!(run.settle(1).0["status"], "stable");
            run.set("both", released);
            assert_eq!(run.settle(1).0["status"], "stable", "{kind}: {relay}");
            assert_eq!((run.value("q"), run.value("nq")), (expected_q, expected_nq));
            if matches!(relay, "XOR" | "XNOR") {
                run.set("both", asserted);
                run.set("control", if relay == "XOR" { "01" } else { "10" });
                run.settle(1);
                run.set("both", released);
                assert_eq!(run.settle(1).0["status"], "oscillating", "{kind}: {relay}");
            }
        }
    }
}

#[test]
fn an_inverting_parallel_feedback_path_does_not_turn_a_forced_value_into_x() {
    for invert in ["10", "11"] {
        let mut run = Run::new(
            vec![
                input("release", "11"),
                input("invert", invert),
                node("q", "NOR", 2),
                gate("nq", "NOR", 2, 3),
                node("relay", "XOR", 2),
            ],
            vec![
                wire("release", 0, "q", 0),
                wire("release", 0, "nq", 0),
                wire("q", 0, "nq", 1),
                wire("q", 0, "relay", 0),
                wire("invert", 0, "relay", 1),
                wire("relay", 0, "nq", 2),
                wire("nq", 0, "q", 1),
            ],
        );
        run.settle(1);
        run.set("release", "00");
        assert_eq!(run.settle(1).0["status"], "stable");
        let expected = if invert == "10" {
            ("1X", "0X")
        } else {
            ("11", "00")
        };
        assert_eq!((run.value("q"), run.value("nq")), expected);
    }
}

#[test]
fn buffered_sr_latches_resolve_only_the_lanes_released_together() {
    for (kind, asserted, neutral) in [("NOR", "11", "00"), ("NAND", "00", "11")] {
        for (paths, relay) in [
            ([0, 1], "Buffer"),
            ([1, 1], "Buffer"),
            ([1, 3], "Buffer"),
            ([0, 2], "NOT"),
            ([2, 2], "NOT"),
            ([2, 4], "NOT"),
        ] {
            let mut nodes = vec![
                input("s", asserted),
                input("r", asserted),
                node("q", kind, 2),
                node("nq", kind, 2),
            ];
            let mut wires = vec![wire("r", 0, "q", 0), wire("s", 0, "nq", 0)];
            for ((source, target), depth) in [("q", "nq"), ("nq", "q")].into_iter().zip(paths) {
                let mut last = source.to_owned();
                for index in 0..depth {
                    let id = format!("{source}-{index}");
                    nodes.push(node(&id, relay, 2));
                    wires.push(wire(&last, 0, &id, 0));
                    last = id;
                }
                wires.push(wire(&last, 0, target, 1));
            }
            let mut run = Run::new(nodes, wires);
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!((run.value("q"), run.value("nq")), (neutral, neutral));
            // The high lane remains set while both controls of the low lane release.
            let partial_set = if kind == "NOR" { "10" } else { "01" };
            run.set("s", partial_set);
            run.set("r", neutral);
            assert_eq!(
                run.settle(1).0["status"],
                "stable",
                "{kind} {relay} {paths:?}"
            );
            let expected = if kind == "NOR" {
                ("1X", "0X")
            } else {
                ("0X", "1X")
            };
            assert_eq!((run.value("q"), run.value("nq")), expected);
            run.set("r", asserted);
            run.set("s", neutral);
            run.settle(1);
            run.set("r", neutral);
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!((run.value("q"), run.value("nq")), (neutral, asserted));
        }
    }
}

#[test]
fn width_preserving_bus_adapters_relay_an_sr_latch_release() {
    for (relay, width, asserted, released, expected) in [
        (extender("relay", 2, 2, "input"), 2, "11", "00", "XX"),
        (node("relay", "Joiner", 1), 1, "1", "0", "X"),
        (node("relay", "Splitter", 1), 1, "1", "0", "X"),
    ] {
        let mut run = Run::new(
            vec![
                input("both", asserted),
                node("q", "NOR", width),
                node("nq", "NOR", width),
                relay.clone(),
            ],
            vec![
                wire("both", 0, "q", 0),
                wire("both", 0, "nq", 0),
                wire("q", 0, "relay", 0),
                wire("relay", 0, "nq", 1),
                wire("nq", 0, "q", 1),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), released);
        assert_eq!(run.value("nq"), released);
        run.set("both", released);
        assert_eq!(run.settle(1).0["status"], "stable", "{relay}");
        assert_eq!((run.value("q"), run.value("nq")), (expected, expected));
    }
}

#[test]
fn tied_nand_and_nor_feedback_preserves_inverter_parity_on_latch_release() {
    for (kind, asserted, neutral) in [("NOR", "1", "0"), ("NAND", "0", "1")] {
        for relay in ["NAND", "NOR"] {
            for feedback in ["inv1", "inv2"] {
                let mut run = Run::new(
                    vec![
                        input("r", asserted),
                        input("s", asserted),
                        node("q", kind, 1),
                        node("nq", kind, 1),
                        node("inv1", relay, 1),
                        gate("inv2", relay, 1, 3),
                    ],
                    vec![
                        wire("r", 0, "q", 0),
                        wire("s", 0, "nq", 0),
                        wire("nq", 0, "q", 1),
                        wire("q", 0, "inv1", 0),
                        wire("q", 0, "inv1", 1),
                        wire("inv1", 0, "inv2", 0),
                        wire("inv1", 0, "inv2", 1),
                        wire("inv1", 0, "inv2", 2),
                        wire(feedback, 0, "nq", 1),
                    ],
                );
                assert_eq!(run.settle(1).0["status"], "stable");
                run.set("s", neutral);
                run.set("r", neutral);
                let status = run.settle(1).0["status"].clone();
                if feedback == "inv1" {
                    assert_eq!(status, "oscillating", "{kind} with one {relay}");
                } else {
                    assert_eq!(status, "stable", "{kind} with two {relay}");
                    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
                    run.set("s", asserted);
                    assert_eq!(run.settle(1).0["status"], "stable");
                    run.set("s", neutral);
                    assert_eq!(run.settle(1).0["status"], "stable");
                    assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));
                }
            }
        }
    }
}

#[test]
fn sr_control_release_respects_feedback_polarity_and_control_delay() {
    for (kind, asserted, neutral) in [("NOR", "1", "0"), ("NAND", "0", "1")] {
        for inversions in [1, 2] {
            for delayed_set in [false, true] {
                let mut nodes = vec![
                    input("both", asserted),
                    node("q", kind, 1),
                    node("nq", kind, 1),
                ];
                let mut wires = vec![wire("q", 0, "nq", 1)];
                let mut previous = String::from("nq");
                for i in 0..inversions {
                    let id = format!("inv{i}");
                    nodes.push(node(&id, "NOT", 1));
                    wires.push(wire(&previous, 0, &id, 0));
                    previous = id;
                }
                wires.push(wire(&previous, 0, "q", 1));
                let (direct, delayed) = if delayed_set {
                    ("q", "nq")
                } else {
                    ("nq", "q")
                };
                wires.push(wire("both", 0, direct, 0));
                previous = String::from("both");
                for i in 0..4 {
                    let id = format!("buf{i}");
                    nodes.push(node(&id, "Buffer", 1));
                    wires.push(wire(&previous, 0, &id, 0));
                    previous = id;
                }
                wires.push(wire(&previous, 0, delayed, 0));
                let mut run = Run::new(nodes, wires);
                assert_eq!(run.settle(1).0["status"], "stable");
                run.set("both", neutral);
                let status = run.settle(1).0["status"].clone();
                if inversions == 1 {
                    assert_eq!(status, "oscillating");
                } else {
                    assert_eq!(status, "stable");
                    assert_eq!((run.value(direct), run.value(delayed)), (asserted, neutral));
                }
            }
        }
    }
}

#[test]
fn shared_latch_feedback_resolves_only_while_the_peer_drives_the_wire() {
    for (kind, asserted, neutral, partial, expected) in [
        ("NOR", "11", "00", "10", ("1X", "0X")),
        ("NAND", "00", "11", "01", ("0X", "1X")),
    ] {
        for driver in ["Controlled Buffer", "Transistor"] {
            let (enabled, disabled) = if driver == "Transistor" {
                ("0", "1")
            } else {
                ("1", "0")
            };
            let mut run = Run::new(
                vec![
                    input("s", asserted),
                    input("r", asserted),
                    input("enable", enabled),
                    input("external", "ZZ"),
                    node("q", kind, 2),
                    node("nq", kind, 2),
                    node("pass", driver, 2),
                    gate("bus", "Resolved Net", 2, 2),
                ],
                vec![
                    wire("s", 0, "nq", 0),
                    wire("r", 0, "q", 0),
                    wire("nq", 0, "q", 1),
                    wire("q", 0, "pass", 0),
                    wire("enable", 0, "pass", 1),
                    wire("external", 0, "bus", 0),
                    wire("pass", 0, "bus", 1),
                    wire("bus", 0, "nq", 1),
                ],
            );
            run.settle(1);
            assert_eq!((run.value("q"), run.value("nq")), (neutral, neutral));
            run.set("s", partial);
            run.set("r", neutral);
            assert_eq!(run.settle(1).0["status"], "stable", "{kind} via {driver}");
            assert_eq!((run.value("q"), run.value("nq")), expected);

            // Disconnect the feedback driver. The external input now decides
            // the result even when both SR controls release together.
            run.set("s", asserted);
            run.set("r", asserted);
            run.set("enable", disabled);
            run.set("external", neutral);
            run.settle(1);
            run.set("s", neutral);
            run.set("r", neutral);
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!((run.value("q"), run.value("nq")), (neutral, asserted));
        }
    }
}

#[test]
fn a_switched_branch_keeps_the_direct_latch_path_while_disconnected() {
    for (source, enable, external, expected) in [
        ("q", "0", "00", Some(("XX", "XX"))),
        ("q", "0", "10", Some(("1X", "0X"))),
        ("q", "1", "ZZ", Some(("XX", "XX"))),
        ("nq", "0", "00", Some(("XX", "XX"))),
        ("nq", "0", "10", Some(("1X", "0X"))),
        ("nq", "1", "ZZ", None),
    ] {
        let mut run = Run::new(
            vec![
                input("s", "11"),
                input("r", "11"),
                input("enable", enable),
                input("external", external),
                node("q", "NOR", 2),
                gate("nq", "NOR", 2, 3),
                node("pass", "Controlled Buffer", 2),
                gate("bus", "Resolved Net", 2, 2),
            ],
            vec![
                wire("s", 0, "nq", 0),
                wire("r", 0, "q", 0),
                wire("nq", 0, "q", 1),
                wire("q", 0, "nq", 1),
                wire(source, 0, "pass", 0),
                wire("enable", 0, "pass", 1),
                wire("external", 0, "bus", 0),
                wire("pass", 0, "bus", 1),
                wire("bus", 0, "nq", 2),
            ],
        );
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), ("00", "00"));
        run.set("s", "00");
        run.set("r", "00");
        let result = run.settle(1);
        if let Some(expected) = expected {
            assert_eq!(
                result.0["status"], "stable",
                "{source} enable={enable} external={external}"
            );
            assert_eq!((run.value("q"), run.value("nq")), expected);
        } else {
            assert_eq!(result.0["status"], "oscillating", "{result:?}");
        }
    }
}

#[test]
fn releasing_both_active_low_nand_latch_inputs_yields_an_unknown_bit() {
    let mut run = Run::new(
        vec![
            input("controls", "00"),
            node("split", "Splitter", 2),
            node("q", "NAND", 1),
            node("nq", "NAND", 1),
        ],
        vec![
            wire("split", 0, "q", 0),
            wire("nq", 0, "q", 1),
            wire("q", 0, "nq", 0),
            wire("split", 1, "nq", 1),
            wire("controls", 0, "split", 0),
        ],
    );
    for (controls, q, nq) in [
        ("00", "1", "1"),
        ("11", "X", "X"),
        ("10", "1", "0"),
        ("11", "1", "0"),
    ] {
        run.set("controls", controls);
        assert_eq!(run.settle(1).0["status"], "stable", "controls {controls}");
        assert_eq!((run.value("q"), run.value("nq")), (q, nq));
    }
}

#[test]
fn a_one_wave_assertion_of_both_latch_controls_releases_to_unknown() {
    let mut run = Run::new(
        vec![
            input("trigger", "0"),
            node("delayed", "NOT", 1),
            node("pulse", "AND", 1),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
        ],
        vec![
            wire("trigger", 0, "delayed", 0),
            wire("trigger", 0, "pulse", 0),
            wire("delayed", 0, "pulse", 1),
            wire("pulse", 0, "q", 0),
            wire("pulse", 0, "nq", 1),
            wire("q", 0, "nq", 0),
            wire("nq", 0, "q", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("trigger", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
}

#[test]
fn a_short_set_pulse_on_a_held_nor_latch_does_not_start_an_oscillator() {
    let mut run = Run::new(
        vec![
            input("reset", "1"),
            input("trigger", "0"),
            node("inv", "NOT", 1),
            node("pulse", "AND", 1),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
        ],
        vec![
            wire("trigger", 0, "inv", 0),
            wire("trigger", 0, "pulse", 0),
            wire("inv", 0, "pulse", 1),
            wire("reset", 0, "q", 0),
            wire("pulse", 0, "nq", 0),
            wire("q", 0, "nq", 1),
            wire("nq", 0, "q", 1),
        ],
    );
    run.settle(1);
    run.set("reset", "0");
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("0", "1"));
    run.set("trigger", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
    run.set("reset", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("0", "1"));
}

#[test]
fn rewiring_both_controls_of_a_forced_latch_can_release_it() {
    let nodes = vec![
        input("both", "1"),
        input("zero", "0"),
        node("q", "NOR", 1),
        node("nq", "NOR", 1),
    ];
    let make_wires = |driver| {
        vec![
            wire(driver, 0, "q", 0),
            wire(driver, 0, "nq", 0),
            wire("q", 0, "nq", 1),
            wire("nq", 0, "q", 1),
        ]
    };
    let mut run = Run::new(nodes.clone(), make_wires("both"));
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("0", "0"));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes, "wires":make_wires("zero")}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
}

#[test]
fn possibly_simultaneous_latch_releases_settle_and_recover_per_bit() {
    for (gate, asserted, uncertain, released, set) in [
        ("NOR", "11", "X0", "00", "11"),
        ("NAND", "00", "X1", "11", "00"),
    ] {
        let mut run = Run::new(
            vec![
                input("r", asserted),
                input("s", asserted),
                node("q", gate, 2),
                node("nq", gate, 2),
            ],
            vec![
                wire("r", 0, "q", 0),
                wire("s", 0, "nq", 0),
                wire("q", 0, "nq", 1),
                wire("nq", 0, "q", 1),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("s", uncertain);
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("s", released);
        run.set("r", released);
        assert_eq!(run.settle(1).0["status"], "stable", "{gate}");
        let lower = if gate == "NOR" {
            ("X0", "X1")
        } else {
            ("X1", "X0")
        };
        assert_eq!((run.value("q"), run.value("nq")), lower);
        run.set("s", set);
        assert_eq!(run.settle(1).0["status"], "stable");
        let recovered = if gate == "NOR" {
            ("11", "00")
        } else {
            ("00", "11")
        };
        assert_eq!((run.value("q"), run.value("nq")), recovered);
    }
}

#[test]
fn releasing_a_latch_does_not_hide_an_independent_oscillator() {
    let mut run = Run::new(
        vec![
            input("both", "1"),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
            node("ring", "NOR", 1),
        ],
        vec![
            wire("both", 0, "q", 1),
            wire("nq", 0, "q", 0),
            wire("both", 0, "nq", 0),
            wire("q", 0, "nq", 1),
            wire("both", 0, "ring", 0),
            wire("ring", 0, "ring", 1),
        ],
    );
    assert_eq!(run.settle(2).0["status"], "stable");
    run.set("both", "0");
    let report = run.settle(2).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["ring"]));
    assert_eq!(run.value("q"), "X");
    assert_eq!(run.value("nq"), "X");
}

#[test]
fn releasing_a_latch_with_an_inactive_feedback_path_loses_only_the_racing_bit() {
    let mut run = Run::new(
        vec![
            input("both", "11"),
            input("mask", "00"),
            node("masked", "AND", 2),
            gate("q", "NOR", 2, 3),
            node("nq", "NOR", 2),
            node("sticky", "OR", 2),
        ],
        vec![
            wire("both", 0, "q", 0),
            wire("both", 0, "nq", 0),
            wire("nq", 0, "q", 1),
            wire("q", 0, "nq", 1),
            wire("q", 0, "masked", 0),
            wire("mask", 0, "masked", 1),
            wire("masked", 0, "q", 2),
            wire("q", 0, "sticky", 0),
            wire("sticky", 0, "sticky", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("00", "00"));
    run.set("both", "10");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("0X", "0X"));
    assert_eq!(run.value("sticky"), "XX", "a false pulse would be stored");
}

#[test]
fn releasing_a_latch_with_feedback_masked_by_an_extension_lane_loses_its_bit() {
    let mut run = Run::new(
        vec![
            input("both", "1"),
            extender("ext", 1, 2, "zero"),
            node("split", "Splitter", 2),
            node("mask", "AND", 1),
            gate("q", "NOR", 1, 3),
            node("nq", "NOR", 1),
        ],
        vec![
            wire("both", 0, "q", 0),
            wire("both", 0, "nq", 0),
            wire("nq", 0, "q", 1),
            wire("q", 0, "nq", 1),
            wire("q", 0, "ext", 0),
            wire("ext", 0, "split", 0),
            wire("split", 1, "mask", 0),
            wire("q", 0, "mask", 1),
            wire("mask", 0, "q", 2),
        ],
    );
    run.settle(1);
    assert_eq!((run.value("q"), run.value("nq")), ("0", "0"));
    run.set("both", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
}

#[test]
fn cascaded_disabled_feedback_controls_cannot_erase_or_oscillate_a_latch() {
    for (kind, first, second, buffer, asserted, neutral) in [
        ("NOR", "AND", "AND", None, "1", "0"),
        ("NAND", "OR", "OR", None, "0", "1"),
        ("NOR", "NAND", "AND", Some(("NOT", "")), "1", "0"),
        ("NAND", "NOR", "OR", Some(("NOT", "")), "0", "1"),
        ("NOR", "AND", "AND", Some(("XOR", "0")), "1", "0"),
        ("NAND", "OR", "OR", Some(("XNOR", "1")), "0", "1"),
        ("NOR", "AND", "AND", Some(("OR", "0")), "1", "0"),
        ("NAND", "OR", "OR", Some(("AND", "1")), "0", "1"),
    ] {
        let mut nodes = vec![
            input("set", asserted),
            input("reset", neutral),
            input("enable", neutral),
            node("first", first, 1),
            node("second", second, 1),
            gate("q", kind, 1, 3),
            node("nq", kind, 1),
        ];
        let mut wires = vec![
            wire("enable", 0, "first", 0),
            wire("q", 0, "first", 1),
            wire("second", 0, "q", 0),
            wire("reset", 0, "q", 1),
            wire("nq", 0, "q", 2),
            wire("set", 0, "nq", 0),
            wire("q", 0, "nq", 1),
        ];
        if let Some((gate, other)) = buffer {
            nodes.push(node("buffer", gate, 1));
            wires.extend([
                wire("first", 0, "buffer", 0),
                wire("buffer", 0, "second", 0),
            ]);
            if !other.is_empty() {
                nodes.push(input("other", other));
                wires.push(wire("other", 0, "buffer", 1));
            }
        } else {
            wires.push(wire("first", 0, "second", 0));
        }
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.settle(1);
        run.set("set", neutral);
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), (asserted, neutral));

        nodes[0]["value"] = json!(neutral);
        wires.push(wire("q", 0, "second", 1));
        run.sim = run
            .sim
            .edited(&json!({"nodes":nodes, "wires":wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(
            (run.value("q"), run.value("nq")),
            (asserted, neutral),
            "wiring disabled feedback"
        );

        run.set("set", asserted);
        run.set("reset", asserted);
        run.settle(1);
        assert_eq!((run.value("q"), run.value("nq")), (neutral, neutral));
        run.set("set", neutral);
        run.set("reset", neutral);
        assert_eq!(
            run.settle(1).0["status"],
            "stable",
            "simultaneous release with feedback disabled"
        );
        assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
    }
}

#[test]
fn a_canceled_xor_return_allows_an_sr_latch_to_resolve_a_simultaneous_release() {
    for (kind, parity, asserted, neutral) in [("NOR", "XOR", "1", "0"), ("NAND", "XNOR", "0", "1")]
    {
        let mut run = Run::new(
            vec![
                input("set", asserted),
                input("reset", asserted),
                gate("q", kind, 1, 3),
                node("nq", kind, 1),
                node("control", parity, 1),
            ],
            vec![
                wire("reset", 0, "q", 0),
                wire("set", 0, "nq", 0),
                wire("nq", 0, "q", 1),
                wire("q", 0, "nq", 1),
                wire("q", 0, "control", 0),
                wire("q", 0, "control", 1),
                wire("control", 0, "q", 2),
            ],
        );
        run.settle(1);
        assert_eq!(
            (run.value("q"), run.value("nq"), run.value("control")),
            (neutral, neutral, neutral)
        );
        run.set("set", neutral);
        run.set("reset", neutral);
        assert_eq!(run.settle(1).0["status"], "stable", "{kind} release");
        assert_eq!((run.value("q"), run.value("nq")), ("X", "X"));
        run.set("reset", asserted);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("q"), run.value("nq")), (neutral, asserted));
    }
}

#[test]
fn gated_jk_feedback_with_both_controls_high_keeps_racing() {
    for buffered in [false, true] {
        let mut nodes = vec![
            input("jk", "0"),
            input("reset", "1"),
            node("r", "AND", 1),
            node("s", "AND", 1),
            node("force", "OR", 1),
            node("q", "NOR", 1),
            node("nq", "NOR", 1),
        ];
        let mut wires = vec![
            wire("jk", 0, "r", 0),
            wire("q", 0, "r", 1),
            wire("jk", 0, "s", 0),
            wire("nq", 0, "s", 1),
            wire("r", 0, "force", 0),
            wire("reset", 0, "force", 1),
            wire("force", 0, "q", 0),
            wire("s", 0, "nq", 0),
        ];
        for (source, target) in [("q", "nq"), ("nq", "q")] {
            if buffered {
                let id = format!("buffer-{source}");
                nodes.push(node(&id, "Buffer", 1));
                wires.push(wire(source, 0, &id, 0));
                wires.push(wire(&id, 0, target, 1));
            } else {
                wires.push(wire(source, 0, target, 1));
            }
        }
        let mut run = Run::new(nodes, wires);
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("reset", "0");
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "0");
        assert_eq!(run.value("nq"), "1");
        run.set("jk", "1");
        assert_eq!(run.settle(1).0["status"], "oscillating");
    }
}

#[test]
fn shared_clock_wires_preserve_simultaneous_register_sampling() {
    for (depth, driver_from_register) in [(1, false), (3, false), (1, true)] {
        let mut nodes = vec![
            input("one", "1"),
            node("clk1", "Clock", 1),
            node("clk2", "Clock", 1),
            node("a", "Register", 1),
            node("b", "Register", 1),
        ];
        let mut wires = vec![
            wire("one", 0, "a", 0),
            wire("clk1", 0, "a", 1),
            wire("a", 0, "b", 0),
        ];
        if driver_from_register {
            nodes.push(input("off", "0"));
            nodes.push(node("released", "Controlled Buffer", 1));
            wires.extend([wire("b", 0, "released", 0), wire("off", 0, "released", 1)]);
        } else {
            nodes.push(input("released", "Z"));
        }
        let mut driver = String::from("clk2");
        for index in 0..depth {
            let id = format!("junction-{index}");
            nodes.push(gate(&id, "Resolved Net", 1, 2));
            wires.push(wire(&driver, 0, &id, 0));
            wires.push(wire("released", 0, &id, 1));
            driver = id;
        }
        wires.push(wire(&driver, 0, "b", 1));
        let mut run = Run::new(nodes, wires);
        run.settle(1);
        for (a, b) in [("1", "0"), ("1", "0"), ("1", "1")] {
            run.sim.toggle_clocks();
            assert_eq!(run.settle(1).0["status"], "stable");
            assert_eq!((run.value("a"), run.value("b")), (a, b), "depth={depth}");
        }
    }
}

#[test]
fn distributing_a_clock_through_a_bus_keeps_registers_in_step() {
    let mut run = Run::new(
        vec![
            node("clock", "Clock", 1),
            input("one", "1"),
            node("pack", "Joiner", 2),
            node("unpack", "Splitter", 2),
            node("first", "Register", 1),
            node("second", "Register", 1),
        ],
        vec![
            wire("clock", 0, "pack", 0),
            wire("second", 0, "pack", 1),
            wire("pack", 0, "unpack", 0),
            wire("clock", 0, "first", 1),
            wire("unpack", 0, "second", 1),
            wire("one", 0, "first", 0),
            wire("first", 0, "second", 0),
        ],
    );
    run.settle(1);
    for expected in [("1", "0"), ("1", "0"), ("1", "1")] {
        run.sim.toggle_clocks();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("first"), run.value("second")), expected);
    }
}

#[test]
fn copying_a_clock_to_a_spare_bus_lane_keeps_registers_in_step() {
    let mut run = Run::new(
        vec![
            node("clock", "Clock", 1),
            input("one", "1"),
            node("pack", "Joiner", 2),
            node("unpack", "Splitter", 2),
            node("first", "Register", 1),
            node("second", "Register", 1),
        ],
        vec![
            wire("clock", 0, "pack", 0),
            wire("pack", 0, "unpack", 0),
            wire("unpack", 0, "pack", 1),
            wire("clock", 0, "first", 1),
            wire("unpack", 1, "second", 1),
            wire("one", 0, "first", 0),
            wire("first", 0, "second", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    for expected in [("1", "0"), ("1", "0"), ("1", "1")] {
        run.sim.toggle_clocks();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("first"), run.value("second")), expected);
    }
}

#[test]
fn a_feedback_lane_shares_a_clock_bus_without_delaying_register_sampling() {
    let nodes = vec![
        node("clock", "Clock", 1),
        input("one", "1"),
        node("pack", "Joiner", 3),
        node("unpack", "Splitter", 3),
        node("first", "Register", 1),
        node("second", "Register", 1),
        input("off", "1"),
        input("extra", "Z"),
        node("switch", "Transistor", 1),
        gate("net", "Resolved Net", 1, 2),
        node("feedback_sample", "Register", 1),
    ];
    let mut wires = vec![
        wire("clock", 0, "pack", 0),
        wire("pack", 0, "unpack", 0),
        wire("unpack", 0, "pack", 1),
        wire("clock", 0, "first", 1),
        wire("unpack", 1, "second", 1),
        wire("one", 0, "first", 0),
        wire("first", 0, "second", 0),
        wire("off", 0, "switch", 1),
        wire("switch", 0, "net", 0),
        wire("extra", 0, "net", 1),
        wire("net", 0, "pack", 2),
        wire("unpack", 2, "feedback_sample", 0),
        wire("net", 0, "feedback_sample", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    wires.push(wire("unpack", 2, "switch", 0));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    run.sim.toggle_clocks();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!((run.value("first"), run.value("second")), ("1", "0"));

    run.set("off", "0");
    run.settle(1);
    assert_eq!(run.value("pack"), "Z11");
    // A one-wave pulse on lane 2 keeps circulating after its driver releases.
    run.set("extra", "X");
    run.sim.advance(1);
    run.set("extra", "Z");
    assert_eq!(
        run.settle(1).0["loopNodes"],
        json!(["pack", "unpack", "switch", "net"])
    );
    run.set("off", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("pack"), "Z11");
    assert_eq!(run.value("second"), "0");

    // A rising edge at the start of the feedback path still samples the
    // previous lane value at its far end.
    run.set("extra", "0");
    run.settle(1);
    run.set("extra", "1");
    run.settle(1);
    assert_eq!(run.value("pack"), "111");
    assert_eq!(run.value("feedback_sample"), "0");

    run.sim.toggle_clocks();
    run.settle(1);
    run.sim.toggle_clocks();
    run.sim.advance(2); // The source and the first wiring visit have committed.
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("second"), "0");
    run.sim.toggle_clocks();
    run.settle(1);
    run.sim.toggle_clocks();
    run.settle(1);
    assert_eq!(run.value("second"), "1");
}

#[test]
fn extending_a_clock_bus_preserves_edges_on_copied_and_replicated_lanes() {
    for (mode, clock_pin, lane) in [("zero", 0, 0), ("sign", 0, 127), ("input", 1, 127)] {
        let mut run = Run::new(
            vec![
                input("one", "1"),
                node("clock", "Clock", 1),
                extender("extend", 1, 128, mode),
                node("unpack", "Splitter", 128),
                node("first", "Register", 1),
                node("second", "Register", 1),
            ],
            vec![
                wire("clock", 0, "extend", clock_pin),
                wire("extend", 0, "unpack", 0),
                wire("clock", 0, "first", 1),
                wire("unpack", lane, "second", 1),
                wire("one", 0, "first", 0),
                wire("first", 0, "second", 0),
            ],
        );
        run.settle(1);
        run.sim.toggle_clocks();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(
            (run.value("first"), run.value("second")),
            ("1", "0"),
            "{mode}"
        );
    }
}

#[test]
fn register_pipeline_samples_old_outputs_in_one_wave_and_honors_enable_clear() {
    let mut run = Run::new(
        vec![
            input("d", "10Z1"),
            input("clk", "1"),
            input("en", "1"),
            input("clr", "0"),
            node("b", "Register", 4),
            node("a", "Register", 4),
        ],
        vec![
            wire("clk", 0, "a", 1),
            wire("clk", 0, "b", 1),
            wire("d", 0, "a", 0),
            wire("a", 0, "b", 0),
            wire("en", 0, "a", 2),
            wire("clr", 0, "a", 3),
        ],
    );
    for (clock, enable, clear, a, b) in [
        ("1", "1", "0", "0000", "0000"),
        ("X", "1", "0", "0000", "0000"),
        ("1", "1", "0", "0000", "0000"),
        ("0", "1", "0", "0000", "0000"),
        ("1", "1", "0", "10X1", "0000"),
        ("0", "0", "0", "10X1", "0000"),
        ("1", "0", "0", "10X1", "10X1"),
        ("1", "0", "1", "0000", "10X1"),
        ("1", "1", "0", "0000", "10X1"),
    ] {
        run.set("clk", clock);
        run.set("d", if enable == "0" { "1111" } else { "10Z1" });
        run.set("en", enable);
        run.set("clr", clear);
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!((run.value("a"), run.value("b")), (a, b));
    }
}

#[test]
fn native_flip_flops_sample_their_characteristic_functions_on_each_rising_edge() {
    for (mode, expected) in [
        ("d", ["1", "1", "0", "0"]),
        ("t", ["1", "0", "0", "0"]),
        ("jk", ["1", "0", "0", "0"]),
        ("sr", ["1", "X", "X", "0"]),
    ] {
        let mut ff = node("q", "Flip-Flop", 1);
        ff["flipFlopType"] = json!(mode);
        let mut wires = vec![wire("clk", 0, "q", 1), wire("s", 0, "q", 0)];
        if matches!(mode, "jk" | "sr") {
            wires.push(wire("r", 0, "q", 3));
        }
        let mut run = Run::new(
            vec![
                ff,
                input("s", "1"),
                input("r", "0"),
                node("clk", "Clock", 1),
            ],
            wires,
        );
        run.settle(1);
        assert_eq!(run.signals["q"], ["0", "1"]);
        for ((s, r), want) in [("1", "0"), ("1", "1"), ("0", "0"), ("0", "1")]
            .into_iter()
            .zip(expected)
        {
            run.set("s", s);
            run.set("r", r);
            run.settle(1);
            run.sim.toggle_clocks();
            run.settle(1);
            let inverted = match want {
                "1" => "0",
                "0" => "1",
                _ => "X",
            };
            assert_eq!(run.signals["q"], [want, inverted], "{mode}, S={s}, R={r}");
            run.sim.toggle_clocks();
            run.settle(1);
        }
    }
}

#[test]
fn sparse_ram_and_rom_use_asynchronous_reads_and_only_write_on_a_known_enabled_edge() {
    let addr = "1".repeat(24);
    let word = "10X0".repeat(32);
    let data = "0Z01".repeat(32);
    let zeros = "0".repeat(128);
    let mut nodes = vec![
        input("addr", &addr),
        input("d", &data),
        input("we", "1"),
        input("clk", "1"),
    ];
    for kind in ["RAM", "ROM"] {
        nodes.push(json!({"id":kind,"kind":kind,"width":128,"addressBits":24,
                          "contents":{"16777215":word}}));
    }
    let wires = vec![
        wire("addr", 0, "RAM", 0),
        wire("addr", 0, "ROM", 0),
        wire("d", 0, "RAM", 1),
        wire("clk", 0, "RAM", 2),
        wire("we", 0, "RAM", 3),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    assert_eq!(run.value("RAM"), word);
    for we in ["0", "X", "Z", "1"] {
        run.set("clk", "0");
        run.set("we", we);
        run.settle(1);
        run.set("clk", "1");
        run.settle(1);
        assert_eq!(run.value("ROM"), word);
        assert_eq!(
            run.value("RAM"),
            if we == "1" {
                "0X01".repeat(32)
            } else {
                word.clone()
            }
        );
    }
    run.set("addr", &"0".repeat(24));
    run.settle(1);
    assert_eq!(run.value("RAM"), zeros);
    run.set("addr", &"Z".repeat(24));
    run.set("clk", "0");
    run.settle(1);
    run.set("clk", "1");
    run.settle(1);
    assert_eq!(run.value("RAM"), "X".repeat(128));
    assert_eq!(run.value("ROM"), "X".repeat(128));
    run.set("addr", &"0".repeat(24));
    run.settle(1);
    assert_eq!(run.value("RAM"), zeros);

    let edited = |run: &mut Run, nodes: &[Value]| {
        run.sim = run
            .sim
            .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
            .unwrap();
        run.settle(1);
    };
    // Source settings in the candidate select the originally written address.
    nodes.push(node("probe", "Probe", 1));
    nodes[4]["contents"]["1"] = json!(word);
    edited(&mut run, &nodes);
    assert_eq!(run.value("RAM"), "0X01".repeat(32));
    let mut fresh = Run::new(nodes.clone(), wires.clone());
    fresh.settle(1);
    assert_eq!(fresh.value("RAM"), word);
    nodes[4]["contents"]["16777215"] = json!(zeros);
    edited(&mut run, &nodes);
    assert_eq!(run.value("RAM"), zeros);
}

#[test]
fn editing_a_high_derived_clock_preserves_q_until_a_real_edge() {
    let mut nodes = vec![
        input("d", "1"),
        input("low", "0"),
        input("high", "1"),
        node("clk", "NOT", 1),
        node("q", "Flip-Flop", 1),
    ];
    let mut wires = vec![
        wire("high", 0, "clk", 0),
        wire("clk", 0, "q", 1),
        wire("d", 0, "q", 0),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    wires[0] = wire("low", 0, "clk", 0);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("q"), "0");
    run.set("low", "1");
    run.settle(1);
    run.set("low", "0");
    run.settle(1);
    assert_eq!(run.value("q"), "1");
    nodes.push(node("probe", "Probe", 1));
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.value("q"), "1");
    nodes[4]["flipFlopType"] = json!("t");
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    run.settle(1);
    assert_eq!(run.signals["q"], ["0", "1"]);
}

#[test]
fn memory_image_decodes_escaped_addresses_and_words() {
    let source = r#"{
        "nodes":[{"id":"addr","kind":"Input","width":1,"value":"1"},
                 {"id":"rom","kind":"ROM","width":4,"addressBits":1,
                  "contents":{"1":"0000","\u0031":"10\u00581"}}],
        "wires":[{"from":{"node":"addr","pin":0},"to":{"node":"rom","pin":0}}]
    }"#;
    let mut run = Run {
        sim: Simulator::new(source).unwrap(),
        signals: HashMap::new(),
    };
    run.settle(1);
    assert_eq!(run.value("rom"), "10X1");
}

#[test]
fn memory_schema_validates_canonical_sparse_images_and_pin_shapes() {
    let parse = |nodes: Vec<Value>, wires: Vec<Value>| {
        Simulator::new(&json!({"nodes":nodes,"wires":wires}).to_string())
    };
    assert!(parse(vec![node("m", "RAM", 1)], vec![]).is_ok());
    for (kind, width, property, value) in [
        ("ROM", 1, "addressBits", json!(25)),
        ("RAM", 1, "addressBits", json!(0)),
        ("ROM", 1, "addressBits", Value::Null),
        ("ROM", 2, "contents", json!({"256":"00"})),
        ("RAM", 2, "contents", json!({"01":"10"})),
        ("ROM", 2, "contents", json!({"0":"Z0"})),
        ("RAM", 2, "contents", json!({"0":"0"})),
        ("RAM", 2, "contents", Value::Null),
        ("Input", 1, "contents", json!({})),
        ("Register", 2, "addressBits", json!(4)),
        ("ROM", 1, "flipFlopType", json!("d")),
        ("Flip-Flop", 1, "flipFlopType", json!("D")),
        ("Flip-Flop", 2, "flipFlopType", json!("d")),
    ] {
        let mut n = node("m", kind, width);
        n[property] = value;
        assert!(parse(vec![n.clone()], vec![]).is_err(), "{n}");
    }
    for (kind, width, pin, bits) in [
        ("Flip-Flop", 1, 3, "1"),
        ("Register", 8, 1, "11"),
        ("RAM", 4, 0, "1111"),
        ("RAM", 4, 1, "11111111"),
        ("ROM", 2, 1, "1"),
    ] {
        assert!(
            parse(
                vec![node("m", kind, width), input("s", bits)],
                vec![wire("s", 0, "m", pin)]
            )
            .is_err()
        );
    }
}

#[test]
fn oscillator_diagnostics_follow_rom_address_bits_across_wide_words() {
    let mut run = Run::new(
        vec![
            input("en", "0"),
            node("addr", "AND", 1),
            node("split", "Splitter", 128),
            json!({"id":"rom","kind":"ROM","width":128,"addressBits":1,"contents":{"0":format!("1{}", "0".repeat(127))}}),
        ],
        vec![
            wire("en", 0, "addr", 0),
            wire("split", 127, "addr", 1),
            wire("addr", 0, "rom", 0),
            wire("rom", 0, "split", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("en", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["addr", "split", "rom"]));
}

#[test]
fn edited_clear_samples_the_settled_level_of_a_new_control_path() {
    for kind in ["Flip-Flop", "Register"] {
        for (source, derived, want) in [
            ("0", false, "1"),
            ("1", true, "1"),
            ("0", true, "0"),
            ("X", true, "X"),
        ] {
            let mut nodes = vec![input("d", "1"), node("clk", "Clock", 1), node("q", kind, 1)];
            let mut wires = vec![wire("d", 0, "q", 0), wire("clk", 0, "q", 1)];
            let mut run = Run::new(nodes.clone(), wires.clone());
            run.settle(1);
            run.sim.toggle_clocks();
            run.settle(1);
            assert_eq!(run.value("q"), "1");
            nodes.push(input("ctl", source));
            let driver = if derived {
                nodes.push(node("clear", "NOT", 1));
                wires.push(wire("ctl", 0, "clear", 0));
                "clear"
            } else {
                "ctl"
            };
            let clear_pin = if kind == "Flip-Flop" { 2 } else { 3 };
            wires.push(wire(driver, 0, "q", clear_pin));
            run.sim = run
                .sim
                .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
                .unwrap();
            run.settle(1);
            assert_eq!(
                run.value("q"),
                want,
                "{kind}, source {source}, derived {derived}"
            );
        }
    }
}

#[test]
fn an_input_change_during_an_edited_wave_does_not_clock_storage() {
    let nodes = vec![
        input("data", "1"),
        input("low", "0"),
        input("high", "1"),
        input("spare", "0"),
        node("q", "Flip-Flop", 1),
    ];
    let mut wires = vec![wire("data", 0, "q", 0), wire("low", 0, "q", 1)];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);

    wires[1] = wire("high", 0, "q", 1);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&run.sim.advance(1)).unwrap()["status"],
        "running"
    );
    run.set("spare", "1");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "0");

    run.set("high", "0");
    run.settle(1);
    run.set("high", "1");
    run.settle(1);
    assert_eq!(run.value("q"), "1");
}

#[test]
fn oscillation_diagnostics_follow_ram_data_only_when_the_loop_writes_memory() {
    for (address, we, members) in [
        ("osc", "0", json!(["osc"])),
        ("zero", "1", json!(["osc", "ram", "data"])),
    ] {
        let mut run = Run::new(
            vec![
                input("run", "0"),
                input("zero", "0"),
                node("osc", "NAND", 1),
                json!({"id":"ram","kind":"RAM","width":1,"addressBits":1,"contents":{"1":"1"}}),
                node("data", "NOT", 1),
                input("we", we),
            ],
            vec![
                wire("run", 0, "osc", 0),
                wire("osc", 0, "osc", 1),
                wire(address, 0, "ram", 0),
                wire("osc", 0, "ram", 2),
                wire("ram", 0, "data", 0),
                wire("data", 0, "ram", 1),
                wire("we", 0, "ram", 3),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("run", "1");
        let report = run.settle(1).0;
        assert_eq!(report["status"], "oscillating");
        assert_eq!(report["loopNodes"], members, "WE={we}");
    }
}

#[test]
fn editing_a_ram_data_wire_preserves_a_latch_on_the_address_bus() {
    let mut nodes = vec![
        input("set", "1"),
        input("zero", "0"),
        node("addr", "OR", 1),
        json!({"id":"ram","kind":"RAM","width":1,"addressBits":1,"contents":{"1":"1"}}),
    ];
    let mut wires = vec![
        wire("set", 0, "addr", 0),
        wire("ram", 0, "addr", 1),
        wire("addr", 0, "ram", 0),
        wire("zero", 0, "ram", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    nodes[0]["value"] = json!("0");
    run.set("set", "0");
    run.settle(1);
    assert_eq!(run.value("addr"), "1");

    wires[3] = wire("addr", 0, "ram", 1);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("addr"), "1");
}

#[test]
fn ram_writes_on_one_lane_do_not_make_another_lanes_readback_oscillate() {
    let mut run = Run::new(
        vec![
            input("run", "0"),
            input("one", "1"),
            node("osc", "NAND", 1),
            json!({"id":"toggle","kind":"Flip-Flop","width":1,"flipFlopType":"t"}),
            json!({"id":"ram","kind":"RAM","width":2,"addressBits":1,"contents":{"1":"10"}}),
            node("split", "Splitter", 2),
            node("join", "Joiner", 2),
            node("buffer", "OR", 1),
        ],
        vec![
            wire("run", 0, "osc", 0),
            wire("osc", 0, "osc", 1),
            wire("one", 0, "toggle", 0),
            wire("osc", 0, "toggle", 1),
            wire("osc", 0, "ram", 0),
            wire("osc", 0, "ram", 2),
            wire("one", 0, "ram", 3),
            wire("ram", 0, "split", 0),
            wire("toggle", 0, "join", 0),
            wire("join", 0, "ram", 1),
            wire("split", 1, "buffer", 0),
            wire("split", 1, "buffer", 1),
            wire("buffer", 0, "join", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("run", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    assert_eq!(report["loopNodes"], json!(["osc"]));
}

#[test]
fn plexers_route_each_address_and_preserve_agreement_on_unknown_selects() {
    let mut nodes = vec![
        input("s", "00"),
        json!({"id":"mux", "kind":"Multiplexer", "width":4, "selectBits":2}),
        json!({"id":"demux", "kind":"Demultiplexer", "width":4, "selectBits":2}),
        json!({"id":"dec", "kind":"Decoder", "width":1, "selectBits":2}),
    ];
    let mut wires = vec![
        wire("s", 0, "mux", 4),
        wire("s", 0, "demux", 1),
        wire("s", 0, "dec", 0),
        wire("mux", 0, "demux", 0),
    ];
    let data = ["10Z1", "10Z0", "1100", "0000"];
    for (i, value) in data.iter().enumerate() {
        let id = format!("in{i}");
        nodes.push(input(&id, value));
        wires.push(wire(&id, 0, "mux", i));
    }
    let mut run = Run::new(nodes, wires);
    for (i, value) in data.iter().enumerate() {
        run.set("s", &format!("{i:02b}"));
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("mux"), *value);
        for lane in 0..4 {
            assert_eq!(run.signals["dec"][lane], if i == lane { "1" } else { "0" });
            assert_eq!(
                run.signals["demux"][lane],
                if i == lane { *value } else { "0000" }
            );
        }
    }
    run.set("s", "0Z");
    run.settle(1);
    assert_eq!(run.value("mux"), "10ZX");
    assert_eq!(run.signals["dec"], ["X", "X", "0", "0"]);
    assert_eq!(run.signals["demux"], ["X0XX", "X0XX", "0000", "0000"]);
}

#[test]
fn plexers_bit_selector_groups_from_low_bits_and_zero_pads() {
    let mut run = Run::new(
        vec![
            input("s", "00"),
            input("word", "01010101"),
            json!({"id":"slice", "kind":"Bit Selector", "width":8, "outputBits":3}),
        ],
        vec![wire("word", 0, "slice", 0), wire("s", 0, "slice", 1)],
    );
    for (s, value) in [
        ("00", "101"),
        ("01", "010"),
        ("10", "001"),
        ("11", "000"),
        ("1X", "00X"),
    ] {
        run.set("s", s);
        run.settle(1);
        assert_eq!(run.value("slice"), value);
    }
    let mut run = Run::new(
        vec![json!({"id":"wide","kind":"Bit Selector","width":1,"outputBits":128})],
        vec![],
    );
    run.settle(1);
    assert_eq!(run.value("wide"), format!("{}X", "0".repeat(127)));
}

#[test]
fn plexers_support_all_128_ports_and_live_resizing() {
    let value = format!("1{}Z", "0".repeat(126));
    let nodes = vec![
        input("s", "1111111"),
        input("word", &value),
        json!({"id":"unpack","kind":"Demultiplexer","width":128,"selectBits":7}),
        json!({"id":"pack","kind":"Multiplexer","width":128,"selectBits":7}),
        node("bit", "Bit Selector", 128),
    ];
    let wires = vec![
        wire("s", 0, "unpack", 1),
        wire("s", 0, "pack", 128),
        wire("word", 0, "unpack", 0),
        wire("unpack", 127, "pack", 127),
        wire("pack", 0, "bit", 0),
        wire("s", 0, "bit", 1),
    ];
    let mut run = Run::new(nodes, wires);
    run.settle(1);
    assert_eq!(run.value("pack"), value);
    assert_eq!(run.value("bit"), "1");
    for select_bits in [1, 7] {
        let doc = json!({"nodes":[input("sel",&"1".repeat(select_bits)),
            {"id":"unpack","kind":"Demultiplexer","width":128,"selectBits":select_bits},
            input("word",&value)],"wires":[wire("sel",0,"unpack",1),wire("word",0,"unpack",0)]});
        run.sim = run.sim.edited(&doc.to_string()).unwrap();
        run.settle(1);
        assert_eq!(run.signals["unpack"].len(), 1 << select_bits);
        assert_eq!(run.signals["unpack"].last().unwrap(), &value);
    }
}

#[test]
fn plexers_validate_configuration_and_pin_widths() {
    for (kind, width, property, value) in [
        ("Decoder", 2, "selectBits", 1),
        ("Decoder", 1, "selectBits", 8),
        ("Multiplexer", 1, "selectBits", 0),
        ("Bit Selector", 4, "outputBits", 129),
        ("Bit Selector", 4, "selectBits", 1),
        ("AND", 1, "outputBits", 1),
    ] {
        let mut n = node("bad", kind, width);
        n[property] = json!(value);
        assert!(Simulator::new(&json!({"nodes":[n],"wires":[]}).to_string()).is_err());
    }
    let doc = json!({"nodes":[input("two","01"),node("mux","Multiplexer",1)],"wires":[wire("two",0,"mux",2)]});
    assert!(Simulator::new(&doc.to_string()).is_err());
}

#[test]
fn plexers_detect_feedback_through_a_selected_high_lane_and_output() {
    let mut run = Run::new(
        vec![
            input("enable", "0"),
            input("zero", &"0".repeat(128)),
            input("word", &format!("1{}", "0".repeat(127))),
            input("channel", "11"),
            input("index", "1111111"),
            node("mux", "Multiplexer", 128),
            node("bit", "Bit Selector", 128),
            json!({"id":"demux","kind":"Demultiplexer","width":128,"selectBits":2}),
            node("invert", "NOT", 1),
            node("gate", "AND", 1),
        ],
        vec![
            wire("zero", 0, "mux", 0),
            wire("word", 0, "mux", 1),
            wire("gate", 0, "mux", 2),
            wire("mux", 0, "demux", 0),
            wire("channel", 0, "demux", 1),
            wire("demux", 3, "bit", 0),
            wire("index", 0, "bit", 1),
            wire("bit", 0, "invert", 0),
            wire("invert", 0, "gate", 0),
            wire("enable", 0, "gate", 1),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("enable", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    let names = report["loopNodes"].as_array().unwrap();
    for id in ["mux", "demux", "bit", "invert", "gate"] {
        assert!(names.contains(&json!(id)), "{id} missing from {names:?}");
    }
    run.set("enable", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("bit"), "0");
}

#[test]
fn plexers_hold_feedback_when_only_an_unselected_mux_input_is_rewired() {
    let doc = |sel: &str, alternate: &str| {
        json!({
            "nodes": [input("s", sel), input("one", "1"), node("mux","Multiplexer",1), node("b","Buffer",1)],
            "wires": [wire("mux",0,"mux",0), wire(alternate,0,"mux",1), wire("s",0,"mux",2), wire("mux",0,"b",0)]
        })
    };
    let mut run = Run {
        sim: Simulator::new(&doc("1", "one").to_string()).unwrap(),
        signals: HashMap::new(),
    };
    run.settle(1);
    run.set("s", "0");
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    run.sim = run.sim.edited(&doc("0", "b").to_string()).unwrap();
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
}

#[test]
fn growing_a_mux_starts_a_new_data_return_on_the_old_select_pin_unknown() {
    let mut nodes = vec![
        input("a", "1"),
        input("b", "1"),
        input("address", "10"),
        node("mux", "Multiplexer", 1),
    ];
    let mut run = Run::new(
        nodes.clone(),
        vec![
            wire("a", 0, "mux", 0),
            wire("b", 0, "mux", 1),
            wire("mux", 0, "mux", 2),
        ],
    );
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    nodes[3]["selectBits"] = json!(2);
    let wires = [wire("mux", 0, "mux", 2), wire("address", 0, "mux", 4)];
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "X");
}

#[test]
fn shrinking_a_mux_starts_a_new_select_return_on_an_old_data_pin_unknown() {
    let mut nodes = vec![
        input("zero", "0"),
        input("one", "1"),
        input("address", "00"),
        json!({"id":"mux","kind":"Multiplexer","width":1,"selectBits":2}),
    ];
    let mut run = Run::new(
        nodes.clone(),
        vec![
            wire("one", 0, "mux", 0),
            wire("mux", 0, "mux", 2),
            wire("address", 0, "mux", 4),
        ],
    );
    run.settle(1);
    run.set("address", "10");
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    nodes[2] = input("address", "10");
    nodes[3]["selectBits"] = json!(1);
    let wires = [
        wire("zero", 0, "mux", 0),
        wire("one", 0, "mux", 1),
        wire("mux", 0, "mux", 2),
    ];
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "X");
}

#[test]
fn resizing_a_mux_keeps_a_held_bit_on_the_same_selected_data_pin() {
    let nodes = vec![
        input("one", "1"),
        input("address", "0"),
        node("mux", "Multiplexer", 1),
    ];
    let wires = vec![
        wire("one", 0, "mux", 0),
        wire("mux", 0, "mux", 1),
        wire("address", 0, "mux", 2),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("address", "1");
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    for (width, address, select_pin) in [(2, "01", 4), (1, "1", 2)] {
        let mut nodes = nodes.clone();
        let mut wires = wires.clone();
        nodes[1] = input("address", address);
        nodes[2]["selectBits"] = json!(width);
        wires[2] = wire("address", 0, "mux", select_pin);
        run.sim = run
            .sim
            .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("mux"), "1");
    }
}

#[test]
fn tying_an_unselected_lower_mux_input_to_the_selected_feedback_driver_preserves_q() {
    let nodes = vec![
        input("s", "0"),
        input("one", "1"),
        node("mux", "Multiplexer", 1),
    ];
    let mut wires = vec![
        wire("mux", 0, "mux", 1),
        wire("s", 0, "mux", 2),
        wire("one", 0, "mux", 0),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("s", "1");
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    *wires.last_mut().unwrap() = wire("mux", 0, "mux", 0);
    let mut nodes = nodes;
    nodes[0] = input("s", "1");
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "1");
}

#[test]
fn rewiring_a_redundant_mux_select_bit_preserves_a_held_value() {
    let nodes = vec![
        input("set", "0"),
        input("zero", "0"),
        node("hold", "OR", 1),
        node("select", "Joiner", 2),
        json!({"id":"mux","kind":"Multiplexer","width":1,"selectBits":2}),
    ];
    let mut wires = vec![
        wire("set", 0, "hold", 0),
        wire("mux", 0, "hold", 1),
        wire("hold", 0, "mux", 0),
        wire("hold", 0, "mux", 1),
        wire("set", 0, "mux", 2),
        wire("zero", 0, "mux", 3),
        wire("select", 0, "mux", 4),
        wire("zero", 0, "select", 1),
        wire("zero", 0, "select", 0),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.set("set", "1");
    run.settle(1);
    run.set("set", "0");
    run.settle(1);
    assert_eq!(run.value("mux"), "1");
    // The high select bit stays low, so both reachable addresses still select hold.
    *wires.last_mut().unwrap() = wire("mux", 0, "select", 0);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "1");
}

#[test]
fn a_mux_with_identical_data_inputs_cannot_oscillate_through_its_select_pin() {
    let mut run = Run::new(
        vec![
            input("enable", "0"),
            node("ring", "NAND", 1),
            node("mux", "Multiplexer", 1),
        ],
        vec![
            wire("enable", 0, "ring", 0),
            wire("ring", 0, "ring", 1),
            wire("ring", 0, "mux", 0),
            wire("ring", 0, "mux", 1),
            wire("mux", 0, "mux", 2),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "1");
    run.set("enable", "1");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["ring"]));
}

#[test]
fn selecting_between_the_highest_mux_inputs_can_sustain_an_oscillation() {
    let mut wires = vec![
        wire("one", 0, "mux", 126),
        wire("last", 0, "mux", 127),
        wire("select", 0, "mux", 128),
        wire("mux", 0, "select", 0),
    ];
    for bit in 1..7 {
        wires.push(wire("one", 0, "select", bit));
    }
    let mut run = Run::new(
        vec![
            input("one", "1"),
            input("last", "1"),
            node("select", "Joiner", 7),
            json!({"id":"mux","kind":"Multiplexer","width":1,"selectBits":7}),
        ],
        wires,
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("mux"), "1");
    // Input 126 drives 1 and 127 drives 0, so selecting with Q now inverts Q.
    run.set("last", "0");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["select", "mux"]));
}

#[test]
fn plexers_exclude_unselected_mux_drivers_from_an_oscillating_loop() {
    let mut run = Run::new(
        vec![
            input("s", "0"),
            input("enable", "0"),
            node("mux", "Multiplexer", 1),
            node("osc", "NAND", 1),
            node("mirror", "Buffer", 1),
        ],
        vec![
            wire("s", 0, "mux", 2),
            wire("osc", 0, "mux", 0),
            wire("osc", 0, "mirror", 0),
            wire("mirror", 0, "mux", 1),
            wire("mux", 0, "osc", 0),
            wire("enable", 0, "osc", 1),
        ],
    );
    run.settle(1);
    run.set("enable", "1");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["mux", "osc"]));
}

#[test]
fn plexers_rewiring_an_unselected_group_or_demux_output_keeps_a_held_bit() {
    let selector = |sel: &str, alternate: &str| {
        json!({
            "nodes": [input("sel",sel),input("one","1"),node("pack","Joiner",2),
                node("q","Bit Selector",2),node("mirror","Buffer",1)],
            "wires":[wire("q",0,"pack",0),wire(alternate,0,"pack",1),wire("pack",0,"q",0),
                wire("sel",0,"q",1),wire("q",0,"mirror",0)]
        })
    };
    let demux = |load: &str, data: &str| {
        json!({
            "nodes":[input("set",load),input("zero","0"),node("demux","Demultiplexer",1),
                gate("q","OR",1,3),node("mirror","Buffer",1)],
            "wires":[wire("q",0,"q",0),wire("set",0,"q",1),wire("demux",1,"q",2),
                wire("zero",0,"demux",1),wire(data,0,"demux",0),wire("q",0,"mirror",0)]
        })
    };
    for (before, control, after) in [
        (selector("1", "one"), "sel", selector("0", "mirror")),
        (demux("1", "zero"), "set", demux("0", "mirror")),
    ] {
        let mut run = Run {
            sim: Simulator::new(&before.to_string()).unwrap(),
            signals: HashMap::new(),
        };
        run.settle(1);
        run.set(control, "0");
        run.settle(1);
        assert_eq!(run.value("q"), "1");
        run.sim = run.sim.edited(&after.to_string()).unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("q"), "1");
    }
}

#[test]
fn arithmetic_units_expose_each_output_width_and_cascade() {
    let mut run = Run::new(
        vec![
            input("a", "1111"),
            input("b", "0011"),
            input("count", "10"),
            node("add", "Adder", 4),
            node("sub", "Subtractor", 4),
            node("mul", "Multiplier", 4),
            node("div", "Divider", 4),
            node("neg", "Negator", 4),
            node("abs", "Absolute", 4),
            node("cmp", "Comparator", 4),
            node("shift", "Shifter", 4),
            node("carry", "Probe", 1),
            node("high", "Probe", 1),
        ],
        vec![
            wire("a", 0, "add", 0),
            wire("b", 0, "add", 1),
            wire("add", 0, "sub", 0),
            wire("b", 0, "sub", 1),
            wire("add", 1, "sub", 2),
            wire("a", 0, "mul", 0),
            wire("b", 0, "mul", 1),
            wire("mul", 0, "div", 0),
            wire("b", 0, "div", 1),
            wire("mul", 1, "div", 2),
            wire("b", 0, "neg", 0),
            wire("neg", 0, "abs", 0),
            wire("a", 0, "cmp", 0),
            wire("b", 0, "cmp", 1),
            wire("b", 0, "shift", 0),
            wire("count", 0, "shift", 1),
            wire("add", 1, "carry", 0),
            wire("mul", 1, "high", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    for (id, expected) in [
        ("add", vec!["0010", "1"]),
        ("sub", vec!["1110", "1"]),
        ("mul", vec!["1101", "0010"]),
        ("div", vec!["1111", "0000"]),
        ("neg", vec!["1101"]),
        ("abs", vec!["0011"]),
        ("cmp", vec!["1", "0", "0"]),
        ("shift", vec!["1100"]),
        ("carry", vec!["1"]),
        ("high", vec!["0010"]),
    ] {
        assert_eq!(run.signals[id], expected, "{id}");
    }
}

#[test]
fn arithmetic_settings_and_secondary_pin_widths_are_validated() {
    for (kind, field, setting) in [
        ("Comparator", "numericType", "invalid"),
        ("Adder", "numericType", "signed"),
        ("Shifter", "shiftType", "invalid"),
        ("Divider", "shiftType", "logical-left"),
    ] {
        let mut part = node("p", kind, 4);
        part[field] = json!(setting);
        let doc = json!({"nodes":[part],"wires":[]});
        assert!(
            Simulator::new(&doc.to_string()).is_err(),
            "{kind} {field} {setting}"
        );
    }
    for (kind, pin, width) in [
        ("Adder", 1, 4),
        ("Subtractor", 1, 4),
        ("Multiplier", 1, 1),
        ("Divider", 1, 1),
        ("Comparator", 0, 4),
        ("Comparator", 2, 4),
    ] {
        let doc = json!({"nodes":[node("p",kind,4),node("out","Output",width)],
            "wires":[wire("p",pin,"out",0)]});
        assert!(
            Simulator::new(&doc.to_string()).is_err(),
            "{kind} output {pin} cannot drive {width} bits"
        );
    }
}

#[test]
fn arithmetic_mode_edits_change_live_values_without_rewiring() {
    let mut cmp = node("cmp", "Comparator", 8);
    let mut shift = node("sh", "Shifter", 8);
    let inputs = [
        input("a", "10000001"),
        input("b", "00000010"),
        input("n", "001"),
    ];
    let wires = vec![
        wire("a", 0, "cmp", 0),
        wire("b", 0, "cmp", 1),
        wire("a", 0, "sh", 0),
        wire("n", 0, "sh", 1),
    ];
    let mut nodes = inputs.to_vec();
    nodes.extend([cmp.clone(), shift.clone()]);
    let mut run = Run::new(nodes.clone(), wires.clone());
    assert_eq!(run.settle(2).0["status"], "stable");
    assert_eq!(run.signals["cmp"], ["1", "0", "0"]);
    assert_eq!(run.value("sh"), "00000010");
    cmp["numericType"] = json!("signed");
    shift["shiftType"] = json!("arithmetic-right");
    nodes[3] = cmp;
    nodes[4] = shift;
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(2).0["status"], "stable");
    assert_eq!(run.signals["cmp"], ["0", "0", "1"]);
    assert_eq!(run.value("sh"), "11000000");
}

#[test]
fn arithmetic_feedback_follows_the_high_operand_bit_to_the_one_bit_carry() {
    let mut nodes = vec![
        input("enable", "0"),
        input("negative", &format!("1{}", "0".repeat(127))),
        input("zero", "0"),
        node("join", "Joiner", 128),
        node("sum", "Adder", 128),
        node("invert", "NOT", 1),
        node("gate", "AND", 1),
    ];
    let mut wires = vec![
        wire("sum", 1, "invert", 0),
        wire("enable", 0, "gate", 0),
        wire("invert", 0, "gate", 1),
        wire("gate", 0, "join", 127),
        wire("join", 0, "sum", 0),
        wire("negative", 0, "sum", 1),
    ];
    for i in 0..127 {
        wires.push(wire("zero", 0, "join", i));
    }
    nodes.push(node("probe", "Probe", 128));
    wires.push(wire("sum", 1, "probe", 0));
    let mut run = Run::new(nodes, wires);
    assert_eq!(run.settle(4).0["status"], "stable");
    assert_eq!(run.value("probe"), "0");
    run.set("enable", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    for id in ["sum", "join", "invert", "gate"] {
        assert!(
            report["loopNodes"].as_array().unwrap().contains(&json!(id)),
            "{id}: {report}"
        );
    }
    run.set("enable", "0");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("probe"), "0");
}

#[test]
fn feeding_a_shifted_sign_back_to_the_distance_preserves_the_stored_sign() {
    let mut nodes = vec![
        input("force", "1111"),
        input("zero", "0"),
        node("q", "OR", 4),
        json!({"id":"shift","kind":"Shifter","width":4,"shiftType":"arithmetic-right"}),
        node("split", "Splitter", 4),
        node("dist", "Joiner", 2),
    ];
    let mut wires = vec![
        wire("force", 0, "q", 0),
        wire("shift", 0, "q", 1),
        wire("q", 0, "shift", 0),
        wire("dist", 0, "shift", 1),
        wire("shift", 0, "split", 0),
        wire("zero", 0, "dist", 0),
        wire("zero", 0, "dist", 1),
    ];
    let mut run = Run::new(nodes.clone(), wires.clone());
    run.settle(1);
    run.set("force", "0000");
    run.settle(1);
    assert_eq!(run.value("q"), "1111");

    nodes[0]["value"] = json!("0000");
    wires[5] = wire("split", 3, "dist", 0);
    run.sim = run
        .sim
        .edited(&json!({"nodes":nodes,"wires":wires}).to_string())
        .unwrap();
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.value("q"), "1111");
    assert_eq!(run.value("dist"), "01");
}

#[test]
fn shift_distance_feedback_does_not_make_the_sign_an_oscillator() {
    let mut wires = vec![
        wire("en", 0, "ring", 0),
        wire("ring", 0, "ring", 1),
        wire("ring", 0, "data", 3),
        wire("data", 0, "shift", 0),
        wire("dist", 0, "shift", 1),
        wire("shift", 0, "split", 0),
        wire("split", 3, "dist", 0),
        wire("zero", 0, "dist", 1),
    ];
    for bit in 0..3 {
        wires.push(wire("zero", 0, "data", bit));
    }
    let mut run = Run::new(
        vec![
            input("en", "0"),
            input("zero", "0"),
            node("ring", "NAND", 1),
            node("data", "Joiner", 4),
            json!({"id":"shift","kind":"Shifter","width":4,"shiftType":"arithmetic-right"}),
            node("split", "Splitter", 4),
            node("dist", "Joiner", 2),
        ],
        wires,
    );
    run.settle(1);
    run.set("en", "1");
    assert_eq!(run.settle(1).0["loopNodes"], json!(["ring"]));
}

#[test]
fn rotating_one_bit_cannot_oscillate_through_the_distance_pin() {
    for mode in ["rotate-left", "rotate-right"] {
        let mut run = Run::new(
            vec![
                input("en", "0"),
                node("ring", "NAND", 1),
                json!({"id":"shift","kind":"Shifter","width":1,"shiftType":mode}),
            ],
            vec![
                wire("en", 0, "ring", 0),
                wire("ring", 0, "ring", 1),
                wire("ring", 0, "shift", 0),
                wire("shift", 0, "shift", 1),
            ],
        );
        run.settle(1);
        run.set("en", "1");
        assert_eq!(run.settle(1).0["loopNodes"], json!(["ring"]), "{mode}");
    }
}

#[test]
fn steady_shift_distance_excludes_unrouted_bits_from_oscillation() {
    let mut run = Run::new(
        vec![
            input("enable", "0"),
            input("distance", "0"),
            node("gate", "AND", 1),
            node("invert", "NOT", 1),
            node("join", "Joiner", 2),
            node("split", "Splitter", 2),
            node("follower", "Buffer", 1),
            json!({"id":"sh","kind":"Shifter","width":2,"shiftType":"logical-right"}),
        ],
        vec![
            wire("enable", 0, "gate", 0),
            wire("invert", 0, "gate", 1),
            wire("gate", 0, "join", 0),
            wire("gate", 0, "follower", 0),
            wire("follower", 0, "join", 1),
            wire("join", 0, "sh", 0),
            wire("distance", 0, "sh", 1),
            wire("sh", 0, "split", 0),
            wire("split", 0, "invert", 0),
        ],
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    run.set("enable", "1");
    let report = run.settle(1).0;
    assert_eq!(report["status"], "oscillating");
    let members = report["loopNodes"].as_array().unwrap();
    assert!(members.contains(&json!("sh")));
    assert!(!members.contains(&json!("follower")), "{members:?}");
}

#[test]
fn lower_operand_bits_outside_an_arithmetic_feedback_path_are_not_oscillators() {
    for kind in ["Adder", "Subtractor"] {
        let mut run = Run::new(
            vec![
                input("enable", "0"),
                input("other", "00"),
                node("gate", "AND", 1),
                node("invert", "NOT", 1),
                node("follower", "Buffer", 1),
                node("join", "Joiner", 2),
                node("arithmetic", kind, 2),
                node("split", "Splitter", 2),
            ],
            vec![
                wire("enable", 0, "gate", 0),
                wire("invert", 0, "gate", 1),
                wire("gate", 0, "join", 1),
                wire("gate", 0, "follower", 0),
                wire("follower", 0, "join", 0),
                wire("join", 0, "arithmetic", 0),
                wire("other", 0, "arithmetic", 1),
                wire("arithmetic", 0, "split", 0),
                wire("split", 1, "invert", 0),
            ],
        );
        assert_eq!(run.settle(1).0["status"], "stable");
        run.set("enable", "1");
        let report = run.settle(1).0;
        assert_eq!(report["status"], "oscillating");
        let members = report["loopNodes"].as_array().unwrap();
        assert!(members.contains(&json!("arithmetic")));
        assert!(!members.contains(&json!("follower")), "{kind}: {members:?}");
    }
}

#[test]
fn rewiring_a_lower_operand_bit_preserves_a_held_higher_bit() {
    for kind in ["Adder", "Subtractor"] {
        let nodes = vec![
            input("set", "0"),
            input("zero", "0"),
            input("other", "00"),
            node("hold", "OR", 1),
            node("follower", "Buffer", 1),
            node("join", "Joiner", 2),
            node("arithmetic", kind, 2),
            node("split", "Splitter", 2),
        ];
        let mut wires = vec![
            wire("set", 0, "hold", 0),
            wire("split", 1, "hold", 1),
            wire("hold", 0, "join", 1),
            wire("hold", 0, "follower", 0),
            wire("join", 0, "arithmetic", 0),
            wire("other", 0, "arithmetic", 1),
            wire("arithmetic", 0, "split", 0),
            wire("zero", 0, "join", 0),
        ];
        let mut run = Run::new(nodes.clone(), wires.clone());
        run.set("set", "1");
        run.settle(1);
        run.set("set", "0");
        run.settle(1);
        assert_eq!(run.value("arithmetic"), "10");
        *wires.last_mut().unwrap() = wire("follower", 0, "join", 0);
        run.sim = run
            .sim
            .edited(&json!({"nodes": nodes, "wires": wires}).to_string())
            .unwrap();
        assert_eq!(run.settle(1).0["status"], "stable");
        assert_eq!(run.value("arithmetic"), "11", "{kind}");
    }
}

#[test]
fn unused_arithmetic_cascade_pin_stays_zero_with_an_undriven_net() {
    let mut run = Run::new(
        vec![
            input("a", "0111"),
            input("b", "0011"),
            input("flag", "Z"),
            input("extra", "ZZZZ"),
            node("add", "Adder", 4),
            node("sub", "Subtractor", 4),
            node("mul", "Multiplier", 4),
            node("div", "Divider", 4),
        ],
        {
            let mut wires = Vec::new();
            for id in ["add", "sub", "mul", "div"] {
                wires.extend([
                    wire("a", 0, id, 0),
                    wire("b", 0, id, 1),
                    wire(
                        if matches!(id, "add" | "sub") {
                            "flag"
                        } else {
                            "extra"
                        },
                        0,
                        id,
                        2,
                    ),
                ]);
            }
            wires
        },
    );
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.signals["add"], ["1010", "0"]);
    assert_eq!(run.signals["sub"], ["0100", "0"]);
    assert_eq!(run.signals["mul"], ["0101", "0001"]);
    assert_eq!(run.signals["div"], ["0010", "0001"]);
    run.set("flag", "X");
    run.set("extra", "X000");
    assert_eq!(run.settle(1).0["status"], "stable");
    assert_eq!(run.signals["add"], ["101X", "0"]);
    assert_eq!(run.signals["sub"], ["0XXX", "0"]);
    assert!(run.value("mul").contains('X'));
    assert!(run.value("div").contains('X'));
}
