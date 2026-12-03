import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

const contact = { id: 'contact', kind: 'Switch', label: 'Contact', width: 1, x: 120, y: 96, value: '0' };
const leaf = { version: 1, name: 'Leaf', nodes: [contact], wires: [] };
const module = { version: 1, name: 'Module', nodes: [], wires: [], parts: [{ id: 'leaf', circuit: leaf }] };
const source = {
  version: 1, name: 'Switch board',
  nodes: [
    { id: 'in', kind: 'Input', label: 'Power', width: 1, x: 120, y: 96, value: '0' },
    { id: 'out', kind: 'Output', label: 'Lamp', width: 1, x: 480, y: 192 },
  ],
  wires: [{ from: { node: 'in', pin: 0 }, to: { node: 'out', pin: 0 }, points: [{ x: 300, y: 96 }] }],
  parts: [{ id: 'module', circuit: module }],
  runtime: { trigger: { signal: { node: 'in', pin: 0 }, edge: 'rising' } },
};

const title = (page, name) => page.locator('#project-title').getByText(name, { exact: true }).waitFor();
const signal = (page, id, value) =>
  page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();

await withBrowser(async (page, _version, origin) => {
  page.context().setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1500, height: 900 });
  page.on('dialog', dialog => dialog.accept());
  const { save, uploadCircuit } = workbench(page);
  let downloads = 0;
  page.on('download', () => { downloads++; });
  const saved = () => page.locator('#autosave-status').getByText('Saved in this browser', { exact: true }).waitFor();
  const field = async (id, value) => {
    await page.locator(id).fill(value);
    await page.locator(id).press('Enter');
  };

  await page.goto(origin);
  await uploadCircuit(source, 'switch-board.logic.json');
  await title(page, source.name);
  await saved();
  await page.reload();
  await title(page, source.name);
  await signal(page, 'out', '0');

  // Keep the editing tab's history while another tab reads the last committed input.
  let reader = await page.context().newPage();
  async function checkInput(value) {
    await signal(page, 'out', value);
    await saved();
    await reader.goto(origin);
    await title(reader, source.name);
    await signal(reader, 'out', value);
  }
  await page.getByTitle('Inspect Power', { exact: true }).click();
  await field('#component-value', '1');
  await checkInput('1');
  await page.locator('#undo').click();
  await reader.locator('#autosave-status').getByText('Another tab saved a newer circuit', { exact: true }).waitFor();
  assert.equal((await workbench(reader).save()).nodes[0].value, '1', 'a stale tab downloads its own circuit');
  await reader.close();
  reader = await page.context().newPage();
  // The downloaded older revision must not replace the undone revision that Home now opens.
  await checkInput('0');
  await page.locator('#redo').click();
  await checkInput('1');

  // Reload from a nested definition. Its entire owning project must reopen.
  for (const name of ['Module', 'Leaf'])
    await page.getByRole('button', { name: 'Edit ' + name, exact: true }).click();
  await page.getByTitle('Inspect Contact', { exact: true }).click();
  await field('#component-size', '175');
  await page.locator('#component-size[value="175"]').waitFor();
  await saved();
  await page.reload();
  await title(page, source.name);
  await signal(page, 'out', '1');
  const expected = structuredClone(source);
  expected.nodes[0].value = '1';
  expected.parts[0].circuit.parts[0].circuit.nodes[0].sizePercent = 175;
  assert.equal(downloads, 0, 'autosave keeps work in the browser without starting a file download');
  assert.deepEqual(await save(), expected, 'manual Save downloads the recovered project with its wiring, runtime and nested edits');

  // A successful put request can still lose its transaction before reaching disk.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      request.addEventListener('success', () => this.transaction.abort(), { once: true });
      return request;
    };
  });
  await page.getByTitle('Inspect Power', { exact: true }).click();
  await field('#component-value', '0');
  await signal(page, 'out', '0');
  await page.locator('#autosave-status').getByText(/use Save/i).waitFor();
  await reader.goto(origin);
  await signal(reader, 'out', '1');
  assert.equal((await save()).nodes[0].value, '0', 'manual Save can recover the edit after browser storage fails');

  // Merely visiting the example leaves the home project intact.
  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.goto(origin);
  await title(page, source.name);
  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.getByTitle('Inspect D', { exact: true }).click();
  await field('#component-value', '0');
  await signal(page, 'd', '0');
  await saved();
  assert.equal(new URL(page.url()).searchParams.has('example'), false);
  await page.reload();
  await title(page, 'D latch');
  await signal(page, 'd', '0');

  await page.goto(origin + '/?example=d-latch');
  await signal(page, 'd', '1');
  await page.locator('#examples').click();
  await page.locator('[data-example="d-flip-flop"]').click();
  await title(page, 'D flip-flop');
  await saved();
  await page.reload();
  await title(page, 'D flip-flop');

  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.locator('#new').click();
  await title(page, 'Untitled circuit');
  await saved();
  await page.reload();
  await title(page, 'Untitled circuit');
  await reader.goto(origin);
  await reader.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor();
  assert.equal(await reader.locator('#counts').textContent(), '0 components · 0 wires');
  await reader.close();
});

console.log('Browser autosave passed reload, new-tab recovery, nested edits, history, downloads and example links.');
