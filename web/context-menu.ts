import type { Point } from './model'
import { icon } from './icons'
import { isDeleteShortcut } from './editor/dom'

export interface MenuAction {
  label: string
  icon: string
  run(): void
  shortcut?: string
  disabled?: boolean
}

const menu = document.getElementById('canvas-menu')!
const canvas = document.getElementById('schematic')!

export function closeCanvasMenu(restoreFocus = false) {
  if (menu.hidden) return
  menu.hidden = true
  menu.replaceChildren()
  if (restoreFocus) canvas.focus({ preventScroll: true })
}

export function openCanvasMenu(client: Point, groups: MenuAction[][]) {
  menu.replaceChildren()
  for (const group of groups) {
    if (!group.length) continue
    if (menu.childElementCount) {
      const divider = document.createElement('div')
      divider.setAttribute('role', 'separator')
      menu.append(divider)
    }
    for (const action of group) {
      const b = document.createElement('button')
      b.setAttribute('role', 'menuitem')
      b.setAttribute('aria-label', action.label)
      b.tabIndex = -1
      b.disabled = !!action.disabled
      b.innerHTML = icon(action.icon, 16)
      b.append(document.createTextNode(action.label))
      if (action.shortcut) {
        const shortcut = document.createElement('kbd')
        shortcut.setAttribute('aria-hidden', 'true')
        shortcut.textContent = action.shortcut
        b.append(shortcut)
      }
      b.onclick = event => {
        closeCanvasMenu(true)
        if (event.detail > 0) canvas.classList.add('pointer-focus')
        action.run()
      }
      menu.append(b)
    }
  }
  menu.hidden = false
  const box = menu.getBoundingClientRect()
  menu.style.left = Math.max(6, Math.min(client.x, innerWidth - box.width - 6)) + 'px'
  menu.style.top = Math.max(6, Math.min(client.y, innerHeight - box.height - 6)) + 'px'
  menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
}

menu.oncontextmenu = event => event.preventDefault()
menu.onkeydown = event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
    return
  }
  const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (event.key === 'Escape' || event.key === 'Tab') {
    closeCanvasMenu(true)
    if (event.key === 'Tab') return
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(index + step + buttons.length) % buttons.length]?.focus()
  } else if (isDeleteShortcut(event)) {
    menu.querySelector<HTMLButtonElement>('[aria-label="Delete"],[aria-label="Delete wire"]')?.click()
  } else if (event.key === 'Home') buttons[0]?.focus()
  else if (event.key === 'End') buttons.at(-1)?.focus()
  else return
  event.preventDefault()
}

document.addEventListener('pointerdown', event => {
  if (!menu.contains(event.target as Node)) closeCanvasMenu()
}, true)
document.addEventListener('focusin', event => {
  if (!menu.contains(event.target as Node)) closeCanvasMenu()
})
for (const type of ['wheel', 'gesturestart']) {
  canvas.addEventListener(type, () => closeCanvasMenu(true), { passive: true })
}
window.addEventListener('resize', () => closeCanvasMenu(true))
window.addEventListener('blur', () => closeCanvasMenu())
