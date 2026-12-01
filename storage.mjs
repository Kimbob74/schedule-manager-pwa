const DB_NAME = 'schedule-manager-pwa';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('states')) request.result.createObjectStore('states');
      if (!request.result.objectStoreNames.contains('backups')) request.result.createObjectStore('backups', {autoIncrement:true});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getState(repoUrl) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('states').objectStore('states').get(repoUrl.toLowerCase());
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function putState(repoUrl, state) {
  const db = await open();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('states', 'readwrite');
      transaction.objectStore('states').put(state, repoUrl.toLowerCase());
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export async function putBackup(repoUrl, source, document) {
  const db = await open();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('backups','readwrite');
      transaction.objectStore('backups').add({repoUrl,source,document,createdAt:new Date().toISOString()});
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export async function getBackups(repoUrl) {
  const db = await open();
  try {
    return await new Promise((resolve,reject) => {
      const request = db.transaction('backups').objectStore('backups').getAll();
      request.onsuccess = () => resolve(request.result.filter(item => item.repoUrl === repoUrl));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
