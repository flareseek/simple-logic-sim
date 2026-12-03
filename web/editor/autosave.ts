import { prepareDocument, type CircuitDocument } from '../model'
import { newId } from './dom'
import { createDraftStore, type DraftRecord } from './draft-store'

// Keep one write in flight. If several edits arrive during it, only its latest
// successor needs to be cloned into IndexedDB.
export class CircuitAutosave {
  private store = createDraftStore()
  private channel?: BroadcastChannel
  private latest?: DraftRecord
  private pending?: DraftRecord
  private durable?: DraftRecord
  private writing = false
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
      const record = await this.store.read()
      if (record === undefined) return
      const circuit = prepareDocument(record.document)
      const needsExport = record.needsExport !== false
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

  save(document: CircuitDocument, needsExport: boolean) {
    this.latest = this.pending = { document, needsExport, revision: newId() }
    if (!this.writing) void this.flush()
  }

  exported(document: CircuitDocument) {
    const record = this.latest
    if (record?.document !== document || !record.needsExport) return
    record.needsExport = false
    if (record === this.durable) void this.markExported(record)
  }

  private async markExported(record: DraftRecord) {
    // An export from an older tab must never replace another tab's circuit.
    try { await this.store.markExported(record.revision) } catch { /* The downloaded copy is safe. */ }
  }

  private async checkCurrent() {
    const record = this.durable
    if (!record) return
    try {
      if (await this.store.isCurrent(record.revision) || this.durable !== record) return
      this.durable = undefined
      if (this.latest === record) this.show('Another tab saved a newer circuit')
    } catch { /* A later visibility change checks again. */ }
  }

  private async reportSaved(record: DraftRecord, notifications: number) {
    // A newer write's broadcast can reach us before our transaction's completion event.
    if (this.storeNotifications !== notifications) await this.checkCurrent()
    if (this.durable === record && this.latest === record) this.show('Saved in this browser')
  }

  private async flush() {
    this.writing = true
    this.show('Saving in this browser…')
    while (this.pending) {
      const record = this.pending
      this.pending = undefined
      try {
        const needsExport = record.needsExport
        const notifications = this.storeNotifications
        await this.store.write(record)
        this.durable = record
        if (needsExport && !record.needsExport) void this.markExported(record)
        this.channel?.postMessage(record.revision)
        if (!this.pending) await this.reportSaved(record, notifications)
      } catch {
        if (!this.pending) this.show('Browser autosave failed. Use Save to download.')
      }
    }
    this.writing = false
  }

  private show(message: string) {
    this.status.textContent = message
    this.status.hidden = false
  }
}
