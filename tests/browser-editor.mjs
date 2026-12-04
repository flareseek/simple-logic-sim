import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';
import { readSavedCircuit, workbench } from './workbench.mjs';
import gatedSr from '../gated-sr-latch.logic.json' with { type: 'json' };

await withBrowser(async (page, _version, origin) => {
  const { canvas, clickSave, save, screenPoint: screen, uploadCircuit, openProjects } = workbench(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1600, height: 960 });
  // Delay delivery of a real Worker result on demand. Keeping its data intact
  // makes the two critical event orderings reproducible on both fast and slow
  // machines, without bypassing the simulator or the pointer handlers.
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          if (!window.holdNextEditorReply) return;
          window.holdNextEditorReply = false;
          event.stopImmediatePropagation();
          window.releaseEditorReply = () => {
            delete window.releaseEditorReply;
            this.dispatchEvent(new MessageEvent('message', { data: event.data }));
          };
        });
      }
    };
  });
  await page.goto(origin);
  assert.equal(await page.evaluate(() => window.isSecureContext), false,
    'Exercise file and component editing as served over ordinary LAN HTTP');
  page.setDefaultTimeout(6000);

  const el = selector => page.locator(selector);
  const holdReply = () => page.evaluate(() => { window.holdNextEditorReply = true; });
  const replyHeld = () => page.waitForFunction(() => !!window.releaseEditorReply);
  const releaseReply = () => page.evaluate(() => window.releaseEditorReply());
  const textIs = async (selector, value) => {
    try {
      await page.waitForFunction(([selector, value]) =>
        document.querySelector(selector)?.textContent.trim() === value, [selector, value]);
    } catch (error) {
      const values = await el(selector).allTextContents();
      throw new Error(selector + ' expected ' + JSON.stringify(value) + ', got ' + JSON.stringify(values), { cause: error });
    }
  };
  const textMatches = (selector, regex) => el(selector).filter({ hasText: regex }).waitFor();
  const counts = (parts, wires) => textMatches('#counts',
    new RegExp('^' + parts + ' components?\\s*·\\s*' + wires + ' wires?$'));
  const signal = (id, value) => textIs('[data-signal="' + id + '"]', value);
  const tool = name => el('[data-tool="' + name + '"]').click();
  const click = async (x, y) => page.mouse.click(...await screen(x, y));
  async function drag(x, y, dx, dy) {
    const start = await screen(x, y);
    const end = await screen(x + dx, y + dy);
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 5 });
    await page.mouse.up();
  }
  async function place(kind, x, y) {
    await el('[data-kind="' + kind + '"]').click();
    await click(x, y);
  }
  async function open(doc) {
    await uploadCircuit(doc, 'schematic.json');
  }
  async function example(kind) {
    await el('#examples').click();
    await el('[data-example="' + kind + '"]').click();
  }
  const ime = await page.context().newCDPSession(page);
  const composing = text => ime.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length,
  });

  await counts(0, 0);
  await textIs('#engine-status', 'Engine ready');
  assert.equal(await el('#speed').inputValue(), '2');
  assert.equal(await el('#speed option[value="4096"]').count(), 1, 'high-speed Run offers 4096 edges per second');
  await el('#rename').click();
  await el('#circuit-name').fill('   ');
  await el('#circuit-name').press('Enter');
  assert(await el('#rename-dialog').isVisible(), 'a whitespace-only name stays open for correction');
  assert.equal(await el('#circuit-name').evaluate(field => field.checkValidity()), false);
  await el('#circuit-name').fill('');
  await composing('회로');
  await page.keyboard.press('Escape');
  assert(await el('#rename-dialog').isVisible(), 'IME cancellation keeps the rename dialog open');
  await composing('회로');
  await page.keyboard.press('Enter');
  assert(await el('#rename-dialog').isVisible(), 'IME confirmation leaves the circuit name editable');
  await ime.send('Input.insertText', { text: '회로' });
  await el('#circuit-name').pressSequentially(' 1');
  const suffix = ' Cafe\u0301 परीक्षण';
  const circuitName = '회로 1' + suffix;
  await ime.send('Input.insertText', { text: suffix });
  await el('#circuit-name').press('Enter');
  await textIs('#project-title', circuitName);
  const [namedFile] = await Promise.all([page.waitForEvent('download'), clickSave()]);
  assert.equal(namedFile.suggestedFilename().normalize('NFC'), circuitName.normalize('NFC') + '.logic.json',
    'the filename retains the accents and vowel marks from the circuit title');
  assert.equal((await readSavedCircuit(namedFile)).name, circuitName);
  await el('#rename').click();
  await el('#circuit-name').fill('Discard this name');
  await el('#rename-dialog button[value="cancel"]').click();
  await el('#rename-dialog').waitFor({ state: 'hidden' });
  await textIs('#project-title', circuitName);

  await page.setViewportSize({ width: 390, height: 844 });
  await el('#show-inspector').click();
  await page.keyboard.press('/');
  assert(await el('#search').evaluate(field => field === document.activeElement && field.checkVisibility()),
    'Search shortcut opens and focuses the component library on narrow screens');
  assert.equal(await el('.inspector').isVisible(), false);
  await composing('게이트');
  await page.keyboard.press('Escape');
  assert(await el('#search').isVisible(), 'cancelling composition keeps the component library open');
  await composing('');
  await el('#search').fill('XOR');
  await el('[data-kind="XOR"]').click();
  assert.equal(await el('.library').isVisible(), false);
  await page.setViewportSize({ width: 1600, height: 960 });
  await el('#search').fill('');
  await tool('select');

  await el('#new').click();
  await textIs('#project-title', 'Untitled circuit');
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  assert(await el('#undo').isDisabled() && await el('#redo').isDisabled(),
    'history shortcuts queued on an empty circuit keep both controls disabled');
  await releaseReply();
  await holdReply();
  await place('LED', 120, 168);
  await replyHeld();
  assert(await el('#undo').isEnabled(), 'toolbar Undo can reverse the first placement while the engine is settling');
  await el('#undo').click();
  await page.evaluate(() => { window.releaseEditorReply(); window.holdNextEditorReply = true; });
  await replyHeld();
  assert(await el('#redo').isEnabled(), 'toolbar Redo can restore a placement while its Undo is settling');
  assert(await el('#undo').isDisabled(), 'the queued Undo consumes the only placement');
  await el('#redo').click();
  await releaseReply();
  await counts(1, 0);
  await canvas.focus();
  await el('#examples').evaluate(button => button.click());
  await el('#example-menu').waitFor();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  assert.deepEqual((await save()).nodes.map(n => n.kind), ['LED'],
    'Examples protects the selected component when activation leaves focus on the canvas');
  await el('#component-label').fill('Indicator');
  await el('#component-label').press('Enter');
  await el('#undo').click();
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await el('#component-label').fill('LED ');
  await el('#component-label').press('Tab');
  assert(await el('#redo').isEnabled(), 'a queued edit can leave the existing Redo branch intact');
  await el('#redo').click();
  await releaseReply();
  assert.equal((await save()).nodes[0].label, 'Indicator');
  await el('#undo').click();
  await el('#undo').click();
  await counts(0, 0);

  // A second placement can be issued while the first is still being simulated.
  await holdReply();
  await place('LED', 120, 168);
  await replyHeld();
  await place('LED', 144, 168);
  await releaseReply();
  await counts(2, 0);
  await el('#undo').click();
  await counts(1, 0);
  await el('#undo').click();
  await counts(0, 0);
  await el('#redo').click();
  await counts(1, 0);
  assert.equal(await el('#component-label').count(), 1,
    'redoing the first placement selects the LED that actually exists in that revision');
  assert.equal(await el('#component-label').inputValue(), 'LED');
  await el('#undo').click();
  await counts(0, 0);

  await holdReply();
  await place('Input', 120, 168);
  await replyHeld();
  await el('[data-kind="NOT"]').click();
  await releaseReply();
  await counts(1, 0);
  assert.equal(await el('[data-kind="NOT"]').getAttribute('aria-pressed'), 'true',
    'Finishing placement must preserve the next selected tool');
  await click(408, 168);
  await counts(2, 0);
  // Editing shortcuts keep their issuance order even with a Worker command in flight.
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await canvas.focus();
  const command = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(command + '+c');
  await page.keyboard.press(command + '+v');
  await page.keyboard.press('r');
  await releaseReply();
  const afterPaste = await save();
  assert.deepEqual(afterPaste.nodes.filter(n => n.kind === 'NOT').map(n => n.rotation ?? 0), [0, 90],
    'rotation immediately after paste acts on the copy and preserves the original');
  await el('#undo').click();
  await el('#undo').click();
  await counts(2, 0);
  const originalGate = afterPaste.nodes.find(n => n.kind === 'NOT');
  await canvas.focus();
  await holdReply();
  await page.keyboard.press(command + '+v');
  await replyHeld();
  await click(originalGate.x, originalGate.y);
  await page.keyboard.press('Delete');
  await releaseReply();
  const remainingGates = (await save()).nodes.filter(n => n.kind === 'NOT');
  assert.equal(remainingGates.length, 1);
  assert.notEqual(remainingGates[0].id, originalGate.id,
    'clicking the original gate during paste makes Delete remove that gate and keep the copy');
  await el('#undo').click();
  await el('#undo').click();
  await counts(2, 0);
  await el('#delete-component').click();
  await counts(1, 0);
  await holdReply();
  await el('#undo').click();
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press('r');
  await el('.signal-row').first().click();
  await releaseReply();
  await counts(2, 0);
  assert.equal(await el('#component-label').inputValue(), 'Input',
    'a later selection survives the completion of Undo');
  assert.equal((await save()).nodes.find(n => n.kind === 'NOT').rotation, 90,
    'a shortcut issued during Undo targets the component being restored');
  await el('#undo').click();
  await place('Output', 648, 168);
  await place('Output', 408, 336);
  await counts(4, 0);
  const signalRows = el('.signal-row');
  await signalRows.first().click();
  await holdReply();
  await el('#component-width').fill('2');
  const secondRow = await signalRows.nth(1).boundingBox();
  await page.mouse.move(secondRow.x + secondRow.width / 2, secondRow.y + secondRow.height / 2);
  await page.mouse.down();
  await replyHeld();
  await releaseReply();
  await textMatches('#properties small', /2-bit/);
  await page.mouse.up();
  assert.equal(await el('#component-label').inputValue(), 'Output',
    'a topology update between pressing and releasing a signal row preserves the click');
  await signalRows.first().click();
  await el('#component-width').fill('1');
  await el('#component-width').press('Enter');
  await textMatches('#properties small', /1-bit/);
  await signalRows.first().click();
  await el('#component-label').fill('Source');
  await signalRows.nth(1).click();
  assert.equal(await el('#component-label').inputValue(), 'Output',
    'Clicking another signal while committing a label switches inspection on the first click');
  await el('#delete-component').click();
  await counts(3, 0);
  await place('Output', 648, 168);
  await counts(4, 0);
  const signalNames = await signalRows.locator('span').allTextContents();
  assert.equal(new Set(signalNames).size, signalNames.length,
    'Deleting a probe and placing its replacement gives each signal a distinct default label');
  const { nodes: unwired } = await save();
  const inputPin = pinPosition(unwired.find(n => n.kind === 'Input'), 'out');
  const inverter = unwired.find(n => n.kind === 'NOT');
  const mainSink = pinPosition(unwired.find(n => n.x === 648), 'in');
  const branchSink = pinPosition(unwired.find(n => n.y === 336), 'in');
  await tool('wire');
  await holdReply();
  await click(...inputPin); await click(...pinPosition(inverter, 'in'));
  await replyHeld();
  await click(...pinPosition(inverter, 'out')); // Start the next wire while the first wire is settling.
  await releaseReply(); await counts(4, 1);
  await click(...mainSink); await counts(4, 2);
  // Branch from the middle of an existing segment, then choose the new sink.
  await click(264, 168); await click(...branchSink);
  await counts(4, 3);

  const built = await save();
  const source = built.nodes.find(n => n.kind === 'Input').id;
  const inverted = built.nodes.find(n => n.x === 648).id;
  const tapped = built.nodes.find(n => n.y === 336).id;
  const tapWire = built.wires.find(w => w.to.node === tapped);
  assert.equal(tapWire.from.node, source);
  assert(tapWire.points.some(p => p.x === 264 && p.y === 168));
  await signal(inverted, '1'); await signal(tapped, '0');
  await tool('select'); await click(120, 168);
  await signal(inverted, '0'); await signal(tapped, '1');

  // A width mismatch or an exact duplicate leaves the original connections in place.
  await place('Splitter', 660, 336);
  const splitter = (await save()).nodes.find(n => n.kind === 'Splitter');
  await tool('wire');
  await click(...inputPin); await click(...pinPosition(splitter, 'in'));
  await textMatches('#toast', /width|bits/i);
  await page.keyboard.press('Escape');
  await click(...inputPin); await click(...branchSink);
  await textMatches('#toast', /already|duplicate/i);
  await counts(5, 3);
  await page.keyboard.press('Escape');
  await tool('select'); await click(660, 336);
  await el('#delete-component').click();
  await counts(4, 3);

  await el('#zoom-in').click();
  assert.notEqual(await el('#zoom-label').innerText(), '100%');
  const oldPosition = await screen(120, 168);
  await tool('pan'); await drag(264, 260, 48, 24);
  const newPosition = await screen(120, 168);
  assert(newPosition[0] > oldPosition[0] + 20 && newPosition[1] > oldPosition[1] + 10);
  const savedBranch = await save();
  await open({ ...savedBranch, name: 'Branch round trip' });
  await textIs('#project-title', 'Branch round trip');
  await signal(inverted, '0'); await signal(tapped, '1');
  assert.deepEqual((await save()).wires, savedBranch.wires);

  // Two deletes may be queued while both wires still occupy their old slots.
  const parallels = {version:1, name:'Parallel wires', nodes:[], wires:[]};
  for (let i=0; i<3; i++) {
    parallels.nodes.push({id:'i'+i,kind:'Input',width:1,value:'1',x:120,y:120+i*120,label:'I'+i});
    parallels.nodes.push({id:'o'+i,kind:'Output',width:1,x:408,y:120+i*120,label:'O'+i});
    parallels.wires.push({from:{node:'i'+i,pin:0},to:{node:'o'+i,pin:0},points:[]});
  }
  await open(parallels); await counts(6,3);
  await el('[data-signal="o0"]').click();
  await canvas.focus();
  await page.keyboard.press('Shift+F10');
  await el('#canvas-menu').getByRole('menuitem', { name: 'Delete', exact: true }).waitFor();
  await page.keyboard.press('Control+Backspace');
  await canvas.focus();
  await page.keyboard.press('Shift+Delete');
  assert.deepEqual(await save(), parallels, 'modified Delete and Backspace must preserve the component and its wire');
  await canvas.focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Delete');
  await counts(5, 2);
  await el('#undo').click();
  await counts(6, 3);
  await canvas.focus();
  await page.keyboard.press(command + '+c');
  await click(264, 120);
  await holdReply();
  await page.keyboard.press(command + '+v');
  await replyHeld();
  await page.keyboard.press('Delete');
  await releaseReply();
  assert.deepEqual(await save(), parallels,
    'Delete after Paste removes the pasted component and preserves the previously selected wire');
  await holdReply(); await click(264,120); await page.keyboard.press('Delete'); await replyHeld();
  await click(264,360); await page.keyboard.press('Delete'); await releaseReply();
  const remaining = await save();
  assert.deepEqual(remaining.wires,[parallels.wires[1]],'Queued deletions must remove the selected wires');

  await click(264,240);
  await el('#fit').click();
  await page.keyboard.press('Delete');
  await counts(6, 0);
  await el('#undo').click();
  await counts(6, 1);

  // Escape still cancels a wire after a zoom button takes focus from the board.
  await tool('wire');
  await click(...pinPosition(parallels.nodes[0], 'out'));
  await el('#zoom-in').click();
  await page.keyboard.press('Escape');
  await click(...pinPosition(parallels.nodes[1], 'in'));
  assert.deepEqual((await save()).wires, remaining.wires, 'Escape after zoom cancelled the unfinished wire');
  await tool('select');

  // An action on the outgoing canvas cannot edit a new file with matching IDs.
  await holdReply(); await open({...parallels,name:'Replacement'}); await replyHeld();
  const outgoingDownload = page.waitForEvent('download');
  await clickSave();
  await click(120,120);
  await el('#rename').click();
  await el('#circuit-name').fill('Outgoing circuit title');
  await releaseReply();
  assert.deepEqual(await readSavedCircuit(await outgoingDownload), remaining, 'Save exports the circuit visible when clicked');
  await textIs('#project-title', 'Replacement');
  if (await el('#rename-dialog').isVisible()) await el('#circuit-name').press('Enter');
  const replacement = await save();
  assert.equal(replacement.name,'Replacement', 'An outgoing rename dialog cannot rename the next circuit');
  assert.equal(replacement.nodes[0].value,'1','Prior document input toggle leaked into a replacement file');

  await el('[data-signal="i0"]').click();
  await holdReply(); await open(replacement); await replyHeld();
  await el('#component-label').fill('Draft in the outgoing file');
  await releaseReply();
  await el('#component-label').waitFor({ state: 'detached' });
  assert.deepEqual(await save(), replacement,
    'an inspector draft still focused when Open completes cannot overwrite a matching ID in the next file');
  assert(await el('#undo').isDisabled(), 'the replacement file starts with a clean history');

  // Include edits issued before Open, even when the old view has not drawn them yet.
  const openFiles = await openProjects();
  const outgoingId = await openFiles.and(el('[aria-current="true"]')).getAttribute('data-project-id');
  await page.keyboard.press('Escape');
  await holdReply(); await click(120,120); await replyHeld();
  await open({ ...parallels, name: 'Next file' });
  const editedDownload = page.waitForEvent('download');
  await clickSave();
  await releaseReply();
  const editedFile = await editedDownload;
  const editedCircuit = await readSavedCircuit(editedFile);
  assert.equal(editedFile.suggestedFilename(), 'Replacement.logic.json');
  assert.equal(editedCircuit.nodes[0].value, '0', 'The outgoing download includes the pending input change');
  await textIs('#project-title', 'Next file');
  await (await openProjects()).and(el('[data-project-id="' + outgoingId + '"]')).click();
  await textIs('#project-title', 'Replacement');
  assert.deepEqual(await save(), editedCircuit, 'switching back restores the input edit queued before Open');

  // Properties are edited through the inspector and the canonical bits are
  // saved with the chosen width, including partial unknowns.
  await open({
    version: 1, name: 'Editable input',
    nodes: [{id:'bus',kind:'Input',width:4,value:'0101',x:200,y:200,label:'Bus'},
      {id:'shift',kind:'Shifter',width:8,x:452,y:200,label:'Shift'}], wires: [],
  });
  await textIs('#project-title', 'Editable input');
  await tool('select'); await click(200, 200);
  // Opening Runtime I/O commits the focused Data Bits field. The controller
  // list must include the newly eligible input once the Worker settles it.
  await holdReply();
  await el('#component-width').fill('8');
  await el('#runtime-setup').click();
  await replyHeld();
  await releaseReply();
  await el('#runtime-dialog').waitFor({ state: 'visible' });
  assert.deepEqual(await el('#controller-binding option').evaluateAll(options => options.map(o => o.value)),
    ['', 'bus'], 'runtime setup uses the committed 8-bit input');
  await el('#runtime-cancel').click();
  await el('#undo').click();
  await textMatches('#properties small', /4-bit/);
  async function holdSecondEdit(first, second) {
    await holdReply();
    await first();
    await replyHeld();
    await second();
    // Deliver the first change while the second change is still pending.
    await page.evaluate(() => { window.releaseEditorReply(); window.holdNextEditorReply = true; });
    await replyHeld();
  }
  const increment = () => el('#component-width').press('ArrowUp');
  await holdSecondEdit(increment, increment);
  await increment();
  await releaseReply();
  assert.equal((await save()).nodes[0].width, 7, 'three width increments survive delayed Worker replies');
  await click(452, 200);
  const mode = el('#arithmetic-mode');
  await holdSecondEdit(() => mode.selectOption('logical-right'), () => mode.selectOption('arithmetic-right'));
  assert.equal(await mode.inputValue(), 'arithmetic-right', 'the latest selected shift mode stays visible');
  await releaseReply();
  assert.equal((await save()).nodes[1].shiftType, 'arithmetic-right');
  await click(200, 200);
  await el('#component-label').fill('');
  await composing('입력');
  await page.keyboard.press('Enter');
  assert(await el('#component-label').evaluate(f => f === document.activeElement),
    'confirming a Korean composition keeps the component label focused');
  await ime.send('Input.insertText', { text: '입력' });
  await el('#component-label').pressSequentially(' A');
  await el('#component-label').press('Enter');
  await page.getByTitle('Inspect 입력 A', { exact: true }).waitFor();
  await el('#component-label').fill('Data');
  await el('#component-label').press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'component-width',
    'Tab after editing a label keeps focus on the bit width');
  await holdReply();
  await el('#component-width').fill('8');
  await el('#component-width').press('Tab');
  await replyHeld();
  await page.keyboard.type('0xA');
  await releaseReply();
  await textMatches('#properties small', /8-bit/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'component-value',
    'Applying a width change keeps the next field focused');
  assert((await el('#component-value').inputValue()).includes('0xA'), 'An edit started during the width change survives');
  await el('#component-value').fill('0xA5');
  await el('#component-value').press('Tab');
  await signal('bus', '10100101');
  await holdReply();
  await el('#component-value').fill('00000000');
  await el('#component-value').press('Enter');
  await replyHeld();
  await el('#component-value').fill('10100101');
  await releaseReply();
  await signal('bus', '00000000');
  assert.equal(await el('#component-value').inputValue(), '10100101',
    'a previous Worker reply preserves the value the user has just retyped');
  await el('#component-value').press('Enter');
  await signal('bus', '10100101');
  await el('#component-value').fill('0X01001X'); await el('#component-value').press('Tab');
  await signal('bus', '0X01001X');
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await el('#component-value').fill('2');
  await el('#component-value').press('Tab');
  await el('#component-size').fill('125');
  await el('#component-size').press('Tab');
  let downloads = 0;
  const countDownload = () => downloads++;
  page.on('download', countDownload);
  await clickSave();
  await releaseReply();
  await textIs('#edge-count', 'Edge 1');
  assert.match(await el('#toast').textContent(), /binary digits/i,
    'Save must preserve the validation error when a tabbed-out edit is still queued');
  const bus = (await save()).nodes[0];
  page.off('download', countDownload);
  assert.equal(downloads, 1, 'only the second Save downloads the validated circuit');
  assert.equal(bus.sizePercent, 125);
  assert.deepEqual([bus.width, bus.value, bus.label], [8, '0X01001X', 'Data']);

  // Alternate spelling of the saved value and confirming the existing title leave the file clean.
  await el('#component-value').fill('0b' + bus.value); await el('#component-value').press('Enter');
  await el('#rename').click(); await el('#circuit-name').press('Enter');
  await el('#examples').click();
  await el('[data-example="latch"]').focus();
  await page.keyboard.down('Enter');
  await textIs('#project-title', 'NAND latch');
  await page.keyboard.down('Enter'); // The same physical key repeats after selection returns focus.
  await page.keyboard.up('Enter');
  assert(await el('#example-menu').isHidden(), 'holding Enter on an example leaves the menu closed');
  await page.keyboard.press('Enter');
  assert(await el('#example-menu').isVisible(), 'pressing Enter again reopens Examples');
  await page.keyboard.press('Escape');
  await signal('q', '1'); await signal('nq', '0');
  await tool('select'); await click(100, 128); // Release active-low Set.
  await signal('s', '1'); await signal('q', '1');
  await drag(344, 140, 36, -24);
  await signal('q', '1'); await signal('nq', '0');
  const held = await save();
  assert.notEqual(held.nodes.find(n => n.id === 'q-gate').x, 344);
  await place('Output', 600, 252);
  await counts(7, 6);
  await signal('q', '1'); await signal('nq', '0');
  const probe = (await save()).nodes.find(n => n.x === 600 && n.y === 252);
  const driver = held.nodes.find(n => n.id === 'q-gate');
  await tool('wire');
  await click(...pinPosition(driver, 'out')); await click(...pinPosition(probe, 'in'));
  await counts(7, 7); await signal(probe.id, '1');
  await el('[data-signal="' + probe.id + '"]').click();
  await el('#delete-component').click(); await counts(6, 6);
  await signal('q', '1'); await signal('nq', '0');
  await tool('select');
  await open({ ...held, wires: [{ from: {node:'missing',pin:0}, to:{node:'q',pin:0}, points:[] }] });
  await textMatches('#toast', /missing|unknown/i);
  await signal('q', '1'); assert.deepEqual(await save(), held);
  await open(held);
  await signal('q', 'X'); await signal('nq', 'X');

  const clock = {
    version: 1, name: 'Clock inverter',
    nodes: [
      {id:'c',kind:'Clock',width:1,x:120,y:144,label:'Clock'},
      {id:'not',kind:'NOT',width:1,x:360,y:144,label:'Invert'},
      {id:'out',kind:'Output',width:1,x:600,y:144,label:'Probe'},
    ],
    wires: [
      {from:{node:'c',pin:0},to:{node:'not',pin:0},points:[]},
      {from:{node:'not',pin:0},to:{node:'out',pin:0},points:[]},
    ],
  };
  await open(clock);
  await signal('c','0'); await signal('out','1');
  await el('#step').click(); await textIs('#edge-count','Edge 1');
  await signal('c','1'); await signal('out','0');
  const clockAtHigh = await save();
  await place('Output', 600, 288); await counts(4, 2);
  await textIs('#edge-count','Edge 1'); await signal('c','1');
  const clockSink = (await save()).nodes.find(n => n.y === 288);
  await el('#run').click();
  await tool('wire');
  await click(...pinPosition(clock.nodes[0], 'out'));
  await click(...pinPosition(clockSink, 'in'));
  await counts(4,3);
  await textIs('#run-status', 'Running');
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.split(' ').pop()) >= 2);
  await el('#run').click(); await save();
  await open(clockAtHigh); await textIs('#edge-count','Edge 0'); await signal('out','1');

  // Capture the actual number of automatic edges, then replay precisely that
  // many manual edges. The result is independent of browser timer granularity.
  await el('#speed').selectOption('8');
  await el('#run').click();
  await page.waitForFunction(() => Number(document.querySelector('#edge-count').textContent.split(' ').at(-1)) >= 3);
  await el('#run').click(); await textMatches('#run-status', /Paused/i);
  await save(); // Wait for an edge already in flight when Pause was clicked.
  const edges = Number((await el('#edge-count').innerText()).split(' ').at(-1));
  const autoClock = await el('[data-signal="c"]').innerText();
  const autoOut = await el('[data-signal="out"]').innerText();
  assert.equal(autoClock, String(edges % 2)); assert.equal(autoOut, String(1 - edges % 2));
  await open(clockAtHigh); await textIs('#edge-count', 'Edge 0');
  for (let edge = 1; edge <= edges; edge++) {
    await el('#step').click(); await textIs('#edge-count', 'Edge ' + edge);
  }
  await signal('c', autoClock); await signal('out', autoOut);
  // A clock edge can start an oscillation. Automatic progression must stop
  // at that edge and a source edit must allow the same circuit to recover.
  await open({
    version:1, name:'Gated feedback',
    nodes:[
      {id:'en',kind:'Input',width:1,value:'1',x:120,y:108,label:'Enable'},
      {id:'clk',kind:'Clock',width:1,x:120,y:252,label:'Clock'},
      {id:'gate',kind:'AND',width:1,x:360,y:168,label:'Gate'},
      {id:'q',kind:'NAND',width:1,x:564,y:168,label:'Feedback'},
      {id:'probe',kind:'Output',width:1,x:780,y:168,label:'Probe'},
    ],
    wires:[
      {from:{node:'en',pin:0},to:{node:'gate',pin:0},points:[]},
      {from:{node:'clk',pin:0},to:{node:'gate',pin:1},points:[]},
      {from:{node:'gate',pin:0},to:{node:'q',pin:0},points:[]},
      {from:{node:'q',pin:0},to:{node:'q',pin:1},points:[]},
      {from:{node:'q',pin:0},to:{node:'probe',pin:0},points:[]},
    ],
  });
  await signal('probe','1'); await textIs('#edge-count','Edge 0');
  await el('#run').click(); await textMatches('#run-status', /oscillat/i);
  await textIs('#run span','Run'); await textIs('#edge-count','Edge 1');
  await tool('select'); await click(120,108);
  await signal('en','0'); await signal('probe','1');
  await textMatches('#run-status', /Paused/i);
  await textIs('#edge-count','Edge 1');

  await page.goto(origin + '/?example=gated-sr');
  await textIs('#project-title', gatedSr.name);
  assert.deepEqual(await save(), gatedSr);
  const portsTopToBottom = kind => gatedSr.nodes.filter(node => node.kind === kind)
    .sort((a, b) => a.y - b.y);
  const [upperInput, lowerInput] = portsTopToBottom('Input');
  const [upperOutput, lowerOutput] = portsTopToBottom('Output');
  async function outputs(q, nq) {
    await signal(upperOutput.id, q);
    await signal(lowerOutput.id, nq);
  }
  async function setLatchInput(input, value) {
    await el('[data-signal="' + input.id + '"]').click();
    await el('#component-value').fill(value);
    await el('#component-value').press('Enter');
    await signal(input.id, value);
  }
  await signal(upperInput.id, '1'); await signal(lowerInput.id, '0');
  await outputs('X', 'X');
  await el('#step').click(); await outputs('1', '0');
  assert.deepEqual([upperInput.label, lowerInput.label], ['S (Set)', 'R (Reset)']);
  assert.deepEqual([upperOutput.label, lowerOutput.label], ['Q', 'Q̅']);
  await el('#step').click(); await outputs('1', '0');
  await setLatchInput(upperInput, '0'); await outputs('1', '0');
  await setLatchInput(lowerInput, '1'); await outputs('1', '0');
  await el('#step').click(); await outputs('0', '1');
  await setLatchInput(lowerInput, '0'); await outputs('0', '1');
  await setLatchInput(upperInput, '1'); await outputs('1', '0');
  await setLatchInput(lowerInput, '1'); await outputs('0', '0');
  await el('#step').click(); await outputs('X', 'X');
  await textIs('#edge-count', 'Edge 4'); await textIs('#run-status', 'Paused');
  assert.equal(await el('#step').isEnabled(), true);
  await setLatchInput(upperInput, '0');
  await el('#step').click(); await outputs('0', '1');
  await save();
  await example('gated-sr'); await textIs('#edge-count', 'Edge 0');
  assert.deepEqual(await save(), gatedSr);

  // Set the latch, close its clock, then change both controls. Reloading the
  // engine during a layout edit would lose the stored 1 and reset Edge 2.
  await el('#step').click(); await outputs('1', '0');
  await el('#step').click(); await textIs('#edge-count', 'Edge 2');
  await setLatchInput(upperInput, '0'); await setLatchInput(lowerInput, '1');
  // Committing the current width written with a leading zero must preserve the held bit and clock.
  await el('#component-width').fill('01');
  await el('#component-width').press('Enter');
  await save();
  await textIs('#edge-count', 'Edge 2'); await outputs('1', '0');
  assert.equal(await el('#component-width').inputValue(), '1');
  const beforeMove = await save();
  function checkTranslation(before, after, selected, dx, dy) {
    assert.deepEqual(after.nodes.map(n => n.id), before.nodes.map(n => n.id));
    for (const [i, node] of before.nodes.entries()) {
      const expected = selected.has(node.id) ? { ...node, x: node.x + dx, y: node.y + dy } : node;
      assert.deepEqual(after.nodes[i], expected, 'position and settings of ' + node.label);
    }
    assert.deepEqual(after.wires, before.wires.map(wire => {
      if (!selected.has(wire.from.node) || !selected.has(wire.to.node)) return wire;
      return { ...wire, points: wire.points.map(p => ({ x: p.x + dx, y: p.y + dy })) };
    }), 'internal bends translate, boundary bends and endpoints stay connected');
  }
  const leftBank = new Set(beforeMove.nodes.filter(n => ['Input', 'Clock', 'AND'].includes(n.kind)).map(n => n.id));
  await tool('select');
  // Navigate with the latch holding its bit, then select and move gates in the new viewport.
  const anchor = await screen(396, 396);
  const zoom = await el('#zoom-label').innerText();
  const oldView = await canvas.evaluate(c => c.getContext('2d').getTransform().toString());
  await page.mouse.move(...anchor);
  await page.mouse.wheel(24, 18);
  await page.waitForFunction(old => document.querySelector('#schematic').getContext('2d')
    .getTransform().toString() !== old, oldView);
  const panned = await screen(396, 396);
  assert(Math.abs(panned[0] - anchor[0] + 24) < 1 && Math.abs(panned[1] - anchor[1] + 18) < 1,
    'two-axis scrolling moves the circuit by the reported pixel deltas');
  await textIs('#zoom-label', zoom);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -12);
  await page.keyboard.up('Control');
  await page.waitForFunction(previous => parseFloat(document.querySelector('#zoom-label').textContent) > previous,
    parseFloat(zoom));
  await drag(504, 540, -384, -276); // Enclose the sources and both AND gates from bottom right.
  await drag(upperInput.x, upperInput.y, 36, -24);
  const partialMove = await save();
  checkTranslation(beforeMove, partialMove, leftBank, 36, -24);
  await outputs('1', '0'); await textIs('#edge-count', 'Edge 2');

  // The platform's select-all shortcut edits text when an inspector field has focus.
  await el('[data-signal="' + upperInput.id + '"]').click();
  const label = el('#component-label');
  await label.focus();
  await label.press('ControlOrMeta+a');
  assert.deepEqual(await label.evaluate(field => [field.selectionStart, field.selectionEnd]),
    [0, upperInput.label.length]);
  await label.press('Delete');
  assert.equal(await label.inputValue(), '');
  await counts(9, 10);
  await label.fill(upperInput.label);
  await canvas.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await drag(upperOutput.x, upperOutput.y, -24, 48);
  const wholeMove = await save();
  checkTranslation(partialMove, wholeMove, new Set(partialMove.nodes.map(n => n.id)), -24, 48);
  await outputs('1', '0'); await textIs('#edge-count', 'Edge 2');
  await open(wholeMove); await textIs('#edge-count', 'Edge 0');
  assert.deepEqual(await save(), wholeMove, 'group layout survives a file round trip');
  await el('#step').click(); await outputs('0', '1');
  await drag(516, 564, -384, -276);
  await page.keyboard.press('Delete');
  await counts(4, 4);
  const afterDelete = await save();
  assert.deepEqual(afterDelete.nodes, wholeMove.nodes.filter(n => !leftBank.has(n.id)));
  assert.deepEqual(afterDelete.wires, wholeMove.wires.filter(w =>
    !leftBank.has(w.from.node) && !leftBank.has(w.to.node)));

  // Regression for the actual wiring mistake: each NOR drives its own spare input.
  const selfWired = structuredClone(gatedSr);
  selfWired.name = 'Direct NOR feedback';
  const feedbackGates = selfWired.nodes.filter(n => n.kind === 'NOR');
  const norIds = new Set(feedbackGates.map(n => n.id));
  feedbackGates[0].label = 'Upper NOR';
  feedbackGates[1].label = 'Lower NOR';
  selfWired.nodes.find(n => n.label === lowerInput.label).value = '1';
  for (const wire of selfWired.wires) {
    if (norIds.has(wire.from.node) && norIds.has(wire.to.node)) wire.from.node = wire.to.node;
  }
  await open(selfWired); await textIs('#project-title', selfWired.name);
  await el('#step').click(); await textIs('#edge-count', 'Edge 1');
  await el('#step').click(); await textIs('#run-status', 'Oscillating');
  assert.match(await el('#engine-status').getAttribute('title'), /NOR.*own.*input.*other NOR/i);
  const diagnostics = () => el('#engine-status').getAttribute('title');
  assert((await diagnostics()).includes('Lower NOR'), 'both independent oscillators appear in the wiring diagnostic');
  await click(feedbackGates[0].x, feedbackGates[0].y);
  await el('#component-label').fill('Upper feedback');
  await el('#component-label').press('Enter');
  assert((await diagnostics()).includes('Upper feedback'), 'renaming a paused oscillator updates its diagnostic');
  assert.equal(await el('#toast').textContent(), await diagnostics());
  await el('#undo').click();
  assert((await diagnostics()).includes('Upper NOR'), 'undo restores the name in the diagnostic');
  await el('#redo').click();
  assert((await diagnostics()).includes('Upper feedback'), 'redo restores the name in the diagnostic');
  await save();

  await open({ ...parallels, name: 'Queued editing', nodes: parallels.nodes.slice(0, 2),
    wires: parallels.wires.slice(0, 1) });
  await textIs('#project-title', 'Queued editing');
  await el('[data-signal="o0"]').click();
  await el('#delete-component').click();
  await counts(1, 0);
  await el('[data-signal="i0"]').click();
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press(command + '+z');
  await page.keyboard.press('r');
  await page.keyboard.press(command + '+c');
  await page.keyboard.press(command + '+v');
  await el('[data-signal="i0"]').click(); // This later click must still win in the inspector.
  await releaseReply();
  const queued = await save();
  assert.deepEqual(queued.nodes.map(n => [n.kind, n.rotation ?? 0]),
    [['Input', 0], ['Output', 90], ['Output', 90]],
    'rotation and copy after a queued Undo act on the restored output');
  assert.equal(await el('#component-label').inputValue(), 'I0');
  assert.deepEqual(queued.wires, parallels.wires.slice(0, 1));

  await holdReply();
  await el('#step').click();
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press(command + '+v');
  await page.keyboard.press(command + '+a');
  await page.keyboard.press('Delete');
  await releaseReply();
  assert.deepEqual((await save()).nodes, [], 'Select all includes a paste issued before it');
  await el('#undo').click();
  await counts(4, 1);
  assert.equal(await el('#properties h3').innerText(), '4 components selected');
  await el('#redo').click();
  await counts(0, 0);
  await holdReply();
  await el('#step').click();
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press(command + '+z');
  await page.keyboard.press('Delete');
  await releaseReply();
  assert.deepEqual((await save()).nodes, [], 'Delete can act on a queued selection while the board is empty');
  await el('#undo').click();
  await counts(4, 1);
  await el('[data-signal="i0"]').click();
  await canvas.focus();
  await page.keyboard.press(command + '+c');
  await holdReply();
  await page.keyboard.press('Delete');
  await replyHeld();
  await page.keyboard.down('Shift');
  try { await click(parallels.nodes[1].x, parallels.nodes[1].y); } finally { await page.keyboard.up('Shift'); }
  await page.keyboard.press(command + '+c');
  await page.keyboard.press(command + '+v');
  await releaseReply();
  const survivingSelection = await save();
  assert.equal(survivingSelection.nodes.at(-1).kind, 'Output',
    'copy keeps the surviving component of a selection made during a pending deletion');

  await open({ ...parallels, name: 'Copy source' });
  await textIs('#project-title', 'Copy source');
  await holdReply();
  await open({ version: 1, name: 'Copy destination', nodes: [], wires: [] });
  await replyHeld();
  await canvas.focus();
  await page.keyboard.press(command + '+a');
  await page.keyboard.press(command + '+c');
  await el('[data-signal="o0"]').click();
  await releaseReply();
  await textIs('#project-title', 'Copy destination');
  await canvas.focus();
  await page.keyboard.press(command + '+v');
  const transferred = await save();
  assert.deepEqual(transferred.nodes.map(n => n.label), parallels.nodes.map(n => n.label),
    'copy from the visible outgoing circuit replaces the previous clipboard');
  assert.equal(transferred.wires.length, parallels.wires.length);

  await page.goto(origin + '/?example=rom-to-ram');
  await signal('out', '00000000');
  await click(336, 120);
  await el('#edit-memory').click();
  const memoryDialog = el('#memory-dialog');
  const memoryWords = el('#memory-words');
  await memoryWords.fill('0: 42');
  await holdReply();
  await memoryDialog.getByRole('button', { name: 'Apply' }).click();
  await replyHeld();
  await page.keyboard.press('Escape');
  assert(await memoryDialog.isVisible(), 'Escape cannot discard a memory edit already being applied');
  assert(await memoryDialog.getByRole('button', { name: 'Cancel' }).isDisabled());
  assert.equal(await memoryWords.isEditable(), false, 'new keystrokes cannot be silently lost during Apply');
  await releaseReply();
  await memoryDialog.waitFor({ state: 'hidden' });
  await textIs('#component-signal', '01000010');
  await el('#edit-memory').click();
  assert(await memoryWords.isEditable());
  await memoryWords.fill('0: FF');
  await composing('ㅎ');
  await page.keyboard.press('Escape');
  assert(await memoryDialog.isVisible(), 'cancelling IME composition preserves the memory draft');
  await composing('');
  await page.keyboard.press('Escape');
  await memoryDialog.waitFor({ state: 'hidden' });
  assert.equal((await save()).nodes.find(n => n.kind === 'ROM').contents[0], '01000010');

  // The 2 Hz selector gives one edge every 500 ms including the Worker's time.
  const clockOrigin = Date.UTC(2025, 0, 1);
  await page.clock.install({ time: clockOrigin });
  await page.goto(origin + '/?example=d-latch');
  await signal('clk', '0');
  await page.clock.pauseAt(clockOrigin + 60_000);

  // Release controls held over a file replacement. Both files use the same
  // toolbar, but the press belongs to the circuit visible when it began.
  await el('#run').evaluate(button => button.click());
  await holdReply();
  await open(gatedSr);
  await replyHeld();
  await el('#run').focus();
  await page.keyboard.down('Space');
  await releaseReply();
  await textIs('#project-title', gatedSr.name);
  await page.keyboard.up('Space');
  assert.equal(await el('#run-status').innerText(), 'Paused', 'releasing Pause keeps the newly opened circuit paused');
  assert(await el('#run').evaluate(button => button === document.activeElement), 'Run keeps keyboard focus');
  await page.keyboard.press('Space');
  await textIs('#run-status', 'Running');
  await page.keyboard.press('Enter');
  await textIs('#run-status', 'Paused');

  await holdReply();
  await el('#file').setInputFiles('examples/d-flip-flop.logic.json');
  await replyHeld();
  await el('#step').focus();
  await page.keyboard.down('Space');
  await page.keyboard.down('Enter');
  await releaseReply();
  await textIs('#project-title', 'D flip-flop');
  await page.keyboard.down('Enter'); // A held Enter repeats keydown and activates a native button again.
  await page.keyboard.up('Enter');
  await page.keyboard.up('Space');
  await save();
  assert.equal(await el('#edge-count').innerText(), 'Edge 0', 'held clock keys cannot step a replacement circuit');
  await el('#step').focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await textIs('#edge-count', 'Edge 2');

  await holdReply();
  await el('#file').setInputFiles('examples/d-latch.logic.json');
  await replyHeld();
  const stepButton = await el('#step').boundingBox();
  await page.mouse.move(stepButton.x + stepButton.width / 2, stepButton.y + stepButton.height / 2);
  await page.mouse.down();
  await releaseReply();
  await textIs('#project-title', 'D latch');
  await page.mouse.up();
  await save();
  assert.equal(await el('#edge-count').innerText(), 'Edge 0', 'releasing Step leaves the new circuit at its initial edge');

  await holdReply();
  await el('#run').evaluate(button => button.click());
  await page.clock.runFor(500);
  await replyHeld();
  await page.clock.runFor(300);
  await releaseReply();
  await signal('clk', '1');
  await page.clock.runFor(199);
  assert.equal(await el('#edge-count').textContent(), 'Edge 1');
  const pauseLabel = await el('#run span').boundingBox();
  await page.mouse.move(pauseLabel.x + pauseLabel.width / 2, pauseLabel.y + pauseLabel.height / 2);
  await page.mouse.down();
  await page.clock.runFor(1);
  await textIs('#edge-count', 'Edge 2');
  await signal('clk', '0');
  await page.mouse.up();
  assert.equal(await el('#run span').textContent(), 'Run', 'Pause registers a click spanning a clock edge');
  await page.clock.runFor(500);
  assert.equal(await el('#edge-count').textContent(), 'Edge 2');

  // Count rising edges with eight cascaded T flip-flops. A batch must let
  // every carry settle before beginning its next clock transition.
  const counterNode = (id, kind, x, y, extra = {}) => ({ id, label: id, kind, x, y, width: 1, ...extra });
  const counterWire = (from, out, to, input) => ({ from: { node: from, pin: out }, to: { node: to, pin: input }, points: [] });
  const counterNodes = [counterNode('clk', 'Clock', 96, 96), counterNode('one', 'Input', 96, 192, { value: '1' }),
    counterNode('word', 'Joiner', 1200, 144, { width: 8 }), counterNode('count', 'Output', 1368, 144, { width: 8 })];
  const counterWires = [counterWire('word', 0, 'count', 0)];
  for (let bit = 0; bit < 8; bit++) {
    const id = 'ff' + bit;
    counterNodes.push(counterNode(id, 'Flip-Flop', 240 + bit * 120, 144, { flipFlopType: 't' }));
    counterWires.push(counterWire('one', 0, id, 0), counterWire(bit ? 'ff' + (bit - 1) : 'clk', bit ? 1 : 0, id, 1),
      counterWire(id, 0, 'word', bit));
  }
  await open({ version: 1, name: 'High-speed counter', nodes: counterNodes, wires: counterWires });
  await textIs('#project-title', 'High-speed counter');
  await signal('count', '00000000');
  const edgeNumber = async () => Number((await el('#edge-count').textContent()).split(' ').at(-1));
  const checkCounter = async edge => {
    await signal('clk', String(edge % 2));
    await signal('count', (Math.ceil(edge / 2) % 256).toString(2).padStart(8, '0'));
  };
  await el('#speed').selectOption('4096');
  await el('#run').evaluate(button => button.click());
  // The virtual UI clock can advance before the real Worker returns. Pause
  // its delivery so the test can observe one complete high-speed batch.
  await holdReply();
  await page.clock.runFor(50);
  await replyHeld();
  const beforeBatch = await edgeNumber();
  await el('#speed').selectOption('1');
  await releaseReply();
  await page.waitForFunction(n => Number(document.querySelector('#edge-count').textContent.slice(5)) > n, beforeBatch);
  const afterBatch = await edgeNumber();
  assert(afterBatch - beforeBatch > 1, 'high-speed Run advances the counter in batches');
  await checkCounter(afterBatch);
  await page.clock.runFor(999);
  assert.equal(await edgeNumber(), afterBatch, 'a completed high-speed batch cannot restart its old timer');
  await page.clock.runFor(1);
  await textIs('#edge-count', 'Edge ' + (afterBatch + 1));
  await el('#run').evaluate(button => button.click());
  await el('#speed').selectOption('4096');
  await page.clock.runFor(1000);
  assert.equal(await edgeNumber(), afterBatch + 1, 'changing speed while paused keeps the clock still');
  await el('#step').evaluate(button => button.click());
  await textIs('#edge-count', 'Edge ' + (afterBatch + 2));
  await checkCounter(afterBatch + 2);

  assert.deepEqual(errors, []);
  console.log('Browser editor passed placement, wiring, group moves, file round trips, latch retention, clock and feedback checks.');
}, { httpAlias: 'workbench.test' });
