import {Api, TelegramClient} from 'telegram';
import {CustomFile} from 'telegram/client/uploads';
import {StringSession} from 'telegram/sessions';
import bigInt from 'big-integer';
import type {
  AuthSession,
  DriveFile,
  DriveIndex,
  TelegramRecipient,
} from '../types/drive';
import {
  CURRENT_INDEX_VERSION,
  INDEX_FILE_NAME,
  type ChannelHistoryMessage,
  batchMessageIds,
  createEmptyDriveIndex,
  extractInitials,
  mergeDriveIndices,
  pruneTombstones,
  rebuildIndexFromMessages,
} from './driveIndex';
import {normalizeCheckInInterval} from './activityGuard';
import {resolveChunkByteRanges} from './chunkTransfer';
import {
  clearStorageChannelRef,
  loadStorageChannelRef,
  savePersistentSession,
  saveStorageChannelRef,
} from './sessionStorage';
import {createSerializedTaskQueue, runWithRetry} from './saveQueue';

export const STORAGE_CHANNEL_TITLE = 'TeleDrive_Storage';
const INDEX_BACKUP_RETENTION_COUNT = 5;

export class StorageChannelNotFoundError extends Error {
  readonly code = 'STORAGE_CHANNEL_NOT_FOUND';
  constructor(
    message: string = `Nenhum canal ${STORAGE_CHANNEL_TITLE} encontrado na sua conta.`
  ) {
    super(message);
    this.name = 'StorageChannelNotFoundError';
  }
}

export class IndexReadError extends Error {
  readonly code = 'INDEX_READ_FAILED';
  constructor(
    message: string = 'Falha ao ler o índice no Telegram — nenhum dado foi alterado.'
  ) {
    super(message);
    this.name = 'IndexReadError';
  }
}

const indexSaveQueue = createSerializedTaskQueue();

export interface StoredTelegramState {
  client: TelegramClient | null;
  channelEntity: Api.Channel | null;
  lastPinnedMessageId: number | null;
}

const runtime: StoredTelegramState = {
  client: null,
  channelEntity: null,
  lastPinnedMessageId: null,
};

export async function disconnectTelegramClient(): Promise<void> {
  if (runtime.client) {
    try {
      await runtime.client.disconnect();
    } catch {
      // Ignore disconnect cleanup error
    }
  }
  runtime.client = null;
  runtime.channelEntity = null;
  runtime.lastPinnedMessageId = null;
}

export function getActiveTelegramClient(): TelegramClient | null {
  return runtime.client;
}

export interface InteractiveLoginHandlers {
  onCodeRequired: () => Promise<string>;
  onPasswordRequired: (hint?: string) => Promise<string>;
  onError?: (err: Error) => void;
}

/**
 * Connects directly to Telegram MTProto servers over WebSockets (useWSS: true)
 * using user-provided api_id and api_hash (never hardcoded).
 */
export async function loginWithTelegramCredentials(params: {
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  handlers: InteractiveLoginHandlers;
}): Promise<AuthSession> {
  await disconnectTelegramClient();

  const stringSession = new StringSession('');
  const client = new TelegramClient(stringSession, params.apiId, params.apiHash, {
    connectionRetries: 5,
    useWSS: true,
    autoReconnect: true,
  });

  await client.start({
    phoneNumber: async () => params.phoneNumber,
    phoneCode: async () => params.handlers.onCodeRequired(),
    password: async (hint?: string) => params.handlers.onPasswordRequired(hint),
    onError: (err) => {
      params.handlers.onError?.(err);
    },
  });

  const savedStringSession = client.session.save() as unknown as string;
  const me = await client.getMe();
  const userObj = me as unknown as {
    firstName?: string;
    lastName?: string;
    username?: string;
    phone?: string;
  };
  const displayName =
    [userObj?.firstName, userObj?.lastName].filter(Boolean).join(' ').trim() ||
    (userObj?.username ? `@${userObj.username}` : params.phoneNumber);

  runtime.client = client;

  const session: AuthSession = {
    apiId: params.apiId,
    apiHash: params.apiHash,
    sessionString: savedStringSession,
    phone: params.phoneNumber,
    userLabel: displayName,
  };
  await savePersistentSession(session);
  return session;
}

/**
 * Restores an existing StringSession from persistent storage and verifies active Telegram connectivity.
 */
export async function resumeTelegramSession(
  saved: AuthSession
): Promise<TelegramClient> {
  if (runtime.client && runtime.client.connected) {
    return runtime.client;
  }

  const client = new TelegramClient(
    new StringSession(saved.sessionString),
    saved.apiId,
    saved.apiHash,
    {
      connectionRetries: 5,
      useWSS: true,
      autoReconnect: true,
    }
  );

  await client.connect();
  const authorized = await client.isUserAuthorized();
  if (!authorized) {
    await client.disconnect();
    throw new Error('Sessão do Telegram expirada. Faça login novamente.');
  }

  runtime.client = client;
  return client;
}

function extractChannelRef(channel: Api.Channel): {
  channelId: string;
  accessHash: string;
} | null {
  const idStr = channel.id !== undefined ? String(channel.id) : '';
  const hashStr =
    channel.accessHash !== undefined ? String(channel.accessHash) : '';
  if (!idStr || !hashStr) return null;
  return {channelId: idStr, accessHash: hashStr};
}

function isUsableStorageChannel(entity: unknown): entity is Api.Channel {
  if (!entity || typeof entity !== 'object') return false;
  const ch = entity as {
    className?: string;
    title?: string;
    left?: boolean;
  };
  return (
    ch.className === 'Channel' &&
    ch.title === STORAGE_CHANNEL_TITLE &&
    ch.left !== true
  );
}

/**
 * Resolves the private `TeleDrive_Storage` channel safely:
 * 1. Tries direct resolution via persisted { channelId, accessHash } in localStorage/IndexedDB.
 * 2. Searches BOTH active (folder: 0) AND archived (folder: 1) dialogs with NO 120-dialog cap.
 * 3. NEVER auto-creates a new channel if not found — throws StorageChannelNotFoundError so the UI
 *    can ask for explicit user confirmation.
 */
export async function ensureStorageChannel(options?: {
  forceDialogSearch?: boolean;
}): Promise<Api.Channel> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  if (runtime.channelEntity && !options?.forceDialogSearch) {
    return runtime.channelEntity;
  }

  if (options?.forceDialogSearch) {
    runtime.channelEntity = null;
    await clearStorageChannelRef();
  }

  // Step 1: Direct resolution via persisted { channelId, accessHash }
  if (!options?.forceDialogSearch) {
    const savedRef = await loadStorageChannelRef();
    if (savedRef) {
      try {
        const result = await runtime.client.invoke(
          new Api.channels.GetChannels({
            id: [
              new Api.InputChannel({
                channelId: bigInt(savedRef.channelId),
                accessHash: bigInt(savedRef.accessHash),
              }),
            ],
          })
        );
        const chats =
          (result as unknown as {chats?: Api.TypeChat[]}).chats || [];
        const matched = chats.find((c) => isUsableStorageChannel(c));
        if (matched) {
          runtime.channelEntity = matched;
          const refreshedRef = extractChannelRef(matched);
          if (refreshedRef) {
            await saveStorageChannelRef(refreshedRef);
          }
          return matched;
        }
      } catch {
        // Persisted pointer may be stale or migrated; fall through to full dialog search
      }
    }
  }

  // Step 2: Exhaustive search across BOTH active (folder: 0) and archived (folder: 1) dialogs
  for (const folderId of [0, 1]) {
    for await (const dialog of runtime.client.iterDialogs({folder: folderId})) {
      if (isUsableStorageChannel(dialog.entity)) {
        const found = dialog.entity;
        runtime.channelEntity = found;
        const ref = extractChannelRef(found);
        if (ref) {
          await saveStorageChannelRef(ref);
        }
        return found;
      }
    }
  }

  // Step 3: NEVER auto-create — require explicit user confirmation
  throw new StorageChannelNotFoundError();
}

/**
 * Explicitly creates a brand-new `TeleDrive_Storage` channel ONLY when confirmed by the user.
 */
export async function createNewStorageChannel(): Promise<Api.Channel> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const created = await runtime.client.invoke(
    new Api.channels.CreateChannel({
      title: STORAGE_CHANNEL_TITLE,
      about: 'Armazenamento privado NinjaDrive via Telegram MTProto',
      broadcast: true,
      megagroup: false,
    })
  );

  const chats = (created as unknown as {chats?: Api.TypeChat[]}).chats || [];
  const channel = chats.find((c) => c.className === 'Channel') as
    | Api.Channel
    | undefined;
  if (!channel) {
    throw new Error(
      `Não foi possível localizar o canal recém-criado ${STORAGE_CHANNEL_TITLE}.`
    );
  }

  runtime.channelEntity = channel;
  const ref = extractChannelRef(channel);
  if (ref) {
    await saveStorageChannelRef(ref);
  }
  return channel;
}

function getMessageFileName(msg: Api.Message): string | undefined {
  const doc = msg.document;
  if (!doc) return undefined;
  const fileNameAttr = doc.attributes?.find(
    (a) => a.className === 'DocumentAttributeFilename'
  ) as {fileName?: string} | undefined;
  return fileNameAttr?.fileName;
}

async function fetchPinnedIndexMessage(channel: Api.Channel): Promise<{
  foundPinnedMessage: boolean;
  messageId: number | null;
  index: DriveIndex | null;
}> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const pinnedMessages = await runtime.client.getMessages(channel, {
    limit: 20,
    filter: new Api.InputMessagesFilterPinned(),
  });

  const indexMsg = pinnedMessages.find(
    (m) => getMessageFileName(m) === INDEX_FILE_NAME
  );

  if (!indexMsg) {
    return {foundPinnedMessage: false, messageId: null, index: null};
  }

  let downloaded: Buffer | string | undefined;
  try {
    downloaded = await runtime.client.downloadMedia(indexMsg, {});
  } catch (err) {
    throw new IndexReadError(
      `Falha ao baixar o index.json fixado no Telegram (${
        err instanceof Error ? err.message : 'erro de rede'
      }). Nenhum dado foi alterado.`
    );
  }

  if (!downloaded) {
    throw new IndexReadError(
      'O download do index.json fixado retornou vazio. Nenhum dado foi alterado.'
    );
  }

  const text =
    typeof downloaded === 'string'
      ? downloaded
      : new TextDecoder().decode(downloaded as Uint8Array);

  let parsed: DriveIndex;
  try {
    parsed = JSON.parse(text) as DriveIndex;
  } catch {
    throw new IndexReadError(
      'O arquivo index.json fixado está corrompido ou incompleto. Nenhum dado foi alterado.'
    );
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray(parsed.folders) ||
    !Array.isArray(parsed.files)
  ) {
    throw new IndexReadError(
      'A estrutura do index.json fixado é inválida. Nenhum dado foi alterado.'
    );
  }

  const fallbackIso = new Date().toISOString();
  return {
    foundPinnedMessage: true,
    messageId: indexMsg.id,
    index: {
      version: parsed.version || CURRENT_INDEX_VERSION,
      lastActivityAt: parsed.lastActivityAt || fallbackIso,
      lastConfirmedAt:
        parsed.lastConfirmedAt || parsed.lastActivityAt || fallbackIso,
      checkInIntervalDays: normalizeCheckInInterval(parsed.checkInIntervalDays),
      scheduledReminderMsgId:
        typeof parsed.scheduledReminderMsgId === 'number'
          ? parsed.scheduledReminderMsgId
          : null,
      folders: parsed.folders,
      files: parsed.files,
      deletedFileIds: pruneTombstones(parsed.deletedFileIds),
      deletedFolderIds: pruneTombstones(parsed.deletedFolderIds),
    },
  };
}

/**
 * Loads the pinned index.json from TeleDrive_Storage.
 * - Throws StorageChannelNotFoundError if channel does not exist (never auto-creates).
 * - Throws IndexReadError if a pinned index.json exists but cannot be downloaded or parsed
 *   (NEVER falls back to creating an empty index).
 * - Only creates a fresh empty index when the channel genuinely has no pinned index.json.
 */
export async function loadDriveIndexFromTelegram(options?: {
  forceDialogSearch?: boolean;
}): Promise<DriveIndex> {
  const channel = await ensureStorageChannel(options);
  const {foundPinnedMessage, messageId, index} =
    await fetchPinnedIndexMessage(channel);

  if (foundPinnedMessage && index) {
    runtime.lastPinnedMessageId = messageId;
    return index;
  }

  if (foundPinnedMessage && !index) {
    throw new IndexReadError();
  }

  const fresh = createEmptyDriveIndex(new Date().toISOString());
  runtime.lastPinnedMessageId = null;
  return saveDriveIndexToTelegram(fresh);
}

/**
 * Keeps the 5 most recent `index.json` messages in the channel as rolling version history
 * and only deletes older versions AFTER the new index is uploaded and pinned.
 */
async function pruneOldIndexBackups(
  channel: Api.Channel,
  keepMessageId: number
): Promise<void> {
  if (!runtime.client) return;
  try {
    const indexMessageIds: number[] = [];
    for await (const msg of runtime.client.iterMessages(channel, {
      search: INDEX_FILE_NAME,
      limit: 50,
    })) {
      if (getMessageFileName(msg) === INDEX_FILE_NAME) {
        indexMessageIds.push(msg.id);
      }
    }

    if (!indexMessageIds.includes(keepMessageId)) {
      indexMessageIds.push(keepMessageId);
    }

    const sortedDesc = Array.from(new Set(indexMessageIds)).sort(
      (a, b) => b - a
    );
    const idsToDelete = sortedDesc
      .slice(INDEX_BACKUP_RETENTION_COUNT)
      .filter((id) => id !== keepMessageId);

    if (idsToDelete.length > 0) {
      await runtime.client.deleteMessages(channel, idsToDelete, {
        revoke: true,
      });
    }
  } catch {
    // Non-fatal: the new index is already uploaded and pinned safely
  }
}

/**
 * Serialized, concurrency-protected save of index.json with 2 automatic retries (2s backoff)
 * and 5-version rolling backup retention in TeleDrive_Storage.
 */
export async function saveDriveIndexToTelegram(
  indexToSave: DriveIndex
): Promise<DriveIndex> {
  return indexSaveQueue.enqueue(async () => {
    return runWithRetry(
      async () => {
        if (!runtime.client) {
          throw new Error('Cliente Telegram não conectado.');
        }
        const channel = await ensureStorageChannel();
        const now = new Date();
        const nowIso = now.toISOString();

        let finalIndex: DriveIndex = {
          ...indexToSave,
          version: Math.max(indexToSave.version || 1, CURRENT_INDEX_VERSION),
          lastActivityAt: indexToSave.lastActivityAt || nowIso,
          deletedFileIds: pruneTombstones(indexToSave.deletedFileIds, now),
          deletedFolderIds: pruneTombstones(indexToSave.deletedFolderIds, now),
        };

        // Concurrency check against latest remote pinned message (respecting tombstones)
        const remoteSnapshot = await fetchPinnedIndexMessage(channel);
        const previousPinnedId = remoteSnapshot.messageId;

        if (
          previousPinnedId !== null &&
          runtime.lastPinnedMessageId !== null &&
          previousPinnedId !== runtime.lastPinnedMessageId &&
          remoteSnapshot.index
        ) {
          finalIndex = mergeDriveIndices(finalIndex, remoteSnapshot.index, now);
        }

        const jsonBytes = new TextEncoder().encode(
          JSON.stringify(finalIndex, null, 2)
        );
        const customFile = new CustomFile(
          INDEX_FILE_NAME,
          jsonBytes.byteLength,
          '',
          Buffer.from(jsonBytes)
        );

        const sentMsg = await runtime.client.sendFile(channel, {
          file: customFile,
          caption: `NinjaDrive Index v${finalIndex.version} • ${nowIso}`,
          forceDocument: true,
          silent: true,
        });

        await runtime.client.pinMessage(channel, sentMsg.id, {notify: false});
        runtime.lastPinnedMessageId = sentMsg.id;

        // Keep last 5 index.json versions; prune only older ones AFTER upload & pin succeed
        await pruneOldIndexBackups(channel, sentMsg.id);

        return finalIndex;
      },
      {maxRetries: 2, delayMs: 2000}
    );
  });
}

/**
 * Uploads a single chunk Blob to TeleDrive_Storage with forceDocument: true (zero compression).
 */
export async function uploadChunkBlobToTelegram(opts: {
  blob: Blob;
  fileName: string;
  caption: string;
  onProgress: (ratio: number) => void;
}): Promise<number> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const arrayBuffer = await opts.blob.arrayBuffer();
  const customFile = new CustomFile(
    opts.fileName,
    arrayBuffer.byteLength,
    '',
    Buffer.from(arrayBuffer)
  );

  const sentMsg = await runtime.client.sendFile(channel, {
    file: customFile,
    caption: opts.caption,
    forceDocument: true,
    silent: true,
    progressCallback: (progress: number) => {
      opts.onProgress(progress);
    },
  });

  return sentMsg.id;
}

/**
 * Streams a Telegram document message sequentially using iterDownload.
 */
export async function streamTelegramMessageChunk(opts: {
  messageId: number;
  onChunkData: (chunk: Uint8Array) => Promise<void>;
}): Promise<void> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const messages = await runtime.client.getMessages(channel, {
    ids: [opts.messageId],
  });
  const msg = messages[0];
  if (!msg || !msg.media) {
    throw new Error(`Mensagem ${opts.messageId} não encontrada no canal.`);
  }

  for await (const part of runtime.client.iterDownload({
    file: msg.media,
    requestSize: 512 * 1024,
  })) {
    const bytes = part instanceof Uint8Array ? part : new Uint8Array(part);
    await opts.onChunkData(bytes);
  }
}

/**
 * Fetches an arbitrary byte range [start, end] from a (potentially multi-chunk) Telegram file
 * using GramJS iterDownload with offset and limit for HTTP 206 audio streaming.
 */
export async function fetchTelegramByteRange(
  file: DriveFile,
  start: number,
  end: number
): Promise<Uint8Array> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const slices = resolveChunkByteRanges(
    file.size,
    file.chunkSize,
    file.messageIds,
    start,
    end
  );

  const buffers: Uint8Array[] = [];
  let totalBytes = 0;

  for (const slice of slices) {
    const messages = await runtime.client.getMessages(channel, {
      ids: [slice.messageId],
    });
    const msg = messages[0];
    if (!msg || !msg.media) {
      throw new Error(`Bloco #${slice.messageId} ausente no Telegram.`);
    }

    // Telegram MTProto download offsets must be aligned to 4096 bytes
    const align = 4096;
    const alignedOffset = Math.floor(slice.offsetInChunk / align) * align;
    const leadingSkip = slice.offsetInChunk - alignedOffset;
    const neededAlignedBytes = leadingSkip + slice.length;
    const requestChunkSize = 256 * 1024;
    const limitChunks = Math.ceil(neededAlignedBytes / requestChunkSize);

    const collected: Uint8Array[] = [];
    let collectedLen = 0;

    for await (const chunk of runtime.client.iterDownload({
      file: msg.media,
      offset: bigInt(alignedOffset),
      limit: limitChunks,
      requestSize: requestChunkSize,
    })) {
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      collected.push(u8);
      collectedLen += u8.byteLength;
      if (collectedLen >= neededAlignedBytes) break;
    }

    const merged = new Uint8Array(collectedLen);
    let pos = 0;
    for (const part of collected) {
      merged.set(part, pos);
      pos += part.byteLength;
    }

    const exactSlice = merged.subarray(
      leadingSkip,
      Math.min(merged.byteLength, leadingSkip + slice.length)
    );
    buffers.push(exactSlice);
    totalBytes += exactSlice.byteLength;
  }

  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const buf of buffers) {
    output.set(buf, offset);
    offset += buf.byteLength;
  }
  return output;
}

/**
 * Deletes Telegram messages corresponding to removed DriveFile entries.
 */
export async function deleteTelegramFileMessages(
  messageIds: number[]
): Promise<void> {
  if (!runtime.client || messageIds.length === 0) return;
  const channel = await ensureStorageChannel();
  await runtime.client.deleteMessages(channel, messageIds, {revoke: true});
}

/**
 * Disaster recovery: paginates through ALL messages in TeleDrive_Storage (no 2000-message cap)
 * and rebuilds index.json from caption metadata with multi-part completeness validation.
 */
export async function rebuildIndexFromTelegramHistory(preserveGuard?: {
  lastConfirmedAt?: string;
  checkInIntervalDays?: DriveIndex['checkInIntervalDays'];
  scheduledReminderMsgId?: number | null;
}): Promise<DriveIndex> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const historyItems: ChannelHistoryMessage[] = [];

  for await (const msg of runtime.client.iterMessages(channel, {})) {
    const doc = msg.document;
    if (!doc) continue;
    const fileName = getMessageFileName(msg);

    historyItems.push({
      id: msg.id,
      caption: msg.message || undefined,
      fileName,
      size: Number(doc.size || 0),
      mimeType: doc.mimeType || undefined,
      dateIso: msg.date ? new Date(msg.date * 1000).toISOString() : undefined,
    });
  }

  const rebuilt = rebuildIndexFromMessages(historyItems);
  const mergedWithGuard: DriveIndex = {
    ...rebuilt,
    lastConfirmedAt: preserveGuard?.lastConfirmedAt || rebuilt.lastActivityAt,
    checkInIntervalDays: normalizeCheckInInterval(
      preserveGuard?.checkInIntervalDays
    ),
    scheduledReminderMsgId: preserveGuard?.scheduledReminderMsgId ?? null,
  };
  return saveDriveIndexToTelegram(mergedWithGuard);
}

/**
 * Fetches recent Telegram user/contact dialogs via client.getDialogs({ limit: 30 }).
 */
export async function fetchRecentTelegramContacts(
  limit: number = 30
): Promise<TelegramRecipient[]> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const dialogs = await runtime.client.getDialogs({limit});
  const recipients: TelegramRecipient[] = [];

  for (const dialog of dialogs) {
    const entity = dialog.entity;
    if (!entity) continue;

    // Filter for real user contacts (skip deleted users & bots if desired, keep personal chats)
    if (entity.className === 'User') {
      const user = entity as Api.User;
      if (user.deleted) continue;
      const fullName = [user.firstName, user.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      const displayName =
        fullName ||
        (user.username ? `@${user.username}` : user.phone ? `+${user.phone}` : 'Contato Telegram');

      recipients.push({
        id: String(user.id),
        name: displayName,
        username: user.username || undefined,
        phone: user.phone ? `+${user.phone}` : undefined,
        initials: extractInitials(displayName),
        kind: 'user',
        entity: user,
      });
    }
  }

  return recipients;
}

/**
 * Directly forwards files from TeleDrive_Storage to any Telegram contact, @username, or phone number
 * using Api.messages.ForwardMessages with dropAuthor: true and sequential 100-message batching.
 */
export async function sendItemsToTelegramPeer(
  targetInput: string | TelegramRecipient,
  messageIds: number[],
  optionalNote?: string
): Promise<{recipientName: string; sentBatches: number; sentMessages: number}> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  if (messageIds.length === 0) {
    throw new Error('Não há arquivos para enviar nesta seleção.');
  }

  const fromChannel = await ensureStorageChannel();

  let resolvedEntity: Api.TypeEntityLike;
  let recipientName: string;

  if (typeof targetInput === 'string') {
    const cleaned = targetInput.trim();
    if (!cleaned) {
      throw new Error('Informe um contato, @username ou telefone válido.');
    }
    const entity = await runtime.client.getEntity(cleaned);
    resolvedEntity = entity;
    const e = entity as unknown as {
      firstName?: string;
      lastName?: string;
      title?: string;
      username?: string;
    };
    recipientName =
      [e.firstName, e.lastName].filter(Boolean).join(' ').trim() ||
      e.title ||
      (e.username ? `@${e.username}` : cleaned);
  } else {
    recipientName = targetInput.name;
    if (targetInput.entity) {
      resolvedEntity = targetInput.entity as Api.TypeEntityLike;
    } else if (targetInput.username) {
      resolvedEntity = await runtime.client.getEntity(`@${targetInput.username}`);
    } else if (targetInput.phone) {
      resolvedEntity = await runtime.client.getEntity(targetInput.phone);
    } else {
      resolvedEntity = await runtime.client.getEntity(targetInput.id);
    }
  }

  const toPeer = await runtime.client.getInputEntity(resolvedEntity);
  const fromPeer = await runtime.client.getInputEntity(fromChannel);

  const trimmedNote = optionalNote?.trim();
  if (trimmedNote) {
    await runtime.client.sendMessage(toPeer, {message: trimmedNote});
  }

  const batches = batchMessageIds(messageIds, 100);
  for (const batch of batches) {
    const randomIds = batch.map(() =>
      bigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER))
    );
    await runtime.client.invoke(
      new Api.messages.ForwardMessages({
        fromPeer,
        id: batch,
        toPeer,
        randomId: randomIds,
        dropAuthor: true,
      })
    );
  }

  return {
    recipientName,
    sentBatches: batches.length,
    sentMessages: messageIds.length,
  };
}

export const INACTIVITY_REMINDER_MESSAGE =
  '⚠️ Vigia NinjaDrive: Seu prazo de verificação venceu. Abra o NinjaDrive e clique em "Confirmar Atividade Agora" para renovar seu ciclo e manter sua conta ativa.';

/**
 * Deletes any previously pending scheduled check-in reminder in Saved Messages ("me")
 * and schedules a new Telegram reminder message for `nextCheckInDate`.
 */
export async function rescheduleTelegramInactivityReminder(
  nextCheckInDate: Date,
  previousScheduledMsgId?: number | null
): Promise<number | null> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const mePeer = await runtime.client.getInputEntity('me');

  if (
    typeof previousScheduledMsgId === 'number' &&
    Number.isFinite(previousScheduledMsgId) &&
    previousScheduledMsgId > 0
  ) {
    try {
      await runtime.client.invoke(
        new Api.messages.DeleteScheduledMessages({
          peer: mePeer,
          id: [previousScheduledMsgId],
        })
      );
    } catch {
      // Non-fatal if prior scheduled message already fired or was deleted manually
    }
  }

  const scheduleUnix = Math.floor(nextCheckInDate.getTime() / 1000);
  const sent = await runtime.client.sendMessage('me', {
    message: INACTIVITY_REMINDER_MESSAGE,
    schedule: scheduleUnix,
  });

  return typeof sent?.id === 'number' ? sent.id : null;
}

/**
 * Schedules a one-off test reminder in Saved Messages ("me") for 60 seconds from now
 * without modifying or deleting the main scheduledReminderMsgId.
 */
export async function scheduleTelegramTestInactivityAlert(
  intervalDays: number = 180
): Promise<void> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const scheduleUnix = Math.floor(Date.now() / 1000) + 60;
  await runtime.client.sendMessage('me', {
    message: `🧪 [Teste NinjaDrive] Alerta de inatividade funcionando! Seu agendamento oficial de ${intervalDays} dias continua ativo.`,
    schedule: scheduleUnix,
  });
}

