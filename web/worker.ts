import init, { Simulator } from './pkg/logic_engine'
import { MAX_STEP_EDGES, type Request, type WorkerResult } from './simulation'

type Progress = { status: 'running' | 'stable' | 'oscillating'; loopNodes: string[]; evaluated: number }
let engine: Simulator | undefined
const yieldWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const STEP_BUDGET_MS = 8

// Retain each simultaneous propagation wave across chunks. Yield only between
// chunks; the FIFO below prevents another operation from interleaving an edge.
async function settle(sim: Simulator, metrics: { evaluated: number; computeMs: number }) {
  let progress: Progress
  let yieldAt = performance.now() + STEP_BUDGET_MS
  do {
    const started = performance.now()
    progress = JSON.parse(sim.advance(8192))
    const finished = performance.now()
    metrics.computeMs += finished - started
    metrics.evaluated += progress.evaluated
    if (progress.status === 'running' && finished >= yieldAt) {
      await yieldWorker()
      yieldAt = performance.now() + STEP_BUDGET_MS
    }
  } while (progress.status === 'running')
  return progress
}

async function handle(request: Request): Promise<WorkerResult> {
  const requested = request.op === 'step' ? (request.edges === undefined ? 1 : request.edges) : 0
  if (request.op === 'step' && (!Number.isInteger(requested) || requested < 1 || requested > MAX_STEP_EDGES))
    throw Error(`Clock edges must be an integer from 1 to ${MAX_STEP_EDGES}.`)
  // Initialization can be retried by the next load after a failed WASM fetch.
  if (!engine) await init()
  const metrics = { evaluated: 0, computeMs: 0 }
  let candidate: Simulator | undefined
  let edgesAdvanced = 0
  try {
    let start = performance.now()
    if (request.op === 'load') candidate = new Simulator(request.circuitJson)
    if (request.op === 'edit' && engine) candidate = engine.edited(request.circuitJson)
    const sim = candidate ?? engine
    if (!sim) throw Error('Load a circuit first.')
    if (request.op === 'input') sim.set_input(request.node, request.value)
    metrics.computeMs += performance.now() - start
    const deadline = performance.now() + STEP_BUDGET_MS
    let progress = await settle(sim, metrics)
    while (edgesAdvanced < requested && progress.status === 'stable') {
      start = performance.now()
      sim.toggle_clocks()
      metrics.computeMs += performance.now() - start
      edgesAdvanced++
      progress = await settle(sim, metrics)
      if (performance.now() >= deadline) break
    }
    start = performance.now()
    const changesJson = sim.take_changes()
    metrics.computeMs += performance.now() - start
    if (candidate) {
      engine?.free()
      engine = candidate
      candidate = undefined
    }
    return {
      id: request.id,
      status: progress.status as WorkerResult['status'],
      changesJson,
      loopNodes: progress.loopNodes,
      ...metrics,
      edgesAdvanced,
      edgeAdvanced: edgesAdvanced > 0,
    }
  } finally {
    candidate?.free()
  }
}
let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    try {
      self.postMessage(await handle(data))
    } catch (error) {
      self.postMessage({
        id: data.id,
        status: 'error',
        changesJson: '{}',
        loopNodes: [],
        evaluated: 0,
        computeMs: 0,
        edgesAdvanced: 0,
        error: error instanceof Error ? error.message : String(error),
      } satisfies WorkerResult)
    }
  })
}
