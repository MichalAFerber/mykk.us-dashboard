/*
 * MyKK Dashboard — Service Worker
 *
 * Provides offline support and instant loads for the single-file dashboard.
 *
 * Strategy:
 *   - App shell (same-origin: index.html, manifest, icons) is precached on
 *     install and served stale-while-revalidate — the cached copy renders
 *     instantly while a fresh copy is fetched in the background for next time.
 *   - A short allowlist of static CDN hosts (fonts, Leaflet, Firebase SDK,
 *     jsPDF) is runtime-cached the same way so the app boots offline.
 *   - Everything else (weather API, map tiles, Firestore sync, favicons for
 *     bookmarks, etc.) is passed straight through to the network so dynamic
 *     data is never served stale.
 *
 * Bump CACHE_VERSION whenever the precached shell changes so old caches are
 * purged on activate. A bump also reloads the tabs that were open before it,
 * since an old page saves over what a new one saved: see reloadOldTabs().
 */

const CACHE_VERSION = 'v2';
const SHELL_CACHE = 'mykk-shell-' + CACHE_VERSION;
const RUNTIME_CACHE = 'mykk-runtime-' + CACHE_VERSION;

// Same-origin files that make up the app shell.
const SHELL_ASSETS = [
    './',
    './index.html',
    './manifest.webmanifest',
    './favicon.svg',
    './favicon.png',
];

// Cross-origin hosts whose static assets are safe to cache for offline boot.
const STATIC_HOSTS = [
    'fonts.googleapis.com',
    'fonts.gstatic.com',
    'unpkg.com',            // Leaflet
    'www.gstatic.com',      // Firebase SDK
    'cdnjs.cloudflare.com', // jsPDF and friends
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL_CACHE)
            .then((cache) => cache.addAll(SHELL_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const old = (await caches.keys()).filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE);
        await Promise.all(old.map((key) => caches.delete(key)));
        await self.clients.claim();
        // No older shell means a first visit, with nothing to replace.
        if (!old.some((key) => key.startsWith('mykk-shell-'))) return;
        const tabs = await self.clients.matchAll({ type: 'window' });
        await (await caches.open(SHELL_CACHE)).put(OLD_TABS, new Response(JSON.stringify(tabs.map((tab) => tab.id))));
        await reloadOldTabs();
    })());
});

// Tabs that opened before this version. Kept in the cache, because the browser
// stops an idle worker and everything it holds.
const OLD_TABS = './old-tabs';
let oldTabsGone = false;

// Reload each old tab that is out of sight. The one in use may hold something half
// typed, which this worker can't see, so it waits until the person leaves it.
async function reloadOldTabs() {
    if (oldTabsGone) return;
    const cache = await caches.open(SHELL_CACHE);
    const saved = await cache.match(OLD_TABS);
    const waiting = [];
    for (const id of saved ? await saved.json() : []) {
        const tab = await self.clients.get(id);
        if (!tab) continue; // closed, or reloaded by the person
        if (tab.visibilityState !== 'hidden') waiting.push(id);
        else tab.navigate(tab.url).catch(() => {}); // not awaited: it needs this worker to be active
    }
    if (waiting.length) await cache.put(OLD_TABS, new Response(JSON.stringify(waiting)));
    else {
        await cache.delete(OLD_TABS);
        oldTabsGone = true;
    }
}

// When the person changes tabs, give the one they left a moment to go out of sight.
function reloadOldTabsSoon() {
    return new Promise((resolve) => { setTimeout(resolve, 1000); }).then(reloadOldTabs);
}

// A page sends this when it comes into view or goes out of it.
self.addEventListener('message', (event) => event.waitUntil(reloadOldTabsSoon()));

// Serve from cache immediately, refresh the cache in the background.
function staleWhileRevalidate(event, cacheName) {
    return caches.open(cacheName).then((cache) =>
        cache.match(event.request).then((cached) => {
            const network = fetch(event.request)
                .then((response) => {
                    // Only cache complete, successful responses.
                    if (response && (response.ok || response.type === 'opaque')) {
                        cache.put(event.request, response.clone());
                    }
                    return response;
                })
                .catch(() => cached);
            return cached || network;
        })
    );
}

self.addEventListener('fetch', (event) => {
    const request = event.request;

    // Only handle GET; never interfere with API writes, Firestore, etc.
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (request.mode === 'navigate') event.waitUntil(reloadOldTabsSoon());

    // Navigations and same-origin shell assets.
    if (request.mode === 'navigate' || url.origin === self.location.origin) {
        event.respondWith(
            staleWhileRevalidate(event, SHELL_CACHE).then((resp) =>
                resp || staleWhileRevalidate(event, RUNTIME_CACHE)
            )
        );
        return;
    }

    // Allowlisted static CDN assets.
    if (STATIC_HOSTS.includes(url.hostname)) {
        event.respondWith(staleWhileRevalidate(event, RUNTIME_CACHE));
        return;
    }

    // Everything else: straight to the network (dynamic / privacy-sensitive).
});
