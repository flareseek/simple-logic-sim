// Each object is the work done on one rising CPU edge. Omitted controls hold
// registers, read at PC, and leave the memory write line low. The compiler
// shares identical tails (e.g. every LDA ending with a read at EA).
const fetch = 1;
const readLow = { lo: 'data', pc: 'inc' };
const readHigh = { ea: 'word', pc: 'inc' };
const push = source => ({ address: 'stack', write: source, sp: 'dec' });
const pull = controls => ({ address: 'stackNext', sp: 'inc', ...controls });

const opcodeRows = [
  'BRK izx:ORA - - - zp:ORA zp:ASL - PHP imm:ORA acc:ASL - - abs:ORA abs:ASL -',
  'rel:BPL izy:ORA - - - zpx:ORA zpx:ASL - CLC aby:ORA - - - abx:ORA abx:ASL -',
  'jsr:JSR izx:AND - - zp:BIT zp:AND zp:ROL - PLP imm:AND acc:ROL - abs:BIT abs:AND abs:ROL -',
  'rel:BMI izy:AND - - - zpx:AND zpx:ROL - SEC aby:AND - - - abx:AND abx:ROL -',
  'RTI izx:EOR - - - zp:EOR zp:LSR - PHA imm:EOR acc:LSR - abs:JMP abs:EOR abs:LSR -',
  'rel:BVC izy:EOR - - - zpx:EOR zpx:LSR - CLI aby:EOR - - - abx:EOR abx:LSR -',
  'RTS izx:ADC - - - zp:ADC zp:ROR - PLA imm:ADC acc:ROR - ind:JMP abs:ADC abs:ROR -',
  'rel:BVS izy:ADC - - - zpx:ADC zpx:ROR - SEI aby:ADC - - - abx:ADC abx:ROR -',
  '- izx:STA - - zp:STY zp:STA zp:STX - DEY - TXA - abs:STY abs:STA abs:STX -',
  'rel:BCC izy:STA - - zpx:STY zpx:STA zpy:STX - TYA aby:STA TXS - - abx:STA - -',
  'imm:LDY izx:LDA imm:LDX - zp:LDY zp:LDA zp:LDX - TAY imm:LDA TAX - abs:LDY abs:LDA abs:LDX -',
  'rel:BCS izy:LDA - - zpx:LDY zpx:LDA zpy:LDX - CLV aby:LDA TSX - abx:LDY abx:LDA aby:LDX -',
  'imm:CPY izx:CMP - - zp:CPY zp:CMP zp:DEC - INY imm:CMP DEX - abs:CPY abs:CMP abs:DEC -',
  'rel:BNE izy:CMP - - - zpx:CMP zpx:DEC - CLD aby:CMP - - - abx:CMP abx:DEC -',
  'imm:CPX izx:SBC - - zp:CPX zp:SBC zp:INC - INX imm:SBC NOP - abs:CPX abs:SBC abs:INC -',
  'rel:BEQ izy:SBC - - - zpx:SBC zpx:INC - SED aby:SBC - - - abx:SBC abx:INC -',
];
export const instructions = opcodeRows.flatMap(row => row.split(' '));

// C/Z/I/D/V/N are physical flip-flops. The pushed status word supplies bits
// 4 (depending on PHP/BRK vs NMI) and 5 separately.
const nz = { N: 'result', Z: 'result' };
const restore = Object.fromEntries(['C', 'Z', 'I', 'D', 'V', 'N'].map(f => [f, 'data']));
function operation(op, lhs = 'data') {
  if (['LDA', 'LDX', 'LDY'].includes(op))
    return { lhs, alu: 'pass', dest: op.at(-1), ...nz };
  if (['ORA', 'AND', 'EOR', 'BIT'].includes(op))
    return { lhs: 'A', alu: { ORA: 'or', AND: 'and', EOR: 'xor', BIT: 'and' }[op], ...nz,
      ...(op === 'BIT' ? { N: 'data', V: 'data' } : { dest: 'A' }) };
  if (['CMP', 'CPX', 'CPY', 'ADC', 'SBC'].includes(op)) {
    const compare = op.startsWith('C');
    return { lhs: ({ CPX: 'X', CPY: 'Y' })[op] ?? 'A', alu: 'add',
      invertB: op !== 'ADC', carryIn: compare ? 'one' : 'flag',
      C: 'adder', ...nz, ...(compare ? {} : { V: 'overflow', dest: 'A' }) };
  }
  if (['INC', 'DEC', 'ASL', 'LSR', 'ROL', 'ROR'].includes(op)) {
    const flags = ['ASL', 'ROL'].includes(op) ? { C: 'left' }
      : ['LSR', 'ROR'].includes(op) ? { C: 'right' } : {};
    return { lhs, alu: op.toLowerCase(), ...nz, ...flags };
  }
  throw Error('Unknown ALU operation ' + op);
}

function action(op, address) {
  if (['STA', 'STX', 'STY'].includes(op)) return [{ address, write: op.at(-1) }];
  const controls = operation(op);
  if (!['INC', 'DEC', 'ASL', 'LSR', 'ROL', 'ROR'].includes(op)) return [{ address, ...controls }];
  // The NMOS part writes the original byte once, then the changed byte.
  return [{ address, ...controls, tmp: 'alu', original: true },
    { address, write: 'original' }, { address, write: 'tmp' }];
}

export function controlStore() {
  const words = [null, { fetch: true }], cache = new Map();
  function step(controls, next) {
    const word = { ...controls, next };
    const key = JSON.stringify(word);
    if (!cache.has(key)) { cache.set(key, words.length); words.push(word); }
    return cache.get(key);
  }
  const chain = (steps, end = fetch) => steps.reduceRight((next, w) => step(w, next), end);
  function interrupt(nmi) {
    return chain([nmi ? {} : { pc: 'inc' }, push('pch'), push('pcl'),
      { ...push(nmi ? 'p' : 'pb'), I: 'one' },
      { address: nmi ? 'nmiLo' : 'irqLo', lo: 'data' },
      { address: nmi ? 'nmiHi' : 'irqHi', pc: 'word' }]);
  }
  const nmiEntry = interrupt(true);
  words[0] = { address: 'resetLo', lo: 'data', sp: 'reset', I: 'one',
    next: chain([{ address: 'resetHi', pc: 'word' }]) };
  function implied(op) {
    if (op === 'BRK') return interrupt(false);
    if (op === 'PHA' || op === 'PHP') return chain([{}, push(op === 'PHA' ? 'A' : 'pb')]);
    if (op === 'PLA' || op === 'PLP')
      return chain([{}, { address: 'stack' }, pull(op === 'PLA' ? operation('LDA') : restore)]);
    if (op === 'RTI') return chain([{}, { address: 'stack' }, pull(restore),
      pull({ lo: 'data' }), pull({ pc: 'word' })]);
    if (op === 'RTS') return chain([{}, { address: 'stack' }, pull({ lo: 'data' }),
      pull({ pc: 'word' }), { pc: 'inc' }]);
    if (op.startsWith('T')) {
      const dest = op[2];
      return chain([{ lhs: op[1], alu: 'pass', ...(dest === 'S' ? { sp: 'alu' } : { dest, ...nz }) }]);
    }
    if (['INX', 'INY', 'DEX', 'DEY'].includes(op))
      return chain([{ ...operation(op.startsWith('IN') ? 'INC' : 'DEC', op[2]), dest: op[2] }]);
    if (op === 'NOP') return chain([{}]);
    return chain([{ [op.at(-1)]: op.startsWith('SE') ? 'one' : 'zero' }]);
  }
  function program(descriptor) {
    if (!descriptor.includes(':')) return implied(descriptor);
    const [mode, op] = descriptor.split(':');
    if (mode === 'rel') {
      const test = { BPL: 'n0', BMI: 'n1', BVC: 'v0', BVS: 'v1',
        BCC: 'c0', BCS: 'c1', BNE: 'z0', BEQ: 'z1' }[op];
      const taken = step({ test: 'crossed', alt: step({}, fetch) }, fetch);
      return step({ pc: 'branch', recordCross: true, test, alt: taken }, fetch);
    }
    if (op === 'JSR')
      return chain([readLow, { address: 'stack' }, push('pch'), push('pcl'), { pc: 'word' }]);
    if (op === 'JMP') return mode === 'abs' ? chain([readLow, { pc: 'word' }])
      : chain([readLow, readHigh, { address: 'ea', lo: 'data' }, { address: 'indNext', pc: 'word' }]);
    if (mode === 'acc') return chain([{ ...operation(op, 'A'), dest: 'A' }]);
    if (mode === 'imm') return chain([{ ...operation(op), pc: 'inc' }]);
    if (['zp', 'zpx', 'zpy'].includes(mode)) {
      const index = mode.slice(2).toUpperCase();
      return chain([readLow, ...(index ? [{ address: 'zp', lo: index }] : []), ...action(op, 'zp')]);
    }
    if (mode === 'izx') return chain([readLow, { address: 'zp', lo: 'X' },
      { address: 'zp', tmp: 'data' }, { address: 'zpNext', ea: 'ind' }, ...action(op, 'ea')]);
    if (mode === 'abs') return chain([readLow, readHigh, ...action(op, 'ea')]);
    // On reads the indexed addressing unit adds a cycle only for a carry out
    // of the low byte. Stores and read/modify/write always take this cycle.
    const indirect = mode === 'izy';
    const index = mode === 'abx' ? 'X' : 'Y';
    const final = chain(action(op, 'ea'));
    const dummy = step({ address: 'uncorrected' }, final);
    const conditional = !op.startsWith('ST') && action(op, 'ea').length === 1;
    const high = step({ ea: indirect ? 'indY' : index, ...(indirect ? { address: 'zpNext' } : { pc: 'inc' }),
      baseHigh: true, ...(conditional ? { test: indirect ? 'indYC' : index + 'C', alt: dummy } : {}) },
      conditional ? final : dummy);
    return chain([readLow, ...(indirect ? [{ address: 'zp', tmp: 'data' }] : [])], high);
  }
  // Undocumented encodings stop fetching until reset; they cannot silently
  // turn into an official operation.
  const halt = words.length;
  words.push({ next: halt });
  const entries = instructions.map(d => d === '-' ? halt : program(d));
  return { words, entries, nmiEntry };
}
