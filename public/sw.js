/* eslint-disable no-restricted-globals */
const CACHE_NAME = 'ninjadrive-shell-v5';
const SHELL_ASSETS = [
  './manifest.webmanifest',
  './icone_ninja.png',
  './daninja-logo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

/**
 * Parses HTTP Range header like "bytes=0-1048575" or "bytes=1048576-".
 */
function parseRangeHeader(rangeHeader) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }
  const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
  const start = startStr ? parseInt(startStr, 10) : 0;
  const end = endStr ? parseInt(endStr, 10) : null;
  if (Number.isNaN(start) || (end !== null && Number.isNaN(end))) {
    return null;
  }
  return {start, end};
}

async function resolveTargetClient(clientId) {
  let targetClient = clientId ? await self.clients.get(clientId) : null;
  if (!targetClient) {
    const allClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    targetClient = allClients.find((c) => c.focused) || allClients[0] || null;
  }
  return targetClient;
}

/**
 * Fetches a single audio byte window from the active browser client via MessageChannel.
 */
function fetchAudioWindowFromClient(targetClient, payload) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timeoutId = setTimeout(() => {
      resolve({
        ok: false,
        status: 504,
        error: 'Tempo limite excedido ao buscar bloco de áudio.',
      });
    }, 30000);

    channel.port1.onmessage = (msgEvent) => {
      clearTimeout(timeoutId);
      const data = msgEvent.data;
      if (!data || data.error) {
        resolve({
          ok: false,
          status: data?.status || 500,
          error: data?.error || 'Falha ao transmitir áudio.',
        });
        return;
      }

      resolve({
        ok: true,
        bytes: new Uint8Array(data.buffer),
        start: data.start,
        end: data.end,
        totalSize: data.totalSize,
        mimeType: data.mimeType || 'audio/mpeg',
      });
    };

    targetClient.postMessage(
      {
        type: 'NINJADRIVE_AUDIO_RANGE_REQUEST',
        fileId: payload.fileId,
        hasRange: Boolean(payload.hasRange),
        start: payload.start,
        end: payload.end,
      },
      [channel.port2]
    );
  });
}

/**
 * Serves an HTTP 206 Partial Content response when the player sends a Range header.
 */
async function handleRangeAudioRequest(clientId, fileId, parsedRange) {
  const targetClient = await resolveTargetClient(clientId);
  if (!targetClient) {
    return new Response('Cliente NinjaDrive indisponível para streaming.', {
      status: 503,
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }

  const chunk = await fetchAudioWindowFromClient(targetClient, {
    fileId,
    hasRange: true,
    start: parsedRange.start,
    end: parsedRange.end,
  });

  if (!chunk.ok) {
    return new Response(chunk.error, {
      status: chunk.status,
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }

  const headers = new Headers({
    'Content-Type': chunk.mimeType,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(chunk.bytes.byteLength),
    'Content-Range': `bytes ${chunk.start}-${chunk.end}/${chunk.totalSize}`,
    'Cache-Control': 'no-store',
  });

  return new Response(chunk.bytes, {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

/**
 * Serves a full HTTP 200 response stream when a browser/player requests /stream-audio
 * without a Range header, pulling sequential windows until the complete file is sent.
 */
async function streamFullAudioFromClient(clientId, fileId) {
  const targetClient = await resolveTargetClient(clientId);
  if (!targetClient) {
    return new Response('Cliente NinjaDrive indisponível para streaming.', {
      status: 503,
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }

  const first = await fetchAudioWindowFromClient(targetClient, {
    fileId,
    hasRange: false,
    start: 0,
    end: null,
  });

  if (!first.ok) {
    return new Response(first.error, {
      status: first.status,
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }

  const totalSize = first.totalSize;

  // Small file already covered completely by the first window
  if (totalSize <= 0 || first.bytes.byteLength >= totalSize) {
    return new Response(first.bytes, {
      status: 200,
      statusText: 'OK',
      headers: {
        'Content-Type': first.mimeType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(first.bytes.byteLength),
        'Cache-Control': 'no-store',
      },
    });
  }

  let nextOffset = first.bytes.byteLength;
  let firstEnqueued = false;
  let cancelled = false;

  const stream = new ReadableStream({
    async pull(controller) {
      if (cancelled) {
        return;
      }

      if (!firstEnqueued) {
        firstEnqueued = true;
        if (first.bytes.byteLength > 0) {
          controller.enqueue(first.bytes);
        }
        if (nextOffset >= totalSize) {
          controller.close();
        }
        return;
      }

      if (nextOffset >= totalSize) {
        controller.close();
        return;
      }

      const activeClient =
        (await resolveTargetClient(clientId)) || targetClient;
      const nextChunk = await fetchAudioWindowFromClient(activeClient, {
        fileId,
        hasRange: false,
        start: nextOffset,
        end: null,
      });

      if (cancelled) {
        return;
      }

      if (!nextChunk.ok) {
        controller.error(new Error(nextChunk.error));
        return;
      }

      if (nextChunk.bytes.byteLength === 0) {
        controller.close();
        return;
      }

      controller.enqueue(nextChunk.bytes);
      nextOffset += nextChunk.bytes.byteLength;

      if (nextOffset >= totalSize) {
        controller.close();
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(stream, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': first.mimeType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(totalSize),
      'Cache-Control': 'no-store',
    },
  });
}

function isViteDevRequest(url) {
  return (
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.searchParams.has('v') ||
    url.searchParams.has('t') ||
    url.searchParams.has('import')
  );
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Intercept on-demand Range (206) and full-stream (200) requests for Telegram audio
  if (
    event.request.method === 'GET' &&
    url.origin === self.location.origin &&
    url.pathname.endsWith('/stream-audio')
  ) {
    const fileId = url.searchParams.get('fileId');
    if (!fileId) {
      event.respondWith(
        new Response('Parâmetro fileId ausente.', {status: 400})
      );
      return;
    }

    const rangeHeader = event.request.headers.get('range');
    const parsedRange = parseRangeHeader(rangeHeader);
    if (parsedRange) {
      event.respondWith(
        handleRangeAudioRequest(event.clientId, fileId, parsedRange)
      );
    } else {
      event.respondWith(streamFullAudioFromClient(event.clientId, fileId));
    }
    return;
  }

  // Only handle same-origin GET requests for PWA caching
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  // Never cache Vite dev modules or pre-bundled deps (prevents mixed React chunk versions)
  if (isViteDevRequest(url)) {
    return;
  }

  // Network-first for navigation requests so updates load immediately when online
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  // Cache only static production assets & PWA icons/manifest (works on root and GitHub Pages subpaths)
  const isCacheableStaticAsset =
    url.pathname.includes('/assets/') ||
    url.pathname.endsWith('/manifest.webmanifest') ||
    url.pathname.endsWith('/icone_ninja.png') ||
    url.pathname.endsWith('/icon.svg') ||
    url.pathname.endsWith('/daninja-logo.png') ||
    url.pathname.includes('/pwa-') ||
    url.pathname.endsWith('/apple-touch-icon.png');

  if (!isCacheableStaticAsset) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
