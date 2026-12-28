/* ═══════════════════════════════════════════════════════════════
   QwikPDF  Service Worker  v3.0
   • Offline caching (cache-first for assets, network-first for pages)
   • File Handler API  — "Open With QwikPDF" from OS file manager
   • Web Share Target  — share a PDF from another app into QwikPDF
═══════════════════════════════════════════════════════════════ */

const CACHE_NAME  = 'qwikpdf-v344534534993';
const CACHE_SHELL = [
  '/',
  '/css/general.css',
  '/css/general0.css',
  '/js/app.js',
  '/js/general0.js',
  '/js/general1.js',
  '/js/general2.js',
  '/js/general3.js',
  '/js/qwk-lazy.js',
  '/js/bootstrap.bundle.min.js',
  // PDF libraries (pdf.js, pdf-lib, jsPDF...) are not precached: they load
  // when someone first uses a tool, and the fetch handler below caches them.
  '/img/favicon.png',
  '/img/icons/icon-192x192.png',
  '/img/icons/icon-512x512.png',
  '/manifest.json',
];

/* ── Install: cache app shell ── */
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CACHE_SHELL))
      .then(() => self.skipWaiting())
      .catch(err => console.warn('[SW] Cache install error (non-fatal):', err))
  );
});

/* ── Activate: remove old caches ── */
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

/* ── Fetch: cache-first for static assets, network-first for navigation ── */
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  /* ── Share Target POST handler ── */
  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(handleShareTarget(request));
    return;
  }

  /* ── Navigation: network-first ── */
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/'))
    );
    return;
  }

  /* ── Static assets: cache-first ── */
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (
          request.method === 'GET' &&   // Cache API only supports GET requests
          response.ok &&
          response.type === 'basic' &&
          !request.url.includes('firebase') &&
          !request.url.includes('googlesyndication') &&
          !request.url.includes('gtag')
        ) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, clone));
        }
        return response;
      }).catch(() => caches.match('/'));
    })
  );
});

/* ═══════════════════════════════════════════════════════════════
   FILE HANDLER API
   Triggered when the OS opens a .pdf file with QwikPDF
═══════════════════════════════════════════════════════════════ */
self.addEventListener('launchqueue', () => {
  // The launchqueue API is handled in the page (window.launchQueue),
  // but some browsers route it through the SW first.
  // Nothing to do here — the page-side handler takes over.
});

if ('launchQueue' in self) {
  // SW-side launchQueue (rare — most browsers use page-side)
  self.launchQueue.setConsumer(launchParams => {
    handleLaunchFiles(launchParams.files);
  });
}

async function handleLaunchFiles(fileHandles) {
  if (!fileHandles || !fileHandles.length) return;
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const fh of fileHandles) {
    const file = await fh.getFile();
    const buf  = await file.arrayBuffer();
    const msg  = { type: 'OPEN_PDF_FILE', name: file.name, buffer: buf };
    if (clients.length > 0) {
      clients[0].postMessage(msg, [buf]);
      await clients[0].focus();
    } else {
      // No window open — store in cache for pickup after load
      const cache = await caches.open(CACHE_NAME);
      const blob  = new Blob([buf], { type: 'application/pdf' });
      await cache.put('/__pending_pdf__', new Response(blob, {
        headers: { 'Content-Type': 'application/pdf', 'X-PDF-Name': file.name }
      }));
    }
  }
}

/* ═══════════════════════════════════════════════════════════════
   SHARE TARGET  (POST multipart/form-data)
   Another app shares a PDF → QwikPDF opens it
═══════════════════════════════════════════════════════════════ */
async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files    = formData.getAll('pdf');

    if (files.length > 0) {
      // Store files in cache so the opened page can retrieve them
      const cache = await caches.open(CACHE_NAME);
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const buf  = await file.arrayBuffer();
        await cache.put(`/__share_pdf_${i}__`, new Response(new Blob([buf], { type: 'application/pdf' }), {
          headers: {
            'Content-Type': 'application/pdf',
            'X-PDF-Name': file.name || `shared_${i}.pdf`,
            'X-Share-Index': String(i),
            'X-Share-Total': String(files.length),
          }
        }));
      }
      // Store share metadata
      await cache.put('/__share_meta__', new Response(JSON.stringify({
        total: files.length,
        timestamp: Date.now()
      }), { headers: { 'Content-Type': 'application/json' } }));
    }
  } catch (err) {
    console.error('[SW] Share target error:', err);
  }

  /* Redirect to app — the page will pick up the stored PDFs */
  return Response.redirect('/?source=share', 303);
}

/* ── Message bridge: page → SW ── */
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});