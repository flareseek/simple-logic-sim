import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { pins } from '../web/canvas-geometry.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

export function pinPosition(node, side, index = 0) {
  const pin = pins(node).find(pin => pin.side === side && pin.pin === index);
  if (!pin) throw new Error(node.label + ' has no ' + side + ' pin ' + index);
  return [pin.x, pin.y];
}

export async function withBrowser(run, { httpAlias, engine = chromium } = {}) {
  const candidates = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.PROGRAMFILES && process.env.PROGRAMFILES + '/Google/Chrome/Application/chrome.exe',
  ];
  const executablePath = engine === chromium ? candidates.find(path => path && existsSync(path)) : undefined;
  if (engine === chromium && !executablePath) throw new Error('Set CHROME_PATH to a Chrome or Chromium executable.');
  const server = await createServer({
    root,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false, allowedHosts: httpAlias ? [httpAlias] : undefined },
  });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch({
      executablePath, headless: true,
      args: httpAlias ? ['--host-resolver-rules=MAP ' + httpAlias + ' 127.0.0.1', '--no-proxy-server'] : [],
    });
    const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    const origin = 'http://' + (httpAlias ?? '127.0.0.1') + ':' + server.httpServer.address().port;
    await page.goto(origin + '/bench/frame.html');
    const result = await run(page, browser.version(), origin);
    if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('\n'));
    return result;
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}
