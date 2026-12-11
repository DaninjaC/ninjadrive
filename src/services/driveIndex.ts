import type {
  CaptionMetadata,
  DriveFile,
  DriveFolder,
  DriveIndex,
  QuickFilter,
} from '../types/drive';
import {MAX_CHUNK_SIZE, guessMimeType} from './chunkTransfer';

export const INDEX_FILE_NAME = 'index.json';
export const INDEX_CAPTION_PREFIX = 'NinjaDrive Index v2';
export const CURRENT_INDEX_VERSION = 2;
export const TOMBSTONE_RETENTION_DAYS = 90;
export const TRASH_RETENTION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface IndexCandidate {
  messageId: number;
  isPinned: boolean;
  messageTimestampMs: number;
  caption?: string;
  index: DriveIndex;
}

function extractCaptionTimestampMs(caption?: string): number {
  if (!caption) return 0;
  const match = caption.match(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/
  );
  if (!match) return 0;
  const parsed = Date.parse(match[0]);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getIndexCandidateTimestampMs(candidate: IndexCandidate): number {
  const captionMs = extractCaptionTimestampMs(candidate.caption);
  const lastActivityMs = Date.parse(candidate.index.lastActivityAt || '');
  const activityMs = Number.isNaN(lastActivityMs) ? 0 : lastActivityMs;
  const messageMs = Number.isFinite(candidate.messageTimestampMs)
    ? candidate.messageTimestampMs
    : 0;
  return Math.max(captionMs, activityMs, messageMs);
}

/**
 * Selects the newest valid DriveIndex among pinned and recent channel messages.
 * Compares the freshest known timestamp (caption ISO, index.lastActivityAt, message date/editDate)
 * and breaks ties by highest Telegram messageId.
 */
export function selectNewestIndexCandidate(
  candidates: IndexCandidate[]
): IndexCandidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestTs = getIndexCandidateTimestampMs(best);

  for (let i = 1; i < candidates.length; i++) {
    const current = candidates[i];
    const currentTs = getIndexCandidateTimestampMs(current);
    if (
      currentTs > bestTs ||
      (currentTs === bestTs && current.messageId > best.messageId)
    ) {
      best = current;
      bestTs = currentTs;
    }
  }

  return best;
}

export function createEmptyDriveIndex(
  nowIso: string = new Date().toISOString()
): DriveIndex {
  return {
    version: CURRENT_INDEX_VERSION,
    lastActivityAt: nowIso,
    lastConfirmedAt: nowIso,
    checkInIntervalDays: 180,
    scheduledReminderMsgId: null,
    folders: [],
    files: [],
    deletedFileIds: {},
    deletedFolderIds: {},
  };
}

/**
 * Returns the ordered breadcrumb trail from root down to the given folderId.
 */
export function getBreadcrumbs(
  folderId: string | null,
  folders: DriveFolder[]
): DriveFolder[] {
  if (!folderId) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: DriveFolder[] = [];
  const visited = new Set<string>();

  let currentId: string | null = folderId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const folder = byId.get(currentId);
    if (!folder) break;
    chain.unshift(folder);
    currentId = folder.parentId;
  }
  return chain;
}

/**
 * Returns the canonical virtual path for a folder, e.g. "/Músicas & Sets/Vinil".
 */
export function getFolderPath(
  folderId: string | null,
  folders: DriveFolder[]
): string {
  const trail = getBreadcrumbs(folderId, folders);
  if (trail.length === 0) return '/';
  return '/' + trail.map((f) => f.name.replaceAll('/', '-')).join('/');
}

/**
 * Checks whether `candidateParentId` is equal to `folderId` or is a descendant of `folderId`
 * (used to block circular folder moves).
 */
export function isDescendantFolder(
  candidateParentId: string | null,
  folderId: string,
  folders: DriveFolder[]
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === folderId) return true;
  const trail = getBreadcrumbs(candidateParentId, folders);
  return trail.some((f) => f.id === folderId);
}

/**
 * Collects a folder ID and all of its nested descendant folder IDs (for recursive deletion/restore).
 */
export function collectSubtreeFolderIds(
  rootFolderId: string,
  folders: DriveFolder[]
): Set<string> {
  const ids = new Set<string>([rootFolderId]);
  let added = true;
  while (added) {
    added = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        added = true;
      }
    }
  }
  return ids;
}

export const MAX_CAPTION_LENGTH = 900;

function truncateMiddleOrEnd(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  if (maxLen <= 3) return value.slice(0, maxLen);
  return value.slice(0, maxLen - 1) + '…';
}

function truncateFileNamePreservingExt(name: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (name.length <= maxLen) return name;
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0 && name.length - dotIdx <= 12 && maxLen > name.length - dotIdx + 2) {
    const ext = name.slice(dotIdx);
    const stemBudget = maxLen - ext.length - 1;
    return `${name.slice(0, stemBudget)}…${ext}`;
  }
  return truncateMiddleOrEnd(name, maxLen);
}

/**
 * Serializes compact disaster-recovery JSON metadata attached to each Telegram message caption.
 * Uses compact keys (`p`, `n`, `i`, `t`, `cs`) and enforces Telegram's caption limit by
 * safely truncating `p` (path) and `n` (name) so the serialized JSON never exceeds 900 characters.
 */
export function serializeCaptionMetadata(meta: CaptionMetadata): string {
  const buildObject = (p: string, n: string) => {
    const compact: Record<string, string | number> = {
      p: p || '/',
      n,
      i: meta.part,
      t: meta.total,
    };
    if (typeof meta.cs === 'number' && Number.isFinite(meta.cs) && meta.cs > 0) {
      compact.cs = meta.cs;
    }
    if (meta.size !== undefined) compact.size = meta.size;
    if (meta.mime) compact.mime = meta.mime;
    if (meta.id) compact.id = meta.id;
    return compact;
  };

  let safePath = meta.p || '/';
  let safeName = meta.n || 'arquivo';
  let serialized = JSON.stringify(buildObject(safePath, safeName));
  if (serialized.length <= MAX_CAPTION_LENGTH) {
    return serialized;
  }

  // Step 1: Trim file name to a sensible upper bound while preserving extension
  if (safeName.length > 180) {
    safeName = truncateFileNamePreservingExt(safeName, 180);
    serialized = JSON.stringify(buildObject(safePath, safeName));
    if (serialized.length <= MAX_CAPTION_LENGTH) {
      return serialized;
    }
  }

  // Step 2: Iteratively shrink path `p` first (deep folder trees are most likely to overflow)
  let pathLimit = Math.min(safePath.length, 600);
  while (serialized.length > MAX_CAPTION_LENGTH && pathLimit > 1) {
    const overflow = serialized.length - MAX_CAPTION_LENGTH;
    pathLimit = Math.max(1, pathLimit - Math.max(1, Math.ceil(overflow * 0.75)));
    safePath =
      pathLimit === 1 ? '/' : truncateMiddleOrEnd(meta.p || '/', pathLimit);
    serialized = JSON.stringify(buildObject(safePath, safeName));
  }

  // Step 3: If still above 900 chars (e.g., heavily escaped characters in name), shrink `n`
  let nameLimit = safeName.length;
  while (serialized.length > MAX_CAPTION_LENGTH && nameLimit > 8) {
    const overflow = serialized.length - MAX_CAPTION_LENGTH;
    nameLimit = Math.max(8, nameLimit - Math.max(1, Math.ceil(overflow * 0.75)));
    safeName = truncateFileNamePreservingExt(meta.n || 'arquivo', nameLimit);
    serialized = JSON.stringify(buildObject(safePath, safeName));
  }

  // Final safety fallback: drop optional non-critical fields only if an extreme edge case still exceeds 900
  if (serialized.length > MAX_CAPTION_LENGTH) {
    const minimal: Record<string, string | number> = {
      p: '/',
      n: truncateFileNamePreservingExt(meta.n || 'arquivo', 64),
      i: meta.part,
      t: meta.total,
    };
    if (typeof meta.cs === 'number' && Number.isFinite(meta.cs) && meta.cs > 0) {
      minimal.cs = meta.cs;
    }
    if (meta.size !== undefined) minimal.size = meta.size;
    if (meta.id) minimal.id = meta.id;
    serialized = JSON.stringify(minimal);
  }

  return serialized;
}

/**
 * Parses compact disaster-recovery JSON metadata from a Telegram message caption.
 * Supports both new compact keys (`i`, `t`, `cs`) and legacy keys (`part`, `total`).
 */
export function parseCaptionMetadata(
  caption: string | null | undefined
): CaptionMetadata | null {
  if (!caption) return null;
  const trimmed = caption.trim();
  const startIdx = trimmed.indexOf('{');
  const endIdx = trimmed.lastIndexOf('}');
  if (startIdx === -1 || endIdx <= startIdx) return null;

  try {
    const parsed = JSON.parse(
      trimmed.slice(startIdx, endIdx + 1)
    ) as Partial<CaptionMetadata> & {i?: unknown; t?: unknown};

    const partNum =
      typeof parsed.i === 'number'
        ? parsed.i
        : typeof parsed.part === 'number'
          ? parsed.part
          : null;
    const totalNum =
      typeof parsed.t === 'number'
        ? parsed.t
        : typeof parsed.total === 'number'
          ? parsed.total
          : null;

    if (
      typeof parsed.p === 'string' &&
      typeof parsed.n === 'string' &&
      partNum !== null &&
      totalNum !== null
    ) {
      return {
        p: parsed.p,
        n: parsed.n,
        part: partNum,
        total: totalNum,
        size: typeof parsed.size === 'number' ? parsed.size : undefined,
        mime: typeof parsed.mime === 'string' ? parsed.mime : undefined,
        id: typeof parsed.id === 'string' ? parsed.id : undefined,
        cs:
          typeof parsed.cs === 'number' &&
          Number.isFinite(parsed.cs) &&
          parsed.cs > 0
            ? parsed.cs
            : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function parseTimestampMs(iso?: string): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function getItemFreshnessMs(item: {
  createdAt: string;
  updatedAt?: string;
  trashedAt?: string;
}): number {
  return Math.max(
    parseTimestampMs(item.createdAt),
    parseTimestampMs(item.updatedAt),
    parseTimestampMs(item.trashedAt)
  );
}

/**
 * Removes tombstone entries older than 90 days (or with invalid timestamps).
 */
export function pruneTombstones(
  tombstones: Record<string, string> | undefined,
  now: Date = new Date()
): Record<string, string> {
  if (!tombstones || typeof tombstones !== 'object') return {};
  const cutoffMs = now.getTime() - TOMBSTONE_RETENTION_DAYS * MS_PER_DAY;
  const pruned: Record<string, string> = {};

  for (const [id, iso] of Object.entries(tombstones)) {
    if (typeof iso !== 'string') continue;
    const ms = parseTimestampMs(iso);
    if (ms > 0 && ms >= cutoffMs) {
      pruned[id] = iso;
    }
  }
  return pruned;
}

function mergeTombstoneMaps(
  localMap: Record<string, string> | undefined,
  remoteMap: Record<string, string> | undefined,
  now: Date
): Record<string, string> {
  const combined: Record<string, string> = {};

  for (const source of [remoteMap, localMap]) {
    if (!source || typeof source !== 'object') continue;
    for (const [id, iso] of Object.entries(source)) {
      if (typeof iso !== 'string') continue;
      const incomingMs = parseTimestampMs(iso);
      const existingMs = parseTimestampMs(combined[id]);
      if (incomingMs > 0 && incomingMs >= existingMs) {
        combined[id] = iso;
      }
    }
  }

  return pruneTombstones(combined, now);
}

/**
 * Concurrency-safe merge of local and remote DriveIndex snapshots with deletion tombstones.
 * Prevents deleted files/folders from being resurrected when merging across devices.
 */
export function mergeDriveIndices(
  local: DriveIndex,
  remote: DriveIndex,
  now: Date = new Date()
): DriveIndex {
  const mergedDeletedFolders = mergeTombstoneMaps(
    local.deletedFolderIds,
    remote.deletedFolderIds,
    now
  );
  const mergedDeletedFiles = mergeTombstoneMaps(
    local.deletedFileIds,
    remote.deletedFileIds,
    now
  );

  const folderMap = new Map<string, DriveFolder>();
  for (const folder of remote.folders) {
    folderMap.set(folder.id, folder);
  }
  for (const folder of local.folders) {
    const existing = folderMap.get(folder.id);
    if (
      !existing ||
      getItemFreshnessMs(folder) >= getItemFreshnessMs(existing)
    ) {
      folderMap.set(folder.id, folder);
    }
  }

  // Respect folder tombstones: never resurrect a folder deleted at or after its last update
  const folders: DriveFolder[] = [];
  for (const folder of folderMap.values()) {
    const deletedIso = mergedDeletedFolders[folder.id];
    if (deletedIso && parseTimestampMs(deletedIso) >= getItemFreshnessMs(folder)) {
      continue;
    }
    folders.push(folder);
  }

  const fileMap = new Map<string, DriveFile>();
  for (const file of remote.files) {
    fileMap.set(file.id, file);
  }
  for (const file of local.files) {
    const existing = fileMap.get(file.id);
    if (!existing || getItemFreshnessMs(file) >= getItemFreshnessMs(existing)) {
      fileMap.set(file.id, file);
    }
  }

  // Respect file tombstones: never resurrect a file deleted at or after its last update
  const files: DriveFile[] = [];
  for (const file of fileMap.values()) {
    const deletedIso = mergedDeletedFiles[file.id];
    if (deletedIso && parseTimestampMs(deletedIso) >= getItemFreshnessMs(file)) {
      continue;
    }
    files.push(file);
  }

  const localConfirmedIso = local.lastConfirmedAt || local.lastActivityAt;
  const remoteConfirmedIso = remote.lastConfirmedAt || remote.lastActivityAt;
  const localIsNewer =
    parseTimestampMs(localConfirmedIso) >= parseTimestampMs(remoteConfirmedIso);

  const latestActivity =
    parseTimestampMs(local.lastActivityAt) >=
    parseTimestampMs(remote.lastActivityAt)
      ? local.lastActivityAt
      : remote.lastActivityAt;

  return {
    version: Math.max(local.version, remote.version, CURRENT_INDEX_VERSION),
    lastActivityAt: latestActivity,
    lastConfirmedAt: localIsNewer ? localConfirmedIso : remoteConfirmedIso,
    checkInIntervalDays: localIsNewer
      ? (local.checkInIntervalDays ?? remote.checkInIntervalDays ?? 180)
      : (remote.checkInIntervalDays ?? local.checkInIntervalDays ?? 180),
    scheduledReminderMsgId: localIsNewer
      ? (local.scheduledReminderMsgId ?? remote.scheduledReminderMsgId ?? null)
      : (remote.scheduledReminderMsgId ?? local.scheduledReminderMsgId ?? null),
    folders,
    files,
    deletedFileIds: mergedDeletedFiles,
    deletedFolderIds: mergedDeletedFolders,
  };
}

export interface ChannelHistoryMessage {
  id: number;
  caption?: string;
  fileName?: string;
  size?: number;
  mimeType?: string;
  dateIso?: string;
}

/**
 * Rebuilds a complete DriveIndex from Telegram channel message history using compact caption metadata:
 * - Validates every part 1..total is present (marks missing parts as `incomplete: true`).
 * - Preserves each file's own `cs` (`chunkSize`) from caption metadata instead of overwriting with MAX_CHUNK_SIZE.
 * - Gracefully rescues orphan files without captions into root.
 */
export function rebuildIndexFromMessages(
  messages: ChannelHistoryMessage[],
  nowIso: string = new Date().toISOString()
): DriveIndex {
  const folders: DriveFolder[] = [];
  const folderIdByPath = new Map<string, string>();

  const ensureFolderPath = (
    rawPath: string,
    createdAt: string
  ): string | null => {
    const segments = rawPath
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return null;

    let currentParentId: string | null = null;
    let accumulatedPath = '';

    for (const seg of segments) {
      accumulatedPath += `/${seg}`;
      const existingId = folderIdByPath.get(accumulatedPath);
      if (existingId) {
        currentParentId = existingId;
      } else {
        const newId = `rec-folder-${folders.length + 1}`;
        folders.push({
          id: newId,
          name: seg,
          parentId: currentParentId,
          createdAt,
        });
        folderIdByPath.set(accumulatedPath, newId);
        currentParentId = newId;
      }
    }

    return currentParentId;
  };

  interface PendingFileGroup {
    id: string;
    name: string;
    folderId: string | null;
    mimeType: string;
    createdAt: string;
    totalParts: number;
    declaredSize?: number;
    declaredChunkSize?: number;
    partsByNumber: Map<number, {part: number; messageId: number; size: number}>;
  }

  const groups = new Map<string, PendingFileGroup>();

  for (const msg of messages) {
    if (msg.fileName === INDEX_FILE_NAME) continue;

    const meta = parseCaptionMetadata(msg.caption);
    const createdAt = msg.dateIso || nowIso;

    if (meta) {
      const folderId = ensureFolderPath(meta.p, createdAt);
      const groupKey = meta.id || `${meta.p}::${meta.n}::${meta.total}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          id: meta.id || `rec-file-${groups.size + 1}`,
          name: meta.n,
          folderId,
          mimeType: meta.mime || msg.mimeType || guessMimeType(meta.n),
          createdAt,
          totalParts: meta.total,
          declaredSize: meta.size,
          declaredChunkSize: meta.cs,
          partsByNumber: new Map(),
        };
        groups.set(groupKey, group);
      } else {
        if (!group.declaredChunkSize && meta.cs) {
          group.declaredChunkSize = meta.cs;
        }
        if (group.declaredSize === undefined && meta.size !== undefined) {
          group.declaredSize = meta.size;
        }
      }

      const existingPart = group.partsByNumber.get(meta.part);
      if (!existingPart || msg.id > existingPart.messageId) {
        group.partsByNumber.set(meta.part, {
          part: meta.part,
          messageId: msg.id,
          size: msg.size || 0,
        });
      }
    } else if (msg.fileName) {
      const orphanKey = `orphan-${msg.id}`;
      const partsByNumber = new Map<
        number,
        {part: number; messageId: number; size: number}
      >();
      partsByNumber.set(1, {part: 1, messageId: msg.id, size: msg.size || 0});
      groups.set(orphanKey, {
        id: `rec-file-${groups.size + 1}`,
        name: msg.fileName,
        folderId: null,
        mimeType: msg.mimeType || guessMimeType(msg.fileName),
        createdAt,
        totalParts: 1,
        declaredSize: msg.size,
        partsByNumber,
      });
    }
  }

  const files: DriveFile[] = [];
  for (const group of groups.values()) {
    const expectedTotal = Math.max(1, Math.floor(group.totalParts));
    const orderedParts = Array.from(group.partsByNumber.values()).sort(
      (a, b) => a.part - b.part
    );

    let missingAnyPart = group.totalParts < 1;
    for (let partNum = 1; partNum <= expectedTotal; partNum++) {
      if (!group.partsByNumber.has(partNum)) {
        missingAnyPart = true;
        break;
      }
    }

    const summedSize = orderedParts.reduce((acc, p) => acc + p.size, 0);
    const messageIds = orderedParts.map((p) => p.messageId);
    const firstPart = group.partsByNumber.get(1);

    // Prefer recorded caption `cs`; fall back to part 1's actual size for legacy multi-part files
    const resolvedChunkSize =
      group.declaredChunkSize && group.declaredChunkSize > 0
        ? group.declaredChunkSize
        : expectedTotal > 1 && firstPart && firstPart.size > 0
          ? firstPart.size
          : MAX_CHUNK_SIZE;

    const entry: DriveFile = {
      id: group.id,
      name: group.name,
      folderId: group.folderId,
      size: group.declaredSize ?? summedSize,
      mimeType: group.mimeType,
      createdAt: group.createdAt,
      messageIds,
      isChunked: expectedTotal > 1 || messageIds.length > 1,
      chunkSize: resolvedChunkSize,
    };

    if (missingAnyPart) {
      entry.incomplete = true;
      entry.expectedParts = expectedTotal;
    }

    files.push(entry);
  }

  return {
    version: CURRENT_INDEX_VERSION,
    lastActivityAt: nowIso,
    folders,
    files,
    deletedFileIds: {},
    deletedFolderIds: {},
  };
}

// ============================================================================
// 30-Day Trash ("Lixeira") Pure State Transitions
// ============================================================================

export function isTrashedItem(item: {trashedAt?: string}): boolean {
  return Boolean(item.trashedAt);
}

export function getDaysInTrash(
  trashedAt: string | undefined,
  now: Date = new Date()
): number {
  const ms = parseTimestampMs(trashedAt);
  if (ms <= 0) return 0;
  return Math.max(0, Math.floor((now.getTime() - ms) / MS_PER_DAY));
}

export function isExpiredInTrash(
  trashedAt: string | undefined,
  now: Date = new Date()
): boolean {
  return getDaysInTrash(trashedAt, now) >= TRASH_RETENTION_DAYS;
}

/**
 * Moves a single file to Lixeira without deleting its Telegram messages yet.
 */
export function softDeleteFile(
  index: DriveIndex,
  fileId: string,
  nowIso: string = new Date().toISOString()
): DriveIndex {
  return {
    ...index,
    lastActivityAt: nowIso,
    files: index.files.map((f) =>
      f.id === fileId ? {...f, trashedAt: nowIso, updatedAt: nowIso} : f
    ),
  };
}

/**
 * Moves a folder and its entire subtree (subfolders + files) to Lixeira without deleting Telegram messages yet.
 */
export function softDeleteFolder(
  index: DriveIndex,
  folderId: string,
  nowIso: string = new Date().toISOString()
): DriveIndex {
  const subtree = collectSubtreeFolderIds(folderId, index.folders);
  return {
    ...index,
    lastActivityAt: nowIso,
    folders: index.folders.map((folder) =>
      subtree.has(folder.id)
        ? {...folder, trashedAt: nowIso, updatedAt: nowIso}
        : folder
    ),
    files: index.files.map((file) =>
      file.folderId && subtree.has(file.folderId)
        ? {...file, trashedAt: nowIso, updatedAt: nowIso}
        : file
    ),
  };
}

/**
 * Restores a file from Lixeira. If its original folder is missing or still trashed, restores to root.
 */
export function restoreFile(
  index: DriveIndex,
  fileId: string,
  nowIso: string = new Date().toISOString()
): DriveIndex {
  const folderById = new Map(index.folders.map((f) => [f.id, f]));
  return {
    ...index,
    lastActivityAt: nowIso,
    files: index.files.map((file) => {
      if (file.id !== fileId) return file;
      const parentFolder = file.folderId
        ? folderById.get(file.folderId)
        : undefined;
      const nextFolderId =
        parentFolder && !parentFolder.trashedAt ? file.folderId : null;
      const restored: DriveFile = {
        ...file,
        folderId: nextFolderId,
        updatedAt: nowIso,
      };
      delete restored.trashedAt;
      return restored;
    }),
  };
}

/**
 * Restores a folder and all of its subtree items from Lixeira.
 * If its original parent folder is missing or still trashed, restores the folder to root.
 */
export function restoreFolder(
  index: DriveIndex,
  folderId: string,
  nowIso: string = new Date().toISOString()
): DriveIndex {
  const subtree = collectSubtreeFolderIds(folderId, index.folders);
  const folderById = new Map(index.folders.map((f) => [f.id, f]));
  const rootFolder = folderById.get(folderId);
  const parentFolder = rootFolder?.parentId
    ? folderById.get(rootFolder.parentId)
    : undefined;
  const keepParent = Boolean(parentFolder && !parentFolder.trashedAt);

  return {
    ...index,
    lastActivityAt: nowIso,
    folders: index.folders.map((folder) => {
      if (!subtree.has(folder.id)) return folder;
      const restored: DriveFolder = {
        ...folder,
        parentId:
          folder.id === folderId
            ? keepParent
              ? folder.parentId
              : null
            : folder.parentId,
        updatedAt: nowIso,
      };
      delete restored.trashedAt;
      return restored;
    }),
    files: index.files.map((file) => {
      if (!(file.folderId && subtree.has(file.folderId))) return file;
      const restored: DriveFile = {
        ...file,
        updatedAt: nowIso,
      };
      delete restored.trashedAt;
      return restored;
    }),
  };
}

/**
 * Permanently removes a file from index.json, writes a deletion tombstone, and returns Telegram message IDs to revoke.
 */
export function permanentlyDeleteFile(
  index: DriveIndex,
  fileId: string,
  nowIso: string = new Date().toISOString()
): {nextIndex: DriveIndex; messageIdsToDelete: number[]} {
  const target = index.files.find((f) => f.id === fileId);
  const messageIdsToDelete = target ? [...target.messageIds] : [];
  const nextDeletedFiles = {
    ...(index.deletedFileIds || {}),
    [fileId]: nowIso,
  };

  return {
    messageIdsToDelete,
    nextIndex: {
      ...index,
      lastActivityAt: nowIso,
      files: index.files.filter((f) => f.id !== fileId),
      deletedFileIds: pruneTombstones(nextDeletedFiles, new Date(nowIso)),
    },
  };
}

/**
 * Permanently removes a folder and its entire subtree, writes tombstones for all removed IDs,
 * and returns Telegram message IDs to revoke.
 */
export function permanentlyDeleteFolder(
  index: DriveIndex,
  folderId: string,
  nowIso: string = new Date().toISOString()
): {nextIndex: DriveIndex; messageIdsToDelete: number[]} {
  const subtree = collectSubtreeFolderIds(folderId, index.folders);
  const affectedFiles = index.files.filter(
    (f) => f.folderId !== null && subtree.has(f.folderId)
  );
  const messageIdsToDelete = affectedFiles.flatMap((f) => f.messageIds);

  const nextDeletedFolders = {...(index.deletedFolderIds || {})};
  for (const id of subtree) {
    nextDeletedFolders[id] = nowIso;
  }

  const nextDeletedFiles = {...(index.deletedFileIds || {})};
  for (const file of affectedFiles) {
    nextDeletedFiles[file.id] = nowIso;
  }

  const nowDate = new Date(nowIso);
  return {
    messageIdsToDelete,
    nextIndex: {
      ...index,
      lastActivityAt: nowIso,
      folders: index.folders.filter((f) => !subtree.has(f.id)),
      files: index.files.filter(
        (f) => !(f.folderId !== null && subtree.has(f.folderId))
      ),
      deletedFolderIds: pruneTombstones(nextDeletedFolders, nowDate),
      deletedFileIds: pruneTombstones(nextDeletedFiles, nowDate),
    },
  };
}

/**
 * Permanently empties all trashed folders and files from Lixeira, writing tombstones
 * and returning all Telegram message IDs to revoke.
 */
export function emptyTrash(
  index: DriveIndex,
  nowIso: string = new Date().toISOString()
): {nextIndex: DriveIndex; messageIdsToDelete: number[]} {
  const trashedFolderIds = new Set(
    index.folders.filter((f) => isTrashedItem(f)).map((f) => f.id)
  );
  const trashedFiles = index.files.filter(
    (f) =>
      isTrashedItem(f) ||
      (f.folderId !== null && trashedFolderIds.has(f.folderId))
  );
  const trashedFileIds = new Set(trashedFiles.map((f) => f.id));
  const messageIdsToDelete = trashedFiles.flatMap((f) => f.messageIds);

  const nextDeletedFolders = {...(index.deletedFolderIds || {})};
  for (const id of trashedFolderIds) {
    nextDeletedFolders[id] = nowIso;
  }
  const nextDeletedFiles = {...(index.deletedFileIds || {})};
  for (const id of trashedFileIds) {
    nextDeletedFiles[id] = nowIso;
  }

  const nowDate = new Date(nowIso);
  return {
    messageIdsToDelete,
    nextIndex: {
      ...index,
      lastActivityAt: nowIso,
      folders: index.folders.filter((f) => !trashedFolderIds.has(f.id)),
      files: index.files.filter((f) => !trashedFileIds.has(f.id)),
      deletedFolderIds: pruneTombstones(nextDeletedFolders, nowDate),
      deletedFileIds: pruneTombstones(nextDeletedFiles, nowDate),
    },
  };
}

const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'flac',
  'wav',
  'ogg',
  'm4a',
  'aac',
  'opus',
]);
const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'heic',
  'avif',
  'raw',
  'dng',
]);
const DOCUMENT_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'txt',
  'md',
  'csv',
  'json',
  'zip',
  'rar',
  '7z',
]);

function getExtension(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

export function isAudioFile(
  file: Pick<DriveFile, 'name' | 'mimeType'>
): boolean {
  return (
    file.mimeType.startsWith('audio/') ||
    AUDIO_EXTENSIONS.has(getExtension(file.name))
  );
}

export function isImageFile(
  file: Pick<DriveFile, 'name' | 'mimeType'>
): boolean {
  return (
    file.mimeType.startsWith('image/') ||
    IMAGE_EXTENSIONS.has(getExtension(file.name))
  );
}

export function isDocumentFile(
  file: Pick<DriveFile, 'name' | 'mimeType'>
): boolean {
  const ext = getExtension(file.name);
  return (
    DOCUMENT_EXTENSIONS.has(ext) ||
    file.mimeType.startsWith('application/pdf') ||
    file.mimeType.startsWith('text/') ||
    file.mimeType.includes('document') ||
    file.mimeType.includes('spreadsheet')
  );
}

export function matchesQuickFilter(
  file: DriveFile,
  filter: QuickFilter
): boolean {
  if (filter === 'trash') return isTrashedItem(file);
  if (isTrashedItem(file)) return false;
  if (filter === 'all') return true;
  if (filter === 'audio') return isAudioFile(file);
  if (filter === 'photos') return isImageFile(file);
  if (filter === 'documents') return isDocumentFile(file);
  return true;
}

/**
 * Splits a list of Telegram message IDs into sequential batches (default 100 per ForwardMessages call).
 */
export function batchMessageIds(
  messageIds: number[],
  batchSize: number = 100
): number[][] {
  if (messageIds.length === 0) return [];
  const safeSize = Math.max(1, batchSize);
  const batches: number[][] = [];
  for (let i = 0; i < messageIds.length; i += safeSize) {
    batches.push(messageIds.slice(i, i + safeSize));
  }
  return batches;
}

/**
 * Collects all non-trashed file message IDs inside a folder and all of its nested subfolders.
 */
export function collectFolderMessageIds(
  folderId: string,
  folders: DriveFolder[],
  files: DriveFile[]
): {fileCount: number; messageIds: number[]} {
  const subtree = collectSubtreeFolderIds(folderId, folders);
  const matchingFiles = files
    .filter(
      (f) => !isTrashedItem(f) && f.folderId !== null && subtree.has(f.folderId)
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const messageIds = matchingFiles.flatMap((f) => f.messageIds);
  return {
    fileCount: matchingFiles.length,
    messageIds,
  };
}

/**
 * Extracts 1-2 uppercase initials from a display name for contact avatar circles.
 */
export function extractInitials(name: string): string {
  const cleaned = name.trim().replace(/^@/, '');
  if (!cleaned) return 'TG';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Checks whether a typed query looks like a direct Telegram @username or international phone number.
 */
export function isDirectPeerInput(value: string): boolean {
  const trimmed = value.trim();
  if (/^@[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(trimmed)) {
    return true;
  }
  const normalizedPhone = trimmed.replace(/[\s()-]/g, '');
  return /^\+\d{8,15}$/.test(normalizedPhone);
}
