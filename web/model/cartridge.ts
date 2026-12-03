import { hasMemoryContents, MEMORY_DEFAULTS, type CircuitDocument, type Component, type MemoryContents } from './components.ts'
import { replaceComponent } from './component-properties.ts'

const prgBankSize = 16 * 1024
const chrBankSize = 8 * 1024

export type RomImage = { kind: 'binary'; bytes: Uint8Array } | {
  kind: 'nrom'
  prg: Uint8Array
  chr: Uint8Array
  mirroring: 'vertical' | 'horizontal' | 'four-screen'
  trainer: boolean
  battery: boolean
}

export function readRomImage(name: string, bytes: Uint8Array): RomImage {
  if (!name.toLowerCase().endsWith('.nes')) {
    if (!bytes.length) throw Error('The binary image is empty.')
    return { kind: 'binary', bytes }
  }
  if (bytes.length < 16) throw Error('Truncated iNES header. Expected 16 bytes.')
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a)
    throw Error('Invalid iNES signature. Expected NES followed by byte 1A.')
  const [prgBanks, chrBanks, flags6, flags7] = bytes.subarray(4, 8)
  if ((flags7 & 0x0c) === 8) throw Error('NES 2.0 is unsupported. Use an iNES 1.0 NROM image.')
  if ((flags7 & 0x0c) || bytes.subarray(11, 16).some(byte => byte !== 0))
    throw Error('Unrecognized iNES header. Use an iNES 1.0 NROM image.')
  if (flags7 & 3) throw Error('This console type is unsupported. Use a standard NES or Famicom cartridge.')
  const mapper = (flags7 & 0xf0) | (flags6 >> 4)
  if (mapper !== 0) throw Error(`Mapper ${mapper} is unsupported. This importer supports mapper 0 (NROM).`)
  if (prgBanks !== 1 && prgBanks !== 2) throw Error('NROM requires 16 or 32 KiB of PRG ROM.')
  if (chrBanks > 1) throw Error('NROM supports 8 KiB of CHR ROM or 8 KiB of CHR RAM.')
  const trainer = Boolean(flags6 & 4)
  const start = 16 + (trainer ? 512 : 0)
  const chrStart = start + prgBanks * prgBankSize
  const end = chrStart + chrBanks * chrBankSize
  if (bytes.length < end) throw Error(`Truncated cartridge. The header requires ${end} bytes, but the file has ${bytes.length}.`)
  // Some iNES dumpers append a 127- or 128-byte title after the ROM banks.
  const trailing = bytes.length - end
  if (trailing !== 0 && trailing !== 127 && trailing !== 128)
    throw Error(`Unexpected data after the iNES ROM banks (${trailing} bytes).`)
  return {
    kind: 'nrom', prg: bytes.subarray(start, chrStart), chr: bytes.subarray(chrStart, end), trainer,
    mirroring: flags6 & 8 ? 'four-screen' : flags6 & 1 ? 'vertical' : 'horizontal', battery: Boolean(flags6 & 2),
  }
}

const byteWords = Array.from({ length: 256 }, (_, byte) => byte.toString(2).padStart(8, '0'))

interface RomTarget {
  path: string[]
  label: string
  node: Component
}

/** A definition is stored once even when several instances of it are on the board. */
export function listRomTargets(doc: CircuitDocument): RomTarget[] {
  const targets: RomTarget[] = []
  function visit(sheet: CircuitDocument, path: string[], names: string[]) {
    for (const node of sheet.nodes) {
      if (hasMemoryContents(node.kind)) targets.push({
        path: [...path, node.id], node, label: [...names, node.label || node.kind].join(' › '),
      })
    }
    // A library may also contain spare definitions with no socket wired into the machine.
    const placed = new Set(sheet.nodes.filter(n => n.kind === 'Subcircuit').map(n => n.partId))
    for (const part of sheet.parts ?? []) {
      if (placed.has(part.id)) visit(part.circuit, [...path, part.id], [...names, part.circuit.name || part.id])
    }
  }
  visit(doc, [], [])
  return targets
}

function updateTarget(doc: CircuitDocument, path: readonly string[], kind: 'ROM' | 'RAM', name: string,
  update: (node: Component) => Component): CircuitDocument {
  const [first, ...rest] = path
  if (rest.length) {
    const part = doc.parts?.find(p => p.id === first)
    if (!part) throw Error(`The part containing ${name} is missing. Choose another target.`)
    const circuit = updateTarget(part.circuit, rest, kind, name, update)
    return { ...doc, parts: doc.parts!.map(p => p === part ? { ...p, circuit } : p) }
  }
  const node = doc.nodes.find(n => n.id === first)
  if (node?.kind !== kind || node.width !== 8) throw Error(`Choose an 8-bit ${kind} for ${name}.`)
  return replaceComponent(doc, node, update(node))
}

function program(node: Component, bytes: Uint8Array, mirror = false) {
  const contents: MemoryContents = {}
  let used = false
  const banks = mirror ? 2 : 1
  for (let bank = 0; bank < banks; bank++) {
    // Fill mirrored banks in address order so dense ROMs grow sequentially.
    const offset = bank * bytes.length
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]
      if (!byte) continue
      used = true
      contents[offset + i] = byteWords[byte]
    }
  }
  const updated = { ...node }
  if (used) updated.contents = contents
  else delete updated.contents
  return updated
}

/** Program existing wired memories, keeping their pin widths, routes and component IDs. */
export function importRomImage(doc: CircuitDocument, image: RomImage,
  prg: string | readonly string[], chr?: string | readonly string[]): CircuitDocument {
  const prgPath = typeof prg === 'string' ? [prg] : prg
  if (image.kind === 'binary') {
    return updateTarget(doc, prgPath, 'ROM', 'the binary image', node => {
      const capacity = 2 ** (node.addressBits ?? MEMORY_DEFAULTS.addressBits)
      if (image.bytes.length > capacity)
        throw Error(`The image has ${image.bytes.length} bytes. This ROM holds ${capacity} bytes. Increase Address Bits to fit it.`)
      return program(node, image.bytes)
    })
  }
  const chrPath = typeof chr === 'string' ? [chr] : chr ?? []
  if (JSON.stringify(prgPath) === JSON.stringify(chrPath)) throw Error('Choose different components for PRG and CHR.')
  const next = updateTarget(doc, prgPath, 'ROM', 'PRG', node => {
    const bits = node.addressBits ?? MEMORY_DEFAULTS.addressBits
    const oneBank = image.prg.length === prgBankSize
    if (bits !== 15 && !(oneBank && bits === 14))
      throw Error(`Set the PRG ROM to ${oneBank ? '14 or 15' : '15'} address bits.`)
    return program(node, image.prg, oneBank && bits === 15)
  })
  return updateTarget(next, chrPath, image.chr.length ? 'ROM' : 'RAM', 'CHR', node => {
    if (node.addressBits !== 13) throw Error('Set the CHR memory to 13 address bits for 8 KiB.')
    return program(node, image.chr)
  })
}
