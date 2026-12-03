import type { CircuitDocument } from '../model/components'
import { defaultControllerKeys, gamepadMask } from '../model/controller-keys'
import { topology } from '../model/topology'
import { observerBindings } from '../model/runtime'
import { AudioOutput } from './audio-output'
import { controllerKeyHint } from './controller-key-editor'
import { el } from './dom'
import { paintFrame } from './runtime-display'
import type { PlayerReply, PlayerRequest } from '../compiled/worker'

/** An independent session always boots the current schematic and memory images. */
export function openCircuitPlayer(board: CircuitDocument) {
  if (!board.runtime?.display) throw Error('Connect a pixel display before opening the player.')
  const sources = new Map(), circuit = topology(board, sources)
  const controller = board.runtime.controller
  // Start the independent session with released buttons, including its first clock edge.
  if (controller) {
    const input = circuit.nodes.find(node => node.id === controller)
    if (input) input.value = '00000000'
  }
  const dialog = el<HTMLDialogElement>('circuit-player')
  const canvas = el<HTMLCanvasElement>('player-screen')
  const ctx = canvas.getContext('2d')!
  const keys = board.runtime.controllerKeys ?? defaultControllerKeys
  const status = el('player-status'), help = el('player-controller')
  const pause = el<HTMLButtonElement>('player-pause'), speaker = el<HTMLButtonElement>('player-sound')
  const audio = new AudioOutput()
  let worker: Worker | undefined
  let mask = 0, paused = false, frames = 0, ready = false, pollId = 0, sound = false, active = true
  const held = new Set<string>()
  ctx.clearRect(0, 0, 256, 240)
  function send(req: PlayerRequest) { worker?.postMessage(req) }
  // Replacing a pressed button's text between pointerdown and pointerup can
  // cancel its click in WebKit. Only the frame counter changes during playback.
  function refreshStatus() {
    status.textContent = (paused ? 'Paused' : 'Running') + ' · Frame ' + frames
  }
  const release = () => {
    held.clear()
    if (mask) send({ op: 'input', mask: 0 })
    mask = 0
  }
  function fail(message: string) {
    ready = false
    worker?.terminate()
    worker = undefined
    audio.disable()
    status.textContent = message
    pause.disabled = speaker.disabled = true
  }
  function poll() {
    if (ready && controller && document.activeElement === canvas && document.hasFocus()) {
      let next = 0
      try { next = gamepadMask(navigator.getGamepads()) } catch { /* Keyboard remains available. */ }
      for (const [bit, codes] of keys.entries()) if (codes.some(code => held.has(code))) next |= 1 << bit
      if (next !== mask) send({ op: 'input', mask: next })
      mask = next
    }
    pollId = requestAnimationFrame(poll)
  }
  function key(event: KeyboardEvent, down: boolean) {
    if (!controller || !keys.some(codes => codes.includes(event.code))) return
    event.preventDefault()
    if (down) held.add(event.code)
    else held.delete(event.code)
  }
  canvas.onkeydown = e => key(e, true)
  canvas.onkeyup = e => key(e, false)
  canvas.onblur = release
  window.addEventListener('blur', release)
  dialog.onclose = () => {
    active = false
    cancelAnimationFrame(pollId)
    window.removeEventListener('blur', release)
    worker?.terminate()
    audio.disable()
  }
  el('player-close').onclick = () => dialog.close()
  pause.onclick = () => {
    paused = !paused
    send({ op: 'pause', paused })
    audio.clear()
    pause.textContent = paused ? 'Resume' : 'Pause'
    refreshStatus()
    canvas.focus()
  }
  speaker.onclick = async () => {
    sound = !sound
    speaker.textContent = sound ? 'Mute sound' : 'Enable sound'
    try {
      if (sound) await audio.enable()
      else audio.disable()
      if (!active) return
      send({ op: 'sound', enabled: sound })
    } catch (error) {
      if (!active) return
      sound = false
      speaker.textContent = 'Enable sound'
      status.textContent = error instanceof Error ? error.message : String(error)
    }
    canvas.focus()
  }
  speaker.hidden = !board.runtime.audio
  speaker.textContent = 'Enable sound'
  pause.textContent = 'Pause'
  pause.disabled = speaker.disabled = true
  help.textContent = controller ? controllerKeyHint(keys) : ''
  el('player-title').textContent = board.name
  status.textContent = 'Compiling circuit…'
  dialog.showModal()
  canvas.focus()
  poll()
  try {
    worker = new Worker(new URL('../compiled/worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = e => fail(e.message)
    worker.onmessage = ({ data }: MessageEvent<PlayerReply>) => {
      if (data.error) return fail(data.error)
      if (data.ready) {
        ready = true
        pause.disabled = speaker.disabled = false
        refreshStatus()
      }
      if (data.audio?.length && sound && !paused) audio.play(data.audio)
      if (data.frame) {
        paintFrame(ctx, data.frame)
        frames = data.frames!
        refreshStatus()
      }
    }
    send({ op: 'open', circuit, io: observerBindings(board.runtime, sources),
      controller, clockHz: board.clockHz })
  } catch (error) { fail(error instanceof Error ? error.message : String(error)) }
}
