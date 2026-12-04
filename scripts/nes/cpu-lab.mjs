// Two hand-wiring checkpoints from docs/nes/cpu.md. Both expose the final CPU's ports.
import { Sheet } from './cpu-sheet.mjs';

export function cpuLabCircuit(stage) {
  if (stage !== 'minimal' && stage !== 'boot') throw Error('Choose minimal or boot.');
  const boot = stage === 'boot';
  const s = new Sheet(boot ? 'Boot CPU' : 'Minimal CPU');
  const clk = s.input('clk'), data = s.input('dataIn', 8);
  s.input('nmi');
  const run = s.gate('NOT', 'run', s.input('stall'));
  const state = s.register('state', 5, clk);
  const pc = s.register('PC', 16, clk), lo = s.register('L', 8, clk), a = s.register('A', 8, clk);
  const decoder = s.node('Decoder', 1, 'state decoder', { selectBits: 5 }, 32);
  s.wire(state, decoder);
  function active(...rows) {
    const lines = rows.map(pin => ({ ...decoder, pin }));
    return rows.length === 1 ? lines[0] : s.gate('OR', 'Rows ' + rows.join(', '), ...lines);
  }
  const enabled = (...rows) => s.gate('AND', 'Enable rows ' + rows.join(', '), run, active(...rows));
  const fetch = active(2);
  const encoding = { 0xa9: 3, 0x85: 4 };
  const sequence = { 0: 1, 1: 2, 3: 2, 4: 5, 5: 2, 31: 31 };
  if (boot) {
    Object.assign(encoding, { 0x78: 6, 0xd8: 7, 0xa2: 8, 0x9a: 9, 0x8d: 10, 0xad: 13, 0x10: 16 });
    Object.assign(sequence, { 6: 2, 7: 2, 8: 2, 9: 2, 10: 11, 11: 12, 12: 2, 13: 14, 14: 15, 15: 2, 18: 2 });
  }
  s.section();
  const entries = Array.from({ length: 256 }, (_, code) => 31 ^ (encoding[code] ?? 31));
  const next = s.rom('next', state, 5, Array.from({ length: 32 }, (_, row) => sequence[row] ?? 0));
  const entry = s.gate('NOT', 'Decoded entry', s.rom('entry inverted', data, 5, entries));
  let nextState = s.mux('Opcode dispatch', fetch, next, entry);
  const word = s.join('word', [...s.split(lo), ...s.split(data)]);
  const pcPlusOne = s.add('PC + 1', pc, s.constant(16, 1));
  let pcData = s.mux('Reset vector or increment', active(1), pcPlusOne, word);
  const select = s.join('Address select', [active(0,5), active(1,5)]);
  let address = s.mux('Memory address', select, pc, s.constant(16, 0xfffc), s.constant(16, 0xfffd),
    s.extend('Zero-page address', lo, 16));
  if (boot) {
    s.section();
    const x = s.register('X', 8, clk), sp = s.register('S', 8, clk);
    const n = s.register('N', 1, clk), z = s.register('Z', 1, clk);
    const i = s.register('I', 1, clk), d = s.register('D', 1, clk);
    const ea = s.register('EA', 16, clk), cross = s.register('cross', 1, clk);
    s.store(x, data, enabled(8));
    s.store(sp, s.mux('Reset stack or transfer X', active(0), x, s.constant(8, 0xfd)), enabled(0,9));
    const flagEnable = enabled(3,8,15);
    s.store(n, s.split(data)[7], flagEnable);
    s.store(z, s.compare('Operand is zero', data, s.constant(8, 0)), flagEnable);
    s.store(i, s.constant(1, 1), enabled(0,6));
    s.store(d, s.constant(1, 0), enabled(7));
    s.store(ea, word, enabled(11,14));
    address = s.mux('Absolute access', active(12,15), address, ea);
    const target = s.add('Relative branch target', pcPlusOne, s.extend('Signed offset', data, 16, 'sign'));
    const highByte = value => s.join('High byte', s.split(value).slice(8));
    const same = s.compare('Same page', highByte(pcPlusOne), highByte(target));
    s.store(cross, s.gate('NOT', 'Page crossed', same), enabled(16));
    const taken = s.gate('AND', 'Branch taken', active(16), s.gate('NOT', 'Positive or zero', n));
    pcData = s.mux('Branch or sequential PC', taken, pcData, target);
    const afterBranch = s.mux('Branch timing', n, s.constant(5, 17), s.constant(5, 2));
    nextState = s.mux('Branch decision', active(16), nextState, afterBranch);
    const afterDelay = s.mux('Page-cross timing', cross, s.constant(5, 2), s.constant(5, 18));
    nextState = s.mux('Branch delay', active(17), nextState, afterDelay);
  }
  s.section();
  s.store(state, nextState, run);
  s.store(pc, pcData, boot ? enabled(1,2,3,4,8,10,11,13,14,16) : enabled(1,2,3,4));
  s.store(lo, data, boot ? enabled(0,4,10,13) : enabled(0,4));
  s.store(a, data, boot ? enabled(3,15) : enabled(3));
  s.output('addr', address); s.output('dataOut', a);
  s.output('write', boot ? enabled(5,12) : enabled(5)); s.output('sync', enabled(2));
  return s.doc;
}
