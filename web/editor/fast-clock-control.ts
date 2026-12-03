import { checkClockHz, MAX_CLOCK_HZ } from '../model/validation'
import { el, isImeKey } from './dom'

export function bindFastClockControl(
  read: () => number | undefined,
  apply: (hz: number | undefined) => void,
  notice: (message: string, error?: boolean) => void,
  draftChanged: () => void,
) {
  const control = el('fast-clock-control'), input = el<HTMLInputElement>('fast-clock-hz')
  const speed = el<HTMLSelectElement>('speed')
  const liveOption = el('fast-live-option'), live = el<HTMLInputElement>('fast-live-signals')
  const preference = 'logicbench.fastLiveSignals'
  try {
    live.checked = localStorage.getItem(preference) === 'true'
  } catch { /* The checkbox also works for this session without storage. */ }
  live.addEventListener('change', () => {
    try { localStorage.setItem(preference, String(live.checked)) } catch { /* Storage is optional. */ }
  })
  input.max = String(MAX_CLOCK_HZ)

  function hasDraft() {
    return input.validity.badInput || input.value !== input.defaultValue
  }

  function display(hz: number | undefined) {
    const value = hz === undefined ? '' : String(hz)
    input.defaultValue = value
    input.value = value
  }

  function refresh(force = false) {
    if (force || !hasDraft()) display(read())
  }

  function commitDraft() {
    if (!hasDraft()) return true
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

  input.oninput = draftChanged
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
  speed.addEventListener('change', showForSpeed)
  showForSpeed()
  refresh(true)
  return { refresh, commitDraft, hasDraft }
}
