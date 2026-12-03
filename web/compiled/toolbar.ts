import type { Simulator } from '../pkg/logic_engine'
import type { EngineCircuit } from '../model/topology'
import type { Request, Transaction } from '../simulation'
import { isHighRateClock } from '../clock'
import { compileNetlist, type BinaryState } from './netlist'

type Bindings = Extract<Request, { op: 'observe' }>['observers']
type Machine = ReturnType<typeof compileNetlist>

// The initial Rust snapshot contains every readable pin, including monitors and
// nested module pins. Keep that layout for all later workbench snapshots.
function compileToolbar(circuitJson: string, pinsJson: string, controller: string | undefined,
  bindings: Bindings, hz: number | undefined, state: BinaryState) {
  const circuit: EngineCircuit = JSON.parse(circuitJson)
  for (const n of circuit.nodes) {
    if (n.kind === 'Input') n.value = state.inputs[n.id].toString(2).padStart(n.width, '0')
  }
  const pins: Record<string, string[]> = JSON.parse(pinsJson)
  const groups = Object.entries(pins).map(([id, words]) => ({ id, widths: words.map(word => word.length) }))
  const endpoints = groups.flatMap(group => group.widths.map((_, pin) => ({ node: group.id, pin })))
  const machine = compileNetlist(circuit, endpoints, controller ? [controller] : [], { ...bindings, clockHz: hz })
  let previous: number[] = []
  function changes() {
    const next = machine.readAll()
    const result: Record<string, string[]> = Object.create(null)
    let offset = 0
    for (const { id, widths } of groups) {
      if (widths.some((_, pin) => previous[offset + pin] !== next[offset + pin]))
        result[id] = widths.map((width, pin) => next[offset + pin].toString(2).padStart(width, '0'))
      offset += widths.length
    }
    previous = next
    return JSON.stringify(result)
  }
  return { machine, changes, resetSnapshot() { previous = [] } }
}

export class ToolbarCircuit {
  private compiled?: ReturnType<typeof compileToolbar>
  private hz?: number
  private nextAttempt = 0
  private active = false
  private pendingTrace: Transaction[] = []

  constructor(private circuitJson: string, private pinsJson: string,
    private controller?: { node: string; value: string }) {}

  get machine(): Machine | undefined { return this.active ? this.compiled!.machine : undefined }

  trySetInput(node: string | string[], word: string) {
    const machine = this.machine
    if (!machine || !this.controller || node !== this.controller.node ||
        word.length !== this.controller.value.length || !/^[01]+$/.test(word)) return false
    machine.setInput(node, Number.parseInt(word, 2))
    return true
  }

  invalidate() {
    this.compiled = undefined
    this.nextAttempt = 0
  }

  clearTrace() { this.pendingTrace = [] }

  // A rejected circuit continues through the four-state engine. Only switch
  // ownership once the destination has accepted the entire settled state.
  start(sim: Simulator, bindings: Bindings, hz: number | undefined) {
    if ((hz !== undefined && !isHighRateClock(hz)) || !bindings.display || bindings.breakpoint || bindings.trigger) return
    if (this.hz !== hz) {
      this.invalidate()
      this.hz = hz
    }
    if (this.active || performance.now() < this.nextAttempt) return
    let state: BinaryState
    try {
      state = JSON.parse(sim.binary_state())
    } catch {
      // A later edge can replace an unknown register or RAM value.
      this.nextAttempt = performance.now() + 1000
      return
    }
    try {
      this.compiled ??= compileToolbar(this.circuitJson, this.pinsJson, this.controller?.node, bindings, hz, state)
      const { machine } = this.compiled
      machine.restoreBinaryState(state)
      machine.restorePartialRaster(sim.partial_raster())
      machine.restoreAudioTimeline(sim.audio_timeline())
      this.compiled.resetSnapshot()
    } catch {
      this.nextAttempt = Infinity
      return
    }
    if (bindings.bus) this.saveTrace(JSON.parse(sim.take_trace()))
    this.active = true
  }

  atFrequency(hz: number | undefined) { return this.active && this.hz === hz }

  release(sim: Simulator) {
    const machine = this.machine
    if (!machine) return
    sim.restore_binary_state(JSON.stringify(machine.binaryState()))
    sim.restore_partial_raster(machine.partialRaster())
    const audio = machine.audioTimeline()
    sim.restore_audio_timeline(audio)
    this.saveTrace(machine.takeTrace())
    this.active = false
    return audio[2] ?? 0
  }

  changes() { return this.compiled!.changes() }

  private saveTrace(rows: Transaction[]) {
    this.pendingTrace = this.pendingTrace.concat(rows).slice(-256)
  }

  takeTrace(sim: Simulator): Transaction[] {
    const rows: Transaction[] = this.machine?.takeTrace() ?? JSON.parse(sim.take_trace())
    if (!this.pendingTrace.length) return rows
    this.saveTrace(rows)
    const merged = this.pendingTrace
    this.clearTrace()
    return merged
  }
}
