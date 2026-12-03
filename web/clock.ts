export const AUDIO_SAMPLE_RATE = 48_000
export const MAX_FAST_EDGES = 1_048_576

export function isHighRateClock(hz: number | undefined): hz is number {
  return hz !== undefined && 2 * hz >= AUDIO_SAMPLE_RATE
}

// Request about 10 ms of simulated time. Rust may yield sooner on a busy board.
export function fastClockBatch(clockHz: number) {
  return Math.min(MAX_FAST_EDGES, Math.ceil(2 * clockHz / 100))
}
