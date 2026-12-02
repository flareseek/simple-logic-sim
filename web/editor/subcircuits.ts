import { interfacePorts, validateDocument, type CircuitDocument, type Component, type PartDefinition } from '../model'
import { el } from './dom'

export function bindPartFiles(importFile: (file: File, replaceId?: string) => void) {
  const input = el<HTMLInputElement>('part-file')
  let replaceId: string | undefined
  function chooseFile(id?: string) {
    replaceId = id
    input.click()
  }
  el('import-part').onclick = () => chooseFile()
  input.onchange = () => {
    const file = input.files?.[0]
    input.value = ''
    if (file) importFile(file, replaceId)
    replaceId = undefined
  }
  return chooseFile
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
  doc: CircuitDocument, nodes: Component[], definitions: PartDefinition[], newId: () => string,
) {
  if (!definitions.length) return { doc, nodes }
  const parts = [...doc.parts ?? []]
  const remapped = new Map<string, string>()
  for (const source of definitions) {
    const existing = parts.find(part => part.id === source.id)
    if (existing === source || (existing && JSON.stringify(existing.circuit) === JSON.stringify(source.circuit))) continue
    const id = existing ? newId() : source.id
    parts.push({ ...source, id })
    remapped.set(source.id, id)
  }
  return { doc: { ...doc, parts }, nodes: nodes.map(node => {
    const id = node.partId && remapped.get(node.partId)
    return id ? { ...node, partId: id } : node
  }) }
}
