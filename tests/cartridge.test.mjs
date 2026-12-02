import assert from 'node:assert/strict';
import test from 'node:test';
import { readRomImage, importRomImage, listRomTargets } from '../web/model/cartridge.ts';
import { validateDocument } from '../web/model/document.ts';

function cartridge(prg = 1, chr = 1, flags6 = 0, flags7 = 0) {
  const trainer = flags6 & 4 ? 512 : 0;
  const bytes = new Uint8Array(16 + trainer + 16384 * prg + 8192 * chr);
  bytes.set([0x4e, 0x45, 0x53, 0x1a, prg, chr, flags6, flags7]);
  if (trainer) bytes.fill(0xff, 16, 16 + trainer);
  if (prg) bytes[16 + trainer] = 0x42;
  if (prg === 2) bytes[16 + trainer + 16384] = 0xb9;
  if (chr) bytes[bytes.length - 1] = 0xaa;
  return bytes;
}
const memory = (id, addressBits, kind = 'ROM') => ({ id, label: id, kind, width: 8, addressBits,
  contents: { 7: '01010101' }, x: 0, y: 0 });
const doc = (...nodes) => ({ version: 1, name: 'Import', nodes, wires: [] });

test('one trainer-prefixed NROM bank mirrors on a 15-bit PRG bus and CHR occupies its own target', () => {
  const original = doc(memory('cpu', 15), memory('ppu', 13));
  const image = readRomImage('sample.NES', cartridge(1, 1, 5));
  assert.equal(image.mirroring, 'vertical');
  assert.equal(image.trainer, true);
  const after = importRomImage(original, image, 'cpu', 'ppu');
  assert.deepEqual(validateDocument(after).nodes[0].contents, { 0: '01000010', 16384: '01000010' });
  assert.deepEqual(after.nodes[1].contents, { 8191: '10101010' });
  assert.deepEqual(original.nodes[0].contents, { 7: '01010101' });
});

test('NROM-256 keeps its banks distinct, NROM-128 also fits a native 14-bit PRG bus', () => {
  const pair = doc(memory('cpu', 15), memory('chr', 13));
  const two = readRomImage('game.nes', cartridge(2));
  assert.deepEqual(importRomImage(pair, two, 'cpu', 'chr').nodes[0].contents, { 0: '01000010', 16384: '10111001' });
  const narrow = doc(memory('cpu', 14), memory('chr', 13));
  assert.throws(() => importRomImage(narrow, two, 'cpu', 'chr'), /15 address bits/i);
  const one = readRomImage('game.nes', cartridge());
  assert.deepEqual(importRomImage(narrow, one, 'cpu', 'chr').nodes[0].contents, { 0: '01000010' });
});

test('CHR-RAM uses a writable RAM target and clears the previous initial image', () => {
  const image = readRomImage('game.nes', cartridge(1, 0));
  const original = doc(memory('cpu', 14), memory('patterns', 13, 'RAM'));
  assert.equal(importRomImage(original, image, 'cpu', 'patterns').nodes[1].contents, undefined);
  assert.throws(() => importRomImage(doc(memory('cpu', 14), memory('chr', 13)), image, 'cpu', 'chr'), /RAM/i);
});

test('raw imports replace a byte ROM at offset zero and reject overflow, incorrect width and empty images', () => {
  const image = readRomImage('data.bin', Uint8Array.of(0xff, 0, 0x80));
  const rom = memory('program', 2);
  assert.deepEqual(importRomImage(doc(rom), image, 'program').nodes[0].contents, { 0: '11111111', 2: '10000000' });
  assert.throws(() => importRomImage(doc({ ...rom, addressBits: 1 }), image, 'program'), /capacity|holds/i);
  assert.throws(() => importRomImage(doc({ ...rom, width: 16 }), image, 'program'), /8-bit/i);
  assert.throws(() => readRomImage('empty.bin', new Uint8Array()), /empty/i);
});

test('bad headers, unhandled mappers and truncated sections each identify the cause', () => {
  for (const [bytes, error] of [
    [new Uint8Array(15), /header/i], [new Uint8Array(16), /signature/i],
    [cartridge(1, 1, 0, 8), /NES 2\.0/], [cartridge(1, 1, 0x20, 0x10), /mapper 18/i],
    [cartridge(1, 1, 0, 2), /console|PlayChoice/i], [cartridge(3), /16 or 32 KiB/i], [cartridge(1, 2), /CHR/i],
    [cartridge().subarray(0, 52), /truncated/i], [cartridge().subarray(0, -1), /truncated/i],
  ]) assert.throws(() => readRomImage('game.nes', bytes), error);
});

test('invalid second target cannot partially overwrite the program ROM', () => {
  const before = doc(memory('cpu', 15), memory('chr', 8));
  const image = readRomImage('game.nes', cartridge());
  assert.throws(() => importRomImage(before, image, 'cpu', 'chr'), /13 address bits/i);
  assert.throws(() => importRomImage(before, image, 'cpu', 'cpu'), /different|distinct/i);
  assert.deepEqual(before.nodes.map(n => n.contents), [{ 7: '01010101' }, { 7: '01010101' }]);
});

test('legacy title trailers stay outside CHR and unknown appended payloads are rejected', () => {
  const nes = cartridge(1, 1, 9);
  const titled = new Uint8Array(nes.length + 128);
  titled.set(nes);
  titled.fill(0xee, nes.length);
  const image = readRomImage('titled.nes', titled);
  assert.equal(image.mirroring, 'four-screen');
  assert.equal(image.chr.length, 8192);
  assert.equal(image.chr.at(-1), 0xaa);
  assert.throws(() => readRomImage('extra.nes', titled.subarray(0, -2)), /after the iNES ROM banks/i);
});

test('a nested cartridge edit is scoped to its definition path even if other definitions reuse the same IDs', () => {
  const instance = (id, partId) => ({ id, label: id, kind: 'Subcircuit', partId, width: 1, x: 0, y: 0 });
  const leaf = doc(memory('mem/0', 15), memory('chr', 13));
  leaf.name = 'Chips';
  const wrapper = { ...doc(instance('slot', 'chips/id')), name: 'Socket', parts: [{ id: 'chips/id', circuit: leaf }] };
  const board = { ...doc(instance('slot1', 'left'), instance('slot2', 'left'), instance('other', 'right')),
    parts: [{ id: 'left', circuit: wrapper }, { id: 'right', circuit: wrapper }] };
  const available = listRomTargets(board);
  assert.equal(available.length, 4, 'two instances of one definition offer each memory once');
  assert.equal(new Set(available.map(t => JSON.stringify(t.path))).size, 4);
  const prg = ['left', 'chips/id', 'mem/0'], chr = ['left', 'chips/id', 'chr'];
  const imported = importRomImage(board, readRomImage('sample.nes', cartridge()), prg, chr);
  const nodes = imported.parts[0].circuit.parts[0].circuit.nodes;
  assert.deepEqual(nodes[0].contents, { 0: '01000010', 16384: '01000010' });
  assert.deepEqual(nodes[1].contents, { 8191: '10101010' });
  assert.equal(imported.parts[1], board.parts[1]);
  assert.deepEqual(leaf.nodes[0].contents, { 7: '01010101' });
  assert.throws(() => importRomImage(board, readRomImage('sample.nes', cartridge()), prg, [...chr.slice(0, -1), 'missing']), /CHR/i);
});

test('different definition paths can load separate banks into memories that share a local ID', () => {
  const entry = (id, bits) => ({ id, circuit: doc(memory('rom', bits)) });
  const board = { ...doc(), parts: [entry('program', 14), entry('patterns', 13)] };
  const imported = importRomImage(board, readRomImage('sample.nes', cartridge()), ['program', 'rom'], ['patterns', 'rom']);
  assert.deepEqual(imported.parts[0].circuit.nodes[0].contents, { 0: '01000010' });
  assert.deepEqual(imported.parts[1].circuit.nodes[0].contents, { 8191: '10101010' });
});
