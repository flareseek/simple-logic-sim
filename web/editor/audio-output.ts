import { AUDIO_SAMPLE_RATE } from '../clock.ts'
export { AUDIO_SAMPLE_RATE }

const BLOCK_SAMPLES = 480
const START_DELAY = 0.02
const MAX_LOOKAHEAD = 0.12
const SPEAKER_GAIN = 0.15

function amplitude(sample: number) {
  return (sample - 128) * (SPEAKER_GAIN / 128)
}

/** Schedule unsigned circuit samples on the device clock, independently of canvas refreshes. */
export class AudioOutput {
  private context?: AudioContext
  private filter?: BiquadFilterNode
  private pending?: Uint8Array
  private pendingLength = 0
  private timer?: ReturnType<typeof setTimeout>
  private nextTime = 0
  private sources = new Set<AudioBufferSourceNode>()
  private edgeSource?: ConstantSourceNode
  private lastLevel?: number

  async enable(): Promise<void> {
    if (typeof AudioContext === 'undefined') throw Error('This browser does not support audio output.')
    const context = this.context ??= new AudioContext({ latencyHint: 'interactive' })
    try {
      await context.resume()
      if (this.context !== context || this.filter) return
      // An unsigned APU mix can have a constant offset even when its channels are idle.
      const filter = context.createBiquadFilter()
      filter.type = 'highpass'
      filter.frequency.value = 20
      filter.connect(context.destination)
      this.filter = filter
      this.pending = new Uint8Array(BLOCK_SAMPLES)
    } catch (error) {
      if (this.context !== context) return
      this.disable()
      throw error
    }
  }

  disable(): void {
    this.clear()
    this.filter?.disconnect()
    this.filter = undefined
    this.pending = undefined
    const context = this.context
    this.context = undefined
    if (context && context.state !== 'closed') void context.close().catch(() => {})
  }

  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pendingLength = 0
    this.nextTime = 0
    this.edgeSource?.stop()
    this.edgeSource?.disconnect()
    this.edgeSource = undefined
    this.lastLevel = undefined
    for (const source of this.sources) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    this.sources.clear()
  }

  play(samples: Uint8Array): void {
    if (this.context?.state !== 'running' || !this.pending || !samples.length) return
    if (this.pendingLength + samples.length >= BLOCK_SAMPLES) {
      this.schedule(samples)
      return
    }
    this.pending.set(samples, this.pendingLength)
    this.pendingLength += samples.length
    // Coalesce small worker replies, but also play the tail of a short stream.
    this.timer ??= setTimeout(() => this.schedule(), BLOCK_SAMPLES * 1000 / AUDIO_SAMPLE_RATE)
  }

  /** Hold each captured speaker level for one simulator edge at the selected Run speed. */
  playEdges(levels: Uint8Array, edgesPerSecond: number): void {
    const context = this.context
    if (context?.state !== 'running' || !this.filter || !levels.length) return
    const now = context.currentTime
    const start = this.nextTime > now ? this.nextTime : now + START_DELAY
    const count = Math.min(levels.length, 1 + Math.floor((now + MAX_LOOKAHEAD - start) * edgesPerSecond))
    if (count <= 0) return

    if (!this.edgeSource) {
      const source = context.createConstantSource()
      source.offset.value = 0
      source.connect(this.filter)
      source.start(start)
      this.edgeSource = source
    }
    for (let i = 0; i < count; i++) {
      const level = levels[i]
      if (level === this.lastLevel) continue
      this.edgeSource.offset.setValueAtTime(amplitude(level), start + i / edgesPerSecond)
      this.lastLevel = level
    }
    this.nextTime = start + count / edgesPerSecond
  }

  private schedule(samples?: Uint8Array) {
    clearTimeout(this.timer)
    this.timer = undefined
    const prefix = this.pendingLength
    this.pendingLength = 0
    const context = this.context
    if (context?.state !== 'running' || !this.filter || !this.pending || this.sources.size >= 32) return
    const now = context.currentTime
    const start = this.nextTime > now ? this.nextTime : now + START_DELAY
    const capacity = Math.floor((now + MAX_LOOKAHEAD - start) * AUDIO_SAMPLE_RATE)
    const length = Math.min(prefix + (samples?.length ?? 0), capacity)
    if (length <= 0) return

    const buffer = context.createBuffer(1, length, AUDIO_SAMPLE_RATE)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < Math.min(prefix, length); i++) channel[i] = amplitude(this.pending[i])
    if (samples)
      for (let i = prefix; i < length; i++) channel[i] = amplitude(samples[i - prefix])
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(this.filter)
    source.onended = () => {
      this.sources.delete(source)
      source.disconnect()
    }
    this.sources.add(source)
    source.start(start)
    this.nextTime = start + buffer.duration
  }
}
