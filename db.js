// Small IndexedDB wrapper. All patient data lives in this one database on the phone.
//
// Stores
//   shifts   { id, startTime, endTime, status: 'open' | 'closed' | 'transferred' }
//   patients { id, shiftId, name, mrn, note, createdAt }
//   charges  { id, patientId, code, label, group, dateOfService: 'YYYY-MM-DD', enteredAt, transferred }
//   kv       { key, value }   settings and the code config; never patient data

const NAME = 'ob-charge-capture';
const VERSION = 1;

let opening;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('shifts', { keyPath: 'id' });
        d.createObjectStore('patients', { keyPath: 'id' }).createIndex('shiftId', 'shiftId');
        d.createObjectStore('charges', { keyPath: 'id' }).createIndex('patientId', 'patientId');
        d.createObjectStore('kv', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => { d.close(); opening = null; };
        resolve(d);
      };
      req.onerror = () => { opening = null; reject(req.error); };
      req.onblocked = () => reject(new Error('The database is open in another tab. Close it and reopen the app.'));
    });
  }
  return opening;
}

const result = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Storage write was cancelled.'));
});

export async function get(store, key) {
  const d = await open();
  return result(d.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const d = await open();
  return result(d.transaction(store).objectStore(store).getAll());
}

export async function byIndex(store, index, value) {
  const d = await open();
  return result(d.transaction(store).objectStore(store).index(index).getAll(value));
}

export async function put(store, value) {
  const d = await open();
  const tx = d.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return finished(tx);
}

export async function putMany(store, values) {
  const d = await open();
  const tx = d.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return finished(tx);
}

export async function del(store, key) {
  const d = await open();
  const tx = d.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return finished(tx);
}

export async function kvGet(key, fallback) {
  const row = await get('kv', key);
  return row === undefined ? fallback : row.value;
}

export function kvSet(key, value) {
  return put('kv', { key, value });
}

export function kvDel(key) {
  return del('kv', key);
}

// Deletes run in a single transaction with plain callbacks (no awaits inside),
// so either the whole shift goes or none of it does.

function deletePatientIn(tx, patientId) {
  const charges = tx.objectStore('charges');
  charges.index('patientId').getAllKeys(patientId).onsuccess = (e) => {
    for (const id of e.target.result) charges.delete(id);
  };
  tx.objectStore('patients').delete(patientId);
}

export async function deletePatient(patientId) {
  const d = await open();
  const tx = d.transaction(['patients', 'charges'], 'readwrite');
  deletePatientIn(tx, patientId);
  return finished(tx);
}

export async function deleteShift(shiftId) {
  const d = await open();
  const tx = d.transaction(['shifts', 'patients', 'charges'], 'readwrite');
  tx.objectStore('patients').index('shiftId').getAllKeys(shiftId).onsuccess = (e) => {
    for (const id of e.target.result) deletePatientIn(tx, id);
  };
  tx.objectStore('shifts').delete(shiftId);
  return finished(tx);
}

export async function clearPatientData() {
  const d = await open();
  const tx = d.transaction(['shifts', 'patients', 'charges'], 'readwrite');
  tx.objectStore('shifts').clear();
  tx.objectStore('patients').clear();
  tx.objectStore('charges').clear();
  return finished(tx);
}
