<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { Dialog } from 'bits-ui';
	import { Copy, Check, Upload, Download, X, Trash, ChevronDown, ChevronRight, Volume2, Crop, RotateCw, File as FileIcon } from '@lucide/svelte';
	import type { FFmpeg } from '@ffmpeg/ffmpeg';
	import MonoSelect, { type SelectOption } from '$lib/MonoSelect.svelte';
	import CropOverlay from '$lib/CropOverlay.svelte';
	import {
		CORE_META,
		ACCEPT_MEDIA,
		FORMATS,
		VIDEO_OUTPUT_FORMATS,
		AUDIO_ONLY_FORMATS,
		IMAGE_FORMATS,
		LOSSLESS_AUDIO_FORMATS,
		audioOptionsForFormat,
		buildCommandArgs,
		coreAvailable,
		createLoadedFFmpeg,
		defaultFormatForInput,
		defaultVideoCodec,
		detectBestCore,
		detectInputKind,
		estimateOutputBytes,
		formatBytes,
		formatTime,
		formatsForInput,
		isSupportedMediaFile,
		mimeForFile,
		parseProbeJSON,
		parseTime,
		quoteArg,
		resolveFps,
		resolveResolution,
		resolveCropFilter,
		rotatedDimensions,
		type ConvertOptions,
		type CoreKind,
		type CropRect,
		type MediaInfo
	} from '$lib/ffmpeg';
	import { decodeHeifToPng, isHeifFile } from '$lib/heif';
	import {
		clearOpfs,
		deleteFromOpfs,
		listOpfs,
		readFromOpfs,
		saveToOpfs,
		uniqueFileName,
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
	let currentTime = $state(0);
	let modalItem = $state<{ name: string; size: number; url: string; blob?: Blob } | null>(null);
	let jobModalOpen = $state(false);
	let cropMode = $state(false);
	let rotateMode = $state(false);
	let cropAspect = $state<string>('free');
	let frozenFrameUrl = $state<string | null>(null);

	interface ToastState {
		title: string;
		detail?: string;
		item?: { name: string; size: number; url: string; blob?: Blob };
		isError?: boolean;
	}
	let toast = $state<ToastState | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;

	function showToast(next: ToastState, ms = 4500) {
		if (toastTimer) clearTimeout(toastTimer);
		toast = next;
		toastTimer = setTimeout(() => {
			toast = null;
		}, ms);
	}

	let storage = $state<StorageStats>({ supported: false, files: [] });
	let opfsThumbUrls = $state<Record<string, string>>({});
	let lastFinishedName = $state<string | null>(null);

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
		crop: null,
		rotate: 0,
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
	let visibleJobs = $derived(jobs.filter((j) => j.status === 'running' || j.status === 'error'));
	let logEl = $state<HTMLDivElement | null>(null);

	let memLabel = $state('');

	const modalKind = $derived(modalItem ? mediaKindFromName(modalItem.name) : 'video');
	const viewerName = $derived(file?.name ?? '');
	const viewerUrl = $derived(inputUrl);
	const viewerKind = $derived.by<'video' | 'audio' | 'image'>(() => {
		const k = mediaKindFromName(viewerName);
		if (k !== 'video' && k !== 'other') return k;
		if (media?.audioCodec && !media.videoCodec) return 'audio';
		return 'video';
	});
	const canTransform = $derived(viewerKind === 'video' || viewerKind === 'image');
	const hasCrop = $derived(
		Boolean(opts.crop && !(opts.crop.x <= 0.005 && opts.crop.y <= 0.005 && opts.crop.w >= 0.99 && opts.crop.h >= 0.99))
	);

	const hasWorkspace = $derived(Boolean(file));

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
	const showResolution = $derived((outIsVideo && !isStreamCopy) || outIsImage || outIsGif);
	const showFps = $derived(outIsVideo && !isStreamCopy);
	const showAudio = $derived((outIsVideo && hasAudio) || (outIsAudio && !LOSSLESS_AUDIO_FORMATS.has(opts.format)));
	const showCodec = $derived(outIsVideo);
	const autoCodecLabel = $derived(`auto (${defaultVideoCodec(opts.format)})`);
	const isVideoToImage = $derived(outIsImage && inputKind === 'video');

	const rotatedDims = $derived(rotatedDimensions(media?.width, media?.height, opts.rotate));
	const cropFilterStr = $derived(resolveCropFilter(opts.crop, media, opts.rotate));
	const activeDims = $derived.by(() => {
		if (cropFilterStr) {
			const m = cropFilterStr.match(/^crop=(\d+):(\d+)/);
			if (m) return { width: Number(m[1]), height: Number(m[2]) };
		}
		return rotatedDims;
	});
	const cropPixelSummary = $derived(activeDims ? `${activeDims.width}×${activeDims.height} px` : '');
	const aspectPresets: Array<{ id: string; label: string; ratio: number | null }> = [
		{ id: 'free', label: 'Free', ratio: null },
		{ id: '1:1', label: '1:1', ratio: 1 },
		{ id: '16:9', label: '16:9', ratio: 16 / 9 },
		{ id: '9:16', label: '9:16', ratio: 9 / 16 },
		{ id: '4:3', label: '4:3', ratio: 4 / 3 },
		{ id: '3:2', label: '3:2', ratio: 3 / 2 }
	];
	const cropAspectRatio = $derived(aspectPresets.find((a) => a.id === cropAspect)?.ratio ?? null);

	const formatOptions = $derived<SelectOption[]>(availableFormats.map((f) => ({ value: f, label: f })));
	const audioSelectOptions = $derived<SelectOption[]>(audioOptionsForFormat(opts.format));

	const scaleRefMedia = $derived(
		activeDims && media ? { ...media, width: activeDims.width, height: activeDims.height } : media
	);
	const originalResLabel = $derived(
		activeDims ? `${activeDims.width}×${activeDims.height} (original)` : 'original'
	);
	const originalFpsLabel = $derived(
		media?.fps ? `${media.fps} fps (original)` : 'original'
	);
	function resScaleLabel(pct: number): string {
		const s = resolveResolution(`${pct}%`, scaleRefMedia);
		return s?.height ? `${pct}% (${s.width}×${s.height})` : `${pct}%`;
	}
	function fpsScaleLabel(pct: number): string {
		const f = resolveFps(`${pct}%`, media);
		return f ? `${pct}% (${f} fps)` : `${pct}%`;
	}
	const resOptions = $derived<SelectOption[]>([
		{ value: 'original', label: originalResLabel },
		{ value: '50%', label: resScaleLabel(50) },
		{ value: '25%', label: resScaleLabel(25) },
		{ value: 'custom', label: 'Custom…' }
	]);
	const fpsOptions = $derived<SelectOption[]>([
		{ value: 'original', label: originalFpsLabel },
		{ value: '50%', label: fpsScaleLabel(50) },
		{ value: '25%', label: fpsScaleLabel(25) },
		{ value: 'custom', label: 'Custom…' }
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

	const defaultOutStem = $derived.by(() => {
		if (!file) return 'out';
		const rawStem = `${file.name.replace(/\.[^.]+$/, '') || 'out'}_out`;
		const unique = uniqueFileName(`${rawStem}.${opts.format}`, storage.files.map((f) => f.name));
		return unique.replace(/\.[^.]+$/, '');
	});
	const effectiveOutStem = $derived((customOutStem ?? defaultOutStem).trim() || defaultOutStem);
	const outName = $derived(`${effectiveOutStem}.${opts.format}`);
	const estimatedBytes = $derived(
		file ? estimateOutputBytes(file.size, media, opts, inputKind, hasAudio) : null
	);
	const generatedArgs = $derived(
		buildCommandArgs(
			file?.name ?? 'input.mp4',
			outName,
			opts,
			media?.duration ?? 0,
			inputKind,
			hasAudio,
			media,
			isVideoToImage ? currentTime : undefined
		)
	);
	const generatedCmd = $derived(`ffmpeg ${generatedArgs.map(quoteArg).join(' ')}`);

	function mediaKindFromName(name: string): 'video' | 'audio' | 'image' | 'other' {
		const lower = name.toLowerCase();
		if (/\.(png|jpe?g|webp|gif|bmp|avif)$/.test(lower)) return 'image';
		if (/\.(mp3|wav|flac|ogg|opus|m4a|aac)$/.test(lower)) return 'audio';
		if (/\.(mp4|webm|mkv|mov|avi|m4v|ogv)$/.test(lower)) return 'video';
		return 'other';
	}

	const duration = $derived(media?.duration ?? 0);
	const probedFps = $derived(media?.fps && media.fps > 0 ? media.fps : null);
	const activeTrimUnit = $derived<'time' | 'frame'>(trimUnit === 'frame' && probedFps ? 'frame' : 'time');
	const trimStep = $derived(activeTrimUnit === 'frame' && probedFps ? 1 / probedFps : 0.1);
	const trimLeftPct = $derived(duration > 0 ? (opts.trimStart / duration) * 100 : 0);
	const trimRightPct = $derived(duration > 0 ? (opts.trimEnd / duration) * 100 : 100);
	const playheadPct = $derived(duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0);
	const totalFrames = $derived(probedFps ? Math.round(duration * probedFps) : null);

	const lastLog = $derived(logs.at(-1)?.message ?? '');
	const cores: CoreKind[] = ['st', 'jspi', 'mt'];
	const CORE_TOOLTIP: Record<CoreKind, string> = {
		st: 'Asyncify single-threaded fallback — widest browser compatibility, slower.',
		jspi: 'Native WebAssembly JSPI runtime — near-MT speed in one thread, no COOP/COEP required.',
		mt: 'Multi-threaded pthreads via SharedArrayBuffer — fastest, requires COOP/COEP.'
	};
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
		const nextMap: Record<string, string> = {};
		for (const [name, url] of Object.entries(opfsThumbUrls)) {
			if (activeNames.has(name)) {
				nextMap[name] = url;
			} else {
				URL.revokeObjectURL(url);
			}
		}
		let changed = Object.keys(nextMap).length !== Object.keys(opfsThumbUrls).length;
		for (const item of storage.files) {
			const k = mediaKindFromName(item.name);
			if (k === 'audio' || k === 'other' || nextMap[item.name]) continue;
			const f = await readFromOpfs(item.name);
			if (f) {
				nextMap[item.name] = URL.createObjectURL(f);
				changed = true;
			}
		}
		if (changed) opfsThumbUrls = nextMap;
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
				// Validate untrusted agent/WebMCP option patches before mutating reactive state
				const safePatch: Record<string, unknown> = {};
				const numBounds: Record<string, [number, number]> = {
					crf: [0, 51],
					imageQuality: [1, 100],
					targetMb: [0.1, 2000],
					trimStart: [0, 86400],
					trimEnd: [0, 86400],
					rotate: [-180, 180],
					gifWidth: [16, 4096],
					gifFps: [1, 60]
				};
				for (const [k, v] of Object.entries(optPatch)) {
					if (k in numBounds) {
						const n = Number(v);
						if (!Number.isFinite(n)) throw new Error(`Invalid numeric option: ${k}`);
						const [lo, hi] = numBounds[k];
						safePatch[k] = Math.min(hi, Math.max(lo, n));
					} else if (k === 'format' && typeof v === 'string' && /^[a-z0-9]{2,5}$/i.test(v)) {
						safePatch[k] = v.toLowerCase();
					} else if (k === 'qualityMode' && (v === 'crf' || v === 'size')) {
						safePatch[k] = v;
					} else if (
						(k === 'resolution' || k === 'fps' || k === 'audio' || k === 'videoCodec') &&
						typeof v === 'string' &&
						/^[A-Za-z0-9 _.%·:+-]{1,40}$/.test(v)
					) {
						safePatch[k] = v;
					} else if (k === 'gifPalette' && typeof v === 'boolean') {
						safePatch[k] = v;
					} else if (k === 'crop' && (v === null || typeof v === 'object')) {
						if (v === null) {
							safePatch[k] = null;
						} else {
							const c = v as unknown as Record<string, unknown>;
							const vals = [c.x, c.y, c.w, c.h].map(Number);
							if (vals.every(Number.isFinite)) {
								safePatch[k] = { x: vals[0], y: vals[1], w: vals[2], h: vals[3] };
							}
						}
					}
				}
				Object.assign(opts, safePatch);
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
				if (
					exitCode === 0 &&
					maybeOut &&
					!maybeOut.startsWith('-') &&
					FORMATS.some((ext) => maybeOut.toLowerCase().endsWith(`.${ext}`))
				) {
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
				if (!target || !target.url) return false;
				openModal({ name: target.outputName, size: target.outputSize ?? 0, url: target.url, blob: target.blob });
				return true;
			}
		});

		return () => {
			if (memTimer) clearInterval(memTimer);
			if (toastTimer) clearTimeout(toastTimer);
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			for (const url of Object.values(opfsThumbUrls)) URL.revokeObjectURL(url);
			uninstallAgent();
		};
	});

	function resetOptionsForInput(kind: ReturnType<typeof detectInputKind>) {
		opts.format = defaultFormatForInput(kind);
		opts.qualityMode = 'crf';
		opts.videoCodec = 'auto';
		opts.resolution = 'original';
		opts.fps = 'original';
		opts.crop = null;
		opts.rotate = 0;
		resMode = 'preset';
		fpsMode = 'preset';
		cropMode = false;
		rotateMode = false;
		cropAspect = 'free';
		frozenFrameUrl = null;
		customOutStem = null;
	}

	function captureVideoFrame(): string | null {
		if (viewerKind !== 'video' || !(mediaEl instanceof HTMLVideoElement)) return null;
		const vw = mediaEl.videoWidth;
		const vh = mediaEl.videoHeight;
		if (!vw || !vh) return null;
		try {
			const deg = ((opts.rotate % 360) + 360) % 360;
			const rad = (deg * Math.PI) / 180;
			const cos = Math.abs(Math.cos(rad));
			const sin = Math.abs(Math.sin(rad));
			const cw = Math.max(2, Math.round(vw * cos + vh * sin));
			const ch = Math.max(2, Math.round(vw * sin + vh * cos));
			const canvas = document.createElement('canvas');
			canvas.width = cw;
			canvas.height = ch;
			const ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.fillStyle = '#000';
			ctx.fillRect(0, 0, cw, ch);
			ctx.translate(cw / 2, ch / 2);
			ctx.rotate(rad);
			ctx.drawImage(mediaEl, -vw / 2, -vh / 2, vw, vh);
			return canvas.toDataURL('image/jpeg', 0.9);
		} catch {
			return null;
		}
	}

	function refreshFrozenFrame() {
		if (viewerKind !== 'video') {
			frozenFrameUrl = null;
			return;
		}
		if (cropMode || rotateMode) {
			const snap = captureVideoFrame();
			if (snap) frozenFrameUrl = snap;
		}
	}

	function applyCropAspect(id: string) {
		cropAspect = id;
		const preset = aspectPresets.find((a) => a.id === id);
		if (!preset?.ratio || !rotatedDims) return;
		const imgRatio = rotatedDims.width / rotatedDims.height;
		const targetNormRatio = preset.ratio / imgRatio;
		let w = 0.85;
		let h = w / targetNormRatio;
		if (h > 0.85) {
			h = 0.85;
			w = h * targetNormRatio;
		}
		opts.crop = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
	}

	function seekViewer(seconds: number) {
		currentTime = Math.max(0, Math.min(seconds, duration || seconds));
		if (mediaEl && Number.isFinite(seconds)) {
			try {
				mediaEl.currentTime = Math.max(0, Math.min(seconds, mediaEl.duration || seconds));
			} catch {
				// ignore before metadata is ready
			}
		}
	}

	function onMediaTimeUpdate(e: Event) {
		const el = e.currentTarget as HTMLMediaElement;
		currentTime = el.currentTime;
		if (!isVideoToImage && duration > 0 && opts.trimEnd > opts.trimStart && el.currentTime >= opts.trimEnd + 0.02 && !el.paused) {
			el.pause();
			el.currentTime = opts.trimEnd;
			currentTime = opts.trimEnd;
		}
	}

	function toggleCrop() {
		if (!cropMode) {
			if (!opts.crop) opts.crop = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
			cropMode = true;
			refreshFrozenFrame();
		} else {
			cropMode = false;
			if (!rotateMode) frozenFrameUrl = null;
		}
	}

	function resetCrop() {
		opts.crop = null;
		cropAspect = 'free';
		cropMode = false;
		if (!rotateMode) frozenFrameUrl = null;
	}

	function toggleRotate() {
		rotateMode = !rotateMode;
		if (rotateMode) refreshFrozenFrame();
		else if (!cropMode) frozenFrameUrl = null;
	}

	function setRotate(deg: number) {
		opts.rotate = Math.max(-180, Math.min(180, Math.round(deg)));
		if (cropMode && cropAspect !== 'free') applyCropAspect(cropAspect);
		if (cropMode || rotateMode) refreshFrozenFrame();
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
					const detected = detectInputKind(f, media);
					if (!formatsForInput(detected).includes(opts.format)) {
						opts.format = defaultFormatForInput(detected);
					}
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
		if (options.persist !== false && !isSupportedMediaFile(f)) {
			showToast({
				title: `Unsupported file: ${f.name}`,
				detail: 'Select a video, audio, or supported image.',
				isError: true
			});
			return;
		}
		if (isHeifFile(f)) {
			showToast({ title: `Decoding ${f.name}…`, detail: 'Loading libheif-js on demand' }, 15000);
			try {
				f = await decodeHeifToPng(f);
				toast = null;
			} catch (e) {
				showToast({
					title: `HEIF decode failed`,
					detail: e instanceof Error ? e.message : String(e),
					isError: true
				});
				return;
			}
		}
		const wasEmpty = !hasWorkspace;
		const apply = () => {
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			file = f;
			inputUrl = URL.createObjectURL(f);
			previewError = false;
			currentTime = 0;
			media = { name: f.name, size: f.size, duration: 0 };
			opts.trimStart = 0;
			opts.trimEnd = 0;
			resetOptionsForInput(detectInputKind(f, null));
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

	function openModal(item: { name: string; size: number; url: string; blob?: Blob }) {
		modalItem = item;
		jobModalOpen = true;
	}

	async function openStorageModal(name: string, size: number) {
		const f = await readFromOpfs(name);
		if (!f) return;
		const url = opfsThumbUrls[name] ?? URL.createObjectURL(f);
		if (!opfsThumbUrls[name]) {
			opfsThumbUrls = { ...opfsThumbUrls, [name]: url };
		}
		openModal({ name, size, url, blob: f });
	}

	async function useModalAsSource() {
		if (!modalItem) return;
		const target = modalItem;
		jobModalOpen = false;
		const blob = target.blob;
		const f = blob ? new File([blob], target.name, { type: mimeForFile(target.name) }) : await readFromOpfs(target.name);
		if (f) await handleFile(f, { persist: false });
	}

	async function deleteModalItem() {
		if (!modalItem) return;
		const name = modalItem.name;
		jobModalOpen = false;
		await removeOpfsFile(name);
	}

	function clearFile() {
		withViewTransition(() => {
			if (inputUrl) URL.revokeObjectURL(inputUrl);
			file = null;
			inputUrl = null;
			media = null;
			previewError = false;
			customOutStem = null;
			cropMode = false;
			opts.crop = null;
			opts.rotate = 0;
			probing = false;
			currentTime = 0;
			opts.trimStart = 0;
			opts.trimEnd = 0;
			trimUnit = 'time';
		});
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
		const desiredOut = baseArgs.at(-1) || outName;
		const targetOut = uniqueFileName(desiredOut, storage.files.map((f) => f.name));
		const execArgs = targetOut === desiredOut ? baseArgs : [...baseArgs.slice(0, -1), targetOut];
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
			const ret = await inst.exec(execArgs, -1, { signal: controller.signal });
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
			await saveToOpfs(targetOut, blob, 'output');
			lastFinishedName = targetOut;
			await refreshStorage();
			showToast({
				title: `Saved ${targetOut}`,
				detail: formatBytes(blob.size),
				item: { name: targetOut, size: blob.size, url, blob }
			});
			return {
				id,
				inputName: file.name,
				outputName: targetOut,
				size: blob.size,
				elapsedSec,
				args: execArgs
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
	function onWindowKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || !hasWorkspace || jobModalOpen) return;
		const active = document.activeElement;
		if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.getAttribute('role') === 'combobox')) {
			return;
		}
		if (document.querySelector('.mono-popover')) return;
		clearFile();
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="mx-auto flex min-h-screen max-w-[1140px] flex-col px-4 py-2.5 min-[1120px]:h-screen min-[1120px]:overflow-hidden">
	<!-- Header -->
	<header class="panel mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-3 px-3.5 py-2">
		<div class="flex items-center gap-2.5">
			<button
				type="button"
				onclick={() => hasWorkspace && clearFile()}
				title={hasWorkspace ? 'Return to dropzone (Esc)' : undefined}
				class="flex items-center gap-2 text-[13px] font-semibold tracking-tight text-zinc-50 transition-colors {hasWorkspace ? 'hover:text-white' : 'cursor-default'}"
			>
				<svg viewBox="0 0 32 32" class="h-5 w-5 shrink-0" fill="none" aria-hidden="true">
					<rect width="32" height="32" rx="6" fill="#18181b" stroke="#3f3f46" />
					<path
						d="M8 9h5.5L8 15v2.5L17.5 9H24l-14.5 14H15l9-8.5V17l-6.5 6H24"
						stroke="#fafafa"
						stroke-width="2.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
				<span>ffmpeg.wasm</span>
			</button>
		</div>
		<div class="flex items-center gap-2">
			<span class="pill min-w-[10.5rem] justify-center gap-2 tabular-nums">
				<span>v0.13</span>
				{#if memLabel}
					<span class="text-zinc-500">{memLabel}</span>
				{/if}
			</span>
			<div class="flex items-center rounded-[5px] border border-white/[0.08] bg-zinc-900 p-0.5" role="group" aria-label="Core selector">
				{#each cores as kind}
					{@const avail = coreAvailable(kind)}
					<div class="group relative">
						<button
							type="button"
							disabled={!avail.ok || loadingCore}
							onclick={() => selectCore(kind)}
							class="w-11 rounded-[3px] py-0.5 text-center text-[10px] font-medium tracking-[0.04em] uppercase transition-colors {coreKind === kind
								? 'bg-zinc-100 text-zinc-950'
								: 'text-zinc-400 hover:text-zinc-100'} disabled:cursor-not-allowed disabled:opacity-30"
						>
							{kind}
						</button>
						<div
							role="tooltip"
							class="pointer-events-none invisible absolute top-full right-0 z-30 mt-2 w-64 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[10px] leading-relaxed text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
						>
							<span class="font-medium text-zinc-100">{kind.toUpperCase()}</span>
							<span class="text-zinc-500"> · {CORE_META[kind].sizeLabel}</span>
							<div class="mt-0.5 text-zinc-400">{avail.ok ? CORE_TOOLTIP[kind] : avail.reason}</div>
						</div>
					</div>
				{/each}
			</div>
		</div>
	</header>

	<input
		bind:this={fileInput}
		type="file"
		accept={ACCEPT_MEDIA}
		class="hidden"
		onchange={(e) => {
			const el = e.currentTarget as HTMLInputElement;
			handleFile(el.files?.[0]);
			el.value = '';
		}}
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
				<div class="text-[14px] font-medium text-zinc-100">Drop video, audio, or image</div>
			</button>

			{#if storage.files.length > 0}
				<section class="panel px-4 py-3">
					<div class="mb-2 flex items-center justify-between">
						<span class="flex items-baseline gap-2.5 text-[11px] font-medium text-zinc-200">
							<span>Saved in OPFS</span>
							<span class="font-normal tabular-nums text-zinc-500">{storage.files.length}</span>
							<span class="font-normal tabular-nums text-zinc-500">{formatBytes(totalSavedBytes)}</span>
						</span>
						<button type="button" class="text-[10px] text-zinc-500 transition-colors hover:text-zinc-200" onclick={evictAllOpfs}>
							evict all
						</button>
					</div>
					<div class="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
						{#each storage.files as item (item.name)}
							<div class="flex items-center justify-between gap-2 rounded-[5px] px-2.5 py-2 transition-colors hover:bg-zinc-900/70">
								<button
									type="button"
									class="min-w-0 flex-1 text-left"
									onclick={() => loadOpfsFile(item.name)}
								>
									<div class="truncate text-[11px] text-zinc-200">{item.name}</div>
									<div class="mt-0.5 text-[10px] tabular-nums text-zinc-500">{formatBytes(item.size)}</div>
								</button>
								<button
									type="button"
									aria-label={`Delete ${item.name}`}
									class="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
									onclick={() => removeOpfsFile(item.name)}
								>
									<Trash class="h-3.5 w-3.5" />
								</button>
							</div>
						{/each}
					</div>
				</section>
			{/if}
		</main>
	{:else}
		<!-- Active 2-column workspace (fits within single desktop viewport) -->
		<main class="panel-enter flex flex-col gap-3 min-[1120px]:grid min-[1120px]:min-h-0 min-[1120px]:flex-1 min-[1120px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] min-[1120px]:items-stretch">
			<!-- Left column: Viewer + trim + controls -->
			<div class="flex flex-col gap-2 min-[1120px]:min-h-0 min-[1120px]:overflow-y-auto">
				<!-- Media Viewer / Dropzone Card -->
				<section
					class="panel viewer-enter shrink-0 p-2.5 transition-colors {dragging ? 'border-zinc-200 bg-zinc-900' : ''}"
					aria-label="Media viewer"
					ondragover={(e) => {
						e.preventDefault();
						dragging = true;
					}}
					ondragleave={() => (dragging = false)}
					ondrop={onDrop}
				>
					<div class="mb-1.5 flex items-start justify-between gap-3">
						<button
							type="button"
							onclick={() => fileInput?.click()}
							title="Click to replace file (or drop a new one)"
							class="min-w-0 text-left"
						>
							<div class="truncate text-[12px] font-medium text-zinc-100 hover:text-white">{viewerName}</div>
							<div class="mt-0.5 flex flex-wrap gap-x-2.5 text-[10px] tabular-nums text-zinc-400">
								{#if file}
									<span>{formatBytes(file.size)}</span>
									{#if inputKind !== 'image' && media?.duration}
										<span>{formatTime(media.duration)}</span>
									{/if}
									{#if media?.width && media?.height}
										<span>{media.width}×{media.height}</span>
									{/if}
									{#if inputKind !== 'image' && media?.fps}
										<span>{media.fps} fps</span>
									{/if}
									{#if probing}
										<span class="text-zinc-500">probing…</span>
									{/if}
								{/if}
							</div>
						</button>
						<div class="flex shrink-0 flex-wrap justify-end gap-1.5">
							{#if canTransform}
								<button
									type="button"
									class={cropMode || hasCrop ? 'btn h-7 border-white/[0.28] text-zinc-50' : 'btn-ghost h-7'}
									onclick={toggleCrop}
								>
									<Crop class="h-3 w-3 {cropMode || hasCrop ? 'text-zinc-200' : 'text-zinc-500'}" />
									<span>Crop</span>
								</button>
								<button
									type="button"
									class={rotateMode || opts.rotate !== 0 ? 'btn h-7 border-white/[0.28] text-zinc-50' : 'btn-ghost h-7'}
									onclick={toggleRotate}
								>
									<RotateCw class="h-3 w-3 {rotateMode || opts.rotate !== 0 ? 'text-zinc-200' : 'text-zinc-500'}" />
									<span class="tabular-nums">Rotate{opts.rotate ? ` ${opts.rotate}°` : ''}</span>
								</button>
							{/if}
						</div>
					</div>

					<!-- Actual media viewer: steady fixed height so Crop / Rotate never shrink it -->
					{#if viewerUrl}
						<div class="flex {viewerKind === 'audio' ? '' : 'h-[min(32vh,228px)] min-[1120px]:h-[212px]'} items-center justify-center overflow-hidden rounded-[5px] bg-black">
							{#key viewerUrl}
								{#if previewError}
									<div class="flex h-full w-full flex-col items-center justify-center gap-1 px-4 text-center text-[11px] text-zinc-400">
										<div>Browser can’t decode preview for this format/codec</div>
										<div class="text-[10px] text-zinc-500">Export to mp4 or webm to watch it here</div>
									</div>
								{:else if viewerKind === 'image'}
									<div class="relative flex h-full max-w-full items-center justify-center leading-none">
										<img
											src={viewerUrl}
											alt={viewerName}
											style="transform: rotate({Math.max(-180, Math.min(180, Number.isFinite(opts.rotate) ? opts.rotate : 0))}deg);"
											class="block max-h-full max-w-full object-contain"
											onerror={() => (previewError = true)}
										/>
										{#if cropMode && opts.crop}
											<CropOverlay
												bind:crop={opts.crop}
												naturalWidth={rotatedDims?.width}
												naturalHeight={rotatedDims?.height}
												aspectRatio={cropAspectRatio}
											/>
										{/if}
									</div>
								{:else if viewerKind === 'audio'}
									<div class="w-full p-3">
										<audio
											bind:this={mediaEl}
											src={viewerUrl}
											controls
											preload="metadata"
											class="w-full"
											ontimeupdate={onMediaTimeUpdate}
											onerror={() => (previewError = true)}
										></audio>
									</div>
								{:else}
									<div class="relative flex h-full max-w-full items-center justify-center leading-none">
										<!-- svelte-ignore a11y_media_has_caption -->
										<video
											bind:this={mediaEl}
											src={viewerUrl}
											controls={!(cropMode || rotateMode)}
											playsinline
											preload="metadata"
											class="block max-h-full max-w-full bg-black object-contain {(cropMode || rotateMode) && frozenFrameUrl ? 'invisible' : ''}"
											ontimeupdate={onMediaTimeUpdate}
											onloadeddata={() => {
												if (cropMode || rotateMode) refreshFrozenFrame();
											}}
											onerror={() => (previewError = true)}
										></video>
										{#if (cropMode || rotateMode) && frozenFrameUrl}
											<img
												src={frozenFrameUrl}
												alt="Current frame"
												class="pointer-events-none absolute inset-0 h-full w-full bg-black object-contain"
											/>
										{/if}
										{#if cropMode && opts.crop}
											<CropOverlay
												bind:crop={opts.crop}
												naturalWidth={rotatedDims?.width}
												naturalHeight={rotatedDims?.height}
												aspectRatio={cropAspectRatio}
											/>
										{/if}
									</div>
								{/if}
							{/key}
						</div>
					{/if}

					<!-- Inline Crop preset bar (hairline separation, no nested card border) -->
					{#if cropMode && canTransform}
						<div class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2">
							<div class="flex flex-wrap items-center gap-1">
								{#each aspectPresets as preset}
									<button
										type="button"
										onclick={() => applyCropAspect(preset.id)}
										class="rounded-[4px] px-2 py-0.5 text-[10px] font-medium transition-colors {cropAspect === preset.id
											? 'bg-zinc-100 text-zinc-950'
											: 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'}"
									>
										{preset.label}
									</button>
								{/each}
							</div>
							<div class="flex items-center gap-2.5">
								{#if cropPixelSummary}
									<span class="text-[10px] tabular-nums text-zinc-400">{cropPixelSummary}</span>
								{/if}
								<button type="button" class="text-[10px] text-zinc-500 transition-colors hover:text-zinc-100" onclick={resetCrop}>
									reset
								</button>
							</div>
						</div>
					{/if}

					<!-- Inline Rotate angle bar (hairline separation, no nested card border) -->
					{#if rotateMode && canTransform}
						<div class="mt-2 flex items-center gap-2 border-t border-white/[0.07] pt-2">
							<button type="button" class="btn-ghost h-6 px-2 py-0 text-[10px]" onclick={() => setRotate(opts.rotate - 90)}>−90°</button>
							<input
								type="range"
								min="-180"
								max="180"
								step="1"
								value={opts.rotate}
								aria-label="Rotation angle"
								oninput={(e) => setRotate(Number((e.currentTarget as HTMLInputElement).value))}
								class="w-full"
							/>
							<button type="button" class="btn-ghost h-6 px-2 py-0 text-[10px]" onclick={() => setRotate(opts.rotate + 90)}>+90°</button>
							<span class="w-10 text-right text-[10px] tabular-nums text-zinc-200">{opts.rotate}°</span>
							{#if opts.rotate !== 0}
								<button type="button" class="text-[10px] text-zinc-500 transition-colors hover:text-zinc-100" onclick={() => setRotate(0)}>reset</button>
							{/if}
						</div>
					{/if}

					<!-- Monochrome Trim Bar (reserved immediately for timed media so ffprobe causes zero layout shift) -->
					{#if viewerKind !== 'image'}
						{@const trimReady = duration > 0}
						<div class="mt-2 border-t border-white/[0.06] pt-1.5 transition-opacity duration-150 {trimReady ? 'opacity-100' : 'pointer-events-none opacity-45'}">
							{#if isVideoToImage}
								<div class="flex h-[50px] items-center justify-between text-[10px] text-zinc-400">
									<span>Extracting frame at <span class="tabular-nums text-zinc-100">{formatTime(currentTime)}</span></span>
									<span class="text-zinc-500">scrub video to pick frame</span>
								</div>
							{:else}
								<div class="relative h-5 select-none">
									<div class="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded bg-zinc-800"></div>
									<div
										class="absolute top-1/2 h-[3px] -translate-y-1/2 rounded bg-zinc-100"
										style="left: {trimLeftPct}%; right: {100 - trimRightPct}%"
									></div>
									{#if currentTime > 0.01}
										<div
											class="pointer-events-none absolute top-1/2 h-3.5 w-[2px] -translate-y-1/2 bg-zinc-400"
											style="left: {playheadPct}%"
										></div>
									{/if}
									<input
										type="range"
										min="0"
										max={trimReady ? duration : 1}
										step={trimStep}
										disabled={!trimReady}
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
										max={trimReady ? duration : 1}
										step={trimStep}
										disabled={!trimReady}
										bind:value={opts.trimEnd}
										oninput={() => {
											if (opts.trimEnd <= opts.trimStart) opts.trimEnd = Math.min(duration, opts.trimStart + trimStep);
											seekViewer(opts.trimEnd);
										}}
										aria-label="Trim end"
										class="trim-range pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent"
									/>
								</div>
								<div class="mt-1 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[11px] text-zinc-400">
									<label class="flex items-center gap-1.5 justify-self-start">
										<span class="text-zinc-500">in</span>
										<input
											type="text"
											inputmode="decimal"
											disabled={!trimReady}
											value={formatTrimValue(opts.trimStart)}
											aria-label="Trim start value"
											onblur={(e) => commitTrimInput('start', e.currentTarget as HTMLInputElement)}
											onkeydown={(e) => {
												if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
											}}
											class="w-[6.75rem] rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-center text-[11px] tabular-nums text-zinc-200 outline-none focus:border-zinc-500"
										/>
									</label>

									{#if viewerKind !== 'audio'}
										<div class="flex items-center justify-self-center rounded border border-zinc-800 bg-zinc-900 p-0.5" role="group" aria-label="Trim display unit">
											<button
												type="button"
												disabled={!probedFps}
												onclick={() => (trimUnit = 'time')}
												class="w-12 rounded-[2px] py-0.5 text-center text-[10px] font-medium transition-colors {activeTrimUnit === 'time'
													? 'bg-zinc-100 text-zinc-950'
													: 'text-zinc-400 hover:text-zinc-100'}"
											>
												time
											</button>
											<button
												type="button"
												disabled={!probedFps}
												onclick={() => (trimUnit = 'frame')}
												class="w-12 rounded-[2px] py-0.5 text-center text-[10px] font-medium transition-colors {activeTrimUnit === 'frame'
													? 'bg-zinc-100 text-zinc-950'
													: 'text-zinc-400 hover:text-zinc-100'}"
											>
												frame
											</button>
										</div>
									{:else}
										<div></div>
									{/if}

									<label class="flex items-center gap-1.5 justify-self-end">
										<span class="text-zinc-500">out</span>
										<input
											type="text"
											inputmode="decimal"
											disabled={!trimReady}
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
							{/if}
						</div>
					{/if}
				</section>

				<!-- Unified adaptive controls panel -->
				<section class="panel shrink-0 space-y-2 p-2.5">
					<div class="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2">
						<div>
							<label class="field-label mb-1 flex h-5 items-center" for="fmt">Format</label>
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
										<div class="flex items-center rounded-[5px] border border-white/[0.08] bg-zinc-900 p-0.5" role="group" aria-label="Quality mode">
											<div class="group relative flex">
												<button
													type="button"
													title="CRF is a measure of quality degradation, versus just pinning to an expected size"
													onclick={() => (opts.qualityMode = 'crf')}
													class="w-9 rounded-[3px] py-0.5 text-center text-[9px] leading-none font-medium tracking-[0.04em] uppercase transition-colors {opts.qualityMode === 'crf'
														? 'bg-zinc-100 text-zinc-950'
														: 'text-zinc-500 hover:text-zinc-200'}"
												>
													crf
												</button>
												<div
													role="tooltip"
													class="pointer-events-none invisible absolute right-0 bottom-full z-30 mb-1.5 w-60 rounded-lg border border-white/[0.14] bg-[#141418] px-2.5 py-1.5 text-[10px] leading-relaxed text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
												>
													CRF is a measure of quality degradation, versus just pinning to an expected size
												</div>
											</div>
											<button
												type="button"
												onclick={() => (opts.qualityMode = 'size')}
												class="w-9 rounded-[3px] py-0.5 text-center text-[9px] leading-none font-medium tracking-[0.04em] uppercase transition-colors {opts.qualityMode === 'size'
													? 'bg-zinc-100 text-zinc-950'
													: 'text-zinc-500 hover:text-zinc-200'}"
											>
												mb
											</button>
										</div>
									{/if}
								</div>
								<div class="flex h-[30px] items-center">
									{#if outIsLossyImage}
										<div class="flex w-full items-center gap-2.5">
											<input id="img-q" type="range" min="1" max="100" step="1" bind:value={opts.imageQuality} class="w-full" />
											<span class="w-8 text-right text-[11px] tabular-nums text-zinc-200">{opts.imageQuality}%</span>
										</div>
									{:else if opts.qualityMode === 'crf'}
										<div class="flex w-full items-center gap-2.5">
											<input
												id="crf"
												type="range"
												min="14"
												max="40"
												step="1"
												value={54 - opts.crf}
												aria-valuetext={`CRF ${opts.crf}`}
												title={`CRF ${opts.crf} (drag right for higher quality / larger file)`}
												oninput={(e) => (opts.crf = 54 - Number((e.currentTarget as HTMLInputElement).value))}
												class="w-full"
											/>
											<span class="w-6 text-right text-[11px] tabular-nums text-zinc-200">{opts.crf}</span>
										</div>
									{:else}
										<div class="relative w-full">
											<input
												id="target-mb"
												type="number"
												min="0.5"
												step="0.5"
												class="field h-[30px] pr-9"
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
								<label class="field-label mb-1 flex h-5 items-center" for="res">Resolution</label>
								{#if resMode === 'custom'}
									<div class="flex h-[30px] items-center gap-1.5">
										<input
											id="res"
											type="number"
											min="2"
											step="2"
											placeholder="W"
											aria-label="Custom width"
											bind:value={customW}
											oninput={updateCustomRes}
											class="field h-[30px] min-w-0 flex-1 py-0 px-2 text-center tabular-nums"
										/>
										<span class="shrink-0 text-[11px] text-zinc-500">×</span>
										<input
											type="number"
											min="2"
											step="2"
											placeholder="auto"
											aria-label="Custom height"
											bind:value={customH}
											oninput={updateCustomRes}
											class="field h-[30px] min-w-0 flex-1 py-0 px-2 text-center tabular-nums"
										/>
										<button type="button" aria-label="Use preset resolution" class="btn-ghost h-[30px] w-[30px] shrink-0 p-0" onclick={exitCustomRes}>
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
								<label class="field-label mb-1 flex h-5 items-center" for="fps">FPS</label>
								{#if fpsMode === 'custom'}
									<div class="flex h-[30px] items-center gap-1.5">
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
											class="field h-[30px] min-w-0 flex-1 py-0 tabular-nums"
										/>
										<button type="button" aria-label="Use preset FPS" class="btn-ghost h-[30px] w-[30px] shrink-0 p-0" onclick={exitCustomFps}>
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
								<label class="field-label mb-1 flex h-5 items-center" for="audio">Audio</label>
								<MonoSelect id="audio" bind:value={opts.audio} options={audioSelectOptions} ariaLabel="Audio" />
							</div>
						{/if}

						{#if outIsGif}
							<div>
								<label class="field-label mb-1 flex h-5 items-center" for="gif-fps">GIF FPS</label>
								<input id="gif-fps" type="number" min="4" max="30" step="1" class="field h-[30px] tabular-nums" bind:value={opts.gifFps} />
							</div>
							<div class="flex items-end pb-1">
								<label class="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
									<input type="checkbox" bind:checked={opts.gifPalette} />
									<span>Two-pass palette (sharper)</span>
								</label>
							</div>
						{/if}

						{#if showCodec}
							<div>
								<label class="field-label mb-1 flex h-5 items-center" for="vcodec">Codec</label>
								<MonoSelect id="vcodec" bind:value={opts.videoCodec} options={codecOptions} ariaLabel="Codec" />
							</div>
						{/if}
					</div>

					<!-- Editable output filename + estimated size -->
					<div>
						<div class="mb-1 flex h-5 items-center justify-between">
							<label class="text-[11px] text-zinc-400" for="out-stem">Output</label>
							{#if estimatedBytes !== null}
								<span class="text-[10px] tabular-nums text-zinc-500">est. ~{formatBytes(estimatedBytes)}</span>
							{/if}
						</div>
						<div class="flex h-[30px] items-center rounded-[5px] border border-white/[0.09] bg-zinc-900/90 focus-within:border-zinc-400">
							<input
								id="out-stem"
								type="text"
								value={customOutStem ?? defaultOutStem}
								oninput={(e) => (customOutStem = (e.currentTarget as HTMLInputElement).value)}
								placeholder={defaultOutStem}
								class="h-full min-w-0 flex-1 bg-transparent px-2.5 text-[12px] text-zinc-100 outline-none"
							/>
							<span class="shrink-0 pr-2.5 text-[12px] text-zinc-500">.{opts.format}</span>
						</div>
					</div>

					<!-- Action row: matched heights + breathing room from Output above -->
					<div class="flex items-center gap-2 pt-2.5">
						<button
							type="button"
							class="btn-primary h-[30px] flex-1 whitespace-nowrap py-0"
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
								class="pointer-events-none invisible absolute right-0 bottom-full z-20 mb-2 w-[26rem] max-w-[85vw] rounded-lg border border-white/[0.14] bg-[#141418] px-3 py-2 text-[10px] leading-relaxed break-words text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
							>
								{generatedCmd}
							</div>
							<button type="button" class="btn h-[30px] px-3.5 py-0 text-[12px] font-medium" onclick={copyCmd}>
								{#if copied}
									<Check class="h-3.5 w-3.5 text-zinc-200" />
									<span>Copied</span>
								{:else}
									<Copy class="h-3.5 w-3.5 text-zinc-400" />
									<span>Copy cmd</span>
								{/if}
							</button>
						</div>
					</div>
				</section>

				<!-- Compact collapsible logs underneath conversion controls (absorbs remaining vertical slack when open) -->
				<section class="panel flex flex-col {logsOpen ? 'min-h-0 flex-1' : 'shrink-0'}">
					<button
						type="button"
						onclick={() => (logsOpen = !logsOpen)}
						class="flex items-center justify-between gap-2 rounded-lg px-3.5 py-1.5 text-left text-[10px] text-zinc-500 outline-none transition-colors hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-zinc-400 focus-visible:ring-inset"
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
							<span class="shrink-0 tabular-nums text-zinc-600">{logs.length}</span>
						{/if}
					</button>
					{#if logsOpen}
						<div class="flex min-h-0 flex-1 flex-col border-t border-white/[0.07]">
							<div class="flex justify-end px-3.5 pt-1.5">
								<button type="button" class="text-[10px] text-zinc-500 transition-colors hover:text-zinc-200" onclick={() => (logs = [])}>
									clear
								</button>
							</div>
							<div bind:this={logEl} class="min-h-12 flex-1 overflow-y-auto px-3.5 pt-1 pb-2.5 text-[10px] leading-relaxed text-zinc-400">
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

			<!-- Right column: stacks cleanly below when narrower than 1120px, bounded to left column height on wide desktop -->
			<div class="min-[1120px]:relative min-[1120px]:min-h-0">
				<div class="flex max-h-[520px] flex-col gap-4 min-[1120px]:absolute min-[1120px]:inset-0 min-[1120px]:max-h-none">
					{#if visibleJobs.length > 0}
					<section class="panel flex shrink-0 flex-col">
						<div class="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2">
							<span class="text-[11px] font-medium text-zinc-100">Active jobs</span>
							<span class="text-[10px] tabular-nums text-zinc-500">{visibleJobs.length}</span>
						</div>
						<div class="divide-y divide-white/[0.06]">
							{#each visibleJobs as job (job.id)}
								<div class="px-3 py-2.5">
									<div class="flex items-center gap-2.5">
										<div class="min-w-0 flex-1">
											<div class="truncate text-[11px] text-zinc-100">{job.outputName}</div>
											{#if job.status === 'error'}
												<div class="mt-0.5 text-[10px] text-zinc-400">error: {job.error}</div>
											{/if}
										</div>
										{#if job.status === 'running'}
											<button type="button" class="btn-ghost shrink-0" onclick={() => cancelJob(job)}>
												<X class="h-3 w-3" />
												<span>cancel</span>
											</button>
										{:else}
											<button
												type="button"
												class="btn-ghost shrink-0"
												onclick={() => (jobs = jobs.filter((j) => j.id !== job.id))}
											>
												dismiss
											</button>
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
						</div>
					</section>
				{/if}

				<!-- OPFS Storage (fills right column height to match left workspace) -->
				<section class="panel flex min-h-0 flex-1 flex-col">
					<div class="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-3.5 py-2.5">
						<div class="group relative min-w-0">
							<span class="flex cursor-help items-baseline gap-2 text-[11px] font-medium text-zinc-100">
								<span>In-Browser Storage</span>
								<span class="font-normal tabular-nums text-zinc-500">{formatBytes(totalSavedBytes)}</span>
							</span>
							<div class="mt-0.5 text-[10px] text-zinc-500">nothing is uploaded</div>
							<div
								role="tooltip"
								class="pointer-events-none invisible absolute top-full left-0 z-30 mt-2 w-72 rounded-lg border border-white/[0.14] bg-[#141418] px-3 py-2 text-[10px] leading-relaxed text-zinc-200 opacity-0 shadow-lg transition-opacity duration-100 group-hover:visible group-hover:opacity-100"
							>
								This prototype uses OPFS (Origin Private File System) and stores files locally on your computer without uploading them. Click “evict all” or the trash icons to free space. Files survive refreshes, but stay in this browser and device.
							</div>
						</div>
						{#if storage.files.length > 0}
							<button type="button" class="shrink-0 text-[10px] text-zinc-500 transition-colors hover:text-zinc-200" onclick={evictAllOpfs}>
								evict all
							</button>
						{/if}
					</div>
					<div class="min-h-0 flex-1 divide-y divide-white/[0.06] overflow-y-auto">
						{#if !storage.supported}
							<div class="px-4 py-6 text-center text-[11px] text-zinc-500">OPFS unavailable in this browser</div>
						{:else if storage.files.length === 0}
							<div class="px-4 py-6 text-center text-[11px] text-zinc-500">Saved media appears here</div>
						{:else}
							{#each storage.files as item (item.name)}
								{@const kind = mediaKindFromName(item.name)}
								{@const thumb = opfsThumbUrls[item.name]}
								<div class="flex items-center gap-3 px-3.5 py-2.5 transition-colors {lastFinishedName === item.name
									? 'bg-zinc-900/90 ring-1 ring-inset ring-zinc-100'
									: file?.name === item.name
										? 'bg-zinc-900'
										: 'hover:bg-zinc-900/50'}">
									<button
										type="button"
										aria-label={`Preview ${item.name}`}
										onclick={() => {
											if (lastFinishedName === item.name) lastFinishedName = null;
											openStorageModal(item.name, item.size);
										}}
										class="flex h-[56px] w-[56px] shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-black"
									>
										{#if kind === 'audio'}
											<Volume2 class="h-5 w-5 text-zinc-500" />
										{:else if kind === 'other'}
											<FileIcon class="h-5 w-5 text-zinc-600" />
										{:else if thumb && kind === 'image'}
											<img src={thumb} alt={item.name} class="h-full w-full object-cover" />
										{:else if thumb && kind === 'video'}
											<!-- svelte-ignore a11y_media_has_caption -->
											<video src={`${thumb}#t=0.5`} muted playsinline preload="metadata" class="h-full w-full object-cover"></video>
										{:else}
											<span class="text-[9px] text-zinc-600">…</span>
										{/if}
									</button>
									<button
										type="button"
										class="min-w-0 flex-1 text-left"
										onclick={() => {
											if (lastFinishedName === item.name) lastFinishedName = null;
											openStorageModal(item.name, item.size);
										}}
									>
										<div class="truncate text-[12px] text-zinc-100">{item.name}</div>
										<div class="mt-0.5 text-[10px] tabular-nums text-zinc-500">{formatBytes(item.size)}</div>
									</button>
									<button
										type="button"
										aria-label={`Delete ${item.name}`}
										class="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
										onclick={() => removeOpfsFile(item.name)}
									>
										<Trash class="h-3.5 w-3.5" />
									</button>
								</div>
							{/each}
						{/if}
					</div>
				</section>
				</div>
			</div>
		</main>
	{/if}
</div>

<!-- Monochrome toast (export complete / unsupported file) -->
{#if toast}
	<div
		role="status"
		aria-live="polite"
		class="toast-enter fixed right-4 bottom-4 z-50 flex max-w-[min(92vw,380px)] items-center gap-3 rounded border {toast.isError
			? 'border-zinc-500'
			: 'border-zinc-700'} bg-zinc-950 px-3.5 py-2.5 shadow-2xl"
	>
		<div class="min-w-0 flex-1">
			<div class="truncate text-[11px] font-medium text-zinc-100">{toast.title}</div>
			{#if toast.detail}
				<div class="mt-0.5 text-[10px] tabular-nums text-zinc-400">{toast.detail}</div>
			{/if}
		</div>
		{#if toast.item}
			<div class="flex shrink-0 items-center gap-1.5">
				<button
					type="button"
					class="btn-ghost h-7 px-2.5 py-0 text-[11px] font-medium"
					onclick={() => {
						if (toast?.item) openModal(toast.item);
						toast = null;
					}}
				>
					View
				</button>
				<a class="btn-primary h-7 px-2.5 py-0 text-[11px] font-medium" href={toast.item.url} download={toast.item.name}>
					<Download class="h-3 w-3" />
					<span>Save</span>
				</a>
			</div>
		{/if}
		<button
			type="button"
			aria-label="Dismiss notification"
			class="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-100"
			onclick={() => (toast = null)}
		>
			<X class="h-3 w-3" />
		</button>
	</div>
{/if}

<!-- Job preview modal (opens above workspace when clicking a completed job) -->
<Dialog.Root bind:open={jobModalOpen}>
	<Dialog.Portal>
		<Dialog.Overlay class="modal-overlay fixed inset-0 z-40 bg-black/80 backdrop-blur-[2px]" />
		<Dialog.Content
			class="modal-content fixed top-1/2 left-1/2 z-50 w-[min(92vw,760px)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-white/[0.14] bg-[#141418] p-4 shadow-2xl outline-none"
		>
			{#if modalItem && modalItem.url}
				<div class="mb-3 flex items-start justify-between gap-3">
					<div class="min-w-0">
						<Dialog.Title class="truncate text-[13px] font-medium text-zinc-100">
							{modalItem.name}
						</Dialog.Title>
						<Dialog.Description class="mt-0.5 text-[11px] tabular-nums text-zinc-400">
							{formatBytes(modalItem.size)}
						</Dialog.Description>
					</div>
					<Dialog.Close aria-label="Close preview" class="btn-ghost h-7 w-7 shrink-0 p-0">
						<X class="h-3.5 w-3.5" />
					</Dialog.Close>
				</div>

				<div class="overflow-hidden rounded-[5px] bg-black">
					{#key modalItem.url}
						{#if modalKind === 'image'}
							<img src={modalItem.url} alt={modalItem.name} class="mx-auto block max-h-[55vh] max-w-full object-contain" />
						{:else if modalKind === 'audio'}
							<div class="p-6">
								<audio src={modalItem.url} controls preload="metadata" class="w-full"></audio>
							</div>
						{:else if modalKind === 'other'}
							<div class="flex h-40 flex-col items-center justify-center gap-2 text-[11px] text-zinc-500">
								<FileIcon class="h-6 w-6" />
								<span>No preview available for this file type</span>
							</div>
						{:else}
							<!-- svelte-ignore a11y_media_has_caption -->
							<video src={modalItem.url} controls playsinline preload="metadata" class="mx-auto block max-h-[55vh] max-w-full bg-black object-contain"></video>
						{/if}
					{/key}
				</div>

				<div class="mt-4 flex flex-wrap items-center justify-between gap-2">
					<button type="button" class="btn-ghost h-[30px] px-3 py-0 text-[12px] font-medium text-zinc-400 hover:text-zinc-100" onclick={deleteModalItem}>
						<Trash class="h-3.5 w-3.5 text-zinc-500" />
						<span>Delete</span>
					</button>
					<div class="flex items-center gap-2">
						<button type="button" class="btn h-[30px] px-3.5 py-0 text-[12px] font-medium" onclick={useModalAsSource}>
							Use as source
						</button>
						<a class="btn-primary h-[30px] px-4 py-0 text-[12px] font-medium" href={modalItem.url} download={modalItem.name}>
							<Download class="h-3.5 w-3.5" />
							<span>Download</span>
						</a>
					</div>
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
