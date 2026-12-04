import type { CanvasViewport, WireSelection } from '../canvas'
import { icon } from '../icons'
import { sameSheetPath, sheetNames, type CircuitDocument, type SheetPath } from '../model'
import { el } from './dom'

export interface SheetTab {
  path: SheetPath
  selection: ReadonlySet<string>
  wire?: WireSelection
  viewport?: CanvasViewport
}

function tabFor(path: SheetPath): SheetTab {
  return { path: [...path], selection: new Set() }
}

export class SheetTabs {
  active = tabFor([])
  private tabs = [this.active]
  private strip = el('sheet-tabs')
  private panel = el('sheet-panel')
  private rendered = ''
  private controls = new Map<SheetTab, ReturnType<SheetTabs['buildTab']>>()

  // The editor queues the request alongside edits before calling activate or close.
  constructor(
    private request: (path: SheetPath, close?: boolean, pressDrafts?: Promise<boolean>[]) => void,
    private captureDrafts?: () => Promise<boolean>[],
  ) {
    this.strip.onkeydown = event => {
      if (!event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation()
    }
  }

  activate(path: SheetPath, root: CircuitDocument) {
    if (sheetNames(root, path)) {
      const existing = this.tabs.find(tab => sameSheetPath(tab.path, path))
      this.active = existing ?? tabFor(path)
      if (!existing) this.tabs.push(this.active)
    }
    return this.reconcile(root)
  }

  close(path: SheetPath, root: CircuitDocument) {
    if (path.length) this.tabs = this.tabs.filter(tab => !sameSheetPath(tab.path, path))
    return this.reconcile(root)
  }

  snapshot() {
    return { active: this.active, tabs: this.tabs }
  }

  reset(root: CircuitDocument, state?: ReturnType<SheetTabs['snapshot']>) {
    this.active = state?.active ?? tabFor([])
    this.tabs = state?.tabs ?? [this.active]
    this.rendered = ''
    return this.reconcile(root)
  }

  reconcile(root: CircuitDocument) {
    const names = new Map<SheetTab, string[]>()
    for (const tab of this.tabs) {
      const path = sheetNames(root, tab.path)
      if (path) names.set(tab, path)
    }
    this.tabs = [...names.keys()]
    if (!names.has(this.active)) {
      const path = this.active.path
      this.active = this.tabs.reduce((parent, tab) =>
        tab.path.length > parent.path.length && sameSheetPath(tab.path, path.slice(0, tab.path.length)) ? tab : parent,
      this.tabs[0])
    }
    this.render(names)
    return this.active
  }

  private render(names: Map<SheetTab, string[]>) {
    const visible = this.tabs.length > 1
    const signature = visible
      ? JSON.stringify([this.tabs.indexOf(this.active), this.tabs.map(tab => [tab.path, names.get(tab)])])
      : 'root'
    if (signature === this.rendered) return
    this.rendered = signature
    const hadFocus = this.strip.contains(document.activeElement)
    const oldActive = this.strip.querySelector('[aria-selected="true"]')
    for (const [tab, { group }] of this.controls) {
      if (visible && names.has(tab)) continue
      group.remove()
      this.controls.delete(tab)
    }
    this.strip.hidden = !visible
    if (!visible) {
      this.panel.removeAttribute('role')
      this.panel.removeAttribute('aria-labelledby')
      if (hadFocus) el('schematic').focus({ preventScroll: true })
      return
    }
    this.panel.setAttribute('role', 'tabpanel')

    const shortNames = this.tabs.map(tab => names.get(tab)!.at(-1)!)
    const used = new Set<string>()
    for (const [index, tab] of this.tabs.entries()) {
      const selected = tab === this.active
      const short = shortNames[index]
      const base = tab.path.length && shortNames.indexOf(short) !== shortNames.lastIndexOf(short)
        ? names.get(tab)!.slice(1).join(' › ') : short
      let label = base, copy = 1
      while (used.has(label)) label = base + ' (' + ++copy + ')'
      used.add(label)
      let controls = this.controls.get(tab)
      if (!controls) {
        controls = this.buildTab(tab)
        this.controls.set(tab, controls)
        this.strip.append(controls.group)
      }
      const { group, button, close, caption } = controls
      group.classList.toggle('active', selected)
      button.id = 'sheet-tab-' + index
      button.setAttribute('aria-selected', String(selected))
      button.tabIndex = selected ? 0 : -1
      button.title = names.get(tab)!.join(' › ')
      caption.textContent = label
      if (close) {
        close.tabIndex = selected ? 0 : -1
        close.setAttribute('aria-label', 'Close ' + label)
        close.title = 'Close ' + label
      }
    }
    const current = this.controls.get(this.active)!.button
    this.panel.setAttribute('aria-labelledby', current.id)
    if (oldActive !== current || (hadFocus && !this.strip.contains(document.activeElement))) {
      if (hadFocus) current.focus({ preventScroll: true })
      current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  private buildTab(tab: SheetTab) {
    const group = document.createElement('div')
    group.className = 'sheet-tab'
    group.setAttribute('role', 'presentation')
    const button = document.createElement('button')
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', this.panel.id)
    button.innerHTML = icon(tab.path.length ? 'Subcircuit' : 'chip')
    const caption = document.createElement('span')
    button.append(caption)
    this.bindNavigation(button, tab)
    button.onkeydown = event => this.tabKey(event, this.tabs.indexOf(tab))
    group.append(button)
    let close: HTMLButtonElement | undefined
    if (tab.path.length) {
      close = document.createElement('button')
      close.className = 'sheet-tab-close'
      close.innerHTML = icon('close')
      this.bindNavigation(close, tab, true)
      group.append(close)
    }
    return { group, button, close, caption }
  }

  private bindNavigation(button: HTMLButtonElement, tab: SheetTab, close = false) {
    let drafts: Promise<boolean>[] | undefined
    let pressBox: DOMRect | undefined
    // Focusing this button blurs an inspector field. Its validation may already
    // have finished by click, so keep the result from this specific press.
    button.onpointerdown = event => {
      drafts = undefined
      pressBox = undefined
      if (!event.isTrusted || !event.isPrimary || event.button !== 0 || !this.captureDrafts) return
      const box = button.getBoundingClientRect()
      drafts = this.captureDrafts()
      if (drafts.length) {
        // Committing an instance rename can move the pressed tab or its close
        // button. Finish the click on the original control if the pointer stays.
        pressBox = box
        button.setPointerCapture(event.pointerId)
      }
    }
    button.onpointercancel = () => {
      drafts = undefined
      pressBox = undefined
    }
    button.onclick = event => {
      const pressed = event.isTrusted && event.detail > 0 ? drafts : undefined
      const box = pressBox
      drafts = undefined
      pressBox = undefined
      if (pressed && box && ![box, button.getBoundingClientRect()].some(rect =>
        event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom)) return
      this.request(tab.path, close, pressed)
    }
  }

  private tabKey(event: KeyboardEvent, index: number) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const count = this.tabs.length
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + count - 1) % count; break
      case 'ArrowRight': next = (index + 1) % count; break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      case 'Delete':
        event.preventDefault()
        if (this.tabs[index].path.length) this.request(this.tabs[index].path, true)
        return
      default: return
    }
    event.preventDefault()
    this.request(this.tabs[next].path)
  }
}
