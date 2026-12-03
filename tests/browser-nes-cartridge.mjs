// Local end-to-end test for the specified Super Mario Bros. (World) NROM.
// Run npm run test:nes:cartridge from the project root; ROM bytes stay local.
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { withBrowser } from './browser-session.mjs'
import { workbench } from './workbench.mjs'

const path = process.argv[2] ?? 'cartridge/Super Mario Bros. (World).nes'
try { await access(path) }
catch { throw Error('Supply Super Mario Bros. (World).nes using npm run test:nes:cartridge -- "path/to/file.nes"') }

await withBrowser(async (page, version, origin) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(origin)
  await page.locator('#examples').click()
  await page.locator('[data-example="nes"]').click()
  await page.locator('#project-title').getByText('NES · NROM', {exact:true}).waitFor()
  const example = JSON.parse(await readFile(new URL('../examples/nes.logic.json', import.meta.url), 'utf8'))
  const { x, y } = example.nodes.find(n => n.id === 'prg')
  await workbench(page).click(x, y)
  await page.getByRole('button', { name: 'Import ROM image' }).click()
  await page.locator('#cartridge-file').setInputFiles(path)
  await page.locator('#cartridge-summary').getByText(/32 KiB PRG ROM.*vertical/i).waitFor()
  assert.equal(await page.locator('#cartridge-prg').inputValue(), '["prg"]')
  await page.locator('#cartridge-chr').selectOption('["chr"]')
  await page.locator('#cartridge-apply').click()
  await page.locator('#cartridge-dialog').waitFor({state: 'hidden'})
  await page.getByRole('button', {name: 'Play from reset'}).click()

  const screen = page.locator('#player-screen')
  await screen.focus()
  // Check rendered RGB regions: title lettering, WORLD 1-1 intro, then
  // the cloud in the first playfield. Ignore blinking coin and timer digits.
  async function picture(rect, expected) {
    await page.waitForFunction(({rect, expected}) => {
      const data = document.querySelector('#player-screen').getContext('2d').getImageData(...rect).data
      let hash = 0x811c9dc5
      for (let i = 0; i < data.length; i++) if ((i & 3) !== 3) hash = Math.imul(hash ^ data[i], 0x01000193)
      return (hash >>> 0) === expected
    }, {rect, expected}, { timeout: 180000, polling: 30 })
  }
  await picture([40,32,176,88], 0x5439c9e1)
  await page.keyboard.down('Enter')
  await picture([80,80,112,32], 0x6e5b21ef)
  await page.keyboard.up('Enter')
  await picture([132,46,32,28], 0xeb75bd90)
  // The cap's red pixels are initially near x=48 and y=194 on the ground.
  // Both controls must reach the serial port for Mario to cross this window in the air.
  await page.keyboard.down('ArrowRight')
  await page.keyboard.down('x')
  await page.waitForFunction(() => {
    const data = document.querySelector('#player-screen').getContext('2d').getImageData(60, 90, 50, 80).data
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 199 && data[i+1] === 46 && data[i+2] === 0) return true
    }
    return false
  }, undefined, { timeout: 30000, polling: 20 })
  await page.keyboard.up('x')
  await page.keyboard.up('ArrowRight')
  await page.locator('#player-pause').click()
  const frame = await page.locator('#player-status').innerText()
  assert.match(frame, /Paused.*Frame [1-9]/)
  console.log('Chromium ' + version + ' verified ROM import, title, Start, World 1-1, rightward jump and pause (' + frame + ').')
})
