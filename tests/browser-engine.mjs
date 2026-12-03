import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  const result = await page.evaluate(async () => {
    const { openSimulator } = await import('/bench/worker-client.js');
    const { adder, latch } = await import('/web/examples.ts');
    const { checkAdder } = await import('/tests/browser-adder.mjs');
    const { checkBufferExamples } = await import('/tests/browser-buffer-cases.mjs');
    const sim = openSimulator();
    let values = Object.create(null), checks = 0;
    function equal(actual, expected, description) {
      if (actual !== expected) {
        throw new Error(description + ' expected ' + expected + ', got ' + actual);
      }
      checks++;
    }
    async function send(message, status = 'stable') {
      const reply = await sim.request(message);
      equal(reply.status, status, message.op + ' (' + (reply.error || '') + ')');
      if (message.op === 'load' || message.op === 'edit') values = Object.create(null);
      Object.assign(values, reply.changes);
      return reply;
    }
    const load = circuit => send({ op: 'load', circuit });
    const input = (node, value, status) => send({ op: 'input', node, value }, status);
    const pin = (id, expected) => equal(values[id]?.[0], expected, id);
    const node = (id, kind, width = 1, value) => ({ id, kind, width, value });
    const wire = (a, b, to = 0) => ({ from: { node: a, pin: 0 }, to: { node: b, pin: to } });
    const alphabet = '01X';
    // Literal ternary tables in A-major, B-minor order. Each character is one output bit.
    const tables = {
      AND: '00001X0XX', OR: '01X111X1X', NAND: '11110X1XX', NOR: '10X000X0X',
      XOR: '01X10XXXX', XNOR: '10X01XXXX', NOT: '111000XXX',
    };
    function gates(width, a, b) {
      const nodes = [node('a', 'Input', width, a), node('b', 'Input', width, b)];
      const wires = [];
      for (const kind of Object.keys(tables)) {
        nodes.push(node(kind, kind, width));
        wires.push(wire('a', kind));
        if (kind !== 'NOT') wires.push(wire('b', kind, 1));
      }
      return { nodes, wires };
    }
    function checkGates(a, b) {
      for (const [kind, table] of Object.entries(tables)) {
        const expected = [...a].map((bit, i) => table[alphabet.indexOf(bit) * 3 + alphabet.indexOf(b[i])]).join('');
        pin(kind, expected);
      }
    }
    try {
      const busId = '버스 "A"\\핀\n1', probeId = '__proto__';
      const mixed = '01XZ'.repeat(32);
      await load({ nodes: [node(busId, 'Input', 128, mixed), node(probeId, 'Probe', 128)],
        wires: [wire(busId, probeId)] });
      pin(busId, mixed); pin(probeId, mixed);
      const unchanged = await input(busId, mixed);
      equal(Object.keys(unchanged.changes).length, 0, 'unchanged bus has no deltas');
      await checkBufferExamples({
        load, input, pin, step: () => send({ op: 'step' }), edit: circuit => send({ op: 'edit', circuit }),
      });
      const { prepareDocument, terminalKey } = await import('/web/model.ts');
      const partBoard = (name, items, links, parts) => ({ name, version: 1, parts,
        nodes: items.map(n => ({ ...n, x: 0, y: 0, label: n.id })),
        wires: links.map(w => ({ ...w, points: [] })),
      });
      const jumper = partBoard('Wire', [node('A', 'Input', 4, '0000'), node('Y', 'Output', 4)], [wire('A', 'Y')]);
      const link = id => ({ ...node(id, 'Subcircuit'), partId: 'wire' });
      // A wire passing through a part can rejoin an externally driven net,
      // either directly or through a second shared junction.
      const buses = prepareDocument(partBoard('Bus links', [
        node('drive', 'Input', 4, 'Z101'), link('single'), node('q', 'Output', 4),
        node('source A', 'Input', 4, 'Z101'), node('source B', 'Input', 4, '10ZZ'), link('left'), link('right'),
      ], [
        wire('drive', 'single'), wire('single', 'single'), wire('single', 'q'),
        wire('source A', 'left'), wire('right', 'left'), wire('source B', 'right'), wire('left', 'right'),
      ], [{ id: 'wire', circuit: jumper }]));
      const checkBus = expected => {
        for (const id of ['left', 'right']) {
          const signal = buses.wireSources.get(terminalKey({ node: id, pin: 0 }, 'out'));
          equal(values[signal.node]?.[signal.pin], expected, id + ' port');
        }
      };
      await load(buses.circuit);
      pin('q', 'Z101');
      checkBus('1X01');
      await input('source B', 'ZZZZ');
      checkBus('Z101');
      const feedback = prepareDocument(partBoard('Gate feedback through a wire', [
        link('link'), node('enable', 'Input', 4, '0000'), node('gate', 'NAND', 4), node('bus', 'Output', 4),
      ], [wire('gate', 'link'), wire('link', 'link'), wire('link', 'gate'), wire('enable', 'gate', 1),
        wire('link', 'bus')], [{ id: 'wire', circuit: jumper }]));
      await load(feedback.circuit);
      pin('bus', '1111');
      const oscillation = await input('enable', '1111', 'oscillating');
      equal(oscillation.loopNodes.includes('gate'), true, 'active gate feedback through a jumper');
      await input('enable', '0000');
      pin('bus', '1111');
      await load(gates(1, '0', '0'));
      for (const a of alphabet) {
        await input('a', a);
        for (const b of alphabet) {
          await input('b', b);
          checkGates(a, b);
        }
      }
      for (const width of [32, 65, 128]) {
        const a = '1X010011'.repeat(16).slice(0, width), b = 'X0110010'.repeat(16).slice(0, width);
        await load(gates(width, a, b));
        checkGates(a, b);
        const msb = '1' + '0'.repeat(width - 1);
        await input('a', msb);
        pin('NOT', '0' + '1'.repeat(width - 1));
      }

      const circuit = adder();
      await load(circuit);
      await checkAdder(input, pin);

      const low = '00000000', high = '11111111';
      const latchNodes = [node('pad', 'Input', 8, high), node('zero', 'Input', 8, low),
        node('set', 'Input', 8, high), node('reset', 'AND', 8), node('q', 'NOR', 8), node('nq', 'NOR', 8)];
      const latchWires = [wire('zero', 'reset'), wire('pad', 'reset', 1), wire('reset', 'q'),
        wire('set', 'nq'), wire('nq', 'q', 1), wire('q', 'nq', 1)];
      const controllerLatch = { nodes: latchNodes, wires: latchWires };
      const liveInput = { node: 'pad', value: low };
      await send({ op: 'load', circuit: controllerLatch, liveInput });
      await input('set', low);
      pin('q', high);
      latchNodes[2].value = low;
      // Closing Q -> AND(Q, Pad) -> reset leaves the feedback path disabled
      // by the released controller, even though its saved input is all ones.
      latchWires[0] = wire('q', 'reset');
      for (const invalid of [{ node: 'missing', value: low }, { node: 'q', value: low }, { node: 'pad', value: '0' }]) {
        const reply = await sim.request({ op: 'edit', circuit: controllerLatch, liveInput: invalid });
        equal(reply.status, 'error', 'rejected invalid live controller input on edit');
      }
      const badDefault = { ...controllerLatch, nodes: [{ ...latchNodes[0], value: '?' }, ...latchNodes.slice(1)] };
      const rejectedEdit = await sim.request({ op: 'edit', circuit: badDefault, liveInput });
      equal(rejectedEdit.status, 'error', 'a live controller cannot mask an invalid saved value');
      await send({ op: 'edit', circuit: controllerLatch, liveInput });
      pin('pad', low); pin('q', high); pin('nq', low);

      for (const reverse of [false, true]) {
        const document = latch();
        if (reverse) document.nodes.reverse();
        await load(document);
        await input('r', '1'); await input('s', '0'); pin('q', '1'); pin('nq', '0');
        await input('s', '1'); pin('q', '1'); pin('nq', '0');
        const invalid = await sim.request({ op: 'load', circuit: {
          nodes: [node('bad', 'Clock', 2)], wires: [],
        } });
        equal(invalid.status, 'error', 'invalid load rejected');
        await input('r', '0'); pin('q', '0'); pin('nq', '1');
        await input('r', '1'); pin('q', '0'); pin('nq', '1');
        document.nodes.push(node('probe', 'Output'));
        document.wires.push(wire('q-gate', 'probe'));
        document.nodes.find(n => n.id === 's').value = '1';
        await send({ op: 'edit', circuit: document });
        pin('probe', '0'); pin('q', '0'); pin('nq', '1');
      }
      await load({
        nodes: [node('both', 'Input', 1, '0'), node('q', 'NAND'), node('nq', 'NAND')],
        wires: [wire('both', 'q'), wire('both', 'nq'), wire('q', 'nq', 1), wire('nq', 'q', 1)],
      });
      pin('q', '1'); pin('nq', '1');
      await input('both', '1'); pin('q', 'X'); pin('nq', 'X');
      // The same cross-coupled NAND pair has a disabled return on bit 0
      // and active toggle feedback on bit 1. Resolve each lane separately.
      await load({
        nodes: [node('both', 'Input', 2, '00'), node('disable', 'Input', 2, '01'),
          ...['q', 'nq'].map(id => ({ ...node(id, 'NAND', 2), inputCount: 3 })),
          node('r', 'OR', 2), node('s', 'OR', 2)],
        wires: [wire('both', 'q'), wire('both', 'nq'), wire('q', 'nq', 1), wire('nq', 'q', 1),
          wire('q', 'r'), wire('nq', 's'), wire('disable', 'r', 1), wire('disable', 's', 1),
          wire('r', 'q', 2), wire('s', 'nq', 2)],
      });
      await input('both', '01'); pin('q', '1X'); pin('nq', '1X');
      const mixedFeedback = await input('both', '11', 'oscillating');
      equal([...mixedFeedback.loopNodes].sort().join(','), 'nq,q,r,s', 'active high-bit feedback');
      equal(values.q[0][1], 'X', 'low bit during high-bit oscillation');
      await input('both', '00'); pin('q', '11'); pin('nq', '11');
      await load({
        nodes: [node('enable', 'Input', 1, '0'), node('q', 'NAND'), node('out', 'Output'), node('probe', 'Probe')],
        wires: [wire('enable', 'q'), wire('q', 'q', 1), wire('q', 'out'), wire('q', 'probe')],
      });
      pin('out', '1');
      const diagnostics = await input('enable', '1', 'oscillating');
      equal(diagnostics.loopNodes.includes('q'), true, 'oscillating gate');
      equal(diagnostics.loopNodes.includes('out'), false, 'downstream output outside loop');
      equal(diagnostics.loopNodes.includes('probe'), false, 'passive probe outside loop');
      pin('probe', values.q[0]);
      pin('out', values.q[0]);
      await input('enable', '0'); pin('out', '1'); pin('probe', '1');

      const clocks = { nodes: [node('c1', 'Clock'), node('c2', 'Clock'), node('both', 'XOR')],
        wires: [wire('c1', 'both'), wire('c2', 'both', 1)] };
      await load(clocks); pin('c1', '0');
      for (let edge = 1; edge <= 5; edge++) {
        await send({ op: 'step' });
        pin('c1', String(edge % 2)); pin('c2', String(edge % 2)); pin('both', '0');
      }
      await load(clocks); pin('c1', '0');

      // Re-arm a running circuit without replacing its state or losing the old
      // breakpoint if a proposed pin is invalid.
      const clockPin = { node: 'c1', pin: 0 };
      const targeted = await send({ op: 'fast', clockHz: 250 });
      equal(targeted.edgesAdvanced > 0 && targeted.edgesAdvanced <= 5, true, 'short Fast budget for a 250-cycle/s target');
      for (const invalid of [0, 1.5, null, 1_000_000_001]) {
        equal((await sim.request({ op: 'fast', clockHz: invalid })).status, 'error', 'invalid Fast clock ' + invalid);
      }
      // Fast can return the settled state in the same slice that advances the board.
      await load(clocks);
      const quiet = await send({ op: 'fast', clockHz: 10_000 });
      equal(Object.keys(quiet.changes).length, 0, 'quiet Fast defers dirty signals');
      const live = await send({ op: 'fast', clockHz: 10_000, liveSignals: true });
      const liveEdges = quiet.edgesAdvanced + live.edgesAdvanced;
      equal(live.changes.c1?.[0], String(liveEdges % 2), 'live Fast reports the exact settled clock');
      equal(live.changes.c1[0], '1', 'a fixed even batch can expose the opposite clock phase');
      const hidden = await send({ op: 'fast', clockHz: 250 });
      equal(Object.keys(hidden.changes).length, 0, 'disabling live display resumes quiet batches');
      equal((await send({ op: 'sync' })).changes.c1[0], String((liveEdges + hidden.edgesAdvanced) % 2),
        'Pause drains signals accumulated after disabling live display');

      // A raster frame on every rising edge makes regular Auto batches end high.
      // Single-edge batches at 25 Hz can also land on the displayed phase when a sample is due.
      for (const clockHz of [undefined, 25]) {
        const fast = { op: 'fast', clockHz, liveSignals: true };
        await send({ op: 'load', circuit: clocks, observers: {
          display: { pixel: clockPin, strobe: clockPin, frame: clockPin },
        } });
        const first = await send(fast);
        equal(first.changes.c1?.[0], '1', 'first live sample after a rising edge');
        const between = await send({ ...fast, liveSignals: false });
        let edges = first.edgesAdvanced + between.edgesAdvanced;
        let sampled;
        for (let i = 0; i < 2 && sampled === undefined; i++) {
          const result = await send(fast);
          edges += result.edgesAdvanced;
          sampled = result.changes.c1?.[0];
        }
        equal(sampled, '0', 'live clock exposes its falling phase at ' + (clockHz ?? 'Auto'));
        equal(sampled, String(edges % 2), 'sample agrees with the settled master clock');
      }
      await load(clocks);
      const bus = { address: clockPin, data: clockPin, rw: clockPin };
      await send({ op: 'observe', observers: { bus, breakpoint: { address: '1', rw: 'read' } } });
      const firstHit = await send({ op: 'fast' });
      equal(firstHit.edgesAdvanced, 1, 'stop on first matching access');
      equal(firstHit.stopReason, 'breakpoint', 'breakpoint visible to the worker client');
      const rejected = await sim.request({ op: 'observe', observers: { bus: { ...bus, data: { node: 'gone' } } } });
      equal(rejected.status, 'error', 'a missing probe rejects new observation settings');
      const secondHit = await send({ op: 'fast' });
      equal(secondHit.edgesAdvanced, 2, 'invalid settings keep armed breakpoint and clock phase');
      equal(secondHit.trace.at(-1).edge, 3, 'trace keeps cumulative edge count');
      await send({ op: 'observe', observers: {} });

      // An APU's strobe can be slower than the master clock and can also be driven by an input.
      await load({ nodes: [node('master', 'Clock'), node('strobe', 'Input', 1, '0'),
        node('mix', 'Input', 8, '10101010')], wires: [] });
      await send({ op: 'observe', observers: { audio: { sample: { node: 'mix' }, clock: { node: 'strobe' } } } });
      const timedStep = edges => send({ op: 'step', edges, sound: true });
      equal(String((await timedStep(2)).audio), '128,128', 'silence before the first strobe');
      await input('strobe', '1');
      await input('mix', '00000000');
      equal(String((await timedStep(3)).audio), '170,170,170', 'numeric Run holds the strobed mix for every clock edge');
      equal((await send({ op: 'step' })).audio, undefined, 'manual Step does not send playback data');
      equal((await send({ op: 'fast', sound: true })).audio, undefined, 'switching to Fast discards old strobe events');

      // The register samples the toggle flip-flop's previous Q on every rising edge.
      const toggleChain = {
        nodes: [node('clk', 'Clock'), node('one', 'Input', 1, '1'),
          { ...node('t', 'Flip-Flop'), flipFlopType: 't' }, node('reg', 'Register'), node('out', 'Output')],
        wires: [wire('one', 't'), wire('clk', 't', 1), wire('t', 'reg'), wire('clk', 'reg', 1), wire('reg', 'out')],
      };
      let largestBatch = 0;
      for (const total of [8, 31, 64]) {
        await load(toggleChain);
        for (let i = 0; i < total; i++) await send({ op: 'step' });
        const manual = structuredClone(values);
        await load(toggleChain);
        for (let remaining = total; remaining > 0;) {
          const reply = await send({ op: 'step', edges: remaining });
          equal(reply.edgeAdvanced, true, 'batch advanced the clock');
          equal(Number.isInteger(reply.edgesAdvanced) && reply.edgesAdvanced >= 1 && reply.edgesAdvanced <= remaining,
            true, 'a stable batch reports its completed edge count');
          largestBatch = Math.max(largestBatch, reply.edgesAdvanced);
          remaining -= reply.edgesAdvanced;
        }
        for (const id of Object.keys(manual))
          equal(values[id].join(','), manual[id].join(','), id + ' after ' + total + ' batched edges');
      }
      equal(largestBatch > 1, true, 'several edges of a small circuit share a single Worker response');
      for (const invalid of [0, -1, 1.5, 65, null]) {
        const reply = await sim.request({ op: 'step', edges: invalid });
        equal(reply.status, 'error', 'reject invalid batch size ' + invalid);
      }
      equal((await send({ op: 'step' })).edgesAdvanced, 1, 'manual step reports one edge');
      pin('clk', '1');

      // Stage two enables feedback only on the second rising edge (edge 3).
      await load({
        nodes: [node('clk', 'Clock'), node('one', 'Input', 1, '1'), node('first', 'Register'), node('second', 'Register'),
          node('loop', 'NAND'), node('probe', 'Probe')],
        wires: [wire('one', 'first'), wire('clk', 'first', 1), wire('first', 'second'), wire('clk', 'second', 1),
          wire('second', 'loop'), wire('loop', 'loop', 1), wire('first', 'probe')],
      });
      let advanced = 0, reply;
      do {
        reply = await sim.request({ op: 'step', edges: 64 });
        equal(reply.edgesAdvanced >= 1 && reply.edgesAdvanced <= 3 - advanced, true, 'stop at triggering edge');
        advanced += reply.edgesAdvanced;
        Object.assign(values, reply.changes);
      } while (reply.status === 'stable' && advanced < 3);
      equal(reply.status, 'oscillating', 'batch stops on feedback');
      equal(advanced, 3, 'oscillation starts on edge three');
      equal(reply.loopNodes.includes('loop'), true, 'oscillating gate in batch');
      pin('probe', '1'); pin('second', '1'); pin('clk', '1');
      const blocked = await send({ op: 'step', edges: 64 }, 'oscillating');
      equal(blocked.edgesAdvanced, 0, 'an already oscillating circuit advances zero edges');
      equal(blocked.edgeAdvanced, false, 'blocked clock is reported to legacy callers');

      // Chain two copies of the gate-level example. Both clocks rise together,
      // so the second stage must capture the first stage's previous Q.
      const { default: flipFlop } = await import('/examples/d-flip-flop.logic.json');
      const qDriver = flipFlop.wires.find(w => w.to.node === 'q').from.node;
      function secondSource(id) {
        if (id === 'clk') return 'clk';
        if (id === 'd') return qDriver;
        return 'second-' + id;
      }
      await load({
        nodes: [...flipFlop.nodes, ...flipFlop.nodes
          .filter(n => n.kind !== 'Input' && n.kind !== 'Clock')
          .map(n => ({ ...n, id: 'second-' + n.id }))],
        wires: [...flipFlop.wires, ...flipFlop.wires.map(({ from, to }) =>
          wire(secondSource(from.node), 'second-' + to.node, to.pin))],
      });
      let first = 'X', second = 'X';
      const complement = { '0': '1', '1': '0', X: 'X' };
      function checkRegister() {
        pin('q', first); pin('nq', complement[first]);
        pin('second-q', second); pin('second-nq', complement[second]);
      }
      checkRegister();
      for (const bit of '101100') {
        await input('d', bit); checkRegister();
        await send({ op: 'step' });
        [first, second] = [bit, first];
        checkRegister();
        await input('d', complement[bit]); checkRegister();
        await send({ op: 'step' }); checkRegister();
      }

      const chain = { nodes: [node('x', 'Input', 1, '0')], wires: [] };
      let previous = 'x';
      for (let i = 0; i < 8193; i++) {
        const id = 'n' + i;
        chain.nodes.push(node(id, 'NOT'));
        chain.wires.push(wire(previous, id));
        previous = id;
      }
      await load(chain); pin(previous, '1');
      await input('x', '1'); pin(previous, '0');
      chain.nodes[0] = node('x', 'Clock');
      await load(chain);
      const longBatch = await send({ op: 'step', edges: 64 });
      equal(longBatch.edgesAdvanced > 0 && longBatch.edgesAdvanced < 64, true,
        'an expensive batch yields a result at an edge boundary');
      pin('x', String(longBatch.edgesAdvanced % 2));
      pin(previous, String(1 - longBatch.edgesAdvanced % 2));
      return checks;
    } finally { sim.close(); }
  });
  console.log('Browser WASM/Worker passed ' + result + ' assertions, including all 512 adder inputs, 256 bus bytes, and buffered clock capture.');

  const el = selector => page.locator(selector);
  const textIs = (selector, text) => el(selector).getByText(text, {exact: true}).waitFor();
  page.setDefaultTimeout(5000);
  const wasmAsset = /\.wasm(?:\?.*)?$/;
  const startup = Promise.withResolvers();
  await page.context().route(wasmAsset, async route => {
    await startup.promise;
    await route.abort('connectionfailed');
  });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); window.editorWorker = this; }
    };
  });
  await page.goto(origin + '/?example=d-latch');
  try {
    await textIs('#project-title', 'D latch');
    assert(await el('#empty').isHidden(), 'A populated example must not offer to place the first component');
    const saved = await workbench(page).save();
    assert.equal(saved.name, 'D latch', 'Save exports the visible example while the engine is still loading');
    assert(saved.nodes.some(node => node.id === 'q'));
  } finally {
    startup.resolve();
  }
  await el('#toast.error').waitFor();
  await textIs('#engine-status', 'Engine unavailable');
  const savedExample = await workbench(page).save();
  assert.equal(savedExample.name, 'D latch', 'Save keeps the requested example when the engine cannot start');
  assert(savedExample.nodes.some(node => node.id === 'q'));
  assert(await el('#step').isDisabled());
  await page.context().unroute(wasmAsset);
  await page.getByRole('button', {name: 'Retry', exact: true}).click();
  await textIs('#project-title', 'D latch');
  await textIs('#engine-status', 'Engine ready');
  await el('#step').click();
  await textIs('[data-signal="q"]', '1');

  await el('[data-signal="d"]').click();
  await el('#component-value').fill('0');
  await el('#component-value').press('Enter');
  await textIs('[data-signal="d"]', '0');
  await el('#component-label').fill('Edited D');
  await el('#component-label').press('Enter');
  await page.getByTitle('Inspect Edited D').waitFor();
  await el('#run').click();
  await page.getByRole('button', {name: 'Pause', exact: true}).focus();
  await page.keyboard.down('Space');
  await page.evaluate(() => window.editorWorker.dispatchEvent(
    new ErrorEvent('error', {message: 'Worker stopped', cancelable: true})));
  await textIs('#engine-status', 'Engine unavailable');
  const failedWhilePausing = await page.evaluateHandle(() => window.editorWorker);
  await page.keyboard.up('Space');
  assert(await page.evaluate(stopped => window.editorWorker === stopped, failedWhilePausing),
    'releasing Pause after the Worker fails must leave restart to a fresh activation');
  assert(await el('#step').isDisabled());
  await page.getByRole('button', {name: 'Restart', exact: true}).click();
  await textIs('#engine-status', 'Engine ready');
  await textIs('#edge-count', 'Edge 0');
  await textIs('[data-signal="q"]', 'X');
  await textIs('[data-signal="d"]', '0');
  assert.equal(await el('#component-label').inputValue(), 'Edited D');
  await el('#undo').click();
  await page.getByTitle('Inspect D', {exact:true}).waitFor();
  await el('#undo').click();
  await textIs('[data-signal="d"]', '1');
  console.log('The editor recovered from an unavailable WASM asset and a stopped Worker, preserving circuit edits and history.');

  await page.context().route(wasmAsset, route => route.abort('connectionfailed'));
  await page.goto(origin + '/?example=adder');
  await textIs('#engine-status', 'Engine unavailable');
  await el('#file').setInputFiles('examples/d-latch.logic.json');
  await el('#file').setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('null') });
  await textIs('#toast', 'Unsupported circuit file version. Expected version 1.');
  await page.context().unroute(wasmAsset);
  await page.getByRole('button', {name: 'Retry', exact: true}).click();
  await textIs('#engine-status', 'Engine ready');
  assert.equal(await el('#project-title').textContent(), 'D latch', 'retry opens the last valid file chosen during startup');
  await el('#step').click();
  await textIs('[data-signal="q"]', '1');

  await page.setViewportSize({width: 1600, height: 940});
  await page.goto(origin + '/?example=rom-to-ram');
  await textIs('[data-signal="out"]', '00000000');
  await el('#step').click();
  await textIs('[data-signal="out"]', '00101010');
  await textIs('#edge-count', 'Edge 1');
  const board = el('#schematic');
  const rom = await board.evaluate(canvas => {
    const p = canvas.getContext('2d').getTransform().transformPoint({x: 336, y: 120});
    const box = canvas.getBoundingClientRect();
    return {x: p.x * box.width / canvas.width, y: p.y * box.height / canvas.height};
  });
  await board.click({position: rom});
  await el('#edit-memory').click();
  const dialog = el('#memory-dialog[open]');
  const words = dialog.locator('textarea');
  await words.fill('0: A5');
  await dialog.getByRole('button', {name: 'Apply', exact: true}).focus();
  await page.keyboard.down('Space');
  await page.evaluate(() => window.editorWorker.dispatchEvent(
    new ErrorEvent('error', {message: 'Worker stopped', cancelable: true})));
  await textIs('#engine-status', 'Engine unavailable');
  const stoppedWorker = await page.evaluateHandle(() => window.editorWorker);
  await page.keyboard.up('Space');
  assert(await page.evaluate(stopped => window.editorWorker === stopped, stoppedWorker),
    'releasing an Apply keypress after failure must not authorize a restart');
  const recover = dialog.getByRole('button', {name: 'Restart and apply', exact: true});
  assert.equal(await recover.count(), 1, 'can recover a stopped engine inside the memory dialog');
  await page.context().route(wasmAsset, route => route.abort('connectionfailed'));
  await recover.click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await words.inputValue(), '0: A5', 'failed restart preserves the draft');
  await page.context().unroute(wasmAsset);
  await recover.click();
  await dialog.waitFor({state: 'hidden'});
  await textIs('#engine-status', 'Engine ready');
  await textIs('#edge-count', 'Edge 0');
  await textIs('[data-signal="out"]', '00000000');
  await el('#step').click();
  await textIs('[data-signal="out"]', '10100101');
  await el('#undo').click();
  await el('#step').click();
  await el('#step').click();
  await textIs('[data-signal="out"]', '00101010');
});
