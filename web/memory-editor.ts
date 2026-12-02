import { formatMemoryImage, MEMORY_DEFAULTS, parseMemoryImage, type Component, type MemoryContents } from './model'

export const memoryDialog = document.querySelector<HTMLDialogElement>('#memory-dialog')!
const form = memoryDialog.querySelector('form')!
const words = memoryDialog.querySelector('textarea')!
const error = memoryDialog.querySelector<HTMLElement>('[role="alert"]')!
const restartNote = memoryDialog.querySelector<HTMLElement>('#memory-restart-note')!
const apply = memoryDialog.querySelector<HTMLButtonElement>('[value="apply"]')!
const restart = memoryDialog.querySelector<HTMLButtonElement>('[value="restart"]')!
const cancel = memoryDialog.querySelector<HTMLButtonElement>('[type="button"]')!
cancel.onclick = () => memoryDialog.close()
memoryDialog.addEventListener('cancel', event => {
  if (apply.disabled) event.preventDefault()
})

export function setMemoryEngineUnavailable(unavailable: boolean) {
  if (apply.hidden === unavailable) return
  apply.hidden = unavailable
  restart.hidden = !unavailable
  restartNote.hidden = !unavailable
}

function setApplying(pending: boolean) {
  words.readOnly = pending
  apply.disabled = pending
  restart.disabled = pending
  cancel.disabled = pending
  apply.textContent = pending ? 'Applying…' : 'Apply'
  restart.textContent = pending ? 'Applying…' : 'Restart and apply'
}

export function openMemoryEditor(node: Component, commit: (contents: MemoryContents, restart: boolean) => Promise<boolean>) {
  const addressBits = node.addressBits ?? MEMORY_DEFAULTS.addressBits
  const title = node.kind === 'RAM' ? 'Initial contents' : 'Contents'
  memoryDialog.querySelector('h2')!.textContent = (node.label || node.kind) + ' · ' + title
  memoryDialog.querySelector<HTMLElement>('#memory-dimensions')!.textContent =
    (2 ** addressBits).toLocaleString() + ' words × ' + node.width + ' bits'
  words.defaultValue = formatMemoryImage(node.contents, node.width, addressBits)
  words.value = words.defaultValue
  error.hidden = true
  form.onsubmit = async event => {
    event.preventDefault()
    if (apply.disabled || event.submitter !== (apply.hidden ? restart : apply)) return
    try {
      const contents = parseMemoryImage(words.value, node.width, addressBits)
      error.hidden = true
      setApplying(true)
      if (await commit(contents, event.submitter === restart)) memoryDialog.close()
      else throw Error('Could not apply the contents. Your edits are still available.')
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
      error.hidden = false
      words.focus()
    } finally {
      setApplying(false)
    }
  }
  words.setSelectionRange(0, 0)
  memoryDialog.showModal()
  words.focus()
  words.scrollTop = 0
}
