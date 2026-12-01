const PROOF_DATABASE_NAME = 'pindao-local-media-v1'
const PROOF_DATABASE_VERSION = 1
const PROOF_STORE_NAME = 'order-proof-images'

interface StoredProofBlob {
  storageKey: string
  blob: Blob
  savedAt: string
}

export class ProofStorageError extends Error {}

let databasePromise: Promise<IDBDatabase> | undefined

/** 将同一次发布的全部水印图放进一个 IndexedDB 事务，避免只保存一部分。 */
export async function saveProofImageBlobs(images: Array<{ storageKey: string; blob: Blob }>) {
  if (!images.length) throw new ProofStorageError('没有可保存的水印图片。')
  const database = await openProofDatabase()
  const transaction = database.transaction(PROOF_STORE_NAME, 'readwrite')
  const store = transaction.objectStore(PROOF_STORE_NAME)
  const savedAt = new Date().toISOString()
  images.forEach(({ storageKey, blob }) => {
    store.put({ storageKey, blob, savedAt } satisfies StoredProofBlob)
  })
  await transactionFinished(transaction, '水印图片保存失败，浏览器存储空间可能不足。')
}

export async function loadProofImageBlob(storageKey: string) {
  const database = await openProofDatabase()
  const transaction = database.transaction(PROOF_STORE_NAME, 'readonly')
  const finished = transactionFinished(transaction, '无法读取已发布的凭证图片。')
  const request = transaction.objectStore(PROOF_STORE_NAME).get(storageKey)
  const [record] = await Promise.all([
    requestResult<StoredProofBlob | undefined>(request, '无法读取已发布的凭证图片。'),
    finished,
  ])
  return record?.blob
}

/** 新版本发布成功后清理旧版本；删除失败不会影响已经发布的新凭证。 */
export async function deleteProofImageBlobs(storageKeys: string[]) {
  if (!storageKeys.length) return
  const database = await openProofDatabase()
  const transaction = database.transaction(PROOF_STORE_NAME, 'readwrite')
  const store = transaction.objectStore(PROOF_STORE_NAME)
  storageKeys.forEach((storageKey) => store.delete(storageKey))
  await transactionFinished(transaction, '旧凭证图片清理失败。')
}

function openProofDatabase() {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new ProofStorageError('当前浏览器不支持本地图片存储，无法发布凭证。'))
  }

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(PROOF_DATABASE_NAME, PROOF_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(PROOF_STORE_NAME)) {
        database.createObjectStore(PROOF_STORE_NAME, { keyPath: 'storageKey' })
      }
    }
    request.onerror = () => {
      databasePromise = undefined
      reject(new ProofStorageError('无法打开浏览器图片存储，请检查隐私模式或存储权限。'))
    }
    request.onblocked = () => {
      databasePromise = undefined
      reject(new ProofStorageError('图片存储正在被其他页面占用，请关闭其他标签页后重试。'))
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => {
        database.close()
        databasePromise = undefined
      }
      resolve(database)
    }
  })
  return databasePromise
}

function requestResult<T>(request: IDBRequest<T>, message: string) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new ProofStorageError(message))
  })
}

function transactionFinished(transaction: IDBTransaction, message: string) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(new ProofStorageError(message))
    transaction.onabort = () => reject(new ProofStorageError(message))
  })
}
