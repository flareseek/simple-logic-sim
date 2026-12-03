import assert from 'node:assert/strict'
import { webkit } from 'playwright-core'
import { withBrowser } from './browser-session.mjs'
import { workbench } from './workbench.mjs'

await withBrowser(async (page, _version, origin) => {
  // Four pixels per frame. Each pixel is the current eight-bit pad mask.
  const nodes = [], wires = []
  function part(id, kind, width, properties={}) {
    nodes.push({id, kind, width, label:id, x:120 + nodes.length*120, y:120, ...properties})
  }
  const pin = (node, pin=0) => ({node,pin})
  function wire(from,to,input=0) { wires.push({from:pin(from),to:pin(to,input),points:[]}) }
  part('dot','Clock',1)
  part('pad','Input',8,{value:'11111111'})
  part('one','Input',2,{value:'01'})
  part('sum','Adder',2)
  part('counter','Register',2)
  part('bits','Splitter',2)
  wire('counter','sum')
  wire('one','sum',1)
  wire('sum','counter')
  wire('dot','counter',1)
  wire('counter','bits')
  const doc = {version:1, name:'Pixel loop', clockHz:120, nodes, wires, runtime:{
    display:{pixel:pin('pad'),strobe:pin('dot'),frame:pin('bits',1)}, controller:'pad',
    audio:{sample:pin('pad'),clock:pin('dot')},
  }}
  await page.goto(origin)
  await workbench(page).uploadCircuit(doc,'pixel-loop.logic.json')
  const open = page.locator('#player-open')
  await open.waitFor()
  await page.locator('#controller-input').focus()
  await page.keyboard.down('x')
  await page.locator('#controller-byte').getByText('00000001').waitFor()
  await open.focus()
  assert.equal(await page.locator('#controller-byte').textContent(), '00000000',
    'focusing Play from reset leaves the editor controller released')
  await page.keyboard.up('x')
  await page.keyboard.press('Enter')
  await page.locator('#circuit-player').waitFor({ timeout: 3000 })
  await page.locator('#player-status').filter({hasText:/Running · Frame [1-9]/}).waitFor()
  const initialPixel = await page.locator('#player-screen').evaluate(canvas =>
    canvas.getContext('2d').getImageData(0,0,1,1).data[0])
  assert.equal(initialPixel, 0, 'the player boots with all buttons released')
  await page.keyboard.down('ArrowRight')
  const firstPixel = value => page.waitForFunction(value =>
    document.querySelector('#player-screen').getContext('2d').getImageData(0,0,1,1).data[0] === value, value)
  await firstPixel(128)
  await page.keyboard.up('ArrowRight')
  await firstPixel(0)
  const status = page.locator('#player-status')
  async function pressAcrossFrame(button) {
    await button.scrollIntoViewIfNeeded()
    const box = await button.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    const label = await button.evaluateHandle(el => el.firstChild)
    const frame = await status.textContent()
    await page.waitForFunction(before => document.querySelector('#player-status').textContent !== before, frame)
    const stillAttached = await label.evaluate(node => node.isConnected)
    await page.mouse.up()
    await label.dispose()
    assert(stillAttached, 'a video frame must preserve the button text being pressed')
  }
  const sound = page.locator('#player-sound')
  for (const next of ['Mute sound', 'Enable sound', 'Mute sound']) {
    await pressAcrossFrame(sound)
    await sound.filter({hasText:next}).waitFor()
  }
  await pressAcrossFrame(page.locator('#player-pause'))
  await status.filter({hasText:/Paused/}).waitFor()
  await page.locator('#player-pause').click()
  await status.filter({hasText:/Running/}).waitFor()
  // An in-flight frame from before Pause cannot contain this new pad input.
  await page.keyboard.down('ArrowLeft')
  await firstPixel(64)
  await page.keyboard.up('ArrowLeft')
  await firstPixel(0)
  await page.keyboard.press('Escape')
  await page.locator('#circuit-player').waitFor({state:'hidden'})
  assert.equal(await page.locator('#edge-count').textContent(),'Edge 0')
  const saved = await workbench(page).save()
  assert.equal(saved.nodes.find(n => n.id === 'pad').value, '11111111')
  await page.locator('#step').click()
  await page.locator('#edge-count').filter({hasText:'Edge 1'}).waitFor()
  // Replacing the clock wire with a derived clock stays supported by the
  // detailed simulator; the binary player diagnoses the incompatible pin.
  part('buffered','Buffer',1)
  wire('dot','buffered')
  doc.wires[3] = {from:pin('buffered'),to:pin('counter',1),points:[]}
  doc.name = 'Derived clock'
  await workbench(page).uploadCircuit(doc,'derived.logic.json')
  await page.locator('#project-title').filter({hasText:'Derived clock'}).waitFor()
  await page.locator('#player-open').click()
  await page.locator('#player-status').filter({hasText:/master clock/}).waitFor()
  assert.ok(await page.locator('#player-pause').isDisabled())
  await page.locator('#player-close').click()
  console.log('Compiled player verified display pixels, keyboard, sound control, pause, editor isolation and derived-clock diagnostics.')
}, { engine: process.argv.includes('--webkit') ? webkit : undefined })
