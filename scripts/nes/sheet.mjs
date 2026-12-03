// A small netlist authoring helper. Every operation emits ordinary, editable
// Logicbench components. Connections carry their width to catch assembly mistakes.
export class Sheet {
  constructor(name) {
    this.doc = { version: 1, name, nodes: [], wires: [] }
    this.constants = new Map()
    this.splitters = new Map()
    this.ids = new Set()
    this.serial = 0
    this.column = 0
    this.row = 0
    this.rowHeight = 0
  }

  fresh(prefix) { return prefix + '-' + ++this.serial }

  // Start a new visual band for the next stage of a part.
  newRow() {
    this.column = 0
    this.row += this.rowHeight
    this.rowHeight = 0
  }

  node(id, kind, width, props = {}) {
    if (this.ids.has(id)) throw Error('Duplicate component on ' + this.doc.name + ': ' + id)
    this.ids.add(id)
    if (this.column === 8) this.newRow()
    const part = this.doc.parts?.find(p => kind === 'Subcircuit' && p.id === props.partId)?.circuit
    const pins = part ? Math.max(...['Input', 'Output'].map(k => part.nodes.filter(n => n.kind === k).length)) :
      kind === 'Joiner' || kind === 'Splitter' ? width :
      kind === 'Multiplexer' ? 2 ** (props.selectBits ?? 1) : props.inputCount ?? 4
    // The canvas paints captions and pin values outside the body, particularly
    // above and below arithmetic parts. Leave space for both adjacent symbols.
    this.rowHeight = Math.max(this.rowHeight, 168 + 24 * pins)
    this.doc.nodes.push({ id, kind, label: id, width, x: 144 + this.column++ * 384,
      y: 144 + this.row + pins * 12, ...props })
    return { node: id, pin: 0, width }
  }

  pin(source, pin, width) { return { node: source.node, pin, width } }

  wire(source, dest, pin = 0) {
    if (!source?.node || !dest?.node) throw Error('Missing endpoint on ' + this.doc.name)
    this.doc.wires.push({ from: { node: source.node, pin: source.pin }, to: { node: dest.node, pin }, points: [] })
  }

  input(id, width) { return this.node(id, 'Input', width, { value: '0'.repeat(width) }) }
  output(id, source) {
    const port = this.node(id, 'Output', source.width)
    this.wire(source, port)
    return port
  }

  constant(width, value) {
    const bits = BigInt.asUintN(width, BigInt(value)).toString(2).padStart(width, '0')
    if (this.constants.has(bits)) return this.constants.get(bits)
    const id = 'constant-' + width + '-' + BigInt('0b' + bits).toString(16)
    let out
    if (width === 1) out = this.node(id, 'Switch', 1, { value: bits })
    else {
      const zero = this.constant(1, 0)
      out = this.node(id, 'ROM', width, { addressBits: 1, contents: { 0: bits }, label: 'Constant ' + value })
      this.wire(zero, out)
    }
    this.constants.set(bits, out)
    return out
  }

  bits(s) {
    if (s.width === 1) return [s]
    const key = s.node + ':' + s.pin
    if (!this.splitters.has(key)) {
      const splitter = this.node(this.fresh('split'), 'Splitter', s.width)
      this.wire(s, splitter)
      this.splitters.set(key, Array.from({ length: s.width }, (_, i) => this.pin(splitter, i, 1)))
    }
    return this.splitters.get(key)
  }

  resize(s, width) {
    if (s.width === width) return s
    const out = this.node(this.fresh('resize'), 'Bit Extender', width, { inputWidth: s.width, extensionType: 'zero' })
    this.wire(s, out)
    return out
  }

  slice(s, lo, width = 1) {
    if (lo < 0 || width < 1 || lo + width > s.width) throw Error('Slice outside ' + s.node)
    if (lo === 0) return this.resize(s, width)
    return this.concat(...this.bits(s).slice(lo, lo + width))
  }

  concat(...signals) {
    if (signals.length === 1) return signals[0]
    const bits = signals.flatMap(s => this.bits(s))
    const out = this.node(this.fresh('join'), 'Joiner', bits.length)
    bits.forEach((bit, i) => this.wire(bit, out, i))
    return out
  }

  gate(kind, ...signals) {
    const width = signals[0].width
    if (signals.some(s => s.width !== width)) throw Error('Mismatched gate inputs')
    const out = this.node(this.fresh(kind), kind, width, signals.length > 2 ? { inputCount: signals.length } : {})
    signals.forEach((s, i) => this.wire(s, out, i))
    return out
  }

  mux(select, low, high, label) {
    if (low.width !== high.width || select.width !== 1) throw Error('Invalid mux inputs')
    const out = this.node(this.fresh('mux'), 'Multiplexer', low.width, label ? { label } : {})
    ;[low, high, select].forEach((s, i) => this.wire(s, out, i))
    return out
  }

  add(a, b) {
    if (a.width !== b.width) throw Error('Mismatched adder inputs')
    const out = this.node(this.fresh('add'), 'Adder', a.width)
    this.wire(a, out)
    this.wire(b, out, 1)
    return out
  }

  eq(a, b) {
    if (a.width !== b.width) throw Error('Mismatched comparator inputs')
    const cmp = this.node(this.fresh('compare'), 'Comparator', a.width)
    this.wire(a, cmp)
    this.wire(b, cmp, 1)
    return this.pin(cmp, 1, 1)
  }

  reg(id, width, clk) {
    const out = this.node(id, 'Register', width)
    this.wire(clk, out, 1)
    return out
  }

  drive(reg, d, enable) {
    if (reg.width !== d.width) throw Error('Mismatched register D on ' + reg.node)
    this.wire(d, reg)
    if (enable) this.wire(enable, reg, 2)
  }
}
