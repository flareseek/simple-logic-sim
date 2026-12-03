import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(4000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { click, save, uploadCircuit } = workbench(page);
  const node = (id, kind, x, y, width, extra = {}) => ({ id, kind, x, y, width, label: id, ...extra });
  const wire = (from, to, output = 0, input = 0) => ({ from: { node: from, pin: output }, to: { node: to, pin: input }, points: [] });
  const fixture = { version: 1, name: 'Cartridge socket', nodes: [
    node('CPU', 'Input', 96, 120, 15, { value: '100000000000000' }),
    node('PPU', 'Input', 96, 288, 13, { value: '1111111111111' }),
    node('Program', 'ROM', 324, 120, 8, { addressBits: 15 }),
    node('Patterns', 'ROM', 324, 288, 8, { addressBits: 13 }),
    node('PRG data', 'Probe', 564, 120, 8), node('CHR data', 'Probe', 564, 288, 8),
  ], wires: [wire('CPU','Program'), wire('PPU','Patterns'), wire('Program','PRG data'), wire('Patterns','CHR data')] };
  await page.goto(origin);
  await uploadCircuit(fixture, 'socket.logic.json');
  await page.locator('#project-title').getByText(fixture.name).waitFor();
  const signal = (id, word) => page.locator(`[data-signal="${id}"]`).getByText(word, { exact: true }).waitFor();
  const dialog = page.getByRole('dialog', { name: 'Import ROM image' });
  const importButton = dialog.getByRole('button', { name: 'Import', exact: true });
  const file = (name, buffer) => dialog.getByLabel('Image file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  async function begin() {
    await click(324, 120);
    await page.getByRole('button', { name: 'Import ROM image' }).click();
    await dialog.waitFor();
  }

  const nes = Buffer.alloc(16 + 512 + 16384 + 8192);
  nes.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 5]);
  nes.fill(0xee, 16, 528);
  for (let i = 528; i < nes.length; i++) nes[i] = (i * 17) & 255;
  nes[528] = 0x42;
  nes[nes.length - 1] = 0x8f;
  await page.locator('#step').click();
  await page.locator('#edge-count').getByText('Edge 1', { exact: true }).waitFor();
  await begin();
  await file('fixture.nes', nes);
  await dialog.getByText(/vertical nametable mirroring/i).waitFor();
  const reset = dialog.getByLabel('Reset and pause at Edge 0');
  assert(await reset.isVisible() && !await reset.isChecked(), 'a memory fixture offers a reset on request');
  await dialog.getByLabel('PRG ROM').selectOption(JSON.stringify(['Program']));
  await dialog.getByLabel('CHR ROM').selectOption(JSON.stringify(['Program']));
  await importButton.click();
  await dialog.getByRole('alert').getByText(/different/i).waitFor();
  await signal('PRG data', '00000000');
  await signal('CHR data', '00000000');
  await dialog.getByLabel('CHR ROM').selectOption(JSON.stringify(['Patterns']));
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1', 'programming a memory test fixture keeps its clock state');
  await signal('PRG data', '01000010');
  await signal('CHR data', '10001111');
  await page.locator('#undo').click();
  await signal('PRG data', '00000000');
  await signal('CHR data', '00000000');
  await page.locator('#redo').click();
  await signal('PRG data', '01000010');
  await signal('CHR data', '10001111');
  const saved = await save();
  assert.deepEqual(saved.wires, fixture.wires);
  await begin();
  await file('fixture.nes', nes);
  await dialog.getByLabel('CHR ROM').selectOption(JSON.stringify(['Patterns']));
  await reset.check();
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 0', 'the CPU can boot before any Runtime I/O is configured');
  await save();

  // A console can have its controller wired and its boot register running before it has a display.
  const consoleBoard = { ...saved, name: 'Console awaiting display',
    nodes: [...saved.nodes, node('Pad', 'Input', 96, 384, 8, { value: '00000000' }),
      node('CLK', 'Clock', 96, 504, 1), node('Boot', 'Register', 324, 504, 8),
      node('Boot byte', 'Probe', 564, 504, 8)],
    wires: [...saved.wires, wire('Program', 'Boot'), wire('CLK', 'Boot', 0, 1), wire('Boot', 'Boot byte')],
    runtime: { controller: 'Pad' },
  };
  await uploadCircuit(consoleBoard, 'awaiting-display.logic.json');
  await page.locator('#project-title').getByText(consoleBoard.name).waitFor();
  for (const restart of [true, false]) {
    await page.locator('#step').click();
    await signal('Boot byte', '01000010');
    await begin();
    await file('fixture.nes', nes);
    await dialog.getByLabel('CHR ROM').selectOption(JSON.stringify(['Patterns']));
    if (!restart) {
      assert(await reset.isChecked(), 'a new cartridge import defaults to a fresh boot');
      await reset.uncheck();
      const replacement = Buffer.from(nes);
      replacement[528] = 0x19;
      replacement[replacement.length - 1] = 0x67;
      await file('broken.nes', replacement.subarray(0, 16));
      await dialog.getByRole('alert').getByText(/truncated/i).waitFor();
      assert(await importButton.isDisabled());
      await file('replacement.nes', replacement);
      await dialog.getByText(/vertical nametable mirroring/i).waitFor();
      assert.equal(await reset.isChecked(), false, 'choosing a different file keeps the requested live import');
      assert.equal(await dialog.getByLabel('PRG ROM').inputValue(), JSON.stringify(['Program']));
      assert.equal(await dialog.getByLabel('CHR ROM').inputValue(), JSON.stringify(['Patterns']),
        'a replacement cartridge with the same CHR type uses the selected socket');
    }
    await importButton.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#edge-count').textContent(), restart ? 'Edge 0' : 'Edge 1',
      'cartridge insertion honors the reset selection before a display is connected');
    await signal('Boot byte', restart ? '00000000' : '01000010');
    if (!restart) {
      await signal('PRG data', '00011001');
      await signal('CHR data', '01100111');
    }
  }
  await save();

  const strobe = { node: 'Pixel clock', pin: 0 };
  await uploadCircuit({ ...saved, name: 'Restored socket',
    nodes: [...saved.nodes, node(strobe.node, 'Clock', 96, 420, 1)],
    runtime: { display: { pixel: { node: 'Program', pin: 0 }, strobe, frame: strobe } },
  }, 'restored.logic.json');
  await page.locator('#project-title').getByText('Restored socket').waitFor();
  await signal('PRG data', '01000010');
  await signal('CHR data', '10001111');

  await page.locator('#step').click();
  await page.locator('#edge-count').getByText('Edge 1', { exact: true }).waitFor();
  await begin();
  await file('broken.nes', nes.subarray(0, -1));
  await dialog.getByRole('alert').getByText(/truncated/i).waitFor();
  assert(await importButton.isDisabled());
  await file('raw.bin', Buffer.from([0x80, 0x2a]));
  await dialog.getByText(/byte 0 goes to address 0/i).waitFor();
  assert(await reset.isHidden());
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1', 'raw memory imports keep the current edge even on a display board');
  await signal('PRG data', '00000000');
  await signal('CHR data', '10001111');
  assert.deepEqual((await save()).nodes.find(n => n.id === 'Program').contents, { 0: '10000000', 1: '00101010' });

  const writable = {
    ...fixture, name: 'Writable patterns',
    nodes: [...fixture.nodes.map(n => n.id === 'Patterns'
      ? { ...n, kind: 'RAM', contents: { 8191: '11111111' } } : n),
      node('Clock', 'Clock', 96, 420, 1),
      node('Data', 'Input', 96, 504, 8, { value: '00110011' }),
      node('Write', 'Input', 96, 576, 1, { value: '1' }),
    ],
    wires: [...fixture.wires, ...['Data', 'Clock', 'Write'].map((from, i) =>
      ({ from: { node: from, pin: 0 }, to: { node: 'Patterns', pin: i + 1 }, points: [] }))],
  };
  await uploadCircuit(writable, 'ram.logic.json');
  await page.locator('#project-title').getByText(writable.name).waitFor();
  await signal('CHR data', '11111111');
  await begin();
  const chrRam = Buffer.from(nes.subarray(0, nes.length - 8192));
  chrRam[5] = 0;
  await file('chr-ram.nes', chrRam);
  await dialog.getByLabel('CHR RAM').selectOption(JSON.stringify(['Patterns']));
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  await signal('CHR data', '00000000');
  await page.locator('#step').click();
  await signal('CHR data', '00110011');
  await save();

  // The two sockets share a nested part definition. Read opposite halves of a
  // 16 KiB bank through a 15-bit PRG bus and write distinct words to the same
  // CHR RAM address on the same rising edge.
  const input = (id, x, y, width, value) => node(id, 'Input', x, y, width, { value });
  const instance = (id, x, y, partId) => node(id, 'Subcircuit', x, y, 1, { partId });
  const bank = { ...writable, name: 'Memory bank', nodes: writable.nodes.map(n => {
    if (n.kind === 'Probe') return { ...n, kind: 'Output' };
    if (n.kind === 'Clock') return { ...n, kind: 'Input', value: '0' };
    return n;
  }) };
  const ports = bank.nodes.filter(n => n.kind === 'Input' || n.kind === 'Output');
  const wrapper = { version: 1, name: 'Cartridge wrapper', nodes: [...ports, instance('storage', 324, 216, 'memories')],
    wires: [
      ...ports.filter(n => n.kind === 'Input').map((n, pin) => wire(n.id, 'storage', 0, pin)),
      ...ports.filter(n => n.kind === 'Output').map((n, pin) => wire('storage', n.id, pin)),
    ], parts: [{ id: 'memories', circuit: bank }] };
  const board = { version: 1, name: 'Dual cartridge', nodes: [
    input('Lower', 84, 72, 15, '0'.repeat(15)), input('Upper', 84, 336, 15, '1' + '0'.repeat(14)),
    input('CHR address', 84, 192, 13, '1'.repeat(13)), node('Clock', 'Clock', 84, 456, 1),
    input('Write', 84, 576, 1, '1'), input('D1', 288, 72, 8, '00111100'), input('D2', 288, 456, 8, '10100101'),
    instance('left', 528, 168, 'socket'), instance('right', 528, 384, 'socket'),
    node('Left PRG', 'Probe', 804, 120, 8), node('Right PRG', 'Probe', 804, 336, 8),
    node('Left CHR', 'Probe', 804, 216, 8), node('Right CHR', 'Probe', 804, 432, 8),
  ], wires: [
    ...['Lower', 'CHR address', 'Clock', 'D1', 'Write'].map((source, pin) => wire(source, 'left', 0, pin)),
    ...['Upper', 'CHR address', 'Clock', 'D2', 'Write'].map((source, pin) => wire(source, 'right', 0, pin)),
    wire('left', 'Left PRG'), wire('left', 'Left CHR', 1), wire('right', 'Right PRG'), wire('right', 'Right CHR', 1),
  ], parts: [{ id: 'socket', circuit: wrapper }] };
  await uploadCircuit(board, 'socket-pair.logic.json');
  await page.locator('#project-title').getByText(board.name).waitFor();
  async function words(prg, left, right = left) {
    await signal('Left PRG', prg);
    await signal('Right PRG', prg);
    await signal('Left CHR', left);
    await signal('Right CHR', right);
  }
  await words('00000000', '11111111');
  await click(528, 168);
  await page.getByRole('button', { name: 'Import ROM image' }).click();
  await file('nested.nes', chrRam);
  await dialog.getByText(/all instances/i).first().waitFor();
  async function chooseNested(label, target) {
    const select = dialog.getByLabel(label);
    const option = select.locator('option').filter({ hasText: new RegExp('Cartridge wrapper.*Memory bank.*' + target, 'i') });
    assert.equal(await option.count(), 1);
    await select.selectOption({ label: await option.textContent() });
  }
  await chooseNested('PRG ROM', 'Program');
  await chooseNested('CHR RAM', 'Patterns');
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  await words('01000010', '00000000');
  await page.locator('#undo').click();
  await words('00000000', '11111111');
  await page.locator('#redo').click();
  await words('01000010', '00000000');
  await page.locator('#step').click();
  await words('01000010', '00111100', '10100101');
  const pair = await save();
  assert.equal(pair.parts.length, 1);
  assert.deepEqual(pair.wires, board.wires);
  const memories = pair.parts[0].circuit.parts[0].circuit;
  const bankContents = memories.nodes.find(n => n.id === 'Program').contents;
  assert.equal(bankContents[0], '01000010');
  assert.equal(bankContents[16384], '01000010');
  assert.equal(memories.nodes.find(n => n.id === 'Patterns').contents, undefined);
  await uploadCircuit({ ...pair, name: 'Restored pair' }, 'restored-pair.logic.json');
  await page.locator('#project-title').getByText('Restored pair').waitFor();
  await words('01000010', '00000000');
  await page.locator('#step').click();
  await words('01000010', '00111100', '10100101');

  // Put the cartridge's PRG inside the shared memory bank and CHR on the main board.
  // A second root ROM with the same local ID must not steal the selected PRG target.
  const split = { ...board, name: 'Split cartridge sockets', nodes: [...board.nodes,
    node('Program', 'ROM', 288, 576, 8, { addressBits: 15 }), node('Patterns', 'ROM', 528, 576, 8, { addressBits: 13 }),
    node('Cart CHR', 'Probe', 804, 576, 8)], wires: [...board.wires,
    wire('CHR address', 'Patterns'), wire('Patterns', 'Cart CHR')],
    parts: [...board.parts, { id: 'spare', circuit: { ...bank, name: 'Spare memory bank' } }],
    runtime: { display: { pixel: { node: 'Patterns', pin: 0 }, strobe: { node: 'Clock', pin: 0 }, frame: { node: 'Clock', pin: 0 } } },
  };
  await uploadCircuit(split, 'split.logic.json');
  await page.locator('#project-title').getByText(split.name).waitFor();
  await page.locator('#step').click();
  for (const [x, y] of [[528, 168], [324, 216]]) {
    await click(x, y);
    await page.getByRole('button', { name: 'Edit subcircuit', exact: true }).click();
  }
  await begin();
  await file('split.nes', nes);
  await dialog.getByText(/vertical nametable mirroring/i).waitFor();
  const rootChr = JSON.stringify(['Patterns']);
  const targets = await dialog.getByLabel('CHR ROM').locator('option').evaluateAll(options => options.map(o => o.value));
  assert(targets.includes(rootChr), 'a nested PRG socket can import the CHR bank into a root ROM');
  await dialog.getByLabel('CHR ROM').selectOption(rootChr);
  await file('ram.nes', chrRam);
  await dialog.getByText(/CHR RAM \(zero initial image\)/).waitFor();
  assert.equal(await dialog.getByLabel('CHR RAM').inputValue(), '', 'a ROM socket cannot receive CHR RAM');
  await chooseNested('CHR RAM', 'Patterns');
  await file('split.nes', nes);
  await dialog.getByText(/8 KiB CHR ROM/).waitFor();
  assert.equal(await dialog.getByLabel('CHR ROM').inputValue(), '', 'a RAM socket cannot receive CHR ROM');
  assert.equal(await dialog.getByLabel('PRG ROM').inputValue(), JSON.stringify(['socket', 'memories', 'Program']));
  await dialog.getByLabel('CHR ROM').selectOption(rootChr);
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 0');
  await page.getByRole('tab', { name: split.name, exact: true }).click();
  await signal('Left PRG', '01000010');
  await signal('Right PRG', '01000010');
  await signal('Cart CHR', '10001111');
  const imported = await save();
  assert.equal(imported.nodes.find(n => n.id === 'Program').contents, undefined);
  await page.locator('#undo').click();
  await signal('Left PRG', '00000000');
  await signal('Cart CHR', '00000000');

  // An unplaced library definition still programs its own memories locally.
  await page.getByRole('button', { name: 'Edit Spare memory bank', exact: true }).click();
  await begin();
  await file('spare.nes', chrRam);
  await dialog.getByText(/vertical nametable mirroring/i).waitFor();
  assert(await reset.isHidden(), 'programming an unplaced definition cannot reset the board');
  await file('spare.bin', Buffer.from([0xba]));
  await dialog.getByText(/byte 0 goes to address 0/i).waitFor();
  assert.equal(await dialog.getByLabel('Destination ROM').inputValue(), JSON.stringify(['Program']));
  await importButton.click();
  await dialog.waitFor({ state: 'hidden' });
  const edited = await save();
  assert.deepEqual(edited.parts.find(p => p.id === 'spare').circuit.nodes.find(n => n.id === 'Program').contents, { 0: '10111010' });
  assert.equal(edited.nodes.find(n => n.id === 'Program').contents, undefined);
  console.log('Cartridge and raw ROM imports verified through top-level and nested wired reads, independent RAM, undo/redo and save/reopen.');
});
