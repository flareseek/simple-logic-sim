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

await withBrowser(async (page, _browser, origin) => {
  const { click, save, uploadCircuit } = workbench(page)
  await page.setViewportSize({ width: 1550, height: 940 })
  page.setDefaultTimeout(5000)
  page.on('dialog', dialog => dialog.accept())
  await page.goto(origin)
  await uploadCircuit(board, 'board.logic.json')
  await page.getByText('Dual register', { exact: true }).waitFor()
  const counts = (nodes, wires) => page.locator('#counts').getByText(nodes + ' components · ' + wires + (wires === 1 ? ' wire' : ' wires'), { exact: true }).waitFor()
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor()
  const libraryButton = page.locator('[data-part-id]')
  const importFile = async (button, data) => {
    const chooser = page.waitForEvent('filechooser')
    await button.click()
    await (await chooser).setFiles(file(data))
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
  const reordered = { ...module, nodes: [module.nodes[1], { ...module.nodes[0], label: 'Word' }, ...module.nodes.slice(2)] }
  await importFile(update, reordered)
  await page.getByText('Input · Word · 4b', { exact: true }).waitFor()
  await signal('Q1', '1010')
  await signal('Q2', '0101')
  await page.locator('#undo').click()
  await page.getByText('Input · Data · 4b', { exact: true }).waitFor()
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
  await page.locator('#file').evaluate(input => {
    input.addEventListener('change', () => {
      const file = input.files[0]
      const read = file.text.bind(file)
      file.text = () => new Promise(resolve => { window.finishOpeningBoard = () => resolve(read()) })
    }, { capture: true, once: true })
  })
  await uploadCircuit(fork, 'fork.logic.json')
  const chooser = page.waitForEvent('filechooser')
  await update.click()
  const outgoingPicker = await chooser
  await page.evaluate(() => window.finishOpeningBoard())
  await page.locator('#project-title').getByText(fork.name).waitFor()
  await outgoingPicker.setFiles(file(reordered))
  assert.deepEqual((await save()).parts, fork.parts, 'A late part selection must not edit the newly opened board')
})
