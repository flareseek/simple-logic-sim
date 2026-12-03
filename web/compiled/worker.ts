import { compileNetlist, type PlayerBindings } from './netlist'
import type { EngineCircuit } from '../model/topology'

export type PlayerRequest =
  | { op: 'open'; circuit: EngineCircuit; io: PlayerBindings; controller?: string; clockHz?: number }
  | { op: 'input'; mask: number } | { op: 'sound'; enabled: boolean } | { op: 'pause'; paused: boolean }
export type PlayerReply = { ready?: boolean; frame?: Uint8Array; frames?: number; audio?: Uint8Array; error?: string }

let machine: ReturnType<typeof compileNetlist>, controller: string | undefined, clockHz: number | undefined
let timer: ReturnType<typeof setTimeout>, paused = true, sound = false, target = 0, batch = 2048
// An overdue slice still yields to input and Pause. Nested zero-delay timers
// can add several milliseconds to every slice while a game is catching up.
const wake = new MessageChannel()
let wakePending = false
function queueRun() {
  if (wakePending) return
  wakePending = true
  wake.port2.postMessage(null)
}
wake.port1.onmessage = () => {
  wakePending = false
  run()
}
function fail(error: unknown) {
  paused = true
  clearTimeout(timer)
  self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies PlayerReply)
}
function run() {
  if (paused) return
  try {
    const start = performance.now()
    let cycles = 0, frame: Uint8Array | undefined
    // Each bounded chunk releases the event loop for changes to the controller
    // or pause button, even if there is no frame sync in the current wiring.
    const limit = clockHz ? Math.ceil(clockHz / 120) : 250_000
    do {
      cycles += machine.step(Math.min(batch, limit - cycles), true, sound)
      frame = machine.takeFrameRgba()
    } while (!frame && cycles < limit && performance.now() - start < 8)
    const now = performance.now()
    batch = Math.max(8, Math.min(8192, Math.round(cycles * 2 / Math.max(0.05, now - start))))
    const audio = machine.takeAudio()
    if (frame || audio.length) {
      const transfer: ArrayBuffer[] = []
      if (frame) transfer.push(frame.buffer as ArrayBuffer)
      if (audio.length) transfer.push(audio.buffer as ArrayBuffer)
      self.postMessage({ frame, frames: machine.frames(), audio } satisfies PlayerReply, { transfer })
    }
    const interval = clockHz ? cycles * 1000 / clockHz : frame ? 1000 / 60 : 0
    target = Math.max(now - 8, target + interval)
    if (target > now) timer = setTimeout(run, target - now)
    else queueRun()
  } catch (error) { fail(error) }
}
self.onmessage = ({ data }: MessageEvent<PlayerRequest>) => {
  try {
    if (data.op === 'input') {
      if (controller) machine.setInput(controller, data.mask)
    } else if (data.op === 'sound') sound = data.enabled
    else if (data.op === 'pause') {
      paused = data.paused
      clearTimeout(timer)
      target = performance.now()
      if (!paused) queueRun()
    } else {
      clearTimeout(timer)
      controller = data.controller
      clockHz = data.clockHz
      const { display, audio } = data.io
      machine = compileNetlist(data.circuit, [], controller ? [controller] : [], { display, audio, clockHz })
      self.postMessage({ ready: true } satisfies PlayerReply)
      paused = false
      target = performance.now()
      queueRun()
    }
  } catch (error) { fail(error) }
}
