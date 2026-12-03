import { controllerButtonNames, defaultControllerKeys, isControllerKeyCode } from '../model/controller-keys'
import { el } from './dom'

type KeyGroups = readonly (readonly string[])[]

function keyName(code: string) {
  return code.replace(/^(Key|Digit)([A-Z0-9])$/, '$2')
    .replace(/^(Shift|Control|Alt|Meta)(Left|Right)$/, '$2 $1')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
}

function groupName(codes: readonly string[]) {
  if (codes.length === 2 && codes.includes('ShiftLeft') && codes.includes('ShiftRight')) return 'Either Shift'
  return codes.map(keyName).join(' / ')
}

export function controllerKeyHint(keys: KeyGroups) {
  const assigned = keys.flatMap((codes, bit) => codes.length ? [groupName(codes) + ' = ' + controllerButtonNames[bit]] : [])
  return assigned.join(' · ') || 'No keyboard keys assigned.'
}

export class ControllerKeyEditor {
  private keys: string[][] = []
  private recording?: number
  private pendingShift?: string
  private buttons: HTMLButtonElement[] = []
  private controller = el<HTMLSelectElement>('controller-binding')

  constructor() {
    const rows = el('controller-key-rows')
    controllerButtonNames.forEach((name, bit) => {
      const row = document.createElement('div')
      row.className = 'controller-key-row'
      const label = document.createElement('label')
      label.textContent = 'Bit ' + bit + ' · ' + name
      const capture = document.createElement('button')
      capture.type = 'button'
      capture.className = 'outline controller-key'
      capture.id = label.htmlFor = 'controller-key-' + bit
      capture.setAttribute('aria-describedby', 'controller-key-help')
      capture.onclick = () => {
        capture.focus()
        this.recording = bit
        this.render()
      }
      capture.onblur = () => {
        if (this.recording === bit) this.stopRecording()
      }
      capture.onkeydown = event => this.keyDown(event, bit)
      capture.onkeyup = event => {
        if (this.recording === bit && event.code === this.pendingShift) this.assignKey(bit, event.code)
      }
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'controller-key-clear'
      clear.id = 'controller-key-clear-' + bit
      clear.title = 'Clear key for ' + label.textContent
      clear.setAttribute('aria-label', clear.title)
      clear.textContent = '×'
      clear.onclick = () => {
        this.keys[bit] = []
        this.stopRecording()
      }
      row.append(label, capture, clear)
      rows.append(row)
      this.buttons.push(capture)
    })
    this.controller.addEventListener('change', () => this.showIfConnected())
    el('controller-keys-reset').onclick = () => this.open()
  }

  open(keys: KeyGroups = defaultControllerKeys) {
    this.keys = keys.map(codes => [...codes])
    this.showIfConnected()
  }

  read() { return this.keys.map(codes => [...codes]) }

  private showIfConnected() {
    el('controller-key-editor').hidden = !this.controller.value
    this.stopRecording()
  }

  private stopRecording() {
    this.recording = undefined
    this.pendingShift = undefined
    this.render()
  }

  private render() {
    this.buttons.forEach((button, bit) => {
      const recording = this.recording === bit
      button.textContent = recording ? 'Press a key…' : groupName(this.keys[bit]) || 'Unbound'
      button.setAttribute('aria-label', 'Bit ' + bit + ' · ' + controllerButtonNames[bit] + ', ' + button.textContent)
      button.setAttribute('aria-pressed', String(recording))
    })
  }

  private keyDown(event: KeyboardEvent, bit: number) {
    // Repeats can activate the button or dismiss the dialog after capture has ended.
    if (event.repeat && (this.recording === bit || ['Enter', ' ', 'Escape'].includes(event.key))) {
      event.preventDefault()
      return
    }
    if (this.recording !== bit) return
    if (event.key === 'Tab') {
      this.stopRecording()
      return
    }
    event.preventDefault()
    if (event.key === 'Escape') {
      this.stopRecording()
      return
    }
    if (!isControllerKeyCode(event.code)) return
    // Wait for release so Shift+Tab can leave the row with its mapping intact.
    if (event.key === 'Shift') {
      this.pendingShift ??= event.code
      return
    }
    this.assignKey(bit, this.pendingShift ?? event.code)
  }

  private assignKey(bit: number, code: string) {
    this.keys = this.keys.map((codes, index) => index === bit ? [code] : codes.filter(key => key !== code))
    this.stopRecording()
  }
}
