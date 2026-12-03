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
