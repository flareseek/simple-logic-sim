import type { observerBindings } from './model/runtime'
import type { topology } from './model'

export type Netlist = ReturnType<typeof topology>
export const MAX_STEP_EDGES = 64
type BoardSetup = { observers?: ReturnType<typeof observerBindings>; liveInput?: { node: string; value: string } }

export interface Transaction { edge: number; address: string; data: string; rw: string }
export type Operation =
  | ({ op: 'load' | 'edit'; circuit: Netlist } & BoardSetup)
  | { op: 'input'; node: string | string[]; value: string; quiet?: boolean }
  | { op: 'observe'; observers: NonNullable<BoardSetup['observers']> }
  | { op: 'fast'; sound?: boolean; clockHz?: number; liveSignals?: boolean }
  | { op: 'sync' }
  | { op: 'step'; edges?: number; sound?: boolean }
export type Request = { id: number } & (
  | ({ op: 'load' | 'edit'; circuitJson: string } & BoardSetup)
  | Exclude<Operation, { circuit: Netlist }>
)
export type RunOperation = Extract<Operation, { op: 'fast' | 'step' | 'sync' }>

export function encodeRequest(id: number, operation: Operation): Request {
  if ('circuit' in operation) {
    const { circuit, ...rest } = operation
    return { id, ...rest, circuitJson: JSON.stringify(circuit) }
  }
  return { id, ...operation }
}

export interface Result {
  id: number
  status: 'stable' | 'oscillating' | 'error'
  changes: Record<string, string[]>
  loopNodes: string[]
  evaluated: number
  computeMs: number
  edgesAdvanced: number
  trace?: Transaction[]
  frame?: Uint8Array
  // Low clock rates return a held level per edge. Auto and high Fast clocks return 48 kHz PCM.
  audio?: Uint8Array
  stopReason?: 'breakpoint' | 'trigger'
  edgeAdvanced?: boolean
  error?: string
}

// The WASM engine already emits JSON. Keep it serialized during the Worker
// handoff so the browser doesn't clone an array for every changed component.
export type WorkerResult = Omit<Result, 'changes'> & { changesJson: string }

export function decodeResult({ changesJson, ...result }: WorkerResult): Result {
  return { ...result, changes: JSON.parse(changesJson) }
}

export class Simulation {
  private worker?: Worker
  private nextId = 0
  private pending = new Map<number, { resolve: (r: WorkerResult) => void; reject: (e: Error) => void }>()
  constructor(private onFailure: (error: Error) => void) {}

  private startWorker() {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<WorkerResult>) => {
      const callback = this.pending.get(data.id)
      if (!callback) return
      this.pending.delete(data.id)
      if (data.status === 'error') callback.reject(new Error(data.error ?? 'Simulation failed.'))
      else callback.resolve(data)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      if (this.worker !== worker) return
      worker.terminate()
      this.worker = undefined
      const error = new Error(event.message || 'The simulation worker stopped.')
      for (const callback of this.pending.values()) callback.reject(error)
      this.pending.clear()
      this.onFailure(error)
    }
    return worker
  }
  send(operation: Operation): Promise<Result> {
    return new Promise<WorkerResult>((resolve, reject) => {
      if (!this.worker) {
        if (operation.op !== 'load') throw Error('Restart the simulation to continue.')
        this.worker = this.startWorker()
      }
      const id = ++this.nextId
      this.worker.postMessage(encodeRequest(id, operation))
      this.pending.set(id, { resolve, reject })
    }).then(decodeResult)
  }
}
