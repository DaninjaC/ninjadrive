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
  rebuildIndexFromMessages,
} from './driveIndex';
import {normalizeCheckInInterval} from './activityGuard';
import {resolveChunkByteRanges} from './chunkTransfer';
import {savePersistentSession} from './sessionStorage';

export const STORAGE_CHANNEL_TITLE = 'TeleDrive_Storage';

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

/**
 * Finds or creates the dedicated private channel `TeleDrive_Storage`.
 */
export async function ensureStorageChannel(): Promise<Api.Channel> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  if (runtime.channelEntity) {
    return runtime.channelEntity;
  }

  const dialogs = await runtime.client.getDialogs({limit: 120});
  for (const dialog of dialogs) {
    const entity = dialog.entity;
    if (
      entity &&
      entity.className === 'Channel' &&
      'title' in entity &&
      entity.title === STORAGE_CHANNEL_TITLE
    ) {
      runtime.channelEntity = entity as Api.Channel;
      return runtime.channelEntity;
    }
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
  return channel;
}

async function fetchPinnedIndexMessage(channel: Api.Channel): Promise<{
  messageId: number | null;
  index: DriveIndex | null;
}> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }

  const pinnedMessages = await runtime.client.getMessages(channel, {
    limit: 5,
    filter: new Api.InputMessagesFilterPinned(),
  });

  const indexMsg = pinnedMessages.find((m) => {
    const doc = m.document;
    if (!doc) return false;
    const fileNameAttr = doc.attributes?.find(
      (a) => a.className === 'DocumentAttributeFilename'
    ) as {fileName?: string} | undefined;
    return fileNameAttr?.fileName === INDEX_FILE_NAME;
  });

  if (!indexMsg) {
    return {messageId: null, index: null};
  }

  const downloaded = await runtime.client.downloadMedia(indexMsg, {});
  if (!downloaded) {
    return {messageId: indexMsg.id, index: null};
  }

  const text =
    typeof downloaded === 'string'
      ? downloaded
      : new TextDecoder().decode(downloaded as Uint8Array);

  try {
    const parsed = JSON.parse(text) as DriveIndex;
    const fallbackIso = new Date().toISOString();
    return {
      messageId: indexMsg.id,
      index: {
        version: parsed.version || CURRENT_INDEX_VERSION,
        lastActivityAt: parsed.lastActivityAt || fallbackIso,
        lastConfirmedAt: parsed.lastConfirmedAt || parsed.lastActivityAt || fallbackIso,
        checkInIntervalDays: normalizeCheckInInterval(parsed.checkInIntervalDays),
        scheduledReminderMsgId:
          typeof parsed.scheduledReminderMsgId === 'number'
            ? parsed.scheduledReminderMsgId
            : null,
        folders: Array.isArray(parsed.folders) ? parsed.folders : [],
        files: Array.isArray(parsed.files) ? parsed.files : [],
      },
    };
  } catch {
    return {messageId: indexMsg.id, index: null};
  }
}

/**
 * Loads the pinned index.json from TeleDrive_Storage (creating it only if absent).
 * IMPORTANT: Never resets `lastConfirmedAt` on app open — check-in requires explicit user confirmation.
 */
export async function loadDriveIndexFromTelegram(): Promise<DriveIndex> {
  const channel = await ensureStorageChannel();
  const {messageId, index} = await fetchPinnedIndexMessage(channel);

  if (index) {
    runtime.lastPinnedMessageId = messageId;
    return index;
  }

  const fresh = createEmptyDriveIndex(new Date().toISOString());
  runtime.lastPinnedMessageId = null;
  await saveDriveIndexToTelegram(fresh);
  return fresh;
}

/**
 * Concurrency-protected save of index.json:
 * 1. Verifies if the current pinned message ID matches lastPinnedMessageId.
 * 2. If another device changed it, fetches remote index.json and merges before saving.
 * 3. Uploads new index.json with forceDocument: true, pins it, and deletes previous index message.
 */
export async function saveDriveIndexToTelegram(
  indexToSave: DriveIndex
): Promise<DriveIndex> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const nowIso = new Date().toISOString();

  let finalIndex: DriveIndex = {
    ...indexToSave,
    lastActivityAt: indexToSave.lastActivityAt || nowIso,
  };

  // Concurrency check against latest remote pinned message
  const remoteSnapshot = await fetchPinnedIndexMessage(channel);
  const previousPinnedId = remoteSnapshot.messageId;

  if (
    previousPinnedId !== null &&
    runtime.lastPinnedMessageId !== null &&
    previousPinnedId !== runtime.lastPinnedMessageId &&
    remoteSnapshot.index
  ) {
    finalIndex = mergeDriveIndices(finalIndex, remoteSnapshot.index);
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(finalIndex, null, 2));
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

  if (previousPinnedId !== null && previousPinnedId !== sentMsg.id) {
    try {
      await runtime.client.deleteMessages(channel, [previousPinnedId], {
        revoke: true,
      });
    } catch {
      // Non-fatal if old index message was already removed
    }
  }

  return finalIndex;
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
 * Disaster recovery: scans TeleDrive_Storage channel history and rebuilds index.json from message captions.
 */
export async function rebuildIndexFromTelegramHistory(): Promise<DriveIndex> {
  if (!runtime.client) {
    throw new Error('Cliente Telegram não conectado.');
  }
  const channel = await ensureStorageChannel();
  const historyItems: ChannelHistoryMessage[] = [];

  for await (const msg of runtime.client.iterMessages(channel, {limit: 2000})) {
    const doc = msg.document;
    if (!doc) continue;
    const fileNameAttr = doc.attributes?.find(
      (a) => a.className === 'DocumentAttributeFilename'
    ) as {fileName?: string} | undefined;

    historyItems.push({
      id: msg.id,
      caption: msg.message || undefined,
      fileName: fileNameAttr?.fileName,
      size: Number(doc.size || 0),
      mimeType: doc.mimeType || undefined,
      dateIso: msg.date ? new Date(msg.date * 1000).toISOString() : undefined,
    });
  }

  const rebuilt = rebuildIndexFromMessages(historyItems);
  return saveDriveIndexToTelegram(rebuilt);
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

