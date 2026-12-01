import init, { Simulator } from './pkg/logic_engine'
import type { Request, Result } from './simulation'

type Progress = { status: 'running' | 'stable' | 'oscillating'; loopNodes: string[]; evaluated: number }
let engine: Simulator | undefined
const yieldWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

// Retain each simultaneous propagation wave across chunks. Yield only between
// chunks; the FIFO below prevents another operation from interleaving an edge.
async function settle(sim: Simulator, metrics: { evaluated: number; computeMs: number }) {
  let progress: Progress
  do {
    const started = performance.now()
    progress = JSON.parse(sim.advance(8192))
    metrics.computeMs += performance.now() - started
    metrics.evaluated += progress.evaluated
    if (progress.status === 'running') await yieldWorker()
  } while (progress.status === 'running')
  return progress
}

async function handle(request: Request): Promise<Result> {
  // Initialization can be retried by the next load after a failed WASM fetch.
  if (!engine) await init()
  const metrics = { evaluated: 0, computeMs: 0 }
  let candidate: Simulator | undefined
  let edgeAdvanced = false
  try {
    let start = performance.now()
    if (request.op === 'load') candidate = new Simulator(JSON.stringify(request.circuit))
    if (request.op === 'edit' && engine) candidate = engine.edited(JSON.stringify(request.circuit))
    const sim = candidate ?? engine
    if (!sim) throw Error('Load a circuit first.')
    if (request.op === 'input') sim.set_input(request.node, request.value)
    metrics.computeMs += performance.now() - start
    let progress = await settle(sim, metrics)
    if (request.op === 'step' && progress.status === 'stable') {
      start = performance.now()
      sim.toggle_clocks()
      metrics.computeMs += performance.now() - start
      edgeAdvanced = true
      progress = await settle(sim, metrics)
    }
    start = performance.now()
    const changes: Record<string, string[]> = JSON.parse(sim.take_changes())
    metrics.computeMs += performance.now() - start
    if (candidate) {
      engine?.free()
      engine = candidate
      candidate = undefined
    }
    return {
      id: request.id,
      status: progress.status as Result['status'],
      changes,
      loopNodes: progress.loopNodes,
      ...metrics,
      edgeAdvanced,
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
        changes: {},
        loopNodes: [],
        evaluated: 0,
        computeMs: 0,
        error: error instanceof Error ? error.message : String(error),
      } satisfies Result)
    }
  })
}
