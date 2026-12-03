import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

const pin = (node, pin = 0) => ({ node, pin });
const wire = (from, to, input) => ({ from: pin(from), to: pin(to, input), points: [] });
const node = (id, kind, width, x, y, properties = {}) => ({ id, label: id, kind, width, x, y, ...properties });
const circuit = {
  name: 'Runtime test board', version: 1,
  nodes: [
    node('Clock', 'Clock', 1, 96, 288),
    node('Enable', 'Input', 1, 96, 192, { value: '1' }),
    node('Divider', 'Flip-Flop', 1, 360, 240, { flipFlopType: 't' }),
    node('Q', 'Probe', 1, 600, 240),
    node('Address', 'Input', 8, 96, 384, { value: '10100000' }),
    node('Pixel', 'Input', 24, 96, 480, { value: '000100100011010001010110' }),
    node('Pad', 'Input', 8, 96, 576, { value: '10101010' }),
  ],
  wires: [wire('Enable', 'Divider', 0), wire('Clock', 'Divider', 1), wire('Divider', 'Q', 0)],
};

await withBrowser(async (page, _version, origin) => {
  const { uploadCircuit, save } = workbench(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  const el = id => page.locator('#' + id);
  const warnsOnUnload = () => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const choose = (id, node, index = 0) => el(id).selectOption(JSON.stringify(pin(node, index)));
  const apply = async () => {
    await el('runtime-apply').click();
    await el('runtime-dialog').waitFor({ state: 'hidden' });
  };
  const open = async doc => {
    await uploadCircuit(doc, 'runtime-test.logic.json');
    await el('project-title').getByText(doc.name, { exact: true }).waitFor();
    await el('edge-count').getByText('Edge 0', { exact: true }).waitFor();
  };
  const edge = n => el('edge-count').getByText('Edge ' + n, { exact: true }).waitFor();
  const framePixel = () => el('runtime-display').evaluate(canvas =>
    Array.from(canvas.getContext('2d').getImageData(0, 0, 1, 1).data));
  const trace = () => el('bus-trace').locator('tr').evaluateAll(rows =>
    rows.map(row => [...row.cells].map(cell => cell.textContent)));

  await open(circuit);
  await signal('Pad', '10101010');
  await el('runtime-setup').click();
  assert.equal(await warnsOnUnload(), false, 'opening Runtime I/O leaves the saved circuit clean');
  await el('display-enabled').check();
  assert.equal(await warnsOnUnload(), true, 'an incomplete display connection needs a reload warning');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'display-enabled');
  await el('display-enabled').uncheck();
  assert.equal(await warnsOnUnload(), false, 'reverting the draft clears the reload warning');
  await el('display-enabled').check();
  await choose('display-pixel', 'Pixel');
  await choose('display-strobe', 'Clock');
  await choose('display-frame', 'Divider', 1);
  await el('bus-enabled').check();
  await choose('bus-address', 'Address');
  await choose('bus-data', 'Q');
  await choose('bus-rw', 'Clock');
  await el('break-enabled').check();
  await el('break-address').fill('0xA0');
  await el('break-rw').selectOption('read');
  await el('break-data').fill('0');
  await el('controller-binding').selectOption('Pad');
  await apply();
  await signal('Pad', '00000000');
  const saved = await save();
  assert.deepEqual(saved.runtime, {
    display: { pixel: pin('Pixel'), strobe: pin('Clock'), frame: pin('Divider', 1) },
    bus: { address: pin('Address'), data: pin('Q'), rw: pin('Clock') },
    breakpoint: { address: '10100000', rw: 'read', data: '0' }, controller: 'Pad',
  });

  // A Space press started outside the panel must end when released over it.
  await el('fit').focus();
  await page.keyboard.down('Space');
  assert.equal(await el('schematic').evaluate(canvas => canvas.style.cursor), 'grab');
  await el('controller-input').click();
  await page.keyboard.up('Space');
  assert.notEqual(await el('schematic').evaluate(canvas => canvas.style.cursor), 'grab',
    'releasing Space over the controller ends temporary canvas panning');

  // Wait for actual Worker-propagated input values after key presses and releases.
  await page.locator('[data-tool="pan"]').click();
  await el('controller-input').focus();
  await page.keyboard.press('v');
  assert.equal(await page.locator('[data-tool="pan"]').getAttribute('aria-pressed'), 'true');
  await page.keyboard.down('x');
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('ShiftRight');
  await page.keyboard.down('ShiftRight'); // A repeat still represents one held key.
  await signal('Pad', '00000101');
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.down('ArrowRight');
  await signal('Pad', '10000101');
  await page.keyboard.up('ShiftRight');
  await signal('Pad', '10000001');
  await page.keyboard.up('x');
  await signal('Pad', '10000000');
  await el('step').focus();
  await signal('Pad', '00000000');
  await page.keyboard.up('ArrowRight');
  await page.evaluate(() => {
    window.testPad = { connected: true, mapping: 'standard', axes: [0, -1], buttons: [{ pressed: true }] };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [window.testPad] });
  });
  const connectGamepad = connected => page.evaluate(value => { window.testPad.connected = value; }, connected);
  await el('runtime-display').focus();
  await signal('Pad', '00010001');
  await connectGamepad(false);
  await signal('Pad', '00000000');
  assert.equal((await save()).nodes.find(n => n.id === 'Pad').value, '10101010');

  // Escape closes the innermost surface, including while a controller key is held.
  await page.setViewportSize({ width: 640, height: 800 });
  await el('show-inspector').click();
  await el('runtime-setup').click();
  await page.keyboard.press('Escape');
  await el('runtime-dialog').waitFor({ state: 'hidden' });
  assert.equal(await el('show-inspector').getAttribute('aria-expanded'), 'true');
  await el('controller-input').focus();
  await page.keyboard.down('x');
  await signal('Pad', '00000001');
  await page.keyboard.press('Escape');
  assert.equal(await el('show-inspector').getAttribute('aria-expanded'), 'false',
    'Escape while playing closes the inspector drawer');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'show-inspector');
  await page.keyboard.up('x');
  await page.setViewportSize({ width: 1440, height: 900 });
  await signal('Pad', '00000000');

  // The fast batch records both intermediate bus accesses and stops on the
  // third edge, the first read that also matches the address and data.
  await el('speed').selectOption('fast');
  await el('run').click();
  await el('runtime-stop-reason').getByText('Paused at bus breakpoint').waitFor();
  await edge(3);
  await signal('Q', '0');
  await signal('Clock', '1');
  const expected = [
    ['1', '0xA0', '0x1', 'R'], ['2', '0xA0', '0x1', 'W'], ['3', '0xA0', '0x0', 'R'],
  ];
  assert.deepEqual(await trace(), expected);
  assert.deepEqual(await framePixel(), [18, 52, 86, 255]);

  const bindKey = async (bit, key) => {
    await el('controller-key-' + bit).click();
    await page.keyboard.press(key);
  };
  await el('runtime-setup').click();
  const firstKey = el('controller-key-0');
  await firstKey.click();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'controller-keys-reset');
  assert.equal(await firstKey.textContent(), 'X', 'tabbing backward cancels capture without rebinding Shift');
  await bindKey(0, 'ShiftLeft');
  assert.equal(await firstKey.textContent(), 'Left Shift', 'a standalone Shift press can still be assigned');
  const reload = page.waitForEvent('dialog', { timeout: 3000 });
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  const prompt = await reload;
  assert.equal(prompt.type(), 'beforeunload');
  await prompt.dismiss();
  assert.equal(await firstKey.textContent(), 'Left Shift', 'cancelling reload preserves the key mapping awaiting Apply');
  await el('controller-keys-reset').click();
  assert.equal(await warnsOnUnload(), false, 'restoring the saved key map clears the reload warning');
  await bindKey(7, 'x'); // Move X from bit 0 and remove ArrowRight from bit 7.
  const startKey = el('controller-key-3');
  await startKey.focus();
  await page.keyboard.press('Space'); // Activate the capture button from the keyboard.
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  assert.equal(await startKey.getAttribute('aria-pressed'), 'false', 'releasing a captured Space ends recording after auto-repeat');
  await el('controller-key-clear-5').click();
  await apply();
  await edge(3);
  await el('runtime-stop-reason').getByText('Paused at bus breakpoint').waitFor();
  assert.deepEqual(await trace(), expected);
  assert.deepEqual(await framePixel(), [18, 52, 86, 255]);
  const mapped = await save();
  assert.deepEqual(mapped.runtime.controllerKeys, [
    [], ['KeyZ'], ['ShiftLeft', 'ShiftRight'], ['Space'], ['ArrowUp'], [], ['ArrowLeft'], ['KeyX'],
  ]);
  await el('undo').click();
  assert.deepEqual((await save()).runtime, saved.runtime);
  await el('redo').click();
  assert.deepEqual((await save()).runtime, mapped.runtime);

  await open({ ...mapped, name: 'Custom controller keys' });
  await el('runtime-setup').click();
  await el('controller-keys-reset').click();
  await el('runtime-cancel').click();
  await el('controller-input').focus();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowDown');
  await page.keyboard.down('Space');
  await signal('Pad', '00001000');
  await page.keyboard.down('x');
  await signal('Pad', '10001000');
  await page.keyboard.up('Space');
  await signal('Pad', '10000000');
  await page.keyboard.up('x');
  await signal('Pad', '00000000');
  await page.keyboard.up('ArrowDown');
  await page.keyboard.up('ArrowRight');
  await connectGamepad(true);
  await signal('Pad', '00010001');
  await connectGamepad(false);
  await signal('Pad', '00000000');

  await el('runtime-setup').click();
  await el('controller-key-0').click();
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  assert(await el('runtime-dialog').isVisible(), 'holding Escape cancels only the current key capture');
  await page.keyboard.press('Escape');
  await el('runtime-dialog').waitFor({ state: 'hidden' });
  await el('runtime-setup').click();
  await el('controller-keys-reset').click();
  await apply();
  assert.deepEqual((await save()).runtime, saved.runtime);
  await el('controller-input').focus();
  await page.keyboard.down('x');
  await signal('Pad', '00000001');
  await page.keyboard.up('x');
  await signal('Pad', '00000000');

  await open({ ...saved, name: 'Reopened runtime board' });
  assert.deepEqual(await trace(), []);
  for (let i = 1; i <= 3; i++) {
    await el('step').click();
    await edge(i);
  }
  assert.deepEqual(await trace(), expected);
  assert.deepEqual(await framePixel(), [18, 52, 86, 255]);

  // Changing only the direction to write stops on the next (falling) edge.
  await el('runtime-setup').click();
  await el('break-rw').selectOption('write');
  await apply();
  await el('run').click();
  await edge(4);
  await el('runtime-stop-reason').waitFor();
  assert.deepEqual(await trace(), [['4', '0xA0', '0x0', 'W']]);

  await el('runtime-setup').click();
  await el('break-enabled').uncheck();
  await el('display-enabled').uncheck();
  await apply();
  await el('run').click();
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.slice(5)) > 300);
  await el('run').click();
  await el('run').getByText('Run', { exact: true }).waitFor();
  await save(); // The file command runs after the pending pause snapshot.
  const paused = Number((await el('edge-count').textContent()).slice(5));
  await page.locator('.trace-scroll').scrollIntoViewIfNeeded();
  await page.waitForFunction(edge => Number(document.querySelector('#bus-trace tr:last-child td')?.textContent) === edge, paused);
  const snapshot = await trace();
  assert.equal(snapshot.length, 256);
  assert.deepEqual(snapshot.map(row => Number(row[0])), Array.from({ length: 256 }, (_, i) => paused - 255 + i));
  await signal('Clock', String(paused % 2));
  await signal('Q', String(Math.ceil(paused / 2) % 2));
  await el('step').click();
  await edge(paused + 1);
  await signal('Q', String(Math.ceil((paused + 1) / 2) % 2));

  await el('new').click();
  await el('project-title').getByText('Untitled circuit', { exact: true }).waitFor();
  assert(await el('runtime-display').isHidden());
  assert(await el('controller-input').isHidden());
  assert(await el('runtime-bus').isHidden());
  assert.deepEqual(await trace(), []);
  assert.equal((await save()).runtime, undefined);

  // Two named module outputs follow different clock domains. An edge buried
  // inside a fast batch must stop at exactly the same boundary as manual Step.
  const timingPart = (name, output) => ({ id: name, circuit: {
    version: 1, name, nodes: [
      node('In', 'Input', 1, 96, 120, { value: '0' }), node(output, 'Output', 1, 240, 120),
    ], wires: [wire('In', output, 0)],
  } });
  const timing = { ...circuit, name: 'Timing signals', parts: [timingPart('PPU pins', 'NMI'), timingPart('CPU pins', 'SYNC')],
    nodes: [...circuit.nodes, node('PPU', 'Subcircuit', 1, 640, 360, { partId: 'PPU pins' }),
      node('CPU', 'Subcircuit', 1, 640, 480, { partId: 'CPU pins' })],
    wires: [...circuit.wires, wire('Divider', 'PPU', 0), wire('Clock', 'CPU', 0)] };
  await open(timing);
  const triggerAt = async (source, transition, value = '') => {
    await el('runtime-setup').click();
    await el('trigger-enabled').check();
    await choose('trigger-signal', source);
    await el('trigger-edge').selectOption(transition);
    await el('trigger-value').fill(value);
    await apply();
  };
  const triggered = () => el('runtime-stop-reason').getByText('Paused at signal trigger').waitFor();
  await triggerAt('PPU', 'falling');
  await el('run').click();
  await triggered();
  await edge(3);
  await triggerAt('CPU', 'rising');
  await el('run').click();
  await triggered();
  await edge(5);
  // A trigger can stop the clock between pressing Pause and releasing the button.
  await el('speed').selectOption('2');
  const run = el('run');
  for (const [gesture, stoppedEdge] of [['pointer', 7], ['Space', 9]]) {
    await run.click();
    await run.getByText('Pause', { exact: true }).waitFor();
    if (gesture === 'pointer') {
      const box = await run.boundingBox();
      await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2);
      await page.mouse.down();
    } else await page.keyboard.down('Space');
    await edge(stoppedEdge);
    await run.getByText('Run', { exact: true }).waitFor();
    if (gesture === 'pointer') await page.mouse.up();
    else await page.keyboard.up('Space');
    assert.equal(await el('run-status').innerText(), 'Paused', 'releasing Pause after a trigger (' + gesture + ')');
  }
  const armed = await save();
  assert.deepEqual(armed.runtime, { trigger: { signal: pin('CPU'), edge: 'rising' } });
  await open({ ...armed, name: 'Restored SYNC trigger' });
  await el('step').click();
  await edge(1);
  await triggered();

  await triggerAt('Address', 'change', '0bZX10ZX10');
  await page.getByTitle('Inspect Address', { exact: true }).click();
  const setAddress = async value => {
    await el('component-value').fill(value);
    await el('component-value').press('Enter');
    await signal('Address', value);
  };
  await setAddress('10101010');
  assert(await el('runtime-stop-reason').isHidden());
  await setAddress('ZX10ZX10');
  await triggered();
  await edge(1);
  assert.equal((await save()).runtime.trigger.value, 'ZX10ZX10');

  // A key edit must preserve the capture and the saved form of an optional bus edge.
  for (const sampling of [{ strobe: pin('Clock') }, { strobe: pin('Clock'), edge: 'rising' }, { edge: 'falling' }]) {
    const bus = { ...saved.runtime.bus, ...sampling };
    await open({ ...saved, name: 'Imported bus sampling', runtime: { bus, controller: 'Pad' } });
    await page.locator('.trace-scroll').scrollIntoViewIfNeeded();
    await el('step').click();
    await edge(1);
    await el('bus-trace').locator('tr').first().waitFor();
    await el('runtime-setup').click();
    await bindKey(4, 'w');
    await apply();
    assert.deepEqual(await trace(), [expected[0]], 'editing controller keys preserves captured bus transactions');
    assert.deepEqual((await save()).runtime.bus, bus);
  }

  const sources = Array.from({ length: 220 }, (_, i) => {
    const width = i < 205 ? 16 : 1;
    return node('source-' + i, 'Input', width, 96 + 144 * (i % 20), 720 + 96 * Math.floor(i / 20),
      { label: 'Test signal', value: '0'.repeat(width) });
  });
  await open({ ...circuit, name: 'Large controller board', nodes: [...circuit.nodes, ...sources],
    runtime: { controller: 'Pad' } });
  await el('runtime-setup').click();
  const options = id => el(id).locator('option').count();
  assert.equal(await options('trigger-signal'), 0);
  assert.equal(await options('display-frame'), 0);
  assert.equal(await options('bus-address'), 0);
  await el('trigger-enabled').check();
  assert.equal(await options('trigger-signal'), 201);
  assert.equal(await options('bus-address'), 0);
  await el('runtime-filter').fill('source-219');
  await choose('trigger-signal', 'source-219');
  assert.match(await el('trigger-signal').locator('option:checked').textContent(), /Test signal.*source-219/);
  await el('trigger-enabled').uncheck();
  await el('bus-enabled').check();
  await el('runtime-filter').fill('TEST SIGNAL');
  assert.equal(await options('bus-address'), 201);
  assert.deepEqual(await el('bus-rw').locator('option').evaluateAll(rows => rows.slice(1).map(r => JSON.parse(r.value).node)),
    sources.slice(205).map(n => n.id), 'single-bit choices after the first 200 matches stay in document order');
  await el('runtime-filter').fill('source-218');
  await el('trigger-enabled').check();
  assert.equal(await el('trigger-signal').inputValue(), JSON.stringify(pin('source-219')));
  assert.equal(await options('trigger-signal'), 3, 'include the draft pin outside the current filter');
  await el('bus-enabled').uncheck();
  await apply();
  assert.deepEqual((await save()).runtime, {
    controller: 'Pad', trigger: { signal: pin('source-219'), edge: 'rising' },
  });
  await el('runtime-setup').click();
  assert.equal(await options('trigger-signal'), 202, 'include the saved pin beyond the first 200');
  assert.equal(await el('trigger-signal').inputValue(), JSON.stringify(pin('source-219')));
  await el('runtime-filter').fill('source-200');
  await choose('trigger-signal', 'source-200');
  assert.equal(await el('trigger-edge').inputValue(), 'change', 'a wide draft signal allows only the change trigger');
  await el('runtime-filter').fill('ource-200');
  assert.equal(await options('trigger-signal'), 2, 'remove the previous out-of-filter choice after selecting a new pin');
  assert.equal(await el('trigger-signal').inputValue(), JSON.stringify(pin('source-200')));
  await el('runtime-cancel').click();
});
console.log('Runtime I/O passed controller key mapping, gamepad input, framebuffer, bus breakpoints, hierarchical signal triggers, fast snapshots and file round trip.');
