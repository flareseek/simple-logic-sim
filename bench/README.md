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
