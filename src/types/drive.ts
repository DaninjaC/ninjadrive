export interface DriveFolder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
}

export interface DriveFile {
  id: string;
  name: string;
  folderId: string | null;
  size: number;
  mimeType: string;
  createdAt: string;
  messageIds: number[];
  isChunked: boolean;
  chunkSize: number;
  /** Optional local preview URL (for newly uploaded images) */
  previewUrl?: string;
  /** Optional audio duration in seconds */
  durationSec?: number;
}

export type CheckInIntervalDays = 90 | 180 | 365;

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
}

export type QuickFilter = 'all' | 'audio' | 'photos' | 'documents';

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
