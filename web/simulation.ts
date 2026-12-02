import type { topology } from './model'

export type Netlist = ReturnType<typeof topology>
export const MAX_STEP_EDGES = 64
export type Operation =
  | { op: 'load' | 'edit'; circuit: Netlist }
  | { op: 'input'; node: string; value: string }
  | { op: 'step'; edges?: number }
export type Request = Operation & { id: number }
export interface Result {
  id: number
  status: 'stable' | 'oscillating' | 'error'
  changes: Record<string, string[]>
  loopNodes: string[]
  evaluated: number
  computeMs: number
  edgesAdvanced: number
  edgeAdvanced?: boolean
  error?: string
}

export class Simulation {
  private worker?: Worker
  private nextId = 0
  private pending = new Map<number, { resolve: (r: Result) => void; reject: (e: Error) => void }>()
  constructor(private onFailure: (error: Error) => void) {}

  private startWorker() {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Result>) => {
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
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        if (operation.op !== 'load') throw Error('Restart the simulation to continue.')
        this.worker = this.startWorker()
      }
      const id = ++this.nextId
      this.worker.postMessage({ id, ...operation })
      this.pending.set(id, { resolve, reject })
    })
  }
}
