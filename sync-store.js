/* Account data lives beside the existing guest stores in the same IndexedDB. */
(() => {
  'use strict';
  function upgrade(db) {
    db.createObjectStore('accountEntries', { keyPath: ['owner', 'id'] });
    db.createObjectStore('accountDrafts');
    db.createObjectStore('syncState');
    const queue = db.createObjectStore('syncQueue', { keyPath: 'sequence', autoIncrement: true });
    queue.createIndex('owner', 'owner');
    queue.createIndex('entry', ['owner', 'id']);
  }

  function result(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function run(db, names, mode, work) {
    const tx = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('本机日记暂时无法保存。'));
    });
    done.catch(() => {});
    try {
      const value = await work(Object.fromEntries(names.map(name => [name, tx.objectStore(name)])));
      await done;
      return value;
    } catch (error) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw error;
    }
  }

  const range = owner => IDBKeyRange.bound([owner], [owner, []], false, true);
  const readable = rows => rows.filter(row => row.entry).map(row => ({
    ...row.entry, syncVersion: row.version
  }));

  function recover(store, owner, entry, label) {
    if (!entry) return;
    const id = crypto.randomUUID();
    const title = (entry.title || '日记').slice(0, 30) + '（' + label + '）';
    store.put({ owner, id, version: null, entry: { ...entry, id, title } });
    return id;
  }

  function account(db, owner) {
    const read = (names, work) => run(db, names, 'readonly', work);
    const write = (names, work) => run(db, names, 'readwrite', work);
    const getDraft = key => read(['accountDrafts'], ({ accountDrafts }) => result(accountDrafts.get([owner, key])));
    const saveDraft = (key, value) => write(['accountDrafts'], ({ accountDrafts }) => accountDrafts.put(value, [owner, key]));
    const deleteDraft = key => write(['accountDrafts'], ({ accountDrafts }) => accountDrafts.delete([owner, key]));
    const state = () => read(['syncState'], ({ syncState }) => result(syncState.get(owner)));
    const next = () => read(['syncQueue'], ({ syncQueue }) => result(syncQueue.index('owner').get(owner)));
    const pending = () => read(['syncQueue'], ({ syncQueue }) => result(syncQueue.index('owner').count(owner)));

    function queueChange(entries, queue, id, entry, previous) {
      const version = crypto.randomUUID();
      entries.put({ owner, id, entry, version });
      queue.add({ owner, id, entry, version, base: previous?.version ?? null });
      return version;
    }

    function save(entry, draftKey, expectedVersion) {
      return write(['accountEntries', 'accountDrafts', 'syncQueue'], async stores => {
        const previous = await result(stores.accountEntries.get([owner, entry.id]));
        let id = entry.id;
        if (expectedVersion !== undefined && expectedVersion !== (previous?.version ?? null)) {
          id = recover(stores.accountEntries, owner, entry, '冲突副本');
        } else {
          queueChange(stores.accountEntries, stores.syncQueue, id, entry, previous);
        }
        if (draftKey) stores.accountDrafts.delete([owner, draftKey]);
        return id;
      });
    }

    function remove(id, expectedVersion) {
      return write(['accountEntries', 'accountDrafts', 'syncQueue'], async stores => {
        const previous = await result(stores.accountEntries.get([owner, id]));
        if (!previous?.entry) return;
        if (expectedVersion !== undefined && expectedVersion !== previous.version) {
          throw new Error('这篇日记已在另一端更新，请重新核对后再删除。');
        }
        if (previous.version === null) stores.accountEntries.delete([owner, id]);
        else queueChange(stores.accountEntries, stores.syncQueue, id, null, previous);
        stores.accountDrafts.delete([owner, 'edit:' + id]);
      });
    }

    function setPlace(id, place) {
      return write(['accountEntries', 'accountDrafts', 'syncQueue'], async stores => {
        const previous = await result(stores.accountEntries.get([owner, id]));
        if (!previous?.entry) throw new Error('这篇记录已不存在。');
        const entry = { ...previous.entry, place, updatedAt: new Date().toISOString() };
        const version = queueChange(stores.accountEntries, stores.syncQueue, id, entry, previous);
        const key = [owner, `edit:${id}`];
        const draft = await result(stores.accountDrafts.get(key));
        if (draft?.syncVersion === previous.version) stores.accountDrafts.put({ ...draft, place, syncVersion: version }, key);
      });
    }

    async function importRecords(entries) {
      return write(['accountEntries', 'syncQueue'], async stores => {
        let added = 0;
        for (const entry of entries) {
          if (await result(stores.accountEntries.get([owner, entry.id]))) continue;
          queueChange(stores.accountEntries, stores.syncQueue, entry.id, entry);
          added++;
        }
        return { added, skipped: entries.length - added };
      });
    }

    function acknowledge(operation) {
      return write(['syncQueue'], ({ syncQueue }) => syncQueue.delete(operation.sequence));
    }

    function conflict(operation, remote) {
      return write(['accountEntries', 'syncQueue'], async stores => {
        const current = await result(stores.accountEntries.get([owner, operation.id]));
        const keys = await result(stores.syncQueue.index('entry').getAllKeys([owner, operation.id]));
        if (!keys.includes(operation.sequence)) return false;
        const recovered = recover(stores.accountEntries, owner, current?.entry, remote.entry ? '冲突副本' : '离线恢复');
        stores.accountEntries.put({ owner, ...remote });
        for (const key of keys) stores.syncQueue.delete(key);
        return Boolean(recovered);
      });
    }

    function apply(change, cursor, epoch) {
      return write(['accountEntries', 'syncQueue', 'syncState'], async stores => {
        const currentState = await result(stores.syncState.get(owner));
        if (currentState?.epoch !== epoch || currentState.cursor >= cursor) return true;
        if (await result(stores.syncQueue.index('entry').count([owner, change.id]))) return false;
        stores.accountEntries.put({ owner, ...change });
        stores.syncState.put({ ...currentState, cursor }, owner);
        return true;
      });
    }

    function configure(epoch) {
      return write(['accountEntries', 'syncQueue', 'syncState'], async stores => {
        const previous = await result(stores.syncState.get(owner));
        if (previous?.epoch === epoch) return false;
        if (previous) {
          const rows = await result(stores.accountEntries.getAll(range(owner)));
          const operations = await result(stores.syncQueue.index('owner').getAll(owner));
          const waiting = new Set(operations.map(operation => operation.id));
          for (const row of rows) {
            if (row.version === null) continue;
            if (waiting.has(row.id)) recover(stores.accountEntries, owner, row.entry, '待恢复');
            stores.accountEntries.delete([owner, row.id]);
          }
          for (const operation of operations) stores.syncQueue.delete(operation.sequence);
        }
        stores.syncState.put({ epoch, cursor: 0 }, owner);
        return Boolean(previous);
      });
    }

    function erase() {
      return write(['accountEntries', 'accountDrafts', 'syncQueue', 'syncState'], async stores => {
        const keys = await result(stores.syncQueue.index('owner').getAllKeys(owner));
        for (const key of keys) stores.syncQueue.delete(key);
        stores.accountEntries.delete(range(owner));
        stores.accountDrafts.delete(range(owner));
        stores.syncState.delete(owner);
      });
    }

    return {
      list: () => read(['accountEntries'], async ({ accountEntries }) => {
        return readable(await result(accountEntries.getAll(range(owner))));
      }),
      entry: id => read(['accountEntries'], async ({ accountEntries }) => {
        return (await result(accountEntries.get([owner, id])))?.entry;
      }),
      save, setPlace, remove, getDraft, saveDraft, deleteDraft, importRecords,
      state, next, pending, acknowledge, conflict, apply, configure, erase
    };
  }

  window.JournalSyncStore = { upgrade, account };
})();
