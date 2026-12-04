import { interfacePorts, replacePartDefinition, validateDocument, type CircuitDocument, type Component, type PartDefinition } from '../model'
import { isRecord } from '../model/validation'
import { el } from './dom'

export function bindPartFiles(importFile: (file: File, replaceId?: string) => void) {
  const input = el<HTMLInputElement>('part-file')
  function cancel() {
    input.onchange = null
    input.value = ''
  }
  function chooseFile(id?: string) {
    input.value = ''
    input.onchange = () => {
      const file = input.files?.[0]
      cancel()
      if (file) importFile(file, id)
    }
    input.click()
  }
  el('import-part').onclick = () => chooseFile()
  return { chooseFile, cancel }
}

export async function readPartFile(file: File) {
  let data: unknown
  try { data = JSON.parse(await file.text()) }
  catch { throw Error('Could not read this file as circuit JSON.') }
  const circuit = validateDocument(data)
  interfacePorts(circuit)
  return circuit
}

export function refreshCopiedParts(copy: CircuitDocument, owner: CircuitDocument) {
  const library = new Map(owner.parts?.map(part => [part.id, part]))
  for (const source of copy.parts ?? []) {
    const live = library.get(source.id)
    if (live && live.circuit !== source.circuit) {
      try {
        copy = replacePartDefinition(copy, source.id, live.circuit)
      } catch {
        // A copied wire can outlive its original port. Keep the saved definition
        // for this part so pasting still restores the circuit that was copied.
      }
    }
  }
  return copy
}

// An edit can append an optional field in a different order from file import.
// Compare the saved properties, ignoring symbol caches and omitted optional values.
function sameFileValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameFileValue(item, b[i]))
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a).filter(key => a[key] !== undefined)
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length &&
    keys.every(key => Object.hasOwn(b, key) && sameFileValue(a[key], b[key]))
}

/** A clipboard selection can outlive its board. Keep references valid even
 * after a part with the same ID has been edited independently in another file. */
export function importCopiedParts(
  doc: CircuitDocument, nodes: Component[], definitions: PartDefinition[],
) {
  if (!definitions.length) return { doc, nodes }
  const parts = new Map(doc.parts?.map(part => [part.id, part]))
  const sourceIds = new Set(definitions.map(part => part.id))
  const remapped = new Map<string, string>()
  for (const source of definitions) {
    let id = source.id, copy = 0
    let existing = parts.get(id)
    // A stable fallback ID lets later pastes find the shared definition, even after reopening the board.
    while (existing && !sameFileValue(existing.circuit, source.circuit)) {
      do { id = source.id + ' (copy ' + ++copy + ')' } while (sourceIds.has(id))
      existing = parts.get(id)
    }
    if (!existing) parts.set(id, id === source.id ? source : { ...source, id })
    if (id !== source.id) remapped.set(source.id, id)
  }
  return { doc: parts.size === doc.parts?.length ? doc : { ...doc, parts: [...parts.values()] }, nodes: nodes.map(node => {
    const id = node.partId && remapped.get(node.partId)
    return id ? { ...node, partId: id } : node
  }) }
}
