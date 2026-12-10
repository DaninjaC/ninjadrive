/* eslint-disable no-restricted-globals */
const CACHE_NAME = 'ninjadrive-shell-v4';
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

/**
 * Requests an audio byte range from the active browser client via MessageChannel.
 */
async function requestRangeFromClient(clientId, payload) {
  let targetClient = clientId ? await self.clients.get(clientId) : null;
  if (!targetClient) {
    const allClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    targetClient = allClients.find((c) => c.focused) || allClients[0] || null;
  }

  if (!targetClient) {
    return new Response('Cliente NinjaDrive indisponível para streaming.', {
      status: 503,
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timeoutId = setTimeout(() => {
      resolve(
        new Response('Tempo limite excedido ao buscar bloco de áudio.', {
          status: 504,
          headers: {'Content-Type': 'text/plain; charset=utf-8'},
        })
      );
    }, 30000);

    channel.port1.onmessage = (msgEvent) => {
      clearTimeout(timeoutId);
      const data = msgEvent.data;
      if (!data || data.error) {
        resolve(
          new Response(data?.error || 'Falha ao transmitir áudio.', {
            status: data?.status || 500,
            headers: {'Content-Type': 'text/plain; charset=utf-8'},
          })
        );
        return;
      }

      const bytes = new Uint8Array(data.buffer);
      const isPartial = payload.hasRange;
      const headers = new Headers({
        'Content-Type': data.mimeType || 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'no-store',
      });

      if (isPartial) {
        headers.set(
          'Content-Range',
          `bytes ${data.start}-${data.end}/${data.totalSize}`
        );
      }

      resolve(
        new Response(bytes, {
          status: isPartial ? 206 : 200,
          statusText: isPartial ? 'Partial Content' : 'OK',
          headers,
        })
      );
    };

    targetClient.postMessage(
      {
        type: 'NINJADRIVE_AUDIO_RANGE_REQUEST',
        fileId: payload.fileId,
        start: payload.start,
        end: payload.end,
      },
      [channel.port2]
    );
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

  // Intercept on-demand Range streaming requests for Telegram audio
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
    event.respondWith(
      requestRangeFromClient(event.clientId, {
        fileId,
        hasRange: Boolean(parsedRange),
        start: parsedRange ? parsedRange.start : 0,
        end: parsedRange ? parsedRange.end : null,
      })
    );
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
