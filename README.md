# ffmpegwasm-demo

Minimal, monochrome, 100% local media converter powered by `ffmpeg.wasm` 0.13, live at **https://ffmpegwasm.lucasgelfond.online**.

## Features
- **Single adaptive panel:** no tabs — controls adapt to uploaded media type (video, audio, image) and chosen output format, with **Codec** last, inline **CRF | MB** quality toggle (plus image quality `%`), **est. output size**, **editable output filename**, and hover-to-inspect **`Copy cmd`**.
- **Scale presets + custom scalars:** Resolution and FPS lead with percentage scales (`original`, `75%`, `50%`, `25%` computed from `ffprobe`), common presets, and `Custom…` inline inputs.
- **Full-page dropzone → media viewer:** animates into `<video>`, `<audio>`, or `<img>` preview using View Transitions + GPU-only `transform`/`opacity` (respects `prefers-reduced-motion`). Includes a dual-handle **`time | frame`** trim bar that seeks the player live.
- **OPFS persistence & visual queue:** inputs and completed job outputs auto-save in OPFS with live thumbnails in both **Jobs** (click to blow up output in the viewer) and **Storage** (load as input, delete, `evict all`).
- **Agent / WebMCP API:** registers 9 tools via WebMCP (`navigator.modelContext.registerTool`) when supported and exposes `window.__ffmpegwasm` (`getState`, `listFiles`, `loadFile`, `deleteFile`, `clearStorage`, `probe`, `convert`, `exec`, `cancelJob`, `previewJob`).

## Stack
- **SvelteKit (Svelte 5)** + **bits-ui** (shadcn-svelte `Select` primitives) + **Tailwind v4**
- **IBM Plex Mono**, pure black-and-white palette
- **Cloudflare Workers static assets** (`wrangler.toml`) with COOP/COEP headers (`static/_headers`) so `@ffmpeg/core-mt` works

## Core Hosting Note
The compiled `ffmpeg-core*.wasm` binaries are 27–33 MB (above Cloudflare Workers static assets' 25 MiB per-file limit).
- **Local dev:** place the ESM builds under `static/core/st/` and `static/core/mt/` (gitignored).
- **Production:** [src/worker.ts](src/worker.ts) serves `/core/*` same-origin directly from the `ffmpegwasm-cores` R2 bucket (with `Cross-Origin-Resource-Policy: same-origin` and immutable caching), so everything works seamlessly under COOP/COEP. Override with `PUBLIC_CORE_BASE_URL` if hosting elsewhere.

## Reproducible Prelinger GIF Demo
```bash
node scripts/repro-prelinger-gif.mjs
```
Downloads the public-domain Prelinger Archives clip (`lstrike`), rotates 10°, crops square (`1:1`), converts to a 10 fps half-resolution GIF in-browser via Playwright, and opens the result modal.

## Formal Verification & Property Tests
- **[specs/FFmpegWorker.tla](specs/FFmpegWorker.tla)** (`FFmpegWorker.cfg`): models `ffmpeg.wasm`'s TypeScript client/worker RPC queue (`load`, `exec`, `AbortSignal`, `terminate`/crash). TLC verified **547 states / 156 distinct states** (`depth 11`, 0 errors) for `TypeOK`, `MutualExclusion`, `NoDoubleSettle`, `PostTerminateClean`, and temporal liveness `EventualSettlement`.
- **[specs/DemoState.tla](specs/DemoState.tla)** (`DemoState.cfg`): models the `ffmpegwasm-demo` UI, format compatibility, filter/copy exclusion, job concurrency, and OPFS state machine. TLC verified **3,469 states / 310 distinct states** (`depth 8`, 0 errors) for `FormatMatchesInput`, `NoCopyWithFilter`, `AtMostOneActiveJob`, and `ValidModal`.
- **[scripts/property-tests.mjs](scripts/property-tests.mjs)**: runs 2,000 randomized property trials + 500 `uniqueFileName` collision checks + 500 `formatTime`/`parseTime` round-trips directly against `src/lib/ffmpeg.ts` and `src/lib/opfs.ts`.

```bash
node scripts/property-tests.mjs
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers auto -config specs/FFmpegWorker.cfg specs/FFmpegWorker.tla
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers auto -config specs/DemoState.cfg specs/DemoState.tla
```

## Development
```bash
pnpm install
pnpm dev
pnpm check
pnpm build
pnpm deploy
```
