/** Indices match the bits driven on the controller's 8-bit Input, least significant first. */
export const controllerButtonNames = ['A', 'B', 'Select', 'Start', 'Up', 'Down', 'Left', 'Right'] as const

export const defaultControllerKeys: readonly (readonly string[])[] = [
  ['KeyX'], ['KeyZ'], ['ShiftLeft', 'ShiftRight'], ['Enter'],
  ['ArrowUp'], ['ArrowDown'], ['ArrowLeft'], ['ArrowRight'],
]

/** Physical key identifiers are layout-independent. Tab and Escape retain their navigation roles. */
export function isControllerKeyCode(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Za-z0-9]*$/.test(value)
    && value !== 'Unidentified' && value !== 'Escape' && value !== 'Tab'
}

export function readControllerKeys(value: unknown): string[][] | undefined {
  if (!Array.isArray(value) || value.length !== controllerButtonNames.length)
    throw Error('Controller key mappings must contain eight lists, one per bit.')
  const assigned = new Set<string>()
  const keys: string[][] = []
  for (const group of value) {
    if (!Array.isArray(group)) throw Error('Each controller bit must have a list of key codes.')
    const codes: string[] = []
    for (const code of group) {
      if (!isControllerKeyCode(code)) throw Error('Invalid controller key code.')
      if (assigned.has(code)) throw Error('Each controller key code can be assigned only once.')
      assigned.add(code)
      codes.push(code)
    }
    keys.push(codes)
  }
  const usesDefaults = defaultControllerKeys.every((defaults, bit) =>
    defaults.length === keys[bit].length && defaults.every(code => keys[bit].includes(code)))
  return usesDefaults ? undefined : keys
}
