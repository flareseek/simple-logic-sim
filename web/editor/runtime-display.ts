/** Display the worker's transferred RGBA frame without copying its pixels. */
export function paintFrame(context: CanvasRenderingContext2D, frame: Uint8Array) {
  const rgba = new Uint8ClampedArray(frame.buffer as ArrayBuffer, frame.byteOffset, frame.byteLength)
  context.putImageData(new ImageData(rgba, context.canvas.width, context.canvas.height), 0, 0)
}
