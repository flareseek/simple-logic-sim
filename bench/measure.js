import { CircuitCanvas } from '../web/canvas';
import { topology } from '../web/model';
import { openSimulator } from './worker-client';

const depth = 8;
const measuredEdges = 8;
const warmupEdges = 2;
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const node = (id, kind, x, y) => ({ id, kind, x, y, width: 1, label: id });
const wire = (source, target) => ({ from: { node: source, pin: 0 }, to: { node: target, pin: 0 }, points: [] });

function active(bank, workload) {
  return workload === 'dense' || bank % 100 === 0;
}

function makeCircuit(gates, workload) {
  const nodes = [node('clock', 'Clock', 80, 80), { ...node('fixed', 'Input', 80, 320), value: '0' }];
  const wires = [];
  for (let i = 0; i < gates; i++) {
    const bank = Math.floor(i / depth);
    const id = 'g' + i, stage = i % depth;
    nodes.push(node(id, 'NOT', 280 + stage * 176, 80 + 80 * bank));
    const input = active(bank, workload) ? 'clock' : 'fixed';
    wires.push(wire(stage === 0 ? input : 'g' + (i - 1), id));
  }
  return { version: 1, name: workload + '-' + gates, nodes, wires };
}

function verify(values, gates, workload, clock) {
  let ones = 0;
  for (let i = 0; i < gates; i++) {
    const bank = Math.floor(i / depth);
    const source = active(bank, workload) ? clock : 0;
    const expected = source ^ ((i % depth + 1) % 2);
    if (values['g' + i]?.[0] !== String(expected)) {
      throw new Error('Incorrect signal in ' + workload + ' at gate ' + i + ', clock ' + clock);
    }
    ones += expected;
  }
  return ones;
}

export async function measure(gates, workload) {
  const noop = () => {};
  const view = new CircuitCanvas(document.querySelector('canvas'), {
    select: noop, place: noop, move: noop, connect: noop, toggle: noop, message: noop, zoom: noop, deleteWire: noop,
  });
  const sim = openSimulator();
  const values = Object.create(null);
  async function display(reply) {
    if (reply.status !== 'stable') throw new Error(reply.error || reply.status);
    Object.assign(values, reply.changes);
    view.setValues(values, reply.loopNodes);
    // At least one paint opportunity after updating the real 2D editor canvas.
    await frame();
    await frame();
    return performance.now();
  }
  try {
    const document = makeCircuit(gates, workload);
    const start = performance.now();
    view.setCircuit(document);
    const ready = await sim.request({ op: 'load', circuit: topology(document) });
    const preparationMs = await display(ready) - start;
    verify(values, gates, workload, 0);
    const samples = [];
    let finalOnes;
    for (let edge = 1; edge <= warmupEdges + measuredEdges; edge++) {
      const started = performance.now();
      const reply = await sim.request({ op: 'step' });
      const received = performance.now();
      const drawn = await display(reply);
      finalOnes = verify(values, gates, workload, edge % 2);
      const changingBanks = workload === 'dense' ? gates / depth : Math.ceil(gates / (depth * 100));
      if (reply.evaluated !== changingBanks * depth) throw new Error('Unexpected evaluation count: ' + reply.evaluated);
      if (edge > warmupEdges) samples.push({
        edge: edge - warmupEdges,
        evaluated: reply.evaluated,
        workerMs: reply.computeMs,
        replyToFrameMs: drawn - received,
        edgeToFrameMs: drawn - started,
      });
    }
    return { gates, workload, preparationMs, loadWorkerMs: ready.computeMs, finalOnes, samples };
  } finally { sim.close(); }
}
