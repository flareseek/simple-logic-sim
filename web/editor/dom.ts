export function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

export function newId() {
  return crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function isImeKey(event: KeyboardEvent) {
  // The final key can still carry the IME key code after compositionend.
  return event.isComposing || event.keyCode === 229
}

export function isDeleteShortcut(event: KeyboardEvent) {
  return (event.key === 'Delete' || event.key === 'Backspace') &&
    !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
}
