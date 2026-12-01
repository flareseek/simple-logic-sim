import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const input = (id, value, x, y) => ({ id, kind: 'Input', label: id, value, width: value.length, x, y });
const supply = input('Supply', '1', 120, 120);
const ground = input('Ground', '0', 120, 456);
const control = input('Gate', '0', 120, 288);
const output = { id: 'q', kind: 'Probe', label: 'Q', width: 1, x: 696, y: 288 };
const base = { version: 1, name: 'Wiring a CMOS inverter', nodes: [supply, ground, control, output], wires: [] };

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  const palette = page.getByRole('button', { name: 'Transistor', exact: true });
  await page.getByRole('button', { name: 'Bit Extender', exact: true }).waitFor();
  assert.equal(await palette.count(), 1, 'the wiring palette offers a Transistor');
  const type = page.getByLabel('Type', { exact: true });
  const location = page.getByLabel('Gate Location', { exact: true });
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const reading = value => page.locator('#component-signal').getByText(value, { exact: true }).waitFor();
  const count = n => page.locator('#counts').getByText('6 components · ' + n + (n === 1 ? ' wire' : ' wires'), { exact: true }).waitFor();
  const canvas = page.locator('#schematic');
  async function click(x, y) {
    const position = await canvas.evaluate((c, point) => {
      const pixel = c.getContext('2d').getTransform().transformPoint(point);
      const box = c.getBoundingClientRect();
      return { x: pixel.x * box.width / c.width, y: pixel.y * box.height / c.height };
    }, { x, y });
    await canvas.click({ position });
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'switch.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator('#project-title').getByText(doc.name, { exact: true }).waitFor();
  }
  async function wire(from, to, n) {
    await page.locator('[data-tool="wire"]').click();
    await click(...from);
    await click(...to);
    await count(n);
  }
  async function setInput(id, value) {
    await page.locator('[data-signal="' + id + '"]').click();
    const field = page.getByLabel('Input value', { exact: true });
    await field.fill(value);
    await field.press('Enter');
    await signal(id, value);
  }
  async function inspect(node) {
    await page.locator('[data-tool="select"]').click();
    await click(node.x, node.y);
    await type.waitFor();
  }

  await open(base);
  await palette.click();
  await click(408, 120);
  assert.equal(await type.inputValue(), 'p');
  assert.equal(await location.inputValue(), 'top');
  await location.selectOption('bottom');
  await reading('Z');
  await palette.click();
  await click(408, 456);
  await count(0);
  await type.selectOption('n');
  const placed = (await save()).nodes.filter(n => n.kind === 'Transistor');
  const [p, n] = placed;
  assert.deepEqual([p.gateLocation, n.transistorType], ['bottom', 'n']);
  assert.equal(await page.locator('#properties .selection-title svg circle').count(), 0,
    'an N-type transistor has no inversion bubble in the inspector');
  await wire(pinPosition(supply, 'out'), pinPosition(p, 'in'), 1);
  await wire(pinPosition(ground, 'out'), pinPosition(n, 'in'), 2);
  await wire(pinPosition(control, 'out'), pinPosition(p, 'in', 1), 3);
  await wire(pinPosition(control, 'out'), pinPosition(n, 'in', 1), 4);
  await wire(pinPosition(p, 'out'), pinPosition(output, 'in'), 5);
  await signal('q', '1');
  await setInput('Gate', '1');
  await signal('q', 'Z');
  // Connect drain directly to drain. The probe remains on the original branch.
  await wire(pinPosition(n, 'out'), pinPosition(p, 'out'), 6);
  await signal('q', '0');
  await inspect(p);
  await reading('0');
  const saved = await save();
  assert.equal(saved.wires.at(-1).to.side, 'out');
  assert.equal(saved.nodes.length, 6, 'only the six visible components are saved');

  await setInput('Gate', '0');
  await signal('q', '1');
  await inspect(n);
  await reading('1');
  await type.selectOption('p');
  await signal('q', 'X');
  await reading('X');
  await page.locator('#undo').click();
  await signal('q', '1');
  assert.equal(await type.inputValue(), 'n');
  await page.locator('#redo').click();
  await signal('q', 'X');
  await setInput('Gate', '1');
  await signal('q', 'Z');
  await save();
  await page.locator('#new').click();
  await page.locator('#counts').getByText('0 components · 0 wires', { exact: true }).waitFor();
  await open(saved);
  await signal('q', '0');
  assert.deepEqual(await save(), saved);

  const high = '1Z0X'.repeat(32), low = 'Z10X'.repeat(32);
  const wide = { ...saved, name: '128-bit shared drains', nodes: saved.nodes.map(node => {
    if (node.id === 'Gate') return { ...node, value: '0' };
    if (node.id === 'Supply' || node.id === 'Ground') return { ...node, width: 128, value: node.id === 'Supply' ? high : low };
    if (node.kind === 'Transistor') return { ...node, width: 128, transistorType: 'p' };
    return node;
  }) };
  await open(wide);
  await signal('q', '110X'.repeat(32));
  await setInput('Gate', '1');
  await signal('q', 'Z'.repeat(128));
  await setInput('Gate', 'Z');
  await signal('q', 'X'.repeat(128));

  await page.goto(origin + '/?example=cmos-inverter');
  await signal('q', '1');
  await setInput('a', '1');
  await signal('q', '0');

  // An off transistor may be attached to a feedback wire while a latch holds a bit.
  const node = (id, kind, x, y) => ({ id, kind, label: id, width: 1, x, y });
  const pass = { ...node('pass', 'Transistor', 480, 264), transistorType: 'n' };
  const spare = { ...node('spare', 'Transistor', 480, 408), transistorType: 'n' };
  const wireTo = (from, to, pin = 0) => ({ from: { node: from, pin: 0 }, to: { node: to, pin }, points: [] });
  const latch = {
    version: 1, name: 'Joining a held feedback wire',
    nodes: [input('s', '1', 72, 96), input('r', '0', 72, 168), input('on', '1', 72, 264),
      input('off', '0', 72, 408), node('qgate', 'NOR', 288, 168), node('nq', 'NOR', 288, 96),
      pass, spare, node('read', 'Output', 720, 168)],
    wires: [wireTo('s', 'nq'), wireTo('r', 'qgate'), wireTo('nq', 'qgate', 1), wireTo('qgate', 'pass'),
      wireTo('on', 'pass', 1), wireTo('pass', 'nq', 1), wireTo('off', 'spare'), wireTo('off', 'spare', 1),
      wireTo('qgate', 'read')],
  };
  await save();
  await open(latch);
  await signal('read', '1');
  await setInput('s', '0');
  await signal('read', '1');
  await page.locator('[data-tool="wire"]').click();
  await click(...pinPosition(spare, 'out'));
  await click(...pinPosition(pass, 'out'));
  await page.locator('#counts').getByText('9 components · 10 wires', { exact: true }).waitFor();
  await signal('read', '1');
  await page.locator('#undo').click();
  await page.locator('#counts').getByText('9 components · 9 wires', { exact: true }).waitFor();
  await signal('read', '1');
  console.log('Transistors passed CMOS wiring, polarity, gate location, high impedance, contention, save/open, 128-bit buses, and shared-drain edits on a holding latch.');
});
