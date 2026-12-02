// Measure delivery to the real raster canvas while the bus trace is visible.
import os from 'node:os';
import { withBrowser } from '../tests/browser-session.mjs';

const result = await withBrowser(async (page, chrome, origin) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/?example=raster-controller');
  await page.getByRole('heading', { name: 'Raster & controller', exact: true }).waitFor();
  await page.locator('#runtime-bus').scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const canvas = document.getElementById('runtime-display');
    const context = canvas.getContext('2d');
    const paint = context.putImageData.bind(context);
    window.frameTimes = [];
    context.putImageData = (...args) => {
      paint(...args);
      window.frameTimes.push(performance.now());
    };
  });
  await page.locator('#speed').selectOption('fast');
  await page.locator('#run').click();
  await page.waitForFunction(() => window.frameTimes.length >= 15, null, { timeout: 90_000 });
  await page.locator('#run').click();
  const times = await page.evaluate(() => window.frameTimes.slice(2, 15));
  const intervals = times.slice(1).map((end, index) => end - times[index]);
  const ordered = [...intervals].sort((a, b) => a - b);
  const duration = times.at(-1) - times[0];
  const fps = 1000 * intervals.length / duration;
  return {
    cpu: os.cpus()[0].model, chrome, frames: intervals.length,
    medianFrameMs: +(0.5 * (ordered[5] + ordered[6])).toFixed(2),
    framesPerSecond: +fps.toFixed(2),
    clockEdgesPerSecond: Math.round(131072 * fps),
  };
});
console.log(JSON.stringify(result, null, 2));
