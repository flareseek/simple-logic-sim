import { el } from './dom'
import type { ComponentInspector } from './inspector'

export function bindProjectPicker(
  inspector: ComponentInspector,
  request: (id: string, drafts: Promise<boolean>[]) => void,
  refresh: () => Promise<void>,
  remove: (id: string, drafts: Promise<boolean>[]) => Promise<boolean>,
) {
  const picker = el<HTMLButtonElement>('project-picker')
  const dialog = el<HTMLDialogElement>('projects-dialog')
  const list = el('project-list')
  const status = el('projects-status')
  const close = dialog.querySelector<HTMLButtonElement>('form button')!
  let openingDrafts: Promise<boolean>[] = []

  inspector.onToolbarAction(picker, drafts => {
    openingDrafts = drafts
    list.hidden = true
    status.textContent = 'Loading projects…'
    status.hidden = false
    void refresh()
    picker.focus()
    dialog.showModal()
  })
  // Holding Enter while focus moves between the opener and a choice is one activation.
  for (const surface of [picker, dialog]) {
    surface.onkeydown = event => {
      if (event.key === 'Enter' && event.repeat) event.preventDefault()
    }
  }
  list.onclick = event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-project-id]')
    if (!button || list.inert) return
    dialog.close()
    if (!button.hasAttribute('aria-current')) request(button.dataset.projectId!, openingDrafts)
  }

  async function deleteProject(id: string, caption: string, index: number, deleteButton: HTMLButtonElement) {
    if (list.inert || !window.confirm('Delete “' + caption + '” from this browser? This cannot be undone.')) return
    list.inert = true
    let focusAfter = deleteButton
    try {
      if (await remove(id, openingDrafts)) {
        await refresh()
        const choices = list.querySelectorAll<HTMLButtonElement>('button[data-project-id]')
        focusAfter = choices[Math.min(index, choices.length - 1)] ?? close
      } else {
        status.textContent = 'Could not delete the project.'
        status.hidden = false
      }
    } finally {
      list.inert = false
      if (dialog.open) focusAfter.focus()
    }
  }

  return (projects: readonly { id: string; name: string }[], activeId: string) => {
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : undefined
    const sorted = projects.map(({ id, name }) => ({ id, name: name.trim() || 'Untitled circuit' }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const names = new Set(sorted.map(project => project.name))
    const copies = new Map<string, number>()
    let restoreFocus: HTMLButtonElement | undefined
    const rows = sorted.map(({ id, name }, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.projectId = id
      const label = document.createElement('span')
      label.dir = 'auto'
      let caption = name, copy = copies.get(name) ?? 0
      do {
        if (++copy > 1) caption = name + ' (' + copy + ')'
      } while (copy > 1 && names.has(caption))
      copies.set(name, copy)
      label.textContent = caption
      button.append(label)
      if (id === activeId) {
        button.setAttribute('aria-current', 'true')
        const current = document.createElement('small')
        current.textContent = 'Current'
        current.setAttribute('aria-hidden', 'true')
        button.append(current)
      }
      if (id === focused?.projectId) restoreFocus = button
      const deleteButton = document.createElement('button')
      deleteButton.type = 'button'
      deleteButton.dataset.deleteProject = id
      deleteButton.textContent = 'Delete'
      deleteButton.setAttribute('aria-label', 'Delete ' + caption)
      deleteButton.onclick = () => deleteProject(id, caption, index, deleteButton)
      if (id === focused?.deleteProject) restoreFocus = deleteButton
      const row = document.createElement('div')
      row.append(button, deleteButton)
      return row
    })
    list.replaceChildren(...rows)
    list.hidden = projects.length === 0
    status.hidden = projects.length > 0
    status.textContent = status.hidden ? '' : 'No projects saved in this browser yet.'
    restoreFocus?.focus({ preventScroll: true })
  }
}
