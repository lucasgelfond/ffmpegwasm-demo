<script lang="ts">
	import { onMount } from 'svelte';
	import { Tabs, Collapsible } from 'bits-ui';
	import { ChevronDown, ChevronRight, Copy, Check, Upload, Download, X } from '@lucide/svelte';
	import type { FFmpeg } from '@ffmpeg/ffmpeg';
	import {
		CORE_META,
		FORMATS,
		AUDIO_ONLY_FORMATS,
		IMAGE_FORMATS,
		buildCommandArgs,
		coreAvailable,
		createLoadedFFmpeg,
		detectBestCore,
		formatBytes,
		formatTime,
		mimeForFile,
		outputNameFor,
		parseProbeJSON,
		quoteArg,
		tokenizeArgs,
		type ConvertOptions,
		type CoreKind,
		type MediaInfo,
		type Mode
	} from '$lib/ffmpeg';

	interface Job {
		id: number;
		inputName: string;
		outputName: string;
		inputSize: number;
		outputSize?: number;
		progress: number;
		speed?: string;
		elapsedSec?: number;
		status: 'running' | 'done' | 'cancelled' | 'error';
		error?: string;
		url?: string;
		controller?: AbortController;
	}

	let coreKind = $state<CoreKind>('st');
	let ffmpeg = $state<FFmpeg | null>(null);
	let loadedCore = $state<CoreKind | null>(null);
	let loadingCore = $state(false);
	let coreError = $state('');

	let file = $state<File | null>(null);
	let media = $state<MediaInfo | null>(null);
	let dragging = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	let opts = $state<ConvertOptions>({
		mode: 'convert',
		format: 'mp4',
		videoCodec: 'libx264',
		crf: 23,
		resolution: 'original',
		audio: 'aac · 192k',
		fps: 'original',
		trimStart: 0,
		trimEnd: 0,
		trimCopy: true,
		gifWidth: 480,
		gifFps: 12,
		gifPalette: true,
		targetMb: 8
	});

	let cmdOpen = $state(true);
	let rawOverride = $state<string | null>(null);
	let copied = $state(false);

	let jobs = $state<Job[]>([]);
	let nextJobId = 1;
	let logs = $state<Array<{ type: 'stdout' | 'stderr'; message: string }>>([]);
	let activeJob = $derived(jobs.find((j) => j.status === 'running') ?? null);
	let logEl = $state<HTMLDivElement | null>(null);

	let memLabel = $state('');

	const outName = $derived(file ? outputNameFor(file.name, opts) : 'out.mp4');
	const generatedArgs = $derived(
		buildCommandArgs(file?.name ?? 'input.mp4', outName, opts, media?.duration ?? 0)
	);
	const generatedCmd = $derived(`ffmpeg ${generatedArgs.map(quoteArg).join(' ')}`);
	const displayedCmd = $derived(rawOverride ?? generatedCmd);

	const showVideoOptions = $derived(
		opts.mode === 'convert' && !AUDIO_ONLY_FORMATS.has(opts.format) && !IMAGE_FORMATS.has(opts.format)
	);

	onMount(() => {
		coreKind = detectBestCore();
		const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
		if (mem) {
			const id = setInterval(() => {
				memLabel = `${Math.round(mem.usedJSHeapSize / (1024 * 1024))} MB / 4 GB`;
			}, 1500);
			return () => clearInterval(id);
		}
	});

	function updateJob(id: number, patch: Partial<Job>) {
		jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
	}

	function pushLog(type: 'stdout' | 'stderr', message: string) {
		logs = [...logs.slice(-149), { type, message }];
		const speedMatch = message.match(/speed=\s*([\d.]+x)/);
		if (speedMatch && activeJob) {
			updateJob(activeJob.id, { speed: speedMatch[1] });
		}
		queueMicrotask(() => {
			if (logEl) logEl.scrollTop = logEl.scrollHeight;
		});
	}

	async function ensureCore(kind = coreKind): Promise<FFmpeg> {
		if (ffmpeg && loadedCore === kind) return ffmpeg;
		const avail = coreAvailable(kind);
		if (!avail.ok) throw new Error(avail.reason);
		loadingCore = true;
		coreError = '';
		try {
			ffmpeg?.terminate();
			ffmpeg = null;
			loadedCore = null;
			const inst = await createLoadedFFmpeg(
				kind,
				(t, m) => pushLog(t, m),
				(p) => {
					const job = jobs.find((j) => j.status === 'running');
					if (job) updateJob(job.id, { progress: Math.max(0, Math.min(1, p)) });
				}
			);
			ffmpeg = inst;
			loadedCore = kind;
			return inst;
		} catch (e) {
			coreError = e instanceof Error ? e.message : String(e);
			throw e;
		} finally {
			loadingCore = false;
		}
	}

	async function selectCore(kind: CoreKind) {
		if (!coreAvailable(kind).ok || loadingCore) return;
		coreKind = kind;
		if (loadedCore && loadedCore !== kind) {
			ffmpeg?.terminate();
			ffmpeg = null;
			loadedCore = null;
		}
	}

	async function handleFile(f: File | null | undefined) {
		if (!f) return;
		file = f;
		rawOverride = null;
		media = { name: f.name, size: f.size, duration: 0 };
		opts.trimStart = 0;
		opts.trimEnd = 0;
		try {
			const inst = await ensureCore();
			const bytes = new Uint8Array(await f.arrayBuffer());
			await inst.writeFile(f.name, bytes);
			const probeOut = '__probe.json';
			const ret = await inst.ffprobe([
				'-v',
				'error',
				'-print_format',
				'json',
				'-show_format',
				'-show_streams',
				f.name,
				'-o',
				probeOut
			]);
			if (ret === 0) {
				const raw = await inst.readFile(probeOut, 'utf8');
				if (typeof raw === 'string') {
					media = parseProbeJSON(raw, f);
					opts.trimEnd = Math.round(media.duration * 10) / 10;
				}
			}
			await inst.deleteFile(probeOut).catch(() => {});
		} catch (e) {
			pushLog('stderr', e instanceof Error ? e.message : String(e));
		}
	}

	function clearFile() {
		file = null;
		media = null;
		rawOverride = null;
		opts.trimStart = 0;
		opts.trimEnd = 0;
	}

	function onDrop(e: DragEvent) {
		e.preventDefault();
		dragging = false;
		handleFile(e.dataTransfer?.files?.[0]);
	}

	async function copyCmd() {
		await navigator.clipboard.writeText(displayedCmd);
		copied = true;
		setTimeout(() => (copied = false), 1200);
	}

	async function convert() {
		if (!file || activeJob) return;
		const args = rawOverride ? tokenizeArgs(rawOverride) : generatedArgs;
		const targetOut = args.at(-1) || outName;
		const controller = new AbortController();
		const id = nextJobId++;
		const job: Job = {
			id,
			inputName: file.name,
			outputName: targetOut,
			inputSize: file.size,
			progress: 0,
			status: 'running',
			controller
		};
		jobs = [job, ...jobs];
		const t0 = performance.now();

		try {
			const inst = await ensureCore();
			const bytes = new Uint8Array(await file.arrayBuffer());
			await inst.writeFile(file.name, bytes);
			const ret = await inst.exec(args, -1, { signal: controller.signal });
			if (ret !== 0) throw new Error(`ffmpeg exited with code ${ret}`);
			const out = await inst.readFile(targetOut);
			const blob = new Blob([out as Uint8Array<ArrayBuffer>], { type: mimeForFile(targetOut) });
			updateJob(id, {
				outputSize: blob.size,
				progress: 1,
				elapsedSec: (performance.now() - t0) / 1000,
				url: URL.createObjectURL(blob),
				status: 'done'
			});
			await inst.deleteFile(targetOut).catch(() => {});
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			const cancelled = controller.signal.aborted || msg.includes('AbortError');
			updateJob(id, {
				status: cancelled ? 'cancelled' : 'error',
				error: cancelled ? undefined : msg,
				elapsedSec: (performance.now() - t0) / 1000
			});
		}
	}

	function cancelJob(job: Job) {
		job.controller?.abort();
	}

	function resetToMode(m: string) {
		opts.mode = m as Mode;
		rawOverride = null;
		if (m === 'audio' && !AUDIO_ONLY_FORMATS.has(opts.format)) opts.format = 'mp3';
		if (m === 'gif') opts.format = 'gif';
		if (m === 'convert' && (opts.format === 'gif' || AUDIO_ONLY_FORMATS.has(opts.format))) {
			opts.format = 'mp4';
		}
	}

	const duration = $derived(media?.duration ?? 0);
	const trimLeftPct = $derived(duration > 0 ? (opts.trimStart / duration) * 100 : 0);
	const trimRightPct = $derived(duration > 0 ? (opts.trimEnd / duration) * 100 : 100);
	const cores: CoreKind[] = ['st', 'jspi', 'mt'];
	const activeCoreMeta = $derived(CORE_META[coreKind]);
</script>

<div class="mx-auto flex min-h-screen max-w-[1080px] flex-col px-4 py-5">
	<!-- Header -->
	<header class="panel mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
		<div class="flex items-center gap-2.5">
			<span class="text-[13px] font-semibold tracking-tight text-zinc-50">ffmpegwasm.lucasgelfond.online</span>
			<span class="pill">0.13 · local</span>
		</div>
		<div class="flex items-center gap-3">
			<div class="flex items-center rounded border border-zinc-800 bg-zinc-900 p-0.5" role="group" aria-label="Core selector">
				{#each cores as kind}
					{@const avail = coreAvailable(kind)}
					<button
						type="button"
						disabled={!avail.ok || loadingCore}
						title={avail.ok ? `${CORE_META[kind].pkg} (${CORE_META[kind].sizeLabel})` : avail.reason}
						onclick={() => selectCore(kind)}
						class="rounded-[2px] px-2.5 py-0.5 text-[10px] font-medium uppercase transition-colors {coreKind === kind
							? 'bg-zinc-100 text-zinc-950'
							: 'text-zinc-400 hover:text-zinc-100'} disabled:cursor-not-allowed disabled:opacity-30"
					>
						{kind}
					</button>
				{/each}
			</div>
			<span class="text-[11px] text-zinc-500">100% client-side</span>
		</div>
	</header>

	{#if coreError}
		<div class="mb-4 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-[11px] text-zinc-200">
			core load error: {coreError}
		</div>
	{/if}

	<!-- Main 2-column grid -->
	<main class="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
		<!-- Left column -->
		<div class="flex flex-col gap-4">
			<!-- Dropzone / File Card -->
			<section
				class="panel p-4 transition-colors {dragging ? 'border-zinc-200 bg-zinc-900' : ''}"
				aria-label="Input file"
				ondragover={(e) => {
					e.preventDefault();
					dragging = true;
				}}
				ondragleave={() => (dragging = false)}
				ondrop={onDrop}
			>
				<input
					bind:this={fileInput}
					type="file"
					class="hidden"
					onchange={(e) => handleFile((e.currentTarget as HTMLInputElement).files?.[0])}
				/>
				{#if !file}
					<button
						type="button"
						onclick={() => fileInput?.click()}
						class="flex w-full flex-col items-center justify-center gap-2 rounded border border-dashed border-zinc-800 py-8 text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100"
					>
						<Upload class="h-4 w-4" />
						<span class="text-[12px]">Drop video, audio, or image — or click to browse</span>
						<span class="text-[10px] text-zinc-500">Runs locally via WebAssembly. Nothing leaves your device.</span>
					</button>
				{:else}
					<div class="flex items-start justify-between gap-3">
						<div class="min-w-0">
							<div class="truncate text-[13px] font-medium text-zinc-100">{file.name}</div>
							<div class="mt-0.5 text-[11px] text-zinc-400">
								{[
									formatBytes(file.size),
									media?.duration ? formatTime(media.duration) : '',
									media?.width && media?.height ? `${media.width}×${media.height}` : '',
									media?.videoCodec && media?.audioCodec
										? `${media.videoCodec} / ${media.audioCodec}`
										: media?.videoCodec || media?.audioCodec || '',
									media?.fps ? `${media.fps} fps` : ''
								].filter(Boolean).join(' · ')}
							</div>
						</div>
						<div class="flex shrink-0 gap-1.5">
							<button type="button" class="btn-ghost" onclick={() => fileInput?.click()}>replace</button>
							<button type="button" class="btn-ghost" onclick={clearFile}>clear</button>
						</div>
					</div>

					<!-- Monochrome Trim Bar -->
					{#if duration > 0}
						<div class="mt-4">
							<div class="relative h-6 select-none">
								<div class="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded bg-zinc-800"></div>
								<div
									class="absolute top-1/2 h-[3px] -translate-y-1/2 rounded bg-zinc-100"
									style="left: {trimLeftPct}%; right: {100 - trimRightPct}%"
								></div>
								<input
									type="range"
									min="0"
									max={duration}
									step="0.1"
									bind:value={opts.trimStart}
									oninput={() => {
										if (opts.trimStart >= opts.trimEnd) opts.trimStart = Math.max(0, opts.trimEnd - 0.1);
										rawOverride = null;
									}}
									aria-label="Trim start"
									class="trim-range pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent"
								/>
								<input
									type="range"
									min="0"
									max={duration}
									step="0.1"
									bind:value={opts.trimEnd}
									oninput={() => {
										if (opts.trimEnd <= opts.trimStart) opts.trimEnd = Math.min(duration, opts.trimStart + 0.1);
										rawOverride = null;
									}}
									aria-label="Trim end"
									class="trim-range pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent"
								/>
							</div>
							<div class="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
								<label class="flex items-center gap-1.5">
									<span>in</span>
									<input
										type="number"
										min="0"
										max={opts.trimEnd || duration}
										step="0.1"
										bind:value={opts.trimStart}
										oninput={() => (rawOverride = null)}
										class="w-16 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none focus:border-zinc-500"
									/>
								</label>
								<span class="text-[10px] text-zinc-500">{formatTime(opts.trimStart)} → {formatTime(opts.trimEnd || duration)}</span>
								<label class="flex items-center gap-1.5">
									<span>out</span>
									<input
										type="number"
										min={opts.trimStart}
										max={duration}
										step="0.1"
										bind:value={opts.trimEnd}
										oninput={() => (rawOverride = null)}
										class="w-16 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none focus:border-zinc-500"
									/>
								</label>
							</div>
						</div>
					{/if}
				{/if}
			</section>

			<!-- Tabbed Converter Panel (shadcn-svelte / bits-ui) -->
			<section class="panel overflow-hidden">
				<Tabs.Root value={opts.mode} onValueChange={resetToMode}>
					<Tabs.List class="flex border-b border-zinc-800 px-2">
						{#each [['convert', 'Convert'], ['trim', 'Trim'], ['audio', 'Audio'], ['gif', 'GIF'], ['compress', 'Compress']] as [val, label]}
							<Tabs.Trigger
								value={val}
								class="border-b-2 px-3 py-2.5 text-[11px] font-medium transition-colors {opts.mode === val
									? 'border-zinc-100 text-zinc-50'
									: 'border-transparent text-zinc-500 hover:text-zinc-200'}"
							>
								{label}
							</Tabs.Trigger>
						{/each}
					</Tabs.List>

					<div class="space-y-4 p-4">
						<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
							{#if opts.mode === 'convert' || opts.mode === 'compress'}
								<div>
									<label class="field-label" for="fmt">Format</label>
									<select id="fmt" class="field" bind:value={opts.format} onchange={() => (rawOverride = null)}>
										{#each FORMATS as f}
											<option value={f}>{f}</option>
										{/each}
									</select>
								</div>
							{/if}

							{#if showVideoOptions || opts.mode === 'compress'}
								<div>
									<label class="field-label" for="vcodec">Video codec</label>
									<select id="vcodec" class="field" bind:value={opts.videoCodec} onchange={() => (rawOverride = null)}>
										<option value="libx264">libx264</option>
										<option value="libvpx-vp9">libvpx-vp9</option>
										<option value="libvpx">libvpx (vp8)</option>
										<option value="libtheora">libtheora</option>
										<option value="mpeg4">mpeg4</option>
										<option value="copy">copy (remux)</option>
									</select>
								</div>
							{/if}

							{#if opts.mode === 'convert' && showVideoOptions && opts.videoCodec !== 'copy'}
								<div>
									<label class="field-label" for="crf">Quality (CRF)</label>
									<div class="flex items-center gap-2.5 py-1.5">
										<input
											id="crf"
											type="range"
											min="14"
											max="40"
											step="1"
											bind:value={opts.crf}
											oninput={() => (rawOverride = null)}
											class="w-full"
										/>
										<span class="w-6 text-right text-[11px] text-zinc-200">{opts.crf}</span>
									</div>
								</div>
							{/if}

							{#if opts.mode === 'compress'}
								<div>
									<label class="field-label" for="target-mb">Target size (MB)</label>
									<input
										id="target-mb"
										type="number"
										min="0.5"
										step="0.5"
										class="field"
										bind:value={opts.targetMb}
										oninput={() => (rawOverride = null)}
									/>
								</div>
							{/if}

							{#if showVideoOptions || opts.mode === 'compress' || IMAGE_FORMATS.has(opts.format)}
								<div>
									<label class="field-label" for="res">Resolution</label>
									<select id="res" class="field" bind:value={opts.resolution} onchange={() => (rawOverride = null)}>
										<option value="original">original</option>
										<option value="1920x1080">1920×1080</option>
										<option value="1280x720">1280×720</option>
										<option value="854x480">854×480</option>
										<option value="640x360">640×360</option>
									</select>
								</div>
							{/if}

							{#if opts.mode === 'convert' || opts.mode === 'audio'}
								{#if !IMAGE_FORMATS.has(opts.format) && opts.format !== 'gif'}
									<div>
										<label class="field-label" for="audio">Audio</label>
										<select id="audio" class="field" bind:value={opts.audio} onchange={() => (rawOverride = null)}>
											<option value="aac · 192k">aac · 192k</option>
											<option value="aac · 128k">aac · 128k</option>
											<option value="aac · 96k">aac · 96k</option>
											<option value="libmp3lame · 192k">mp3 · 192k</option>
											<option value="libopus · 128k">opus · 128k</option>
											<option value="copy">copy</option>
											{#if opts.mode === 'convert'}
												<option value="none">none (strip)</option>
											{/if}
										</select>
									</div>
								{/if}
							{/if}

							{#if opts.mode === 'audio'}
								<div>
									<label class="field-label" for="afmt">Audio format</label>
									<select id="afmt" class="field" bind:value={opts.format} onchange={() => (rawOverride = null)}>
										{#each ['mp3', 'wav', 'flac', 'ogg', 'opus'] as f}
											<option value={f}>{f}</option>
										{/each}
									</select>
								</div>
							{/if}

							{#if showVideoOptions}
								<div>
									<label class="field-label" for="fps">FPS</label>
									<select id="fps" class="field" bind:value={opts.fps} onchange={() => (rawOverride = null)}>
										<option value="original">original</option>
										<option value="60">60</option>
										<option value="30">30</option>
										<option value="24">24</option>
										<option value="15">15</option>
									</select>
								</div>
							{/if}

							{#if opts.mode === 'trim'}
								<div class="sm:col-span-2">
									<label class="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
										<input type="checkbox" bind:checked={opts.trimCopy} onchange={() => (rawOverride = null)} />
										<span>Stream copy (<code>-c copy</code>, instant & lossless, cuts on keyframes)</span>
									</label>
								</div>
							{/if}

							{#if opts.mode === 'gif'}
								<div>
									<label class="field-label" for="gif-w">Width (px)</label>
									<input id="gif-w" type="number" min="120" max="1280" step="40" class="field" bind:value={opts.gifWidth} onchange={() => (rawOverride = null)} />
								</div>
								<div>
									<label class="field-label" for="gif-fps">GIF FPS</label>
									<input id="gif-fps" type="number" min="4" max="30" step="1" class="field" bind:value={opts.gifFps} onchange={() => (rawOverride = null)} />
								</div>
								<div class="sm:col-span-2">
									<label class="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
										<input type="checkbox" bind:checked={opts.gifPalette} onchange={() => (rawOverride = null)} />
										<span>Two-pass palettegen/paletteuse (sharper colors)</span>
									</label>
								</div>
							{/if}
						</div>

						<!-- Collapsible raw ffmpeg command -->
						<Collapsible.Root bind:open={cmdOpen}>
							<Collapsible.Trigger class="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100">
								{#if cmdOpen}
									<ChevronDown class="h-3.5 w-3.5" />
								{:else}
									<ChevronRight class="h-3.5 w-3.5" />
								{/if}
								<span>raw ffmpeg command</span>
								{#if rawOverride !== null}
									<span class="pill ml-1">edited</span>
								{/if}
							</Collapsible.Trigger>
							<Collapsible.Content class="mt-2">
								<textarea
									rows="2"
									value={displayedCmd}
									oninput={(e) => (rawOverride = (e.currentTarget as HTMLTextAreaElement).value)}
									class="field resize-y text-[11px] leading-relaxed text-zinc-200"
									spellcheck="false"
								></textarea>
								{#if rawOverride !== null}
									<button type="button" class="mt-1 text-[10px] text-zinc-500 underline hover:text-zinc-200" onclick={() => (rawOverride = null)}>
										reset to generated command
									</button>
								{/if}
							</Collapsible.Content>
						</Collapsible.Root>

						<!-- Action row -->
						<div class="flex items-center gap-2">
							<button
								type="button"
								class="btn-primary flex-1"
								disabled={!file || !!activeJob || loadingCore}
								onclick={convert}
							>
								{#if loadingCore}
									Loading {coreKind} core…
								{:else if activeJob}
									Converting… {Math.round(activeJob.progress * 100)}%
								{:else}
									Convert to {outName}
								{/if}
							</button>
							<button type="button" class="btn py-2" onclick={copyCmd}>
								{#if copied}
									<Check class="h-3.5 w-3.5" />
									<span>Copied</span>
								{:else}
									<Copy class="h-3.5 w-3.5" />
									<span>Copy cmd</span>
								{/if}
							</button>
						</div>
					</div>
				</Tabs.Root>
			</section>
		</div>

		<!-- Right column: Jobs + stderr -->
		<div class="flex flex-col gap-4">
			<section class="panel flex flex-col">
				<div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
					<span class="text-[12px] font-medium text-zinc-100">Jobs</span>
					<span class="text-[11px] text-zinc-500">({jobs.length})</span>
				</div>
				<div class="divide-y divide-zinc-800/80">
					{#if jobs.length === 0}
						<div class="px-4 py-6 text-center text-[11px] text-zinc-500">No jobs yet.</div>
					{:else}
						{#each jobs as job (job.id)}
							<div class="px-4 py-3">
								<div class="flex items-start justify-between gap-2">
									<div class="min-w-0">
										<div class="truncate text-[11px] text-zinc-100">{job.inputName} → {job.outputName}</div>
										<div class="mt-0.5 text-[10px] text-zinc-400">
											{#if job.status === 'running'}
												{Math.round(job.progress * 100)}%{#if job.speed} · {job.speed}{/if}
											{:else if job.status === 'done'}
												{formatBytes(job.inputSize)} → {formatBytes(job.outputSize ?? 0)} · {job.elapsedSec?.toFixed(1)}s
											{:else if job.status === 'cancelled'}
												cancelled · {job.elapsedSec?.toFixed(1)}s
											{:else}
												error: {job.error}
											{/if}
										</div>
									</div>
									{#if job.status === 'running'}
										<button type="button" class="btn-ghost shrink-0" onclick={() => cancelJob(job)}>
											<X class="h-3 w-3" />
											<span>cancel</span>
										</button>
									{:else if job.status === 'done' && job.url}
										<a class="btn-ghost shrink-0" href={job.url} download={job.outputName}>
											<Download class="h-3 w-3" />
											<span>download</span>
										</a>
									{/if}
								</div>
								{#if job.status === 'running'}
									<div class="mt-2 h-[3px] w-full overflow-hidden rounded bg-zinc-800">
										<div
											class="h-full bg-zinc-100 transition-[width] duration-150 ease-(--ease-out)"
											style="width: {Math.max(2, Math.round(job.progress * 100))}%"
										></div>
									</div>
								{/if}
							</div>
						{/each}
					{/if}
				</div>
			</section>

			<section class="panel flex min-h-[240px] flex-1 flex-col">
				<div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
					<span class="text-[11px] text-zinc-400">stderr</span>
					{#if logs.length > 0}
						<button type="button" class="text-[10px] text-zinc-500 hover:text-zinc-200" onclick={() => (logs = [])}>
							clear
						</button>
					{/if}
				</div>
				<div bind:this={logEl} class="max-h-[340px] flex-1 overflow-y-auto px-4 py-2.5 text-[10px] leading-relaxed text-zinc-400">
					{#if logs.length === 0}
						<span class="text-zinc-600">waiting for command…</span>
					{:else}
						{#each logs as line, i (i)}
							<div class="break-all {line.type === 'stdout' ? 'text-zinc-200' : 'text-zinc-400'}">{line.message}</div>
						{/each}
					{/if}
				</div>
			</section>
		</div>
	</main>

	<!-- Footer -->
	<footer class="panel mt-4 px-4 py-2 text-[10px] text-zinc-500">
		{[
			`core: ${activeCoreMeta.file} (${activeCoreMeta.sizeLabel})`,
			coreKind === 'mt' ? 'multi-threaded' : 'single-threaded',
			memLabel ? `mem: ${memLabel}` : '',
			'zero uploads'
		].filter(Boolean).join(' · ')}
	</footer>
</div>
