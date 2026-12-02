// Shared Playwright interactions with an open circuit editor.
export function workbench(page) {
  const canvas = page.locator('#schematic');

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

  async function save(activate = () => page.locator('#save').click()) {
    const [download] = await Promise.all([page.waitForEvent('download'), activate()]);
    return readSavedCircuit(download);
  }

  return { canvas, click, screenPoint, save, uploadCircuit };
}

export async function readSavedCircuit(download) {
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}
