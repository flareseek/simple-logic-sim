import { formatMemoryImage, MEMORY_DEFAULTS, parseMemoryImage, type Component, type MemoryContents } from './model'

export const memoryDialog = document.querySelector<HTMLDialogElement>('#memory-dialog')!
const form = memoryDialog.querySelector('form')!
const words = memoryDialog.querySelector('textarea')!
const error = memoryDialog.querySelector<HTMLElement>('[role="alert"]')!
const apply = memoryDialog.querySelector<HTMLButtonElement>('[type="submit"]')!
memoryDialog.querySelector<HTMLButtonElement>('[type="button"]')!.onclick = () => memoryDialog.close()

export function openMemoryEditor(node: Component, commit: (contents: MemoryContents) => Promise<boolean>) {
  const addressBits = node.addressBits ?? MEMORY_DEFAULTS.addressBits
  const title = node.kind === 'RAM' ? 'Initial contents' : 'Contents'
  memoryDialog.querySelector('h2')!.textContent = (node.label || node.kind) + ' · ' + title
  memoryDialog.querySelector<HTMLElement>('#memory-dimensions')!.textContent =
    (2 ** addressBits).toLocaleString() + ' words × ' + node.width + ' bits'
  words.value = formatMemoryImage(node.contents, node.width, addressBits)
  error.hidden = true
  apply.disabled = false
  form.onsubmit = async event => {
    event.preventDefault()
    if (apply.disabled) return
    try {
      const contents = parseMemoryImage(words.value, node.width, addressBits)
      apply.disabled = true
      if (await commit(contents)) memoryDialog.close()
      else throw Error('The circuit could not apply these contents. Check the engine status and try again.')
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
      error.hidden = false
      words.focus()
    } finally {
      apply.disabled = false
    }
  }
  memoryDialog.showModal()
  words.focus()
}
