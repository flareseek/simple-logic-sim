import { prepareDocument, type CircuitDocument } from '../model'
import { newId } from './dom'
import { createDraftStore, type DraftRecord } from './draft-store'

// Keep one write in flight. If several edits arrive during it, only its latest
// successor needs to be cloned into IndexedDB.
export class CircuitAutosave {
  readonly store = createDraftStore()
  projectId: string = newId()
  private channel?: BroadcastChannel
  private latest?: DraftRecord
  private pending?: DraftRecord
  private durable?: DraftRecord
  private lastPersistedRevision?: string
  private retryingWrite = false
  private writing?: Promise<void>
  private superseded = false
  private storeNotifications = 0

  constructor(private status: HTMLElement) {
    const recheck = () => {
      this.storeNotifications++
      void this.checkCurrent()
    }
    try {
      this.channel = new BroadcastChannel('logicbench-draft:' + new URL('.', document.baseURI).pathname)
      this.channel.onmessage = recheck
    } catch { /* Storage-restricted pages can still use file downloads. */ }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) recheck()
    })
  }

  async restore() {
    try {
      const notifications = this.storeNotifications
      const active = await this.store.readActive()
      if (!active) return
      const { id, record } = active
      const circuit = prepareDocument(record.document)
      const needsExport = record.needsExport !== false
      this.projectId = id
      this.lastPersistedRevision = record.revision
      this.latest = this.durable = { ...record, document: circuit.document, needsExport }
      await this.reportSaved(this.latest, notifications)
      return { circuit, needsExport }
    } catch {
      this.show('Could not restore the browser draft. Use Open to load a file.')
    }
  }

  isSaved(document: CircuitDocument) {
    return !this.writing && this.durable?.document === document
  }

  get settled() { return this.writing }
  get hasStoredRevision() { return this.lastPersistedRevision !== undefined }
  get hasLocalRevision() { return !this.hasStoredRevision || this.latest?.revision !== this.lastPersistedRevision }

  snapshot(document: CircuitDocument) {
    const localOnly = !this.isSaved(document)
    return { id: this.projectId, revision: this.latest?.revision ?? newId(), localOnly,
      recoveryRevision: localOnly ? this.lastPersistedRevision : undefined }
  }

  // Finish coalescing this project's edits before a different project can enqueue a save.
  async retain(document: CircuitDocument, needsExport: boolean) {
    await this.writing
    await this.checkCurrent()
    if (this.superseded && !this.hasLocalRevision) {
      // Leaving an already deleted project in another tab must not recreate it.
      try { if (!await this.store.has(this.projectId)) return } catch { /* Keep the local copy offline. */ }
    }
    if (!this.isSaved(document)) {
      this.save(document, needsExport)
      await this.writing
    }
    return this.snapshot(document)
  }

  reset(id: string) {
    this.projectId = id
    this.latest = this.durable = undefined
    this.lastPersistedRevision = undefined
    this.retryingWrite = false
    this.superseded = false
    this.status.hidden = true
  }

  async open(id: string, document: CircuitDocument, needsExport: boolean, record?: DraftRecord, recoveryRevision?: string) {
    this.reset(id)
    this.lastPersistedRevision = record?.revision ?? recoveryRevision
    this.retryingWrite = recoveryRevision !== undefined
    if (!record) {
      this.save(document, needsExport)
      await this.writing
      return
    }
    // Selecting a project changes the startup pointer without rewriting its contents.
    this.latest = this.durable = { ...record, needsExport, document }
    const opened = this.latest
    try {
      await this.store.activate(id)
      await this.checkCurrent()
      if (this.durable === opened) this.show('Saved in this browser')
    } catch {
      this.show('Could not remember the selected project in this browser.')
    }
  }

  save(document: CircuitDocument, needsExport: boolean) {
    if (this.superseded) {
      // This tab still holds its own circuit. Keep both versions when it saves.
      this.projectId = newId()
      this.lastPersistedRevision = undefined
      this.durable = undefined
      this.superseded = false
    }
    this.latest = this.pending = { document, needsExport, revision: newId() }
    this.writing ??= this.flush()
  }

  exported(document: CircuitDocument) {
    const record = this.latest
    if (record?.document !== document || !record.needsExport) return
    record.needsExport = false
    if (record === this.durable) void this.markExported(record.revision)
  }

  async markExported(revision: string, id = this.projectId) {
    try { await this.store.markExported(revision, id) } catch { /* The downloaded copy is safe. */ }
  }

  async remove(id: string, expectedRevision?: string) {
    const removed = await this.store.remove(id, expectedRevision)
    if (removed) this.channel?.postMessage({ removed: id })
    return removed
  }

  private async checkCurrent() {
    const record = this.durable
    if (!record) return
    try {
      const id = this.projectId
      if (await this.store.isCurrent(record.revision, id) || this.durable !== record) return
      const exists = await this.store.has(id)
      if (this.durable !== record) return
      this.durable = undefined
      if (this.latest === record) {
        this.superseded = true
        this.show(exists ? 'Another tab saved a newer circuit' : 'Project deleted in another tab')
      }
    } catch { /* A later visibility change checks again. */ }
  }

  private async reportSaved(record: DraftRecord, notifications: number) {
    // A newer write's broadcast can reach us before our transaction's completion event.
    if (this.storeNotifications !== notifications) await this.checkCurrent()
    if (this.durable === record && this.latest === record) this.show('Saved in this browser')
  }

  private async flush() {
    this.show('Saving in this browser…')
    while (this.pending) {
      const record = this.pending
      this.pending = undefined
      try {
        const needsExport = record.needsExport
        const notifications = this.storeNotifications
        this.projectId = await this.store.write(record, this.projectId,
          this.retryingWrite ? this.lastPersistedRevision : undefined, this.hasStoredRevision)
        this.durable = record
        this.lastPersistedRevision = record.revision
        this.retryingWrite = false
        if (needsExport && !record.needsExport) void this.markExported(record.revision)
        this.channel?.postMessage(record.revision)
        if (!this.pending) await this.reportSaved(record, notifications)
      } catch {
        this.retryingWrite = true
        if (!this.pending) this.show('Browser autosave failed. Use Save to download.')
      }
    }
    this.writing = undefined
  }

  private show(message: string) {
    this.status.textContent = message
    this.status.hidden = false
  }
}
