export interface QueuedUpload {
  id: string;
  jobId: string;
  name: string;
  mimeType: string;
  blob?: Blob;
  dataUrl: string;
  createdAt: string;
}

const DB_NAME = 'contractorhub-offline-queue';
const DB_VERSION = 1;
const STORE_NAME = 'photoQueue';
const JOB_INDEX = 'byJobId';

const MIME_TO_EXTENSION: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const EXTENSION_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/**
 * Generates a collision-safe queue ID using `crypto.randomUUID()` when available,
 * falling back to a timestamp + random suffix.
 */
export function createQueueUploadId(): string {
  if (typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function') {
    return `queue-${globalThis.crypto.randomUUID()}`;
  }
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `queue-${Date.now()}-${randomPart}`;
}

/**
 * Resolves the target MIME type and extension for an image file, preserving
 * PNG/WebP formats instead of coercing every file to `.jpg`.
 */
export function resolvePhotoOutputFormat(file: Pick<File, 'name' | 'type'>): {
  mimeType: string;
  extension: string;
} {
  const normalizedType = (file.type || '').toLowerCase();
  if (MIME_TO_EXTENSION[normalizedType]) {
    return {
      mimeType: normalizedType === 'image/jpg' ? 'image/jpeg' : normalizedType,
      extension: MIME_TO_EXTENSION[normalizedType],
    };
  }

  const dotIdx = file.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
  const mappedMime = EXTENSION_TO_MIME[ext];
  if (mappedMime) {
    return {
      mimeType: mappedMime,
      extension: ext === '.jpeg' ? '.jpg' : ext,
    };
  }

  return { mimeType: 'image/jpeg', extension: '.jpg' };
}

/**
 * Builds a filename whose extension matches the actual output MIME type.
 */
export function buildOutputFileName(originalName: string, actualMimeType: string): string {
  const normalizedMime = (actualMimeType || '').toLowerCase();
  const ext = MIME_TO_EXTENSION[normalizedMime] ?? '.jpg';
  const baseName = originalName.replace(/\.[^/.]+$/, '') || 'photo';
  return `${baseName}${ext}`;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: string; code?: number; message?: string };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014 ||
    (typeof candidate.message === 'string' && /quota/i.test(candidate.message))
  );
}

function openQueueDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser environment.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex(JOB_INDEX, 'jobId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open offline photo queue database.'));
  });
}

function runTransaction<T>(
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore, resolve: (value: T) => void, reject: (reason?: unknown) => void) => void
): Promise<T> {
  return openQueueDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        let settled = false;

        const safeResolve = (value: T) => {
          if (!settled) {
            settled = true;
            resolve(value);
          }
        };

        const safeReject = (reason?: unknown) => {
          if (!settled) {
            settled = true;
            reject(reason);
          }
        };

        tx.onabort = () => safeReject(tx.error ?? new Error('Offline photo queue transaction aborted.'));
        tx.onerror = () => safeReject(tx.error ?? new Error('Offline photo queue transaction failed.'));
        tx.oncomplete = () => {
          db.close();
        };

        executor(store, safeResolve, safeReject);
      })
  );
}

export async function getQueuedUploads(jobId: string): Promise<QueuedUpload[]> {
  if (!jobId) return [];
  return runTransaction<QueuedUpload[]>('readonly', (store, resolve, reject) => {
    const index = store.index(JOB_INDEX);
    const request = index.getAll(jobId);
    request.onsuccess = () => {
      const items = Array.isArray(request.result) ? (request.result as QueuedUpload[]) : [];
      items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      resolve(items);
    };
    request.onerror = () => reject(request.error);
  });
}

export async function putQueuedUpload(item: QueuedUpload): Promise<void> {
  return runTransaction<void>('readwrite', (store, resolve, reject) => {
    const request = store.put(item);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function removeQueuedUpload(id: string): Promise<void> {
  return runTransaction<void>('readwrite', (store, resolve, reject) => {
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function replaceQueuedUploads(jobId: string, items: QueuedUpload[]): Promise<void> {
  return runTransaction<void>('readwrite', (store, resolve, reject) => {
    const index = store.index(JOB_INDEX);
    const keyReq = index.getAllKeys(jobId);
    keyReq.onsuccess = () => {
      const existingKeys = keyReq.result || [];
      for (const key of existingKeys) {
        store.delete(key);
      }
      for (const item of items) {
        store.put(item);
      }
      resolve();
    };
    keyReq.onerror = () => reject(keyReq.error);
  });
}

export async function clearQueuedUploads(jobId: string): Promise<void> {
  return replaceQueuedUploads(jobId, []);
}
