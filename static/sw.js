// Offline service worker for ffmpegwasm.lucasgelfond.online.
// Caches the app shell (preserving COOP/COEP headers) and caches loaded
// /core/* wasm/js binaries so returning visits work completely offline.
const SHELL_CACHE = 'ffmpegwasm-shell-v1';
const CORE_CACHE = 'ffmpegwasm-core-v1';
const PRECACHE_URLS = ['/', '/favicon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
	self.skipWaiting();
	event.waitUntil(
		caches.open(SHELL_CACHE).then((cache) =>
			Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)))
		)
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(
				keys
					.filter((k) => k !== SHELL_CACHE && k !== CORE_CACHE)
					.map((k) => caches.delete(k))
			);
			await self.clients.claim();
		})()
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	// Immutable wasm/js cores: cache-first so offline loads work with zero re-download
	if (url.pathname.startsWith('/core/')) {
		event.respondWith(
			caches.open(CORE_CACHE).then(async (cache) => {
				const hit = await cache.match(request);
				if (hit) return hit;
				const res = await fetch(request);
				if (res.ok && res.status === 200) {
					cache.put(request, res.clone());
				}
				return res;
			})
		);
		return;
	}

	// Immutable hashed app chunks: cache-first
	if (url.pathname.startsWith('/_app/immutable/')) {
		event.respondWith(
			caches.open(SHELL_CACHE).then(async (cache) => {
				const hit = await cache.match(request);
				if (hit) return hit;
				const res = await fetch(request);
				if (res.ok) cache.put(request, res.clone());
				return res;
			})
		);
		return;
	}

	// HTML navigations: network-first, fall back to cached '/' when offline
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request)
				.then((res) => {
					if (res.ok) {
						caches.open(SHELL_CACHE).then((c) => c.put('/', res.clone()));
					}
					return res;
				})
				.catch(async () => (await caches.match('/')) || Response.error())
		);
		return;
	}

	// Other same-origin static assets: stale-while-revalidate
	event.respondWith(
		caches.open(SHELL_CACHE).then(async (cache) => {
			const hit = await cache.match(request);
			const network = fetch(request)
				.then((res) => {
					if (res.ok) cache.put(request, res.clone());
					return res;
				})
				.catch(() => hit);
			return hit || network;
		})
	);
});
