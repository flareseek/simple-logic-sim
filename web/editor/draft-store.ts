import type { CircuitDocument } from '../model'

export interface DraftRecord {
  revision: string
  document: CircuitDocument
  needsExport: boolean
}

export interface DraftStore {
  read(): Promise<DraftRecord | undefined>
  write(record: DraftRecord): Promise<void>
  isCurrent(revision: string): Promise<boolean>
  markExported(revision: string): Promise<boolean>
}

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
  const key = new URL('.', document.baseURI).pathname
  // Array keys are separate from the string paths used by existing projects.
  const exportKey = [key, 'exported']
  let connection: Promise<IDBDatabase> | undefined
  function connect() {
    return connection ??= openDatabase(() => { connection = undefined }).catch(error => {
      connection = undefined
      throw error
    })
  }
  async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => T): Promise<T> {
    const db = await connect()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode)
      const result = run(tx.objectStore('drafts'))
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error ?? Error('Local draft transaction was aborted.'))
    })
  }
  async function matchRevision(revision: string, onMatch?: (store: IDBObjectStore) => void) {
    let matches = false
    await transact(onMatch ? 'readwrite' : 'readonly', store => {
      const owners = store.index('revision').getAllKeys(revision)
      owners.onsuccess = () => {
        matches = owners.result.includes(key)
        if (matches) onMatch?.(store)
      }
    })
    return matches
  }
  return {
    async read() {
      const { draft, exported } = await transact('readonly', store => ({
        draft: store.get(key), exported: store.get(exportKey),
      }))
      const record: DraftRecord | undefined = draft.result
      if (record && exported.result !== undefined && exported.result === record.revision) record.needsExport = false
      return record
    },
    async write(record) {
      await transact('readwrite', store => {
        store.put(record, key)
        store.delete(exportKey)
      })
    },
    isCurrent: revision => matchRevision(revision),
    // Check ownership and mark the download in the same transaction so a stale
    // tab cannot mark a replacement project as exported.
    markExported: revision => matchRevision(revision, store => { store.put(revision, exportKey) }),
  }
}
