import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CREDENTIALS_LOCAL_KEY,
  LEGACY_AUTH_LOCAL_KEY,
  SESSION_LOCAL_KEY,
  createSessionStorageEngine,
  parseStoredSession,
  type KeyValueStore,
} from './sessionStorage';

function createMemoryStore(): KeyValueStore & {data: Map<string, string>} {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

test('saves session redundantly in both stores and recovers if primary localStorage is cleared', async () => {
  const primary = createMemoryStore();
  const secondary = createMemoryStore();
  const engine = createSessionStorageEngine(primary, secondary);

  await engine.savePersistentSession({
    apiId: 28491032,
    apiHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
    sessionString: '1BVtsOHwBu-real-mtproto-session-string',
    phone: '+5511999998888',
    userLabel: 'Danilo',
  });

  // Both stores should have session and credentials
  assert.ok(primary.data.has(SESSION_LOCAL_KEY));
  assert.ok(secondary.data.has('session'));
  assert.ok(primary.data.has(CREDENTIALS_LOCAL_KEY));
  assert.ok(secondary.data.has('credentials'));

  // Simulate Android WebView clearing localStorage while IndexedDB persists
  primary.data.delete(SESSION_LOCAL_KEY);

  const recovered = await engine.loadPersistentSession();
  assert.ok(recovered);
  assert.equal(recovered.apiId, 28491032);
  assert.equal(recovered.sessionString, '1BVtsOHwBu-real-mtproto-session-string');
  // Self-healed back into primary store
  assert.ok(primary.data.has(SESSION_LOCAL_KEY));
});

test('explicit logout clears sessionString from both stores while preserving saved API credentials', async () => {
  const primary = createMemoryStore();
  const secondary = createMemoryStore();
  const engine = createSessionStorageEngine(primary, secondary);

  await engine.savePersistentSession({
    apiId: 1234567,
    apiHash: 'abcdef1234567890abcdef1234567890',
    sessionString: '1BVts-active-session-token',
    phone: '+5521988887777',
    userLabel: 'Usuario',
  });

  await engine.clearPersistentSessionOnly();

  // Active session must be completely gone from both stores
  assert.equal(await engine.loadPersistentSession(), null);
  assert.equal(primary.data.has(SESSION_LOCAL_KEY), false);
  assert.equal(secondary.data.has('session'), false);

  // API credentials must remain available for LoginScreen pre-fill
  const creds = await engine.loadSavedApiCredentials();
  assert.ok(creds);
  assert.equal(creds.apiId, 1234567);
  assert.equal(creds.apiHash, 'abcdef1234567890abcdef1234567890');
  assert.equal(creds.phone, '+5521988887777');

  // Clearing keys removes credentials from both stores
  await engine.clearSavedApiCredentials();
  assert.equal(await engine.loadSavedApiCredentials(), null);
  assert.equal(primary.data.has(CREDENTIALS_LOCAL_KEY), false);
  assert.equal(secondary.data.has('credentials'), false);
});

test('ignores legacy Demo Mode sessions and migrates valid legacy live sessions', async () => {
  const primary = createMemoryStore();
  const secondary = createMemoryStore();
  const engine = createSessionStorageEngine(primary, secondary);

  // Legacy demo session must be rejected and cleaned up
  primary.data.set(
    LEGACY_AUTH_LOCAL_KEY,
    JSON.stringify({
      apiId: 0,
      apiHash: '',
      session: 'demo-offline-session',
      isDemo: true,
    })
  );
  assert.equal(parseStoredSession(primary.data.get(LEGACY_AUTH_LOCAL_KEY) ?? null), null);
  assert.equal(await engine.loadPersistentSession(), null);
  assert.equal(primary.data.has(LEGACY_AUTH_LOCAL_KEY), false);

  // Valid legacy live session migrates seamlessly
  primary.data.set(
    LEGACY_AUTH_LOCAL_KEY,
    JSON.stringify({
      apiId: 998877,
      apiHash: '1234567890abcdef1234567890abcdef',
      session: '1BVts-migrated-live-session',
      phone: '+5511977776666',
      userLabel: 'Live User',
      isDemo: false,
    })
  );
  const migrated = await engine.loadPersistentSession();
  assert.ok(migrated);
  assert.equal(migrated.sessionString, '1BVts-migrated-live-session');
  assert.equal(primary.data.has(LEGACY_AUTH_LOCAL_KEY), false);
  assert.ok(secondary.data.has('session'));
});

test('persists channelId and accessHash redundantly, self-heals, and clears on logout', async () => {
  const primary = createMemoryStore();
  const secondary = createMemoryStore();
  const engine = createSessionStorageEngine(primary, secondary);

  await engine.saveStorageChannelRef({
    channelId: '2147483649',
    accessHash: '-8849201928374651234',
  });

  // Simulate primary store evicted -> must recover from secondary IndexedDB
  primary.data.clear();
  const recovered = await engine.loadStorageChannelRef();
  assert.deepEqual(recovered, {
    channelId: '2147483649',
    accessHash: '-8849201928374651234',
  });

  // Explicit logout must clear channel ref so another account does not reuse it
  await engine.clearPersistentSessionOnly();
  assert.equal(await engine.loadStorageChannelRef(), null);
});
