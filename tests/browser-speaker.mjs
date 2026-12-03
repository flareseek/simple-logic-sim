import assert from 'node:assert/strict'
import { withBrowser } from './browser-session.mjs'

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    // Inspect the buffers actually scheduled on the browser's audio destination.
    window.speakerBlocks = []
    window.speakerStarts = 0
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      const buffer = this.buffer
      window.speakerStarts++
      if (window.speakerBlocks.length < 20) window.speakerBlocks.push({
        rate: buffer.sampleRate, channels: buffer.numberOfChannels,
        samples: Array.from(buffer.getChannelData(0), Math.sign),
      })
      return start.apply(this, args)
    }
    // Numeric speeds schedule held levels on the device clock, across worker batches.
    window.heldSources = []
    const events = new WeakMap()
    const setValue = AudioParam.prototype.setValueAtTime
    AudioParam.prototype.setValueAtTime = function (value, time) {
      if (!events.has(this)) events.set(this, [])
      events.get(this).push({ value, time })
      return setValue.call(this, value, time)
    }
    const startHold = ConstantSourceNode.prototype.start
    ConstantSourceNode.prototype.start = function (...args) {
      if (!events.has(this.offset)) events.set(this.offset, [])
      const source = { levels: events.get(this.offset), context: this.context, ended: false }
      window.heldSources.push(source)
      this.addEventListener('ended', () => { source.ended = true }, { once: true })
      return startHold.apply(this, args)
    }
  })
  await page.goto(origin)
  await page.locator('#examples').click()
  await page.getByRole('button', { name: /Square-wave speaker/ }).click({ timeout: 5000 })
  const toggle = page.locator('#audio-toggle')
  await toggle.getByText('Enable sound').waitFor()
  await page.locator('#speed').selectOption('fast')
  const run = page.locator('#run')
  await run.click()
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.slice(5)) >= 4096)
  assert.equal(await page.evaluate(() => window.speakerBlocks.length), 0, 'a saved speaker starts muted')
  await toggle.click()
  await toggle.getByText('Mute sound').waitFor()
  await page.waitForFunction(() => window.speakerBlocks.flatMap(block => block.samples).length >= 1024)
  const blocks = await page.evaluate(() => window.speakerBlocks)
  assert(blocks.every(block => block.channels === 1 && block.rate === 48000))
  const samples = blocks.flatMap(block => block.samples)
  const transitions = samples.flatMap((s, i) => i && s !== samples[i - 1] ? [i] : [])
  assert(transitions.length >= 30, 'the browser receives both levels of the square wave')
  assert(transitions.every((t, i) => i === 0 || t - transitions[i - 1] === 32),
    'the six dividers produce 750 Hz, including across playback buffers')

  const speed = page.locator('#speed')
  await speed.selectOption('4096')
  await page.waitForFunction(() => window.heldSources.at(-1)?.levels.filter((e, i, levels) =>
    e.value !== 0 && e.value !== levels[i - 1]?.value).length >= 16, undefined, { timeout: 5000 })
  const levels = await page.evaluate(() => window.heldSources.at(-1).levels)
  const changes = levels.filter((e, i) => e.value !== 0 && e.value !== levels[i - 1]?.value)
  assert(changes.every((e, i) => i === 0 || Math.sign(e.value) === -Math.sign(changes[i - 1].value)),
    'the same example drives high and low levels at regular Run speeds')
  // Ignore occasional timer stalls when measuring the target pitch across batches.
  const intervals = changes.slice(1).map((e, i) => e.time - changes[i].time).sort((a, b) => a - b)
  assert(Math.abs(intervals[Math.floor(intervals.length / 2)] - 1 / 64) < 0.001,
    'at 4096 master edges per second, the speaker holds each half of a 32 Hz period for 64 edges')
  await run.click()
  await run.getByText('Run', { exact: true }).waitFor()
  const allHoldsEnded = () => page.waitForFunction(() =>
    window.heldSources.every(source => source.ended || source.context.state === 'closed'))
  await allHoldsEnded()
  await run.click()
  await page.waitForFunction(() => !window.heldSources.at(-1).ended)
  await toggle.click()
  await allHoldsEnded()
  const holds = await page.evaluate(() => window.heldSources.length)
  const mutedAt = Number((await page.locator('#edge-count').innerText()).slice(5))
  await page.waitForFunction(edge => Number(document.querySelector('#edge-count').textContent.slice(5)) > edge + 256, mutedAt)
  assert.equal(await page.evaluate(() => window.heldSources.length), holds, 'the numeric Run stays muted')
  await toggle.click()
  await page.waitForFunction(n => window.heldSources.length > n, holds)
  const previousStarts = await page.evaluate(() => window.speakerStarts)
  await speed.selectOption('fast')
  await allHoldsEnded()
  await page.waitForFunction(n => window.speakerStarts > n, previousStarts)

  await toggle.click()
  await toggle.getByText('Enable sound').waitFor()
  const starts = await page.evaluate(() => window.speakerStarts)
  const edge = Number((await page.locator('#edge-count').innerText()).slice(5))
  await page.waitForFunction(edge => Number(document.querySelector('#edge-count').textContent.slice(5)) > edge + 4096, edge)
  assert.equal(await page.evaluate(() => window.speakerStarts), starts, 'muting silences the running circuit')
  await toggle.click()
  await page.waitForFunction(starts => window.speakerStarts > starts, starts)
  await run.click()
  await run.getByText('Run', { exact: true }).waitFor()
  await page.locator('#examples').click()
  await page.getByRole('button', { name: /Square-wave speaker/ }).click()
  await toggle.getByText('Enable sound').waitFor()
})
console.log('Speaker example delivered 750 Hz in Fast and 32 Hz at 4096 edges/s, including speed changes, pause and mute.')
