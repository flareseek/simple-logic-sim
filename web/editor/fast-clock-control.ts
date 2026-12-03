import { checkClockHz, MAX_CLOCK_HZ } from '../model/validation'
import { isHighRateClock } from '../clock'
import { el, isImeKey } from './dom'

export function bindFastClockControl(
  read: () => number | undefined,
  apply: (hz: number | undefined) => void,
  notice: (message: string, error?: boolean) => void,
  draftChanged: () => void,
  hasPendingChanges: () => boolean,
) {
  const control = el('fast-clock-control'), input = el<HTMLInputElement>('fast-clock-hz')
  const speed = el<HTMLSelectElement>('speed')
  const liveOption = el('fast-live-option'), live = el<HTMLInputElement>('fast-live-signals')
  const preference = 'logicbench.fastLiveSignals'
  let livePreference: boolean | undefined
  try {
    const saved = localStorage.getItem(preference)
    if (saved !== null) livePreference = saved === 'true'
  } catch { /* The checkbox also works for this session without storage. */ }
  live.addEventListener('change', () => {
    livePreference = live.checked
    try { localStorage.setItem(preference, String(live.checked)) } catch { /* Storage is optional. */ }
  })
  input.max = String(MAX_CLOCK_HZ)
  let editing = false

  function hasDraft() {
    // An earlier queued edit or Undo may still replace the displayed baseline.
    return input.validity.badInput || input.value !== input.defaultValue || (editing && hasPendingChanges())
  }

  function display(hz: number | undefined) {
    const value = hz === undefined ? '' : String(hz)
    input.defaultValue = value
    if (!editing) input.value = value
  }

  function refresh(force = false) {
    // Queued clock edits can finish while the user is typing the next value.
    if (force) editing = false
    display(read())
  }

  function commitDraft() {
    const changed = hasDraft()
    editing = false
    if (!changed) return true
    const hz = input.value === '' && !input.validity.badInput ? undefined : input.valueAsNumber
    try {
      if (hz !== undefined) checkClockHz(hz)
    } catch (error) {
      refresh(true)
      notice(error instanceof Error ? error.message : String(error), true)
      draftChanged()
      return false
    }
    display(hz)
    apply(hz)
    return true
  }

  input.oninput = () => {
    editing = true
    draftChanged()
  }
  input.onchange = commitDraft
  input.onblur = commitDraft
  input.onkeydown = event => {
    if (isImeKey(event)) return
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault()
      if (event.key === 'Escape') {
        refresh(true)
        draftChanged()
      }
      if (commitDraft()) input.blur()
    }
  }
  const showForSpeed = () => {
    control.hidden = liveOption.hidden = speed.value !== 'fast'
  }
  let manualSpeed = speed.value
  speed.addEventListener('change', () => {
    manualSpeed = speed.value
    showForSpeed()
  })
  function openBoard(hasDisplay: boolean) {
    const clockedDisplay = hasDisplay && isHighRateClock(read())
    speed.value = clockedDisplay ? 'fast' : manualSpeed
    live.checked = livePreference ?? clockedDisplay
    showForSpeed()
    refresh(true)
  }
  return { openBoard, refresh, commitDraft, hasDraft }
}
