import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const data = { id: 'data', kind: 'Input', label: 'Data', width: 4, value: 'X0X1', x: 120, y: 240 };
const fill = { id: 'fill', kind: 'Input', label: 'Fill', width: 1, value: '0', x: 192, y: 96 };
const probe = { id: 'probe', kind: 'Probe', label: 'Extended bits', width: 1, x: 624, y: 240 };
const sink = { id: 'sink', kind: 'Output', label: 'Fixed output', width: 8, x: 624, y: 384 };
const fixture = { version: 1, name: 'Extending a bus', nodes: [data, fill, probe, sink], wires: [] };

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(origin);
  const palette = page.locator('.palette-group').filter({ has: page.getByRole('heading', { name: 'Wiring & bus tools' }) });
  const extenderButton = palette.getByRole('button', { name: 'Bit Extender', exact: true });
  await page.getByRole('button', { name: 'Splitter', exact: true }).waitFor();
  assert.equal(await extenderButton.count(), 1, 'the wiring and bus palette offers a Bit Extender');
  const inputBits = page.getByLabel('Input Bits', { exact: true });
  const outputBits = page.getByLabel('Output Bits', { exact: true });
  const mode = page.getByLabel('Extension Type', { exact: true });
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  const waitText = (selector, value) => page.locator(selector).getByText(value, { exact: true }).waitFor();
  const readProbe = value => waitText('[data-signal="probe"]', value);
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'extend.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await waitText('#project-title', doc.name);
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function click(x, y) {
    const canvas = page.locator('#schematic');
    const position = await canvas.evaluate((surface, point) => {
      const pixel = surface.getContext('2d').getTransform().transformPoint(point);
      const box = surface.getBoundingClientRect();
      return { x: pixel.x * box.width / surface.width, y: pixel.y * box.height / surface.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function edit(field, value) {
    await field.fill(value);
    await field.press('Enter');
  }
  async function wire(from, to, wireCount) {
    await tool('wire');
    await click(...from);
    await click(...to);
    await waitText('#counts', '5 components · ' + wireCount + (wireCount === 1 ? ' wire' : ' wires'));
  }
  async function inspect(node) {
    await tool('select');
    await click(node.x, node.y);
  }

  await open(fixture);
  await extenderButton.click();
  await click(384, 240);
  await waitText('#counts', '5 components · 0 wires');
  assert.deepEqual(await Promise.all([inputBits.inputValue(), outputBits.inputValue(), mode.inputValue()]),
    ['8', '16', 'sign'], 'a new Bit Extender defaults to sign-extending 8 bits to 16');
  await edit(inputBits, '4');
  await edit(outputBits, '8');
  const extender = (await save()).nodes.find(node => node.kind === 'Bit Extender');
  assert.ok(extender, 'the editor saves the placed Bit Extender');
  assert.deepEqual([extender.inputWidth, extender.width, extender.extensionType], [4, 8, 'sign']);
  await wire(pinPosition(data, 'out'), pinPosition(extender, 'in'), 1);
  await wire(pinPosition(extender, 'out'), pinPosition(probe, 'in'), 2);
  await readProbe('XXXXX0X1');

  await inspect(extender);
  await mode.selectOption('zero');
  await readProbe('0000X0X1');
  await mode.selectOption('one');
  await readProbe('1111X0X1');
  const modifier = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control');
  await mode.press(modifier + '+z');
  await readProbe('0000X0X1');
  assert.equal(await mode.inputValue(), 'zero');
  await mode.press(modifier + '+Shift+z');
  await readProbe('1111X0X1');
  await edit(outputBits, '2');
  await readProbe('X1');
  await edit(outputBits, '128');
  await readProbe('1'.repeat(124) + 'X0X1');
  await edit(outputBits, '8');
  await readProbe('1111X0X1');

  await mode.selectOption('input');
  await readProbe('XXXXX0X1');
  const controlled = (await save()).nodes.find(node => node.id === extender.id);
  const topPin = pinPosition(controlled, 'in', 1);
  assert.equal(topPin[0], extender.x);
  assert.ok(topPin[1] < extender.y, 'the external fill pin is above the body');
  await wire(pinPosition(fill, 'out'), topPin, 3);
  await readProbe('0000X0X1');
  await page.getByTitle('Inspect Fill', { exact: true }).click();
  await edit(page.locator('#component-value'), '1');
  await readProbe('1111X0X1');
  await wire(pinPosition(controlled, 'out'), pinPosition(sink, 'in'), 4);
  await waitText('[data-signal="sink"]', '1111X0X1');
  await inspect(extender);
  const saved = await save();
  for (const change of [
    () => edit(inputBits, '3'),
    () => edit(outputBits, '7'),
    () => mode.selectOption('sign'),
  ]) {
    await change();
    await page.locator('#toast.error').waitFor();
    assert.deepEqual(await save(), saved, 'an incompatible edit preserves the connected circuit');
    assert.deepEqual(await Promise.all([inputBits.inputValue(), outputBits.inputValue(), mode.inputValue()]),
      ['4', '8', 'input'], 'the inspector restores the last valid configuration');
  }

  await page.locator('#new').click();
  await waitText('#counts', '0 components · 0 wires');
  await open(saved);
  await readProbe('1111X0X1');
  await inspect(extender);
  assert.equal(await mode.inputValue(), 'input');
  assert.deepEqual(await save(), saved, 'extender settings and both input pins survive a file round trip');
  await page.getByTitle('Inspect Fill', { exact: true }).click();
  await edit(page.locator('#component-value'), 'X');
  await readProbe('XXXXX0X1');
  console.log('Bit Extender passed palette placement, mixed-bit modes, width changes, wiring, undo/redo and save/open.');
});
