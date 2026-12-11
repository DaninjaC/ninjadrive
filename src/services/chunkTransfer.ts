import type {CaptionMetadata, DriveFile, TransferTask} from '../types/drive';
import {serializeCaptionMetadata} from './driveIndex';

/** 256 MB mobile-safe chunk ceiling so blob.arrayBuffer() never exhausts Android/mobile WebView RAM */
export const MAX_CHUNK_SIZE = 256 * 1024 * 1024;

export class DownloadIntegrityError extends Error {
  readonly code = 'DOWNLOAD_INTEGRITY_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'DownloadIntegrityError';
  }
}

export interface ChunkPlanItem {
  part: number;
  total: number;
  start: number;
  end: number;
  size: number;
}

export interface ChunkByteSlice {
  messageId: number;
  chunkIndex: number;
  offsetInChunk: number;
  length: number;
}

/**
 * Formats part filenames: single-part files retain original name; multi-part files get .part001, .part002, etc.
 */
export function formatChunkFileName(
  originalName: string,
  partIndex: number,
  totalParts: number
): string {
  if (totalParts <= 1) {
    return originalName;
  }
  const suffix = String(partIndex).padStart(3, '0');
  return `${originalName}.part${suffix}`;
}

/**
 * Plans sequential File.slice(start, end) ranges without loading the full file into memory.
 */
export function planFileChunks(
  totalSize: number,
  maxChunkSize: number = MAX_CHUNK_SIZE
): ChunkPlanItem[] {
  if (totalSize <= 0) {
    return [{part: 1, total: 1, start: 0, end: 0, size: 0}];
  }
  const safeMax = Math.max(1, maxChunkSize);
  const totalParts = Math.ceil(totalSize / safeMax);
  const chunks: ChunkPlanItem[] = [];

  for (let i = 0; i < totalParts; i++) {
    const start = i * safeMax;
    const end = Math.min(totalSize, start + safeMax);
    chunks.push({
      part: i + 1,
      total: totalParts,
      start,
      end,
      size: end - start,
    });
  }

  return chunks;
}

/**
 * Resolves an arbitrary byte range [requestStart, requestEnd] (inclusive) across one or more
 * Telegram message chunks using each file's stored chunkSize so files of any era seek seamlessly.
 */
export function resolveChunkByteRanges(
  fileSize: number,
  chunkSize: number,
  messageIds: number[],
  requestStart: number,
  requestEnd: number
): ChunkByteSlice[] {
  if (fileSize <= 0 || messageIds.length === 0) {
    return [];
  }
  const clampedStart = Math.max(0, Math.min(requestStart, fileSize - 1));
  const clampedEnd = Math.max(
    clampedStart,
    Math.min(requestEnd, fileSize - 1)
  );
  const safeChunkSize = Math.max(1, chunkSize || fileSize);
  const slices: ChunkByteSlice[] = [];

  let cursor = clampedStart;
  while (cursor <= clampedEnd) {
    const chunkIndex = Math.floor(cursor / safeChunkSize);
    if (chunkIndex >= messageIds.length) {
      break;
    }
    const chunkStartGlobal = chunkIndex * safeChunkSize;
    const chunkEndGlobal = Math.min(
      fileSize - 1,
      chunkStartGlobal + safeChunkSize - 1
    );
    const sliceEndGlobal = Math.min(clampedEnd, chunkEndGlobal);
    const offsetInChunk = cursor - chunkStartGlobal;
    const length = sliceEndGlobal - cursor + 1;

    slices.push({
      messageId: messageIds[chunkIndex],
      chunkIndex,
      offsetInChunk,
      length,
    });

    cursor = sliceEndGlobal + 1;
  }

  return slices;
}

/**
 * Formats bytes using Brazilian Portuguese locale conventions (e.g., "48,2 MB", "2,14 GB").
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, exponent);
  const decimals = exponent === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals).replace('.', ',')} ${units[exponent]}`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  return `${formatBytes(bps)}/s`;
}

export interface UploadCallbacks {
  onTaskUpdate: (task: TransferTask) => void;
}

/**
 * Uploads a File via GramJS using forceDocument: true and automatic mobile-safe 256 MB chunking.
 * If any chunk fails in a multi-part upload, automatically cleans up already-uploaded orphan parts
 * from TeleDrive_Storage via `deleteUploadedChunks`.
 */
export async function uploadFileToDrive(params: {
  file: File;
  folderId: string | null;
  folderPath: string;
  taskId?: string;
  chunkSize?: number;
  uploadChunkToTelegram: (opts: {
    blob: Blob;
    fileName: string;
    caption: string;
    onProgress: (ratio: number) => void;
  }) => Promise<number>;
  deleteUploadedChunks?: (messageIds: number[]) => Promise<void>;
  onTaskUpdate: (task: TransferTask) => void;
}): Promise<DriveFile> {
  const {
    file,
    folderId,
    folderPath,
    taskId: providedTaskId,
    chunkSize: customChunkSize,
    uploadChunkToTelegram,
    deleteUploadedChunks,
    onTaskUpdate,
  } = params;

  const effectiveChunkSize =
    customChunkSize && customChunkSize > 0 ? customChunkSize : MAX_CHUNK_SIZE;
  const taskId =
    providedTaskId || `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const fileId = `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const chunks = planFileChunks(file.size, effectiveChunkSize);
  const startedAt = Date.now();

  const emitProgress = (
    transferredBytes: number,
    status: TransferTask['status'],
    chunkIndex: number,
    errorMessage?: string
  ) => {
    const elapsedSec = Math.max(0.15, (Date.now() - startedAt) / 1000);
    onTaskUpdate({
      id: taskId,
      fileName: file.name,
      direction: 'upload',
      totalBytes: Math.max(1, file.size),
      transferredBytes:
        status === 'completed'
          ? Math.max(1, file.size)
          : Math.min(file.size, transferredBytes),
      speedBps: status === 'completed' ? 0 : transferredBytes / elapsedSec,
      status,
      chunkIndex,
      totalChunks: chunks.length,
      errorMessage,
      startedAt,
    });
  };

  emitProgress(0, 'active', 1);

  // Live Telegram MTProto upload with sequential File.slice() streaming and forceDocument: true
  const messageIds: number[] = [];
  let bytesCompletedPreviousChunks = 0;

  try {
    for (const chunk of chunks) {
      const sliceBlob = file.slice(chunk.start, chunk.end);
      const chunkFileName = formatChunkFileName(
        file.name,
        chunk.part,
        chunk.total
      );
      const captionMeta: CaptionMetadata = {
        p: folderPath,
        n: file.name,
        part: chunk.part,
        total: chunk.total,
        size: file.size,
        mime: file.type || guessMimeType(file.name),
        id: fileId,
        cs: effectiveChunkSize,
      };
      const caption = serializeCaptionMetadata(captionMeta);

      const messageId = await uploadChunkToTelegram({
        blob: sliceBlob,
        fileName: chunkFileName,
        caption,
        onProgress: (ratio) => {
          const currentChunkBytes = Math.round(
            chunk.size * Math.min(1, Math.max(0, ratio))
          );
          emitProgress(
            bytesCompletedPreviousChunks + currentChunkBytes,
            'active',
            chunk.part
          );
        },
      });

      messageIds.push(messageId);
      bytesCompletedPreviousChunks += chunk.size;
      emitProgress(bytesCompletedPreviousChunks, 'active', chunk.part);
    }

    emitProgress(file.size, 'completed', chunks.length);

    return {
      id: fileId,
      name: file.name,
      folderId,
      size: file.size,
      mimeType: file.type || guessMimeType(file.name),
      createdAt: new Date().toISOString(),
      messageIds,
      isChunked: chunks.length > 1,
      chunkSize: effectiveChunkSize,
    };
  } catch (error) {
    const failedPart = messageIds.length + 1;
    const baseMsg =
      error instanceof Error
        ? error.message
        : 'Erro durante o envio para o Telegram.';

    let cleanupNote = '';
    if (messageIds.length > 0 && deleteUploadedChunks) {
      try {
        await deleteUploadedChunks([...messageIds]);
        cleanupNote = ` ${messageIds.length} ${
          messageIds.length === 1 ? 'parte parcial foi removida' : 'partes parciais foram removidas'
        } do canal.`;
      } catch {
        cleanupNote =
          ' Aviso: não foi possível limpar as partes parciais já enviadas no canal.';
      }
    }

    const finalMessage =
      chunks.length > 1
        ? `Falha na parte ${failedPart}/${chunks.length}: ${baseMsg}.${cleanupNote}`
        : baseMsg;

    emitProgress(bytesCompletedPreviousChunks, 'error', failedPart, finalMessage);
    throw new Error(finalMessage);
  }
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
      close: () => Promise<void>;
      abort?: () => Promise<void>;
    }>;
  }>;
}

/**
 * Downloads a DriveFile sequentially across chunks with strict integrity verification:
 * - Blocks downloading files marked `incomplete` so truncated files are never silently saved.
 * - Verifies exact received byte count against `file.size` before finalizing disk write / Blob save.
 * - Uses File System Access API when available, falling back cleanly to Blob anchor download.
 */
export async function downloadFileFromDrive(params: {
  file: DriveFile;
  downloadChunkFromTelegram: (opts: {
    messageId: number;
    onChunkData: (chunk: Uint8Array) => Promise<void>;
  }) => Promise<void>;
  onTaskUpdate: (task: TransferTask) => void;
}): Promise<void> {
  const {file, downloadChunkFromTelegram, onTaskUpdate} = params;

  const taskId = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  const totalChunks = Math.max(1, file.messageIds.length);
  let transferredBytes = 0;

  const emitProgress = (
    status: TransferTask['status'],
    chunkIndex: number,
    errorMessage?: string
  ) => {
    const elapsedSec = Math.max(0.15, (Date.now() - startedAt) / 1000);
    onTaskUpdate({
      id: taskId,
      fileName: file.name,
      direction: 'download',
      totalBytes: Math.max(1, file.size),
      transferredBytes: Math.min(file.size, transferredBytes),
      speedBps: status === 'completed' ? 0 : transferredBytes / elapsedSec,
      status,
      chunkIndex,
      totalChunks,
      errorMessage,
      startedAt,
    });
  };

  if (file.incomplete) {
    const msg = `Arquivo "${file.name}" está incompleto (${file.messageIds.length}/${
      file.expectedParts ?? '?'
    } partes encontradas no Telegram). O download foi interrompido para evitar salvar um arquivo corrompido.`;
    emitProgress('error', 1, msg);
    throw new DownloadIntegrityError(msg);
  }

  emitProgress('active', 1);

  let writable: {
    write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
    close: () => Promise<void>;
    abort?: () => Promise<void>;
  } | null = null;

  try {
    // Check if File System Access API is available (not blocked in iframe/unsupported browsers)
    const pickerWindow =
      typeof window !== 'undefined' ? (window as SaveFilePickerWindow) : null;

    if (pickerWindow?.showSaveFilePicker && window.self === window.top) {
      try {
        const handle = await pickerWindow.showSaveFilePicker({
          suggestedName: file.name,
        });
        writable = await handle.createWritable();
      } catch (err) {
        // User cancelled picker or iframe security policy blocked it -> fall back to Blob download
        if (err instanceof DOMException && err.name === 'AbortError') {
          emitProgress('cancelled', 1);
          return;
        }
        writable = null;
      }
    }

    const blobParts: BlobPart[] = [];
    const writeChunk = async (bytes: Uint8Array) => {
      transferredBytes += bytes.byteLength;
      if (writable) {
        await writable.write(bytes);
      } else {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        blobParts.push(copy.buffer);
      }
    };

    for (let i = 0; i < file.messageIds.length; i++) {
      const msgId = file.messageIds[i];
      await downloadChunkFromTelegram({
        messageId: msgId,
        onChunkData: async (data) => {
          await writeChunk(data);
          emitProgress('active', i + 1);
        },
      });
    }

    // Strict byte-count integrity check before finalizing the file
    if (file.size > 0 && transferredBytes !== file.size) {
      if (writable) {
        await writable.abort?.().catch(() => undefined);
        writable = null;
      }
      throw new DownloadIntegrityError(
        `Integridade do download falhou para "${file.name}": recebidos ${formatBytes(
          transferredBytes
        )} de ${formatBytes(
          file.size
        )} esperados (${transferredBytes}/${file.size} bytes). O arquivo não foi salvo para evitar corrupção.`
      );
    }

    if (writable) {
      await writable.close();
      writable = null;
    } else if (typeof document !== 'undefined') {
      const finalBlob = new Blob(blobParts, {
        type: file.mimeType || 'application/octet-stream',
      });
      const url = URL.createObjectURL(finalBlob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    emitProgress('completed', totalChunks);
  } catch (error) {
    if (writable) {
      await writable.abort?.().catch(() => undefined);
    }
    emitProgress(
      'error',
      1,
      error instanceof Error ? error.message : 'Falha ao baixar arquivo.'
    );
    throw error;
  }
}

export function guessMimeType(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    mp3: 'audio/mpeg',
    flac: 'audio/flac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    heic: 'image/heic',
    raw: 'image/x-dcraw',
    mp4: 'video/mp4',
    mkv: 'video/x-matroska',
    mov: 'video/quicktime',
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    zip: 'application/zip',
    rar: 'application/vnd.rar',
    '7z': 'application/x-7z-compressed',
    apk: 'application/vnd.android.package-archive',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  return map[ext] || 'application/octet-stream';
}
