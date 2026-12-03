import init, { Simulator } from './pkg/logic_engine'
import { MAX_STEP_EDGES, type Request, type WorkerResult } from './simulation'

type Progress = Pick<WorkerResult, 'evaluated' | 'edgesAdvanced' | 'loopNodes' | 'stopReason'> & {
  status: 'running' | 'stable' | 'oscillating'
  frameReady: boolean
  audioReady: boolean
}
let engine: Simulator | undefined
let observers: { display?: unknown; bus?: unknown; audio?: unknown } = {}
let streamedFastAudio = false
const yieldWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const SLICE_MS = 8
const TRACE_INTERVAL_MS = 100
let nextTraceAt = 0
const WORK_UNITS = 8192
const FAST_EDGES = 1_048_576
type AudioCapture = 'fast' | 'timed' | undefined

// Release the command queue at a settled edge. A slow propagation wave can
// span several WASM calls; resuming it must precede any input or clock change.
async function execute(sim: Simulator, edges: number, frameBoundary: boolean, audio: AudioCapture) {
  const run = audio === 'timed' ? 'run_timed_edges' : audio === 'fast' ? 'run_to_output'
    : frameBoundary ? 'run_to_frame' : 'run_edges'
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
      if ((frameBoundary && progress.frameReady) || (audio === 'fast' && progress.audioReady)) break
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

async function handle(request: Request): Promise<WorkerResult> {
  const fast = request.op === 'fast'
  const edges = fast ? FAST_EDGES : request.op === 'step' ? (request.edges === undefined ? 1 : request.edges) : 0
  if (request.op === 'step' && (!Number.isInteger(edges) || edges < 1 || edges > MAX_STEP_EDGES))
    throw Error(`Clock edges must be an integer from 1 to ${MAX_STEP_EDGES}.`)
  if (!engine) await init()
  let candidate: Simulator | undefined
  try {
    const start = performance.now()
    const replacing = request.op === 'load' || request.op === 'edit'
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
      nextTraceAt = 0
    }
    if (request.op === 'input') {
      if (Array.isArray(request.node)) sim.set_inputs(request.node, request.value)
      else sim.set_input(request.node, request.value)
    }
    const prepareMs = performance.now() - start
    let capture: AudioCapture
    if ((fast || request.op === 'step') && request.sound && observers.audio) capture = fast ? 'fast' : 'timed'
    // Fast plays each strobe once. Discard strobes accumulated before starting its stream.
    if (capture === 'fast' && !streamedFastAudio) sim.take_audio()
    const result = await execute(sim, edges, fast && !!observers.display, capture)
    if (request.op !== 'input') streamedFastAudio = capture === 'fast'
    const finish = performance.now()
    if (replacing && candidate) {
      const bindings = request.observers ?? {}
      sim.configure_observers(JSON.stringify(bindings))
      engine?.free()
      engine = candidate
      candidate = undefined
      observers = bindings
      nextTraceAt = 0
    }
    const quiet = (fast || (request.op === 'input' && request.quiet)) &&
      !result.stopReason && result.status === 'stable'
    const changesJson = quiet ? '{}' : sim.take_changes()
    const frame = observers.display ? sim.take_frame() : undefined
    const audio = capture === 'timed' ? sim.take_edge_audio() : capture === 'fast' ? sim.take_audio() : undefined
    // Rust continuously records into a 256-transaction ring, including during
    // quiet slices. Sample it at 10 Hz while running. Step, Pause and
    // breakpoint hits always drain the latest samples immediately.
    const traceDue = !quiet || finish >= nextTraceAt
    const trace = observers.bus && traceDue ? JSON.parse(sim.take_trace()) : undefined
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
