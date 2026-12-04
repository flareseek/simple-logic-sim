import type { CircuitDocument } from '../model'
import { newId } from './dom'

export interface DraftRecord {
  revision: string
  document: CircuitDocument
  needsExport: boolean
}

export const legacyProjectId = 'legacy'
export interface ProjectInfo {
  id: string
  name: string
}

export interface DraftStore {
  read(id?: string): Promise<DraftRecord | undefined>
  readActive(): Promise<{ id: string; record: DraftRecord } | undefined>
  list(): Promise<ProjectInfo[]>
  has(id: string): Promise<boolean>
  activate(id: string): Promise<void>
  remove(id: string, expectedRevision?: string): Promise<boolean>
  // A failed existence or revision check saves the edits under a new project ID.
  write(record: DraftRecord, id?: string, expectedRevision?: string, requireExisting?: boolean): Promise<string>
  isCurrent(revision: string, id?: string): Promise<boolean>
  markExported(revision: string, id?: string): Promise<boolean>
}

type AbortTransaction = (error: unknown) => void

function openDatabase(disconnected: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('logicbench-autosave', 1)
    let blocked = false
    open.onblocked = () => {
      blocked = true
      reject(Error('Another tab is blocking access to local drafts.'))
    }
    open.onerror = () => reject(open.error)
    open.onupgradeneeded = () => {
      if (blocked) open.transaction!.abort()
      else open.result.createObjectStore('drafts').createIndex('revision', 'revision')
    }
    open.onsuccess = () => {
      const db = open.result
      if (blocked) {
        db.close()
        return
      }
      db.onversionchange = () => {
        db.close()
        disconnected()
      }
      db.onclose = disconnected
      resolve(db)
    }
  })
}

export function createDraftStore(): DraftStore {
  // GitHub Pages can serve several workbenches from different paths on one origin.
  const path = new URL('.', document.baseURI).pathname
  const activeKey = [path, 'active']
  // The original draft and its export marker keep their version-1 keys.
  const draftKey = (id: string) => id === legacyProjectId ? path : [path, 'draft', id]
  const exportKey = (id: string) => id === legacyProjectId ? [path, 'exported'] : [path, 'exported', id]
  const infoKey = (id: string) => [path, 'info', id]
  let legacyInfo: { revision: string; project: ProjectInfo } | undefined
  let connection: Promise<IDBDatabase> | undefined
  function connect() {
    return connection ??= openDatabase(() => { connection = undefined }).catch(error => {
      connection = undefined
      throw error
    })
  }
  async function transact<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, abort: AbortTransaction) => T,
  ): Promise<T> {
    const db = await connect()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode)
      tx.onabort = () => reject(tx.error ?? Error('Local draft transaction was aborted.'))
      function abort(error: unknown) {
        // A synchronous request failure leaves earlier requests eligible to commit.
        tx.abort()
        reject(error)
      }
      try {
        const result = run(tx.objectStore('drafts'), abort)
        tx.oncomplete = () => resolve(result)
      } catch (error) { abort(error) }
    })
  }
  async function matchDraft(
    id: string,
    revision?: string,
    update?: (store: IDBObjectStore, matches: boolean, abort: AbortTransaction) => void,
  ) {
    let matches = false
    await transact(update ? 'readwrite' : 'readonly', (store, abort) => {
      const key = draftKey(id)
      const owners = revision === undefined ? store.getAllKeys(key, 1) : store.index('revision').getAllKeys(revision)
      owners.onsuccess = () => {
        matches = owners.result.some(owner => indexedDB.cmp(owner, key) === 0)
        try { update?.(store, matches, abort) } catch (error) { abort(error) }
      }
    })
    return matches
  }
  async function readProject(id?: string) {
    // Resolve the home pointer and its revision in a single snapshot.
    let selected = id ?? legacyProjectId
    let draft: IDBRequest<DraftRecord | undefined>
    let exported: IDBRequest<string | undefined>
    await transact('readonly', store => {
      function load() {
        draft = store.get(draftKey(selected))
        exported = store.get(exportKey(selected))
      }
      if (id !== undefined) load()
      else {
        const active = store.get(activeKey)
        active.onsuccess = () => {
          selected = active.result ?? legacyProjectId
          load()
        }
      }
    })
    const record = draft!.result
    if (!record) return
    const exportedRevision = exported!.result
    if (exportedRevision !== undefined && exportedRevision === record.revision) record.needsExport = false
    return { id: selected, record }
  }
  return {
    readActive: () => readProject(),
    async read(id) {
      return (await readProject(id))?.record
    },
    async list() {
      // Metadata keys share a prefix. IDB sorts every string project ID before an array.
      const range = IDBKeyRange.bound([path, 'info'], [path, 'info', []])
      const entries = await transact('readonly', store => {
        const infos: IDBRequest<ProjectInfo[]> = store.getAll(range)
        infos.onsuccess = () => {
          if (infos.result.some(info => info.id === legacyProjectId)) return
          // An older installation has no metadata until its first project edit.
          function loadLegacy() {
            const legacy: IDBRequest<DraftRecord | undefined> = store.get(path)
            legacy.onsuccess = () => {
              if (typeof legacy.result?.document?.name !== 'string') {
                legacyInfo = undefined
                return
              }
              const project = { id: legacyProjectId, name: legacy.result.document.name }
              legacyInfo = { revision: legacy.result.revision, project }
              infos.result.push(project)
            }
          }
          const cached = legacyInfo
          if (!cached) return loadLegacy()
          // Another tab may have removed or replaced the old draft since our last listing.
          const owners = store.index('revision').getAllKeys(cached.revision)
          owners.onsuccess = () => {
            if (owners.result.includes(path)) infos.result.push(cached.project)
            else loadLegacy()
          }
        }
        return infos
      })
      return entries.result
    },
    has: id => matchDraft(id),
    async activate(id) {
      const found = await transact('readwrite', store => {
        const request = store.getKey(draftKey(id))
        request.onsuccess = () => {
          if (request.result !== undefined) store.put(id, activeKey)
        }
        return request
      })
      if (found.result === undefined) throw Error('The saved project could not be found.')
    },
    async remove(id, expectedRevision) {
      function erase(store: IDBObjectStore, abort: AbortTransaction) {
        store.delete(draftKey(id))
        store.delete(infoKey(id))
        store.delete(exportKey(id))
        const active = store.get(activeKey)
        active.onsuccess = () => {
          if ((active.result ?? legacyProjectId) !== id) return
          const range = IDBKeyRange.bound([path, 'draft'], [path, 'draft', []])
          const remaining = store.getKey(range)
          remaining.onsuccess = () => {
            try {
              const key = remaining.result
              if (Array.isArray(key)) store.put(key[2], activeKey)
              // The original-format draft is the implicit home when there is no pointer.
              else store.delete(activeKey)
            } catch (error) { abort(error) }
          }
        }
      }
      if (expectedRevision !== undefined) {
        return matchDraft(id, expectedRevision, (store, matches, abort) => {
          if (matches) erase(store, abort)
        })
      }
      await transact('readwrite', erase)
      return true
    },
    async write(record, id = legacyProjectId, expectedRevision, requireExisting = false) {
      function persist(store: IDBObjectStore) {
        store.put(record, draftKey(id))
        store.put({ id, name: record.document.name }, infoKey(id))
        store.put(id, activeKey)
        store.delete(exportKey(id))
      }
      if (expectedRevision === undefined && !requireExisting) await transact('readwrite', persist)
      else {
        await matchDraft(id, expectedRevision, (store, matches) => {
          if (!matches) id = newId()
          persist(store)
        })
      }
      return id
    },
    isCurrent: (revision, id = legacyProjectId) => matchDraft(id, revision),
    // Check ownership and mark the download atomically so a stale tab cannot mark a newer edit.
    markExported: (revision, id = legacyProjectId) =>
      matchDraft(id, revision, (store, matches) => {
        if (matches) store.put(revision, exportKey(id))
      }),
  }
}
