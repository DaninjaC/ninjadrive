import type {DriveFile} from '../types/drive';
import {fetchTelegramByteRange} from './telegramClient';

const DEFAULT_RANGE_WINDOW = 512 * 1024; // 512 KB per on-demand Range fetch

const fileRegistry = new Map<string, DriveFile>();

let swInitialized = false;
let swControlling = false;

export function registerStreamableFiles(files: DriveFile[]): void {
  fileRegistry.clear();
  for (const f of files) {
    fileRegistry.set(f.id, f);
  }
}

async function handleServiceWorkerRangeRequest(event: MessageEvent): Promise<void> {
  const data = event.data;
  if (!data || data.type !== 'NINJADRIVE_AUDIO_RANGE_REQUEST') {
    return;
  }
  const replyPort = event.ports?.[0];
  if (!replyPort) return;

  const file = fileRegistry.get(data.fileId);
  if (!file) {
    replyPort.postMessage({
      error: 'Arquivo de áudio não encontrado no índice atual.',
      status: 404,
    });
    return;
  }

  try {
    const totalSize = Math.max(0, file.size);
    const rawStart =
      typeof data.start === 'number' && data.start >= 0 ? data.start : 0;

    if (totalSize === 0) {
      const empty = new Uint8Array(0);
      replyPort.postMessage(
        {
          buffer: empty.buffer,
          start: 0,
          end: 0,
          totalSize: 0,
          mimeType: file.mimeType || 'audio/mpeg',
        },
        [empty.buffer]
      );
      return;
    }

    if (rawStart >= totalSize) {
      if (data.hasRange) {
        replyPort.postMessage({
          error: 'Faixa de bytes fora do tamanho do arquivo.',
          status: 416,
        });
      } else {
        const empty = new Uint8Array(0);
        replyPort.postMessage(
          {
            buffer: empty.buffer,
            start: totalSize,
            end: totalSize,
            totalSize,
            mimeType: file.mimeType || 'audio/mpeg',
          },
          [empty.buffer]
        );
      }
      return;
    }

    const start = rawStart;
    const requestedEnd =
      typeof data.end === 'number'
        ? Math.min(data.end, start + DEFAULT_RANGE_WINDOW - 1)
        : Math.min(totalSize - 1, start + DEFAULT_RANGE_WINDOW - 1);
    const clampedEnd = Math.max(start, Math.min(requestedEnd, totalSize - 1));
    const bytes = await fetchTelegramByteRange(file, start, clampedEnd);
    const actualEnd = start + Math.max(0, bytes.byteLength - 1);

    const transferable = new Uint8Array(bytes.byteLength);
    transferable.set(bytes);

    replyPort.postMessage(
      {
        buffer: transferable.buffer,
        start,
        end: actualEnd,
        totalSize,
        mimeType: file.mimeType || 'audio/mpeg',
      },
      [transferable.buffer]
    );
  } catch (error) {
    replyPort.postMessage({
      error:
        error instanceof Error
          ? error.message
          : 'Erro ao carregar bloco de áudio.',
      status: 500,
    });
  }
}

/**
 * Registers the custom PWA Service Worker (./sw.js) and wires the MessageChannel audio bridge.
 * Uses relative paths so GitHub Pages subpaths and Capacitor Android WebViews both resolve cleanly.
 */
export async function initializeAudioServiceWorker(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }

  if (!swInitialized) {
    swInitialized = true;
    navigator.serviceWorker.addEventListener('message', (event) => {
      void handleServiceWorkerRangeRequest(event);
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      swControlling = Boolean(navigator.serviceWorker.controller);
    });
  }

  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {
      scope: './',
      updateViaCache: 'none',
    });
    void registration.update().catch(() => undefined);
    swControlling = Boolean(navigator.serviceWorker.controller);
    if (!swControlling && registration.active) {
      await new Promise((r) => setTimeout(r, 150));
      swControlling = Boolean(navigator.serviceWorker.controller);
    }
    return swControlling;
  } catch {
    return false;
  }
}

/**
 * Returns the relative Service Worker HTTP 206 streamable URL for an audio DriveFile.
 */
export function getAudioStreamUrl(file: DriveFile): string {
  return `./stream-audio?fileId=${encodeURIComponent(file.id)}`;
}

/**
 * Updates OS / Lock-Screen Media Session controls for mobile & desktop PWA playback.
 */
export function syncMediaSession(params: {
  track: DriveFile | null;
  folderName: string;
  isPlaying: boolean;
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekTo: (time: number) => void;
}): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }

  const {track, folderName, isPlaying, onPlay, onPause, onPrev, onNext, onSeekTo} =
    params;

  if (!track) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    return;
  }

  try {
    if (typeof MediaMetadata !== 'undefined') {
      const icon192 =
        typeof document !== 'undefined'
          ? new URL('./pwa-192x192.png', document.baseURI).href
          : './pwa-192x192.png';
      const icon512 =
        typeof document !== 'undefined'
          ? new URL('./pwa-512x512.png', document.baseURI).href
          : './pwa-512x512.png';

      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.name.replace(/\.[^/.]+$/, '').replaceAll('_', ' '),
        artist: 'NinjaDrive Audio Stream',
        album: folderName || 'Meu Drive',
        artwork: [
          {src: icon192, sizes: '192x192', type: 'image/png'},
          {src: icon512, sizes: '512x512', type: 'image/png'},
        ],
      });
    }
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', onPlay);
    navigator.mediaSession.setActionHandler('pause', onPause);
    navigator.mediaSession.setActionHandler('previoustrack', onPrev);
    navigator.mediaSession.setActionHandler('nexttrack', onNext);
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (typeof details.seekTime === 'number') {
        onSeekTo(details.seekTime);
      }
    });
  } catch {
    // Ignore unsupported MediaSession actions in some browsers
  }
}
