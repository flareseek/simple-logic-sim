import { el, isImeKey } from './dom'

export function bindNewSubcircuit() {
  const dialog = el<HTMLDialogElement>('new-part-dialog')
  const name = el<HTMLInputElement>('new-part-name')
  const form = dialog.querySelector('form')!
  const close = () => { if (dialog.open) dialog.close() }
  el('new-part-cancel').onclick = close
  name.oninput = () => name.setCustomValidity('')
  dialog.onkeydown = event => {
    if (isImeKey(event) && (event.key === 'Enter' || event.key === 'Escape')) event.preventDefault()
  }
  dialog.onclose = () => { if (!dialog.open) form.onsubmit = null }

  function open(suggestedName: string, create: (value: string) => void, nameTaken?: (value: string) => boolean) {
    name.defaultValue = name.value = suggestedName
    name.setCustomValidity('')
    form.onsubmit = event => {
      event.preventDefault()
      const value = name.value.trim()
      if (nameTaken?.(value)) {
        name.setCustomValidity('A subcircuit with this name already exists in this sheet.')
        name.reportValidity()
        return
      }
      close()
      create(value)
    }
    dialog.showModal()
    name.select()
  }
  const hasDraft = () => dialog.open && name.value.trim() !== name.defaultValue
  return { button: el<HTMLButtonElement>('new-part'), open, close, hasDraft }
}
