import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';
import latch from '../examples/d-latch.logic.json' with { type: 'json' };

const bus = {
  version: 1, name: 'Probe on a bus',
  nodes: [
    { id: 'source', kind: 'Input', label: 'Bus', width: 4, value: '10X1', x: 120, y: 120 },
    { id: 'sink', kind: 'Output', label: 'Result', width: 4, x: 552, y: 240 },
  ],
  wires: [{ from: { node: 'source', pin: 0 }, to: { node: 'sink', pin: 0 }, points: [{ x: 312, y: 240 }] }],
};

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  const canvas = page.locator('#schematic');
  const palette = page.locator('[data-kind="Probe"]');
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const textIs = (id, value) => page.locator('#' + id).getByText(value, { exact: true }).waitFor();
  async function click(x, y) {
    const position = await canvas.evaluate((c, p) => {
      const pixel = c.getContext('2d').getTransform().transformPoint(p);
      const box = c.getBoundingClientRect();
      return { x: pixel.x * box.width / c.width, y: pixel.y * box.height / c.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function place(x, y) {
    await palette.click();
    await click(x, y);
  }
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'probe.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await textIs('project-title', doc.name);
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function setInput(id, value) {
    await page.locator('[data-signal="' + id + '"]').click();
    const field = page.locator('#component-value');
    await field.fill(value);
    await field.press('Enter');
    await signal(id, value);
  }
  async function readoutPixels({ x, y }) {
    const clip = await canvas.evaluate((c, point) => {
      const transform = c.getContext('2d').getTransform();
      const center = transform.transformPoint(point);
      const box = c.getBoundingClientRect();
      const sx = box.width / c.width, sy = box.height / c.height;
      return {
        x: box.x + (center.x - 22 * transform.a) * sx, width: 44 * transform.a * sx,
        y: box.y + (center.y - 9 * transform.d) * sy, height: 18 * transform.d * sy,
      };
    }, { x, y });
    return page.screenshot({ clip });
  }

  await open(bus);
  await signal('sink', '10X1');
  assert.equal(await palette.count(), 1, 'the palette offers a Probe to place on a signal');
  await place(312, 192); // Tap the vertical leg of the existing manually routed bus.
  await textIs('counts', '3 components · 2 wires');
  const tapped = await save();
  const probe = tapped.nodes.find(node => node.kind === 'Probe');
  assert.equal(probe.width, 4, 'the Probe adopts the bus width');
  assert.deepEqual(tapped.wires.find(w => w.to.node === 'sink'), bus.wires[0]);
  assert.deepEqual(tapped.wires.find(w => w.to.node === probe.id).from, bus.wires[0].from);
  await signal(probe.id, '10X1');
  await page.locator('[data-signal="' + probe.id + '"]').click();
  const bits = page.getByLabel('Data Bits', { exact: true });
  assert.equal(await bits.inputValue(), '4');
  assert.equal(await bits.isEditable(), false, 'Data Bits is derived from the source');

  await page.locator('[data-signal="source"]').click();
  const before = await readoutPixels(probe);
  await setInput('source', '01X0');
  await signal('sink', '01X0');
  await signal(probe.id, '01X0');
  // Both words contain X and keep the same signal color. Only the digits
  // inside the Probe should change, independent of its outline and its wire.
  assert.notEqual(before.compare(await readoutPixels(probe)), 0, 'the schematic Probe redraws the bus digits');
  const saved = await save();
  await page.locator('#new').click();
  await textIs('counts', '0 components · 0 wires');
  await open(saved);
  await signal(probe.id, '01X0');
  assert.deepEqual(await save(), saved);
  await page.locator('[data-signal="' + probe.id + '"]').click();
  await page.locator('#delete-component').click();
  await textIs('counts', '2 components · 1 wire');
  assert.deepEqual((await save()).wires, bus.wires, 'deleting a Probe preserves the original net, including bends');
  await setInput('source', '1110');
  await signal('sink', '1110');

  // A Probe placed on empty grid can also be wired using its input pin.
  await place(504, 360);
  await textIs('counts', '3 components · 1 wire');
  const loose = (await save()).nodes.find(node => node.kind === 'Probe');
  await signal(loose.id, 'X');
  await page.locator('[data-tool="wire"]').click();
  await click(...pinPosition(bus.nodes[0], 'out'));
  await click(...pinPosition(loose, 'in'));
  await signal(loose.id, '1110');
  await signal('sink', '1110');

  await page.goto(origin + '/?example=d-latch');
  await signal('q', 'X');
  await page.locator('#step').click();
  await signal('q', '1');
  await page.locator('#step').click();
  await textIs('edge-count', 'Edge 2');
  await setInput('d', '0');
  await signal('q', '1'); // The latch is now holding a value different from D.
  await place(...pinPosition(latch.nodes.find(n => n.id === 'q-gate'), 'out'));
  await textIs('counts', '10 components · 12 wires');
  const held = (await save()).nodes.find(node => node.kind === 'Probe');
  await signal(held.id, '1');
  await signal('q', '1');
  await textIs('edge-count', 'Edge 2');
  await page.locator('#step').click();
  await signal(held.id, '0');
  await signal('q', '0');
  console.log('Probe passed live bus taps, manual wiring, save/reopen, removal, and latch retention.');
});
