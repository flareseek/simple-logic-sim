import {
  MAX_ADDRESS_BITS, MAX_DATA_BITS, MAX_SELECT_BITS, MAX_SIZE_PERCENT, MIN_SIZE_PERCENT,
  type GateLocation, type Point, type TransistorType,
} from './components.ts'

export function integerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

export const MAX_CLOCK_HZ = 1_000_000_000

export function checkClockHz(value: unknown): asserts value is number {
  if (!integerInRange(value, 1, MAX_CLOCK_HZ))
    throw Error('Enter a whole clock frequency from 1 to 1,000,000,000 Hz.')
}

export function isOneOf<T>(choices: readonly T[], value: unknown): value is T {
  return (choices as readonly unknown[]).includes(value)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function checkDataWidth(value: unknown): asserts value is number {
  if (!integerInRange(value, 1, MAX_DATA_BITS))
    throw Error(`Use a width of 1–${MAX_DATA_BITS} bits.`)
}

export function checkAddressBits(value: unknown): asserts value is number {
  if (!integerInRange(value, 1, MAX_ADDRESS_BITS))
    throw Error(`Address Bits must be an integer from 1 to ${MAX_ADDRESS_BITS}.`)
}

export function checkSelectBits(value: unknown): asserts value is number {
  if (!integerInRange(value, 1, MAX_SELECT_BITS))
    throw Error(`Select Bits must be an integer from 1 to ${MAX_SELECT_BITS}.`)
}

export function checkSizePercent(value: unknown): asserts value is number {
  if (!integerInRange(value, MIN_SIZE_PERCENT, MAX_SIZE_PERCENT))
    throw Error(`Use a whole-number component size from ${MIN_SIZE_PERCENT}% to ${MAX_SIZE_PERCENT}%.`)
}

export function readPoint(v: unknown): Point {
  if (!isRecord(v) || typeof v.x !== 'number' || typeof v.y !== 'number')
    throw Error('A component or wire has invalid coordinates.')
  const point = { x: v.x, y: v.y }
  checkCoordinates(point)
  return point
}

export function checkCoordinates({ x, y }: Point) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('A component or wire has invalid coordinates.')
  if (Math.max(Math.abs(x), Math.abs(y)) > Number.MAX_SAFE_INTEGER)
    throw Error('Coordinates exceed the editable grid range.')
}

export function checkTransistorType(value: unknown): asserts value is TransistorType {
  if (value !== 'p' && value !== 'n') throw Error('Transistor type must be P-type or N-type.')
}

export function checkGateLocation(value: unknown): asserts value is GateLocation {
  if (value !== 'top' && value !== 'bottom') throw Error('Transistor gate location must be top or bottom.')
}
