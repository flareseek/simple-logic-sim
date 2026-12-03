// Convenience functions for named PPU sheets. All logic is saved as editable nodes and wires.
import { Sheet } from './sheet.mjs'

export class PpuSheet extends Sheet {
  ports(entries) {
    const inputs = Object.fromEntries(Object.entries(entries).map(([id, w]) => [id, this.input(id, w)]))
    this.newRow()
    return inputs
  }
  outputs(entries) {
    this.newRow()
    for (const [id, s] of Object.entries(entries)) this.output(id, s)
  }
  and(...s) { return this.gate('AND', ...s) }
  or(...s) { return this.gate('OR', ...s) }
  not(s) { return this.gate('NOT', s) }
  xor(a, b) { return this.gate('XOR', a, b) }
  is(s, n) { return this.eq(s, this.constant(s.width, n)) }
  lt(s, n) {
    const out = this.node(this.fresh('less'), 'Comparator', s.width)
    this.wire(s, out); this.wire(this.constant(s.width, n), out, 1)
    return this.pin(out, 2, 1)
  }
  inc(s, n = 1) { return this.add(s, this.constant(s.width, n)) }
  sub(a, b) {
    const out = this.node(this.fresh('subtract'), 'Subtractor', a.width)
    this.wire(a, out); this.wire(b, out, 1)
    return out
  }
  select(signal, index, width = 1) {
    const out = this.node(this.fresh('select'), 'Bit Selector', signal.width, { outputBits: width })
    this.wire(signal, out); this.wire(index, out, 1)
    return this.pin(out, 0, width)
  }
  choose(index, channels) {
    const out = this.node(this.fresh('choice'), 'Multiplexer', channels[0].width, { selectBits: index.width })
    channels.forEach((s, i) => this.wire(s, out, i))
    this.wire(index, out, channels.length)
    return out
  }
  ram(id, width, addr, data, clk, write) {
    const ram = this.node(id, 'RAM', width, { addressBits: addr.width })
    ;[addr, data, clk, write].forEach((s, i) => this.wire(s, ram, i))
    return ram
  }
  latch(id, clk, data, enable) {
    const r = this.reg(id, data.width, clk)
    this.drive(r, data, enable)
    return r
  }
  part(id, definitionId, doc, inputs) {
    this.doc.parts ??= []
    if (!this.doc.parts.some(p => p.id === definitionId)) this.doc.parts.push({ id: definitionId, circuit: doc })
    const inst = this.node(id, 'Subcircuit', 1, { partId: definitionId })
    doc.nodes.filter(n => n.kind === 'Input').forEach((n, pin) => {
      if (inputs[n.id]?.width !== n.width) throw Error('Incorrect part input on ' + id + '.' + n.id)
      this.wire(inputs[n.id], inst, pin)
    })
    return Object.fromEntries(doc.nodes.filter(n => n.kind === 'Output')
      .map((n, pin) => [n.id, this.pin(inst, pin, n.width)]))
  }
}
