// Small netlist writer scoped to the CPU drawings. A signal is always a
// component pin, including its width. Every helper emits ordinary editor parts.
export const bitsNeeded = count => Math.max(1, Math.ceil(Math.log2(count)));

export class Sheet {
  constructor(name) {
    this.doc = { version: 1, name, nodes: [], wires: [] };
    this.constants = new Map();
    this.splits = new Map();
    this.column = -1;
    this.section();
  }
  section() { this.column++; this.y = 0; }
  node(kind, width, label, properties = {}, pins = 1) {
    const id = 'n' + this.doc.nodes.length;
    // Leave room for all pin rows on large selectors, joiners and instances.
    const pinRows = Math.max(pins, properties.inputCount ?? (kind === 'Register' ? 4 : 1));
    const height = Math.max(216, 24 * pinRows + 144);
    if (this.y + height > 3400) this.section();
    this.doc.nodes.push({ id, kind, width, label, x: this.column * 384, y: this.y + Math.ceil(height / 24) * 12,
      ...properties });
    this.y += height;
    return { node: id, pin: 0, width };
  }
  wire(signal, target, pin = 0) {
    this.doc.wires.push({ from: { node: signal.node, pin: signal.pin }, to: { node: target.node, pin }, points: [] });
  }
  input(label, width = 1) { return this.node('Input', width, label, { value: '0'.repeat(width) }); }
  output(label, source) { this.wire(source, this.node('Output', source.width, label)); }
  part(id, circuit, inputs) {
    (this.doc.parts ??= []).push({ id, circuit });
    const outputs = circuit.nodes.filter(n => n.kind === 'Output');
    const inst = this.node('Subcircuit', 1, circuit.name, { partId: id }, Math.max(inputs.length, outputs.length));
    inputs.forEach((value, pin) => this.wire(value, inst, pin));
    return Object.fromEntries(outputs.map(({ label, width }, pin) => [label, { ...inst, pin, width }]));
  }
  rom(label, addr, width, words) {
    const contents = {};
    words.forEach((word, i) => { if (word) contents[i] = word.toString(2).padStart(width, '0'); });
    const r = this.node('ROM', width, label, { addressBits: addr.width, contents });
    this.wire(addr, r);
    return r;
  }
  constant(width, value) {
    const key = width + '/' + value;
    if (!this.constants.has(key)) {
      const rail = width === 1 ? this.node('Switch', 1, String(value), { value: String(value) })
        : this.rom('Constant $' + value.toString(16).toUpperCase(), this.constant(1, 0), width, [value, value]);
      this.constants.set(key, rail);
    }
    return this.constants.get(key);
  }
  register(label, width, clock) {
    const r = this.node('Register', width, label);
    this.wire(clock, r, 1);
    return r;
  }
  store(register, data, enable) {
    this.wire(data, register, 0);
    if (enable) this.wire(enable, register, 2);
  }
  gate(kind, label, ...args) {
    const width = args[0].width;
    const n = this.node(kind, width, label, args.length > 2 ? { inputCount: args.length } : {});
    args.forEach((arg, pin) => this.wire(arg, n, pin));
    return n;
  }
  add(label, a, b, carry) {
    const n = this.node('Adder', a.width, label);
    this.wire(a, n); this.wire(b, n, 1);
    if (carry) this.wire(carry, n, 2);
    return n;
  }
  compare(label, a, b) {
    const n = this.node('Comparator', a.width, label);
    this.wire(a, n); this.wire(b, n, 1);
    return { ...n, pin: 1, width: 1 };
  }
  mux(label, select, ...values) {
    if (bitsNeeded(values.length) !== select.width) throw Error('Invalid selector width on ' + label);
    const count = 2 ** select.width;
    const n = this.node('Multiplexer', values[0].width, label, { selectBits: select.width }, count);
    for (let i = 0; i < count; i++) this.wire(values[i] ?? values[0], n, i);
    this.wire(select, n, count);
    return n;
  }
  split(signal) {
    const key = signal.node + '/' + signal.pin;
    if (!this.splits.has(key)) {
      const n = this.node('Splitter', signal.width, 'Bits ' + this.doc.nodes.find(n => n.id === signal.node).label,
        {}, signal.width);
      this.wire(signal, n);
      this.splits.set(key, Array.from({ length: signal.width }, (_, pin) => ({ ...n, pin, width: 1 })));
    }
    return this.splits.get(key);
  }
  join(label, bits) {
    const n = this.node('Joiner', bits.length, label, {}, bits.length);
    bits.forEach((bit, pin) => this.wire(bit, n, pin));
    return n;
  }
  extend(label, source, width, extensionType = 'zero') {
    const n = this.node('Bit Extender', width, label, { inputWidth: source.width, extensionType });
    this.wire(source, n);
    return n;
  }
}
