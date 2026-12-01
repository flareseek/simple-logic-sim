import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { withBrowser } from '../tests/browser-session.mjs';

const path = process.argv[2];
const results = await withBrowser(async (page, chrome, origin) => {
  const cases = [];
  for (const gates of [1_000, 10_000, 100_000]) {
    for (const workload of ['sparse', 'dense']) {
      // Each case gets a fresh editor and worker, including WASM initialization.
      await page.goto(origin + '/bench/frame.html');
      const sample = await page.evaluate(async ({ gates, workload }) => {
        const { measure } = await import('/bench/measure.js');
        return measure(gates, workload);
      }, { gates, workload });
      console.error('Measured ' + gates + ' gates (' + workload + ')');
      cases.push(sample);
    }
    if (cases.at(-1).finalOnes !== cases.at(-2).finalOnes) throw new Error('Final circuits disagree.');
  }
  return {
    recordedAt: new Date().toISOString(),
    cpu: os.cpus()[0].model,
    os: os.type() + ' ' + os.release() + ' ' + os.arch(),
    node: process.version, chrome, viewport: [1024, 640], deviceScaleFactor: 1,
    depth: 8, warmupEdges: 2, measuredEdges: 8, cases,
  };
});
const json = JSON.stringify(results, null, 2) + '\n';
if (path) await writeFile(path, json);
else process.stdout.write(json);
