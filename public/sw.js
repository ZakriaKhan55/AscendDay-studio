// Pages. The app's HTML (app-shell.html, the same for every app page) is kept under one key, so
// any app page opens offline. The public pages (landing, /features, /about, /contact, legal, 404; prerendered, each
// its own HTML) are kept per address in their own cache, so visiting one never replaces the app.
// KEEP IN SYNC: MARKETING_PAGE = the public paths of src/marketing/routes.ts (checked by
// src/lib/__tests__/vercelConfig.test.ts). /login and /signup are the app shell.
const SHELL_CACHE_NAME = 'ascend-shell-v1';
const SHELL_KEY = '/__ascend/app-shell';
const MARKETING_CACHE_NAME = 'ascend-marketing-v1';
const MARKETING_PAGE = /^\/(?:|features|features\/[a-z-]+|about|contact|privacy|terms|404)$/;
// The app's own pages (src/lib/views.ts through routes.ts; KEEP IN SYNC, checked by
// vercelConfig.test.ts). A window on one of them runs the app; see openFromNotification.
// /login and /signup are the app shell with the sign-in page's own <title> and <h1> (src/marketing/prerender.ts
// shellWithHead). After sign-in the app moves by history, so keeping them as the shell would open the
// installed app offline under "Sign in to AscendDay": they are kept only while no other copy is.
const SIGN_IN_PAGE = /^\/(?:login|signup)$/;
const APP_VIEW_PAGE = /^\/(?:dashboard|habits|time-tracker|weekly-goals|projects-goals|journal|exercise|reading|skills|bad-habits|recovery|prefrontal-cortex|neuroplasticity|lessons|plans|partner|leagues|tiers|settings|feedback|report-bug|suggest-idea)$/;
// Before 2026-10-21 every page was the app under one key here; its copy seeds the shell cache once.
const OLD_PAGE_CACHE_NAME = 'ascend-pages-v1';
// Static files from public/ (icons, manifest, fonts): one entry per file, network first.
const STATIC_CACHE_NAME = 'ascend-static-v1';
const STATIC_FILE = /\.(?:png|svg|ico|webp|jpg|jpeg|woff2|webmanifest)$|^\/manifest\.json$/;
// Build files (/assets/*) carry a content hash in their name and never change, so they are served
// from this cache first. It keeps the newest ASSET_CACHE_LIMIT files; older builds' files go.
// Renamed 2026-10-18: drops the earlier asset cache that served a broken stylesheet to installed apps.
const ASSET_CACHE_NAME = 'ascend-assets-v2';
const ASSET_CACHE_LIMIT = 200;
// Push bookkeeping (not a page cache): the endpoint replaced in 'pushsubscriptionchange', kept
// until the page removes it from the account (src/lib/push.ts reads the same names).
const PUSH_CACHE_NAME = 'ascend-push-v1';
const OLD_ENDPOINT_KEY = '/__ascend/push-old-endpoint';
// Same public VAPID key as src/lib/push.ts (must match the send-push secret).
const VAPID_PUBLIC_KEY = 'BCm0FKHm8dST6fMA1txExLaijZvgYrl20Zy_jmS9oCDazA7lyEVVsnrYiNxXTw829zeFvaDoEl_VzMSgkP8ydGU';
const CURRENT_CACHES = [SHELL_CACHE_NAME, MARKETING_CACHE_NAME, STATIC_CACHE_NAME, ASSET_CACHE_NAME, PUSH_CACHE_NAME];

// Install event - skip waiting to activate immediately
self.addEventListener('install', () => {
  self.skipWaiting();
});

// Activate event - drop every other cache whole (the retired single cache kept every URL it
// ever saw, version.json?t=… polls included, and grew too large to list), then take control.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    seedShellFromOldCache()
      .catch(() => undefined)
      .then(() => caches.keys())
      .then((names) => Promise.all(names.filter((name) => !CURRENT_CACHES.includes(name)).map((name) => caches.delete(name))))
      .catch(() => undefined)
      .then(() => self.clients.claim())
  );
});

// The old single page copy is the app (it had #root) unless the landing page replaced it: keep it
// as the shell so an installed app still opens offline right after this update.
async function seedShellFromOldCache() {
  if (!(await caches.has(OLD_PAGE_CACHE_NAME))) return;
  const shell = await caches.open(SHELL_CACHE_NAME);
  if (await shell.match(SHELL_KEY)) return;
  const old = await (await caches.open(OLD_PAGE_CACHE_NAME)).match('/');
  if (old && (await old.clone().text()).includes('id="root"')) await shell.put(SHELL_KEY, old);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Only handle GET requests for our origin
  if (request.method !== 'GET' || !request.url.startsWith(self.location.origin)) return;
  const url = new URL(request.url);

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirstAsset(event, request));
  } else if (request.mode === 'navigate') {
    event.respondWith(MARKETING_PAGE.test(url.pathname) ? marketingPage(event, request, url.pathname) : appPage(event, request, url.pathname));
  } else if (!url.search && STATIC_FILE.test(url.pathname)) {
    event.respondWith(networkFirst(event, request, STATIC_CACHE_NAME, request));
  }
  // Anything else (version.json polls, dev-server modules) goes straight to the network, uncached.
});

// A cache write after the answer is sent: tied to the fetch event (waitUntil), so the browser does
// not stop the worker before the copy is saved; a failed write (storage full) is only a missed copy.
function keepInBackground(event, work) {
  event.waitUntil(work.catch(() => undefined));
}

// Network first, so a new deployment shows at once; the cached copy only when offline.
async function networkFirst(event, request, cacheName, cacheKey) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      keepInBackground(event, caches.open(cacheName).then((cache) => cache.put(cacheKey, copy)));
    }
    return response;
  } catch (error) {
    const cached = await caches.match(cacheKey);
    if (cached) return cached;
    throw error;
  }
}

// An app page: network first; a good HTML answer is the shell to keep; offline, the kept shell.
// Only HTML is kept: an address typed in the bar that is not a page (/manifest.json, /robots.txt,
// /sitemap.xml, an icon) also arrives here, and its file must not replace the offline app. A sign-in
// page is kept only as a first copy (SIGN_IN_PAGE).
async function appPage(event, request, path) {
  try {
    const response = await fetch(request);
    if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
      const copy = response.clone();
      const signIn = SIGN_IN_PAGE.test(path);
      keepInBackground(
        event,
        caches.open(SHELL_CACHE_NAME).then(async (cache) => {
          if (signIn && (await cache.match(SHELL_KEY))) return;
          await cache.put(SHELL_KEY, copy);
        })
      );
    }
    return response;
  } catch (error) {
    const cached = await caches.match(SHELL_KEY, { cacheName: SHELL_CACHE_NAME });
    if (cached) return cached;
    throw error;
  }
}

// A public page: network first, kept per address; offline, its copy, else the app (so `/` still
// opens the installed app: inside the app it is the dashboard).
async function marketingPage(event, request, path) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      keepInBackground(event, caches.open(MARKETING_CACHE_NAME).then((cache) => cache.put(path, copy)));
    }
    return response;
  } catch (error) {
    const cached =
      (await caches.match(path, { cacheName: MARKETING_CACHE_NAME })) ||
      (await caches.match(SHELL_KEY, { cacheName: SHELL_CACHE_NAME }));
    if (cached) return cached;
    throw error;
  }
}

// Cache first for immutable build files: a page's code opens at once instead of waiting on the
// network (a slow or waking phone connection can stall a request for seconds). The file is
// answered even when keeping its copy fails (storage full): a missed copy, never a missing script.
async function cacheFirstAsset(event, request) {
  const cache = await caches.open(ASSET_CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && hasAssetType(request, response)) {
    keepInBackground(event, cache.put(request, response.clone()).then(() => trimAssetCache(cache)));
  }
  return response;
}

// Only a real stylesheet or script is kept under a .css/.js name, so a wrong response (an HTML
// page, an error body) is never served from the cache for the life of that file name.
function hasAssetType(request, response) {
  const type = response.headers.get('content-type') || '';
  const path = new URL(request.url).pathname;
  if (path.endsWith('.css')) return type.includes('text/css');
  if (path.endsWith('.js')) return type.includes('javascript');
  return true;
}

// Keys come back in insertion order, so the oldest files are deleted first.
async function trimAssetCache(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - ASSET_CACHE_LIMIT)).map((key) => cache.delete(key)));
}

// Web Push from the send-push Edge Function: { id, title, body, url }. Always shown (Chrome
// requires a visible notification for every push); the tag keeps one notice from showing twice.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'AscendDay', {
      body: data.body || '',
      tag: data.id || undefined,
      icon: '/android-chrome-192x192.png',
      // Android draws the badge from its alpha only: a white Streak silhouette on transparent.
      badge: '/notification-badge.png',
      data: { url: data.url || '/dashboard' },
    })
  );
});

// The browser replaced or expired this device's push subscription. Subscribe again with the same
// key, remember the old endpoint, and tell any open window, which saves the new subscription to the
// account and removes the old one (the service worker has no sign-in of its own). With no window
// open, the next app start does the same (syncPushSubscription).
function vapidKeyBytes() {
  const base64 = (VAPID_PUBLIC_KEY + '='.repeat((4 - (VAPID_PUBLIC_KEY.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

self.addEventListener('pushsubscriptionchange', (event) => {
  const oldEndpoint = event.oldSubscription ? event.oldSubscription.endpoint : null;
  event.waitUntil(
    (async () => {
      if (oldEndpoint) {
        const cache = await caches.open(PUSH_CACHE_NAME);
        await cache.put(OLD_ENDPOINT_KEY, new Response(oldEndpoint));
      }
      const subscription =
        event.newSubscription ||
        (await self.registration.pushManager.getSubscription()) ||
        (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes() }));
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        client.postMessage({ type: 'ascend:push-subscription-changed', endpoint: subscription.endpoint });
      }
    })().catch(() => undefined)
  );
});

// Notification click event - open the notification's page in a window of ours (see
// openFromNotification); a push's url is its notification's page (send-push), the focus timer's is PFC.
// The focus "Break over" Continue button (focusNotifications.ts) also tells an open app window to
// continue that session (FocusSessionProvider); with no app window the page opens and Continue is there.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || '/dashboard';
  if (event.action === 'focus-continue' && data.continueSessionId) {
    event.waitUntil(continueFocusFromNotification(data.continueSessionId).then(() => openFromNotification(url)));
    return;
  }
  event.waitUntil(openFromNotification(url));
});

async function continueFocusFromNotification(sessionId) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
    if (APP_VIEW_PAGE.test(new URL(client.url).pathname)) client.postMessage({ type: 'ascend:focus-continue', sessionId });
  }
}

// A tapped notification's page. A window showing an app page runs the app, which opens the page
// itself on 'ascend:navigate' (App.tsx). Any other window of ours (a public page, /login,
// /reset-password) has no listener, so it is sent to the page instead. With no window, or one this
// worker cannot steer (not controlled by it), a new window opens.
async function openFromNotification(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const app = windows.find((client) => APP_VIEW_PAGE.test(new URL(client.url).pathname));
  if (app) {
    app.postMessage({ type: 'ascend:navigate', url });
    return app.focus();
  }
  const other = windows.find((client) => 'navigate' in client && 'focus' in client);
  if (other) {
    try {
      const focused = await other.focus();
      const moved = await focused.navigate(url);
      if (moved) return moved;
    } catch {
      // Not controlled by this worker, or the browser refused: open a new window below.
    }
  }
  if (self.clients.openWindow) return self.clients.openWindow(url);
}
