import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const node = (id, kind, x, y, width = 1, props = {}) => ({ id, kind, label: id, width, x, y, ...props });
const address = node('Address', 'Input', 96, 120, 2, { value: '00' });
const clock = node('Clock', 'Clock', 96, 384);
const enable = node('Enable', 'Input', 96, 504, 1, { value: '1' });
const read = node('Read', 'Probe', 816, 216);
const documentWith = (name, nodes) => ({ version: 1, name, nodes, wires: [] });

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  await page.getByRole('button', { name: 'Bit Extender', exact: true }).waitFor();
  const memory = page.locator('.palette-group').filter({ has: page.getByRole('heading', { name: 'Memory', exact: true }) });
  assert.deepEqual(await memory.getByRole('button').allTextContents(), ['Flip-Flop', 'Register', 'RAM', 'ROM']);
  const field = name => page.getByLabel(name, { exact: true });
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const step = () => page.locator('#step').click();
  const canvas = page.locator('#schematic');
  let componentCount = 0, wireCount = 0;
  function counts() {
    return page.locator('#counts').getByText(componentCount + ' components · ' + wireCount +
      (wireCount === 1 ? ' wire' : ' wires'), { exact: true }).waitFor();
  }
  async function open(doc) {
    await page.locator('#file').setInputFiles({ name: 'memory.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
    componentCount = doc.nodes.length;
    wireCount = doc.wires.length;
    await page.locator('#project-title').getByText(doc.name, { exact: true }).waitFor();
    await counts();
  }
  async function save() {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await dl.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function click(x, y) {
    const position = await canvas.evaluate((c, p) => {
      const px = c.getContext('2d').getTransform().transformPoint(p), box = c.getBoundingClientRect();
      return { x: px.x * box.width / c.width, y: px.y * box.height / c.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function place(kind, x, y) {
    await memory.getByRole('button', { name: kind, exact: true }).click();
    await click(x, y);
    componentCount++;
    await counts();
    return { kind, label: kind, x, y, width: kind === 'Flip-Flop' ? 1 : 8 };
  }
  async function connect(source, sink, pin = 0, output = 0) {
    await page.locator('[data-tool="wire"]').click();
    await click(...pinPosition(source, 'out', output));
    await click(...pinPosition(sink, 'in', pin));
    wireCount++;
    await counts();
  }
  async function inspect(part) {
    await page.locator('[data-tool="select"]').click();
    await click(part.x, part.y);
    await page.locator('.selection-title h3').getByText(part.kind, { exact: true }).waitFor();
  }
  async function edit(label, value) {
    await field(label).fill(value);
    await field(label).press('Enter');
  }
  async function input(id, value) {
    await page.getByTitle('Inspect ' + id, { exact: true }).click();
    await edit('Input value', value);
    await signal(id, value);
  }
  async function image(part, text, invalid = false) {
    await inspect(part);
    await page.getByRole('button', { name: part.kind === 'RAM' ? 'Edit initial contents' : 'Edit contents', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('textarea').fill(text);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    if (invalid) {
      await dialog.getByRole('alert').waitFor();
      assert.equal(await dialog.locator('textarea').inputValue(), text);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    await dialog.waitFor({ state: 'hidden' });
  }

  await open(documentWith('Addressed memory', [address, clock, enable, read]));
  const rom = await place('ROM', 324, 120);
  await edit('Address Bits', '2');
  rom.addressBits = 2;
  const ram = await place('RAM', 576, 216);
  await edit('Address Bits', '2');
  ram.addressBits = 2;
  await image(rom, '0: 0X2A\n1: 0B11000011');
  await image(ram, '1: 0bc');
  await image(rom, '4: 01', true);
  await connect(address, rom);
  await connect(address, ram);
  await connect(rom, ram, 1);
  await connect(clock, ram, 2);
  await connect(enable, ram, 3);
  await connect(ram, read);
  await signal('Read', '00000000');
  await step();
  await signal('Read', '00101010');
  await image(rom, '0: 55\n1: C3');
  await signal('Read', '00101010');
  const inspectedWord = value => page.locator('#component-signal').getByText(value, { exact: true }).waitFor();
  await page.locator('#undo').click();
  await inspectedWord('00101010');
  await page.locator('#redo').click();
  await inspectedWord('01010101');
  await signal('Read', '00101010');
  await input('Address', '01');
  await signal('Read', '10111100');
  await input('Enable', '0');
  await step();
  await step();
  await signal('Read', '10111100');
  await input('Enable', '1');
  await step();
  await step();
  await signal('Read', '11000011');
  await input('Address', '0X');
  await signal('Read', 'XXXXXXXX');
  await input('Address', '00');
  await signal('Read', '00101010');
  const saved = await save();
  assert.deepEqual(saved.nodes.find(n => n.kind === 'ROM').contents, { '0': '01010101', '1': '11000011' });
  assert.deepEqual(saved.nodes.find(n => n.kind === 'RAM').contents, { '1': '10111100' });
  await open({ ...saved, name: 'Fresh memory' });
  await signal('Read', '00000000');
  await step();
  await signal('Read', '01010101');
  await input('Address', '01');
  await signal('Read', '10111100');

  const reset = node('Reset', 'Input', 96, 120, 1, { value: '0' });
  const q = node('Q', 'Probe', 816, 120);
  const nq = node('Qbar', 'Probe', 816, 336);
  const regOut = node('Captured', 'Probe', 816, 504);
  await save();
  await open(documentWith('Edge-triggered storage', [reset, clock, enable, q, nq, regOut]));
  const ff = await place('Flip-Flop', 336, 168);
  assert.equal(await field('Data Bits').isDisabled(), true);
  await field('Flip-Flop Type').selectOption('jk');
  ff.flipFlopType = 'jk';
  const reg = await place('Register', 564, 384);
  await edit('Data Bits', '1');
  reg.width = 1;
  await connect(enable, ff);
  await connect(enable, ff, 3);
  await connect(clock, ff, 1);
  await connect(reset, ff, 2);
  await connect(ff, q);
  await connect(ff, nq, 0, 1);
  await connect(ff, reg);
  await connect(clock, reg, 1);
  await connect(reg, regOut);
  await signal('Q', '0');
  await signal('Qbar', '1');
  await step();
  await signal('Q', '1');
  await signal('Captured', '0');
  await inspect(ff);
  await field('Flip-Flop Type').selectOption('d');
  await page.locator('#toast.error').waitFor();
  assert.equal(await field('Flip-Flop Type').inputValue(), 'jk');
  await step();
  await step();
  await signal('Q', '0');
  await signal('Captured', '1');
  await step();
  await step();
  await signal('Q', '1');
  await input('Reset', '1');
  await signal('Q', '0');
  await signal('Qbar', '1');

  const last = { ...address, width: 24, value: '1'.repeat(24) };
  await save();
  await open(documentWith('Wide sparse ROM', [last, read]));
  const wide = await place('ROM', 432, 168);
  await edit('Data Bits', '128');
  await edit('Address Bits', '24');
  Object.assign(wide, { width: 128, addressBits: 24 });
  await image(wide, 'FFFFFF: 8' + '0'.repeat(30) + 'F');
  await connect(last, wide);
  await connect(wide, read);
  const word = '1' + '0'.repeat(123) + '1111';
  await signal('Read', word);
  assert.deepEqual((await save()).nodes.find(n => n.kind === 'ROM').contents, { 16777215: word });

  await page.goto(origin + '/?example=rom-to-ram');
  await signal('out', '00000000');
  await step();
  await signal('out', '00101010');
  const wire = (from, to, pin = 0) => ({ from: { node: from, pin: 0 }, to: { node: to, pin }, points: [] });
  await open({
    ...documentWith('Undriven register enable', [
      clock, node('Data', 'Input', 96, 504, 1, { value: '1' }), node('Floating', 'Tunnel', 96, 216),
      node('Wired', 'Register', 432, 216), node('Unwired', 'Register', 432, 456),
      node('WiredQ', 'Probe', 816, 216), node('UnwiredQ', 'Probe', 816, 456),
    ]),
    wires: [
      wire('Clock', 'Wired', 1), wire('Clock', 'Unwired', 1), wire('Data', 'Wired'), wire('Data', 'Unwired'),
      wire('Floating', 'Wired', 2), wire('Wired', 'WiredQ'), wire('Unwired', 'UnwiredQ'),
    ],
  });
  await signal('WiredQ', '0');
  await signal('UnwiredQ', '0');
  await step();
  await signal('WiredQ', 'X');
  await signal('UnwiredQ', '1');

  await open({
    ...documentWith('Register pipeline with a bus clock', [
      clock, node('Data', 'Input', 96, 120, 8, {value: '10100101'}),
      node('Pack', 'Joiner', 300, 384, 2), node('Unpack', 'Splitter', 528, 384, 2),
      node('First', 'Register', 312, 120, 8), node('Second', 'Register', 552, 120, 8),
      node('Q1', 'Probe', 816, 120), node('Q2', 'Probe', 816, 384),
    ]),
    wires: [
      wire('Clock', 'Pack'), wire('Pack', 'Unpack'), wire('Clock', 'First', 1), wire('Unpack', 'Second', 1),
      wire('Data', 'First'), wire('First', 'Second'), wire('First', 'Q1'), wire('Second', 'Q2'),
    ],
  });
  await step();
  await signal('Q1', '10100101');
  assert.equal(await page.locator('[data-signal="Q2"]').textContent(), '00000000',
    'the clock bus delivers the same rising edge to both pipeline stages');
  await step();
  await step();
  await signal('Q2', '10100101');
  console.log('Memory palette passed canvas-wired JK and register edges, asynchronous clear, ROM programming, RAM writes, independent addresses, image validation and file round trips.');
});
