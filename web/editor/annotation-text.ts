import { el, isImeKey } from './dom'

const dialog = el<HTMLDialogElement>('annotation-text-dialog')
const field = el<HTMLTextAreaElement>('annotation-text')
const form = dialog.querySelector('form')!

export function annotationTextHasDraft(): boolean {
  return dialog.open && field.value !== field.defaultValue
}

export function closeAnnotationText(): void {
  if (dialog.open) dialog.close()
}

dialog.querySelector<HTMLButtonElement>('button[type="button"]')!.onclick = closeAnnotationText
field.oninput = () => field.setCustomValidity('')
dialog.onkeydown = event => {
  if (event.key === 'Escape' && isImeKey(event)) event.preventDefault()
}
dialog.onclose = () => { if (!dialog.open) form.onsubmit = null }

export function editAnnotationText(initial: string, apply: (text: string) => void): void {
  field.value = initial
  field.defaultValue = field.value
  field.setCustomValidity('')
  form.onsubmit = event => {
    event.preventDefault()
    if (!dialog.open) return
    if (!field.value.trim()) {
      field.setCustomValidity('Enter text for the annotation.')
      field.reportValidity()
      return
    }
    const text = annotationTextHasDraft() ? field.value : initial
    closeAnnotationText()
    apply(text)
  }
  field.setSelectionRange(0, 0)
  dialog.showModal()
  field.scrollTop = 0
}
