# ffmpegwasm-demo

Minimal, monochrome, 100% local media converter powered by `ffmpeg.wasm` 0.13, live at **https://ffmpegwasm.lucasgelfond.online**.

## Stack
- **SvelteKit (Svelte 5)** + **bits-ui** (shadcn-svelte primitives) + **Tailwind v4**
- **IBM Plex Mono**, pure black-and-white palette
- **Cloudflare Workers static assets** (`wrangler.toml`) with COOP/COEP headers (`static/_headers`) so `@ffmpeg/core-mt` works

## Core Hosting Note
The compiled `ffmpeg-core*.wasm` binaries are 27–33 MB (above Cloudflare Workers static assets' 25 MiB per-file limit).
- **Local dev:** place the ESM builds under `static/core/st/` and `static/core/mt/` (gitignored).
- **Production:** set `PUBLIC_CORE_BASE_URL` to your R2 bucket (or let it default to jsDelivr once `@ffmpeg/core@0.13.0` is published).

## Development
```bash
pnpm install
pnpm dev
pnpm check
pnpm build
pnpm deploy
```
