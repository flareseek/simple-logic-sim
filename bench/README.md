# Browser benchmark

Run `npm run bench -- results.json` from the project root after installing the project dependencies. This builds the release WASM module and runs all six cases. The runner starts a loopback Vite server and headless Chromium. Set `CHROME_PATH` if the installed browser is outside the detected locations. Omit the output filename for `node bench/run.mjs` to print JSON. [Recorded baseline](baseline.json)

Each workload contains 1,000, 10,000 or 100,000 NOT gates in independent eight-gate chains. In the sparse case the clock drives every hundredth chain and the other chains receive a constant zero. In the dense case the clock drives every chain. Both start at zero, take two warm-up edges and then eight measured half-cycle edges. On every edge the harness compares **each gate** with the value implied by the clock, the source connection and the stage parity. At the final clock level all gates match in both workloads.

The benchmark uses the release Rust/WASM Worker and the editor's 2D canvas at 1024 × 640 CSS pixels, with its default viewport and device pixel ratio 1. Circuit generation and the independent oracle run outside the timed intervals. Each case gets a fresh page and Worker in the same browser process.

| Reported field | Measurement |
| --- | --- |
| `preparationMs` | Assign the generated document to the canvas, load the topology into the Worker, settle initial signals and deliver the first updated frame. |
| `loadWorkerMs` | Worker-reported circuit compilation, initial settling and change serialization. WASM startup and message transport fall outside this counter. |
| `evaluated` | Logic gate evaluations during one clock edge. |
| `workerMs` | Worker-reported elapsed compute time during the edge. |
| `replyToFrameMs` | Time from the decoded reply reaching the benchmark to the second animation-frame callback after applying the changes to the editor canvas. |
| `edgeToFrameMs` | Time from sending the edge command to that same frame boundary, including Worker computation, message transport and main-thread decoding. |

The frame measurements include a browser paint opportunity. Headless Chromium cannot report physical monitor presentation. The baseline preserves individual edge samples and the host and browser versions so changes in timing can be compared under similar conditions.

## First measured baseline

Apple M3 Pro, Darwin 25.6.0 arm64, Chrome 149.0.7827.55. Preparation is one measurement per case. Edge times are arithmetic means across the eight recorded edges.

| Gates | Activity | Preparation (ms) | Evaluated per edge | Worker (ms) | Reply to frame (ms) | Edge to frame (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 | Sparse | 42.7 | 16 | 0.01 | 16.40 | 16.59 |
| 1,000 | Dense | 20.6 | 1,000 | 0.36 | 15.74 | 16.44 |
| 10,000 | Sparse | 66.0 | 104 | 0.06 | 15.44 | 15.61 |
| 10,000 | Dense | 63.8 | 10,000 | 1.52 | 11.50 | 15.73 |
| 100,000 | Sparse | 436.5 | 1,000 | 0.34 | 3.19 | 3.81 |
| 100,000 | Dense | 423.5 | 100,000 | 19.25 | 27.60 | 118.74 |

## Routing and Worker transport comparison

The previous implementation (`80699ac`) and the optimized release WASM ran three times each on the same Apple M3 Pro with Chrome 149.0.7827.55. Each column reports the median across runs. Edge latency is averaged over eight measured edges within each run and includes decoding and canvas updates.

| Gates | Activity | Preparation before → after (ms) | Edge to frame before → after (ms) |
| ---: | --- | ---: | ---: |
| 1,000 | Sparse | 51.6 → 41.1 | 16.6 → 16.6 |
| 1,000 | Dense | 42.0 → 29.0 | 16.5 → 16.7 |
| 10,000 | Sparse | 106.4 → 71.3 | 15.6 → 15.9 |
| 10,000 | Dense | 95.1 → 67.3 | 15.8 → 15.9 |
| 100,000 | Sparse | 751.8 → 450.8 | 5.5 → 4.6 |
| 100,000 | Dense | 771.9 → 494.5 | 126.3 → 50.6 |

## Editing and pointer movement

These measurements compare `07ddaa5` with the input history and pointer repaint optimizations on an Apple M3 Pro in headless Chrome 149.0.7827.55. The editor opened 32,000 NOT gates in eight-gate chains. An inspector input drove either one chain or all chains. Each operation ended when the probe's DOM reading updated, and the input monitor and inspector were checked against it. Times are medians across three runs, each with one warm-up and seven measured edits.

| Active gates | Operation | Before (ms) | After (ms) |
| ---: | --- | ---: | ---: |
| 8 | Input change | 2.0 | 1.4 |
| 8 | Undo | 99.1 | 1.8 |
| 8 | Redo | 99.6 | 2.0 |
| 32,000 | Input change | 12.3 | 10.4 |
| 32,000 | Undo | 111.9 | 11.3 |
| 32,000 | Redo | 117.7 | 11.7 |

A separate canvas workload dispatched 48 pointer events over a board with 2,048 components and 1,024 automatic wires at 50% zoom. Median handler time per batch fell from 98.4 to 0.2 ms over an empty area and from 107.1 to 25.5 ms while dragging a component across grid cells. The final canvas pixels and wire paths matched in both versions.

## Feedback checkpoints

Two release WASM builds alternated in the same Node.js process on the M3 Pro. A transition set both inputs of a cross-coupled NOR latch and called `advance` until stable. Each batch verified complementary outputs and the gate evaluation count. Times are medians over 15 batches following five warm-ups and exclude canvas rendering and Worker transport.

| Workload | Transitions per batch | Evaluations per transition | Before | After |
| --- | ---: | ---: | ---: | ---: |
| One active SR latch and 100,000 idle NOT gates | 200 | 4 | 144.4 µs | 1.34 µs |
| 10,000 active SR latches | 48 | 40,000 | 2.08 ms | 2.12 ms |

## Wire editing

These editor workloads compare `bbf3325` with the optimized build on the same M3 Pro in headless Chrome 149.0.7827.55.

| Operation | Circuit | Before (ms) | After (ms) |
| --- | --- | ---: | ---: |
| Connect two pins | 16,523 components | 73.1 | 63.4 |
| Connect a named tunnel | 16,526 components | 99.1 | 75.8 |
| Drag a connected gate across 12 grid cells | 10,000 NOT gates in eight-gate chains | 196.6 | 60.3 |
| Drag three connected components across eight grid cells | 1,920 components, buffered buses and CMOS inverters | 37.4 | 25.3 |
| Resize a transistor over eight pointer moves | Same 1,920 components | 36.1 | 22.9 |

For connections, the timer ran from pressing the destination pin until the probe showed the propagated signal, the wire count updated, and the history controls were ready. Each build ran three times, with five measured add/undo/redo sequences following one warm-up. The table reports the median of the run medians. Ordinary wire redo took 60.3 ms before and 62.9 ms after.

Drag and resize times cover synchronous pointer handling and canvas drawing for the indicated moves, measured across five batches after warm-up. Samples during the gesture and after cancellation compared wire paths, junctions and rendered pixels against the previous build.

Clock latency varied between runs. For 100,000 gates switching together, edge-to-frame time went from 48.7 to 55.3 ms in the standard six-case benchmark. Six dedicated repeats per build measured 55.2 to 54.0 ms.

## Circuit preparation and signal propagation

The following comparison starts from the refactored editor and engine. The optimized build indexes shared terminals by pin and side, sweeps each shared wire vertex once per axis, and stores the destinations of each Rust output in a contiguous slice. Both versions ran the same six-case benchmark five times each on an Apple M3 Pro with Node 24.19.0 and headless Chrome 149.0.7827.55. The build that ran first alternated between pairs. The table shows medians across runs. Each edge time is the mean of the eight measured clock edges in one run.

| Gates | Activity | Preparation before → after (ms) | Edge to frame before → after (ms) |
| ---: | --- | ---: | ---: |
| 1,000 | Sparse | 49.1 → 55.9 | 16.6 → 16.6 |
| 1,000 | Dense | 40.8 → 36.8 | 16.6 → 16.6 |
| 10,000 | Sparse | 73.9 → 70.5 | 15.8 → 15.8 |
| 10,000 | Dense | 75.9 → 66.7 | 15.8 → 15.8 |
| 100,000 | Sparse | 430.9 → 394.4 | 4.8 → 4.8 |
| 100,000 | Dense | 489.6 → 370.1 | 53.3 → 60.1 |

Dense clock-to-frame latency varied substantially. In ten additional pairs running only the 100,000-gate dense case in a single Chromium process, the medians were 49.8 → 50.5 ms. Both builds produced the expected values and gate evaluation counts on every edge.

| Isolated operation | Workload | Before → after (ms) |
| --- | --- | ---: |
| Validate and prepare a document | 32,000 components with named tunnel pairs sharing two drivers | 61.23 → 42.70 |
| Validate and prepare a document | 256 pairs of 128-bit splitters and joiners, connected by 32,768 wires | 26.16 → 18.20 |
| Propagate an input transition in release WASM | 100,000 one-bit NOT gates in eight-stage chains | 6.03 → 3.97 |
| Serialize changed outputs with `take_changes` | 32,000 128-bit NOT gates switching together | 7.82 → 2.88 |

The document timings measure `prepareDocument` in Node, with three warm-ups and 15 alternating samples per build. The WASM timings use three paired runs with five warm-ups and 25 measured transitions per build in each run. Propagation ends when `advance(8192)` reports a stable circuit. Serialization measures the following `take_changes()` call. The comparison checked the returned JSON byte for byte across builds.

## Gate evaluation, dragging and editor updates

On the Apple M3 Pro, the following workloads compared the workspace immediately before and after each change. Times are medians. The engine and memory conversions ran under Node 24.19.0. Editor measurements used headless Chromium 149.0.7827.55.

| Operation | Workload | Before (ms) | After (ms) |
| --- | --- | ---: | ---: |
| Propagate one input change | 10,000 one-bit AND, NAND, OR and NOR gates, 32 inputs each | 1.534 | 0.284 |
| Propagate one input change | Same gates with two inputs each | 0.279 | 0.233 |
| Drag a connected NOT gate 12 grid steps | 10,000 NOT gates in eight-stage chains, including drawing | 65.7 | 33.3 |
| Undo or redo a monitored input's deletion | 2,000 monitored inputs | 59.5 | 44.4 |
| Format a RAM/ROM image for editing | 16,384 fully known 128-bit words | 55.4 | 8.9 |
| Parse that image back into words | Same image | 40.0 | 12.6 |

The gate benchmark toggled the last input of every gate and timed propagation until stable. It used three paired runs of 15 measured eight-transition batches after three warm-ups. Both builds produced identical changes and evaluation counts. Gates with a decisive input can skip later pins. On a 128-bit workload where all 32 inputs had to be read, propagation took 1.60 ms before and 0.80 ms after. Specializing the gate operations added 6,284 bytes to the uncompressed release WASM.

Drag timings cover synchronous pointer handling and canvas drawing. Each of three paired runs measured five drags after two warm-ups. Wire geometry and sampled pixels matched across builds, including after canceling a drag. The editor history measurement used three paired runs of 12 alternating Undo and Redo operations after four warm-ups. Each operation checked the row count, every reading and the last row's identity. A separate DOM mutation count dropped from 6,000 to two when undoing or redoing a single input rename.

Memory timings cover text conversion in the model. Each workload used three warm-ups and 15 alternating measurement pairs, with the formatted text and parsed words checked for equality. When one quarter of the words included an unknown bit, formatting took 44.6 → 14.2 ms and parsing took 46.3 → 22.9 ms.

All six standard NOT-chain workloads matched their signal and evaluation oracles. Across three paired runs, the 100,000-gate dense case took 46.6 → 57.4 ms from clock edge to frame. A follow-up alternated both builds ten times in one Chromium process. Its dense edge-to-frame medians were 46.2 → 44.7 ms, with individual run means spanning 40–69 ms. Dense preparation took 384.2 → 396.5 ms in that follow-up. The 1,000-gate sparse case averaged 16.6 ms to frame in both builds.

## Shifts, memory resizing and canvas redraws

These measurements compare individual changes against `109add3` on an Apple M3 Pro using Node 24.19.0 and headless Chromium 149.0.7827.55. Each row gives the median across three paired runs.

| Operation | Workload | Before (ms) | After (ms) |
| --- | --- | ---: | ---: |
| Propagate an input change until stable in release WASM | 4,096 128-bit shifters, one bit set in the data, all seven distance bits unknown | 6.20 | 0.58 |
| Same propagation with mixed X/Z data | Same shifters and unknown distance | 3.72 | 0.45 |
| Increase RAM/ROM address width from 16 to 18 bits | 32,768 stored 128-bit words, one quarter containing X | 18.92 | 5.07 |
| Widen memory words from 64 to 128 bits | Same number of stored words | 25.48 | 10.03 |
| Redraw a 1024 × 640 canvas at device pixel ratio 1 | Four connected input, NOT, buffer and probe chains | 0.89 | 0.16 |
| Step a settled combinational circuit | 512 NOT gates, from Step activation to the updated edge counter | 5.75 | 0.05 |

Shifter runs used six warm-ups and 25 measured input transitions. Across five shift modes and widths up to 128 bits, 7,680 outputs matched the previous WASM. A fully known distance with mixed X/Z data took 0.20 → 0.21 ms. Memory runs used four warm-ups and 17 alternating samples. Narrowing populated words from 128 to 65 bits took 19.86 → 14.56 ms.

Canvas runs used three warm-up batches and nine measured batches of 24 signal updates, with one bitmap snapshot per batch. Pixels matched across 40 combinations of zoom, pan and device pixel ratio. The Step timings are the mean of 25 activations per run after five warm-ups. Across those 25 steps the edge counter advanced, the canvas pixels stayed identical, and redraws fell from 25 to zero. Changing an input afterward updated the probe.

The combined changes passed the six standard NOT-chain workloads in three alternating pairs of runs. With 100,000 gates the sparse edge-to-frame median went from 5.1 to 3.1 ms and the dense median from 46.6 to 44.1 ms. Preparing these circuits took 354.8 → 360.2 ms and 324.4 → 336.2 ms respectively. Both 1,000-gate workloads measured 16.6 ms per edge before and after.

Ten further alternating pairs of the 100,000-gate dense case in one Chromium process measured 43.4 → 41.4 ms from edge to frame. Preparation measured 345.4 → 331.6 ms in this series, with overlapping ranges of 321–399 ms before and 311–375 ms after.

## Wide bus pin validation

The fixture connected each pin of 256 pairs of 128-bit splitters and joiners, for 32,768 wires. The validator now checks an individual bit pin against the bus width directly. The table gives median times in Node 24.19.0 on an Apple M3 Pro, across three runs with five warm-ups and 15 alternating samples per version in each run.

| Wire order | Validate document (ms) | Prepare document for the editor (ms) |
| --- | ---: | ---: |
| Connect pin 0 on every pair, then pin 1 on every pair, and so on | 13.18 → 2.23 | 26.28 → 14.25 |
| Connect all 128 pins on each pair before moving to the next | 2.76 → 2.26 | 14.13 → 14.20 |
| Control circuit with 8,192 one-bit NOT gates in a chain | 1.59 → 1.72 | 4.26 → 4.26 |

Each comparison checked the validated document, compiled engine circuit and wire-source map for equality.


## Fast raster playback

Run `npm run bench:runtime` to measure the built-in Raster & controller circuit through the production WASM engine and the editor's display canvas in headless Chromium. The benchmark opens the bus trace, selects Fast, and times 12 frame intervals after warm-up. Each regular frame advances 131,072 master-clock edges, including blanking. The result reports RGBA updates delivered to the canvas, elapsed time per frame and simulated edges per second. The test suite checks both complete pixel images and controller-driven palette changes. [Measurement script](runtime.mjs) · [Circuit](../examples/raster-controller.logic.json) · [Pixel checks](../tests/browser-raster-example.mjs)

On an Apple M3 Pro with Chrome 149.0.7827.55, one run produced 11.10 frames per second, a median interval of 89.75 ms and 1,455,547 simulated edges per second. This circuit exercises raster timing, a palette ROM and a divide-by-three enable. Measuring a complete NES requires a circuit with its CPU, PPU and cartridge logic.

### NES cartridge playback

On an Apple M3 Pro, the NES · NROM board ran a local Super Mario Bros. (World) cartridge at its configured 5,369,318 Hz. The table compares release builds against `382e2d9`. Each run started a fresh **Play from reset** worker, pressed Start on the title screen, and timed 100 frames from the first World 1-1 playfield with sound off. Each browser ran the two builds in before–after–after–before order. The rates count frames received from the worker.

| Browser | Before (frames/s) | After (frames/s) |
| --- | ---: | ---: |
| Google Chrome 158, headless | 29.8 | 59.5 |
| Safari 26.6.2 | 23.8 | 48.1 |

In a separate Chrome 158 editor test with live signals and sound enabled, the Runtime I/O canvas received 48.1 → 59.6 frames/s. The measurement used two fresh profiles per build and a 3.5-second sample in World 1-1. The cartridge regression also checks the title, CPU signals, bus trace, controller input and audio. [Cartridge test](../tests/browser-nes-cartridge.mjs)

## Editing reusable circuits

The following medians compare the editor model and canvas layout with `1f6a46a` on an Apple M3 Pro running Node 24.19. Each timing covers the operation named in the table.

| Operation | Workload | Before | After |
| --- | --- | ---: | ---: |
| Prepare an edit that connects an Input to a Probe | 1,024 NOT gates and a placed subcircuit containing a populated 32 KiB ROM | 2.82 ms | 0.20 ms |
| Apply a port rename to the parent sheet | 256 instances on a board with 33,280 wires | 2.59 ms | 0.26 ms |
| Recompute wire paths and junctions for one drag step | 8,192 components with 2,048 independent three-way fan-outs | 5.19 ms | 0.27 ms |

The first two rows use three runs after warm-up. The drag row uses five runs of 15 steps after warm-up. Preparing the fan-out cache added about 1–2 ms to the initial wire layout of that board. The drag comparison checked the resulting paths, junctions and paint order against a full rebuild.

## Live switch history

These medians compare the editor with `fc0f53b` on an Apple M3 Pro in headless Chrome 149. A switch drove one of 1,024 eight-buffer chains on a board with 7,170 wires. After four warm-up pairs, the benchmark alternated Undo and Redo 40 times each. Each measurement ran from the toolbar click until the signal monitor and inspector showed the expected values.

| Operation | Before | After |
| --- | ---: | ---: |
| Undo a switch toggle | 22.6 ms | 1.5 ms |
| Redo a switch toggle | 22.7 ms | 1.4 ms |

Both actions previously rebuilt all wire routes. Live input history now reuses the existing routes. [Browser regression test](../tests/browser-history.mjs)

## Hierarchical circuit preparation

The Node.js model prepared a board with four instances of a module, each containing eight 1,024-gate NOT chains. Across 15 alternating samples after warm-up, the median for expanding the hierarchy fell from 40.35 to 24.64 ms compared with `fc0f53b`. Preparing the complete circuit for the editor, including validation and compilation, fell from 111.16 to 96.06 ms. The comparison checked the expanded nodes and wires, compiled circuit, signal sources and saved document for equality.

## Divider simulation

These release WASM measurements compare the engine with `fc0f53b` on the same Apple M3 Pro. A common input changed the low dividend word on 4,096 dividers with nonzero upper words. Each run timed 15 alternating batches of 12 changes after four warm-up batches. The table reports the median of three runs' median times per change. Each change evaluated all 4,096 dividers.

| Divider width | Before | After |
| --- | ---: | ---: |
| 16 bits | 0.77 ms | 0.32 ms |
| 32 bits | 1.52 ms | 0.44 ms |
| 64 bits | 2.28 ms | 0.66 ms |
| 128 bits | 4.53 ms | 3.31 ms |

A separate control used zero upper words and 31 alternating batches of 36 changes. The 64-bit median was 0.32 ms in both builds. Across five repeats of the 128-bit control, the median went from 0.491 to 0.519 ms, about 6% slower.

## Bus trace export, wire editing and pointer movement

These measurements compare the changes with `6e1d756` on an Apple M3 Pro using Node 24.19.0 and headless Chrome 149.0.7827.55.

| Operation | Workload | Before | After |
| --- | --- | ---: | ---: |
| Export a full bus trace from release WASM | 256 rows, 16-bit address and 8-bit data | 63.2 µs | 14.6 µs |
| Export a full bus trace from release WASM | 256 rows, 128-bit address and data | 135.6 µs | 58.9 µs |
| Prepare a new wire on an 8,193-gate NOT chain | 8,191 existing wires with four bends each | 6.72 ms | 6.18 ms |
| Prepare the same edit with straight wires | 8,191 existing wires | 6.19 ms | 5.92 ms |
| Sweep the pointer across a fitted circuit | 128 moves, 32,768 components and 28,672 wires | 65.7 ms | 8.7 ms |
| Move between scattered positions on the same circuit | 128 moves | 72.8 ms | 32.4 ms |

The trace timings cover `take_trace()` through receipt of the JSON string in JavaScript. Each of three runs alternated the two builds for six warm-up batches and 25 measured batches. Each batch drained 32 full traces for the 16-bit address or 24 for the 128-bit address. A separate comparison checked byte-for-byte output at every signal width from 1 to 128, including empty reads, mixed X/Z values and a wrapped trace buffer.

Wire timings cover `prepareDocumentEdit` when connecting the final gate. Each of five runs used seven warm-ups and 25 alternating samples. Both builds produced the same validated document, engine circuit and wire signal sources as a full import.

The pointer workload fit 4,096 chains, each containing an input and seven NOT gates, onto a 1024 × 640 canvas at device pixel ratio 1. Three runs alternated the two builds for four warm-up batches and 11 measured batches. Component and pin hits, hover state and cursor shape matched at 571 positions. The canvas bitmap also matched.

## Browser draft exports and repeated subcircuits

These medians compare the changes with `6bebd97` on an Apple M3 Pro. Each workload alternated the two builds for five warm-up pairs and 21 measured pairs.

| Operation | Before | After |
| --- | ---: | ---: |
| Record a completed file download in IndexedDB | 16.5 ms | 0.2 ms |
| Expand 32,768 nested NOT gates into a flat circuit | 16.65 ms | 11.04 ms |
| Validate, expand and compile the same circuit | 63.07 ms | 51.77 ms |

Headless Chrome 149 saved a chain of 10,000 components and 9,999 wires, marked that revision as downloaded and reopened it. The first row measures only the transaction that records the download. In that sequence, the time to write the circuit rose from 9.7 to 10.2 ms and the time to read it fell from 6.0 to 5.0 ms.

Node 24.19.0 prepared four instances of a module containing eight 1,024-gate chains each. The comparison checked the expanded nodes and wires, boundary ports, compiled circuit, signal sources and saved document for equality.

## Canvas edits, sheet signals and multiplexer wiring

These measurements compare the editor with `c0c88fc` on an Apple M3 Pro running Node 24.19.0. Each time is the median of three run medians, with the two versions alternating within each run.

| Operation | Workload | Before | After |
| --- | --- | ---: | ---: |
| Update the layout and rebuild wire paths after rotating three adjacent gates | 16,384 gates and 14,336 routed wires | 32.53 ms | 20.08 ms |
| Build the signal lookup and project current values when opening a sheet | 8,192 gates, four levels deep | 27.00 ms | 22.43 ms |
| Validate and compile a multiplexer board on open | 256 multiplexers with 128 channels each, 32,768 wires grouped by source | 27.85 ms | 15.78 ms |

The layout test used seven warm-up pairs and 25 measured pairs. Both versions produced the same component placements, wire paths, junctions and paint order. The sheet test used five warm-up pairs and 21 measured pairs and checked wire sources, projected values and signal updates.

The wiring test used seven warm-up pairs and 21 measured pairs. Grouping the same wires by multiplexer gave opening times of 19.14 and 19.36 ms. An 8,192-gate NAND chain took 6.63 and 6.91 ms. Both versions returned the same compiled circuits or validation errors across 8,064 multiplexer, demultiplexer and decoder cases.

## Live signal snapshots and playback controls

These measurements compare against `db3ce9f` on an Apple M3 Pro. In Node 24.19.0, one input drove 8,191 probes with nested component IDs. After 30 warm-up pairs, 150 pairs alternated two release WASM builds and compared the snapshot JSON byte for byte.

| Operation | Before | After |
| --- | ---: | ---: |
| Export 8,192 changed 1-bit signals | 0.500 ms | 0.174 ms |
| Export 8,192 changed 8-bit signals | 0.564 ms | 0.242 ms |
| Construct the 1-bit circuit from its netlist | 7.27 ms | 7.67 ms |

The engine now encodes component IDs when it builds the topology. The construction timings are medians of 80 pairs after 20 warm-up pairs.

In headless Chrome 149, updating the playback controls for 12,000 stable responses took 14.4 ms before and 3.4 ms after (medians of nine runs). On a clock driving 64 NOT gates, 80 two-edge samples produced 80 canvas redraws before and zero after. All 80 single-edge samples still repainted the changed signals.

## Canvas wiring, NROM imports and Runtime I/O search

These comparisons use `aabf796` as the baseline on an Apple M3 Pro. The Node 24.19.0 measurements report the median of three run medians with alternating versions.

| Operation | Workload | Before | After |
| --- | --- | ---: | ---: |
| Rebuild canvas wire paths | 64 pairs of 128-channel decoders and multiplexers, 8,192 wires | 10.56 ms | 8.38 ms |
| Rebuild canvas wire paths | 4,096 pairs of NOT gates, 4,096 wires | 5.61 ms | 5.56 ms |
| Import a dense NROM-128 image | Mirror 16 KiB of PRG into a 32 KiB ROM | 1.55 ms | 0.68 ms |
| Import, validate and compile the dense image | Same circuit | 7.73 ms | 6.99 ms |
| Import a sparse NROM-128 image | Roughly one nonzero byte per 971 addresses | 0.11 ms | 0.16 ms |

The canvas comparison used one waypoint per wire, seven warm-up pairs and 31 measured pairs. Both versions produced identical wire paths, traces, junctions and paint order. The cartridge comparison used five warm-up pairs and 21 measured pairs and checked the memory contents and compiled circuit for equality.

In headless Chrome 149, a Runtime I/O dialog with five visible signal selectors searched 28,800 pins across 1,024 components. Synchronous handling of 15 search edits took 55.8 ms before and 23.9 ms after (medians of 15 sequences per version). Opening the same dialog took 9.3 ms in both versions across 60 measured opens per version. The comparison checked option labels, order, widths and retained selections.
