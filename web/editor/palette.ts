import { icon } from '../icons'
import { arithmeticKinds, canPlacePart, type PartDefinition, type Kind } from '../model'
import { deviceInfo, deviceTools, isDeviceTool, type DeviceTool } from './runtime-ports'
import { el, isImeKey } from './dom'

type PaletteChoice = Kind | DeviceTool
const groups: [string, readonly PaletteChoice[]][] = [
  ['Inputs & outputs', ['Input', 'Output', 'Switch', 'Clock', 'Probe', 'LED']],
  ['Runtime I/O', deviceTools],
  ['Logic gates', ['AND', 'OR', 'Buffer', 'Controlled Buffer', 'NOT', 'NAND', 'NOR', 'XOR', 'XNOR']],
  ['Plexers', ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector']],
  ['Arithmetic', arithmeticKinds],
  ['Wiring & bus tools', ['Tunnel', 'Splitter', 'Joiner', 'Bit Extender', 'Transistor']],
  ['Memory', ['Flip-Flop', 'Register', 'RAM', 'ROM']],
]
const paletteAliases: Partial<Record<PaletteChoice, string>> = {
  Multiplexer: 'mux', Demultiplexer: 'demux', 'Add display pins': 'screen raster pixel video',
  'Add controller': 'keyboard gamepad input',
  'Add speaker': 'audio sound buzzer waveform pcm apu',
}
export function renderPalette(tool: string, chooseTool: (kind: PaletteChoice, part?: PartDefinition) => void,
  parts: PartDefinition[], selectedPart: string | undefined,
  bindAction: (button: HTMLButtonElement, id: string, action: 'Edit' | 'Delete') => void) {
  const query = el<HTMLInputElement>('search').value.toLowerCase().trim()
  const palette = el('palette')
  // Keep keyboard navigation and Escape in the library when its focused row is removed.
  if (palette.contains(document.activeElement)) el('new-part').focus({ preventScroll: true })
  palette.replaceChildren()
  const matchingParts = parts.filter(p => (p.circuit.name + ' subcircuits').toLowerCase().includes(query))
  if (matchingParts.length) {
    const group = document.createElement('section')
    group.className = 'palette-group'
    group.innerHTML = '<h3>Subcircuits</h3><div class="part-library-list"></div>'
    for (const part of matchingParts) {
      const row = document.createElement('div')
      row.className = 'part-library-row'
      const button = document.createElement('button')
      button.className = 'part'
      button.dataset.kind = 'Subcircuit'
      button.dataset.partId = part.id
      button.disabled = !canPlacePart(part)
      button.title = button.disabled ? 'Add an Input or Output to place this subcircuit.' : 'Place ' + part.circuit.name
      button.innerHTML = icon('Subcircuit', 20) + '<span></span>'
      button.lastElementChild!.textContent = part.circuit.name
      const active = tool === 'Subcircuit' && part.id === selectedPart
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
      button.onclick = () => chooseTool('Subcircuit', part)
      row.append(button)
      for (const action of ['Edit', 'Delete'] as const) {
        const control = document.createElement('button')
        control.className = 'part-library-action'
        control.title = action + ' ' + part.circuit.name
        control.setAttribute('aria-label', control.title)
        control.innerHTML = icon(action === 'Edit' ? 'edit' : 'trash', 15)
        bindAction(control, part.id, action)
        row.append(control)
      }
      group.lastElementChild!.append(row)
    }
    palette.append(group)
  }
  for (const [label, parts] of groups) {
    const matches = parts.filter(p => (p + ' ' + label + ' ' + (paletteAliases[p] ?? '')).toLowerCase().includes(query))
    if (!matches.length) continue
    const group = document.createElement('section')
    group.className = 'palette-group'
    group.innerHTML = '<h3>' + label + '</h3><div class="palette-grid"></div>'
    for (const kind of matches) {
      const button = document.createElement('button')
      button.className = 'part'
      if (isDeviceTool(kind)) button.dataset.device = kind
      else button.dataset.kind = kind
      button.title = 'Place ' + kind
      const name = kind === 'Demultiplexer' ? 'Demulti<wbr>plexer' : kind
      button.innerHTML = icon(isDeviceTool(kind) ? deviceInfo[kind].icon : kind, 30) + '<span>' + name + '</span>'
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
