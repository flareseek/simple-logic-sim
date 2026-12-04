import assert from 'node:assert/strict';
import test from 'node:test';
import { withBrowser } from './browser-session.mjs';

async function rename(page, name) {
  await page.locator('#rename').click();
  await page.locator('#circuit-name').fill(name);
  await page.locator('#circuit-name').press('Enter');
  await page.locator('#project-title').getByText(name, { exact: true }).waitFor();
}

const status = (page, message) =>
  page.locator('#autosave-status').getByText(message, { exact: true }).waitFor({ timeout: 5000 });

test('exporting a version-1 draft updates its status without reading or rewriting the circuit', () => withBrowser(async page => {
  const record = {
    revision: 'legacy', needsExport: true,
    document: { version: 1, name: 'Old project', nodes: [], wires: [] },
  };
  const result = await page.evaluate(async record => {
    const { createDraftStore, legacyProjectId } = await import('/web/editor/draft-store.ts');
    // Recreate the original database, including a previously exported project.
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('logicbench-autosave', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('drafts').createIndex('revision', 'revision');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').put(record, '/bench/');
    tx.objectStore('drafts').put({ ...record, needsExport: false }, '/published/');
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();

    const store = createDraftStore();
    const before = await store.read();
    const listed = await store.list();
    const fullRecordAccess = [];
    const get = IDBObjectStore.prototype.get;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.get = function (key) {
      if (key === '/bench/') fullRecordAccess.push('read');
      return get.call(this, key);
    };
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value?.document) fullRecordAccess.push('write');
      return put.call(this, value, ...args);
    };
    const matched = await store.markExported(record.revision);
    IDBObjectStore.prototype.get = get;
    IDBObjectStore.prototype.put = put;
    const after = await createDraftStore().read();
    const base = document.head.appendChild(document.createElement('base'));
    base.href = '/published/';
    return { before, matched, fullRecordAccess, after, listed, legacyProjectId, published: await createDraftStore().read() };
  }, record);
  assert.deepEqual(result.before, record);
  assert.deepEqual(result.listed, [{ id: result.legacyProjectId, name: 'Old project' }]);
  assert.equal(result.matched, true);
  assert.deepEqual(result.fullRecordAccess, []);
  assert.deepEqual(result.after, { ...record, needsExport: false });
  assert.deepEqual(result.published, { ...record, needsExport: false });
}));

test('projects with the same title keep separate revisions and export state when switching', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const store = createDraftStore();
    const record = { revision: 'first', needsExport: true,
      document: { version: 1, name: 'Circuit', nodes: [], wires: [] } };
    await store.write(record, 'a');
    await store.write({ ...record, revision: 'second' }, 'b');
    const retained = await store.read('a');
    const latest = await store.readActive();
    await store.markExported('first', 'a');
    const sameName = await store.list();
    await store.write({ ...record, document: { ...record.document, name: 'Renamed' }, revision: 'third' }, 'b');
    await store.activate('a');
    const resumed = await createDraftStore().readActive();
    return { retained, latest, sameName, resumed, other: await store.read('b'), renamed: await store.list() };
  });
  assert.equal(result.retained?.revision, 'first');
  assert.equal(result.latest.id, 'b');
  assert.equal(result.latest.record.revision, 'second');
  assert.deepEqual(Object.fromEntries(result.sameName.map(p => [p.id, p.name])), { a: 'Circuit', b: 'Circuit' });
  assert.equal(result.resumed.id, 'a');
  assert.equal(result.resumed.record.revision, 'first');
  assert.equal(result.resumed.record.needsExport, false);
  assert.equal(result.other.revision, 'third');
  assert.equal(result.other.needsExport, true);
  assert.deepEqual(Object.fromEntries(result.renamed.map(p => [p.id, p.name])), { a: 'Circuit', b: 'Renamed' });
}));

test('simultaneous recovery writes preserve both projects when their base revision is shared', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const first = createDraftStore(), second = createDraftStore();
    const record = { revision: 'base', needsExport: true,
      document: { version: 1, name: 'Original', nodes: [], wires: [] } };
    await first.write(record, 'shared');
    const ids = await Promise.all([
      first.write({ ...record, revision: 'left', document: { ...record.document, name: 'Left' } }, 'shared', 'base'),
      second.write({ ...record, revision: 'right', document: { ...record.document, name: 'Right' } }, 'shared', 'base'),
    ]);
    const projects = await first.list();
    const copies = await Promise.all(projects.map(async p => {
      const draft = await first.read(p.id);
      return [p.id, [p.name, draft.document.name, draft.revision]];
    }));
    return { ids, copies, active: (await first.readActive()).id };
  });
  assert.equal(result.copies.length, 2);
  assert.deepEqual(Object.fromEntries(result.copies), {
    [result.ids[0]]: ['Left', 'Left', 'left'],
    [result.ids[1]]: ['Right', 'Right', 'right'],
  });
  assert(result.ids.includes('shared'));
  assert.equal(result.active, result.ids.find(id => id !== 'shared'));
}));

test('removing a project clears its records and selects a surviving draft within the same deployment', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore, legacyProjectId } = await import('/web/editor/draft-store.ts');
    const store = createDraftStore();
    const record = { revision: 'shared', needsExport: true,
      document: { version: 1, name: 'Circuit', nodes: [], wires: [] } };
    await store.write(record, 'a');
    await store.write(record, 'b');
    await store.write(record, 'c');
    await store.markExported('shared', 'a');
    const base = document.head.appendChild(document.createElement('base'));
    base.href = '/neighbor/';
    const neighbor = createDraftStore();
    await neighbor.write(record, 'a');
    await neighbor.markExported('shared', 'a');
    // Start with an original-format project, including its old download marker and no metadata.
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('logicbench-autosave', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').put(record, '/bench/');
    tx.objectStore('drafts').put('shared', ['/bench/', 'exported']);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    base.remove();
    const other = createDraftStore();
    const initial = (await other.list()).map(p => p.id).sort();
    await store.remove('a');
    await store.remove('a');
    const stillActive = (await store.readActive()).id;
    await store.remove('c');
    const fallback = (await store.readActive()).id;
    await store.activate('b');
    await store.remove('b');
    const oldOnly = (await store.readActive()).id;
    await store.write(record, 'b');
    await store.activate(legacyProjectId);
    await store.remove(legacyProjectId);
    const afterLegacyActive = (await store.readActive()).id;
    const afterLegacy = await other.list();
    const hasDeleted = await other.has(legacyProjectId);
    const hasRemaining = await other.has('b');
    await store.remove('b');
    const finalKeys = db.transaction('drafts').objectStore('drafts').getAllKeys();
    await new Promise((resolve, reject) => {
      finalKeys.onsuccess = resolve;
      finalKeys.onerror = () => reject(finalKeys.error);
    });
    db.close();
    return { initial, stillActive, fallback, oldOnly, afterLegacyActive, afterLegacy, hasDeleted, hasRemaining,
      active: await store.readActive(), benchKeys: finalKeys.result.filter(k => (Array.isArray(k) ? k[0] : k) === '/bench/'),
      neighbor: await neighbor.readActive() };
  });
  assert.deepEqual(result.initial, ['a', 'b', 'c', 'legacy']);
  assert.equal(result.stillActive, 'c');
  assert(['b', 'legacy'].includes(result.fallback));
  assert.equal(result.oldOnly, 'legacy');
  assert.equal(result.afterLegacyActive, 'b');
  assert.deepEqual(result.afterLegacy, [{ id: 'b', name: 'Circuit' }]);
  assert.equal(result.hasDeleted, false);
  assert.equal(result.hasRemaining, true);
  assert.equal(result.active, undefined);
  assert.deepEqual(result.benchKeys, []);
  assert.equal(result.neighbor.id, 'a');
  assert.equal(result.neighbor.record.needsExport, false);
}));

test('a failed project removal rolls back the draft, title, export status and active selection', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const store = createDraftStore();
    await store.write({ revision: 'base', needsExport: true,
      document: { version: 1, name: 'Original', nodes: [], wires: [] } }, 'original');
    await store.markExported('base', 'original');
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      if (Array.isArray(key) && key[1] === 'exported') throw Error('Storage failed');
      return remove.call(this, key);
    };
    let failed = false;
    try { await store.remove('original'); }
    catch (error) { failed = error.message === 'Storage failed'; }
    finally { IDBObjectStore.prototype.delete = remove; }
    return { failed, active: await store.readActive(), list: await store.list() };
  });
  assert.equal(result.failed, true);
  assert.equal(result.active.id, 'original');
  assert.equal(result.active.record.needsExport, false);
  assert.deepEqual(result.list, [{ id: 'original', name: 'Original' }]);
}));

test('an edit arriving after deletion saves a separate project without restoring the removed ID', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const first = createDraftStore(), second = createDraftStore();
    const record = { revision: 'first', needsExport: true,
      document: { version: 1, name: 'Original', nodes: [], wires: [] } };
    await first.write(record, 'original');
    await first.remove('original');
    const id = await second.write({ ...record, revision: 'edit' }, 'original', undefined, true);
    return { id, removed: await first.read('original'), active: await first.readActive() };
  });
  assert.notEqual(result.id, 'original');
  assert.equal(result.removed, undefined);
  assert.equal(result.active.id, result.id);
  assert.equal(result.active.record.revision, 'edit');
}));

test('removing a local copy only deletes the saved revision it came from', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const first = createDraftStore(), other = createDraftStore();
    const record = { revision: 'base', needsExport: true,
      document: { version: 1, name: 'Circuit', nodes: [], wires: [] } };
    await first.write(record, 'sibling');
    await first.write(record, 'edited');
    await other.write({ ...record, revision: 'newer' }, 'edited');
    await other.markExported('newer', 'edited');
    const stale = await first.remove('edited', 'base');
    const retained = await first.readActive();
    const current = await first.remove('edited', 'newer');
    const repeated = await first.remove('edited');
    return { stale, retained, current, repeated, active: (await first.readActive()).id, list: await first.list() };
  });
  assert.equal(result.stale, false);
  assert.equal(result.retained.id, 'edited');
  assert.equal(result.retained.record.revision, 'newer');
  assert.equal(result.retained.record.needsExport, false);
  assert.equal(result.current, true);
  assert.equal(result.repeated, true);
  assert.equal(result.active, 'sibling');
  assert.deepEqual(result.list.map(p => p.id), ['sibling']);
}));

test('a failed project write preserves the selected project and its list', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const store = createDraftStore();
    const record = { revision: 'first', needsExport: true,
      document: { version: 1, name: 'Original', nodes: [], wires: [] } };
    await store.write(record, 'a');
    const put = IDBObjectStore.prototype.put;
    let attempts = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (++attempts === 2) throw new DOMException('Storage failed', 'QuotaExceededError');
      return put.apply(this, args);
    };
    const failures = [];
    try {
      for (const [id, base] of [['b', undefined], ['a', 'first']]) {
        attempts = 0;
        try { await store.write({ ...record, revision: 'second' }, id, base); }
        catch (error) { failures.push(error.name); }
      }
    }
    finally { IDBObjectStore.prototype.put = put; }
    const active = await store.readActive();
    return { failures, activeId: active.id, revision: active.record.revision,
      partial: await store.read('b'), projects: await store.list() };
  });
  assert.deepEqual(result.failures, ['QuotaExceededError', 'QuotaExceededError']);
  assert.equal(result.activeId, 'a');
  assert.equal(result.revision, 'first');
  assert.equal(result.partial, undefined);
  assert.deepEqual(result.projects, [{ id: 'a', name: 'Original' }]);
}));

test('a late export leaves a replacement draft and other deployment paths unexported', () => withBrowser(async page => {
  const result = await page.evaluate(async () => {
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
    const first = createDraftStore();
    const base = document.head.appendChild(document.createElement('base'));
    base.href = '/second/';
    const second = createDraftStore();
    const record = { revision: 'shared', needsExport: true,
      document: { version: 1, name: 'Shared', nodes: [], wires: [] } };
    await first.write(record);
    await second.write(record);
    await first.markExported('shared');
    const untouched = await second.read();
    const secondMatch = await second.markExported('shared');
    await second.write(record);
    const rewritten = await second.read();
    await first.write({ ...record, revision: 'replacement' });
    const staleMatch = await first.markExported('shared');
    return { untouched, secondMatch, rewritten, staleMatch, replacement: await first.read() };
  });
  assert.equal(result.untouched.needsExport, true);
  assert.equal(result.secondMatch, true);
  assert.equal(result.rewritten.needsExport, true);
  assert.equal(result.staleMatch, false);
  assert.equal(result.replacement.revision, 'replacement');
  assert.equal(result.replacement.needsExport, true);
}));

for (const [operation, mode] of [['restore', 'readonly'], ['save', 'readwrite']]) {
  test('another window replaces the draft during ' + operation, () => withBrowser(async (writer, _version, origin) => {
    await writer.goto(origin);
    await rename(writer, 'First edit');
    await status(writer, 'Saved in this browser');

    const other = await writer.context().newPage();
    // A background tab may receive a broadcast before its earlier IndexedDB completion.
    // Keep the real transactions and delay delivery of just that completion.
    await other.addInitScript(mode => {
      const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
      let delayed = false;
      Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
        ...descriptor,
        set(listener) {
          if (delayed || this.mode !== mode || !this.objectStoreNames.contains('drafts'))
            return descriptor.set.call(this, listener);
          delayed = true;
          descriptor.set.call(this, event => { window.resumeDraft = () => listener.call(this, event); });
        },
      });
      window.BroadcastChannel = class extends BroadcastChannel {
        constructor(name) {
          super(name);
          this.addEventListener('message', () => { window.receivedDraft = true; });
        }
      };
    }, mode);
    await other.goto(origin);
    if (operation === 'save') {
      await status(other, 'Saved in this browser');
      await rename(other, 'Edit from the other window');
    }
    await other.waitForFunction(() => Boolean(window.resumeDraft));
    await rename(writer, 'Newest edit');
    await status(writer, 'Saved in this browser');
    await other.waitForFunction(() => window.receivedDraft);
    await other.evaluate(() => window.resumeDraft());

    await status(other, 'Another tab saved a newer circuit');
    assert.equal(await other.evaluate(() =>
      !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true,
      'the tab warns before closing its only copy of an unexported circuit');
    await writer.reload();
    await writer.locator('#project-title').getByText('Newest edit', { exact: true }).waitFor();
  }));
}
