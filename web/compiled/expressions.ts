// Small, shared expression graph for the binary player. Only templates owned
// by the compiler become executable text. Circuit IDs, labels and word strings
// are always data and never enter the generated program.
export interface Expr {
  id: number
  op: string
  args: Expr[]
  param: number
  constant?: number
}

export const mask = (width: number) => 2 ** width - 1
const literal = (e: Expr, n: number) => e.constant === n

export class Expressions {
  private cache = new Map<string, Expr>()

  make(op: string, args: Expr[] = [], param = 0): Expr {
    const key = [op, param, ...args.map(arg => arg.id)].join('/')
    let result = this.cache.get(key)
    if (result) return result
    if (op === 'const') result = { id: this.cache.size, op, args, param, constant: param }
    else result = { id: this.cache.size, op, args, param }
    this.cache.set(key, result)
    return result
  }

  lit(n: number) { return this.make('const', [], n) }

  calc(op: string, args: Expr[], param = 0): Expr {
    const [a, b] = args
    if (op === '&') {
      if (literal(a, 0) || literal(b, 0)) return this.lit(0)
      if (a === b) return a
    }
    if (op === '|' || op === '+' || op === '^') {
      if (literal(a, 0)) return b
      if (literal(b, 0)) return a
    }
    if (op === '-' && literal(b, 0)) return a
    if (op === '===' && a === b) return this.lit(1)
    if (op === 'mux') {
      if (a.constant !== undefined) return args[1 + a.constant]
      if (args.slice(1).every(x => x === b)) return b
    }
    if (op === 'slice') {
      const low = param >>> 8, width = param & 255
      if (a.op === 'slice') return this.slice(a.args[0], low + (a.param >>> 8), Math.min(width, (a.param & 255) - low))
      if (a.op === 'join') return this.join(a.args.slice(low, low + width))
    }
    if (op === 'join' && args.length === 1) return a
    if (args.length && args.every(arg => arg.constant !== undefined)) {
      const code = operation(op, args.map(arg => String(arg.constant)), param)
      // Identical constant expressions share a cached folded value.
      const result = this.make(op, args, param)
      result.constant ??= Number(Function('return ' + code)())
      return this.lit(result.constant)
    }
    return this.make(op, args, param)
  }

  slice(data: Expr, low: number, width: number): Expr {
    if (width <= 0) return this.lit(0)
    return this.calc('slice', [data], (low << 8) | width)
  }

  join(bits: Expr[]): Expr {
    if (!bits.length) return this.lit(0)
    // A common wiring idiom extracts a contiguous bus with a splitter and a
    // joiner. Rebuild an entire run with one mask/shift instead of N gates.
    const pieces: Expr[] = []
    for (let offset = 0; offset < bits.length;) {
      const bit = bits[offset]
      let count = 1, part = bit
      if (bit.op === 'slice' && (bit.param & 255) === 1) {
        while (offset + count < bits.length) {
          const next = bits[offset + count]
          if (next.op !== 'slice' || next.args[0] !== bit.args[0] || next.param !== bit.param + count * 256) break
          count++
        }
        part = this.slice(bit.args[0], bit.param >>> 8, count)
      }
      if (offset) part = this.calc('<<', [part, this.lit(offset)])
      pieces.push(part)
      offset += count
    }
    return pieces.reduce((a, b) => this.calc('|', [a, b]))
  }
}

export function operation(op: string, args: string[], param: number): string {
  const [a, b, c] = args
  switch (op) {
    case 'const': return String(param)
    case 'reg': return 'r' + param
    case 'input': return 'i' + param
    case 'clock': return 'clock'
    case 'memory': return 'm' + param + '[' + a + ']'
    case 'slice': {
      const width = param & 255, low = param >>> 8
      if (width === 32) return '(' + a + '>>>0)'
      return '((' + a + (low ? '>>>' + low : '') + ')&' + mask(width) + ')'
    }
    case 'sign': return '((' + a + '<<' + (32-param) + ')>>' + (32-param) + ')'
    case 'not': return param === 32 ? '((~' + a + ')>>>0)' : '((~' + a + ')&' + mask(param) + ')'
    case 'neg': return '(-' + a + ')'
    case 'abs': return 'Math.abs(' + a + ')'
    case 'mux': {
      function select(first: number, count: number): string {
        if (count === 1) return args[1 + first]
        const half = count / 2
        return '((' + a + '&' + half + ')?' + select(first+half, half) + ':' + select(first, half) + ')'
      }
      return select(0, args.length - 1)
    }
    case '===': case '>': case '<': return 'Number(' + a + op + b + ')'
    case '/': return 'Math.floor(' + a + '/(' + b + '||1))'
    case '%': return '(' + a + '%(' + b + '||1))'
    case '|': case '&': case '^': case '+': case '-': case '*': case '<<': case '>>': case '>>>':
      return '(' + a + op + b + ')'
    case 'group': return param === 32 ? '(' + b + '?0:(' + a + '>>>0))' : '(' + b + '*' + param + '>=32?0:((' + a + '>>>(' + b + '*' + param + '))&' + mask(param) + '))'
    case 'choose': return '(' + a + '?' + b + ':' + c + ')'
    default: throw Error('Unsupported compiled operation.')
  }
}
