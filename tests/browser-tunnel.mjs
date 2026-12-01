import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';
import latch from '../examples/d-latch.logic.json' with { type: 'json' };

const source = { id: 'a', kind: 'Input', width: 4, label: 'A', value: '10X1', x: 120, y: 120 };
const output = { id: 'q', kind: 'Output', width: 4, label: 'Q', x: 624, y: 288 };
const bus = { version: 1, name: 'Tunnel bus', nodes: [source, output], wires: [] };

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(origin);
  const canvas = page.locator('#schematic');
  const palette = page.locator('[data-kind="Tunnel"]');
  const label = page.locator('#component-label');
  const waitText = (selector, text) => page.locator(selector).getByText(text, { exact: true }).waitFor();
  const signal = (id, value) => waitText('[data-signal="' + id + '"]', value);
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  async function click(x, y) {
    const position = await canvas.evaluate((c, p) => {
      const px = c.getContext('2d').getTransform().transformPoint(p), box = c.getBoundingClientRect();
      return { x: px.x * box.width / c.width, y: px.y * box.height / c.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function edit(field, value) {
    await field.fill(value);
    await field.press('Enter');
  }
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'tunnel.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await waitText('#project-title', doc.name);
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function placeTunnel(x, y, count) {
    await palette.click();
    await click(x, y);
    await waitText('#counts', count + ' components · 0 wires');
    assert.equal(await label.inputValue(), '', 'new tunnel names start empty');
    await edit(page.getByLabel('Data Bits', { exact: true }), '4');
  }
  async function rename(node, name) {
    await tool('select');
    await click(node.x, node.y);
    await edit(label, name);
  }
  async function pinColor(node) {
    const [x, y] = pinPosition(node, 'out');
    return canvas.evaluate((c, p) => {
      const ctx = c.getContext('2d'), pixel = ctx.getTransform().transformPoint(p);
      return Array.from(ctx.getImageData(pixel.x, pixel.y, 1, 1).data);
    }, { x, y });
  }
  assert.equal(await palette.count(), 1, 'the component palette offers a Tunnel');
  await open(bus);
  await placeTunnel(336, 120, 3);
  await placeTunnel(360, 288, 4);
  const [sender, receiver] = (await save()).nodes.filter(node => node.kind === 'Tunnel');
  for (const node of [sender, receiver]) {
    assert.equal(node.width, 4);
    assert.deepEqual(pinPosition(node, 'in'), pinPosition(node, 'out'), 'one physical pin works in either direction');
  }
  await tool('wire');
  // Start both wires at the bidirectional terminal. One must become its sink, the other its source.
  await click(...pinPosition(sender, 'in'));
  await click(...pinPosition(source, 'out'));
  await waitText('#counts', '4 components · 1 wire');
  await click(...pinPosition(receiver, 'out'));
  await click(...pinPosition(output, 'in'));
  await waitText('#counts', '4 components · 2 wires');
  await page.locator('#undo').click();
  await waitText('#counts', '4 components · 1 wire');
  await page.locator('#undo').click();
  await waitText('#counts', '4 components · 0 wires');
  // Draw the same two connections again, this time ending both wires at a tunnel.
  await tool('wire');
  await click(...pinPosition(source, 'out'));
  await click(...pinPosition(sender, 'in'));
  await waitText('#counts', '4 components · 1 wire');
  await click(...pinPosition(output, 'in'));
  await click(...pinPosition(receiver, 'out'));
  await waitText('#counts', '4 components · 2 wires');
  await signal('q', 'ZZZZ');
  await rename(sender, 'DATA');
  await rename(receiver, 'DATA');
  await signal('q', '10X1');
  await page.getByTitle('Inspect A', { exact: true }).click();
  await edit(page.locator('#component-value'), '0110');
  await signal('q', '0110');
  assert.deepEqual(await pinColor({ ...receiver, label: 'DATA' }), await pinColor(source),
    'the remote tunnel pin displays the driver’s signal color');

  await rename(receiver, 'data');
  await signal('q', 'ZZZZ');
  assert.notDeepEqual(await pinColor({ ...receiver, label: 'data' }), await pinColor(source),
    'an undriven tunnel visibly returns to high impedance');
  await page.locator('#undo').click();
  await signal('q', '0110');
  await page.locator('#redo').click();
  await signal('q', 'ZZZZ');
  await page.locator('#undo').click();
  await signal('q', '0110');
  const saved = await save();
  assert.deepEqual(saved.wires.map(wire => [wire.from.node, wire.to.node]), [
    [source.id, sender.id], [receiver.id, output.id],
  ], 'the file stores just the two visible wires');
  await open(bus);
  await signal('q', 'XXXX');
  await open(saved);
  await signal('q', '0110');
  assert.deepEqual(await save(), saved);

  const remote = { ...receiver, id: 'remote', label: 'TRUNK', x: 360, y: 432 };
  const probe = { ...output, kind: 'Probe', id: 'read', label: 'Remote bus', y: 432 };
  const trunk = { from: { node: source.id, pin: 0 }, to: { node: output.id, pin: 0 }, points: [{ x: 312, y: 288 }] };
  const tappedBus = { ...bus, name: 'Tunnel on a bus wire', nodes: [...bus.nodes, remote, probe],
    wires: [trunk, { from: { node: remote.id, pin: 0 }, to: { node: probe.id, pin: 0 }, points: [] }] };
  await open(tappedBus);
  await signal('read', 'ZZZZ');
  await palette.click();
  await click(312, 192);
  await waitText('#counts', '5 components · 3 wires');
  assert.equal(await page.getByLabel('Data Bits', { exact: true }).inputValue(), '4', 'a tap adopts the bus width');
  await edit(label, 'TRUNK');
  await signal('read', '10X1');
  await signal('q', '10X1');
  const tapped = await save();
  assert.deepEqual(tapped.wires.slice(0, 2), tappedBus.wires, 'tapping the wire preserves its original bends');
  assert.deepEqual(tapped.wires[2].from, trunk.from);
  await page.locator('#undo').click();
  await signal('read', 'ZZZZ');
  await page.locator('#undo').click();
  await waitText('#counts', '4 components · 2 wires');
  assert.deepEqual(await save(), tappedBus, 'undoing a tap restores the bus');
  await palette.click();
  await click(...pinPosition(source, 'out'));
  await waitText('#counts', '5 components · 3 wires');
  await edit(label, 'TRUNK');
  await signal('read', '10X1');
  await save();

  // Replace a cross-coupled NAND feedback wire with a pair of named tunnels.
  const feedback = latch.wires.find(w => w.from.node === 'q-gate' && w.to.node === 'nq-gate');
  const sendQ = { id: 'send-q', kind: 'Tunnel', label: 'Q feedback', width: 1, x: 972, y: 96 };
  const recvQ = { ...sendQ, id: 'recv-q', x: 480, y: 480 };
  await open({ ...latch, name: 'Tunneled D latch', nodes: [...latch.nodes, sendQ, recvQ],
    wires: [...latch.wires.filter(w => w !== feedback),
      { from: feedback.from, to: { node: sendQ.id, pin: 0 }, points: [] },
      { from: { node: recvQ.id, pin: 0 }, to: feedback.to, points: [] }],
  });
  await signal('q', 'X');
  await page.locator('#step').click();
  await signal('q', '1');
  await page.locator('#step').click();
  await signal('clk', '0');
  await page.getByTitle('Inspect D', { exact: true }).click();
  await edit(page.locator('#component-value'), '0');
  await signal('d', '0');
  await signal('q', '1');
  await signal('nq', '0');
  await page.locator('#step').click();
  await signal('q', '0');
  await signal('nq', '1');
  console.log('Tunnel passed bidirectional wiring, wire and pin taps, live bus signals, label edits, undo/redo, save/reopen and latch feedback.');
});
