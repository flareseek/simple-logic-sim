import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const driver = { id: 'bus', kind: 'Input', label: 'Pixels', width: 4, value: '10X1', x: 96, y: 144 };
const split = { id: 'split', kind: 'Splitter', label: 'Bits', width: 4, x: 288, y: 144 };
const fixture = {
  version: 1, name: 'Pixel inputs', nodes: [driver, split],
  wires: [{ from: { node: driver.id, pin: 0 }, to: { node: split.id, pin: 0 }, points: [] }],
};
const centers = [[456, 132], [480, 132], [456, 156], [480, 156]];

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(origin);
  const canvas = page.locator('#schematic');
  const palette = page.locator('[data-kind="LED"]');
  const count = text => page.locator('#counts').getByText(text, { exact: true }).waitFor();
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'pixels.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator('#project-title').getByText(doc.name, { exact: true }).waitFor();
  }
  async function click(x, y) {
    const position = await canvas.evaluate((c, p) => {
      const pixel = c.getContext('2d').getTransform().transformPoint(p), box = c.getBoundingClientRect();
      return { x: pixel.x * box.width / c.width, y: pixel.y * box.height / c.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function save() {
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function colors() {
    return canvas.evaluate((c, centers) => {
      const ctx = c.getContext('2d'), transform = ctx.getTransform();
      return centers.map(([x, y]) => {
        // Sample the face away from its edge, contact and central unknown marker.
        const p = transform.transformPoint({ x: x + 4, y });
        return Array.from(ctx.getImageData(p.x, p.y, 1, 1).data).slice(0, 3);
      });
    }, centers);
  }
  async function setBus(value) {
    await page.getByTitle('Inspect Pixels', { exact: true }).click();
    const field = page.locator('#component-value');
    await field.fill(value);
    await field.press('Enter');
    await page.locator('[data-signal="bus"]').getByText(value, { exact: true }).waitFor();
  }

  assert.equal(await palette.count(), 1, 'the palette offers a single-pixel LED');
  await open(fixture);
  for (const [i, center] of centers.entries()) {
    await palette.click();
    await click(...center);
    await count((i + 3) + ' components · 1 wire');
  }
  const width = page.getByLabel('Data Bits', { exact: true });
  assert.equal(await width.inputValue(), '1');
  assert(await width.isDisabled());
  const reading = page.locator('#component-signal');
  await reading.getByText('X', { exact: true }).waitFor();
  const pixels = (await save()).nodes.filter(n => n.kind === 'LED');
  assert.deepEqual(pixels.map(n => [n.x, n.y]), centers, 'four separate LEDs fit a two-by-two grid');
  assert(pixels.every(n => n.width === 1));
  const [unknown] = await colors();
  await page.locator('[data-tool="wire"]').click();
  for (const [i, led] of pixels.entries()) {
    await click(...pinPosition(split, 'out', i));
    await click(...pinPosition(led, 'in'));
    await count('6 components · ' + (i + 2) + ' wires');
  }
  await page.locator('[data-tool="select"]').click();
  for (const [i, pixel] of pixels.entries()) {
    await click(...centers[i]);
    assert.equal(await page.locator('#component-label').inputValue(), pixel.label,
      'each closely spaced pixel can be selected at its center');
    await reading.getByText(driver.value.at(-1 - i), { exact: true }).waitFor();
  }
  const [on, x, off, secondOn] = await colors();
  assert.deepEqual(on, secondOn);
  assert.deepEqual(x, unknown, 'a driven X looks like a floating pixel');
  assert.notDeepEqual(unknown, off);
  assert.notDeepEqual(unknown, on);
  assert(on[1] > off[1] && on[1] > on[0], 'an on pixel is visibly brighter and green');
  for (let i = 0; i < pixels.length; i++) {
    const value = (1 << i).toString(2).padStart(4, '0');
    await setBus(value);
    assert.deepEqual(await colors(), pixels.map((_, j) => i === j ? on : off),
      'only the addressed pixel lights for ' + value);
  }
  const saved = await save();
  assert.deepEqual(saved.wires.slice(1).map(w => [w.from.node, w.from.pin, w.to.node, w.to.pin]),
    pixels.map((n, i) => [split.id, i, n.id, 0]));
  await open({ ...fixture, name: 'Fresh inputs' });
  await open(saved);
  assert.deepEqual(await colors(), [off, off, off, on], 'reopening restores the visible pixel pattern');
  await click(...centers[3]);
  await reading.getByText('1', { exact: true }).waitFor();
  console.log('LED passed dense 2×2 placement, independent live pixel values, X, and save/reopen.');
});
