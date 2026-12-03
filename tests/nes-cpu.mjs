// Run with: npm run wasm && node tests/nes-cpu.mjs
// Optional: append /path/to/nestest.nes /path/to/nestest.log for a reference trace.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cpuCircuit } from '../scripts/nes/cpu.mjs';
import { prepareDocument } from '../web/model/document.ts';
import init, { Simulator } from '../web/pkg/logic_engine.js';

await init({ module_or_path: await readFile(new URL('../web/pkg/logic_engine_bg.wasm', import.meta.url)) });

function rig(memory) {
  const drawing = cpuCircuit(), ids = new Map(drawing.nodes.map(n => [n.label, n.id]));
  const clock = drawing.nodes.find(n => n.label === 'clk');
  clock.kind = 'Clock'; delete clock.value;
  const sim = new Simulator(JSON.stringify(prepareDocument(drawing).circuit));
  const levels = {}, writes = [];
  function settle(edges = 0) {
    const report = JSON.parse(sim.run_edges(edges, 1_000_000));
    assert.equal(report.status, 'stable');
    Object.assign(levels, JSON.parse(sim.take_changes()));
  }
  const output = label => {
    const value = levels[ids.get(label)][0];
    assert.match(value, /^[01]+$/, label);
    return parseInt(value, 2);
  };
  function input(label, value, width = 1) {
    sim.set_input(ids.get(label), value.toString(2).padStart(width, '0'));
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
  return { input, output, writes, clockCycle };
}

function testInterruptsAndStack() {
  const memory = new Uint8Array(65536);
  // Each assertion below checks the effect at the bus pins, before and
  // after a stall, an edge-triggered NMI, a subroutine and software BRK.
  memory.set([0x00,0xa0, 0x00,0x80, 0x00,0xb0], 0xfffa);
  memory.set([
    0xa2,0xff, 0x9a,                    // LDX #$FF; TXS
    0xa9,0x7f, 0x18, 0x69,0x01, 0x85,0x20, // LDA #$7F; CLC; ADC #1; STA $20
    0xa9,0xff, 0x85,0xff, 0xa9,0x12, 0x85,0x00, // Pointer at $FF wraps to $00
    0xa2,0x01, 0xa1,0xfe, 0x8d,0x00,0x02, // LDX #1; LDA ($FE,X); STA $0200
    0x20,0x00,0x90, 0x00,0xea, 0x4c,0x1e,0x80, // JSR; BRK; padding; loop
  ], 0x8000);
  memory[0x12ff] = 0x42;
  memory.set([0xee,0x00,0x02,0x60], 0x9000); // INC $0200; RTS
  memory.set([0xe6,0x21,0x40], 0xa000); // INC $21; RTI
  memory.set([0xe6,0x22,0x40], 0xb000); // INC $22; RTI
  const cpu = rig(memory);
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
  assert.equal(memory[0x21], 1); assert.equal(memory[0x22], 1); assert.equal(cpu.output('Stack pointer'), 0xff);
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
  const cpu = rig(memory);
  let line = 0;
  for (let clock = 0; line < 5003 && clock < 100000; clock++) {
    if (cpu.output('sync')) {
      const row = log[line++];
      const match = row.match(/^(\w{4}).* A:(\w\w) X:(\w\w) Y:(\w\w) P:(\w\w) SP:(\w\w).*CYC:(\d+)/);
      assert.ok(match, 'Expected nestest.log entry on line ' + line);
      const expected = match.slice(1,7).map(x => parseInt(x,16));
      let status = 0x20;
      for (const [flag, bit] of Object.entries({ C:0, Z:1, I:2, D:3, V:6, N:7 }))
        status |= cpu.output('Flag ' + flag) << bit;
      assert.deepEqual([cpu.output('addr'),cpu.output('Accumulator A'),cpu.output('Index X'),
        cpu.output('Index Y'),status,cpu.output('Stack pointer')], expected, row);
      // This circuit samples the two reset-vector bytes in two cycles. Align
      // its first opcode fetch with the reference machine's 7-cycle reset.
      assert.equal(clock + 5, Number(match[7]), row);
    }
    cpu.clockCycle();
  }
  assert.equal(line, 5003);
  console.log('First 5,003 nestest states match PC, A, X, Y, P, SP and cycle count');
}

testInterruptsAndStack();
if (process.argv.length > 2) {
  if (process.argv.length !== 4) throw Error('Pass both nestest.nes and nestest.log.');
  await testReferenceTrace(process.argv[2], process.argv[3]);
}
