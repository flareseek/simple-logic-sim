import { icon } from '../icons'
import { setMemoryEngineUnavailable } from '../memory-editor'
import type { CircuitDocument } from '../model'
import { AUDIO_SAMPLE_RATE, fastClockBatch } from '../clock'
import { MAX_STEP_EDGES, type Result, type RunOperation } from '../simulation'
import type { DocumentCommands } from './commands'
import { el } from './dom'
import type { ComponentInspector } from './inspector'
import { AudioOutput } from './audio-output'

// Clock deadlines and controls follow the same command queue as manual edits.
export class Playback {
  result?: Result
  error?: string
  private nextFrame = 0
  private nextAudio = 0
  private readonly audio = new AudioOutput()
  private readonly liveSignals = el<HTMLInputElement>('fast-live-signals')
  private soundEnabled = false
  private soundVersion = 0
  private edges = 0
  private displayedEdges?: number
  private displayedStableRunning?: boolean
  private running = false
  private timer?: number
  private runGeneration = 0
  private controlsVersion = 0

  constructor(
    private commands: DocumentCommands,
    private getDocument: () => CircuitDocument,
    private step: (operation: RunOperation) => Promise<Result>,
    private notice: (message: string, error?: boolean) => void,
    private soundChanged: (enabled: boolean) => void,
  ) {}

  toggleSound() {
    if (this.soundEnabled) return this.muteSound()
    this.soundEnabled = true
    this.soundChanged(true)
    const version = ++this.soundVersion
    void this.audio.enable().catch(error => {
      if (version !== this.soundVersion) return
      this.muteSound()
      this.notice(error instanceof Error ? error.message : 'Could not enable sound.', true)
    })
  }

  muteSound() {
    this.soundVersion++
    this.soundEnabled = false
    this.nextAudio = 0
    this.audio.disable()
    this.soundChanged(false)
  }

  clearSound() {
    this.nextAudio = 0
    this.audio.clear()
  }

  reset() {
    this.stop()
    this.edges = 0
    this.controlsVersion++
  }

  accept(result: Result) {
    if (this.error !== undefined || (this.result?.status === 'oscillating' && result.status === 'stable')) this.notice('')
    this.error = undefined
    this.result = result
    this.edges += result.edgesAdvanced
    if (result.status === 'oscillating' || result.stopReason) this.stop()
    if (result.stopReason) this.notice('Paused on ' + result.stopReason + ' at edge ' + this.edges + '.')
  }

  refreshOscillationDescription() {
    if (this.result?.status !== 'oscillating' || this.error !== undefined) return
    const doc = this.getDocument()
    const active = new Set(this.result.loopNodes)
    const gates = doc.nodes.filter(n => active.has(n.id))
    const selfDriven = new Set(doc.wires.filter(w => w.from.node === w.to.node &&
      (w.from.side ?? 'out') !== (w.to.side ?? 'in')).map(w => w.to.node))
    const nor = gates.find(n => n.kind === 'NOR' && selfDriven.has(n.id))
    const hint = nor && doc.nodes.some(n => n.kind === 'NOR' && n.id !== nor.id)
      ? `${nor.label || nor.kind} feeds its own input. For an SR latch, connect each NOR output to the other NOR’s input.`
      : 'Change an input to resume.'
    const description = `Oscillation detected in ${gates.map(n => n.label || n.kind).join(', ')}. ${hint}`
    const status = el('engine-status'), toast = el('toast')
    if (toast.classList.contains('error') && toast.textContent === status.title) toast.textContent = description
    status.title = description
  }

  unavailable(error: unknown) {
    this.error = error instanceof Error ? error.message : String(error)
    this.stop()
    this.render()
    this.notice(this.error, true)
  }

  render() {
    if (this.displayedEdges !== this.edges) {
      el('edge-count').textContent = 'Edge ' + this.edges
      this.displayedEdges = this.edges
    }
    const failed = this.error !== undefined
    // Stable batches can advance the counter without changing any controls.
    // Faults still refresh their descriptions, including renamed feedback gates.
    if (!failed && this.result?.status === 'stable') {
      if (this.displayedStableRunning === this.running) return
      this.displayedStableRunning = this.running
    } else this.displayedStableRunning = undefined
    const oscillating = this.result?.status === 'oscillating'
    setMemoryEngineUnavailable(failed)
    const badge = el('run-status')
    badge.classList.toggle('fault', failed || oscillating)
    badge.classList.toggle('running', this.running)
    badge.querySelector('span')!.textContent = failed ? 'Stopped' : oscillating ? 'Oscillating' : this.running ? 'Running' : 'Paused'
    const run = el<HTMLButtonElement>('run')
    const recover = el<HTMLButtonElement>('recover')
    run.hidden = failed
    recover.hidden = !failed
    if (failed) {
      recover.querySelector('span')!.textContent = this.result ? 'Restart' : 'Retry'
      if (this.result) recover.title = 'Restart from the current inputs and reset the clock and stored signals.'
      else recover.removeAttribute('title')
    }
    const action = this.running ? 'Pause' : 'Run'
    // Keep the pointer target attached if an edge completes while Pause is pressed.
    if (run.querySelector('span')!.textContent !== action)
      run.innerHTML = icon(this.running ? 'pause' : 'play', 17) + '<span>' + action + '</span>'
    el<HTMLButtonElement>('step').disabled = failed || this.running || !this.result || oscillating
    run.disabled = failed || !this.result || oscillating
    const status = el('engine-status'),
      indicator = el('engine-indicator')
    status.textContent = failed ? 'Engine unavailable' : oscillating
      ? 'Oscillation detected'
      : this.result
        ? 'Engine ready'
        : 'Starting engine'
    if (!failed && oscillating) this.refreshOscillationDescription()
    else status.title = this.error ?? 'Circuit simulation in a Web Worker'
    indicator.className = 'engine-indicator ' + (failed || oscillating ? 'fault' : this.result ? 'ready' : '')
  }

  get fastRunning() {
    return this.running && el<HTMLSelectElement>('speed').value === 'fast'
  }

  async pauseForPlayer() {
    const sync = this.fastRunning
    this.stop()
    if (sync) await this.step({ op: 'sync' })
    this.render()
  }

  private stop() {
    if (this.running) this.controlsVersion++
    this.running = false
    this.runGeneration++
    clearTimeout(this.timer)
    this.clearSound()
  }

  private fastStep(clockHz?: number) {
    return this.step({ op: 'fast', sound: this.soundEnabled, clockHz, liveSignals: this.liveSignals.checked })
  }

  private schedule(generation: number, nextAt?: number) {
    if (!this.running || generation !== this.runGeneration) return
    const fast = this.fastRunning
    const clockHz = fast ? this.getDocument().clockHz : undefined
    if (fast && clockHz === undefined) {
      this.timer = window.setTimeout(() => {
        void this.commands.inCurrentDocument(async () => {
          if (!this.running || generation !== this.runGeneration) return
          try {
            const started = performance.now(), soundVersion = this.soundVersion
            const result = await this.fastStep()
            if (!this.running || generation !== this.runGeneration) return
            const now = performance.now()
            let nextAt: number | undefined
            // Short slices return before a full frame or sound block. Pace each
            // stream by the amount produced, carrying its own deadline forward.
            if (result.frame) {
              this.nextFrame = Math.max(now, this.nextFrame + 1000 / 60.0988)
              nextAt = this.nextFrame
            }
            if (result.audio && soundVersion === this.soundVersion) {
              this.audio.play(result.audio)
              const duration = result.audio.length * 1000 / AUDIO_SAMPLE_RATE
              this.nextAudio = Math.max(now, (this.nextAudio || started) + duration)
              nextAt = Math.max(nextAt ?? 0, this.nextAudio)
            }
            this.schedule(generation, nextAt)
          } catch (error) {
            this.stop()
            this.render()
            throw error
          }
        })
      }, Math.max(0, (nextAt ?? 0) - performance.now()))
      return
    }
    const rate = clockHz === undefined ? Number(el<HTMLSelectElement>('speed').value) : 2 * clockHz
    const period = 1000 / rate
    // Refresh roughly once per display frame. An odd batch lets a plain clock
    // visibly alternate even when we sample its level only once per batch.
    const limit = Math.min(MAX_STEP_EDGES, Math.ceil(rate / 60))
    const batch = clockHz === undefined ? (limit % 2 === 0 ? limit - 1 : limit) : fastClockBatch(clockHz)
    const interval = batch * period
    const deadline = nextAt ?? performance.now() + interval
    this.timer = window.setTimeout(() => {
      void this.commands.inCurrentDocument(async () => {
        if (!this.running || generation !== this.runGeneration) return
        const started = performance.now(), soundVersion = this.soundVersion
        try {
          const result = fast ? await this.fastStep(clockHz)
            : await this.step({ op: 'step', edges: batch, sound: this.soundEnabled })
          if (!this.running || generation !== this.runGeneration) return
          if (result.audio && soundVersion === this.soundVersion) {
            if (rate >= AUDIO_SAMPLE_RATE) this.audio.play(result.audio)
            else this.audio.playEdges(result.audio, rate)
          }
          // Carry fractional deadlines across timer callbacks. Discard long
          // pauses (e.g. a background tab), and pace by the work actually done.
          const anchor = started - deadline >= interval ? started : deadline
          this.schedule(generation, anchor + result.edgesAdvanced * period)
        } catch (error) {
          this.stop()
          this.render()
          throw error
        }
      })
    }, Math.max(0, Math.ceil(deadline - performance.now())))
  }

  private start() {
    if (this.running || this.error !== undefined || this.result?.status !== 'stable') return
    this.running = true
    this.controlsVersion++
    this.nextFrame = performance.now()
    this.schedule(++this.runGeneration)
    this.render()
  }

  retime() {
    if (!this.running) return
    clearTimeout(this.timer)
    this.clearSound()
    this.nextFrame = performance.now()
    this.schedule(++this.runGeneration)
  }

  bindControls(inspector: ComponentInspector) {
    // Between press and release, a Worker reply can replace the circuit or turn
    // Pause into Run at a breakpoint. A held control belongs to its original action.
    for (const button of [el('run'), el('step')]) {
      const presses: Partial<Record<'pointer' | 'Enter' | ' ', number>> = {}
      button.addEventListener('pointerdown', () => { presses.pointer = this.controlsVersion })
      button.addEventListener('pointercancel', () => { delete presses.pointer })
      button.addEventListener('click', event => {
        if (!event.isTrusted || !event.detail) return
        const version = presses.pointer
        delete presses.pointer
        if (version !== undefined && version !== this.controlsVersion) event.stopImmediatePropagation()
      }, true)
      // Enter activates on keydown (including repeats), Space on keyup.
      const guardKey = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        if (event.type === 'keydown' && !event.repeat) presses[event.key] = this.controlsVersion
        const version = presses[event.key]
        if (version !== undefined && version !== this.controlsVersion) event.preventDefault()
        if (event.type === 'keyup') delete presses[event.key]
      }
      button.addEventListener('keydown', guardKey)
      button.addEventListener('keyup', guardKey)
    }
    inspector.onToolbarAction(el('run'), drafts => {
      if (this.running) {
        const sync = this.fastRunning
        this.stop()
        if (sync) void this.commands.inCurrentDocument(async () => { await this.step({ op: 'sync' }) })
        this.render()
      } else if (!drafts.length) this.start()
      else {
        const generation = this.runGeneration
        void this.commands.inCurrentDocument(async () => {
          if (!(await Promise.all(drafts)).includes(false) && generation === this.runGeneration) this.start()
        })
      }
    })
    inspector.onToolbarAction(el('step'), drafts => {
      void this.commands.inCurrentDocument(async () => {
        if (!(await Promise.all(drafts)).includes(false)) await this.step({ op: 'step' })
      })
    })
    el('speed').onchange = () => {
      if (this.running) {
        if (!this.fastRunning) void this.commands.inCurrentDocument(async () => { await this.step({ op: 'sync' }) })
        this.retime()
      }
    }
  }
}
