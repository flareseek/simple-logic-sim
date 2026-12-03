import type { Component } from '../model'
import type { RuntimeBindings } from '../model/runtime'

export const deviceInfo = {
  'Add display pins': { binding: 'display', icon: 'display', description: 'Place pixel, pixel strobe and frame sync output pins' },
  'Add controller': { binding: 'controller', icon: 'controller', description: 'Place an 8-bit controller input' },
  'Add speaker': { binding: 'audio', icon: 'speaker', description: 'Place audio sample and sample clock output pins' },
} as const
export type DeviceTool = keyof typeof deviceInfo
export const deviceTools = Object.keys(deviceInfo) as DeviceTool[]

export function isDeviceTool(tool: string): tool is DeviceTool {
  return Object.hasOwn(deviceInfo, tool)
}

export function portTemplates(tool: DeviceTool): Component[] {
  if (tool === 'Add controller') return [
    { id: '', kind: 'Input', label: 'Controller', width: 8, value: '00000000', x: 0, y: 0 },
  ]
  if (tool === 'Add speaker') return [
    { id: '', kind: 'Output', label: 'Audio sample', width: 8, x: 0, y: 0 },
    { id: '', kind: 'Output', label: 'Sample clock', width: 1, x: 0, y: 96 },
  ]
  return [
    { id: '', kind: 'Output', label: 'Pixel', width: 24, x: 0, y: 0 },
    { id: '', kind: 'Output', label: 'Pixel strobe', width: 1, x: 0, y: 96 },
    { id: '', kind: 'Output', label: 'Frame sync', width: 1, x: 0, y: 192 },
  ]
}

export function bindDevicePorts(tool: DeviceTool, [first, second, third]: Component[]): RuntimeBindings {
  const pin = (node: Component) => ({ node: node.id, pin: 0 })
  switch (tool) {
    case 'Add controller': return { controller: first.id }
    case 'Add speaker': return { audio: { sample: pin(first), clock: pin(second) } }
    case 'Add display pins': return { display: { pixel: pin(first), strobe: pin(second), frame: pin(third) } }
  }
}
