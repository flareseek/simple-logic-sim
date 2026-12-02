import type { Component } from '../model'

export const deviceTools = ['Add display pins', 'Add controller'] as const
export type DeviceTool = typeof deviceTools[number]

export function isDeviceTool(tool: string): tool is DeviceTool {
  return tool === 'Add display pins' || tool === 'Add controller'
}

export function portTemplates(tool: DeviceTool): Component[] {
  if (tool === 'Add controller') return [
    { id: '', kind: 'Input', label: 'Controller', width: 8, value: '00000000', x: 0, y: 0 },
  ]
  return [
    { id: '', kind: 'Output', label: 'Pixel', width: 24, x: 0, y: 0 },
    { id: '', kind: 'Output', label: 'Pixel strobe', width: 1, x: 0, y: 96 },
    { id: '', kind: 'Output', label: 'Frame sync', width: 1, x: 0, y: 192 },
  ]
}
