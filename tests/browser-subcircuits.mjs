import assert from 'node:assert/strict'
import { pinPosition, withBrowser } from './browser-session.mjs'
import { workbench } from './workbench.mjs'
import { validateDocument } from '../web/model.ts'

const node = (id, kind, x, y, width = 1, value) => ({
  id, label: id, kind, x, y, width, ...(kind === 'Input' && { value: value ?? '0'.repeat(width) }),
})
const wire = (from, to, pin = 0) => ({ from: { node: from, pin: 0 }, to: { node: to, pin }, points: [] })
const circuit = (name, nodes, wires, parts) => ({ version: 1, name, nodes, wires, ...(parts && { parts }) })
const leaf = circuit('Register cell', [node('D', 'Input', 0, 0, 4), node('CLK', 'Input', 0, 96),
  node('storage', 'Register', 216, 0, 4), node('tx', 'Tunnel', 360, 0, 4), node('rx', 'Tunnel', 480, 0, 4),
  node('Q', 'Output', 600, 0, 4)], [wire('D', 'storage'), wire('CLK', 'storage', 1), wire('storage', 'tx'), wire('rx', 'Q')])
leaf.nodes[3].label = leaf.nodes[4].label = 'private bus'
const module = circuit('Word cell', [node('Data', 'Input', 0, 0, 4), node('Clock', 'Input', 0, 96),
  { ...node('U1', 'Subcircuit', 216, 0), partId: 'child' }, node('Value', 'Output', 420, 0, 4)],
  [wire('Data', 'U1'), wire('Clock', 'U1', 1), wire('U1', 'Value')], [{ id: 'child', circuit: leaf }])
const sources = [node('A', 'Input', 72, 96, 4, '1010'), node('A clock', 'Input', 72, 192),
  node('B', 'Input', 72, 336, 4, '0101'), node('B clock', 'Input', 72, 432)]
const sinks = [node('Q1', 'Output', 720, 144, 4), node('Q2', 'Output', 720, 384, 4)]
const board = circuit('Dual register', [...sources, ...sinks], [])
const file = data => ({ name: 'part.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })

async function confirmPartDeletion(page, name, accept) {
  const [prompt] = await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      if (accept) await dialog.accept()
      else await dialog.dismiss()
      return dialog
    }),
    page.getByRole('button', { name: 'Delete ' + name, exact: true }).click(),
  ])
  assert.equal(prompt.type(), 'confirm')
  assert.ok(prompt.message().includes(name))
}

async function checkProjectParts(page) {
  const { click, save, uploadCircuit } = workbench(page)
  const button = name => page.getByRole('button', { name, exact: true })
  const tab = name => page.getByRole('tab', { name, exact: true })
  const active = name => page.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const rootName = 'Untitled circuit', cell = 'Inverter cell', child = 'Spare'
  const dialog = page.getByRole('dialog', { name: 'New subcircuit', exact: true })
  async function create(name) {
    await button('New subcircuit').click()
    await dialog.getByLabel('Name', { exact: true }).fill(name)
    await dialog.getByRole('button', { name: 'Create', exact: true }).click()
    await active(name)
  }
  async function place(kind, x, y) {
    await page.locator('[data-kind="' + kind + '"]').click()
    await click(x, y)
  }
  async function connect(from, to) {
    await page.locator('[data-tool="wire"]').click()
    await click(...pinPosition(from, 'out'))
    await click(...pinPosition(to, 'in'))
  }

  // Start from the empty editor, with no file chooser or preceding Save.
  await button('New subcircuit').click()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await page.locator('#undo').isEnabled(), false)
  await create(cell)
  await page.locator('#undo').click()
  await tab(cell).waitFor({ state: 'hidden' })
  await page.locator('#redo').click()
  await button('Edit ' + cell).click()
  await active(cell)
  const empty = await save()
  assert.equal(empty.name, rootName)
  assert.deepEqual(empty.nodes, [])
  assert.deepEqual(empty.parts.map(p => p.circuit), [circuit(cell, [], [])])

  // Undo the only pin while its owner's placement tool is active.
  await place('Input', 120, 192)
  await tab(rootName).click()
  const tile = page.locator('[data-part-id]')
  await tile.click()
  assert.equal(await tile.getAttribute('aria-pressed'), 'true')
  await page.locator('#undo').click()
  assert.deepEqual(await save(), empty)
  assert.ok(await tile.isDisabled(), 'undoing the first pin disables placement')
  assert.equal(await button('Select tool').getAttribute('aria-pressed'), 'true')
  await page.locator('#redo').click()
  await page.locator('[data-part-id]:enabled').waitFor()
  await page.locator('#undo').click()
  await page.locator('[data-part-id]:disabled').waitFor()
  await tab(cell).click()
  await place('NOT', 288, 192)
  await create(child)
  const unfinished = await save()
  const part = project => project.parts[0].circuit
  assert.equal(part(unfinished).nodes[0].kind, 'NOT')
  assert.deepEqual(part(unfinished).parts[0].circuit, circuit(child, [], []))
  await uploadCircuit(unfinished, 'unfinished.logic.json')
  await button('Edit ' + cell).waitFor()
  assert.ok(await page.locator('[data-part-id]').isDisabled(), 'a portless part can be edited before placement')
  await button('Edit ' + cell).click()
  await active(cell)
  await button('Edit ' + child).click()
  await active(child)
  await button('Close ' + child).click()
  await active(cell)

  // Build the part after reopening its unfinished definition from the library.
  for (const [kind, x, name] of [['Input', 120, 'A'], ['Output', 456, 'Y']]) {
    await place(kind, x, 192)
    await page.locator('#properties').getByRole('heading', { name: kind, exact: true }).waitFor()
    const label = page.locator('#component-label')
    await label.fill(name)
    await label.press('Enter')
  }
  const [gate, input, output] = part(await save()).nodes
  assert.deepEqual([input.label, output.label], ['A', 'Y'])
  await connect(input, gate)
  await connect(gate, output)
  await page.locator('#counts').getByText('3 components · 2 wires', { exact: true }).waitFor()
  await button('Close ' + cell).click()
  await button('Edit ' + cell).waitFor()
  await place('Input', 120, 192)
  await place('Output', 456, 192)
  await page.locator('[data-part-id]').click()
  await click(288, 192)
  const [source, lamp, placed] = validateDocument(await save()).nodes
  await connect(source, placed)
  await connect(placed, lamp)
  const light = page.locator('#signals').getByTitle('Inspect ' + lamp.label)
  await light.getByText('1', { exact: true }).waitFor()
  await page.locator('[data-tool="select"]').click()
  await click(source.x, source.y)
  await light.getByText('0', { exact: true }).waitFor()

  await button('Edit ' + cell).click()
  const complete = await save()
  assert.equal(complete.nodes.length, 3)
  assert.equal(complete.wires.length, 2)
  assert.equal(part(complete).wires.length, 2)
  assert.deepEqual(part(complete).parts, part(unfinished).parts)
  await uploadCircuit(complete, 'complete.logic.json')
  await tab(cell).waitFor({ state: 'hidden' })
  await light.getByText('0', { exact: true }).waitFor()
  assert.deepEqual(await save(), complete)

  const idle = circuit('Draft with input', [node('p', 'Input', 120, 192)], [])
  const isolated = circuit('Running board', [node('p', 'Clock', 120, 192)], [], [{ id: 'draft', circuit: idle }])
  await uploadCircuit(isolated, 'draft.logic.json')
  await button('Edit ' + idle.name).click()
  await active(idle.name)
  const value = page.locator('[data-signal="p"]')
  await page.locator('#step').click()
  await page.locator('#edge-count').getByText('Edge 1', { exact: true }).waitFor()
  assert.equal(await value.textContent(), '—', 'unplaced input does not display the running parent clock with the same ID')
  await page.getByTitle('Inspect p', { exact: true }).click()
  const initialValue = page.getByLabel('Input value', { exact: true })
  await initialValue.fill('1')
  await initialValue.press('Enter')
  assert.equal(part(await save()).nodes[0].value, '1')
  await tab(isolated.name).click()
  await value.getByText('1', { exact: true }).waitFor()
  await page.locator('#undo').click()
  assert.deepEqual(await save(), isolated)
  assert.equal(await value.textContent(), '1', 'undoing an unplaced input edit preserves the board clock')
  await confirmPartDeletion(page, idle.name, true)
  await tab(idle.name).waitFor({ state: 'hidden' })
  const withoutDraft = await save()
  assert.deepEqual(withoutDraft.parts ?? [], [])
  assert.deepEqual(withoutDraft.nodes, isolated.nodes)
  assert.equal(await value.textContent(), '1', 'deleting an unplaced definition preserves the running clock')
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1')
  await page.locator('#undo').click()
  await button('Edit ' + idle.name).waitFor()
  assert.deepEqual(await save(), isolated)

  // Imported port labels can contain padding. The part interface ignores it
  // when checking uniqueness, both for palette placements and pasted ports.
  const padded = { ...idle, nodes: [{ ...idle.nodes[0], label: ' Input ' }] }
  const ports = [{ ...node('source', 'Input', 120, 192), label: '  Input  ' }]
  await uploadCircuit(circuit('Port labels', ports, [], [{ id: 'draft', circuit: padded }]), 'port-labels.json')
  await page.locator('[data-signal="source"]').click()
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.locator('#schematic').focus()
  await page.keyboard.press(modifier + '+c')
  await button('Edit ' + idle.name).click()
  await active(idle.name)
  await place('Input', 312, 192)
  assert.deepEqual(part(await save()).nodes.map(n => n.label), [' Input ', 'Input 2'])
  await page.locator('#schematic').focus()
  await page.keyboard.press(modifier + '+v')
  assert.deepEqual(part(await save()).nodes.map(n => n.label), [' Input ', 'Input 2', 'Input 3'])
}

async function checkPartDeletion(page) {
  const { screenPoint, save, uploadCircuit } = workbench(page)
  const button = name => page.getByRole('button', { name, exact: true })
  const tab = name => page.getByRole('tab', { name, exact: true })
  const instance = (id, x, y) => ({ ...node(id, 'Subcircuit', x, y), partId: 'child' })
  const second = instance('U2', 216, 144)
  const independent = node('Monitor', 'Output', 420, 144, 4)
  const branch = {
    ...module,
    nodes: [...module.nodes, second, independent],
    wires: [...module.wires, wire('Clock', second.id, 1), wire('Data', independent.id)],
  }
  // Both libraries use the same part ID. Deleting the leaf in the branch must keep the top instance.
  const top = instance('Top', 216, 144)
  const project = circuit('Controller', [top], [], [{ id: 'child', circuit: branch }])
  await uploadCircuit(project, 'delete.logic.json')
  await button('Edit ' + branch.name).click()
  await button('Edit ' + leaf.name).click()
  await tab(project.name).click()
  await page.mouse.dblclick(...await screenPoint(top.x, top.y))
  await tab(top.label).waitFor()
  await page.mouse.dblclick(...await screenPoint(second.x, second.y))
  await tab(second.label).waitFor()
  await tab(branch.name).click()
  const remove = button('Delete ' + leaf.name)
  await page.locator('[data-part-id="child"]').click()
  await confirmPartDeletion(page, leaf.name, false)
  assert.deepEqual(await save(), project)
  assert.equal(await page.locator('#undo').isEnabled(), false)
  assert.equal(await tab(leaf.name).count(), 1)
  await confirmPartDeletion(page, leaf.name, true)
  await remove.waitFor({ state: 'hidden' })
  assert.equal(await tab(leaf.name).count(), 0, 'the deleted definition tab closes')
  assert.equal(await tab(second.label).count(), 0, 'a deleted instance tab closes across editing paths')
  assert.equal(await tab(branch.name).getAttribute('aria-selected'), 'true')
  assert.equal(await tab(top.label).count(), 1, 'the enclosing instance tab remains open')
  assert.equal(await button('Select tool').getAttribute('aria-pressed'), 'true')
  const after = await save()
  const kept = after.parts[0].circuit
  assert.deepEqual(after.nodes, [top])
  assert.deepEqual(kept.parts ?? [], [])
  assert.deepEqual(kept.nodes.map(n => n.id), ['Data', 'Clock', 'Value', 'Monitor'])
  assert.deepEqual(kept.wires, [wire('Data', independent.id)])
  await page.locator('#undo').click()
  await remove.waitFor()
  assert.deepEqual(await save(), project, 'one undo restores the definition, both instances and their wiring')
  await page.locator('#redo').click()
  await remove.waitFor({ state: 'hidden' })
  assert.deepEqual(await save(), after)
  await uploadCircuit(after, 'reopened-deletion.logic.json')
  await tab(branch.name).waitFor({ state: 'hidden' })
  await button('Edit ' + branch.name).click()
  assert.equal(await remove.count(), 0)
  assert.deepEqual(await save(), after)
}

async function checkWireSelection(page) {
  const { canvas, click, screenPoint, save, uploadCircuit } = workbench(page)
  const ports = [], wires = []
  for (const [i, y] of [96, 192, 288].entries()) {
    ports.push(node('A' + i, 'Input', 120, y), node('Y' + i, 'Output', 456, y))
    wires.push(wire('A' + i, 'Y' + i))
  }
  const part = circuit('Three wires', ports, wires)
  const placed = { ...node('U1', 'Subcircuit', 216, 144), partId: 'part' }
  const output = node('Q', 'Output', 576, 144)
  const connection = { ...wire(placed.id, output.id), from: { node: placed.id, pin: 1 } }
  const project = circuit('Wire selection', [placed, output], [connection], [{ id: 'part', circuit: part }])
  const tab = name => page.getByRole('tab', { name, exact: true })
  const selectWire = async (y, x = 288) => {
    await click(x, y)
    await page.locator('#toast').getByText('Wire selected. Press Delete to remove it.').waitFor()
  }
  await uploadCircuit(project, 'three-wires.logic.json')
  await page.getByRole('button', { name: 'Edit ' + part.name }).click()
  await selectWire(192)
  await tab(project.name).click()
  await page.mouse.dblclick(...await screenPoint(placed.x, placed.y))
  await tab(placed.label).waitFor()
  await selectWire(96)
  await canvas.press('Delete')
  assert.deepEqual((await save()).parts[0].circuit.wires, wires.slice(1))
  await selectWire(192)
  await tab(part.name).click()
  await canvas.press('Delete')
  assert.deepEqual((await save()).parts[0].circuit.wires, wires.slice(2), 'returning to a tab restores its wire after earlier wires were removed')
  await tab(placed.label).click()
  await canvas.press('Delete')
  assert.deepEqual((await save()).parts[0].circuit.wires, wires.slice(2), 'a wire deleted in another tab no longer has a selection')

  await tab(project.name).click()
  await click(placed.x, placed.y)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Update all instances' }).click()
  const reordered = { ...part, nodes: [ports[2], ports[3], ports[0], ports[1], ...ports.slice(4)], wires: wires.slice(2) }
  await (await chooser).setFiles(file(reordered))
  assert.equal((await save()).wires[0].from.pin, 0)
  await page.locator('#undo').click()
  assert.deepEqual((await save()).wires, [connection])
  await selectWire(144, 396)
  await tab(part.name).click()
  await page.locator('#redo').click()
  assert.equal((await save()).wires[0].from.pin, 0)
  await tab(project.name).click()
  await canvas.press('Delete')
  assert.deepEqual((await save()).wires, [], 'a saved wire follows its subcircuit port when the definition reorders its pins')
}

await withBrowser(async (page, _browser, origin) => {
  const { click, screenPoint, save, uploadCircuit } = workbench(page)
  await page.setViewportSize({ width: 1550, height: 940 })
  await page.goto(origin)
  await page.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor()
  page.setDefaultTimeout(5000)
  await checkProjectParts(page)
  await checkPartDeletion(page)
  page.on('dialog', dialog => dialog.accept())
  await checkWireSelection(page)
  await uploadCircuit(board, 'board.logic.json')
  await page.locator('#project-title').getByText(board.name, { exact: true }).waitFor()
  const counts = (nodes, wires) => page.locator('#counts').getByText(nodes + ' components · ' + wires + (wires === 1 ? ' wire' : ' wires'), { exact: true }).waitFor()
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor()
  const libraryButton = page.locator('[data-part-id]')
  const importFile = async (button, data) => {
    const chooser = page.waitForEvent('filechooser')
    await button.click()
    await (await chooser).setFiles(file(data))
  }
  const holdFileRead = selector => page.locator(selector).evaluate(input => {
    delete window.finishFileRead
    input.addEventListener('change', () => {
      const file = input.files[0]
      const read = file.text.bind(file)
      file.text = () => new Promise(resolve => { window.finishFileRead = () => resolve(read()) })
    }, { capture: true, once: true })
  })
  async function finishRead() {
    await page.waitForFunction(() => !!window.finishFileRead)
    await page.evaluate(() => window.finishFileRead())
  }
  await importFile(page.getByRole('button', { name: 'Import subcircuit' }), module)
  await libraryButton.waitFor()
  await click(360, 144)
  await counts(7, 0)
  await libraryButton.click()
  await click(360, 384)
  await counts(8, 0)
  assert.match(await page.locator('.part-ports').innerText(), /Input · Data · 4b/)
  assert.match(await page.locator('.part-ports').innerText(), /Output · Value · 4b/)
  const standalone = await save(() => page.getByRole('button', { name: 'Save part source' }).click())
  assert.deepEqual(standalone, module)
  const base = await save()
  assert.equal(base.parts.length, 1)
  const [first, second] = validateDocument(base).nodes.slice(-2)
  let wires = 0
  async function connect(from, to, pin = 0) {
    await page.locator('[data-tool="wire"]').click()
    await click(...pinPosition(from, 'out'))
    await click(...pinPosition(to, 'in', pin))
    await counts(8, ++wires)
  }
  await connect(sources[0], first)
  await connect(sources[1], first, 1)
  await connect(sources[2], second)
  await connect(sources[3], second, 1)
  await connect(first, sinks[0])
  await connect(second, sinks[1])
  await signal('Q1', '0000')
  await signal('Q2', '0000')
  async function setInput(source, value) {
    await page.getByTitle('Inspect ' + source, { exact: true }).click()
    const input = page.getByLabel('Input value', { exact: true })
    await input.fill(value)
    await input.press('Enter')
    await signal(source, value)
  }
  await setInput('A clock', '1')
  await signal('Q1', '1010')
  await signal('Q2', '0000')
  await setInput('B clock', '1')
  await signal('Q2', '0101')
  await signal('Q1', '1010')

  await page.locator('[data-tool="select"]').click()
  await click(first.x, first.y)
  const update = page.getByRole('button', { name: 'Update all instances' })
  const exportPart = page.getByRole('button', { name: 'Save part source' })
  const reordered = { ...module, nodes: [module.nodes[1], { ...module.nodes[0], label: 'Word' }, ...module.nodes.slice(2)] }
  await holdFileRead('#part-file')
  await importFile(update, reordered)
  const updatedSource = await save(async () => {
    await exportPart.click()
    await finishRead()
  })
  assert.deepEqual(updatedSource, reordered, 'exporting a part waits for the pending source replacement')
  await page.getByText('Input · Word · 4b', { exact: true }).waitFor()
  await signal('Q1', '1010')
  await signal('Q2', '0101')
  await page.locator('#undo').click()
  await page.getByText('Input · Data · 4b', { exact: true }).waitFor()
  const priorView = await save()
  const tabs = page.getByRole('tablist', { name: 'Circuit sheets' })
  const tab = name => tabs.getByRole('tab', { name, exact: true })
  const active = name => tabs.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const openInstance = async (instance) => {
    await page.mouse.dblclick(...await screenPoint(instance.x, instance.y))
    await active(instance.label)
  }
  const nested = module.nodes.find(n => n.kind === 'Subcircuit')
  await page.mouse.dblclick(...await screenPoint(sinks[0].x, sinks[0].y))
  assert.equal(await tab(first.label).count(), 0, 'ordinary components keep their double-click behavior')
  await openInstance(first)
  await signal('Data', '1010')
  // A mouse press blurs the inspector before the tab's click event. A rejected
  // port name must keep this sheet visible for both navigation and close.
  await page.getByTitle('Inspect Data', { exact: true }).click()
  const closeFirst = page.getByRole('button', { name: 'Close ' + first.label, exact: true })
  for (const leave of [tab(board.name), closeFirst]) {
    await page.locator('#component-label').fill('Clock')
    await leave.click()
    await page.locator('#toast').getByText(/each Input a unique/).waitFor()
    assert.deepEqual(await save(), priorView)
    assert.equal(await tab(first.label).getAttribute('aria-selected'), 'true', 'rejected draft keeps its editing tab active')
    assert.equal(await page.locator('#component-label').inputValue(), 'Data')
    assert.ok(await page.locator('#redo').isEnabled())
  }
  await openInstance(nested)
  await signal('D', '1010')
  await signal('Q', '1010')
  await tab(board.name).click()
  await openInstance(second)
  await signal('Data', '0101')
  await signal('Value', '0101')
  await tab(board.name).click()
  const boardPosition = await screenPoint(first.x, first.y)
  await tab(first.label).click()
  await page.locator('#zoom-in').click()
  const insideZoom = await page.locator('#zoom-label').innerText()
  await tab(board.name).click()
  assert.deepEqual(await screenPoint(first.x, first.y), boardPosition, 'switching tabs preserves the board viewport')
  await click(first.x, first.y)
  await page.getByRole('button', { name: 'Edit subcircuit', exact: true }).click()
  await active(first.label)
  assert.equal(await page.locator('#zoom-label').innerText(), insideZoom)
  assert.equal(await tab(first.label).count(), 1, 'opening the same instance reuses its tab')
  assert.deepEqual(await save(), priorView, 'saving from a child tab downloads the full project')
  await tab(board.name).click()
  await signal('Q1', '1010')
  await signal('Q2', '0101')
  assert.ok(await page.locator('#redo').isEnabled(), 'opening sheets preserves the undo branch')
  await page.locator('#redo').click()
  await page.getByText('Input · Word · 4b', { exact: true }).waitFor()
  const saved = await save()
  assert.deepEqual(saved.wires.slice(0, 4).map(w => w.to.pin), [1, 0, 1, 0])
  await page.locator('#schematic').focus()
  const mod = process.platform === 'darwin' ? 'Meta+' : 'Control+'
  await page.keyboard.press(mod + 'c')
  await page.locator('#new').click()
  await page.locator('#project-title').getByText('Untitled circuit', { exact: true }).waitFor()
  await page.locator('#schematic').focus()
  await page.keyboard.press(mod + 'v')
  await page.locator('#counts').getByText('1 component · 0 wires').waitFor()
  const copied = await save()
  assert.deepEqual(copied.parts, saved.parts)
  assert.equal(copied.nodes[0].partId, copied.parts[0].id)

  // This branch of the board kept the ID but independently edited its definition.
  const forkCircuit = { ...reordered, name: 'Independent word cell' }
  const fork = { ...saved, name: 'Independent board', parts: [{ ...saved.parts[0], circuit: forkCircuit }] }
  await uploadCircuit(fork, 'fork.logic.json')
  await page.locator('#project-title').getByText(fork.name).waitFor()
  await page.locator('#schematic').focus()
  await page.keyboard.press(mod + 'v')
  await counts(9, 6)
  const firstPaste = await save()
  await uploadCircuit({ ...firstPaste, name: 'Reopened fork' }, 'reopened.logic.json')
  await page.locator('#project-title').getByText('Reopened fork').waitFor()
  await page.locator('#schematic').focus()
  await page.keyboard.press(mod + 'v')
  await counts(10, 6)
  const secondPaste = await save()
  const pastedId = secondPaste.nodes.at(-1).partId
  assert.notEqual(pastedId, fork.parts[0].id)
  assert.equal(pastedId, secondPaste.nodes.at(-2).partId, 'Pasted instances from one definition should update together')
  assert.deepEqual(secondPaste.parts, firstPaste.parts)

  await uploadCircuit(saved, 'saved.logic.json')
  await counts(8, 6)
  await signal('Q1', '0000')
  await setInput('A clock', '0')
  await setInput('A clock', '1')
  await signal('Q1', '1010')
  await signal('Q2', '0000')

  // A large board can finish opening while the native part picker is still on screen.
  await click(first.x, first.y)
  await holdFileRead('#file')
  await uploadCircuit(fork, 'fork.logic.json')
  const chooser = page.waitForEvent('filechooser')
  await update.click()
  const outgoingPicker = await chooser
  const outgoingSource = await save(async () => {
    await exportPart.click()
    await finishRead()
  })
  assert.deepEqual(outgoingSource, reordered, 'a pending project open exports the part from its original board')
  await page.locator('#project-title').getByText(fork.name).waitFor()
  await outgoingPicker.setFiles(file(reordered))
  assert.deepEqual((await save()).parts, fork.parts, 'A late part selection must not edit the newly opened board')

  // An edit to the innermost definition must reach both outer instances while
  // each one continues to show its own register, bus and input values.
  await uploadCircuit(priorView, 'dual.logic.json')
  await page.locator('#project-title').getByText(board.name, { exact: true }).waitFor()
  for (const id of ['A clock', 'B clock']) {
    await setInput(id, '0')
    await setInput(id, '1')
  }
  await setInput('A', '1111')
  await setInput('B', '0011')
  await signal('Q1', '1010')
  await signal('Q2', '0101')
  await openInstance(first)
  await openInstance(nested)
  await signal('D', '1111')
  await signal('Q', '1010')
  await click(leaf.nodes[2].x, leaf.nodes[2].y)
  assert.equal(await page.locator('#component-signal').textContent(), '1010', 'selected register shows this instance')
  // The parent is observing Q. A local delete cannot invalidate its connected pin.
  await page.getByTitle('Inspect Q', { exact: true }).click()
  await page.locator('#schematic').focus()
  await page.keyboard.press('Delete')
  await page.locator('#toast').getByText(/Disconnect.*Q/).waitFor()
  await counts(6, 4)
  await page.locator('#speed').selectOption('32')
  await page.locator('#run').click()
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.slice(5)) >= 2)
  const receiver = leaf.nodes.find(n => n.id === 'rx')
  await click(receiver.x, receiver.y)
  await page.keyboard.press('Delete')
  await counts(5, 3)
  // Route the input directly to Q instead of through the register.
  await page.locator('[data-tool="wire"]').click()
  await click(...pinPosition(leaf.nodes[0], 'out'))
  await click(...pinPosition(leaf.nodes.at(-1), 'in'))
  await counts(5, 4)
  await signal('Q', '1111')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const bypass = await save()
  assert.equal(bypass.name, board.name)
  const editedLeaf = bypass.parts[0].circuit.parts[0].circuit
  assert.ok(editedLeaf.wires.some(w => w.from.node === 'D' && w.to.node === 'Q'))
  assert.ok(!editedLeaf.nodes.some(n => n.id === receiver.id))
  assert.deepEqual(bypass.wires, priorView.wires, 'a child edit preserves the parent wiring')
  await tab(board.name).click()
  await signal('Q1', '1111')
  await signal('Q2', '0011')
  await openInstance(second)
  await signal('Value', '0011')
  await tab(nested.label).click()
  await page.locator('#undo').click()
  await counts(5, 3)
  await page.locator('#undo').click()
  await counts(6, 4)
  await signal('Q', '1010')
  await tab(board.name).click()
  await signal('Q2', '0101')
  await tab(nested.label).click()
  await page.locator('#redo').click()
  await page.locator('#redo').click()
  await signal('Q', '1111')
  // A download made inside the tab round-trips as a full board. Opening it
  // from this same tab discards the old instance tabs, even when IDs match.
  await uploadCircuit({ ...bypass, name: 'Reopened nested edit' }, 'bypass.logic.json')
  await page.locator('#project-title').getByText('Reopened nested edit', { exact: true }).waitFor()
  assert.equal(await tab(nested.label).count(), 0)
  await signal('Q1', '1111')
  await signal('Q2', '0011')
  await openInstance(first)
  await signal('Value', '1111')
  await page.getByRole('button', { name: 'Close ' + first.label, exact: true }).click()
  await signal('Q1', '1111')
  assert.equal(await tab(first.label).count(), 0)

  // Parent and child sheets deliberately reuse both a node ID and a part ID.
  const overlap = { ...bypass, name: 'Scope overlap',
    nodes: bypass.nodes.map(n => n.id === 'A' ? { ...n, id: 'Data' } : n.partId ? { ...n, partId: 'child' } : n),
    wires: bypass.wires.map(w => w.from.node === 'A' ? { ...w, from: { ...w.from, node: 'Data' } } : w),
    parts: [{ ...bypass.parts[0], id: 'child' }],
  }
  await uploadCircuit(overlap, 'overlap.logic.json')
  await page.locator('#project-title').getByText(overlap.name).waitFor()
  await openInstance(first)
  await tab(overlap.name).click()
  await page.getByTitle('Inspect A', { exact: true }).click()
  await tab(first.label).click()
  await page.getByTitle('Inspect Data', { exact: true }).click()
  // Hold an actual import in the command queue, then interleave edits and a tab switch.
  await holdFileRead('#part-file')
  await importFile(page.getByRole('button', { name: 'Import subcircuit' }), leaf)
  const label = page.locator('#component-label')
  await label.fill('Word in')
  await label.press('Enter')
  await tab(overlap.name).click()
  await page.locator('#schematic').focus()
  await page.keyboard.press('r') // still displaying the outgoing sheet
  await finishRead()
  await active(overlap.name)
  const scoped = await save()
  assert.deepEqual(scoped.nodes, overlap.nodes, 'the delayed edit must not rotate the homonymous parent port')
  const port = project => project.parts[0].circuit.nodes.find(n => n.id === 'Data')
  assert.equal(port(scoped).label, 'Word in')
  assert.equal(port(scoped).rotation, undefined)
  assert.deepEqual(scoped.wires, overlap.wires)
  await click(first.x, first.y)
  await page.getByText('Input · Word in · 4b', { exact: true }).waitFor()
  await page.locator('#undo').click()
  await page.getByText('Input · Data · 4b', { exact: true }).waitFor()
  await page.locator('#redo').click()
  await page.getByText('Input · Word in · 4b', { exact: true }).waitFor()
  await tab(first.label).click()
  await click(nested.x, nested.y)
  const lateChooser = page.waitForEvent('filechooser')
  await update.click()
  const lateFile = await lateChooser
  await tab(overlap.name).click()
  await active(overlap.name)
  await lateFile.setFiles(file(reordered))
  assert.deepEqual((await save()).parts, scoped.parts, 'a chooser opened in the child cannot replace a same-ID part in the parent')

  // An annotation added to a definition with a library must still compare equal after a file round trip.
  await openInstance(first)
  await page.locator('[data-tool="text"]').click()
  await click(nested.x, nested.y)
  const note = page.locator('#annotation-text-dialog')
  await note.getByLabel('Text', { exact: true }).fill('Register bus')
  await note.getByRole('button', { name: 'Apply' }).click()
  await tab(overlap.name).click()
  await click(first.x, first.y)
  await page.locator('#schematic').focus()
  await page.keyboard.press(mod + 'c')
  const annotated = await save()
  assert.equal(annotated.parts[0].circuit.annotations[0].text, 'Register bus')
  async function pasteIntoFile(project) {
    await uploadCircuit(project, 'annotated.logic.json')
    await page.locator('#project-title').getByText(project.name, { exact: true }).waitFor()
    await page.locator('#schematic').focus()
    await page.keyboard.press(mod + 'v')
    return save()
  }
  const pasted = await pasteIntoFile({ ...annotated, name: 'Annotated copy' })
  assert.equal(pasted.nodes.length, annotated.nodes.length + 1)
  assert.equal(pasted.nodes.at(-1).partId, annotated.parts[0].id, 'pasted instances share the reopened annotated definition')
  assert.deepEqual(pasted.parts, annotated.parts)

  const revised = structuredClone(annotated)
  revised.name = 'Revised drawing'
  revised.parts[0].circuit.annotations[0].text = 'Different bus'
  const separate = await pasteIntoFile(revised)
  assert.notEqual(separate.nodes.at(-1).partId, revised.parts[0].id)
  assert.deepEqual(separate.parts.map(part => part.circuit.annotations[0].text), ['Different bus', 'Register bus'])
})
