<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { Copy, Check, Upload, Download, X, Trash2, ChevronDown, ChevronRight, ArrowLeft, Volume2 } from '@lucide/svelte';
	import type { FFmpeg } from '@ffmpeg/ffmpeg';
	import MonoSelect, { type SelectOption } from '$lib/MonoSelect.svelte';
	import {
		CORE_META,
		VIDEO_OUTPUT_FORMATS,
		AUDIO_ONLY_FORMATS,
		IMAGE_FORMATS,
		LOSSLESS_AUDIO_FORMATS,
		audioOptionsForFormat,
		buildCommandArgs,
		coreAvailable,
		createLoadedFFmpeg,
		defaultVideoCodec,
		detectBestCore,
		detectInputKind,
		estimateOutputBytes,
		formatBytes,
		formatTime,
		formatsForInput,
		mimeForFile,
		parseProbeJSON,
		parseTime,
		quoteArg,
		resolveFps,
		resolveResolution,
		type ConvertOptions,
		type CoreKind,
		type MediaInfo
	} from '$lib/ffmpeg';
	import {
		clearOpfs,
		deleteFromOpfs,
		listOpfs,
		readFromOpfs,
		saveToOpfs,
		type StorageStats
	} from '$lib/opfs';
	import { installAgentAPI, type AgentJobSummary } from '$lib/agent';

	interface Job extends AgentJobSummary {
		url?: string;
		blob?: Blob;
		controller?: AbortController;
	}

	let coreKind = $state<CoreKind>('st');
	let ffmpeg = $state<FFmpeg | null>(null);
	let loadedCore = $state<CoreKind | null>(null);
	let loadingCore = $state(false);
	let coreError = $state('');

	let file = $state<File | null>(null);
	let inputUrl = $state<string | null>(null);
	let media = $state<MediaInfo | null>(null);
	let probing = $state(false);
	let dragging = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);
	let previewError = $state(false);

	let mediaEl = $state<HTMLMediaElement | null>(null);
	let previewJobId = $state<number | null>(null);

	let storage = $state<StorageStats>({ supported: false, files: [] });
	let opfsThumbUrls = $state<Record<string, string>>({});

	let opts = $state<ConvertOptions>({
		format: 'mp4',
		qualityMode: 'crf',
		crf: 23,
		imageQuality: 82,
		targetMb: 8,
		resolution: 'original',
		fps: 'original',
		audio: 'aac · 192k',
		videoCodec: 'auto',
		trimStart: 0,
		trimEnd: 0,
		gifWidth: 480,
		gifFps: 12,
		gifPalette: true
	});

	let customOutStem = $state<string | null>(null);
	let resMode = $state<'preset' | 'custom'>('preset');
	let customW = $state('');
	let customH = $state('');
	let fpsMode = $state<'preset' | 'custom'>('preset');
	let customFps = $state('');
	let copied = $state(false);
	let trimUnit = $state<'time' | 'frame'>('time');
	let logsOpen = $state(false);

	let jobs = $state<Job[]>([]);
	let nextJobId = 1;
	let logs = $state<Array<{ type: 'stdout' | 'stderr'; message: string }>>([]);
	let activeJob = $derived(jobs.find((j) => j.status === 'running') ?? null);
	let logEl = $state<HTMLDivElement | null>(null);

	let memLabel = $state('');

	const previewJob = $derived(
		previewJobId !== null ? jobs.find((j) => j.id === previewJobId && j.status === 'done' && j.url) ?? null : null
	);
	const viewerName = $derived(previewJob?.outputName ?? file?.name ?? '');
	const viewerUrl = $derived(previewJob?.url ?? inputUrl);
	const viewerKind = $derived.by<'video' | 'audio' | 'image'>(() => {
		const k = mediaKindFromName(viewerName);
		if (k !== 'video') return k;
		if (!previewJob && media?.audioCodec && !media.videoCodec) return 'audio';
		return 'video';
	});

	const hasWorkspace = $derived(Boolean(file || previewJob));

	const inputKind = $derived(detectInputKind(file, media));
	const availableFormats = $derived(formatsForInput(inputKind));
	const hasAudio = $derived(
		!media || (!media.audioCodec && !media.videoCodec) ? true : Boolean(media.audioCodec)
	);

	const outIsVideo = $derived(VIDEO_OUTPUT_FORMATS.has(opts.format));
	const outIsAudio = $derived(AUDIO_ONLY_FORMATS.has(opts.format));
	const outIsGif = $derived(opts.format === 'gif');
	const outIsImage = $derived(IMAGE_FORMATS.has(opts.format));
	const outIsLossyImage = $derived(opts.format === 'jpg' || opts.format === 'webp');
	const isStreamCopy = $derived(outIsVideo && opts.videoCodec === 'copy');

	const showQuality = $derived((outIsVideo && !isStreamCopy) || outIsLossyImage);
	const showResolution = $derived((outIsVideo && !isStreamCopy) || outIsImage);
	const showFps = $derived(outIsVideo && !isStreamCopy);
	const showAudio = $derived((outIsVideo && hasAudio) || (outIsAudio && !LOSSLESS_AUDIO_FORMATS.has(opts.format)));
	const showCodec = $derived(outIsVideo);
	const autoCodecLabel = $derived(`auto (${defaultVideoCodec(opts.format)})`);

	const formatOptions = $derived<SelectOption[]>(availableFormats.map((f) => ({ value: f, label: f })));
	const audioSelectOptions = $derived<SelectOption[]>(audioOptionsForFormat(opts.format));

	const originalResLabel = $derived(
		media?.width && media?.height ? `${media.width}×${media.height} (original)` : probing ? 'probing…' : 'original'
	);
	const originalFpsLabel = $derived(
		media?.fps ? `${media.fps} fps (original)` : probing ? 'probing…' : 'original'
	);
	function resScaleLabel(pct: number): string {
		const s = resolveResolution(`${pct}%`, media);
		return s?.height ? `${pct}% (${s.width}×${s.height})` : `${pct}%`;
	}
	function fpsScaleLabel(pct: number): string {
		const f = resolveFps(`${pct}%`, media);
		return f ? `${pct}% (${f} fps)` : `${pct}%`;
	}
	const resOptions = $derived<SelectOption[]>([
		{ value: 'original', label: originalResLabel, group: 'Scale' },
		{ value: '75%', label: resScaleLabel(75), group: 'Scale' },
		{ value: '50%', label: resScaleLabel(50), group: 'Scale' },
		{ value: '25%', label: resScaleLabel(25), group: 'Scale' },
		{ value: '1920x1080', label: '1920×1080', group: 'Presets' },
		{ value: '1280x720', label: '1280×720', group: 'Presets' },
		{ value: '854x480', label: '854×480', group: 'Presets' },
		{ value: '640x360', label: '640×360', group: 'Presets' },
		{ value: 'custom', label: 'Custom…', group: 'Other' }
	]);
	const fpsOptions = $derived<SelectOption[]>([
		{ value: 'original', label: originalFpsLabel, group: 'Scale' },
		{ value: '75%', label: fpsScaleLabel(75), group: 'Scale' },
		{ value: '50%', label: fpsScaleLabel(50), group: 'Scale' },
		{ value: '25%', label: fpsScaleLabel(25), group: 'Scale' },
		{ value: '60', label: '60 fps', group: 'Presets' },
		{ value: '30', label: '30 fps', group: 'Presets' },
		{ value: '24', label: '24 fps', group: 'Presets' },
		{ value: '15', label: '15 fps', group: 'Presets' },
		{ value: 'custom', label: 'Custom…', group: 'Other' }
	]);

	// Switch to inline custom scalar inputs when user selects "Custom…"
	$effect(() => {
		if (opts.resolution === 'custom') {
			resMode = 'custom';
			const w = media?.width ? String(media.width) : '1280';
			const h = media?.height ? String(media.height) : '';
			customW = w;
			customH = h;
			opts.resolution = h ? `${w}x${h}` : w;
		}
	});
	$effect(() => {
		if (opts.fps === 'custom') {
			fpsMode = 'custom';
			const f = media?.fps ? String(media.fps) : '30';
			customFps = f;
			opts.fps = f;
		}
	});

	function updateCustomRes() {
		const w = String(customW ?? '').replace(/\D/g, '');
		const h = String(customH ?? '').replace(/\D/g, '');
		if (w && h) opts.resolution = `${w}x${h}`;
		else if (w) opts.resolution = w;
		else opts.resolution = 'original';
	}
	function exitCustomRes() {
		resMode = 'preset';
		opts.resolution = 'original';
	}
	function updateCustomFps() {
		const v = String(customFps ?? '').trim();
		const n = Number(v);
		opts.fps = Number.isFinite(n) && n > 0 ? String(n) : 'original';
	}
	function exitCustomFps() {
		fpsMode = 'preset';
		opts.fps = 'original';
	}
	const codecOptions = $derived<SelectOption[]>([
		{ value: 'auto', label: autoCodecLabel },
		{ value: 'libx264', label: 'libx264' },
		{ value: 'libvpx-vp9', label: 'libvpx-vp9' },
		{ value: 'libvpx', label: 'libvpx (vp8)' },
		{ value: 'libtheora', label: 'libtheora' },
		{ value: 'mpeg4', label: 'mpeg4' },
		{ value: 'copy', label: 'copy (remux)' }
	]);

	// Keep audio preset valid when switching output format (e.g. mp4 -> webm/mp3/opus/ogg)
	$effect(() => {
		if (!showAudio) return;
		const list = audioSelectOptions;
		if (list.length && !list.some((o) => o.value === opts.audio)) {
			opts.audio = list[0].value;
		}
	});

	const defaultOutStem = $derived(
		file ? `${file.name.replace(/\.[^.]+$/, '') || 'out'}_out` : 'out'
	);
	const effectiveOutStem = $derived((customOutStem ?? defaultOutStem).trim() || defaultOutStem);
	const outName = $derived(`${effectiveOutStem}.${opts.format}`);
	const estimatedBytes = $derived(
		file ? estimateOutputBytes(file.size, media, opts, inputKind, hasAudio) : null
	);
	const generatedArgs = $derived(
		buildCommandArgs(file?.name ?? 'input.mp4', outName, opts, media?.duration ?? 0, inputKind, hasAudio, media)
	);
	const generatedCmd = $derived(`ffmpeg ${generatedArgs.map(quoteArg).join(' ')}`);

	function mediaKindFromName(name: string): 'video' | 'audio' | 'image' {
		const lower = name.toLowerCase();
		if (/\.(png|jpe?g|webp|gif|bmp|avif)$/.test(lower)) return 'image';
		if (/\.(mp3|wav|flac|ogg|opus|m4a|aac)$/.test(lower)) return 'audio';
		return 'video';
	}

	const duration = $derived(media?.duration ?? 0);
	const probedFps = $derived(media?.fps && media.fps > 0 ? media.fps : null);
	const activeTrimUnit = $derived<'time' | 'frame'>(trimUnit === 'frame' && probedFps ? 'frame' : 'time');
	const trimStep = $derived(activeTrimUnit === 'frame' && probedFps ? 1 / probedFps : 0.1);
	const trimLeftPct = $derived(duration > 0 ? (opts.trimStart / duration) * 100 : 0);
	const trimRightPct = $derived(duration > 0 ? (opts.trimEnd / duration) * 100 : 100);
	const totalFrames = $derived(probedFps ? Math.round(duration * probedFps) : null);
	const trimRangeLabel = $derived(
		activeTrimUnit === 'frame' && probedFps
			? `${Math.max(0, Math.round((opts.trimEnd - opts.trimStart) * probedFps))} frames · ${probedFps} fps`
			: formatTime(Math.max(0, (opts.trimEnd || duration) - opts.trimStart))
	);

	const lastLog = $derived(logs.at(-1)?.message ?? '');
	const cores: CoreKind[] = ['st', 'jspi', 'mt'];
	const totalSavedBytes = $derived(storage.files.reduce((sum, f) => sum + f.size, 0));

	function serializeJob(j: Job): AgentJobSummary {
		return {
			id: j.id,
			inputName: j.inputName,
			outputName: j.outputName,
			inputSize: j.inputSize,
			outputSize: j.outputSize,
			progress: j.progress,
			speed: j.speed,
			elapsedSec: j.elapsedSec,
			status: j.status,
			error: j.error
		};
	}

	function withViewTransition(fn: () => void) {
		const prefersReduced =
			typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		const doc = document as Document & { startViewTransition?: (cb: () => Promise<void> | void) => void };
		if (!prefersReduced && typeof doc.startViewTransition === 'function') {
			doc.startViewTransition(async () => {
				fn();
				await tick();
			});
		} else {
			fn();
		}
	}

	async function refreshStorage() {
		storage = await listOpfs();
		const activeNames = new Set(storage.files.map((f) => f.name));
		let nextMap = { ...opfsThumbUrls };
		for (const name of Object.keys(nextMap)) {
			if (!activeNames.has(name)) {
				URL.revokeObjectURL(nextMap[name]);
				delete nextMap[name];
			}
		}
		opfsThumbUrls = nextMap;
		for (const item of storage.files) {
			if (mediaKindFromName(item.name) === 'audio' || opfsThumbUrls[item.name]) continue;
			const f = await readFromOpfs(item.name);
			if (f && !opfsThumbUrls[item.name]) {
				opfsThumbUrls = { ...opfsThumbUrls, [item.name]: URL.createObjectURL(f) };
			}
		}
		return storage;
	}

	onMount(() => {
		coreKind = detectBestCore();
		void refreshStorage();

		const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
		let memTimer: ReturnType<typeof setInterval> | undefined;
		if (mem) {
			const updateMem = () => {
				memLabel = `${Math.round(mem.usedJSHeapSize / (1024 * 1024))} MB / 4 GB`;
			};
			updateMem();
			memTimer = setInterval(updateMem, 1500);
		}

		const uninstallAgent = installAgentAPI({
			getState: () => ({
				core: coreKind,
				loadedCore,
				file: file ? { name: file.name, size: file.size } : null,
				media,
				options: { ...opts },
				jobs: jobs.map(serializeJob)
			}),
			listFiles: () => refreshStorage(),
			loadFile: async ({ name, file: provided }) => {
				const target = provided ?? (name ? await readFromOpfs(name) : null);
				if (!target) throw new Error(`File not found in OPFS: ${name ?? '(empty)'}`);
				await handleFile(target, { persist: Boolean(provided) });
				return { ok: true, name: target.name, media };
			},
			deleteFile: async (name: string) => {
				await deleteFromOpfs(name);
				return refreshStorage();
			},
			clearStorage: async () => {
				await clearOpfs();
				return refreshStorage();
			},
			probe: async (name?: string) => {
				if (name) {
					const target = await readFromOpfs(name);
					if (!target) throw new Error(`File not found in OPFS: ${name}`);
					await handleFile(target, { persist: false });
				} else if (file) {
					await probeCurrentFile(file);
				}
				return media;
			},
			convert: async (patch = {}) => {
				const { inputName, outputName, ...optPatch } = patch;
				if (inputName) {
					const target = await readFromOpfs(inputName);
					if (!target) throw new Error(`File not found in OPFS: ${inputName}`);
					await handleFile(target, { persist: false });
				}
				if (!file) throw new Error('No input file loaded.');
				Object.assign(opts, optPatch);
				await tick();
				const result = await convert(outputName);
				if (!result) throw new Error('Conversion failed or already running.');
				return result;
			},
			exec: async (args: string[], inputName?: string) => {
				const inst = await ensureCore();
				if (inputName) {
					const f = await readFromOpfs(inputName);
					if (!f) throw new Error(`File not found in OPFS: ${inputName}`);
					await inst.writeFile(f.name, new Uint8Array(await f.arrayBuffer()));
				} else if (file) {
					await inst.writeFile(file.name, new Uint8Array(await file.arrayBuffer()));
				}
				const logStart = logs.length;
				const t0 = performance.now();
				const exitCode = await inst.exec(args);
				const elapsedSec = (performance.now() - t0) / 1000;
				const maybeOut = args.at(-1);
				let size: number | undefined;
				let outputName: string | undefined;
				if (exitCode === 0 && maybeOut && /\.[a-z0-9]{2,5}$/i.test(maybeOut) && !maybeOut.startsWith('-')) {
					try {
						const data = await inst.readFile(maybeOut);
						if (data instanceof Uint8Array) {
							const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: mimeForFile(maybeOut) });
							await saveToOpfs(maybeOut, blob, 'output');
							await refreshStorage();
							size = blob.size;
							outputName = maybeOut;
						}
					} catch {
						// no file emitted at last arg
					}
				}
				return {
					exitCode,
					outputName,
					size,
					elapsedSec,
					stderr: logs.slice(logStart).map((l) => l.message)
				};
			},
			listJobs: () => jobs.map(serializeJob),
			cancelJob: (id?: number) => {
				const target = id !== undefined ? jobs.find((j) => j.id === id) : activeJob;
				if (target?.status === 'running') {
					cancelJob(target);
					return true;
				}
				return false;
			},
			previewJob: (id: number) => {
				const target = jobs.find((j) => j.id === id && j.status === 'done' && j.url);
				if (!target) return false;
				selectPreviewJob(target);
				return true;
			}
		});

		return () => {
			if (memTimer) clearInterval(memTimer);
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			for (const url of Object.values(opfsThumbUrls)) URL.revokeObjectURL(url);
			uninstallAgent();
		};
	});

	function ensureValidFormat(kind = inputKind) {
		const valid = formatsForInput(kind);
		if (!valid.includes(opts.format)) {
			opts.format = valid[0];
		}
	}

	function seekViewer(seconds: number) {
		if (!previewJob && mediaEl && Number.isFinite(seconds)) {
			try {
				mediaEl.currentTime = Math.max(0, Math.min(seconds, mediaEl.duration || seconds));
			} catch {
				// ignore before metadata is ready
			}
		}
	}

	function formatTrimValue(seconds: number): string {
		if (activeTrimUnit === 'frame' && probedFps) return String(Math.round(seconds * probedFps));
		return formatTime(seconds);
	}

	function commitTrimInput(side: 'start' | 'end', el: HTMLInputElement) {
		let nextSec: number | null = null;
		if (activeTrimUnit === 'frame' && probedFps) {
			const n = Number(el.value.trim());
			if (Number.isFinite(n) && n >= 0) nextSec = Math.round(n) / probedFps;
		} else {
			nextSec = parseTime(el.value);
		}
		if (nextSec === null) {
			el.value = formatTrimValue(side === 'start' ? opts.trimStart : opts.trimEnd);
			return;
		}
		const minGap = trimStep;
		if (side === 'start') {
			opts.trimStart = Math.max(0, Math.min(nextSec, Math.max(0, opts.trimEnd - minGap)));
			el.value = formatTrimValue(opts.trimStart);
			seekViewer(opts.trimStart);
		} else {
			opts.trimEnd = Math.min(duration, Math.max(nextSec, Math.min(duration, opts.trimStart + minGap)));
			el.value = formatTrimValue(opts.trimEnd);
			seekViewer(opts.trimEnd);
		}
	}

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
			logsOpen = true;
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

	async function probeCurrentFile(f: File) {
		probing = true;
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
					ensureValidFormat(detectInputKind(f, media));
				}
			}
			await inst.deleteFile(probeOut).catch(() => {});
		} catch (e) {
			pushLog('stderr', e instanceof Error ? e.message : String(e));
		} finally {
			probing = false;
		}
	}

	async function handleFile(f: File | null | undefined, options: { persist?: boolean } = {}) {
		if (!f) return;
		const wasEmpty = !hasWorkspace;
		const apply = () => {
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			file = f;
			inputUrl = URL.createObjectURL(f);
			previewJobId = null;
			previewError = false;
			customOutStem = null;
			media = { name: f.name, size: f.size, duration: 0 };
			opts.trimStart = 0;
			opts.trimEnd = 0;
			opts.videoCodec = 'auto';
			opts.resolution = 'original';
			opts.fps = 'original';
			resMode = 'preset';
			fpsMode = 'preset';
			ensureValidFormat(detectInputKind(f, null));
		};
		if (wasEmpty) {
			withViewTransition(apply);
		} else {
			apply();
		}

		if (options.persist !== false) {
			void saveToOpfs(f.name, f, 'input').then(() => refreshStorage());
		}
		await probeCurrentFile(f);
	}

	async function loadOpfsFile(name: string) {
		const f = await readFromOpfs(name);
		if (f) await handleFile(f, { persist: false });
	}

	async function removeOpfsFile(name: string) {
		await deleteFromOpfs(name);
		await refreshStorage();
	}

	async function evictAllOpfs() {
		await clearOpfs();
		await refreshStorage();
	}

	function clearFile() {
		withViewTransition(() => {
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			file = null;
			inputUrl = null;
			media = null;
			previewJobId = null;
			previewError = false;
			customOutStem = null;
			probing = false;
			opts.trimStart = 0;
			opts.trimEnd = 0;
			trimUnit = 'time';
		});
	}

	function selectPreviewJob(job: Job) {
		if (job.status !== 'done' || !job.url) return;
		previewError = false;
		previewJobId = job.id;
	}

	async function useJobAsInput(job: Job) {
		const blob = job.blob;
		const f = blob ? new File([blob], job.outputName, { type: mimeForFile(job.outputName) }) : await readFromOpfs(job.outputName);
		if (f) await handleFile(f, { persist: false });
	}

	function onDrop(e: DragEvent) {
		e.preventDefault();
		dragging = false;
		handleFile(e.dataTransfer?.files?.[0]);
	}

	async function copyCmd() {
		await navigator.clipboard.writeText(generatedCmd);
		copied = true;
		setTimeout(() => (copied = false), 1200);
	}

	async function convert(outputOverride?: string) {
		if (!file || activeJob) return null;
		const baseArgs = outputOverride
			? [...generatedArgs.slice(0, -1), outputOverride]
			: generatedArgs;
		const targetOut = baseArgs.at(-1) || outName;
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
			const ret = await inst.exec(baseArgs, -1, { signal: controller.signal });
			if (ret !== 0) throw new Error(`ffmpeg exited with code ${ret}`);
			const out = await inst.readFile(targetOut);
			const blob = new Blob([out as Uint8Array<ArrayBuffer>], { type: mimeForFile(targetOut) });
			const url = URL.createObjectURL(blob);
			const elapsedSec = (performance.now() - t0) / 1000;
			updateJob(id, {
				outputSize: blob.size,
				progress: 1,
				elapsedSec,
				url,
				blob,
				status: 'done'
			});
			await inst.deleteFile(targetOut).catch(() => {});
			void saveToOpfs(targetOut, blob, 'output').then(() => refreshStorage());
			return {
				id,
				inputName: file.name,
				outputName: targetOut,
				size: blob.size,
				elapsedSec,
				args: baseArgs
			};
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			const cancelled = controller.signal.aborted || msg.includes('AbortError');
			updateJob(id, {
				status: cancelled ? 'cancelled' : 'error',
				error: cancelled ? undefined : msg,
				elapsedSec: (performance.now() - t0) / 1000
			});
			if (!cancelled) logsOpen = true;
			return null;
		}
	}

	function cancelJob(job: Job) {
		job.controller?.abort();
	}
</script>

<div class="mx-auto flex min-h-screen max-w-[1120px] flex-col px-4 py-4">
	<!-- Header -->
	<header class="panel mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
		<div class="flex items-center gap-2.5">
			<span class="text-[13px] font-semibold tracking-tight text-zinc-50">ffmpegwasm.lucasgelfond.online</span>
			<span class="pill">0.13 · local</span>
		</div>
		<div class="flex items-center gap-2">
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
		</div>
	</header>

	<input
		bind:this={fileInput}
		type="file"
		class="hidden"
		onchange={(e) => handleFile((e.currentTarget as HTMLInputElement).files?.[0])}
	/>

	{#if coreError}
		<div class="mb-4 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-[11px] text-zinc-200">
			core load error: {coreError}
		</div>
	{/if}

	{#if !hasWorkspace}
		<!-- Full-page hero dropzone (animates smoothly into workspace + viewer on drop/select) -->
		<main
			class="panel-enter flex flex-1 flex-col gap-4"
			ondragover={(e) => {
				e.preventDefault();
				dragging = true;
			}}
			ondragleave={() => (dragging = false)}
			ondrop={onDrop}
		>
			<button
				type="button"
				onclick={() => fileInput?.click()}
				class="panel flex flex-1 min-h-[58vh] w-full flex-col items-center justify-center gap-3 border-dashed px-6 py-16 text-center transition-colors duration-150 {dragging
					? 'border-zinc-100 bg-zinc-900 text-zinc-50'
					: 'border-zinc-800 text-zinc-400 hover:border-zinc-600 hover:text-zinc-100'}"
			>
				<Upload class="h-5 w-5" />
				<div class="space-y-1">
					<div class="text-[14px] font-medium text-zinc-100">Drop video, audio, or image</div>
					<div class="text-[11px] text-zinc-500">or click to browse · saved locally in OPFS</div>
				</div>
			</button>

			{#if storage.files.length > 0}
				<section class="panel px-4 py-3">
					<div class="mb-2 flex items-center justify-between">
						<span class="text-[11px] font-medium text-zinc-300">
							Saved in OPFS <span class="text-zinc-500">({storage.files.length} · {formatBytes(totalSavedBytes)})</span>
						</span>
						<button type="button" class="text-[10px] text-zinc-500 hover:text-zinc-200" onclick={evictAllOpfs}>
							evict all
						</button>
					</div>
					<div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
						{#each storage.files as item (item.name)}
							<div class="flex items-center justify-between gap-2 rounded border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
								<button
									type="button"
									class="min-w-0 flex-1 text-left"
									onclick={() => loadOpfsFile(item.name)}
								>
									<div class="truncate text-[11px] text-zinc-200 hover:text-white">{item.name}</div>
									<div class="text-[10px] text-zinc-500">{item.kind} · {formatBytes(item.size)}</div>
								</button>
								<button
									type="button"
									aria-label={`Delete ${item.name}`}
									class="shrink-0 p-1 text-zinc-500 hover:text-zinc-100"
									onclick={() => removeOpfsFile(item.name)}
								>
									<Trash2 class="h-3 w-3" />
								</button>
							</div>
						{/each}
					</div>
				</section>
			{/if}
		</main>
	{:else}
		<!-- Active 2-column workspace -->
		<main class="panel-enter grid flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
			<!-- Left column: Viewer + trim + controls -->
			<div class="flex flex-col gap-4">
				<!-- Media Viewer / Dropzone Card -->
				<section
					class="panel viewer-enter p-4 transition-colors {dragging ? 'border-zinc-200 bg-zinc-900' : ''}"
					aria-label="Media viewer"
					ondragover={(e) => {
						e.preventDefault();
						dragging = true;
					}}
					ondragleave={() => (dragging = false)}
					ondrop={onDrop}
				>
					<div class="mb-3 flex items-start justify-between gap-3">
						<div class="min-w-0">
							<div class="flex items-center gap-2">
								<div class="truncate text-[13px] font-medium text-zinc-100">{viewerName}</div>
								{#if previewJob}
									<span class="pill shrink-0">job output</span>
								{/if}
							</div>
							<div class="mt-0.5 text-[11px] text-zinc-400">
								{#if previewJob}
									{[
										formatBytes(previewJob.outputSize ?? 0),
										previewJob.elapsedSec !== undefined ? `${previewJob.elapsedSec.toFixed(1)}s` : ''
									].filter(Boolean).join(' · ')}
								{:else if file}
									{[
										formatBytes(file.size),
										inputKind !== 'image' && media?.duration ? formatTime(media.duration) : '',
										media?.width && media?.height ? `${media.width}×${media.height}` : '',
										inputKind !== 'image' && media?.fps ? `${media.fps} fps` : '',
										probing ? 'probing…' : ''
									].filter(Boolean).join(' · ')}
								{/if}
							</div>
						</div>
						<div class="flex shrink-0 gap-1.5">
							{#if previewJob}
								<button type="button" class="btn-ghost" onclick={() => (previewJobId = null)}>
									<ArrowLeft class="h-3 w-3" />
									<span>input</span>
								</button>
								<button type="button" class="btn-ghost" onclick={() => useJobAsInput(previewJob)}>
									use as input
								</button>
							{:else}
								<button type="button" class="btn-ghost" onclick={() => fileInput?.click()}>replace</button>
								<button type="button" class="btn-ghost" onclick={clearFile}>clear</button>
							{/if}
						</div>
					</div>

					<!-- Actual media viewer -->
					{#if viewerUrl}
						<div class="overflow-hidden rounded border border-zinc-800 bg-black">
							{#key viewerUrl}
								{#if previewError}
									<div class="flex h-40 flex-col items-center justify-center gap-1 px-4 text-center text-[11px] text-zinc-400">
										<div>Browser can't decode preview for this format/codec.</div>
										<div class="text-[10px] text-zinc-500">Export to mp4 or webm to watch it here.</div>
									</div>
								{:else if viewerKind === 'image'}
									<img
										src={viewerUrl}
										alt={viewerName}
										class="mx-auto max-h-[340px] w-full object-contain"
										onerror={() => (previewError = true)}
									/>
								{:else if viewerKind === 'audio'}
									<div class="p-4">
										<audio
											bind:this={mediaEl}
											src={viewerUrl}
											controls
											preload="metadata"
											class="w-full"
											onerror={() => (previewError = true)}
										></audio>
									</div>
								{:else}
									<!-- svelte-ignore a11y_media_has_caption -->
									<video
										bind:this={mediaEl}
										src={viewerUrl}
										controls
										playsinline
										preload="metadata"
										class="mx-auto max-h-[340px] w-full bg-black object-contain"
										onerror={() => (previewError = true)}
									></video>
								{/if}
							{/key}
						</div>
					{/if}

					<!-- Monochrome Trim Bar (for input timed media) -->
					{#if !previewJob && duration > 0}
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
									step={trimStep}
									bind:value={opts.trimStart}
									oninput={() => {
										if (opts.trimStart >= opts.trimEnd) opts.trimStart = Math.max(0, opts.trimEnd - trimStep);
										seekViewer(opts.trimStart);
									}}
									aria-label="Trim start"
									class="trim-range pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent"
								/>
								<input
									type="range"
									min="0"
									max={duration}
									step={trimStep}
									bind:value={opts.trimEnd}
									oninput={() => {
										if (opts.trimEnd <= opts.trimStart) opts.trimEnd = Math.min(duration, opts.trimStart + trimStep);
										seekViewer(opts.trimEnd);
									}}
									aria-label="Trim end"
									class="trim-range pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent"
								/>
							</div>
							<div class="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
								<label class="flex items-center gap-1.5">
									<span class="text-zinc-500">in</span>
									<input
										type="text"
										inputmode="decimal"
										value={formatTrimValue(opts.trimStart)}
										aria-label="Trim start value"
										onblur={(e) => commitTrimInput('start', e.currentTarget as HTMLInputElement)}
										onkeydown={(e) => {
											if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
										}}
										class="w-[6.75rem] rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-center text-[11px] tabular-nums text-zinc-200 outline-none focus:border-zinc-500"
									/>
								</label>

								<div class="flex items-center gap-2">
									<div class="flex items-center rounded border border-zinc-800 bg-zinc-900 p-0.5" role="group" aria-label="Trim display unit">
										<button
											type="button"
											onclick={() => (trimUnit = 'time')}
											class="rounded-[2px] px-2 py-0.5 text-[10px] font-medium transition-colors {activeTrimUnit === 'time'
												? 'bg-zinc-100 text-zinc-950'
												: 'text-zinc-400 hover:text-zinc-100'}"
										>
											time
										</button>
										<button
											type="button"
											disabled={!probedFps}
											title={probedFps ? `Show frames at ${probedFps} fps${totalFrames ? ` (${totalFrames} total)` : ''}` : 'No FPS metadata from ffprobe'}
											onclick={() => (trimUnit = 'frame')}
											class="rounded-[2px] px-2 py-0.5 text-[10px] font-medium transition-colors {activeTrimUnit === 'frame'
												? 'bg-zinc-100 text-zinc-950'
												: 'text-zinc-400 hover:text-zinc-100'} disabled:cursor-not-allowed disabled:opacity-30"
										>
											frame
										</button>
									</div>
									<span class="hidden text-[10px] tabular-nums text-zinc-500 sm:inline">{trimRangeLabel}</span>
								</div>

								<label class="flex items-center gap-1.5">
									<span class="text-zinc-500">out</span>
									<input
										type="text"
										inputmode="decimal"
										value={formatTrimValue(opts.trimEnd)}
										aria-label="Trim end value"
										onblur={(e) => commitTrimInput('end', e.currentTarget as HTMLInputElement)}
										onkeydown={(e) => {
											if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
										}}
										class="w-[6.75rem] rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-center text-[11px] tabular-nums text-zinc-200 outline-none focus:border-zinc-500"
									/>
								</label>
							</div>
						</div>
					{/if}
				</section>

				<!-- Unified adaptive controls panel -->
				<section class="panel space-y-4 p-4">
					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div>
							<label class="field-label" for="fmt">Format</label>
							<MonoSelect id="fmt" bind:value={opts.format} options={formatOptions} ariaLabel="Format" />
						</div>

						{#if showQuality}
							<div>
								<div class="mb-1 flex h-5 items-center justify-between">
									<label
										class="text-[11px] text-zinc-400"
										for={outIsLossyImage ? 'img-q' : opts.qualityMode === 'crf' ? 'crf' : 'target-mb'}
									>
										Quality
									</label>
									{#if outIsVideo}
										<div class="flex items-center rounded border border-zinc-800 bg-zinc-900 p-0.5" role="group" aria-label="Quality mode">
											<div class="group relative">
												<button
													type="button"
													title="CRF is a measure of quality degradation, versus just pinning to an expected size"
													onclick={() => (opts.qualityMode = 'crf')}
													class="rounded-[2px] px-1.5 py-px text-[9px] font-medium uppercase transition-colors {opts.qualityMode === 'crf'
														? 'bg-zinc-100 text-zinc-950'
														: 'text-zinc-500 hover:text-zinc-200'}"
												>
													crf
												</button>
												<div
													role="tooltip"
													class="pointer-events-none invisible absolute right-0 bottom-full z-30 mb-1.5 w-60 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[10px] leading-relaxed text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
												>
													CRF is a measure of quality degradation, versus just pinning to an expected size
												</div>
											</div>
											<button
												type="button"
												onclick={() => (opts.qualityMode = 'size')}
												class="rounded-[2px] px-1.5 py-px text-[9px] font-medium uppercase transition-colors {opts.qualityMode === 'size'
													? 'bg-zinc-100 text-zinc-950'
													: 'text-zinc-500 hover:text-zinc-200'}"
											>
												mb
											</button>
										</div>
									{/if}
								</div>
								<div class="flex h-8 items-center">
									{#if outIsLossyImage}
										<div class="flex w-full items-center gap-2.5">
											<input id="img-q" type="range" min="1" max="100" step="1" bind:value={opts.imageQuality} class="w-full" />
											<span class="w-8 text-right text-[11px] tabular-nums text-zinc-200">{opts.imageQuality}%</span>
										</div>
									{:else if opts.qualityMode === 'crf'}
										<div class="flex w-full items-center gap-2.5">
											<input id="crf" type="range" min="14" max="40" step="1" bind:value={opts.crf} class="w-full" />
											<span class="w-6 text-right text-[11px] tabular-nums text-zinc-200">{opts.crf}</span>
										</div>
									{:else}
										<div class="relative w-full">
											<input
												id="target-mb"
												type="number"
												min="0.5"
												step="0.5"
												class="field h-8 pr-9"
												bind:value={opts.targetMb}
											/>
											<span class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[10px] text-zinc-500">MB</span>
										</div>
									{/if}
								</div>
							</div>
						{/if}

						{#if showResolution}
							<div>
								<label class="field-label" for="res">Resolution</label>
								{#if resMode === 'custom'}
									<div class="flex h-8 items-center gap-1.5">
										<input
											id="res"
											type="number"
											min="2"
											step="2"
											placeholder="W"
											aria-label="Custom width"
											bind:value={customW}
											oninput={updateCustomRes}
											class="field h-8 px-2 text-center tabular-nums"
										/>
										<span class="text-[11px] text-zinc-500">×</span>
										<input
											type="number"
											min="2"
											step="2"
											placeholder="auto"
											aria-label="Custom height"
											bind:value={customH}
											oninput={updateCustomRes}
											class="field h-8 px-2 text-center tabular-nums"
										/>
										<button type="button" aria-label="Use preset resolution" class="btn-ghost h-8 shrink-0 px-1.5" onclick={exitCustomRes}>
											<X class="h-3 w-3" />
										</button>
									</div>
								{:else}
									<MonoSelect id="res" bind:value={opts.resolution} options={resOptions} ariaLabel="Resolution" />
								{/if}
							</div>
						{/if}

						{#if showFps}
							<div>
								<label class="field-label" for="fps">FPS</label>
								{#if fpsMode === 'custom'}
									<div class="flex h-8 items-center gap-1.5">
										<input
											id="fps"
											type="number"
											min="1"
											max="240"
											step="0.1"
											placeholder="30"
											aria-label="Custom FPS"
											bind:value={customFps}
											oninput={updateCustomFps}
											class="field h-8 tabular-nums"
										/>
										<button type="button" aria-label="Use preset FPS" class="btn-ghost h-8 shrink-0 px-1.5" onclick={exitCustomFps}>
											<X class="h-3 w-3" />
										</button>
									</div>
								{:else}
									<MonoSelect id="fps" bind:value={opts.fps} options={fpsOptions} ariaLabel="FPS" />
								{/if}
							</div>
						{/if}

						{#if showAudio}
							<div>
								<label class="field-label" for="audio">Audio</label>
								<MonoSelect id="audio" bind:value={opts.audio} options={audioSelectOptions} ariaLabel="Audio" />
							</div>
						{/if}

						{#if outIsGif}
							<div>
								<label class="field-label" for="gif-w">Width (px)</label>
								<input id="gif-w" type="number" min="120" max="1280" step="40" class="field" bind:value={opts.gifWidth} />
							</div>
							<div>
								<label class="field-label" for="gif-fps">GIF FPS</label>
								<input id="gif-fps" type="number" min="4" max="30" step="1" class="field" bind:value={opts.gifFps} />
							</div>
							<div class="sm:col-span-2">
								<label class="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
									<input type="checkbox" bind:checked={opts.gifPalette} />
									<span>Two-pass palettegen/paletteuse (sharper colors)</span>
								</label>
							</div>
						{/if}

						{#if showCodec}
							<div>
								<label class="field-label" for="vcodec">Codec</label>
								<MonoSelect id="vcodec" bind:value={opts.videoCodec} options={codecOptions} ariaLabel="Codec" />
							</div>
						{/if}
					</div>

					<!-- Editable output filename + estimated size -->
					<div>
						<div class="mb-1 flex items-center justify-between">
							<label class="text-[11px] text-zinc-400" for="out-stem">Output</label>
							{#if estimatedBytes !== null}
								<span class="text-[10px] tabular-nums text-zinc-500">est. ~{formatBytes(estimatedBytes)}</span>
							{/if}
						</div>
						<div class="flex items-center rounded border border-zinc-800 bg-zinc-900/90 focus-within:border-zinc-400">
							<input
								id="out-stem"
								type="text"
								value={customOutStem ?? defaultOutStem}
								oninput={(e) => (customOutStem = (e.currentTarget as HTMLInputElement).value)}
								placeholder={defaultOutStem}
								class="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-[12px] text-zinc-100 outline-none"
							/>
							<span class="shrink-0 pr-2.5 text-[12px] text-zinc-500">.{opts.format}</span>
						</div>
					</div>

					<!-- Action row -->
					<div class="flex items-center gap-2">
						<button
							type="button"
							class="btn-primary flex-1 whitespace-nowrap"
							disabled={!file || !!activeJob || loadingCore}
							onclick={() => convert()}
						>
							{#if loadingCore}
								Loading {coreKind} core…
							{:else if activeJob}
								Working… {Math.round(activeJob.progress * 100)}%
							{:else}
								Export
							{/if}
						</button>
						<div class="group relative">
							<div
								role="tooltip"
								class="pointer-events-none invisible absolute right-0 bottom-full z-20 mb-2 w-[26rem] max-w-[85vw] rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-[10px] leading-relaxed break-words text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
							>
								{generatedCmd}
							</div>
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
				</section>

				<!-- Compact collapsible logs underneath conversion controls -->
				<section class="panel flex flex-col">
					<button
						type="button"
						onclick={() => (logsOpen = !logsOpen)}
						class="flex items-center justify-between gap-2 px-4 py-1.5 text-left text-[10px] text-zinc-500 hover:text-zinc-200"
					>
						<span class="flex min-w-0 flex-1 items-center gap-1.5">
							{#if logsOpen}
								<ChevronDown class="h-3 w-3 shrink-0" />
							{:else}
								<ChevronRight class="h-3 w-3 shrink-0" />
							{/if}
							<span class="shrink-0">logs</span>
							{#if !logsOpen && lastLog}
								<span class="truncate text-zinc-600">{lastLog}</span>
							{/if}
						</span>
						{#if logs.length > 0}
							<span class="shrink-0 text-zinc-600">{logs.length}</span>
						{/if}
					</button>
					{#if logsOpen}
						<div class="border-t border-zinc-800">
							<div class="flex justify-end px-4 pt-1.5">
								<button type="button" class="text-[10px] text-zinc-500 hover:text-zinc-200" onclick={() => (logs = [])}>
									clear
								</button>
							</div>
							<div bind:this={logEl} class="max-h-36 overflow-y-auto px-4 pt-1 pb-2.5 text-[10px] leading-relaxed text-zinc-400">
								{#if logs.length === 0}
									<span class="text-zinc-600">waiting for command…</span>
								{:else}
									{#each logs as line, i (i)}
										<div class="break-all {line.type === 'stdout' ? 'text-zinc-200' : 'text-zinc-400'}">{line.message}</div>
									{/each}
								{/if}
							</div>
						</div>
					{/if}
				</section>
			</div>

			<!-- Right column: Visual Jobs (with thumbnails) + OPFS Storage (with thumbnails) -->
			<div class="flex flex-col gap-4">
				<!-- Jobs -->
				<section class="panel flex flex-col">
					<div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
						<span class="text-[12px] font-medium text-zinc-100">Jobs</span>
						<span class="text-[11px] text-zinc-500">({jobs.length})</span>
					</div>
					<div class="max-h-[420px] divide-y divide-zinc-800/80 overflow-y-auto">
						{#if jobs.length === 0}
							<div class="px-4 py-5 text-center text-[11px] text-zinc-500">No jobs yet.</div>
						{:else}
							{#each jobs as job (job.id)}
								{@const kind = mediaKindFromName(job.outputName)}
								<div
									class="px-3 py-2.5 transition-colors {previewJobId === job.id ? 'bg-zinc-900' : job.status === 'done' ? 'hover:bg-zinc-900/50' : ''}"
								>
									<div class="flex items-center gap-2.5">
										{#if job.status === 'done' && job.url}
											<button
												type="button"
												aria-label={`Preview ${job.outputName}`}
												onclick={() => selectPreviewJob(job)}
												class="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-800 bg-black"
											>
												{#if kind === 'image'}
													<img src={job.url} alt={job.outputName} class="h-full w-full object-cover" />
												{:else if kind === 'audio'}
													<Volume2 class="h-4 w-4 text-zinc-400" />
												{:else}
													<!-- svelte-ignore a11y_media_has_caption -->
													<video src={job.url} muted playsinline preload="metadata" class="h-full w-full object-cover"></video>
												{/if}
											</button>
											<button
												type="button"
												class="min-w-0 flex-1 text-left"
												onclick={() => selectPreviewJob(job)}
											>
												<div class="truncate text-[11px] text-zinc-100">{job.outputName}</div>
												<div class="mt-0.5 text-[10px] tabular-nums text-zinc-400">{formatBytes(job.outputSize ?? 0)}</div>
											</button>
										{:else}
											<div class="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-800 bg-zinc-900 text-[9px] text-zinc-500">
												{#if job.status === 'running'}
													{Math.round(job.progress * 100)}%
												{:else}
													—
												{/if}
											</div>
											<div class="min-w-0 flex-1">
												<div class="truncate text-[11px] text-zinc-100">{job.outputName}</div>
												<div class="mt-0.5 text-[10px] text-zinc-400">
													{#if job.status === 'running'}
														working…{#if job.speed} · {job.speed}{/if}
													{:else if job.status === 'cancelled'}
														cancelled
													{:else}
														error: {job.error}
													{/if}
												</div>
											</div>
										{/if}
										{#if job.status === 'running'}
											<button type="button" class="btn-ghost shrink-0" onclick={() => cancelJob(job)}>
												<X class="h-3 w-3" />
												<span>cancel</span>
											</button>
										{:else if job.status === 'done' && job.url}
											<a class="btn-ghost shrink-0" href={job.url} download={job.outputName}>
												<Download class="h-3 w-3" />
												<span>save</span>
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

				<!-- OPFS Storage -->
				<section class="panel flex flex-col">
					<div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
						<span class="text-[12px] font-medium text-zinc-100">
							Storage
							<span class="text-[10px] font-normal text-zinc-500">
								OPFS · {formatBytes(totalSavedBytes)}
							</span>
						</span>
						{#if storage.files.length > 0}
							<button type="button" class="text-[10px] text-zinc-500 hover:text-zinc-200" onclick={evictAllOpfs}>
								evict all
							</button>
						{/if}
					</div>
					<div class="max-h-[300px] divide-y divide-zinc-800/80 overflow-y-auto">
						{#if !storage.supported}
							<div class="px-4 py-5 text-center text-[11px] text-zinc-500">OPFS unavailable in this browser.</div>
						{:else if storage.files.length === 0}
							<div class="px-4 py-5 text-center text-[11px] text-zinc-500">No saved files yet.</div>
						{:else}
							{#each storage.files as item (item.name)}
								{@const kind = mediaKindFromName(item.name)}
								{@const thumb = opfsThumbUrls[item.name]}
								<div class="flex items-center gap-2.5 px-3 py-2 transition-colors {file?.name === item.name ? 'bg-zinc-900' : 'hover:bg-zinc-900/50'}">
									<button
										type="button"
										aria-label={`Load ${item.name}`}
										onclick={() => loadOpfsFile(item.name)}
										class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-800 bg-black"
									>
										{#if kind === 'audio'}
											<Volume2 class="h-3.5 w-3.5 text-zinc-500" />
										{:else if thumb && kind === 'image'}
											<img src={thumb} alt={item.name} class="h-full w-full object-cover" />
										{:else if thumb && kind === 'video'}
											<!-- svelte-ignore a11y_media_has_caption -->
											<video src={thumb} muted playsinline preload="metadata" class="h-full w-full object-cover"></video>
										{:else}
											<span class="text-[8px] text-zinc-600">…</span>
										{/if}
									</button>
									<button
										type="button"
										class="min-w-0 flex-1 text-left"
										onclick={() => loadOpfsFile(item.name)}
									>
										<div class="truncate text-[11px] text-zinc-200">{item.name}</div>
										<div class="text-[10px] tabular-nums text-zinc-500">{formatBytes(item.size)}</div>
									</button>
									<button
										type="button"
										aria-label={`Delete ${item.name}`}
										class="shrink-0 p-1 text-zinc-500 hover:text-zinc-100"
										onclick={() => removeOpfsFile(item.name)}
									>
										<Trash2 class="h-3 w-3" />
									</button>
								</div>
							{/each}
						{/if}
					</div>
				</section>
			</div>
		</main>
	{/if}

	<!-- Minimal footer: only memory (no redundant core / MT / zero-uploads text) -->
	{#if memLabel}
		<footer class="mt-3 px-1 text-[10px] text-zinc-600 tabular-nums">
			mem: {memLabel}
		</footer>
	{/if}
</div>
