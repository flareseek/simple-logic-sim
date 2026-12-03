import type { CircuitDocument, Kind, Point } from './model';
import nesBoardUrl from '../examples/nes.logic.json?url';
import gatedSr from '../gated-sr-latch.logic.json';
import dLatch from '../examples/d-latch.logic.json';
import dFlipFlop from '../examples/d-flip-flop.logic.json';
import cmosInverter from '../examples/cmos-inverter.logic.json';
import romToRam from '../examples/rom-to-ram.logic.json';
import rasterController from '../examples/raster-controller.logic.json';
import bufferBusReceiver from '../examples/buffer-bus-receiver.logic.json';
import bufferClockPipeline from '../examples/buffer-clock-pipeline.logic.json';
import controlledBufferBus from '../examples/controlled-buffer-bus.logic.json';

async function loadNesBoard(): Promise<unknown> {
  const file = await fetch(nesBoardUrl);
  if (!file.ok) throw Error('Could not load the NES circuit.');
  return file.json();
}

export function exampleDocument(id: string | null | undefined) {
  switch (id) {
    case 'nes': return loadNesBoard();
    case 'gated-sr': return gatedSr;
    case 'd-latch': return dLatch;
    case 'd-flip-flop': return dFlipFlop;
    case 'cmos-inverter': return cmosInverter;
    case 'rom-to-ram': return romToRam;
    case 'raster-controller': return rasterController;
    case 'square-wave-speaker': return squareWaveSpeaker();
    case 'buffer-bus-receiver': return bufferBusReceiver;
    case 'buffer-clock-pipeline': return bufferClockPipeline;
    case 'controlled-buffer-bus': return controlledBufferBus;
    case 'adder': return adder();
    case 'latch': return latch();
  }
}

function drawing(name: string) {
  const doc: CircuitDocument = { version: 1, name, nodes: [], wires: [] };
  function part(id: string, kind: Kind, x: number, y: number, label: string, width = 1, value?: string) {
    doc.nodes.push({ id, kind, x, y, label, width, ...(value === undefined ? {} : { value }) });
  }
  function wire(from: string, to: string, input = 0, output = 0, points: Point[] = []) {
    doc.wires.push({ from: { node: from, pin: output }, to: { node: to, pin: input }, points });
  }
  return { doc, part, wire };
}

const point = (x: number, y: number): Point => ({ x, y });

function squareWaveSpeaker(): CircuitDocument {
  const { doc, part, wire } = drawing('Square-wave speaker');
  part('clock', 'Clock', 72, 240, 'Master clock');
  part('enable', 'Switch', 72, 60, 'Tone enable', 1, '1');

  let previous = 'clock';
  for (let stage = 1; stage <= 6; stage++) {
    const id = 'divider-' + stage;
    const x = 240 + (stage - 1) * 156, y = 240 - (stage - 1) * 12;
    doc.nodes.push({ id, kind: 'Flip-Flop', flipFlopType: 't', width: 1, label: '÷' + 2 ** stage, x, y });
    wire('enable', id, 0, 0, [point(x - 84, 60), point(x - 84, y - 24)]);
    wire(previous, id, 1);
    previous = id;
  }

  part('sample', 'Output', 1176, 168, 'Audio sample');
  part('sample-clock', 'Output', 1176, 336, 'Sample clock');
  wire(previous, 'sample');
  wire('clock', 'sample-clock', 0, 0, [point(156, 240), point(156, 336)]);
  doc.runtime = { audio: { sample: { node: 'sample', pin: 0 }, clock: { node: 'sample-clock', pin: 0 } } };
  return doc;
}

export function latch(): CircuitDocument {
  const { doc, part, wire } = drawing('NAND latch');
  part('s', 'Input', 100, 128, 'S̅ (set)', 1, '0');
  part('r', 'Input', 100, 344, 'R̅ (reset)', 1, '1');
  part('q-gate', 'NAND', 344, 140, 'Q gate');
  part('nq-gate', 'NAND', 344, 332, 'Q̅ gate');
  part('q', 'Output', 600, 140, 'Q');
  part('nq', 'Output', 600, 332, 'Q̅');
  wire('s', 'q-gate');
  wire('r', 'nq-gate', 1);
  wire('q-gate', 'q');
  wire('nq-gate', 'nq');
  wire('q-gate', 'nq-gate', 0, 0, [
    point(472, 140), point(472, 208), point(244, 208), point(244, 320),
  ]);
  wire('nq-gate', 'q-gate', 1, 0, [
    point(444, 332), point(444, 268), point(212, 268), point(212, 152),
  ]);
  return doc;
}

export function adder(): CircuitDocument {
  const { doc, part, wire } = drawing('4-bit ripple-carry adder');
  part('a', 'Input', 80, 120, 'A', 4, '0011');
  part('b', 'Input', 80, 920, 'B', 4, '0101');
  part('a-bits', 'Splitter', 248, 120, 'A bits', 4);
  part('b-bits', 'Splitter', 248, 920, 'B bits', 4);
  part('cin', 'Input', 696, 40, 'Carry in', 1, '0');
  part('sum-bits', 'Joiner', 1512, 504, 'Sum bits', 4);
  part('sum', 'Output', 1680, 504, 'Sum', 4);
  part('cout', 'Output', 1512, 912, 'Carry out');
  wire('a', 'a-bits');
  wire('b', 'b-bits');
  wire('sum-bits', 'sum');

  for (let bit = 0; bit < 4; bit++) {
    const row = 184 + 224 * bit;
    const p = 'p' + bit, g = 'g' + bit, sum = 'sum' + bit, t = 't' + bit, c = 'c' + bit;
    part(p, 'XOR', 696, row - 48, 'A' + bit + ' ⊕ B' + bit);
    part(g, 'AND', 696, row + 48, 'A' + bit + ' · B' + bit);
    part(sum, 'XOR', 960, row - 48, 'Sum ' + bit);
    part(t, 'AND', 960, row + 48, 'Propagate ' + bit);
    part(c, 'OR', 1208, row + 56, 'Carry ' + (bit + 1));

    for (const [pin, bus, trackX, startY] of [
      [0, 'a-bits', 348 + bit * 22, 120],
      [1, 'b-bits', 448 + bit * 22, 920],
    ] as const) {
      const bitY = startY + (bit - 1.5) * 24;
      const offset = pin === 0 ? -12 : 12;
      wire(bus, p, pin, bit, [point(trackX, bitY), point(trackX, row - 48 + offset)]);
      wire(bus, g, pin, bit, [point(trackX, bitY), point(trackX, row + 48 + offset)]);
    }
    for (const [gate, y] of [[sum, row - 48], [t, row + 48]] as const) {
      wire(p, gate, 0, 0, [point(808, row - 48), point(808, y - 12)]);
      const carryTrack = bit === 0
        ? [point(872, 40)]
        : [point(1304, row - 168), point(1304, row - 96), point(872, row - 96)];
      wire(bit === 0 ? 'cin' : 'c' + (bit - 1), gate, 1, 0, [...carryTrack, point(872, y + 12)]);
    }
    wire(g, c, 1, 0, [point(784, row + 48), point(784, row + 96), point(1104, row + 96), point(1104, row + 68)]);
    wire(t, c, 0, 0, [point(1080, row + 48), point(1080, row + 44)]);
    const sumTrack = 1344 + bit * 24;
    wire(sum, 'sum-bits', bit, 0, [point(sumTrack, row - 48), point(sumTrack, 504 + (bit - 1.5) * 24)]);
  }
  wire('c3', 'cout');
  return doc;
}
