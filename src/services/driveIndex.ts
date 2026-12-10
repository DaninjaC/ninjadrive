import type {
  CaptionMetadata,
  DriveFile,
  DriveFolder,
  DriveIndex,
  QuickFilter,
} from '../types/drive';
import {MAX_CHUNK_SIZE, guessMimeType} from './chunkTransfer';

export const INDEX_FILE_NAME = 'index.json';
export const CURRENT_INDEX_VERSION = 1;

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
 * Collects a folder ID and all of its nested descendant folder IDs (for recursive deletion).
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

/**
 * Serializes compact disaster-recovery JSON metadata attached to each Telegram message caption.
 */
export function serializeCaptionMetadata(meta: CaptionMetadata): string {
  const compact: CaptionMetadata = {
    p: meta.p || '/',
    n: meta.n,
    part: meta.part,
    total: meta.total,
  };
  if (meta.size !== undefined) compact.size = meta.size;
  if (meta.mime) compact.mime = meta.mime;
  if (meta.id) compact.id = meta.id;
  return JSON.stringify(compact);
}

/**
 * Parses compact disaster-recovery JSON metadata from a Telegram message caption.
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
    const parsed = JSON.parse(trimmed.slice(startIdx, endIdx + 1)) as Partial<CaptionMetadata>;
    if (
      typeof parsed.p === 'string' &&
      typeof parsed.n === 'string' &&
      typeof parsed.part === 'number' &&
      typeof parsed.total === 'number'
    ) {
      return {
        p: parsed.p,
        n: parsed.n,
        part: parsed.part,
        total: parsed.total,
        size: typeof parsed.size === 'number' ? parsed.size : undefined,
        mime: typeof parsed.mime === 'string' ? parsed.mime : undefined,
        id: typeof parsed.id === 'string' ? parsed.id : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Concurrency-safe merge of local and remote DriveIndex snapshots.
 * Used when another device updated the pinned index.json before this device saved.
 */
export function mergeDriveIndices(
  local: DriveIndex,
  remote: DriveIndex
): DriveIndex {
  const folderMap = new Map<string, DriveFolder>();
  for (const folder of remote.folders) {
    folderMap.set(folder.id, folder);
  }
  for (const folder of local.folders) {
    // Local changes take precedence for matching IDs while keeping remote additions
    folderMap.set(folder.id, folder);
  }

  const fileMap = new Map<string, DriveFile>();
  for (const file of remote.files) {
    fileMap.set(file.id, file);
  }
  for (const file of local.files) {
    fileMap.set(file.id, file);
  }

  const localConfirmedIso = local.lastConfirmedAt || local.lastActivityAt;
  const remoteConfirmedIso = remote.lastConfirmedAt || remote.lastActivityAt;
  const localIsNewer =
    new Date(localConfirmedIso).getTime() >=
    new Date(remoteConfirmedIso).getTime();

  const latestActivity =
    new Date(local.lastActivityAt).getTime() >=
    new Date(remote.lastActivityAt).getTime()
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
    folders: Array.from(folderMap.values()),
    files: Array.from(fileMap.values()),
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
 * Rebuilds a complete DriveIndex from Telegram channel message history using compact caption metadata
 * (and gracefully rescues orphan files without captions into root).
 */
export function rebuildIndexFromMessages(
  messages: ChannelHistoryMessage[],
  nowIso: string = new Date().toISOString()
): DriveIndex {
  const folders: DriveFolder[] = [];
  const folderIdByPath = new Map<string, string>();

  const ensureFolderPath = (rawPath: string, createdAt: string): string | null => {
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
    parts: Array<{part: number; messageId: number; size: number}>;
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
          parts: [],
        };
        groups.set(groupKey, group);
      }
      group.parts.push({
        part: meta.part,
        messageId: msg.id,
        size: msg.size || 0,
      });
    } else if (msg.fileName) {
      // Orphan file uploaded directly to channel without caption JSON
      const orphanKey = `orphan-${msg.id}`;
      groups.set(orphanKey, {
        id: `rec-file-${groups.size + 1}`,
        name: msg.fileName,
        folderId: null,
        mimeType: msg.mimeType || guessMimeType(msg.fileName),
        createdAt,
        totalParts: 1,
        declaredSize: msg.size,
        parts: [{part: 1, messageId: msg.id, size: msg.size || 0}],
      });
    }
  }

  const files: DriveFile[] = [];
  for (const group of groups.values()) {
    group.parts.sort((a, b) => a.part - b.part);
    const summedSize = group.parts.reduce((acc, p) => acc + p.size, 0);
    const messageIds = group.parts.map((p) => p.messageId);
    files.push({
      id: group.id,
      name: group.name,
      folderId: group.folderId,
      size: group.declaredSize ?? summedSize,
      mimeType: group.mimeType,
      createdAt: group.createdAt,
      messageIds,
      isChunked: group.totalParts > 1 || messageIds.length > 1,
      chunkSize: MAX_CHUNK_SIZE,
    });
  }

  return {
    version: CURRENT_INDEX_VERSION,
    lastActivityAt: nowIso,
    folders,
    files,
  };
}

const AUDIO_EXTENSIONS = new Set(['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus']);
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif', 'raw', 'dng']);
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

export function isAudioFile(file: Pick<DriveFile, 'name' | 'mimeType'>): boolean {
  return (
    file.mimeType.startsWith('audio/') ||
    AUDIO_EXTENSIONS.has(getExtension(file.name))
  );
}

export function isImageFile(file: Pick<DriveFile, 'name' | 'mimeType'>): boolean {
  return (
    file.mimeType.startsWith('image/') ||
    IMAGE_EXTENSIONS.has(getExtension(file.name))
  );
}

export function isDocumentFile(file: Pick<DriveFile, 'name' | 'mimeType'>): boolean {
  const ext = getExtension(file.name);
  return (
    DOCUMENT_EXTENSIONS.has(ext) ||
    file.mimeType.startsWith('application/pdf') ||
    file.mimeType.startsWith('text/') ||
    file.mimeType.includes('document') ||
    file.mimeType.includes('spreadsheet')
  );
}

export function matchesQuickFilter(file: DriveFile, filter: QuickFilter): boolean {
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
 * Collects all file message IDs inside a folder and all of its nested subfolders.
 */
export function collectFolderMessageIds(
  folderId: string,
  folders: DriveFolder[],
  files: DriveFile[]
): {fileCount: number; messageIds: number[]} {
  const subtree = collectSubtreeFolderIds(folderId, folders);
  const matchingFiles = files
    .filter((f) => f.folderId !== null && subtree.has(f.folderId))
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
