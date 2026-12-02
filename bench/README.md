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
