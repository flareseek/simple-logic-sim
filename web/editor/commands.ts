import type { CircuitDocument, SheetPath } from '../model'

type Command = () => void | Promise<void>
export type EditEffect = 'layout' | 'topology' | 'runtime' | 'clock' | { input: string }
type Revision = { doc: CircuitDocument; path: SheetPath; selection: ReadonlySet<string> }
type Edit = { before: Revision; after: Revision; effect: EditEffect }
type HistoryAction = 'edit' | -1 | 1
const historyLimit = 100

// A document and its selection can both change before a Worker reply arrives.
// Run commands in issue order and keep outgoing file revisions available to Save and Copy.
export class DocumentCommands {
  pending?: Promise<boolean>
  generation: { closed?: Revision & { projectId: string }; changes?: HistoryAction[] } = {}
  canUndo = false
  canRedo = false
  private edits: Edit[] = []
  private index = 0

  constructor(
    private revision: () => Revision,
    private onError: (error: unknown) => void,
    private onHistoryChange: () => void,
    private onDocumentChange: (document: CircuitDocument) => void,
  ) {}

  enqueue(action: Command) {
    const pending = (this.pending ?? Promise.resolve()).then(action).then(() => true, error => {
      this.onError(error)
      return false
    })
    this.pending = pending
    void pending.then(() => { if (this.pending === pending) this.pending = undefined })
    return pending
  }

  inCurrentDocument(action: Command) {
    const generation = this.generation
    return this.enqueue(() => {
      if (generation === this.generation) return action()
    })
  }

  get pendingChanges() { return this.generation.changes?.length ?? 0 }

  private refreshHistoryControls() {
    // A toolbar click runs after the queued changes. Until an edit commits,
    // it can add an Undo entry or leave the existing Redo branch intact.
    let undo = this.index, redo = this.edits.length - this.index
    for (const action of this.generation.changes ?? []) {
      if (action === 'edit') {
        undo = Math.min(historyLimit, undo + 1)
      } else if (action === -1 && undo > 0) {
        undo--
        redo = Math.min(historyLimit, redo + 1)
      } else if (action === 1 && redo > 0) {
        redo--
        undo = Math.min(historyLimit, undo + 1)
      }
    }
    this.canUndo = undo > 0
    this.canRedo = redo > 0
    this.onHistoryChange()
  }

  private change(kind: HistoryAction, action: Command) {
    const changes = this.generation.changes ??= []
    changes.push(kind)
    this.refreshHistoryControls()
    return this.inCurrentDocument(action).finally(() => {
      changes.shift()
      this.refreshHistoryControls()
    })
  }

  edit(action: Command, effect: EditEffect | (() => EditEffect) = 'layout') {
    return this.change('edit', async () => {
      const before = this.revision()
      const editEffect = typeof effect === 'function' ? effect() : effect
      await action()
      const after = this.revision()
      if (before.doc === after.doc) return
      this.edits.splice(this.index, this.edits.length - this.index, { before, after, effect: editEffect })
      if (this.edits.length > historyLimit) this.edits.shift()
      this.index = this.edits.length
      this.onDocumentChange(after.doc)
    })
  }

  travel(direction: -1 | 1, drafts: Promise<boolean>[], restore: (target: Revision, effect: EditEffect) => Promise<void>) {
    return this.change(direction, async () => {
      if (drafts.length && (await Promise.all(drafts)).includes(false)) return
      const edit = this.edits[direction < 0 ? this.index - 1 : this.index]
      if (!edit) return
      const target = direction < 0 ? edit.before : edit.after
      await restore(target, edit.effect)
      this.index += direction
      this.onDocumentChange(target.doc)
    })
  }

  history() {
    return { edits: this.edits, index: this.index }
  }

  restoreHistory(history?: ReturnType<DocumentCommands['history']>) {
    this.edits = history?.edits ?? []
    this.index = history?.index ?? 0
    this.refreshHistoryControls()
  }
}
