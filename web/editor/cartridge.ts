import { MAX_ADDRESS_BITS, MEMORY_DEFAULTS, type CircuitDocument, type Component } from '../model'
import { importRomImage, listRomTargets, readRomImage, type RomImage } from '../model/cartridge.ts'
import { el } from './dom'

export const cartridgeDialog = el<HTMLDialogElement>('cartridge-dialog')

function describe(image: RomImage) {
  if (image.kind === 'binary') return `${image.bytes.length.toLocaleString()} bytes. Byte 0 goes to address 0. All remaining addresses are cleared.`
  const prg = image.prg.length / 1024
  const chr = image.chr.length ? 'CHR ROM' : 'CHR RAM (zero initial image)'
  const addressing = prg === 16
    ? 'Use 14 PRG address bits for the physical bank, or 15 to mirror it across both halves.'
    : 'Use 15 PRG address bits for the CPU $8000–$FFFF window.'
  return `Mapper 0 (NROM) · ${prg} KiB PRG ROM · 8 KiB ${chr} · ${image.mirroring} nametable mirroring. ` +
    `${addressing} Use 13 CHR address bits. Wire the nametable mapping in your circuit.` +
    (image.trainer ? ' The 512-byte trainer is skipped.' : '') +
    (image.battery ? ' The header requests battery-backed memory. Supply PRG RAM separately.' : '')
}

export function openRomImporter(doc: CircuitDocument, selected: Component, ownerPath: string[], resetByDefault: boolean | undefined,
  commit: (next: CircuitDocument, restart: boolean) => Promise<boolean>) {
  const form = cartridgeDialog.querySelector('form')!
  const file = el<HTMLInputElement>('cartridge-file')
  const prg = el<HTMLSelectElement>('cartridge-prg')
  const chr = el<HTMLSelectElement>('cartridge-chr')
  const reset = el<HTMLInputElement>('cartridge-reset')
  const summary = el('cartridge-summary')
  const error = el('cartridge-error')
  const apply = el<HTMLButtonElement>('cartridge-apply')
  const cancel = el<HTMLButtonElement>('cartridge-cancel')
  let image: RomImage | undefined
  let pending = false
  let chrKind: 'ROM' | 'RAM' | undefined
  const memories = listRomTargets(doc)
  const preferred = [...ownerPath, selected.partId ?? selected.id]
  if (selected.kind === 'Subcircuit') {
    // Put this instance's definition and its nested memories first in both pickers.
    const withinSelection = (path: string[]) => path.length > preferred.length && preferred.every((id, depth) => path[depth] === id)
    memories.sort((a, b) => Number(withinSelection(b.path)) - Number(withinSelection(a.path)))
  }
  const paths = new Map(memories.map(target => [JSON.stringify(target.path), target.path]))
  el('cartridge-shared').hidden = !memories.some(target => target.path.length > 1)

  function targets(select: HTMLSelectElement, kind: 'ROM' | 'RAM', preferred?: string[]) {
    const options = memories.filter(target => target.node.kind === kind)
    select.replaceChildren(new Option(`Choose a ${kind}`, ''))
    const labels = new Set<string>()
    const duplicates = new Set<string>()
    for (const { label } of options) {
      if (labels.has(label)) duplicates.add(label)
      labels.add(label)
    }
    for (const { node, label, path } of options) {
      const bits = node.addressBits ?? MEMORY_DEFAULTS.addressBits
      const key = JSON.stringify(path)
      const name = duplicates.has(label) ? `${label} (${key})` : label
      select.add(new Option(`${name} · ${node.width} data bits · ${bits} address bits`, key))
    }
    select.value = preferred ? JSON.stringify(preferred) : ''
  }
  function report(cause: unknown) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
    error.hidden = false
  }
  function setPending(value: boolean) {
    pending = value
    for (const control of [file, prg, chr, reset, cancel, apply]) control.disabled = value
    apply.textContent = value ? 'Importing…' : 'Import'
  }
  function showImage(next?: RomImage) {
    image = next
    error.hidden = true
    summary.textContent = next ? describe(next) : ''
    el('cartridge-reset-field').hidden = next?.kind !== 'nrom' || resetByDefault === undefined
    el('cartridge-targets').hidden = !next
    el('cartridge-prg-label').textContent = next?.kind === 'nrom' ? 'PRG ROM' : 'Destination ROM'
    el('cartridge-chr-field').hidden = next?.kind !== 'nrom'
    if (next?.kind === 'nrom') {
      const kind = next.chr.length ? 'ROM' : 'RAM'
      el('cartridge-chr-label').textContent = `CHR ${kind}`
      if (chrKind !== kind) {
        targets(chr, kind)
        chrKind = kind
      }
    }
    apply.disabled = !next
  }
  file.value = ''
  reset.checked = resetByDefault ?? false
  targets(prg, 'ROM', selected.kind === 'ROM' ? preferred : undefined)
  showImage()
  file.onchange = async () => {
    const input = file.files?.[0]
    showImage()
    if (!input) return
    try {
      if (input.size > 2 ** MAX_ADDRESS_BITS) throw Error('This file exceeds the 16 MiB maximum ROM capacity.')
      const bytes = new Uint8Array(await input.arrayBuffer())
      if (file.files?.[0] === input && cartridgeDialog.open) showImage(readRomImage(input.name, bytes))
    } catch (cause) {
      if (file.files?.[0] === input && cartridgeDialog.open) report(cause)
    }
  }
  cancel.onclick = () => cartridgeDialog.close()
  cartridgeDialog.oncancel = event => { if (pending) event.preventDefault() }
  cartridgeDialog.onclose = () => {
    // Release the File and the old document captured by this import.
    if (cartridgeDialog.open) return
    file.value = ''
    file.onchange = null
    cancel.onclick = null
    form.onsubmit = null
    cartridgeDialog.oncancel = cartridgeDialog.onclose = null
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (!image || pending) return
    try {
      const next = importRomImage(doc, image, paths.get(prg.value) ?? [], paths.get(chr.value))
      error.hidden = true
      setPending(true)
      if (await commit(next, image.kind === 'nrom' && resetByDefault !== undefined && reset.checked)) cartridgeDialog.close()
      else throw Error('Could not apply the import to the circuit. Check the engine status and try again.')
    } catch (cause) {
      report(cause)
    } finally {
      setPending(false)
    }
  }
  cartridgeDialog.showModal()
}
