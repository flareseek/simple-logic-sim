import type { CircuitDocument } from '../model/components'
import { defaultControllerKeys, gamepadMask } from '../model/controller-keys'
import { topology } from '../model/topology'
import { observerBindings } from '../model/runtime'
import { AudioOutput } from './audio-output'
import { controllerKeyHint } from './controller-key-editor'
import { el } from './dom'
import type { PlayerReply, PlayerRequest } from '../compiled/worker'

/** An independent session always boots the current schematic and memory images. */
export function openCircuitPlayer(board: CircuitDocument) {
  if (!board.runtime?.display) throw Error('Connect a pixel display before opening the player.')
  const sources = new Map(), circuit = topology(board, sources)
  const dialog = el<HTMLDialogElement>('circuit-player')
  const canvas = el<HTMLCanvasElement>('player-screen')
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(256, 240)
  const keys = board.runtime.controllerKeys ?? defaultControllerKeys
  const status = el('player-status'), help = el('player-controller')
  const pause = el<HTMLButtonElement>('player-pause'), speaker = el<HTMLButtonElement>('player-sound')
  const audio = new AudioOutput()
  let worker: Worker | undefined
  let mask = 0, paused = false, frames = 0, ready = false, pollId = 0, sound = false, active = true
  const held = new Set<string>()
  ctx.clearRect(0, 0, 256, 240)
  function send(req: PlayerRequest) { worker?.postMessage(req) }
  function refresh() {
    status.textContent = (paused ? 'Paused' : 'Running') + ' · Frame ' + frames
    pause.textContent = paused ? 'Resume' : 'Pause'
    speaker.textContent = sound ? 'Mute sound' : 'Enable sound'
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
    if (ready && board.runtime?.controller && document.activeElement === canvas && document.hasFocus()) {
      let next = 0
      try { next = gamepadMask(navigator.getGamepads()) } catch { /* Keyboard remains available. */ }
      for (const [bit, codes] of keys.entries()) if (codes.some(code => held.has(code))) next |= 1 << bit
      if (next !== mask) send({ op: 'input', mask: next })
      mask = next
    }
    pollId = requestAnimationFrame(poll)
  }
  function key(event: KeyboardEvent, down: boolean) {
    if (!board.runtime?.controller || !keys.some(codes => codes.includes(event.code))) return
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
    refresh()
    canvas.focus()
  }
  speaker.onclick = async () => {
    sound = !sound
    try {
      if (sound) await audio.enable()
      else audio.disable()
      if (!active) return
      send({ op: 'sound', enabled: sound })
      refresh()
    } catch (error) {
      sound = false
      refresh()
      status.textContent = error instanceof Error ? error.message : String(error)
    }
    canvas.focus()
  }
  speaker.hidden = !board.runtime.audio
  speaker.textContent = 'Enable sound'
  pause.textContent = 'Pause'
  pause.disabled = speaker.disabled = true
  help.textContent = board.runtime.controller ? controllerKeyHint(keys) : ''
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
        refresh()
      }
      if (data.audio?.length && sound && !paused) audio.play(data.audio)
      if (data.frame) {
        const rgb = data.frame
        for (let i = 0; i < rgb.length; i++) {
          const color = rgb[i], j = i * 4
          image.data[j] = color >>> 16
          image.data[j + 1] = (color >>> 8) & 255
          image.data[j + 2] = color & 255
          image.data[j + 3] = 255
        }
        ctx.putImageData(image, 0, 0)
        frames = data.frames!
        refresh()
      }
    }
    send({ op: 'open', circuit, io: observerBindings(board.runtime, sources),
      controller: board.runtime.controller, clockHz: board.clockHz })
  } catch (error) { fail(error instanceof Error ? error.message : String(error)) }
}
