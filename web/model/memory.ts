import { hasMemoryContents, MEMORY_DEFAULTS, type Component, type MemoryContents } from './components.ts'
import { checkAddressBits, checkDataWidth, isRecord } from './validation.ts'
import { normalizeValue } from './values.ts'

type WordMode = 'validate' | 'resize'

function checkedWord(raw: unknown, address: string, width: number, mode: WordMode): string {
  if (typeof raw === 'string' && raw.length === width && /^[01X]+$/.test(raw)) return raw
  if (mode === 'resize') {
    const word = normalizeValue('0b' + raw, width)
    if (!word.includes('Z')) return word
  }
  throw Error(`The word at address ${address} must contain exactly ${width} binary digits (0, 1, X).`)
}

export function checkedContents(raw: unknown, width: number, addressBits: number, mode: WordMode = 'validate'): MemoryContents {
  if (!isRecord(raw)) throw Error('Memory contents must be an object mapping decimal addresses to binary words.')
  const contents: MemoryContents = {}
  const capacity = 2 ** addressBits
  const zero = '0'.repeat(width)
  for (const address of Object.keys(raw)) {
    if (!/^(0|[1-9][0-9]*)$/.test(address) || Number(address) >= capacity)
      throw Error(`Invalid memory address “${address}” for ${addressBits} address bits.`)
    const word = checkedWord(raw[address], address, width, mode)
    if (word !== zero) contents[address] = word
  }
  return contents
}

export function parseMemoryImage(text: string, width: number, addressBits: number): MemoryContents {
  checkDataWidth(width)
  checkAddressBits(addressBits)
  const contents: MemoryContents = {}
  const seen = new Set<number>()
  for (const [index, row] of text.split(/\r\n|[\r\n\u2028\u2029]/).entries()) {
    if (!row.trim()) continue
    const line = `Line ${index + 1}`
    const match = row.trim().match(/^(?:0x)?([\da-f]+)\s*:\s*(\S+)$/i)
    if (!match) throw Error(`${line} needs a hex address and a word, such as 00: 2A.`)
    const address = parseInt(match[1], 16)
    if (address >= 2 ** addressBits) throw Error(`${line} exceeds the ${addressBits}-bit address range.`)
    if (seen.has(address)) throw Error(`${line} contains a duplicate address.`)
    seen.add(address)

    const raw = match[2]
    // A leading 0B or 0X can be part of a formatted hex word. If B or X
    // would exceed the bus, the uppercase prefix is unambiguous.
    const prefix = raw.slice(0, 2)
    const radix = (raw.length - 1) * 4 > width ? prefix.toLowerCase() : prefix
    const suffix = raw.slice(2)
    const binary = radix === '0b' && /^[01X]+$/i.test(suffix)
    const digits = binary || (radix === '0x' && suffix.length > 0) ? suffix : raw
    if (!/^[\dA-FX]+$/i.test(digits))
      throw Error(`${line} contains an invalid memory word. Use hex digits, X, or a 0b binary word.`)
    let word: string
    try {
      word = normalizeValue((binary ? '0b' : '0x') + digits, width)
    } catch {
      throw Error(`${line} contains a word that exceeds the ${width}-bit data width.`)
    }
    if (/[1X]/.test(word)) contents[address] = word
  }
  return contents
}

function formatWord(word: string, digits: number): string {
  if (/^[01]+$/.test(word)) return BigInt('0b' + word).toString(16).toUpperCase().padStart(digits, '0')
  const nibbles = word.padStart(4 * digits, '0').match(/.{4}/g)!
  return nibbles.every(n => !n.includes('X') || n === 'XXXX')
    ? nibbles.map(n => n === 'XXXX' ? 'X' : parseInt(n, 2).toString(16).toUpperCase()).join('')
    : '0b' + word
}

export function formatMemoryImage(contents: MemoryContents | undefined, width: number, addressBits: number): string {
  const addressDigits = Math.ceil(addressBits / 4)
  const wordDigits = Math.ceil(width / 4)
  // Decimal address keys up to 24 bits enumerate in ascending numeric order.
  return Object.entries(contents ?? {}).map(([address, word]) => {
    const hexAddress = Number(address).toString(16).toUpperCase().padStart(addressDigits, '0')
    return hexAddress + ': ' + formatWord(word, wordDigits)
  }).join('\n')
}

export function resizeMemory(node: Component, width: number, addressBits: number): Component {
  checkDataWidth(width)
  checkAddressBits(addressBits)
  if (!hasMemoryContents(node.kind)) throw Error('Memory dimensions apply only to RAM and ROM.')
  if (width === node.width && addressBits === (node.addressBits ?? MEMORY_DEFAULTS.addressBits)) return node
  const resized = { ...node, width, addressBits }
  if (node.contents) resized.contents = checkedContents(node.contents, width, addressBits, 'resize')
  return resized
}
