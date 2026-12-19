import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

export type CoreKind = 'st' | 'jspi' | 'mt';
export type InputKind = 'video' | 'audio' | 'image';
export type QualityMode = 'crf' | 'size';

export interface MediaInfo {
	name: string;
	size: number;
	duration: number;
	width?: number;
	height?: number;
	videoCodec?: string;
	audioCodec?: string;
	fps?: number;
}

export interface CropRect {
	x: number; // 0..1 normalized
	y: number; // 0..1 normalized
	w: number; // 0..1 normalized
	h: number; // 0..1 normalized
}

export interface ConvertOptions {
	format: string;
	qualityMode: QualityMode;
	crf: number;
	imageQuality: number;
	targetMb: number;
	resolution: string;
	fps: string;
	audio: string;
	videoCodec: string;
	trimStart: number;
	trimEnd: number;
	crop: CropRect | null;
	rotate: number;
	gifWidth: number;
	gifFps: number;
	gifPalette: boolean;
}

export const CORE_META: Record<CoreKind, { file: string; sizeLabel: string; pkg: string }> = {
	st: { file: 'ffmpeg-core.wasm', sizeLabel: '33 MB', pkg: '@ffmpeg/core' },
	jspi: { file: 'ffmpeg-core-jspi.wasm', sizeLabel: '27 MB', pkg: '@ffmpeg/core' },
	mt: { file: 'ffmpeg-core.wasm', sizeLabel: '31 MB', pkg: '@ffmpeg/core-mt' }
};

export const VIDEO_FORMATS = ['mp4', 'webm', 'mkv', 'mov', 'avi'] as const;
export const AUDIO_FORMATS = ['mp3', 'wav', 'flac', 'ogg', 'opus'] as const;
export const IMAGE_FORMATS_LIST = ['webp', 'png', 'jpg'] as const;

export const FORMATS = [...VIDEO_FORMATS, 'gif', ...AUDIO_FORMATS, ...IMAGE_FORMATS_LIST] as const;

export const VIDEO_OUTPUT_FORMATS = new Set<string>(VIDEO_FORMATS);
export const AUDIO_ONLY_FORMATS = new Set<string>(AUDIO_FORMATS);
export const IMAGE_FORMATS = new Set<string>(IMAGE_FORMATS_LIST);
export const LOSSLESS_AUDIO_FORMATS = new Set<string>(['wav', 'flac']);

export const SUPPORTED_INPUT_EXTS = new Set<string>([
	'mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'ogv', 'flv', 'wmv', 'mpg', 'mpeg', '3gp',
	'mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'wma',
	'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff', 'heic', 'heif'
]);

export const ACCEPT_MEDIA = [
	'video/*',
	'audio/*',
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/gif',
	'image/bmp',
	'image/avif',
	'image/tiff',
	'image/heic',
	'image/heif',
	...Array.from(SUPPORTED_INPUT_EXTS, (e) => `.${e}`)
].join(',');

export function isSupportedMediaFile(file: File): boolean {
	const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
	if (SUPPORTED_INPUT_EXTS.has(ext)) return true;
	if (file.type.startsWith('video/') || file.type.startsWith('audio/')) return true;
	if (
		['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif', 'image/tiff', 'image/heic', 'image/heif'].includes(
			file.type
		)
	) {
		return true;
	}
	return false;
}

export interface AudioOption {
	value: string;
	label: string;
	group: string;
}

export const AUDIO_OPTIONS: AudioOption[] = [
	{ value: 'aac · 320k', label: 'aac · 320k', group: 'AAC' },
	{ value: 'aac · 256k', label: 'aac · 256k', group: 'AAC' },
	{ value: 'aac · 192k', label: 'aac · 192k', group: 'AAC' },
	{ value: 'aac · 128k', label: 'aac · 128k', group: 'AAC' },
	{ value: 'aac · 96k', label: 'aac · 96k', group: 'AAC' },
	{ value: 'aac · 64k', label: 'aac · 64k', group: 'AAC' },
	{ value: 'libmp3lame · 320k', label: 'mp3 · 320k', group: 'MP3' },
	{ value: 'libmp3lame · 256k', label: 'mp3 · 256k', group: 'MP3' },
	{ value: 'libmp3lame · 192k', label: 'mp3 · 192k', group: 'MP3' },
	{ value: 'libmp3lame · 128k', label: 'mp3 · 128k', group: 'MP3' },
	{ value: 'libmp3lame · 96k', label: 'mp3 · 96k', group: 'MP3' },
	{ value: 'libopus · 256k', label: 'opus · 256k', group: 'Opus' },
	{ value: 'libopus · 192k', label: 'opus · 192k', group: 'Opus' },
	{ value: 'libopus · 128k', label: 'opus · 128k', group: 'Opus' },
	{ value: 'libopus · 96k', label: 'opus · 96k', group: 'Opus' },
	{ value: 'libopus · 64k', label: 'opus · 64k', group: 'Opus' },
	{ value: 'libvorbis · q8', label: 'vorbis · q8 (~256k)', group: 'Vorbis' },
	{ value: 'libvorbis · q5', label: 'vorbis · q5 (~160k)', group: 'Vorbis' },
	{ value: 'libvorbis · q3', label: 'vorbis · q3 (~112k)', group: 'Vorbis' },
	{ value: 'flac', label: 'flac (lossless)', group: 'Lossless' },
	{ value: 'pcm_s16le', label: 'wav · pcm 16-bit', group: 'Lossless' },
	{ value: 'copy', label: 'copy (passthrough)', group: 'Other' },
	{ value: 'none', label: 'none (strip audio)', group: 'Other' }
];

export function audioOptionsForFormat(format: string): AudioOption[] {
	if (format === 'mp3') return AUDIO_OPTIONS.filter((o) => o.group === 'MP3' || o.value === 'copy');
	if (format === 'opus') return AUDIO_OPTIONS.filter((o) => o.group === 'Opus' || o.value === 'copy');
	if (format === 'ogg') return AUDIO_OPTIONS.filter((o) => o.group === 'Vorbis' || o.value === 'copy');
	if (format === 'webm') return AUDIO_OPTIONS.filter((o) => o.group === 'Opus' || o.group === 'Vorbis' || o.value === 'copy' || o.value === 'none');
	return AUDIO_OPTIONS;
}

export function detectInputKind(file: File | null, media: MediaInfo | null): InputKind {
	if (!file) return 'video';
	const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
	if ((file.type.startsWith('image/') && !file.type.includes('gif')) || ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'avif'].includes(ext)) {
		return 'image';
	}
	if (media?.videoCodec) return 'video';
	if (media?.audioCodec && !media.videoCodec) return 'audio';
	if (file.type.startsWith('audio/') || AUDIO_ONLY_FORMATS.has(ext) || ['m4a', 'aac', 'wma'].includes(ext)) {
		return 'audio';
	}
	return 'video';
}

export function formatsForInput(kind: InputKind): string[] {
	if (kind === 'audio') return [...AUDIO_FORMATS];
	if (kind === 'image') return [...IMAGE_FORMATS_LIST, 'gif'];
	return [...FORMATS];
}

export function detectBestCore(): CoreKind {
	if (typeof window === 'undefined') return 'st';
	if (window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined') return 'mt';
	if (typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function') return 'jspi';
	return 'st';
}

export function coreAvailable(kind: CoreKind): { ok: boolean; reason?: string } {
	if (typeof window === 'undefined') return { ok: true };
	if (kind === 'mt' && (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')) {
		return { ok: false, reason: 'Requires cross-origin isolation (COOP/COEP).' };
	}
	if (kind === 'jspi' && typeof (WebAssembly as { Suspending?: unknown }).Suspending !== 'function') {
		return { ok: false, reason: 'Browser lacks WebAssembly.Suspending (JSPI).' };
	}
	return { ok: true };
}

function coreURLs(kind: CoreKind): { coreURL: string; wasmURL: string } {
	const customBase = (import.meta.env.PUBLIC_CORE_BASE_URL as string | undefined)?.replace(/\/$/, '');
	const jsName = kind === 'jspi' ? 'ffmpeg-core-jspi.js' : 'ffmpeg-core.js';
	const wasmName = kind === 'jspi' ? 'ffmpeg-core-jspi.wasm' : 'ffmpeg-core.wasm';
	const dir = kind === 'mt' ? 'mt' : 'st';

	if (customBase) {
		return {
			coreURL: `${customBase}/${dir}/${jsName}`,
			wasmURL: `${customBase}/${dir}/${wasmName}`
		};
	}
	return {
		coreURL: `/core/${dir}/${jsName}`,
		wasmURL: `/core/${dir}/${wasmName}`
	};
}

export async function createLoadedFFmpeg(
	kind: CoreKind,
	onLog: (type: 'stdout' | 'stderr', message: string) => void,
	onProgress: (progress: number, timeUs: number) => void
): Promise<FFmpeg> {
	const ffmpeg = new FFmpeg();
	ffmpeg.on('log', ({ type, message }) => onLog(type, message));
	ffmpeg.on('progress', ({ progress, time }) => onProgress(progress, time));
	const { coreURL, wasmURL } = coreURLs(kind);
	const isLocal = coreURL.startsWith('/');
	await ffmpeg.load({
		coreURL: isLocal ? coreURL : await toBlobURL(coreURL, 'text/javascript'),
		wasmURL: isLocal ? wasmURL : await toBlobURL(wasmURL, 'application/wasm')
	});
	return ffmpeg;
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KB', 'MB', 'GB'];
	let n = bytes / 1024;
	let u = 0;
	while (n >= 1024 && u < units.length - 1) {
		n /= 1024;
		u++;
	}
	return `${n.toFixed(n >= 100 ? 0 : 1)} ${units[u]}`;
}

export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '00:00:00.0';
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = seconds % 60;
	const pad = (v: number, w = 2) => String(v).padStart(w, '0');
	return `${pad(h)}:${pad(m)}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

export function parseTime(input: string): number | null {
	const clean = input.trim();
	if (!clean) return null;
	if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
	const parts = clean.split(':');
	if (parts.length < 2 || parts.length > 3) return null;
	const nums = parts.map(Number);
	if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
	if (parts.length === 2) return nums[0] * 60 + nums[1];
	return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function parseProbeJSON(raw: string, file: File): MediaInfo {
	const fallback: MediaInfo = { name: file.name, size: file.size, duration: 0 };
	try {
		const json = JSON.parse(raw) as {
			format?: { duration?: string };
			streams?: Array<{
				codec_type?: string;
				codec_name?: string;
				width?: number;
				height?: number;
				avg_frame_rate?: string;
				r_frame_rate?: string;
			}>;
		};
		const video = json.streams?.find((s) => s.codec_type === 'video');
		const audio = json.streams?.find((s) => s.codec_type === 'audio');
		let fps: number | undefined;
		for (const rate of [video?.avg_frame_rate, video?.r_frame_rate]) {
			if (rate && rate.includes('/')) {
				const [num, den] = rate.split('/').map(Number);
				if (den > 0 && num > 0) {
					fps = Math.round((num / den) * 100) / 100;
					break;
				}
			}
		}
		return {
			name: file.name,
			size: file.size,
			duration: Number(json.format?.duration ?? 0) || 0,
			width: video?.width,
			height: video?.height,
			videoCodec: video?.codec_name,
			audioCodec: audio?.codec_name,
			fps
		};
	} catch {
		return fallback;
	}
}

export function outputNameFor(inputName: string, opts: ConvertOptions): string {
	const stem = inputName.replace(/\.[^.]+$/, '') || 'out';
	return `${stem}_out.${opts.format}`;
}

export function defaultVideoCodec(format: string): string {
	return format === 'webm' ? 'libvpx-vp9' : 'libx264';
}

function parseBitrate(audio: string, fallback: string): string {
	const bit = audio.split('·')[1]?.trim();
	return bit && /^\d+k$/i.test(bit) ? bit : fallback;
}

function parseVorbisQ(audio: string, fallback = '5'): string {
	const m = audio.match(/q(\d+)/i);
	return m ? m[1] : fallback;
}

export function defaultAudioArgs(format: string, audio: string): string[] {
	if (audio === 'none') return ['-an'];
	if (audio === 'copy') return ['-c:a', 'copy'];
	if (format === 'mp3') return ['-c:a', 'libmp3lame', '-b:a', parseBitrate(audio, '192k')];
	if (format === 'opus') return ['-c:a', 'libopus', '-b:a', parseBitrate(audio, '128k')];
	if (format === 'ogg') return ['-c:a', 'libvorbis', '-q:a', parseVorbisQ(audio)];
	if (format === 'flac' || audio === 'flac') return ['-c:a', 'flac'];
	if (format === 'wav' || audio === 'pcm_s16le') return ['-c:a', 'pcm_s16le'];
	if (format === 'webm') {
		if (audio.startsWith('libvorbis')) return ['-c:a', 'libvorbis', '-q:a', parseVorbisQ(audio)];
		return ['-c:a', 'libopus', '-b:a', parseBitrate(audio, '128k')];
	}
	if (audio.startsWith('libvorbis')) return ['-c:a', 'libvorbis', '-q:a', parseVorbisQ(audio)];
	const [codec, bitrate] = audio.split('·').map((s) => s.trim());
	return bitrate ? ['-c:a', codec, '-b:a', bitrate] : ['-c:a', codec];
}

export function resolveResolution(
	resolution: string,
	media: MediaInfo | null
): { width: number; height?: number } | null {
	if (!resolution || resolution === 'original') return null;
	const pct = resolution.match(/^(\d+)%$/);
	if (pct) {
		const ratio = Number(pct[1]) / 100;
		if (ratio <= 0 || !media?.width || !media?.height) return null;
		const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
		return { width: even(media.width * ratio), height: even(media.height * ratio) };
	}
	const wh = resolution.match(/^(\d+)x(\d+)$/i);
	if (wh) {
		const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
		return { width: even(Number(wh[1])), height: even(Number(wh[2])) };
	}
	const wOnly = Number(resolution);
	if (Number.isFinite(wOnly) && wOnly > 0) {
		return { width: Math.max(2, Math.round(wOnly / 2) * 2) };
	}
	return null;
}

export function resolveFps(fps: string, media: MediaInfo | null): number | null {
	if (!fps || fps === 'original') return null;
	const pct = fps.match(/^(\d+)%$/);
	if (pct) {
		if (!media?.fps || media.fps <= 0) return null;
		return Math.round(media.fps * (Number(pct[1]) / 100) * 100) / 100;
	}
	const n = Number(fps);
	return Number.isFinite(n) && n > 0 ? n : null;
}

export function rotatedDimensions(
	width: number | undefined,
	height: number | undefined,
	rotate: number
): { width: number; height: number } | null {
	if (!width || !height) return null;
	const deg = ((rotate % 360) + 360) % 360;
	if (deg === 0 || deg === 180) return { width, height };
	if (deg === 90 || deg === 270) return { width: height, height: width };
	const rad = (deg * Math.PI) / 180;
	const cos = Math.abs(Math.cos(rad));
	const sin = Math.abs(Math.sin(rad));
	const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
	return {
		width: even(width * cos + height * sin),
		height: even(width * sin + height * cos)
	};
}

export function resolveCropFilter(
	crop: CropRect | null,
	media: MediaInfo | null,
	rotate = 0
): string | null {
	const dims = rotatedDimensions(media?.width, media?.height, rotate);
	if (!crop || !dims) return null;
	const full = crop.x <= 0.005 && crop.y <= 0.005 && crop.w >= 0.99 && crop.h >= 0.99;
	if (full) return null;
	const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
	const x = even(Math.max(0, Math.min(0.98, crop.x)) * dims.width);
	const y = even(Math.max(0, Math.min(0.98, crop.y)) * dims.height);
	const w = even(Math.min(dims.width - x, Math.max(2, crop.w * dims.width)));
	const h = even(Math.min(dims.height - y, Math.max(2, crop.h * dims.height)));
	return `crop=${w}:${h}:${x}:${y}`;
}

export function resolveRotateFilter(rotate: number): string | null {
	const norm = ((Math.round(rotate * 100) / 100) % 360 + 360) % 360;
	if (norm === 0) return null;
	if (norm === 90) return 'transpose=1';
	if (norm === 180) return 'transpose=2,transpose=2';
	if (norm === 270) return 'transpose=2';
	const signed = norm > 180 ? norm - 360 : norm;
	const rad = ((signed * Math.PI) / 180).toFixed(4);
	return `rotate=${rad}:ow=rotw(${rad}):oh=roth(${rad}):fillcolor=black`;
}

export function defaultFormatForInput(kind: InputKind): string {
	if (kind === 'audio') return 'mp3';
	if (kind === 'image') return 'webp';
	return 'mp4';
}

export function buildCommandArgs(
	inputName: string,
	outName: string,
	opts: ConvertOptions,
	duration: number,
	inputKind: InputKind = 'video',
	hasAudio = true,
	media: MediaInfo | null = null,
	frameTime?: number
): string[] {
	const args: string[] = [];
	const isVideoToImage = IMAGE_FORMATS.has(opts.format) && inputKind === 'video';
	const trimmed =
		!isVideoToImage &&
		duration > 0 &&
		(opts.trimStart > 0.05 || opts.trimEnd < duration - 0.05) &&
		opts.trimEnd > opts.trimStart;
	if (trimmed) {
		args.push('-ss', opts.trimStart.toFixed(3), '-to', opts.trimEnd.toFixed(3));
	} else if (isVideoToImage && frameTime && frameTime > 0.05) {
		args.push('-ss', frameTime.toFixed(3));
	}
	args.push('-i', inputName);

	const rotateExpr = resolveRotateFilter(opts.rotate);
	const cropExpr = resolveCropFilter(opts.crop, media, opts.rotate);
	const croppedDims = cropExpr
		? (() => {
				const m = cropExpr.match(/^crop=(\d+):(\d+)/);
				return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
			})()
		: rotatedDimensions(media?.width, media?.height, opts.rotate);
	const scaleRefMedia =
		croppedDims && media ? { ...media, width: croppedDims.width, height: croppedDims.height } : media;
	const scaled = resolveResolution(opts.resolution, scaleRefMedia);
	const scaleExpr = scaled
		? scaled.height
			? `scale=${scaled.width}:${scaled.height}`
			: `scale=${scaled.width}:-2`
		: null;
	const targetFps = resolveFps(opts.fps, media);

	// Audio output
	if (AUDIO_ONLY_FORMATS.has(opts.format)) {
		if (inputKind === 'video') args.push('-vn');
		args.push(...defaultAudioArgs(opts.format, opts.audio === 'none' ? 'aac · 192k' : opts.audio));
		args.push(outName);
		return args;
	}

	// GIF output (supports rotate -> crop -> fps -> scale + optional palette)
	if (opts.format === 'gif') {
		const f = opts.gifFps || 12;
		const gifScale = scaleExpr ?? (opts.gifWidth ? `scale=${opts.gifWidth}:-1:flags=lanczos` : null);
		const gifScaleLanczos = gifScale && !gifScale.includes('flags=') ? `${gifScale}:flags=lanczos` : gifScale;
		const pre = [rotateExpr, cropExpr, `fps=${f}`, gifScaleLanczos].filter(Boolean).join(',');
		const vf = opts.gifPalette
			? `${pre},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`
			: pre;
		args.push('-vf', vf, outName);
		return args;
	}

	// Image output (rotate -> crop -> scale)
	if (IMAGE_FORMATS.has(opts.format)) {
		const vf = [rotateExpr, cropExpr, scaleExpr].filter(Boolean);
		if (vf.length) args.push('-vf', vf.join(','));
		if (opts.format === 'jpg') {
			// Map 1..100 quality -> ffmpeg mjpeg -q:v 31..2
			const q = Math.max(2, Math.min(31, Math.round(31 - ((opts.imageQuality - 1) / 99) * 29)));
			args.push('-q:v', String(q));
		} else if (opts.format === 'webp') {
			args.push('-quality', String(Math.max(1, Math.min(100, Math.round(opts.imageQuality)))));
		}
		if (isVideoToImage) args.push('-frames:v', '1');
		args.push(outName);
		return args;
	}

	// Video output (rotate -> crop -> scale -> fps)
	const vcodec = opts.videoCodec === 'auto' ? defaultVideoCodec(opts.format) : opts.videoCodec;
	const mustFilter = Boolean(rotateExpr || cropExpr || scaleExpr || targetFps);
	if (vcodec === 'copy' && !mustFilter) {
		args.push('-c:v', 'copy');
	} else {
		const vf: string[] = [];
		if (rotateExpr) vf.push(rotateExpr);
		if (cropExpr) vf.push(cropExpr);
		if (scaleExpr) vf.push(scaleExpr);
		if (targetFps) vf.push(`fps=${targetFps}`);
		if (vf.length) args.push('-vf', vf.join(','));

		const effectiveVcodec = vcodec === 'copy' ? defaultVideoCodec(opts.format) : vcodec;
		if (opts.qualityMode === 'size') {
			const clipDur = trimmed ? Math.max(opts.trimEnd - opts.trimStart, 1) : Math.max(duration, 1);
			const totalKbps = Math.max(150, Math.floor((opts.targetMb * 8192) / clipDur));
			const audioKbps = !hasAudio || opts.audio === 'none' ? 0 : 96;
			const videoKbps = Math.max(100, totalKbps - audioKbps);
			args.push('-c:v', effectiveVcodec, '-b:v', `${videoKbps}k`, '-maxrate', `${videoKbps}k`, '-bufsize', `${videoKbps * 2}k`);
			const acodec = opts.format === 'webm' ? 'libopus' : 'aac';
			args.push(...(audioKbps ? ['-c:a', acodec, '-b:a', `${audioKbps}k`] : ['-an']));
			args.push(outName);
			return args;
		}

		if (effectiveVcodec === 'libvpx-vp9' || effectiveVcodec === 'libvpx') {
			args.push('-c:v', effectiveVcodec, '-crf', String(opts.crf), '-b:v', '0');
		} else {
			args.push('-c:v', effectiveVcodec, '-crf', String(opts.crf));
		}
	}

	args.push(...(hasAudio ? defaultAudioArgs(opts.format, opts.audio) : ['-an']));
	args.push(outName);
	return args;
}

export function mimeForFile(name: string): string {
	const ext = name.split('.').pop()?.toLowerCase() ?? '';
	const map: Record<string, string> = {
		mp4: 'video/mp4',
		mov: 'video/quicktime',
		mkv: 'video/x-matroska',
		webm: 'video/webm',
		avi: 'video/x-msvideo',
		gif: 'image/gif',
		mp3: 'audio/mpeg',
		wav: 'audio/wav',
		flac: 'audio/flac',
		ogg: 'audio/ogg',
		opus: 'audio/opus',
		webp: 'image/webp',
		png: 'image/png',
		jpg: 'image/jpeg'
	};
	return map[ext] ?? 'application/octet-stream';
}

export function estimateOutputBytes(
	fileSize: number,
	media: MediaInfo | null,
	opts: ConvertOptions,
	inputKind: InputKind,
	hasAudio: boolean
): number | null {
	if (!fileSize && !media?.duration) return null;
	const fullDur = Math.max(media?.duration ?? 0, 0);
	const trimmed =
		fullDur > 0 && (opts.trimStart > 0.05 || opts.trimEnd < fullDur - 0.05) && opts.trimEnd > opts.trimStart;
	const clipDur = trimmed ? Math.max(0.1, opts.trimEnd - opts.trimStart) : fullDur;
	const durRatio = fullDur > 0 ? clipDur / fullDur : 1;

	let resRatio = 1;
	const scaled = resolveResolution(opts.resolution, media);
	if (scaled && media?.width && media?.height) {
		const outPixels = scaled.height
			? scaled.width * scaled.height
			: scaled.width * Math.round((scaled.width * media.height) / media.width);
		resRatio = Math.min(4, outPixels / (media.width * media.height));
	}

	if (AUDIO_ONLY_FORMATS.has(opts.format)) {
		if (opts.format === 'wav') return Math.round(Math.max(clipDur, 1) * 176400);
		if (opts.format === 'flac') return Math.round(Math.max(clipDur, 1) * 90000);
		if (opts.format === 'ogg') {
			const qMatch = opts.audio.match(/q(\d+)/i);
			const q = qMatch ? Number(qMatch[1]) : 5;
			const kbps = 64 + q * 24;
			return Math.round((kbps * 1000 * Math.max(clipDur, 0.5)) / 8);
		}
		const kbps = Number(parseBitrate(opts.audio, opts.format === 'opus' ? '128k' : '192k').replace(/k/i, '')) || 160;
		return Math.round((kbps * 1000 * Math.max(clipDur, 0.5)) / 8);
	}

	if (opts.format === 'gif') {
		const w = opts.gifWidth || 480;
		const f = opts.gifFps || 12;
		const h = media?.width && media?.height ? Math.round((w * media.height) / media.width) : Math.round(w * 0.6);
		return Math.round(w * h * f * Math.max(clipDur, 0.5) * 0.14);
	}

	if (IMAGE_FORMATS.has(opts.format)) {
		const pixels =
			media?.width && media?.height ? media.width * media.height * resRatio : fileSize * 12;
		if (opts.format === 'png') return Math.round(pixels * 0.45);
		const qFactor = 0.25 + (Math.max(1, Math.min(100, opts.imageQuality)) / 100) ** 1.6 * 1.1;
		const bpp = opts.format === 'webp' ? 0.11 : 0.16;
		return Math.max(2048, Math.round(pixels * bpp * qFactor));
	}

	if (opts.videoCodec === 'copy') return Math.round(fileSize * durRatio);
	if (opts.qualityMode === 'size') return Math.round(Math.max(0.1, opts.targetMb) * 1024 * 1024);

	let fpsRatio = 1;
	const targetFps = resolveFps(opts.fps, media);
	if (targetFps && media?.fps && media.fps > 0) {
		fpsRatio = Math.min(2, targetFps / media.fps);
	}
	const crfFactor = 2 ** ((23 - opts.crf) / 6);
	const resolvedCodec = opts.videoCodec === 'auto' ? defaultVideoCodec(opts.format) : opts.videoCodec;
	const codecFactors: Record<string, number> = {
		'libvpx-vp9': 0.72,
		libx264: 1,
		libvpx: 1.18,
		libtheora: 1.55,
		mpeg4: 1.65
	};
	const codecFactor = codecFactors[resolvedCodec] ?? 1;
	const base = inputKind === 'video' ? Math.max(fileSize * durRatio, 1024) : 1024 * 1024;
	const audioBonus = hasAudio && opts.audio !== 'none' ? 0 : 0.88;
	return Math.max(2048, Math.round(base * resRatio * fpsRatio * crfFactor * codecFactor * audioBonus));
}

export function quoteArg(arg: string): string {
	if (!/[^A-Za-z0-9_@%+=:,./-]/.test(arg)) return arg;
	return `'${arg.replace(/'/g, `'\\''`)}'`;
}
