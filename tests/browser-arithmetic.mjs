import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';

const cases = [
  ['Adder', ['1101', '0110', '1'], ['0100', '1']],
  ['Subtractor', ['0011', '0101', '1'], ['1101', '1']],
  ['Multiplier', ['1101', '0110', '0011'], ['0001', '0101']],
  ['Divider', ['0101', '0110', '0010'], ['0110', '0001']],
  ['Negator', ['0011'], ['1101']],
  ['Comparator', ['1101', '0011'], ['1', '0', '0']],
  ['Shifter', ['1001', '01'], ['0010']],
  ['Absolute', ['1011'], ['0101']],
];

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({width: 1600, height: 1000});
  await page.goto(origin);
  page.on('dialog', dialog => dialog.accept());
  const text = (selector, value) => page.locator(selector).getByText(value, {exact: true}).waitFor();
  const field = name => page.getByLabel(name, {exact: true});
  const signals = results => Promise.all(results.map((value, i) => text('[data-signal="q' + i + '"]', value)));
  const palette = page.locator('.palette-group').filter({has: page.getByRole('heading', {name: 'Arithmetic', exact: true})});
  await text('#engine-status', 'Engine ready');
  assert.deepEqual(await palette.getByRole('button').allTextContents(), cases.map(([kind]) => kind));
  async function open(doc) {
    await page.locator('#file').setInputFiles({name: 'arithmetic.logic.json',
      mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc))});
    await text('#project-title', doc.name);
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function click(x, y) {
    const canvas = page.locator('#schematic');
    const position = await canvas.evaluate((surface, p) => {
      const pixel = surface.getContext('2d').getTransform().transformPoint(p);
      const box = surface.getBoundingClientRect();
      return {x: pixel.x * box.width / surface.width, y: pixel.y * box.height / surface.height};
    }, {x, y});
    await canvas.click({position});
  }
  for (const [kind, operands, expected] of cases) {
    const inputs = operands.map((value, i) => ({id: 'a' + i, kind: 'Input', label: 'Input ' + i,
      value, width: value.length, x: 96, y: 96 + 132 * i}));
    const outputs = expected.map((_, i) => ({id: 'q' + i, kind: 'Probe', label: 'Output ' + i,
      width: 1, x: 792, y: 96 + 132 * i}));
    const auxiliaryProbe = {id: 'cin', kind: 'Probe', label: 'Carry input', width: 1, x: 612, y: 12};
    const nodes = [...inputs, ...outputs];
    if (kind === 'Adder') nodes.push(auxiliaryProbe);
    await open({name: 'Test ' + kind, version: 1, nodes, wires: []});
    const part = {kind, x: 420, y: 132, width: 4};
    await palette.getByRole('button', {name: kind, exact: true}).click();
    await click(part.x, part.y);
    await text('#properties h3', kind);
    assert.equal(await field('Data Bits').inputValue(), '8');
    await field('Data Bits').fill('4');
    await field('Data Bits').press('Enter');
    let links = 0;
    async function connect(from, output, to, input, startSide = 'out') {
      await page.locator('[data-tool="wire"]').click();
      await click(...pinPosition(from, startSide, output));
      await click(...pinPosition(to, 'in', input));
      links++;
      await text('#counts', (nodes.length + 1) + ' components · ' + links + (links === 1 ? ' wire' : ' wires'));
    }
    for (const [i, source] of inputs.slice(0, 2).entries()) await connect(source, 0, part, i);
    for (const [i, sink] of outputs.entries()) await connect(part, i, sink, 0);
    if (kind === 'Adder') {
      await signals(['0011', '1']);
      await connect(part, 2, auxiliaryProbe, 0, 'in');
      await signals(['0011', '1']);
    }
    if (inputs[2]) await connect(inputs[2], 0, part, 2);
    await signals(expected);
    if (kind === 'Comparator' || kind === 'Shifter') {
      await page.locator('[data-tool="select"]').click();
      await click(part.x, part.y);
      const setting = field(kind === 'Comparator' ? 'Numeric Type' : 'Shift Type');
      const options = kind === 'Comparator' ? [['signed', ['0', '0', '1']]] :
        [['logical-right', ['0100']], ['arithmetic-right', ['1100']], ['rotate-right', ['1100']], ['rotate-left', ['0011']]];
      for (const [mode, result] of options) {
        await setting.selectOption(mode);
        await signals(result);
      }
      const [mode, result] = options.at(-1);
      const [previousMode, previousResult] = options.at(-2) ?? ['unsigned', expected];
      await page.locator('#undo').click();
      await signals(previousResult);
      assert.equal(await setting.inputValue(), previousMode);
      await page.locator('#redo').click();
      await signals(result);
      const saved = await save();
      const configured = saved.nodes.find(node => node.kind === kind);
      assert.equal(configured[kind === 'Comparator' ? 'numericType' : 'shiftType'], mode);
      assert.equal(saved.wires.length, links);
      await open({...saved, name: 'Reopened ' + kind});
      await signals(result);
    }
  }
  const a = 0xfedcba98765432100123456789abcdefn;
  const b = 0xdeadbeef01234567badc0ffee13579bdn;
  const carry = 0xfffffffffffffffffffffffffffffffbn;
  const divisor = 0xf13579bdf02468aceeca8642013579bdn;
  const bits = word => word.toString(2).padStart(128, '0');
  const part = (id, kind, x, y) => ({id, kind, label: id, width: 128, x, y});
  const input = (id, value, y) => ({...part(id, 'Input', 96, y), value: bits(value)});
  const wire = (source, output, target, input) => ({
    from: {node: source, pin: output}, to: {node: target, pin: input}, points: [],
  });
  const wide = {
    name: '128-bit multiply and divide', version: 1,
    nodes: [
      input('a', a, 96), input('b', b, 216), input('carry', carry, 336), input('divisor', divisor, 456),
      part('product', 'Multiplier', 360, 156), part('division', 'Divider', 600, 264),
      part('low', 'Probe', 600, 60), part('high', 'Probe', 600, 456),
      part('quotient', 'Probe', 840, 216), part('remainder', 'Probe', 840, 336),
    ],
    wires: [
      wire('a', 0, 'product', 0), wire('b', 0, 'product', 1), wire('carry', 0, 'product', 2),
      wire('product', 0, 'division', 0), wire('divisor', 0, 'division', 1), wire('product', 1, 'division', 2),
      wire('product', 0, 'low', 0), wire('product', 1, 'high', 0),
      wire('division', 0, 'quotient', 0), wire('division', 1, 'remainder', 0),
    ],
  };
  const product = a * b + carry;
  async function checkWideResults() {
    for (const [id, value] of Object.entries({
      low: BigInt.asUintN(128, product), high: product >> 128n,
      quotient: product / divisor, remainder: product % divisor,
    })) await text('[data-signal="' + id + '"]', bits(value));
  }
  await open(wide);
  await checkWideResults();
  const savedWide = await save();
  await open({name: 'Empty board', version: 1, nodes: [], wires: []});
  await open(savedWide);
  await checkWideResults();
  console.log('Arithmetic passed palette placement, live wiring, signed comparison, shift modes, history and file round trips, including a 256-bit product feeding a divider.');
});
