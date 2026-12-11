export interface DriveFolder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  updatedAt?: string;
  /** ISO timestamp when soft-deleted into Lixeira */
  trashedAt?: string;
}

export interface DriveFile {
  id: string;
  name: string;
  folderId: string | null;
  size: number;
  mimeType: string;
  createdAt: string;
  updatedAt?: string;
  messageIds: number[];
  isChunked: boolean;
  chunkSize: number;
  /** Compact base64 thumbnail (e.g. data:image/webp;base64,...) persisted in index.json for grid previews */
  thumbnail?: string;
  /** Optional local preview URL (legacy fallback) */
  previewUrl?: string;
  /** Optional audio duration in seconds */
  durationSec?: number;
  /** ISO timestamp when soft-deleted into Lixeira */
  trashedAt?: string;
  /** Set during index rebuild if one or more parts in 1..total are missing */
  incomplete?: boolean;
  /** Expected total parts when reconstructed from captions */
  expectedParts?: number;
}

export type CheckInIntervalDays = 90 | 180 | 360;

export interface InactivityGuardConfig {
  lastConfirmedAt: string;
  checkInIntervalDays: CheckInIntervalDays;
  scheduledReminderMsgId: number | null;
}

export interface DriveIndex {
  version: number;
  lastActivityAt: string;
  lastConfirmedAt?: string;
  checkInIntervalDays?: CheckInIntervalDays;
  scheduledReminderMsgId?: number | null;
  folders: DriveFolder[];
  files: DriveFile[];
  /** Deletion tombstones (ID -> ISO timestamp) to prevent resurrection across devices */
  deletedFileIds?: Record<string, string>;
  deletedFolderIds?: Record<string, string>;
}

export interface CaptionMetadata {
  /** Folder path, e.g. "/Músicas & Sets" */
  p: string;
  /** Original file name */
  n: string;
  /** 1-based part number */
  part: number;
  /** Total parts */
  total: number;
  /** Optional full file size in bytes */
  size?: number;
  /** Optional MIME type */
  mime?: string;
  /** Optional stable file ID */
  id?: string;
  /** Chunk size in bytes used when slicing this file */
  cs?: number;
}

export type QuickFilter = 'all' | 'audio' | 'photos' | 'documents' | 'trash';

export type ViewMode = 'grid' | 'list';

export type SortField = 'name' | 'size' | 'createdAt';

export type SortDirection = 'asc' | 'desc';

export interface AuthSession {
  apiId: number;
  apiHash: string;
  sessionString: string;
  phone: string;
  userLabel: string;
}

export interface SavedApiCredentials {
  apiId: number;
  apiHash: string;
  phone?: string;
}

export interface StoredChannelRef {
  channelId: string;
  accessHash: string;
}

export interface TransferTask {
  id: string;
  fileName: string;
  direction: 'upload' | 'download';
  totalBytes: number;
  transferredBytes: number;
  speedBps: number;
  status: 'queued' | 'active' | 'completed' | 'error' | 'cancelled';
  chunkIndex?: number;
  totalChunks?: number;
  errorMessage?: string;
  startedAt: number;
}

export type InactivityLevel = 'safe' | 'warning' | 'critical';

export interface InactivityStatus {
  lastConfirmedAt: string;
  checkInIntervalDays: CheckInIntervalDays;
  daysSinceLastConfirmed: number;
  daysRemaining: number;
  nextCheckInDate: Date;
  isOverdue: boolean;
  level: InactivityLevel;
  compactLabel: string;
  detailedLabel: string;
}

export interface TelegramRecipient {
  id: string;
  name: string;
  username?: string;
  phone?: string;
  initials: string;
  kind: 'user' | 'group' | 'channel';
  /** Live GramJS peer entity when fetched from getDialogs */
  entity?: unknown;
}

export interface SendTelegramTarget {
  kind: 'file' | 'folder';
  id: string;
  name: string;
  fileCount: number;
  messageIds: number[];
}
