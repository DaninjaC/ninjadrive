import type {
  AuthSession,
  SavedApiCredentials,
  StoredChannelRef,
} from '../types/drive';

export const SESSION_LOCAL_KEY = 'ninjadrive_persistent_session_v1';
export const CREDENTIALS_LOCAL_KEY = 'ninjadrive_saved_credentials_v1';
export const CHANNEL_LOCAL_KEY = 'ninjadrive_storage_channel_v1';
export const LEGACY_AUTH_LOCAL_KEY = 'ninjadrive_auth_session_v1';

const IDB_NAME = 'ninjadrive_auth_db';
const IDB_VERSION = 1;
const IDB_STORE = 'auth_kv';
const IDB_SESSION_KEY = 'session';
const IDB_CREDENTIALS_KEY = 'credentials';
const IDB_CHANNEL_KEY = 'storage_channel';

export interface KeyValueStore {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

/**
 * Validates and normalizes a persisted AuthSession payload (supports legacy `session` field too).
 */
export function parseStoredSession(raw: string | null): AuthSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;

    // Never restore any leftover demo session from older builds
    if (parsed.isDemo === true) return null;

    const apiId = Number(parsed.apiId);
    const apiHash =
      typeof parsed.apiHash === 'string' ? parsed.apiHash.trim() : '';
    const sessionString =
      typeof parsed.sessionString === 'string'
        ? parsed.sessionString.trim()
        : typeof parsed.session === 'string'
          ? parsed.session.trim()
          : '';

    if (
      !Number.isInteger(apiId) ||
      apiId <= 0 ||
      apiHash.length < 16 ||
      !sessionString ||
      sessionString === 'demo-offline-session'
    ) {
      return null;
    }

    const phone = typeof parsed.phone === 'string' ? parsed.phone : '';
    const userLabel =
      typeof parsed.userLabel === 'string' && parsed.userLabel.trim()
        ? parsed.userLabel.trim()
        : phone || 'Conta Telegram';

    return {
      apiId,
      apiHash,
      sessionString,
      phone,
      userLabel,
    };
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes saved API credentials (apiId + apiHash + optional phone).
 */
export function parseStoredCredentials(
  raw: string | null
): SavedApiCredentials | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;

    const apiId = Number(parsed.apiId);
    const apiHash =
      typeof parsed.apiHash === 'string' ? parsed.apiHash.trim() : '';
    if (!Number.isInteger(apiId) || apiId <= 0 || apiHash.length < 16) {
      return null;
    }

    const phone =
      typeof parsed.phone === 'string' && parsed.phone.trim()
        ? parsed.phone.trim()
        : undefined;

    return {
      apiId,
      apiHash,
      phone,
    };
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes a persisted Telegram channel pointer ({ channelId, accessHash }).
 */
export function parseStoredChannelRef(
  raw: string | null
): StoredChannelRef | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const channelId =
      typeof parsed.channelId === 'string'
        ? parsed.channelId.trim()
        : typeof parsed.channelId === 'number'
          ? String(parsed.channelId)
          : '';
    const accessHash =
      typeof parsed.accessHash === 'string'
        ? parsed.accessHash.trim()
        : typeof parsed.accessHash === 'number'
          ? String(parsed.accessHash)
          : '';

    if (!/^-?\d+$/.test(channelId) || !/^-?\d+$/.test(accessHash)) {
      return null;
    }
    return {channelId, accessHash};
  } catch {
    return null;
  }
}

function createLocalStorageAdapter(): KeyValueStore {
  return {
    async get(key: string): Promise<string | null> {
      try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    async set(key: string, value: string): Promise<void> {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(key, value);
        }
      } catch {
        // Ignore storage quota errors
      }
    },
    async remove(key: string): Promise<void> {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(key);
        }
      } catch {
        // Ignore storage removal errors
      }
    },
  };
}

function openAuthDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function createIndexedDbAdapter(): KeyValueStore {
  return {
    async get(key: string): Promise<string | null> {
      const db = await openAuthDatabase();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = () => {
            resolve(typeof req.result === 'string' ? req.result : null);
          };
          req.onerror = () => resolve(null);
          tx.oncomplete = () => db.close();
          tx.onerror = () => db.close();
        } catch {
          db.close();
          resolve(null);
        }
      });
    },
    async set(key: string, value: string): Promise<void> {
      const db = await openAuthDatabase();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(value, key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    },
    async remove(key: string): Promise<void> {
      const db = await openAuthDatabase();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    },
  };
}

/**
 * Redundant dual-store session manager (localStorage + IndexedDB) so sessions survive
 * browser restarts and Android WebView / Capacitor lifecycle kills reliably.
 */
export function createSessionStorageEngine(
  primaryStore: KeyValueStore,
  secondaryStore: KeyValueStore
) {
  const saveCredentials = async (
    credentials: SavedApiCredentials
  ): Promise<void> => {
    const serialized = JSON.stringify({
      apiId: credentials.apiId,
      apiHash: credentials.apiHash.trim(),
      phone: credentials.phone?.trim() || undefined,
    });
    await Promise.all([
      primaryStore.set(CREDENTIALS_LOCAL_KEY, serialized),
      secondaryStore.set(IDB_CREDENTIALS_KEY, serialized),
    ]);
  };

  const savePersistentSession = async (session: AuthSession): Promise<void> => {
    const normalized: AuthSession = {
      apiId: session.apiId,
      apiHash: session.apiHash.trim(),
      sessionString: session.sessionString.trim(),
      phone: session.phone.trim(),
      userLabel: session.userLabel.trim() || session.phone.trim() || 'Conta Telegram',
    };

    const serializedSession = JSON.stringify(normalized);
    await Promise.all([
      primaryStore.set(SESSION_LOCAL_KEY, serializedSession),
      secondaryStore.set(IDB_SESSION_KEY, serializedSession),
      saveCredentials({
        apiId: normalized.apiId,
        apiHash: normalized.apiHash,
        phone: normalized.phone,
      }),
      primaryStore.remove(LEGACY_AUTH_LOCAL_KEY),
    ]);
  };

  const loadPersistentSession = async (): Promise<AuthSession | null> => {
    const primaryRaw = await primaryStore.get(SESSION_LOCAL_KEY);
    const primarySession = parseStoredSession(primaryRaw);

    if (primarySession) {
      // Self-heal secondary IndexedDB store if missing
      const secondaryRaw = await secondaryStore.get(IDB_SESSION_KEY);
      if (!parseStoredSession(secondaryRaw)) {
        await secondaryStore.set(
          IDB_SESSION_KEY,
          JSON.stringify(primarySession)
        );
      }
      return primarySession;
    }

    const secondaryRaw = await secondaryStore.get(IDB_SESSION_KEY);
    const secondarySession = parseStoredSession(secondaryRaw);
    if (secondarySession) {
      // Self-heal primary localStorage store
      await primaryStore.set(
        SESSION_LOCAL_KEY,
        JSON.stringify(secondarySession)
      );
      return secondarySession;
    }

    // One-time migration from legacy v1 key (skips demo sessions)
    const legacyRaw = await primaryStore.get(LEGACY_AUTH_LOCAL_KEY);
    const legacySession = parseStoredSession(legacyRaw);
    if (legacySession) {
      await savePersistentSession(legacySession);
      return legacySession;
    }
    if (legacyRaw) {
      await primaryStore.remove(LEGACY_AUTH_LOCAL_KEY);
    }

    return null;
  };

  /**
   * Explicit logout: clears active `sessionString` from BOTH localStorage and IndexedDB,
   * while keeping saved `apiId` & `apiHash` pre-filled for LoginScreen convenience.
   */
  const clearPersistentSessionOnly = async (): Promise<void> => {
    // Ensure apiId/apiHash are backed up in credentials store before removing session
    const existing = await loadPersistentSession();
    if (existing) {
      await saveCredentials({
        apiId: existing.apiId,
        apiHash: existing.apiHash,
        phone: existing.phone,
      });
    }

    await Promise.all([
      primaryStore.remove(SESSION_LOCAL_KEY),
      primaryStore.remove(LEGACY_AUTH_LOCAL_KEY),
      primaryStore.remove(CHANNEL_LOCAL_KEY),
      secondaryStore.remove(IDB_SESSION_KEY),
      secondaryStore.remove(IDB_CHANNEL_KEY),
    ]);
  };

  const saveStorageChannelRef = async (
    channelRef: StoredChannelRef
  ): Promise<void> => {
    const normalized: StoredChannelRef = {
      channelId: channelRef.channelId.trim(),
      accessHash: channelRef.accessHash.trim(),
    };
    const serialized = JSON.stringify(normalized);
    await Promise.all([
      primaryStore.set(CHANNEL_LOCAL_KEY, serialized),
      secondaryStore.set(IDB_CHANNEL_KEY, serialized),
    ]);
  };

  const loadStorageChannelRef = async (): Promise<StoredChannelRef | null> => {
    const primaryRaw = await primaryStore.get(CHANNEL_LOCAL_KEY);
    const primaryRef = parseStoredChannelRef(primaryRaw);
    if (primaryRef) {
      const secondaryRaw = await secondaryStore.get(IDB_CHANNEL_KEY);
      if (!parseStoredChannelRef(secondaryRaw)) {
        await secondaryStore.set(IDB_CHANNEL_KEY, JSON.stringify(primaryRef));
      }
      return primaryRef;
    }

    const secondaryRaw = await secondaryStore.get(IDB_CHANNEL_KEY);
    const secondaryRef = parseStoredChannelRef(secondaryRaw);
    if (secondaryRef) {
      await primaryStore.set(CHANNEL_LOCAL_KEY, JSON.stringify(secondaryRef));
      return secondaryRef;
    }

    return null;
  };

  const clearStorageChannelRef = async (): Promise<void> => {
    await Promise.all([
      primaryStore.remove(CHANNEL_LOCAL_KEY),
      secondaryStore.remove(IDB_CHANNEL_KEY),
    ]);
  };

  const loadSavedApiCredentials =
    async (): Promise<SavedApiCredentials | null> => {
      const primaryRaw = await primaryStore.get(CREDENTIALS_LOCAL_KEY);
      const primaryCreds = parseStoredCredentials(primaryRaw);
      if (primaryCreds) {
        const secondaryRaw = await secondaryStore.get(IDB_CREDENTIALS_KEY);
        if (!parseStoredCredentials(secondaryRaw)) {
          await secondaryStore.set(
            IDB_CREDENTIALS_KEY,
            JSON.stringify(primaryCreds)
          );
        }
        return primaryCreds;
      }

      const secondaryRaw = await secondaryStore.get(IDB_CREDENTIALS_KEY);
      const secondaryCreds = parseStoredCredentials(secondaryRaw);
      if (secondaryCreds) {
        await primaryStore.set(
          CREDENTIALS_LOCAL_KEY,
          JSON.stringify(secondaryCreds)
        );
        return secondaryCreds;
      }

      return null;
    };

  const clearSavedApiCredentials = async (): Promise<void> => {
    await Promise.all([
      primaryStore.remove(CREDENTIALS_LOCAL_KEY),
      secondaryStore.remove(IDB_CREDENTIALS_KEY),
    ]);
  };

  return {
    savePersistentSession,
    loadPersistentSession,
    clearPersistentSessionOnly,
    saveCredentials,
    loadSavedApiCredentials,
    clearSavedApiCredentials,
    saveStorageChannelRef,
    loadStorageChannelRef,
    clearStorageChannelRef,
  };
}

const defaultEngine = createSessionStorageEngine(
  createLocalStorageAdapter(),
  createIndexedDbAdapter()
);

export const savePersistentSession = defaultEngine.savePersistentSession;
export const loadPersistentSession = defaultEngine.loadPersistentSession;
export const clearPersistentSessionOnly =
  defaultEngine.clearPersistentSessionOnly;
export const saveApiCredentials = defaultEngine.saveCredentials;
export const loadSavedApiCredentials = defaultEngine.loadSavedApiCredentials;
export const clearSavedApiCredentials = defaultEngine.clearSavedApiCredentials;
export const saveStorageChannelRef = defaultEngine.saveStorageChannelRef;
export const loadStorageChannelRef = defaultEngine.loadStorageChannelRef;
export const clearStorageChannelRef = defaultEngine.clearStorageChannelRef;
