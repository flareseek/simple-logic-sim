import { exampleDocument } from '../examples'
import { memoryDialog } from '../memory-editor'
import { emptyCircuit, type CircuitDocument } from '../model'
import { el, isImeKey } from './dom'
import type { ComponentInspector } from './inspector'

export function downloadCircuit(circuit: CircuitDocument) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(circuit, null, 2)], { type: 'application/json' }),
  )
  // Keep logic operators such as + and ⊕ distinct in the suggested filename.
  const name = circuit.name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '')
    .trim().replace(/^[.\s]+/u, '')
  link.download = (name || 'circuit') + '.logic.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

interface FileActions {
  requestOpen(read: () => unknown, drafts: Promise<boolean>[]): void
  save(drafts: Promise<boolean>[]): void
  rename(name: string): void
  name(): string
  hasUnsavedChanges(): boolean
}

export function bindFileControls(inspector: ComponentInspector, actions: FileActions) {
  const input = el<HTMLInputElement>('file')
  let chooserDrafts: Promise<boolean>[] = []
  inspector.onToolbarAction(el('open'), drafts => {
    chooserDrafts = drafts
    input.click()
  })
  input.oncancel = () => { chooserDrafts = [] }
  input.onchange = () => {
    const file = input.files?.[0], drafts = chooserDrafts
    chooserDrafts = []
    input.value = ''
    if (file)
      actions.requestOpen(async () => {
        try {
          return JSON.parse(await file.text())
        } catch {
          throw Error('Could not read this file as circuit JSON.')
        }
      }, drafts)
  }
  inspector.onToolbarAction(el('save'), actions.save)
  inspector.onToolbarAction(el('new'), drafts => actions.requestOpen(emptyCircuit, drafts))
  const menu = el('example-menu')
  const examples = el('examples')
  let exampleDrafts: Promise<boolean>[] = []
  function showMenu(open: boolean, drafts: Promise<boolean>[] = []) {
    exampleDrafts = open ? drafts : []
    menu.hidden = !open
    examples.setAttribute('aria-expanded', String(open))
    if (open) examples.focus()
  }
  inspector.onToolbarAction(examples, drafts => showMenu(menu.hidden, drafts))
  examples.onkeydown = event => {
    // Selecting an example restores focus here while Enter can still be held.
    if (event.key === 'Enter' && event.repeat) event.preventDefault()
  }
  function dismissExamplesOutside(e: Event) {
    if (!(e.target as HTMLElement).closest('#example-menu,#examples')) showMenu(false)
  }
  document.addEventListener('pointerdown', dismissExamplesOutside)
  document.addEventListener('focusin', dismissExamplesOutside)
  for (const surface of [examples, menu]) {
    surface.addEventListener('keydown', event => {
      if (menu.hidden) return
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        showMenu(false)
        examples.focus()
      }
    })
  }
  menu.querySelectorAll<HTMLElement>('[data-example]').forEach((button) => {
    button.onclick = () => {
      const drafts = exampleDrafts
      showMenu(false)
      examples.focus()
      const example = exampleDocument(button.dataset.example)
      if (example) actions.requestOpen(() => example, drafts)
    }
  })
  const rename = el<HTMLDialogElement>('rename-dialog')
  const nameInput = el<HTMLInputElement>('circuit-name')
  const nameEdited = () => nameInput.value !== nameInput.defaultValue && nameInput.value.trim() !== actions.name()
  window.addEventListener('beforeunload', event => {
    const words = el<HTMLTextAreaElement>('memory-words')
    const renamed = rename.open && nameEdited()
    if (!actions.hasUnsavedChanges() && !inspector.hasDraft() && !renamed &&
      !(memoryDialog.open && words.value !== words.defaultValue)) return
    event.preventDefault()
    event.returnValue = true
  })
  for (const dialog of [rename, memoryDialog]) {
    dialog.addEventListener('keydown', event => {
      if (isImeKey(event) && (event.key === 'Escape' || (dialog === rename && event.key === 'Enter')))
        event.preventDefault()
    })
  }
  rename.querySelector('[value="cancel"]')!.addEventListener('click', () => rename.close())
  el('rename').onclick = () => {
    nameInput.value = actions.name()
    // A single-line input can display an imported title differently from its saved text.
    nameInput.defaultValue = nameInput.value
    rename.returnValue = ''
    rename.showModal()
    nameInput.select()
  }
  rename.querySelector('form')!.onsubmit = () => {
    const name = nameInput.value.trim()
    if (name && nameEdited()) actions.rename(name)
  }
  return { renameDialog: rename, closeExamples: () => showMenu(false) }
}
