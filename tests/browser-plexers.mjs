import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const node = (id, kind, x, y, width, props = {}) => ({ id, kind, label: id, x, y, width, ...props });
const a = node('A', 'Input', 96, 96, 8, { value: '00111010' });
const b = node('B', 'Input', 96, 216, 8, { value: '11010101' });
const select = node('Address', 'Input', 96, 384, 2, { value: '01' });
const group = node('Group', 'Probe', 960, 120, 1);
const active = node('Active', 'Probe', 960, 384, 1);
const fixture = { version: 1, name: 'Plexer routing', nodes: [a, b, select, group, active], wires: [] };

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto(origin);
  const byText = (selector, text) => page.locator(selector).getByText(text, { exact: true }).waitFor();
  const field = name => page.getByLabel(name, { exact: true });
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  const signal = (id, expected) => byText('[data-signal="' + id + '"]', expected);
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'plexers.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await byText('#project-title', doc.name);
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
  async function edit(name, value) {
    await field(name).fill(String(value));
    await field(name).press('Enter');
  }
  async function place(kind, x, y) {
    await palette.getByRole('button', { name: kind, exact: true }).click();
    await click(x, y);
    await byText('#properties h3', kind);
  }
  let wireCount = 0;
  async function connect(from, output, to, input) {
    await tool('wire');
    await click(...pinPosition(from, 'out', output));
    await click(...pinPosition(to, 'in', input));
    wireCount++;
    await byText('#counts', '9 components · ' + wireCount + (wireCount === 1 ? ' wire' : ' wires'));
  }

  await open(fixture);
  const palette = page.locator('.palette-group').filter({ has: page.getByRole('heading', { name: 'Plexers', exact: true }) });
  assert.deepEqual(await palette.getByRole('button').allTextContents(),
    ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector'], 'all four plexers are available to place');
  await page.locator('#search').fill('demux');
  assert.deepEqual(await palette.getByRole('button').allTextContents(), ['Demultiplexer']);
  await page.setViewportSize({ width: 750, height: 900 });
  await page.evaluate(() => document.fonts.ready);
  assert(await palette.locator('button').evaluate(button => {
    const tile = button.getBoundingClientRect(), label = button.querySelector('span').getBoundingClientRect();
    return label.left > tile.left && label.right < tile.right;
  }), 'the full Demultiplexer label fits the narrow component library');
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.locator('#search').fill('');
  await page.locator('#fit').click();

  await place('Multiplexer', 336, 132);
  await edit('Data Bits', 8);
  await edit('Select Bits', 2);
  await place('Demultiplexer', 540, 132);
  await edit('Data Bits', 8);
  await edit('Select Bits', 2);
  await place('Decoder', 336, 372);
  assert(await field('Data Bits').isDisabled(), 'decoder outputs are each one bit');
  await edit('Select Bits', 2);
  await place('Bit Selector', 744, 120);
  assert.equal(await field('Data Bits').inputValue(), '8');
  await edit('Output Bits', 3);
  await page.locator('#undo').click();
  await page.waitForFunction(() => document.querySelector('#component-output-bits')?.value === '1');
  await page.locator('#redo').click();
  await page.waitForFunction(() => document.querySelector('#component-output-bits')?.value === '3');

  const placed = (await save()).nodes;
  const [mux, demux, decoder, selector] = ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector']
    .map(kind => placed.find(part => part.kind === kind));
  assert.deepEqual([mux.selectBits, demux.selectBits, decoder.selectBits, selector.outputBits], [2, 2, 2, 3]);
  await connect(a, 0, mux, 0);
  await connect(b, 0, mux, 1);
  await connect(select, 0, mux, 4);
  await connect(mux, 0, demux, 0);
  await connect(select, 0, demux, 1);
  await connect(demux, 1, selector, 0);
  await connect(select, 0, selector, 1);
  await connect(selector, 0, group, 0);
  await connect(select, 0, decoder, 0);
  await connect(decoder, 1, active, 0);
  await signal('Group', '010');
  await signal('Active', '1');
  await tool('select');
  await click(mux.x, mux.y);
  await edit('Select Bits', 1);
  await page.locator('#toast.error').waitFor();
  assert.equal(await field('Select Bits').inputValue(), '2', 'an incompatible wired select keeps its original width');
  const saved = await save();
  await open({ ...saved, name: 'Reopened plexers' });
  await signal('Group', '010');
  await signal('Active', '1');
  await page.getByTitle('Inspect Address', { exact: true }).click();
  await edit('Input value', '00');
  await signal('Group', '000');
  await signal('Active', '0');
  console.log('Plexers passed palette placement, live canvas wiring, group selection, decoder outputs, property history and save/open.');
});
