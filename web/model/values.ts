export function normalizeValue(raw: string, width: number): string {
  const trimmed = raw.trim()
  const text = trimmed.toUpperCase()
  let bits = text.replace(/^0B/, '')
  // "0X01" can be binary. Prefer that reading when its X still fits on the bus.
  const uppercaseHex = trimmed.startsWith('0X') && (text.length - 1 > width || /[2-9A-F]/.test(text.slice(2)))
  if (trimmed.startsWith('0x') || uppercaseHex) {
    const digits = text.slice(2)
    if (!/^[0-9A-FXZ]+$/.test(digits)) throw Error('Use hexadecimal digits after 0x.')
    if (/[XZ]/.test(digits)) {
      bits = [...digits]
        .map(c => c === 'X' || c === 'Z' ? c.repeat(4) : parseInt(c, 16).toString(2).padStart(4, '0'))
        .join('')
    } else {
      bits = BigInt('0x' + digits).toString(2)
    }
  }
  if (!/^[01XZ]+$/.test(bits))
    throw Error('Enter binary digits (0, 1, X, Z), or hexadecimal with a 0x prefix.')
  if (bits.length > width && !/^0+$/.test(bits.slice(0, -width)))
    throw Error('The value exceeds the selected bit width.')
  return bits.slice(-width).padStart(width, '0')
}
