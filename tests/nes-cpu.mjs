// Run with: npm run wasm && node tests/nes-cpu.mjs
// Optional: append /path/to/nestest.nes /path/to/nestest.log for a reference trace.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { cpuLabCircuit } from '../scripts/nes/cpu-lab.mjs';
import { instructions } from '../scripts/nes/cpu-microcode.mjs';
import { cpuCircuit } from '../scripts/nes/cpu.mjs';
import { chipBench } from './nes-chip-fixture.mjs';
import { readRomImage } from '../web/model/cartridge.ts';
import { prepareDocument } from '../web/model/document.ts';
import init, { Simulator } from '../web/pkg/logic_engine.js';

await init({ module_or_path: await readFile(new URL('../web/pkg/logic_engine_bg.wasm', import.meta.url)) });

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  circuit: { type: 'string' }, stage: { type: 'string', default: 'full' }, rom: { type: 'string' },
} });
const units = { alu: testAlu, address: testAddress, control: testControl };
const stages = ['minimal', 'boot', 'inc', 'full', ...Object.keys(units)];
if (!stages.includes(values.stage) ||
    (values.rom && values.stage !== 'boot') ||
    (positionals.length && (positionals.length !== 2 || values.circuit || values.stage !== 'full')))
  throw Error('Use --circuit file.logic.json --stage ' + stages.join('|') +
    ' (boot also accepts --rom game.nes), or pass nestest.nes nestest.log.');

// Drive the same pins a learner can edit in the Inspector. Check after settling
// each change so a failure identifies the chip, the operation and the output.
function expectPins(b, message, inputs, outputs) {
  for (const [label, value] of Object.entries(inputs)) b.input(label, value);
  b.settle();
  for (const [label, value] of Object.entries(outputs)) assert.equal(b.value(label), value, message + ' · ' + label);
}

function testAlu(b) {
  expectPins(b, 'LDA #$2A', { data: 0x2a }, { result: 0x2a, negative: 0, zero: 0 });
  expectPins(b, 'ADC $7F + 1', { lhs: 1, alu: 4, A: 0x7f, data: 1 },
    { result: 0x80, negative: 1, overflow: 1, carry: 0 });
  expectPins(b, 'ADC $FF + 1', { A: 0xff }, { result: 0, zero: 1, carry: 1, overflow: 0 });
  expectPins(b, 'SBC $80 - 1', { A: 0x80, C: 1, invertB: 1 }, { result: 0x7f, carry: 1, overflow: 1 });
  expectPins(b, 'ROL $80 through carry 1', { alu: 9 }, { result: 1, leftCarry: 1 });
}

function testAddress(b) {
  expectPins(b, 'Stack address', { S: 0xff, address: 5 }, { addr: 0x01ff });
  expectPins(b, 'Stack pull wraps in page 1', { address: 6 }, { addr: 0x0100 });
  expectPins(b, 'Latch low byte on next clock', { run: 1, lo: 1, data: 0xff, address: 2 }, { addr: 0 });
  b.cycle();
  expectPins(b, 'Absolute + X crosses the page', { lo: 0, X: 1, data: 0x12, ea: 2, baseHigh: 1 }, { addr: 0xff, XC: 1 });
  b.cycle();
  expectPins(b, 'Indexed address before page correction', { address: 7 }, { addr: 0x1200 });
  expectPins(b, 'Indexed effective address', { address: 1 }, { addr: 0x1300 });
}

function testControl(b) {
  expectPins(b, 'Reset vector low', { state: 0 }, { address: 8, lo: 1, sp: 1, I: 3, next: 8 });
  expectPins(b, 'Dispatch LDA immediate', { state: 1, opcode: 0xa9 }, { fetch: 1, dispatch: 0xf1 });
  expectPins(b, 'Latch A and flags', { state: 0xf1 }, { pc: 1, lhs: 0, alu: 0, dest: 1, N: 2, Z: 2, next: 1 });
  expectPins(b, 'Dispatch STA zero page', { state: 1, opcode: 0x85 }, { dispatch: 0xc5 });
  expectPins(b, 'Latch the zero-page address', { state: 0xc5 }, { pc: 1, lo: 1, write: 0, next: 0xc4 });
  expectPins(b, 'Write A to the zero page', { state: 0xc4 }, { address: 2, write: 1, next: 1 });
  expectPins(b, 'Save both INC operands and update N/Z from the result', { state: 0x14d },
    { address: 1, lhs: 0, alu: 5, original: 1, tmp: 2, N: 2, Z: 2, write: 0, next: 0x22 });
}

function testUnit(stage, referenceCpu, student) {
  const reference = referenceCpu.parts.find(part => part.id === stage).circuit;
  const widths = kind => Object.fromEntries(reference.nodes.filter(node => node.kind === kind)
    .map(node => [node.label, node.width]));
  const b = chipBench(student ?? reference, widths('Input'), widths('Output'));
  units[stage](b);
  b.close();
  console.log(stage + ' passed · ' + (values.circuit ?? 'reference'));
}

function rig(memory, source) {
  const drawing = structuredClone(source);
  const clocks = drawing.nodes.filter(n => n.kind === 'Clock');
  if (clocks.length === 1 && !drawing.nodes.some(n => n.kind === 'Input' && n.label === 'clk'))
    clocks[0].label = 'clk';
  const pins = new Map();
  for (const [label, kind, width] of [
    ['clk','Input',1], ['dataIn','Input',8], ['nmi','Input',1], ['stall','Input',1],
    ['addr','Output',16], ['dataOut','Output',8], ['write','Output',1], ['sync','Output',1],
  ]) {
    const matches = drawing.nodes.filter(n => n.label === label &&
      (n.kind === kind || (label === 'clk' && n.kind === 'Clock')));
    assert.ok(matches.length === 1 && matches[0].width === width,
      `Expected one ${width}-bit ${kind} named ${label} on the CPU sheet`);
    const pin = matches[0];
    if (label === 'clk') { pin.kind = 'Clock'; delete pin.value; }
    else if (kind === 'Input') pin.value = '0'.repeat(width);
    pins.set(label, pin.id);
  }
  const sim = new Simulator(JSON.stringify(prepareDocument(drawing).circuit));
  const levels = Object.create(null), writes = [];
  function settle(edges = 0) {
    const report = JSON.parse(sim.run_edges(edges, 1_000_000));
    assert.equal(report.status, 'stable');
    Object.assign(levels, JSON.parse(sim.take_changes()));
  }
  function readPin(id, label) {
    const value = levels[id]?.[0];
    assert.match(value, /^[01]+$/, label);
    return parseInt(value, 2);
  }
  const output = label => readPin(pins.get(label), label);
  // The optional nestest log reports internal registers on the supplied reference drawing.
  function register(label) {
    return readPin(drawing.nodes.find(n => n.kind === 'Register' && n.label === label)?.id, label);
  }
  function input(label, value, width = 1) {
    sim.set_input(pins.get(label), value.toString(2).padStart(width, '0'));
    settle();
  }
  function clockCycle() {
    const addr = output('addr'), data = memory[addr];
    if (output('write')) {
      const value = output('dataOut');
      writes.push([addr, value]); memory[addr] = value;
    }
    input('dataIn', data, 8);
    settle(2);
  }
  settle();
  let initial;
  function reset() {
    initial ??= sim.binary_state();
    sim.restore_binary_state(initial);
    writes.length = 0;
    settle();
  }
  return { input, output, register, writes, clockCycle, reset };
}

function testInterruptsAndStack(drawing) {
  const memory = new Uint8Array(65536);
  // Each assertion below checks the effect at the bus pins, before and
  // after a stall, an edge-triggered NMI, a subroutine and software BRK.
  memory.set([0x00,0xa0, 0x00,0x80, 0x00,0xb0], 0xfffa);
  memory.set([
    0xa2,0xff, 0x9a,                    // LDX #$FF; TXS
    0xa9,0x7f, 0x18, 0x69,0x01, 0x85,0x20, // LDA #$7F; CLC; ADC #1; STA $20
    0xa9,0xff, 0x85,0xff, 0xa9,0x12, 0x85,0x00, // Pointer at $FF wraps to $00
    0xa2,0x01, 0xa1,0xfe, 0x8d,0x00,0x02, // LDX #1; LDA ($FE,X); STA $0200
    0x20,0x00,0x90, 0x00,0xea,          // JSR; BRK; padding
    0xba, 0x86,0x23, 0x4c,0x21,0x80,    // TSX; STX $23; loop at $8021
  ], 0x8000);
  memory[0x12ff] = 0x42;
  memory.set([0xee,0x00,0x02,0x60], 0x9000); // INC $0200; RTS
  memory.set([0xe6,0x21,0x40], 0xa000); // INC $21; RTI
  memory.set([0xe6,0x22,0x40], 0xb000); // INC $22; RTI
  const cpu = rig(memory, drawing);
  assert.equal(cpu.output('addr'), 0xfffc);
  let cycle = 0;
  while (cycle++ < 100 && !(cpu.output('addr') === 0x0200 && cpu.output('write'))) cpu.clockCycle();
  assert.equal(cpu.output('dataOut'), 0x42);
  cpu.input('stall', 1); cpu.input('nmi', 1);
  for (let i = 0; i < 4; i++) {
    cpu.clockCycle(); assert.equal(cpu.output('addr'), 0x0200); assert.equal(cpu.output('write'), 0);
  }
  assert.equal(memory[0x0200], 0);
  cpu.input('stall', 0); // Keep NMI high. Only its first rising edge counts.
  for (let i = 0; i < 150; i++) cpu.clockCycle();
  assert.equal(memory[0x20], 0x80); assert.equal(memory[0x0200], 0x43);
  assert.equal(memory[0x21], 1); assert.equal(memory[0x22], 1);
  assert.equal(memory[0x23], 0xff, 'RTI restores the stack pointer, observed through TSX and STX');
  assert.deepEqual(cpu.writes.filter(([a]) => a === 0x0200).map(([,v]) => v), [0x42,0x42,0x43]);
  // NMI stacks the next PC $8019 and P=$64; BRK stacks $801E and sets bit 4.
  const stack = cpu.writes.filter(([a]) => a >= 0x0100 && a <= 0x01ff);
  assert.deepEqual(stack.slice(0, 3), [[0x01ff,0x80],[0x01fe,0x19],[0x01fd,0x64]]);
  assert.deepEqual(stack.slice(-3), [[0x01ff,0x80],[0x01fe,0x1e],[0x01fd,0x74]]);
  console.log('CPU bus, stalled NMI, RMW, stack, BRK and interrupt return passed');
}

async function testReferenceTrace(romPath, logPath) {
  const bytes = await readFile(romPath), log = (await readFile(logPath, 'utf8')).trim().split(/\r?\n/);
  const memory = new Uint8Array(65536);
  const prg = bytes.subarray(16, 16 + 0x4000);
  memory.set(prg, 0x8000); memory.set(prg, 0xc000);
  memory[0xfffc] = 0; memory[0xfffd] = 0xc0;
  const cpu = rig(memory, cpuCircuit());
  let line = 0;
  for (let clock = 0; line < 5003 && clock < 100000; clock++) {
    if (cpu.output('sync')) {
      const row = log[line++];
      const match = row.match(/^(\w{4}).* A:(\w\w) X:(\w\w) Y:(\w\w) P:(\w\w) SP:(\w\w).*CYC:(\d+)/);
      assert.ok(match, 'Expected nestest.log entry on line ' + line);
      const expected = match.slice(1,7).map(x => parseInt(x,16));
      let status = 0x20;
      for (const [flag, bit] of Object.entries({ C:0, Z:1, I:2, D:3, V:6, N:7 }))
        status |= cpu.register('Flag ' + flag) << bit;
      assert.deepEqual([cpu.output('addr'),cpu.register('Accumulator A'),cpu.register('Index X'),
        cpu.register('Index Y'),status,cpu.register('Stack pointer')], expected, row);
      // This circuit samples the two reset-vector bytes in two cycles. Align
      // its first opcode fetch with the reference machine's 7-cycle reset.
      assert.equal(clock + 5, Number(match[7]), row);
    }
    cpu.clockCycle();
  }
  assert.equal(line, 5003);
  console.log('First 5,003 nestest states match PC, A, X, Y, P, SP and cycle count');
}

function testMinimal(drawing) {
  const memory = new Uint8Array(65536);
  memory.set([0x45, 0x92], 0xfffc);
  memory.set([0xa9, 0x2a, 0x85, 0x10], 0x9245);
  const cpu = rig(memory, drawing);
  const cycles = [[0xfffc,0], [0xfffd,0], [0x9245,1], [0x9246,0], [0x9247,1], [0x9248,0], [0x10,0]];
  for (const [address, fetch] of cycles) {
    assert.equal(cpu.output('addr'), address, 'Bus address before the next rising edge');
    assert.equal(cpu.output('sync'), fetch, 'Opcode fetch at $' + address.toString(16));
    if (address === 0x10) {
      cpu.input('stall', 1);
      cpu.clockCycle();
      assert.equal(cpu.output('addr'), address, 'Stall holds the write address');
      assert.equal(cpu.output('write'), 0, 'Stall suppresses the write');
      cpu.input('stall', 0);
    }
    assert.equal(cpu.output('write'), Number(address === 0x10), 'Write enable');
    cpu.clockCycle();
  }
  assert.deepEqual(cpu.writes, [[0x10,0x2a]]);
  assert.equal(cpu.output('addr'), 0x9249);
  assert.equal(cpu.output('sync'), 1);
  console.log('Minimal CPU passed reset, immediate load, stalled zero-page write and next fetch');
}

function testInc(drawing) {
  for (const [operand, before] of [[0x0200, 0x42], [0x12ab, 0xff]]) {
    const memory = new Uint8Array(65536);
    memory.set([0x00, 0x80], 0xfffc);
    memory.set([0xee, operand & 255, operand >> 8], 0x8000);
    memory[operand] = before;
    const cpu = rig(memory, drawing);
    const after = (before + 1) & 255;
    // Inspect the external pins before each rising edge, including the write of the old byte.
    const cycles = [
      [0xfffc, 0], [0xfffd, 0], [0x8000, 1], [0x8001, 0], [0x8002, 0],
      [operand, 0], [operand, 0, before], [operand, 0, after], [0x8003, 1],
    ];
    for (const [index, [addr, sync, written]] of cycles.entries()) {
      const context = 'INC $' + operand.toString(16).padStart(4, '0') + ' cycle ' + (index + 1);
      assert.equal(cpu.output('addr'), addr, context + ' address');
      assert.equal(cpu.output('sync'), sync, context + ' fetch');
      assert.equal(cpu.output('write'), Number(written !== undefined), context + ' write enable');
      if (written !== undefined) assert.equal(cpu.output('dataOut'), written, context + ' write data');
      cpu.clockCycle();
    }
    assert.equal(memory[operand], after, 'INC result in memory');
  }
  console.log('INC absolute passed operand reads, original and incremented writes, and next fetch');
}

function testBoot(drawing) {
  // Original test program. The backward branch crosses from $8101 to $80FC.
  const memory = new Uint8Array(65536);
  const base = 0x80f2;
  memory.set([base & 255, base >> 8], 0xfffc);
  memory.set([
    0x78, 0xd8, 0xa9,0x24, 0x8d,0x00,0x20, 0xa2,0x31, 0x9a,
    0xad,0x02,0x20, 0x10,0xfb, 0x85,0x30,
  ], base);
  const cpu = rig(memory, drawing);
  const fetches = [];
  let statusReads = 0;
  for (let clock = 0; clock < 80; clock++) {
    const addr = cpu.output('addr');
    if (cpu.output('sync')) {
      fetches.push([addr - base, clock]);
      if (addr === base + 17) break;
    }
    if (addr === 0x2002) memory[addr] = ++statusReads === 3 ? 0x80 : 0x00;
    cpu.clockCycle();
  }
  assert.equal(statusReads, 3, 'Poll the PPU until the third read sets bit 7');
  assert.deepEqual(fetches, [
    [0,2],[1,4],[2,6],[4,8],[7,12],[9,14],[10,16],[13,20],
    [10,24],[13,28],[10,32],[13,36],[15,38],[17,41],
  ], 'Opcode fetch addresses and cycle numbers');
  assert.deepEqual(cpu.writes, [[0x2000,0x24],[0x30,0x80]]);
  console.log('Boot CPU passed absolute I/O and both outcomes of a page-crossing BPL');
}

async function testMarioBoot(drawing, path) {
  const image = readRomImage(path, await readFile(path));
  assert.ok(image.kind === 'nrom' && image.prg.length === 32768,
    'Choose the 32 KiB PRG edition of Super Mario Bros. (World) used by the workshop');
  const memory = new Uint8Array(65536);
  memory.set(image.prg, 0x8000);
  const cpu = rig(memory, drawing);
  const fetches = [], status = [0, 0x80, 0, 0x80];
  let reads = 0;
  for (let cycle = 0; cycle < 80; cycle++) {
    const addr = cpu.output('addr');
    if (cpu.output('sync')) {
      fetches.push(addr);
      if (addr === 0x8014) break;
    }
    if (addr === 0x2002 && !cpu.output('write')) {
      assert.ok(reads < status.length, 'CPU should leave both vblank loops after their status bit is set');
      memory[addr] = status[reads++];
    }
    cpu.clockCycle();
  }
  assert.deepEqual(fetches, [0x8000,0x8001,0x8002,0x8004,0x8007,0x8009,
    0x800a,0x800d,0x800a,0x800d,0x800f,0x8012,0x800f,0x8012,0x8014],
    'Game reset and both PPU status loops must reach $8014');
  assert.equal(reads, 4);
  assert.deepEqual(cpu.writes, [[0x2000,0x10]], 'Game initializes PPUCTRL before polling');
  console.log('Game PRG booted at $8000, wrote $10 to $2000 and reached $8014 after four $2002 reads');
}

// Compare each encoding with two initial flag values at the external bus. The
// epilogue exposes P, A, X, Y and S through writes even when a learner chose
// different register names, split the datapath, or built it out of flip-flops.
function testAllEncodings(drawing) {
  const seed = Uint8Array.from({ length: 65536 }, (_, i) => (i ^ (i >> 8) ^ 0xa5) & 255);
  seed.set([0x00,0x80,0x00,0xa0], 0xfffc);
  // Load X/Y, push a status value, load A, then restore the chosen flags.
  const prefix = [0xa2,0x05, 0xa0,0x03, 0xa9,0, 0x48, 0xa9,0x7e, 0x28];
  seed.set(prefix, 0x8000);
  const testPC = 0x8000 + prefix.length;
  const dump = [0x08,0x48,0x86,0x0b,0x84,0x0c,0xba,0x86,0x0d]; // PHP, PHA, STX, STY, TSX, STX
  const referenceMemory = seed.slice(), studentMemory = seed.slice();
  const reference = rig(referenceMemory, cpuCircuit()), student = rig(studentMemory, drawing);
  function compareCase(opcode, name, status) {
    const context = `$${opcode.toString(16).padStart(2, '0')} ${name}, P=$${status.toString(16)}`;
    for (const memory of [referenceMemory, studentMemory]) {
      memory.set(seed);
      memory[0x8005] = status;
      memory.set([opcode,0xfe,0x24], testPC); // Includes indexed reads across a page.
    }
    reference.reset();
    student.reset();
    let dispatched = false, dumpEnd;
    for (let cycle = 0; cycle < 64; cycle++) {
      const sync = reference.output('sync'), write = reference.output('write');
      const addr = reference.output('addr');
      assert.equal(student.output('sync'), sync, context + ' fetch at cycle ' + cycle);
      assert.equal(student.output('write'), write, context + ' write enable at cycle ' + cycle);
      assert.equal(student.output('addr'), addr, context + (write ? ' write' : ' read') + ' address at cycle ' + cycle);
      if (write) assert.equal(student.output('dataOut'), reference.output('dataOut'), context + ' write data');
      if (sync && addr === dumpEnd) break;
      if (sync && dispatched && dumpEnd === undefined) {
        for (const [offset, byte] of dump.entries()) {
          const address = (addr + offset) & 0xffff;
          referenceMemory[address] = byte;
          studentMemory[address] = byte;
        }
        dumpEnd = (addr + dump.length) & 0xffff;
      }
      if (sync && addr === testPC) dispatched = true;
      reference.clockCycle();
      student.clockCycle();
      assert.ok(cycle < 63, context + ' did not finish its register writes');
    }
  }
  for (const [opcode, name] of instructions.entries()) {
    if (name === '-') continue;
    compareCase(opcode, name, 0xe9);
    compareCase(opcode, name, 0x26);
  }
  console.log('All 151 official encodings matched the reference bus addresses, fetches, writes and register dumps');
}

const referenceCpu = cpuCircuit();
const student = values.circuit ? JSON.parse(await readFile(values.circuit, 'utf8')) : undefined;
if (Object.hasOwn(units, values.stage)) {
  testUnit(values.stage, referenceCpu, student);
} else if (values.stage === 'inc') {
  testInc(student ?? referenceCpu);
} else {
  const drawing = student ?? referenceCpu;
  testMinimal(drawing);
  if (values.stage !== 'minimal') testBoot(drawing);
  if (values.rom) await testMarioBoot(drawing, values.rom);
  if (values.stage === 'full') {
    testInc(drawing);
    testInterruptsAndStack(drawing);
    if (student) testAllEncodings(drawing);
    else {
      testMinimal(cpuLabCircuit('minimal'));
      const boot = cpuLabCircuit('boot');
      testMinimal(boot);
      testBoot(boot);
      for (const stage of Object.keys(units)) testUnit(stage, referenceCpu);
    }
  }
  if (positionals.length) await testReferenceTrace(...positionals);
}
