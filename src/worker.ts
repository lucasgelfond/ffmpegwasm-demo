interface R2ObjectBodyLike {
	body: ReadableStream;
	httpEtag?: string;
	writeHttpMetadata?(headers: Headers): void;
}

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	CORES: { get(key: string): Promise<R2ObjectBodyLike | null> };
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname.startsWith('/core/')) {
			const key = url.pathname.slice('/core/'.length);
			if (!key || key.includes('..')) {
				return new Response('Not found', { status: 404 });
			}
			const obj = await env.CORES.get(key);
			if (!obj) {
				return new Response('Core asset not found', { status: 404 });
			}
			const headers = new Headers();
			obj.writeHttpMetadata?.(headers);
			if (key.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
			else if (key.endsWith('.js')) headers.set('Content-Type', 'text/javascript; charset=utf-8');
			headers.set('Cache-Control', 'public, max-age=31536000, immutable');
			headers.set('Cross-Origin-Resource-Policy', 'same-origin');
			headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
			if (obj.httpEtag) headers.set('ETag', obj.httpEtag);
			return new Response(obj.body, { status: 200, headers });
		}
		return env.ASSETS.fetch(request);
	}
};
