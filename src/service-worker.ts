/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { build, files, version } from '$service-worker';

const SHELL_CACHE = `ffmpegwasm-shell-${version}`;
const CORE_CACHE = 'ffmpegwasm-core-v1';
const ASSETS = [...build, ...files.filter((f) => !f.startsWith('/core/') && f !== '/og-preview.gif')];

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(SHELL_CACHE)
			.then((cache) => cache.addAll(['/', ...ASSETS]))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key !== SHELL_CACHE && key !== CORE_CACHE) {
					await caches.delete(key);
				}
			}
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== sw.location.origin) return;

	// Immutable /core/* wasm/js binaries: cache-first by pathname across app versions
	if (url.pathname.startsWith('/core/')) {
		event.respondWith(
			caches.open(CORE_CACHE).then(async (cache) => {
				const hit = await cache.match(url.pathname);
				if (hit) return hit;
				const res = await fetch(url.pathname);
				const ct = res.headers.get('content-type') ?? '';
				const validType = url.pathname.endsWith('.wasm')
					? ct.includes('application/wasm')
					: ct.includes('javascript');
				if (res.ok && res.status === 200 && validType) {
					event.waitUntil(cache.put(url.pathname, res.clone()).catch(() => {}));
				}
				return res;
			})
		);
		return;
	}

	// App shell & precached static files: cache-first
	if (ASSETS.includes(url.pathname)) {
		event.respondWith(
			caches.open(SHELL_CACHE).then(async (cache) => {
				const hit = await cache.match(url.pathname);
				if (hit) return hit;
				const res = await fetch(request);
				if (res.ok) event.waitUntil(cache.put(url.pathname, res.clone()).catch(() => {}));
				return res;
			})
		);
		return;
	}

	// Navigations: network-first, fall back to cached '/' offline
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request)
				.then((res) => {
					if (res.ok && url.pathname === '/') {
						event.waitUntil(
							caches.open(SHELL_CACHE).then((c) => c.put('/', res.clone())).catch(() => {})
						);
					}
					return res;
				})
				.catch(async () => (await caches.match('/')) || Response.error())
		);
	}
});
