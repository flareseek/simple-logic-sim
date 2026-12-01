import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';
import latch from '../examples/d-latch.logic.json' with { type: 'json' };

const probe = { id: 'probe', kind: 'Output', label: 'Extra probe', width: 1, x: 516, y: 564 };
const legacy = { ...latch, nodes: [...latch.nodes, probe] };
const findProbe = doc => doc.nodes.find(n => n.id === probe.id);

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1800, height: 1080 });
  await page.goto(origin);
  const size = page.getByLabel('Size (%)', { exact: true });
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'latch.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator('#counts').getByText(doc.nodes.length + ' components · ' + doc.wires.length + ' wires',
      { exact: true }).waitFor();
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function screen(x, y) {
    return page.locator('#schematic').evaluate((canvas, point) => {
      const pixel = canvas.getContext('2d').getTransform().transformPoint(point);
      const bounds = canvas.getBoundingClientRect();
      return [bounds.left + pixel.x * bounds.width / canvas.width, bounds.top + pixel.y * bounds.height / canvas.height];
    }, { x, y });
  }
  const click = async (x, y) => page.mouse.click(...await screen(x, y));
  async function held() {
    await signal('clk', '0');
    await signal('q', '1');
    await signal('nq', '0');
    await page.locator('#edge-count').getByText('Edge 2', { exact: true }).waitFor();
  }

  await open(legacy);
  await page.getByTitle('Inspect Extra probe', { exact: true }).click();
  assert.equal(await size.count(), 1, 'a selected component exposes its size in the inspector');
  assert.equal(await size.getAttribute('id'), 'component-size');
  assert.equal(await size.inputValue(), '100', 'legacy components open at their original size');

  await page.locator('#step').click();
  await signal('q', '1');
  await page.locator('#step').click();
  await held();
  await click(96, 132); // Lower D while the clock is low. Q must keep its stored 1.
  await signal('d', '0');
  await page.getByTitle('Inspect Extra probe', { exact: true }).click();
  for (const percent of [150, 200]) {
    await size.fill(String(percent));
    await size.press('Enter');
    const edited = findProbe(await save());
    assert.deepEqual([edited.x, edited.y, edited.sizePercent], [probe.x, probe.y, percent],
      'an inspector edit keeps the center fixed and saves the requested size');
    await held();
  }
  await size.fill('200.5');
  await size.press('Enter');
  await page.locator('#toast.error').waitFor();
  assert.equal(await size.inputValue(), '200', 'an invalid percentage restores the last committed size');

  await tool('wire');
  await click(...pinPosition(latch.nodes.find(n => n.id === 'q-gate'), 'out'));
  await click(...pinPosition({ ...probe, sizePercent: 200 }, 'in'));
  await signal(probe.id, '1');
  await tool('select');
  await click(probe.x, probe.y);
  const start = await screen(probe.x + 104, probe.y - 58);
  const end = await screen(probe.x + 156, probe.y - 87);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 8 });
  await page.mouse.up();
  const saved = await save();
  const dragged = findProbe(saved);
  assert.ok(Math.abs(dragged.sizePercent - 250) <= 1, 'dragging the top-right corner enlarges the component');
  const scale = dragged.sizePercent / 100;
  assert.ok(Math.abs((dragged.x - 52 * scale) - (probe.x - 104)) <= 1, 'left edge stays anchored');
  assert.ok(Math.abs((dragged.y + 29 * scale) - (probe.y + 58)) <= 1, 'bottom edge stays anchored');
  assert.equal(await size.inputValue(), String(dragged.sizePercent));
  await held();
  await signal(probe.id, '1');

  await open(legacy);
  await signal(probe.id, 'X');
  await open(saved);
  await page.getByTitle('Inspect Extra probe', { exact: true }).click();
  assert.equal(await size.inputValue(), String(dragged.sizePercent));
  assert.deepEqual(await save(), saved, 'the resized center, scale, and connections survive a file round trip');
  await page.locator('#step').click();
  await signal(probe.id, '0'); // The saved D input is low and the reconnected probe follows Q.
  console.log('Component resizing passed inspector and canvas edits, scaled pin wiring, held state, and file round trips.');
});
