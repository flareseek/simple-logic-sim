import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(4000);
  await page.goto(origin);
  await page.locator('#examples').click();
  await page.getByRole('button', { name: /Raster & controller/ }).click();
  await page.locator('#project-title').getByText('Raster & controller', { exact: true }).waitFor();
  const frames = await page.evaluate(async () => {
    const { openSimulator } = await import('/bench/worker-client.js');
    const { exampleDocument } = await import('/web/examples.ts');
    const { prepareDocument } = await import('/web/model.ts');
    const { observerBindings } = await import('/web/model/runtime.ts');
    const { document, circuit, wireSources } = prepareDocument(exampleDocument('raster-controller'));
    const observers = observerBindings(document.runtime, wireSources);
    const sim = openSimulator();
    async function send(command) {
      const reply = await sim.request(command);
      if (reply.status !== 'stable') throw Error(reply.error ?? reply.status);
      return reply;
    }
    const colors = [[0,0,0], [0,0,255], [0,255,255], [0,255,0], [255,255,0], [255,0,0], [255,0,255], [255,255,255]];
    try {
      await send({ op: 'load', circuit, observers });
      const elapsed = [];
      for (const pressed of [false, true]) {
        if (pressed) await send({ op: 'input', node: document.runtime.controller, value: '00000001' });
        let edges = 0, trace = [], frame;
        while (!frame && edges < 140000) {
          const reply = await send({ op: 'fast' });
          if (reply.edgesAdvanced < 1) throw Error('No progress while scanning pixels');
          edges += reply.edgesAdvanced;
          if (reply.trace?.length > 1) trace = reply.trace;
          frame = reply.frame;
        }
        if (frame?.length !== 256 * 240 * 4) throw Error('Expected a complete RGBA frame');
        for (let i = 0; i < 256 * 240; i++) {
          const band = (i & 255) >> 5, color = colors[pressed ? 7 - band : band];
          if (frame[i*4] !== color[0] || frame[i*4+1] !== color[1] || frame[i*4+2] !== color[2] || frame[i*4+3] !== 255)
            throw Error(`Incorrect color at (${i & 255}, ${i >> 8}) with A ${pressed ? 'pressed' : 'released'}`);
        }
        if (trace.length < 2) throw Error('Expected bus samples from the CPU enable');
        for (let i = 1; i < trace.length; i++) {
          if (trace[i].edge - trace[i-1].edge !== 6 || trace[i].rw !== '1')
            throw Error('The trace must sample reads every three pixel clock cycles');
        }
        elapsed.push(edges);
      }
      return elapsed;
    } finally { sim.close(); }
  });
  assert.deepEqual(frames, [122880, 131072]);
  await page.locator('#speed').selectOption('fast');
  await page.locator('#run').click();
  const displayed = reversed => page.waitForFunction(reversed => {
    const canvas = document.getElementById('runtime-display');
    const row = canvas.getContext('2d').getImageData(0, 120, 256, 1).data;
    const blue = reversed ? 208 : 48, white = reversed ? 16 : 240;
    return row[blue*4] === 0 && row[blue*4+1] === 0 && row[blue*4+2] === 255 &&
      row[white*4] === 255 && row[white*4+1] === 255 && row[white*4+2] === 255;
  }, reversed, { timeout: 15000 });
  await displayed(false);
  await page.getByRole('button', { name: 'Focus controller' }).click();
  await page.keyboard.down('x');
  await displayed(true);
  await page.keyboard.up('x');
  await displayed(false);
  await page.locator('#run').click();
  console.log('Raster example verified every RGB pixel in two frames, controller A and the divide-by-three trace.');
});
