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
    const { createDraftStore } = await import('/web/editor/draft-store.ts');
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
    return { before, matched, fullRecordAccess, after, published: await createDraftStore().read() };
  }, record);
  assert.deepEqual(result.before, record);
  assert.equal(result.matched, true);
  assert.deepEqual(result.fullRecordAccess, []);
  assert.deepEqual(result.after, { ...record, needsExport: false });
  assert.deepEqual(result.published, { ...record, needsExport: false });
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
