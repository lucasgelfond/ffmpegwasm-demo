/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { build, files, version } from '$service-worker';

const SHELL_CACHE = `ffmpegwasm-shell-${version}`;
const CORE_CACHE = 'ffmpegwasm-core-v1';
const ASSETS = ['/', ...build, ...files.filter((f) => !f.startsWith('/core/'))];

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
	sw.skipWaiting();
	event.waitUntil(
		caches.open(SHELL_CACHE).then((cache) => cache.addAll(ASSETS))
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

	// Immutable /core/* wasm/js binaries: cache-first across app versions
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

	// App shell & precached static files: cache-first
	if (ASSETS.includes(url.pathname)) {
		event.respondWith(
			caches.open(SHELL_CACHE).then(async (cache) => {
				const hit = await cache.match(url.pathname);
				if (hit) return hit;
				const res = await fetch(request);
				if (res.ok) cache.put(url.pathname, res.clone());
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
					if (res.ok) {
						caches.open(SHELL_CACHE).then((c) => c.put('/', res.clone()));
					}
					return res;
				})
				.catch(async () => (await caches.match('/')) || Response.error())
		);
	}
});
