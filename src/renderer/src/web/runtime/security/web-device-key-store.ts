// Per-host private keys are non-extractable: origin scripts can sign but cannot export them.
export type WebDeviceKeyRecord = {
  /** Host and environment, plus the pairing revision for new MyGo records. */
  id: string
  privateKey: CryptoKey
  publicKeyB64: string
  state: 'pending' | 'active'
  /** The keyed device row the host forked for this key; set once registration is confirmed. */
  deviceId?: string
  /** The pairing this key belongs to; a re-pair (new revision) starts over with its fresh code. */
  pairingRevision?: number
}

export type WebDeviceKeyStore = {
  get(id: string): Promise<WebDeviceKeyRecord | undefined>
  /** Create-exclusive: false when a record already exists (another tab won the race). */
  add(record: WebDeviceKeyRecord): Promise<boolean>
  put(record: WebDeviceKeyRecord): Promise<void>
  remove(id: string): Promise<void>
  /** Check and change an existing pairing in one transaction. Return the same record to keep it. */
  update(
    id: string,
    change: (record: WebDeviceKeyRecord) => WebDeviceKeyRecord
  ): Promise<WebDeviceKeyRecord | undefined>
}

const DB_NAME = 'orca-web-device-keys'
const STORE_NAME = 'keys'

export function webDeviceKeyId(
  hostPublicKeyB64: string,
  environmentId: string,
  revision?: number
): string {
  const id = `${hostPublicKeyB64}|${environmentId}`
  return revision === undefined ? id : `mygo:${revision}:${id}`
}

export function createIndexedDbWebDeviceKeyStore(factory: IDBFactory): WebDeviceKeyStore {
  requestPersistentWebStorage()
  let opened: Promise<IDBDatabase> | null = null
  const database = (): Promise<IDBDatabase> => {
    if (!opened) {
      const pending = new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(DB_NAME, 1)
        request.onupgradeneeded = () => {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'id' })
        }
        request.onsuccess = () => {
          const db = request.result
          db.onclose = () => {
            if (opened === pending) {
              opened = null
            }
          }
          db.onversionchange = () => {
            db.close()
            if (opened === pending) {
              opened = null
            }
          }
          resolve(db)
        }
        request.onerror = () => {
          if (opened === pending) {
            opened = null
          }
          reject(request.error ?? new Error('IndexedDB open failed'))
        }
      })
      opened = pending
    }
    return opened
  }
  const run = async <T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>,
    update?: (store: IDBObjectStore, result: T) => T
  ): Promise<T> => {
    const db = await database()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode)
      const store = transaction.objectStore(STORE_NAME)
      const request = action(store)
      let result: T
      request.onsuccess = () => {
        // WKWebView can fail while unwrapping a CryptoKey, even on a successful request.
        try {
          result = request.result
          if (result === null) {
            throw new Error('Device key could not be decoded')
          }
          if (update) {
            result = update(store, result)
          }
        } catch (error) {
          reject(error)
          transaction.abort()
        }
      }
      // Why oncomplete: a write is durable only once its transaction commits.
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(transaction.error ?? request.error)
      transaction.onabort = () => reject(transaction.error ?? request.error)
    })
  }
  return {
    get: (id) => run('readonly', (store) => store.get(id)),
    update: (id, change) =>
      run<WebDeviceKeyRecord | undefined>(
        'readwrite',
        (store) => store.get(id),
        (store, current) => {
          if (!current) {
            return undefined
          }
          const next = change(current)
          if (next !== current) {
            store.put(next)
          }
          return next
        }
      ),
    add: async (record) => {
      try {
        await run('readwrite', (store) => store.add(record))
        return true
      } catch (error) {
        if (error instanceof DOMException && error.name === 'ConstraintError') {
          return false
        }
        throw error
      }
    },
    put: async (record) => {
      await run('readwrite', (store) => store.put(record))
    },
    remove: async (id) => {
      await run('readwrite', (store) => store.delete(id))
    }
  }
}

// Why: IndexedDB is best-effort storage; without persistence the browser may evict the key and strand the pairing.
function requestPersistentWebStorage(): void {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage
  if (!storage?.persist) {
    return
  }
  void storage.persist().then(
    (persisted) => console.info(`[web] Storage persistence ${persisted ? 'granted' : 'denied'}.`),
    (error: unknown) => console.warn('[web] Storage persistence request failed.', error)
  )
}

/** Same contract in memory: unit tests, and a browser whose IndexedDB is unavailable. */
export function createMemoryWebDeviceKeyStore(): WebDeviceKeyStore {
  const records = new Map<string, WebDeviceKeyRecord>()
  return {
    get: async (id) => records.get(id),
    update: async (id, change) => {
      const current = records.get(id)
      if (!current) {
        return undefined
      }
      const next = change(current)
      records.set(id, next)
      return next
    },
    add: async (record) => {
      if (records.has(record.id)) {
        return false
      }
      records.set(record.id, record)
      return true
    },
    put: async (record) => {
      records.set(record.id, record)
    },
    remove: async (id) => {
      records.delete(id)
    }
  }
}
