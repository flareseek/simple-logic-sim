import assert from 'node:assert/strict'
import { withBrowser } from './browser-session.mjs'
import { workbench } from './workbench.mjs'

const board = {
  version: 1, name: 'Fast clock test', wires: [],
  nodes: [{ id: 'clk', kind: 'Clock', width: 1, label: 'Master', x: 120, y: 120 }],
}

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(6000)
  page.on('dialog', dialog => dialog.accept())
  await page.setViewportSize({ width: 1440, height: 900 })
  // Read the signal sent to the actual Web Audio destination, in either playback mode.
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (destination, ...args) {
      if (destination === this.context.destination) {
        const analyser = this.context.createAnalyser()
        analyser.fftSize = 16384
        analyser.smoothingTimeConstant = 0
        connect.call(this, analyser)
        window.measuredTone = () => {
          const bins = new Float32Array(analyser.frequencyBinCount)
          analyser.getFloatFrequencyData(bins)
          let peak = 0
          for (let i = 1; i < bins.length; i++) if (bins[i] > bins[peak]) peak = i
          return peak * this.context.sampleRate / analyser.fftSize
        }
      }
      return connect.call(this, destination, ...args)
    }
  })
  const { uploadCircuit, save, click, canvas } = workbench(page)
  const run = page.locator('#run'), speed = page.locator('#speed'), hz = page.locator('#fast-clock-hz')
  const open = async doc => {
    await uploadCircuit(doc, 'clock.logic.json')
    await page.locator('#project-title').getByText(doc.name, { exact: true }).waitFor()
  }
  const setClock = async value => {
    await hz.fill(value)
    await hz.press('Enter')
  }
  const measureFromStart = () => page.evaluate(async () => {
    const counter = document.querySelector('#edge-count')
    const edges = () => Number(counter.textContent.slice(5))
    const initial = edges()
    let first
    const observer = new MutationObserver(() => {
      if (edges() > initial) first ??= edges() - initial
    })
    observer.observe(counter, { childList: true, subtree: true })
    const start = performance.now()
    document.querySelector('#run').click()
    const status = document.querySelector('#engine-status')
    const readyText = status.firstChild
    let stopReasonWrites = 0
    const reason = new MutationObserver(records => { stopReasonWrites += records.length })
    reason.observe(document.querySelector('#runtime-stop-reason'), { attributeFilter: ['hidden'] })
    await new Promise(resolve => setTimeout(resolve, 850))
    observer.disconnect()
    reason.disconnect()
    return { first, rate: (edges() - initial) * 1000 / (performance.now() - start),
      sameStatus: status.firstChild === readyText, stopReasonWrites }
  })

  await page.goto(origin)
  const repaints = await page.evaluate(async () => {
    const { SignalMonitor } = await import('/web/editor/signals.ts')
    const monitor = new SignalMonitor(() => {})
    // A signal can toggle twice within one Worker batch and settle at the displayed level.
    return [
      monitor.update({ clk: ['0'], split: ['0', 'X'] }),
      monitor.update({ clk: ['0'], split: ['0', 'X'] }),
      monitor.update({ split: ['0', 'Z'] }),
      monitor.update({ split: ['0', 'Z'] }),
    ]
  })
  assert.deepEqual(repaints, [true, false, true, false], 'snapshots repaint only when a sampled pin changes')
  await open(board)
  await speed.selectOption('fast')
  await hz.waitFor({ state: 'visible' })
  assert.equal(await hz.inputValue(), '')
  await setClock('48')
  const low = await measureFromStart()
  assert(low.first > 0 && low.first < 12, 'the first Fast slice respects a low clock target')
  assert(low.sameStatus, 'advancing a stable clock preserves the engine status text')
  assert.equal(low.stopReasonWrites, 0, 'a running clock leaves the hidden stop reason alone')
  assert(low.rate > 72 && low.rate < 120, 'expected two master edges per 48 Hz cycle, got ' + low.rate)
  await setClock('1789773')
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.slice(5)) > 20_000)
  await run.click()
  const file = await save()
  assert.equal(file.clockHz, 1_789_773, 'MHz settings retain individual Hz')
  await run.getByText('Run', { exact: true }).waitFor()
  const stopped = await page.locator('#edge-count').innerText()
  await page.waitForTimeout(80)
  assert.equal(await page.locator('#edge-count').innerText(), stopped)
  await page.locator('#autosave-status').getByText('Saved in this browser', { exact: true }).waitFor()
  // The editor accepts clock edits while its restored board is still starting.
  let releaseWasm
  const loading = new Promise(resolve => { releaseWasm = resolve })
  const wasm = /\.wasm(?:\?.*)?$/
  await page.context().route(wasm, async route => { await loading; await route.continue() })
  await page.reload()
  await speed.selectOption('fast')
  assert.equal(await hz.inputValue(), '1789773', 'the browser draft restores its clock target')
  await setClock('64000')
  await page.locator('#undo').click()
  // Retype the same target after requesting Undo, before the engine can apply it.
  await hz.fill('')
  await hz.fill('64000')
  const focused = await save(async () => {
    await page.locator('#save').evaluate(button => button.click())
    releaseWasm()
  })
  await page.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor()
  await page.context().unroute(wasm)
  assert.equal(focused.clockHz, 64000, 'Save queues the retyped target after the pending Undo')

  // Start typing before the queued Undo runs, then finish once its clock has changed.
  await hz.evaluate(field => {
    document.querySelector('#undo').click()
    field.value = '64'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  assert.equal(await hz.inputValue(), '64')
  await hz.fill('64000')
  assert.equal((await save()).clockHz, 64000, 'the completed draft can restore the undone target')
  const waitClock = value => page.waitForFunction(value =>
    document.querySelector('#fast-clock-hz').value === value, value)
  await page.locator('#undo').click()
  await waitClock('1789773')
  await page.locator('#redo').click()
  await waitClock('64000')
  await setClock('64000.5')
  assert.equal((await save()).clockHz, 64000, 'an invalid frequency preserves the last accepted target')
  assert.equal(await hz.inputValue(), '64000')
  await setClock('')
  assert(!Object.hasOwn(await save(), 'clockHz'), 'clearing the field restores Auto')
  await open({ ...file, name: 'Reopened clock' })
  assert.equal(await hz.inputValue(), '1789773', 'the exported board carries its clock target')

  // A frame on every rising edge would cap the simulator at ~120 edges/s under Auto pacing.
  const clk = { node: 'clk', pin: 0 }
  await open({ ...board, name: 'Clock-driven raster', clockHz: 360,
    runtime: { display: { pixel: clk, strobe: clk, frame: clk } } })
  const raster = await measureFromStart()
  assert(raster.rate > 165, 'an explicit clock owns raster timing, got ' + raster.rate + ' edges/s')
  await run.click()
  await page.locator('#examples').click()
  await page.getByRole('button', { name: /Square-wave speaker/ }).click()
  await page.locator('#audio-toggle').getByText('Enable sound').click()
  await setClock('2048')
  await run.click()
  const hear = (target, tolerance) => page.waitForFunction(([target, tolerance]) =>
    Math.abs(window.measuredTone?.() - target) < tolerance, [target, tolerance])
  await hear(32, 5)
  await setClock('96000')
  await hear(1500, 12)
  await run.click()

  // Q changes only on a clock edge, so clicking the data switch cannot update Q by itself.
  const part = (id, kind, x, y) => ({ id, kind, label: id, width: 1, x, y })
  const wire = (from, to, pin = 0) => ({ from: { node: from, pin: 0 }, to: { node: to, pin }, points: [] })
  const data = { ...part('data', 'Switch', 120, 120), value: '1' }
  const led = part('lamp', 'LED', 540, 240)
  await open({ ...board, name: 'Live MHz schematic', clockHz: 1_000_000,
    nodes: [data, part('clk', 'Clock', 120, 240), part('reg', 'Register', 336, 180), part('q', 'Output', 540, 120), led],
    wires: [wire('data', 'reg'), wire('clk', 'reg', 1), wire('reg', 'q'), wire('reg', 'lamp')] })
  const live = page.getByRole('checkbox', { name: 'Live signals', exact: true })
  const q = page.locator('[data-signal="q"]')
  const lampColor = () => canvas.evaluate((c, node) => {
    const ctx = c.getContext('2d'), p = ctx.getTransform().transformPoint({ x: node.x + 4, y: node.y })
    return [...ctx.getImageData(p.x, p.y, 1, 1).data]
  }, led)
  const advance = async () => {
    const edge = Number((await page.locator('#edge-count').textContent()).slice(5))
    await page.waitForFunction(edge => Number(document.querySelector('#edge-count').textContent.slice(5)) > edge + 25_000, edge)
  }
  await q.getByText('0', { exact: true }).waitFor()
  const dark = await lampColor()
  await run.click()
  await advance()
  assert.equal(await q.textContent(), '0', 'Fast keeps the schematic still until live display is enabled')
  await live.check()
  await q.getByText('1', { exact: true }).waitFor()
  const bright = await lampColor()
  assert(bright[1] > dark[1], 'the running register lights its canvas LED')
  await click(data.x, data.y)
  await q.getByText('0', { exact: true }).waitFor()
  assert.deepEqual(await lampColor(), dark, 'the next live update turns the LED off')
  await live.uncheck()
  await advance()
  await click(data.x, data.y)
  await advance()
  assert.equal(await q.textContent(), '0', 'disabling live display freezes the reading while clocks continue')
  await run.click()
  await q.getByText('1', { exact: true }).waitFor()
  assert.deepEqual(await lampColor(), bright, 'Pause synchronizes the final settled schematic')

  // A whole number of clock cycles per batch could always show the same phase.
  await setClock('10000')
  await live.check()
  await run.click()
  for (const phase of ['1', '0', '1']) {
    await page.waitForFunction(bit => document.querySelector('[data-signal="clk"]').textContent === bit, phase)
  }
  await setClock('')
  await click(data.x, data.y)
  await q.getByText('0', { exact: true }).waitFor()
  await run.click()
  await page.waitForFunction(() => document.querySelector('[data-signal="clk"]').textContent ===
    String(Number(document.querySelector('#edge-count').textContent.slice(5)) % 2))
})
console.log('Fast clock passed live Hz and MHz targets, optional live schematic updates, save/reopen, and raster and speaker timing.')
