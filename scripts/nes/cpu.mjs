// Build the 151 documented 6502 operations out of Logicbench parts.
import { bitsNeeded, Sheet } from './cpu-sheet.mjs';
import { controlStore } from './cpu-microcode.mjs';

const fields = {
  address: ['pc','ea','zp','zpNext','indNext','stack','stackNext','uncorrected',
    'resetLo','resetHi','nmiLo','nmiHi','irqLo','irqHi'],
  pc: ['hold','inc','word','branch','fetch'],
  ea: ['hold','word','X','Y','ind','indY'], lo: ['hold','data','X','Y'],
  sp: ['hold','reset','dec','inc','alu'], tmp: ['hold','data','alu'],
  write: ['off','A','X','Y','p','pb','pcl','pch','original','tmp'],
  lhs: ['data','A','X','Y','S'],
  alu: ['pass','and','or','xor','add','inc','dec','asl','lsr','rol','ror'],
  dest: ['off','A','X','Y'], carryIn: ['flag','one'],
  test: ['never','c0','c1','n0','n1','v0','v1','z0','z1','XC','YC','indYC','crossed'],
  N: ['hold','data','result'], Z: ['hold','data','result'],
  C: ['hold','data','zero','one','adder','left','right'],
  I: ['hold','data','zero','one'], D: ['hold','data','zero','one'],
  V: ['hold','data','zero','overflow'],
  fetch: [false,true], invertB: [false,true], original: [false,true],
  recordCross: [false,true], baseHigh: [false,true],
};

function pick(s, field, selector, choices) {
  return s.mux(field + ' select', selector, ...fields[field].map(name => {
    if (!choices[name]) throw Error('Missing ' + field + ' source ' + name);
    return choices[name];
  }));
}

function decodeCircuit(store, width) {
  const s = new Sheet('Microcode control store');
  const state = s.input('state', width), opcode = s.input('opcode', 8);
  const words = store.words.map(w => w.fetch ? { ...w, pc: 'fetch' } : w);
  s.section();
  const dispatch = s.rom('Opcode entry', opcode, width, store.entries);
  const next = s.rom('Sequential address', state, width, words.map(w => w.next));
  const alternate = s.rom('Conditional address', state, width, words.map(w => w.alt));
  // One ROM per control field keeps the names and word widths visible in the
  // editor. Selecting an address in these ROMs shows the same micro-cycle.
  const selectors = {};
  for (const [key, names] of Object.entries(fields)) {
    if (Object.keys(selectors).length % 8 === 0) s.section();
    const values = words.map(word => {
      const value = names.indexOf(word[key] ?? names[0]);
      if (value === -1) throw Error('Invalid ' + key + ' control');
      return value;
    });
    selectors[key] = s.rom(key + ' control', state, bitsNeeded(names.length), values);
  }
  s.section();
  Object.entries({ dispatch, next, alternate, ...selectors }).forEach(([key, value]) => s.output(key, value));
  return s.doc;
}

function aluCircuit() {
  const s = new Sheet('8-bit arithmetic and logic');
  const data = s.input('data', 8), A = s.input('A', 8), X = s.input('X', 8);
  const Y = s.input('Y', 8), S = s.input('S', 8), C = s.input('C');
  const source = s.input('lhs', bitsNeeded(fields.lhs.length));
  const operation = s.input('alu', bitsNeeded(fields.alu.length));
  const invertB = s.input('invertB'), carryIn = s.input('carryIn');
  s.section();
  const left = pick(s, 'lhs', source, { data, A, X, Y, S });
  const right = s.mux('Add or subtract', invertB, data, s.gate('NOT', 'Invert operand', data));
  const carry = s.mux('Carry input', carryIn, C, s.constant(1, 1));
  const sum = s.add('Binary sum', left, right, carry);
  const leftBits = s.split(left), rightSign = s.split(right)[7], sumSign = s.split(sum)[7];
  const sameSigns = s.gate('XNOR', 'Operands have equal sign', leftBits[7], rightSign);
  const changedSign = s.gate('XOR', 'Sum changed sign', leftBits[7], sumSign);
  const overflow = s.gate('AND', 'Signed overflow', sameSigns, changedSign);
  s.section();
  const zero = s.constant(1, 0);
  const result = pick(s, 'alu', operation, {
    pass: left, and: s.gate('AND', 'A AND M', left, data), or: s.gate('OR', 'A OR M', left, data),
    xor: s.gate('XOR', 'A XOR M', left, data), add: sum,
    inc: s.add('Increment', left, s.constant(8, 1)), dec: s.add('Decrement', left, s.constant(8, 255)),
    asl: s.join('Shift left', [zero, ...leftBits.slice(0, 7)]),
    lsr: s.join('Shift right', [...leftBits.slice(1), zero]),
    rol: s.join('Rotate left through C', [C, ...leftBits.slice(0, 7)]),
    ror: s.join('Rotate right through C', [...leftBits.slice(1), C]),
  });
  s.section();
  s.output('result', result);
  s.output('negative', s.split(result)[7]);
  s.output('zero', s.compare('Result equals zero', result, s.constant(8, 0)));
  s.output('carry', { ...sum, pin: 1, width: 1 });
  s.output('overflow', overflow);
  s.output('leftCarry', leftBits[7]); s.output('rightCarry', leftBits[0]);
  return s.doc;
}

function addressCircuit() {
  const s = new Sheet('PC and addressing modes');
  const clk = s.input('clk'), run = s.input('run'), data = s.input('data', 8);
  const X = s.input('X', 8), Y = s.input('Y', 8), sp = s.input('S', 8), tmp = s.input('tmp', 8);
  const predicate = s.input('predicate'), pending = s.input('pending');
  const address = s.input('address', bitsNeeded(fields.address.length));
  const pcControl = s.input('pc', bitsNeeded(fields.pc.length)), loControl = s.input('lo', bitsNeeded(fields.lo.length));
  const eaControl = s.input('ea', bitsNeeded(fields.ea.length));
  const baseHigh = s.input('baseHigh'), recordCross = s.input('recordCross');
  s.section();
  const pc = s.register('PC', 16, clk), ea = s.register('Effective address', 16, clk);
  const lo = s.register('Operand low', 8, clk), oldHi = s.register('Uncorrected page', 8, clk);
  const crossed = s.register('Branch crossed page', 1, clk);
  const inc8 = s.constant(8, 1), inc16 = s.constant(16, 1);
  const pcNext = s.add('PC + 1', pc, inc16);
  const loX = s.add('Zero page + X', lo, X), loY = s.add('Zero page + Y', lo, Y);
  const spNext = s.add('S + 1', sp, inc8);
  const bytePair = (label, low, high) => s.join(label, [...s.split(low), ...s.split(high)]);
  s.section();
  const base = bytePair('Absolute address', lo, data), indirect = bytePair('Indirect address', tmp, data);
  const wideX = s.extend('Unsigned X', X, 16), wideY = s.extend('Unsigned Y', Y, 16);
  const target = s.add('PC + 1 + displacement', pcNext, s.extend('Signed displacement', data, 16, 'sign'));
  const high = (label, word) => s.join(label, s.split(word).slice(8));
  const low = (label, word) => s.join(label, s.split(word).slice(0, 8));
  const pch = high('PCH', pc), pcl = low('PCL', pc);
  const crossedPage = s.gate('NOT', 'Different pages', s.compare('Same page', high('From page', pcNext), high('To page', target)));
  s.store(crossed, crossedPage, s.gate('AND', 'Capture branch page', run, recordCross));
  s.store(oldHi, data, s.gate('AND', 'Capture base page', run, baseHigh));
  const pcD = pick(s, 'pc', pcControl, { hold: pc, inc: pcNext, word: base,
    branch: s.mux('Branch target', predicate, pcNext, target), fetch: s.mux('NMI holds PC', pending, pcNext, pc) });
  s.store(pc, pcD, run);
  s.store(lo, pick(s, 'lo', loControl, { hold: lo, data, X: loX, Y: loY }), run);
  s.section();
  const effective = pick(s, 'ea', eaControl, {
    hold: ea, word: base, X: s.add('Absolute + X', base, wideX),
    Y: s.add('Absolute + Y', base, wideY), ind: indirect, indY: s.add('Indirect + Y', indirect, wideY),
  });
  s.store(ea, effective, run);
  const eal = low('EA low', ea);
  const addressBus = pick(s, 'address', address, { pc, ea, zp: s.extend('Zero page', lo, 16),
    zpNext: s.extend('Next zero-page byte', s.add('Zero page + 1', lo, inc8), 16),
    indNext: bytePair('Next byte within JMP page', s.add('Pointer low + 1', eal, inc8), high('EA high', ea)),
    stack: bytePair('Stack', sp, inc8), stackNext: bytePair('Stack pull', spNext, inc8),
    uncorrected: bytePair('Indexed dummy read', eal, oldHi),
    resetLo: s.constant(16, 0xfffc), resetHi: s.constant(16, 0xfffd), nmiLo: s.constant(16, 0xfffa),
    nmiHi: s.constant(16, 0xfffb), irqLo: s.constant(16, 0xfffe), irqHi: s.constant(16, 0xffff) });
  s.section();
  const indY = s.add('Indirect low + Y', tmp, Y);
  s.output('addr', addressBus); s.output('pcl', pcl); s.output('pch', pch);
  for (const [name, sum] of Object.entries({ XC: loX, YC: loY, indYC: indY }))
    s.output(name, { ...sum, pin: 1, width: 1 });
  s.output('crossed', crossed);
  return s.doc;
}

export function cpuCircuit() {
  const s = new Sheet('2A03 CPU');
  const clk = s.input('clk'), data = s.input('dataIn', 8), nmi = s.input('nmi'), stall = s.input('stall');
  const run = s.gate('NOT', 'CPU cycle enable', stall);
  const store = controlStore(), width = bitsNeeded(store.words.length);
  s.section();
  const state = s.register('Microinstruction address', width, clk);
  const c = s.part('control', decodeCircuit(store, width), [state, data]);
  s.section();
  const A = s.register('Accumulator A', 8, clk), X = s.register('Index X', 8, clk), Y = s.register('Index Y', 8, clk);
  const sp = s.register('Stack pointer', 8, clk), tmp = s.register('Operand temporary', 8, clk);
  const original = s.register('RMW original', 8, clk);
  const flags = Object.fromEntries(['C','Z','I','D','V','N'].map(f => [f, s.register('Flag ' + f, 1, clk)]));
  const low = s.constant(1, 0), high = s.constant(1, 1);
  const past = s.register('NMI previous level', 1, clk), pending = s.register('NMI pending', 1, clk);
  s.section();
  const alu = s.part('alu', aluCircuit(), [data, A, X, Y, sp, flags.C, c.lhs, c.alu, c.invertB, c.carryIn]);
  const result = alu.result;
  const enable = (label, select) => s.gate('AND', label, run, select);
  for (const [name, reg] of Object.entries({ A, X, Y })) {
    const dest = s.constant(c.dest.width, fields.dest.indexOf(name));
    s.store(reg, result, enable('Write ' + name, s.compare('Select ' + name, c.dest, dest)));
  }
  const spData = pick(s, 'sp', c.sp, { hold: sp, reset: s.constant(8, 0xfd), alu: result,
    dec: s.add('S - 1', sp, s.constant(8, 255)), inc: s.add('S + 1', sp, s.constant(8, 1)) });
  s.store(sp, spData, run);
  s.store(tmp, pick(s, 'tmp', c.tmp, { hold: tmp, data, alu: result }), run);
  s.store(original, data, enable('Save RMW original', c.original));
  s.section();
  const dbits = s.split(data);
  const flagSources = {
    C: { adder: alu.carry, left: alu.leftCarry, right: alu.rightCarry }, Z: { result: alu.zero },
    I: {}, D: {}, V: { overflow: alu.overflow }, N: { result: alu.negative },
  };
  const positions = { C: 0, Z: 1, I: 2, D: 3, V: 6, N: 7 };
  for (const [key, flag] of Object.entries(flags))
    s.store(flag, pick(s, key, c[key], { hold: flag, data: dbits[positions[key]], zero: low, one: high,
      ...flagSources[key] }), run);
  const { C, Z, I, D, V, N } = flags;
  const status = s.join('Status on NMI', [C,Z,I,D,low,high,V,N]);
  const statusB = s.join('Status on software push', [C,Z,I,D,high,high,V,N]);
  s.section();
  // The address unit needs the branch decision, which in turn reads its
  // index-carry outputs. Bind that one port once the mux exists.
  const condition = s.node('Buffer', 1, 'Selected condition');
  const ad = s.part('address', addressCircuit(),
    [clk, run, data, X, Y, sp, tmp, condition, pending, c.address, c.pc, c.lo, c.ea, c.baseHigh, c.recordCross]);
  const tests = { never: low, XC: ad.XC, YC: ad.YC, indYC: ad.indYC, crossed: ad.crossed };
  for (const f of ['c','z','v','n']) {
    tests[f + '1'] = flags[f.toUpperCase()];
    tests[f + '0'] = s.gate('NOT', f.toUpperCase() + ' clear', tests[f + '1']);
  }
  s.wire(pick(s, 'test', c.test, tests), condition);
  s.section();
  const seq = s.mux('Conditional micro-branch', condition, c.next, c.alternate);
  const entry = s.mux('Interrupt dispatch', pending, c.dispatch, s.constant(width, store.nmiEntry));
  s.store(state, s.mux('End or continue instruction', c.fetch, seq, entry), run);
  s.store(past, nmi);
  const rise = s.gate('AND', 'NMI rising edge', nmi, s.gate('NOT', 'Previous NMI was low', past));
  const keepPending = s.gate('NAND', 'Hold NMI until fetch', c.fetch, run);
  s.store(pending, s.gate('OR', 'Latched NMI request', rise, s.gate('AND', 'Retain pending', pending, keepPending)));
  const dataBus = pick(s, 'write', c.write, { off: s.constant(8, 0), A,X,Y, p: status, pb: statusB,
    pcl: ad.pcl, pch: ad.pch, original, tmp });
  const read = s.compare('Read cycle', c.write, s.constant(c.write.width, 0));
  s.section();
  s.output('addr', ad.addr); s.output('dataOut', dataBus);
  s.output('write', enable('Write bus cycle', s.gate('NOT', 'Write selected', read)));
  s.output('sync', s.gate('AND', 'Instruction start', c.fetch, run, s.gate('NOT', 'Ordinary opcode', pending)));
  return s.doc;
}
