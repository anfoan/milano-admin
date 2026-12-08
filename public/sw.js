// Milano Admin service worker: cache images for responsiveness, but always refresh application code.
const CACHE_NAME = 'milano-admin-cache-v8-runtime-safe';
const BADGE_DB_NAME = 'milano-admin-notification-badge';
const BADGE_STORE_NAME = 'state';
const BADGE_KEY = 'unread-count';

const withBadgeStore = (mode, callback) => new Promise((resolve, reject) => {
    const request = indexedDB.open(BADGE_DB_NAME, 1);
    request.onupgradeneeded = () => {
        request.result.createObjectStore(BADGE_STORE_NAME);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(BADGE_STORE_NAME, mode);
        transaction.oncomplete = () => database.close();
        transaction.onerror = () => reject(transaction.error);
        resolve(callback(transaction.objectStore(BADGE_STORE_NAME)));
    };
});

const setApplicationBadge = async (count) => {
    try {
        const badgeTarget = self.navigator || self.registration;
        if (count > 0 && typeof badgeTarget?.setAppBadge === 'function') {
            await badgeTarget.setAppBadge(count);
        } else if (typeof badgeTarget?.clearAppBadge === 'function') {
            await badgeTarget.clearAppBadge();
        }
    } catch (_) {
        // App badges are optional and not supported by every browser/PWA host.
    }
};

const changeBadgeCount = async (delta) => {
    try {
        const nextCount = await withBadgeStore('readwrite', (store) => new Promise((resolve, reject) => {
            const readRequest = store.get(BADGE_KEY);
            readRequest.onerror = () => reject(readRequest.error);
            readRequest.onsuccess = () => {
                const count = Math.max(0, Number(readRequest.result) || 0) + delta;
                const writeRequest = store.put(count, BADGE_KEY);
                writeRequest.onerror = () => reject(writeRequest.error);
                writeRequest.onsuccess = () => resolve(count);
            };
        }));
        await setApplicationBadge(nextCount);
        return nextCount;
    } catch (_) {
        return 0;
    }
};

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('push', (event) => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch (_) { data = { body: event.data?.text?.() || '' }; }
    const notificationTitle = data.title || 'إشعار جديد من ميلانو';
    const notificationBody = data.body || 'وصل طلب جديد إلى لوحة التحكم.';
    // Keep the app attribution above the content, as in the previous notification layout.
    event.waitUntil((async () => {
        await changeBadgeCount(1);
        await self.registration.showNotification('\u200B', {
            body: `${notificationTitle}\n${notificationBody}`,
            icon: data.icon || '/admin-icon-192.png',
            badge: data.badge || '/admin-icon-192.png',
            tag: data.tag || `milano-${data.orderId || data.productId || data.messageId || Date.now()}`,
            renotify: true,
            silent: false,
            vibrate: [180, 80, 180],
            data: {
                url: data.url || '/milano-dashboard-vault-77',
                orderId: data.orderId || '',
                productId: data.productId || '',
                quantity: data.quantity ?? '',
                stockStatus: data.stockStatus || '',
                messageId: data.messageId || ''
            }
        });
    })());
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = new URL(event.notification.data?.url || '/milano-dashboard-vault-77', self.location.origin).href;
    event.waitUntil((async () => {
        await changeBadgeCount(-1);
        const clientList = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        const openClient = clientList.find((client) => 'focus' in client);
        if (openClient) {
            await openClient.navigate(targetUrl);
            return openClient.focus();
        }
        return clients.openWindow(targetUrl);
    })());
});

const isHttpGet = (request) => request.method === 'GET'
    && (request.url.startsWith('http://') || request.url.startsWith('https://'));

const isApplicationCode = (request, url) => request.destination === 'document'
    || request.destination === 'script'
    || request.destination === 'style'
    || request.destination === 'worker'
    || /\/assets\/.*\.(?:js|mjs|css)(?:$|\?)/i.test(url.pathname);

const networkFirst = async (request) => {
    try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response?.ok && new URL(request.url).origin === self.location.origin) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }
        return response;
    } catch {
        const cached = await caches.match(request);
        return cached || new Response('', { status: 503, statusText: 'Offline' });
    }
};

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (!isHttpGet(request)) return;

    const url = new URL(request.url);
    const isRemoteData = /firestore\.googleapis\.com|firebase|cloudinary\.com/i.test(url.hostname);
    const isBranding = request.destination === 'manifest' || /manifest\.json|icon-\d+|favicon|admin-icon/i.test(url.pathname);

    // Never serve an outdated Vite chunk, page, manifest, or Firebase response after deployment.
    if (isApplicationCode(request, url) || isRemoteData || isBranding) {
        event.respondWith(networkFirst(request));
        return;
    }

    // Local images/fonts can still open instantly on repeat visits and fall back to the network on first visit.
    if (url.origin === self.location.origin) {
        event.respondWith(
            caches.match(request).then((cached) => cached || fetch(request).then(async (response) => {
                if (response?.ok) {
                    const cache = await caches.open(CACHE_NAME);
                    await cache.put(request, response.clone());
                }
                return response;
            }).catch(() => new Response('', { status: 503, statusText: 'Offline' })))
        );
        return;
    }

    event.respondWith(networkFirst(request));
});
