// Local end-to-end test for the specified Super Mario Bros. (World) NROM.
// Run npm run test:nes:cartridge from the project root; ROM bytes stay local.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { defaultControllerKeys } from '../web/model/controller-keys.ts'
import { validateDocument } from '../web/model/document.ts'
import { workshopSocket } from '../scripts/nes/workshop.mjs'
import { chromium, webkit } from 'playwright-core'
import { withBrowser } from './browser-session.mjs'
import { workbench } from './workbench.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  auto: { type: 'boolean' }, webkit: { type: 'boolean' }, board: { type: 'string' },
} })
if (positionals.length > 1) throw Error('Pass a single Mario .nes file and optionally --board SAVED-BOARD.logic.json.')
const boardFile = values.board ?? new URL('../examples/nes.logic.json', import.meta.url)
const board = validateDocument(JSON.parse(await readFile(boardFile, 'utf8')))
const prg = workshopSocket(board, 'PRG ROM'), chr = workshopSocket(board, 'CHR ROM')
const clockNode = board.nodes.find(node => node.kind === 'Clock')
if (!clockNode || !board.runtime?.display || !board.runtime.audio || !board.runtime.controller)
  throw Error('Save the main board with a Clock and configured Pixel display, Speaker and Controller input.')
const keyGroups = board.runtime.controllerKeys ?? defaultControllerKeys
const [jump, start, right] = [0, 3, 7].map(bit => keyGroups[bit][0])
if (!jump || !start || !right) throw Error('Configure a keyboard key for controller A, Start and Right.')
const engine = values.webkit ? webkit : chromium
const path = positionals[0] ?? 'cartridge/Super Mario Bros. (World).nes'
try { await access(path) }
catch { throw Error('Supply Super Mario Bros. (World).nes using npm run test:nes:cartridge -- "path/to/file.nes"') }

await withBrowser(async (page, version, origin) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(origin)
  const wb = workbench(page)
  if (values.board) {
    await page.locator('#file').setInputFiles(values.board)
    await page.locator('#project-title').getByText(board.name, {exact: true}).waitFor()
    await page.locator('#speed').selectOption('fast')
    const hz = page.locator('#fast-clock-hz')
    await hz.fill('5369318')
    await hz.press('Enter')
    if (board.runtime.breakpoint || board.runtime.trigger) {
      await page.locator('#runtime-setup').click()
      if (board.runtime.breakpoint) await page.locator('#break-enabled').uncheck()
      if (board.runtime.trigger) await page.locator('#trigger-enabled').uncheck()
      await page.locator('#runtime-apply').click()
    }
  } else {
    await page.locator('#examples').click()
    await page.locator('[data-example="nes"]').click()
    await page.locator('#project-title').getByText(board.name, {exact: true}).waitFor()
  }
  // Booting an empty cartridge sends the CPU through a different reset vector.
  // Inserting the game must start a new boot, including when the board was running.
  const run = page.locator('#run')
  await run.click()
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.slice(5)) > 400_000)
  await wb.click(prg.x, prg.y)
  await page.getByRole('button', { name: 'Import ROM image' }).click()
  await page.locator('#cartridge-dialog').waitFor({ state: 'visible' })
  await page.locator('#cartridge-file').setInputFiles(path)
  await page.locator('#cartridge-summary').getByText(/32 KiB PRG ROM.*vertical/i).waitFor()
  assert.ok(await page.getByLabel('Reset and pause at Edge 0').isChecked(), 'the assembled NES boots from reset by default')
  assert.equal(await page.locator('#cartridge-prg').inputValue(), JSON.stringify([prg.id]))
  await page.locator('#cartridge-chr').selectOption(JSON.stringify([chr.id]))
  await page.locator('#cartridge-apply').click()
  await page.locator('#cartridge-dialog').waitFor({state: 'hidden'})
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 0', 'inserting a console cartridge resets the CPU')
  assert.equal(await page.locator('#run-status').textContent(), 'Paused')
  assert.equal(await page.locator('#speed').inputValue(), 'fast', 'use the NES board clock on a fresh profile')
  if (!values.board) assert.equal(await page.locator('#fast-clock-hz').inputValue(), '5369318')
  const live = page.locator('#fast-live-signals')
  if (values.board) await live.check()
  else assert(await live.isChecked(), 'live pins are visible on the first run')
  if (values.auto) {
    const hz = page.locator('#fast-clock-hz')
    await hz.fill('')
    await hz.press('Enter')
    await page.getByText('Saved in this browser', { exact: true }).waitFor()
    await page.reload()
    await page.locator('#project-title').getByText(board.name, {exact: true}).waitFor()
    await page.locator('#speed').selectOption('fast')
    assert.equal(await hz.inputValue(), '', 'the restored console uses Auto')
    await live.check()
  }
  // The reference board has a named CPU instance. A student's CPU may be flat
  // or nested; observe the configured bus without requiring that internal layout.
  const address = page.getByTitle('Inspect addr', {exact: true}).locator('code')
  if (!values.board) {
    const cpu = board.nodes.find(n => n.id === 'cpu')
    await wb.click(cpu.x, cpu.y)
    await page.getByRole('button', {name: 'Edit subcircuit', exact: true}).click()
    await address.waitFor({state: 'attached'})
  }

  const screen = page.locator('#runtime-display')
  if (values.webkit) await page.evaluate(() => {
    // Optimizing a large circuit used to stall the worker or the page for
    // tens of seconds during boot. Capture gaps even if a later frame arrives.
    const count = document.querySelector('#edge-count')
    let edges = count.textContent, last = performance.now()
    window.longestClockGap = 0
    window.clockSampler = setInterval(() => {
      if (count.textContent === edges) return
      const now = performance.now()
      window.longestClockGap = Math.max(window.longestClockGap, now - last)
      edges = count.textContent
      last = now
    }, 100)
  })
  await run.click()
  await page.locator('#edge-count').getByText(/^Edge [1-9]/).waitFor()
  if (!values.board) {
    const first = await address.textContent()
    assert.match(first, /^[01]{16}$/)
    await page.waitForFunction(first => {
      const value = document.querySelector('[title="Inspect addr"] code')?.textContent
      return /^[01]{16}$/.test(value) && value !== first
    }, first)
  }
  await screen.click()
  // Check rendered RGB regions: title lettering, WORLD 1-1 intro, then
  // the cloud in the first playfield. Ignore blinking coin and timer digits.
  async function picture(rect, expected) {
    await page.waitForFunction(({rect, expected}) => {
      const data = document.querySelector('#runtime-display').getContext('2d').getImageData(...rect).data
      let hash = 0x811c9dc5
      for (let i = 0; i < data.length; i++) if ((i & 3) !== 3) hash = Math.imul(hash ^ data[i], 0x01000193)
      return (hash >>> 0) === expected
    }, {rect, expected}, { timeout: 60000, polling: 30 })
  }
  await picture([40,32,176,88], 0x5439c9e1)
  await page.keyboard.down(start)
  await picture([80,80,112,32], 0x6e5b21ef)
  await page.keyboard.up(start)
  await picture([132,46,32,28], 0xeb75bd90)
  if (values.webkit) {
    const gap = await page.evaluate(() => {
      clearInterval(window.clockSampler)
      return window.longestClockGap
    })
    assert(gap < 10000, 'Runtime I/O clock stalled for ' + Math.round(gap) + ' ms')
  }

  await run.click()
  await page.locator('#run-status').getByText('Paused', {exact: true}).waitFor()
  // Sheet navigation and Configure are queued behind Pause's final signal synchronization.
  if (values.board) {
    await page.locator('#runtime-setup').click()
    await page.locator('#runtime-cancel').click()
  } else await page.getByRole('tab', {name: board.name, exact: true}).click()
  const clockSelector = await page.evaluate(id => 'code[data-signal=' + CSS.escape(id) + ']', clockNode.id)
  const clock = page.locator(clockSelector)
  await clock.waitFor({state: 'attached'})
  const pausedEdge = Number((await page.locator('#edge-count').textContent()).slice(5))
  if (board.runtime.bus) {
    await page.locator('#runtime-bus .trace-scroll').scrollIntoViewIfNeeded()
    await page.locator('#bus-trace tr').last().waitFor({state: 'attached'})
    const rows = await page.locator('#bus-trace tr').evaluateAll(rows =>
      rows.map(row => [...row.cells].map(cell => cell.textContent)))
    assert(rows.length > 1 && rows.length <= 256)
    let lastEdge = 0
    for (const [edge, address, data, rw] of rows) {
      assert(Number(edge) > lastEdge && Number(edge) <= pausedEdge)
      assert.match(address, /^0x[0-9A-F]{4}$/)
      assert.match(data, /^0x[0-9A-F]{2}$/)
      assert.match(rw, /^[RW]$/)
      lastEdge = Number(edge)
    }
    assert(pausedEdge - lastEdge < 1000, 'the trace contains current CPU transactions')
  }
  assert.equal(await clock.textContent(), String(pausedEdge % 2))
  await page.locator('#step').click()
  await page.locator('#edge-count').getByText('Edge ' + (pausedEdge + 1), {exact: true}).waitFor()
  assert.equal(await clock.textContent(), String((pausedEdge + 1) % 2))

  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      const samples = this.buffer?.getChannelData(0)
      if (samples?.some(sample => sample !== samples[0])) window.heardGameAudio = true
      return start.apply(this, args)
    }
  })
  await page.locator('#audio-toggle').click()
  await run.click()
  await screen.click()
  // The cap's red pixels are initially near x=48 and y=194 on the ground.
  // Both controls must reach the serial port for Mario to cross this window in the air.
  await page.keyboard.down(right)
  await page.keyboard.down(jump)
  await page.waitForFunction(() => {
    const data = document.querySelector('#runtime-display').getContext('2d').getImageData(60, 90, 50, 80).data
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 199 && data[i+1] === 46 && data[i+2] === 0) return true
    }
    return false
  }, undefined, { timeout: 30000, polling: 20 })
  await page.keyboard.up(jump)
  await page.keyboard.up(right)
  await page.waitForFunction(() => window.heardGameAudio)
  await run.click()
  if (values.board) {
    console.log(engine.name() + ' ' + version + ' verified ' + values.board + ' (' + board.name +
      '): Mario title, World 1-1, Pause/Step/Run, rightward jump and audio' + (board.runtime.bus ? ', and bus trace.' : '.'))
  } else {
    await live.uncheck()
    await page.goto(origin + '/?example=nes')
    await page.locator('#project-title').getByText(board.name, {exact: true}).waitFor()
    assert.equal(await page.locator('#speed').inputValue(), 'fast')
    assert.equal(await live.isChecked(), false, 'a saved preference to hide live pins survives reopening the board')
    console.log(engine.name() + ' ' + version + ' verified the Runtime I/O title, World 1-1, live CPU pins and bus trace, and a rightward jump with audio after Pause, Step and Run.')
  }
}, { engine })
