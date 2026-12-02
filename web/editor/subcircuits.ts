import { interfacePorts, validateDocument, type CircuitDocument, type Component, type PartDefinition } from '../model'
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
    while (existing && existing.circuit !== source.circuit && JSON.stringify(existing.circuit) !== JSON.stringify(source.circuit)) {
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
