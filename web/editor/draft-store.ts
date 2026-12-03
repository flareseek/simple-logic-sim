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
  let connection: Promise<IDBDatabase> | undefined
  function connect() {
    return connection ??= openDatabase(() => { connection = undefined }).catch(error => {
      connection = undefined
      throw error
    })
  }
  async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await connect()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode)
      const request = run(tx.objectStore('drafts'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? Error('Local draft transaction was aborted.'))
    })
  }
  return {
    read: () => transact('readonly', store => store.get(key)),
    async write(record) {
      await transact('readwrite', store => store.put(record, key))
    },
    async isCurrent(revision) {
      const keys = await transact('readonly', store => store.index('revision').getAllKeys(revision))
      return keys.includes(key)
    },
    async markExported(revision) {
      let matches = false
      await transact('readwrite', store => {
        const request = store.get(key)
        request.onsuccess = () => {
          const record: DraftRecord | undefined = request.result
          if (record?.revision !== revision) return
          matches = true
          if (record.needsExport !== false) store.put({ ...record, needsExport: false }, key)
        }
        return request
      })
      return matches
    },
  }
}
