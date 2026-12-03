import init, { Simulator } from './pkg/logic_engine'
import { AUDIO_SAMPLE_RATE, fastClockBatch, MAX_FAST_EDGES } from './clock'
import { MAX_STEP_EDGES, type Request, type WorkerResult } from './simulation'
import { checkClockHz } from './model/validation'
import { ToolbarCircuit } from './compiled/toolbar'

type Progress = Pick<WorkerResult, 'evaluated' | 'edgesAdvanced' | 'loopNodes' | 'stopReason'> & {
  status: 'running' | 'stable' | 'oscillating'
  frameReady: boolean
  audioReady: boolean
}
let engine: Simulator | undefined
let observers: Extract<Request, { op: 'observe' }>['observers'] = {}
let toolbar: ToolbarCircuit | undefined
let streamedFastAudio = false
let resampleClock = 0
const yieldWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const SLICE_MS = 8
const TRACE_INTERVAL_MS = 100
let nextTraceAt = 0
const SIGNAL_INTERVAL_MS = 1000 / 30
let nextSignalsAt = 0
let edgeParitySinceSnapshot = 0
let sampleNextEdge = false
const WORK_UNITS = 8192
const audioMethods = { fast: 'run_to_output', timed: 'run_timed_edges', resampled: 'run_clocked_edges' } as const
type AudioCapture = keyof typeof audioMethods | undefined

// Release the command queue at a settled edge. A slow propagation wave can
// span several WASM calls; resuming it must precede any input or clock change.
async function execute(sim: Simulator, edges: number, frameBoundary: boolean, audio: AudioCapture) {
  const run = audio ? audioMethods[audio] : frameBoundary ? 'run_to_frame' : 'run_edges'
  const deadline = performance.now() + SLICE_MS
  let yieldAt = deadline, edgesAdvanced = 0, evaluated = 0, computeMs = 0
  let progress: Progress
  do {
    const start = performance.now()
    const remaining = start >= deadline && edgesAdvanced > 0 ? 0 : edges - edgesAdvanced
    progress = JSON.parse(sim[run](remaining, WORK_UNITS))
    const now = performance.now()
    computeMs += now - start
    edgesAdvanced += progress.edgesAdvanced
    evaluated += progress.evaluated
    if (progress.status === 'oscillating' || progress.stopReason) break
    if (progress.status === 'stable') {
      if ((frameBoundary && progress.frameReady) || ((audio === 'fast' || audio === 'resampled') && progress.audioReady)) break
      if (edgesAdvanced >= edges || (now >= deadline && edgesAdvanced)) break
    }
    // Most budget expirations land partway through one ordinary edge. Drain
    // it directly before yielding. Large individual edges still yield slices.
    if (now >= yieldAt && (remaining === 0 || edgesAdvanced === 0)) {
      await yieldWorker()
      yieldAt = performance.now() + SLICE_MS
    }
  } while (true)
  return { status: progress.status as WorkerResult['status'], loopNodes: progress.loopNodes,
    stopReason: progress.stopReason, evaluated, edgesAdvanced, computeMs }
}

function executeCompiled(machine: NonNullable<ToolbarCircuit['machine']>, edges: number, sound: boolean, stopOnOutput: boolean) {
  const start = performance.now()
  let edgesAdvanced = 0
  // An unoptimized generated circuit or a very high target must still leave
  // regular opportunities for Pause and controller events on the worker queue.
  while (edgesAdvanced < edges) {
    const count = Math.min(edges - edgesAdvanced, 16_384)
    const advanced = stopOnOutput ? machine.stepToOutput(count, sound) : machine.stepEdges(count, false, sound)
    edgesAdvanced += advanced
    if (advanced < count || performance.now() - start >= SLICE_MS) break
  }
  return { status: 'stable' as const, loopNodes: [], stopReason: undefined,
    evaluated: 0, edgesAdvanced, computeMs: performance.now() - start }
}

async function handle(request: Request): Promise<WorkerResult> {
  const fast = request.op === 'fast'
  const clockHz = fast ? request.clockHz : undefined
  if (clockHz !== undefined) checkClockHz(clockHz)
  const liveSnapshot = fast && request.liveSignals && performance.now() >= nextSignalsAt
  let edges = fast ? (clockHz === undefined ? MAX_FAST_EDGES : fastClockBatch(clockHz))
    : request.op === 'step' ? (request.edges === undefined ? 1 : request.edges) : 0
  // Fixed batches can repeatedly land on the same clock phase. On a display
  // sample, finish one edge earlier if that exposes the opposite phase.
  if (liveSnapshot) {
    if (sampleNextEdge) edges = 1
    else if (edges > 1 && (edgeParitySinceSnapshot + edges) % 2 === 0) edges--
  }
  if (request.op === 'step' && (!Number.isInteger(edges) || edges < 1 || edges > MAX_STEP_EDGES))
    throw Error(`Clock edges must be an integer from 1 to ${MAX_STEP_EDGES}.`)
  if (!engine) await init()
  let candidate: Simulator | undefined
  try {
    const start = performance.now()
    const replacing = request.op === 'load' || request.op === 'edit'
    const liveInput = request.op === 'input' && toolbar?.trySetInput(request.node, request.value)
    if (engine && toolbar?.machine && !liveInput && request.op !== 'sync' && !(fast && toolbar.atFrequency(clockHz)))
      resampleClock = toolbar.release(engine) ?? 0
    if (request.op === 'load') {
      candidate = new Simulator(request.circuitJson)
      if (request.liveInput) candidate.set_input(request.liveInput.node, request.liveInput.value)
    }
    if (request.op === 'edit' && engine) {
      const input = request.liveInput
      candidate = input ? engine.edited_with_input(request.circuitJson, input.node, input.value)
        : engine.edited(request.circuitJson)
    }
    const sim = candidate ?? engine
    if (!sim) throw Error('Load a circuit first.')
    if (request.op === 'observe') {
      // A new breakpoint can be armed on the currently settled machine.
      // Rust validates the candidate bindings before replacing the capture.
      sim.configure_observers(JSON.stringify(request.observers))
      observers = request.observers
      toolbar?.invalidate()
      toolbar?.clearTrace()
      resampleClock = 0
      nextTraceAt = 0
    }
    if (request.op === 'input' && !liveInput) {
      if (Array.isArray(request.node)) sim.set_inputs(request.node, request.value)
      else sim.set_input(request.node, request.value)
      toolbar?.invalidate()
    }
    if (fast) toolbar?.start(sim, observers, clockHz)
    const machine = toolbar?.machine
    const prepareMs = performance.now() - start
    let capture: AudioCapture
    if ((fast || request.op === 'step') && request.sound && observers.audio) {
      if (clockHz !== undefined) capture = 2 * clockHz < AUDIO_SAMPLE_RATE ? 'timed' : 'resampled'
      else capture = fast ? 'fast' : 'timed'
    }
    const hz = capture === 'resampled' ? clockHz! : 0
    if (!machine && !replacing && request.op !== 'input' && hz !== resampleClock) {
      sim.set_audio_clock_hz(hz)
      resampleClock = hz
    }
    // Fast plays each strobe once. Discard strobes accumulated before starting its stream.
    if (capture === 'fast' && !streamedFastAudio) {
      if (machine) machine.takeAudio()
      else sim.take_audio()
    }
    const result = machine ? executeCompiled(machine, edges, !!capture, fast && clockHz === undefined)
      : await execute(sim, edges, fast && clockHz === undefined && !!observers.display, capture)
    if (request.op !== 'input') streamedFastAudio = capture === 'fast'
    const finish = performance.now()
    if (replacing && candidate) {
      const bindings = request.observers ?? {}
      sim.configure_observers(JSON.stringify(bindings))
      engine?.free()
      engine = candidate
      candidate = undefined
      observers = bindings
      resampleClock = 0
      nextTraceAt = 0
    }
    const quiet = (fast || (request.op === 'input' && request.quiet)) &&
      !result.stopReason && result.status === 'stable'
    const parity = (edgeParitySinceSnapshot + result.edgesAdvanced) % 2
    const publishSignals = !quiet || (liveSnapshot && parity !== 0)
    const changesJson = publishSignals ? (machine ? toolbar!.changes() : sim.take_changes()) : '{}'
    if (replacing) toolbar = new ToolbarCircuit(request.circuitJson, changesJson, request.liveInput)
    edgeParitySinceSnapshot = publishSignals ? 0 : parity
    if (liveSnapshot) {
      // A frame boundary or work limit can end the batch on the displayed phase.
      // Keep its dirty pins and sample after the next edge, at the normal clock rate.
      sampleNextEdge = !publishSignals
      if (publishSignals) nextSignalsAt = finish + SIGNAL_INTERVAL_MS
    } else if (!quiet || (fast && !request.liveSignals)) {
      nextSignalsAt = 0
      sampleNextEdge = false
    }
    const frame = observers.display ? (machine ? machine.takeFrameRgba() : sim.take_frame()) : undefined
    const audio = machine ? (capture ? machine.takeAudio() : undefined)
      : capture === 'fast' ? sim.take_audio() : capture ? sim.take_edge_audio() : undefined
    // Both engines continuously record into a 256-transaction ring, including during
    // quiet slices. Sample it at 10 Hz while running. Step, Pause and
    // breakpoint hits always drain the latest samples immediately.
    const traceDue = !quiet || finish >= nextTraceAt
    const trace = observers.bus && traceDue ? toolbar!.takeTrace(sim) : undefined
    if (observers.bus && traceDue) nextTraceAt = quiet ? finish + TRACE_INTERVAL_MS : 0
    return {
      ...result, id: request.id, changesJson, edgeAdvanced: result.edgesAdvanced > 0,
      computeMs: prepareMs + result.computeMs + performance.now() - finish,
      ...(frame?.length && { frame }), ...(audio?.length && { audio }), ...(trace?.length && { trace }),
    }
  } finally {
    candidate?.free()
  }
}

let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    try {
      const reply = await handle(data)
      const transfer: ArrayBuffer[] = []
      if (reply.frame) transfer.push(reply.frame.buffer as ArrayBuffer)
      if (reply.audio) transfer.push(reply.audio.buffer as ArrayBuffer)
      self.postMessage(reply, { transfer })
    } catch (error) {
      self.postMessage({ id: data.id, status: 'error', changesJson: '{}', loopNodes: [],
        evaluated: 0, computeMs: 0, edgesAdvanced: 0, edgeAdvanced: false,
        error: error instanceof Error ? error.message : String(error) } satisfies WorkerResult)
    }
  })
}
