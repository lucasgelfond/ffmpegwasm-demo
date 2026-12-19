interface R2ObjectMetaLike {
	httpEtag?: string;
}

interface R2ObjectBodyLike extends R2ObjectMetaLike {
	body: ReadableStream;
}

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	CORES: {
		get(key: string): Promise<R2ObjectBodyLike | null>;
		head(key: string): Promise<R2ObjectMetaLike | null>;
	};
}

const ALLOWED_CORE_KEYS = new Set([
	'mt/ffmpeg-core.js',
	'mt/ffmpeg-core.wasm',
	'st/ffmpeg-core.js',
	'st/ffmpeg-core.wasm',
	'st/ffmpeg-core-jspi.js',
	'st/ffmpeg-core-jspi.wasm'
]);

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		let url: URL;
		try {
			url = new URL(request.url);
		} catch {
			return new Response('Bad request', { status: 400 });
		}
		if (url.pathname.startsWith('/core/')) {
			if (request.method !== 'GET' && request.method !== 'HEAD') {
				return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
			}
			const key = url.pathname.slice('/core/'.length);
			if (!ALLOWED_CORE_KEYS.has(key)) {
				return new Response('Not found', { status: 404 });
			}
			try {
				const obj =
					request.method === 'HEAD' ? await env.CORES.head(key) : await env.CORES.get(key);
				if (!obj) {
					return new Response('Core asset not found', { status: 404 });
				}
				const headers = new Headers();
				headers.set(
					'Content-Type',
					key.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8'
				);
				headers.set('X-Content-Type-Options', 'nosniff');
				headers.set('Cache-Control', 'public, max-age=31536000, immutable');
				headers.set('Cross-Origin-Resource-Policy', 'same-origin');
				headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
				if (obj.httpEtag) headers.set('ETag', obj.httpEtag);
				return new Response(
					request.method === 'HEAD' ? null : (obj as R2ObjectBodyLike).body,
					{ status: 200, headers }
				);
			} catch {
				return new Response('Upstream storage error', { status: 502 });
			}
		}
		return env.ASSETS.fetch(request);
	}
};
