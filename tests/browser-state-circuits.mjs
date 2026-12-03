import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';
import gatedSr from '../gated-sr-latch.logic.json' with { type: 'json' };
import dLatch from '../examples/d-latch.logic.json' with { type: 'json' };
import dFlipFlop from '../examples/d-flip-flop.logic.json' with { type: 'json' };

await withBrowser(async (page, _version, origin) => {
  const { canvas, uploadCircuit } = workbench(page);
  await page.setViewportSize({ width: 2200, height: 1080 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  // Each case intentionally replaces the preceding circuit and its input edits.
  page.on('dialog', dialog => dialog.accept());
  const monitor = label => page.getByTitle('Inspect ' + label, { exact: true }).locator('code');
  const waitText = (locator, text) => locator.getByText(text, { exact: true }).waitFor();
  const setField = async (selector, value) => {
    const field = page.locator(selector);
    await field.fill(value);
    await field.press('Tab');
  };

  // Start at the editor's default zoom and place each gate from the palette.
  // All opens, edits, edges and readouts use the same controls as the user.
  async function build(design) {
    await page.locator('#new').click();
    await waitText(page.locator('#counts'), '0 components · 0 wires');
    for (const [i, node] of design.nodes.entries()) {
      await page.locator('[data-kind="' + node.kind + '"]').click();
      await canvas.click({ position: { x: node.x, y: node.y } });
      const count = i === 0 ? '1 component' : (i + 1) + ' components';
      await waitText(page.locator('#counts'), count + ' · 0 wires');
      await setField('#component-label', node.label);
      if (node.kind === 'Input') await setField('#component-value', node.value);
    }
    const connections = await page.evaluate(async doc => {
      const { pins } = await import('/web/canvas-geometry.ts');
      const byId = new Map(doc.nodes.map(node => [node.id, pins(node)]));
      function position(end, side) {
        const { x, y } = byId.get(end.node).find(pin => pin.side === side && pin.pin === end.pin);
        return { x, y };
      }
      return doc.wires.map(wire => [position(wire.from, 'out'), position(wire.to, 'in')]);
    }, design);
    await page.locator('[data-tool="wire"]').click();
    for (const [i, [from, to]] of connections.entries()) {
      await canvas.click({ position: from });
      await canvas.click({ position: to });
      const count = i === 0 ? '1 wire' : (i + 1) + ' wires';
      await waitText(page.locator('#counts'), design.nodes.length + ' components · ' + count);
    }
  }

  async function setInput(label, value) {
    await monitor(label).click();
    await setField('#component-value', value);
    await waitText(monitor(label), value);
  }
  async function step(level) {
    await page.locator('#step').click();
    await waitText(monitor('Clock'), level);
  }
  async function outputs(q, nq, action) {
    const actual = await Promise.all([monitor('Q').innerText(), monitor('Q̅').innerText(),
      page.locator('#engine-status').innerText()]);
    assert.deepEqual(actual, [q, nq, 'Engine ready'], action);
  }

  async function checkSr() {
    const top = 'S (Set)', bottom = 'R (Reset)';
    await outputs('X', 'X', 'SR power-up');
    await step('1'); await outputs('1', '0', 'upper S sets upper Q');
    await setInput(top, '0'); await outputs('1', '0', 'release S and retain Q');
    await step('0'); await setInput(bottom, '1'); await outputs('1', '0', 'clock low blocks R');
    await step('1'); await outputs('0', '1', 'lower R resets upper Q');
    await setInput(bottom, '0'); await outputs('0', '1', 'release R and retain Q');
    await setInput(top, '1'); await outputs('1', '0', 'set again without another edge');
  }
  async function checkData(levelSensitive) {
    const highPhase = levelSensitive ? ['0', '1'] : ['1', '0'];
    await outputs('X', 'X', 'power-up before first sample');
    await step('1'); await outputs('1', '0', 'first rising edge samples D=1');
    await setInput('D', '0'); await outputs(...highPhase, 'change D while clock is high');
    await step('0'); await outputs(...highPhase, 'falling edge retains Q');
    await setInput('D', '1'); await outputs(...highPhase, 'raise D while clock is low');
    await setInput('D', '0'); await outputs(...highPhase, 'lower D while clock is low');
    await step('1'); await outputs('0', '1', 'next rising edge samples D=0');
    await setInput('D', '1'); await outputs(...(levelSensitive ? ['1', '0'] : ['0', '1']), 'raise D while high');
    await step('0'); await step('1'); await outputs('1', '0', 'next rising edge samples D=1 again');
  }

  for (const [design, id, check] of [
    [gatedSr, 'gated-sr', checkSr],
    [dLatch, 'd-latch', () => checkData(true)],
    [dFlipFlop, 'd-flip-flop', () => checkData(false)],
  ]) {
    await build(design);
    await check();
    await page.goto(origin + '/?example=' + id);
    await waitText(page.locator('#project-title'), design.name);
    await waitText(page.locator('#engine-status'), 'Engine ready');
    await check();
    console.log(design.name + ': placed ' + design.nodes.length + ' components and wired ' +
      design.wires.length + ' connections. All monitor readings matched on the canvas build and the linked example.');
  }

  const buffered = structuredClone(gatedSr);
  const gates = buffered.nodes.filter(n => n.kind === 'NOR');
  for (const [i, gate] of gates.entries()) {
    const feedback = buffered.wires.find(w => w.from.node === gate.id && w.to.node === gates[1 - i].id);
    const buffer = { id: 'buf' + i, kind: 'Buffer', label: 'Return ' + i, width: 1, x: 720, y: i ? 552 : 252 };
    buffered.nodes.push(buffer);
    buffered.wires.push({ from: feedback.from, to: { node: buffer.id, pin: 0 }, points: [] });
    feedback.from = { node: buffer.id, pin: 0 };
    feedback.points = [];
  }
  await build(buffered);
  await step('1'); await outputs('1', '0', 'buffered latch sets Q');
  await setInput('R (Reset)', '1'); await outputs('0', '0', 'both NOR controls asserted');
  await step('0'); await outputs('X', 'X', 'simultaneous release through buffered feedback');
  await setInput('R (Reset)', '0'); await step('1'); await outputs('1', '0', 'set recovers the buffered latch');
  await setInput('S (Set)', '0'); await outputs('1', '0', 'buffered latch retains its recovered value');

  const shared = structuredClone(buffered);
  shared.name = 'Latch with a shared feedback wire';
  const buffer = shared.nodes.find(n => n.id === 'buf0');
  buffer.kind = 'Controlled Buffer';
  shared.nodes.push(
    { id: 'enable', kind: 'Input', value: '1', width: 1, label: 'Enable return', x: 480, y: 180 },
    { id: 'external', kind: 'Input', value: 'Z', width: 1, label: 'External driver', x: 720, y: 96 },
  );
  shared.wires.push(
    { from: { node: 'enable', pin: 0 }, to: { node: buffer.id, pin: 1 }, points: [] },
    { from: { node: 'external', pin: 0 }, to: { node: buffer.id, pin: 0, side: 'out' }, points: [] },
  );
  await uploadCircuit(shared, 'shared-latch.logic.json');
  await waitText(page.locator('#project-title'), shared.name);
  await step('1'); await outputs('1', '0', 'enabled return drives the shared wire');
  await setInput('R (Reset)', '1'); await outputs('0', '0', 'both controls asserted on the shared latch');
  await step('0'); await outputs('X', 'X', 'simultaneous release on the shared wire');
  await setInput('R (Reset)', '0'); await step('1'); await outputs('1', '0', 'shared latch recovers');

  const tied = structuredClone(gatedSr);
  tied.name = 'SR latch with tied gate inputs';
  const feedback = tied.wires.find(w => w.from.node === gates[0].id && w.to.node === gates[1].id);
  for (const [i, kind] of ['NAND', 'NOR'].entries()) {
    const id = 'inverter' + i;
    tied.nodes.push({ id, kind, label: kind, width: 1, x: 684 + i * 156, y: 240 });
    tied.wires.push(
      { from: feedback.from, to: { node: id, pin: 0 }, points: [] },
      { from: { node: id, pin: 0, side: 'in' }, to: { node: id, pin: 1 }, points: [] },
    );
    feedback.from = { node: id, pin: 0 };
  }
  feedback.points = [];
  await uploadCircuit(tied, 'tied-latch.logic.json');
  await waitText(page.locator('#project-title'), tied.name);
  await step('1'); await outputs('1', '0', 'set with tied feedback gates');
  await setInput('R (Reset)', '1'); await outputs('0', '0', 'both latch controls asserted');
  await step('0'); await outputs('X', 'X', 'release both controls through two tied inverters');
  await setInput('S (Set)', '0'); await step('1'); await outputs('0', '1', 'reset after release');
  await step('0'); await outputs('0', '1', 'hold after resetting');
});
