import { icon } from '../icons'
import { arithmeticKinds, type Kind } from '../model'
import { el, isImeKey } from './dom'

const groups: [string, readonly Kind[]][] = [
  ['Inputs & outputs', ['Input', 'Output', 'Clock', 'Probe', 'LED']],
  ['Logic gates', ['AND', 'OR', 'Buffer', 'Controlled Buffer', 'NOT', 'NAND', 'NOR', 'XOR', 'XNOR']],
  ['Plexers', ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector']],
  ['Arithmetic', arithmeticKinds],
  ['Wiring & bus tools', ['Tunnel', 'Splitter', 'Joiner', 'Bit Extender', 'Transistor']],
  ['Memory', ['Flip-Flop', 'Register', 'RAM', 'ROM']],
]
const paletteAliases: Partial<Record<Kind, string>> = { Multiplexer: 'mux', Demultiplexer: 'demux' }
export function renderPalette(tool: string, chooseTool: (kind: Kind) => void) {
  const query = el<HTMLInputElement>('search').value.toLowerCase().trim()
  const palette = el('palette')
  palette.replaceChildren()
  for (const [label, parts] of groups) {
    const matches = parts.filter(p => (p + ' ' + label + ' ' + (paletteAliases[p] ?? '')).toLowerCase().includes(query))
    if (!matches.length) continue
    const group = document.createElement('section')
    group.className = 'palette-group'
    group.innerHTML = '<h3>' + label + '</h3><div class="palette-grid"></div>'
    for (const kind of matches) {
      const button = document.createElement('button')
      button.className = 'part'
      button.dataset.kind = kind
      button.title = 'Place ' + kind
      const name = kind === 'Demultiplexer' ? 'Demulti<wbr>plexer' : kind
      button.innerHTML = icon(kind, 30) + '<span>' + name + '</span>'
      button.classList.toggle('active', tool === kind)
      button.setAttribute('aria-pressed', String(tool === kind))
      button.onclick = () => chooseTool(kind)
      group.lastElementChild!.append(button)
    }
    palette.append(group)
  }
  if (!palette.children.length)
    palette.innerHTML = '<p class="palette-empty">No matching components.</p>'
}

const drawerSides = ['library', 'inspector'] as const
export function setDrawer(open: typeof drawerSides[number] | null) {
  for (const side of drawerSides) {
    el(side).classList.toggle('drawer', side === open)
    el('show-' + side).setAttribute('aria-expanded', String(side === open))
  }
}

export function bindDrawers() {
  for (const side of drawerSides) {
    const trigger = el('show-' + side)
    const close = el(side).querySelector<HTMLButtonElement>('[data-close]')!
    trigger.onclick = () => {
      const opening = !el(side).classList.contains('drawer')
      setDrawer(opening ? side : null)
      if (opening) close.focus()
    }
    const dismiss = () => {
      setDrawer(null)
      trigger.focus()
    }
    close.onclick = dismiss
    el(side).addEventListener('keydown', event => {
      if (event.key === 'Escape' && !isImeKey(event) && el(side).classList.contains('drawer') && trigger.getClientRects().length) {
        event.preventDefault()
        dismiss()
      }
    })
  }
}
