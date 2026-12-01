import type { topology } from './model'

export type Netlist = ReturnType<typeof topology>
export type Operation =
  | { op: 'load' | 'edit'; circuit: Netlist }
  | { op: 'input'; node: string; value: string }
  | { op: 'step' }
export type Request = Operation & { id: number }
export interface Result {
  id: number
  status: 'stable' | 'oscillating' | 'error'
  changes: Record<string, string[]>
  loopNodes: string[]
  evaluated: number
  computeMs: number
  edgeAdvanced?: boolean
  error?: string
}

export class Simulation {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  private nextId = 0
  private pending = new Map<number, { resolve: (r: Result) => void; reject: (e: Error) => void }>()
  private failure?: Error

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<Result>) => {
      const callback = this.pending.get(data.id)
      if (!callback) return
      this.pending.delete(data.id)
      if (data.status === 'error') callback.reject(new Error(data.error ?? 'Simulation failed.'))
      else callback.resolve(data)
    }
    this.worker.onerror = (event) => {
      this.failure = new Error(event.message || 'The simulation worker could not start.')
      for (const callback of this.pending.values()) callback.reject(this.failure)
      this.pending.clear()
    }
  }
  send(operation: Operation): Promise<Result> {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ id, ...operation })
    })
  }
}
