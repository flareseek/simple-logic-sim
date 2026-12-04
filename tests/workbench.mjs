// Shared Playwright interactions with an open circuit editor.
const downloadTimes = new WeakMap();

export function workbench(page) {
  const canvas = page.locator('#schematic');
  let recent = downloadTimes.get(page);
  if (!recent) {
    recent = [];
    downloadTimes.set(page, recent);
    page.on('download', () => {
      if (recent.length === 10) recent.shift();
      recent.push(performance.now());
    });
  }

  // The rendered transform maps world coordinates to device pixels. Mouse
  // gestures and locator clicks use CSS pixels, including after Fit or zoom.
  function project(x, y) {
    return canvas.evaluate((surface, point) => {
      const pixel = surface.getContext('2d').getTransform().transformPoint(point);
      const rect = surface.getBoundingClientRect();
      return {
        x: pixel.x * rect.width / surface.width,
        y: pixel.y * rect.height / surface.height,
        left: rect.left,
        top: rect.top,
      };
    }, { x, y });
  }

  async function click(x, y, button = 'left') {
    const position = await project(x, y);
    await canvas.click({ position: { x: position.x, y: position.y }, button });
  }

  async function screenPoint(x, y) {
    const position = await project(x, y);
    return [position.left + position.x, position.top + position.y];
  }

  function uploadCircuit(doc, filename) {
    return page.locator('#file').setInputFiles({
      name: filename,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc)),
    });
  }

  async function openProjects() {
    await page.locator('#project-picker').click();
    const choices = page.locator('#projects-dialog button[data-project-id]');
    await choices.first().waitFor();
    return choices;
  }

  async function switchProject(name) {
    const choices = await openProjects();
    await choices.filter({ hasText: name }).click();
    await page.locator('#project-title').getByText(name, { exact: true }).waitFor();
  }

  async function clickSave(activate = () => page.locator('#save').click()) {
    // Chromium drops the eleventh download in one second, including exports of part sources.
    if (recent.length === 10) {
      const remaining = 1000 - (performance.now() - recent[0]);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining)));
    }
    await activate();
  }

  async function save(activate) {
    const [download] = await Promise.all([page.waitForEvent('download'), clickSave(activate)]);
    return readSavedCircuit(download);
  }

  return { canvas, click, screenPoint, clickSave, save, uploadCircuit, openProjects, switchProject };
}

export async function readSavedCircuit(download) {
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}
