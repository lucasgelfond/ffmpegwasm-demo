import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

export type CoreKind = 'st' | 'jspi' | 'mt';
export type Mode = 'convert' | 'trim' | 'audio' | 'gif' | 'compress';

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

export interface ConvertOptions {
	mode: Mode;
	format: string;
	videoCodec: string;
	crf: number;
	resolution: string;
	audio: string;
	fps: string;
	trimStart: number;
	trimEnd: number;
	trimCopy: boolean;
	gifWidth: number;
	gifFps: number;
	gifPalette: boolean;
	targetMb: number;
}

export const CORE_META: Record<CoreKind, { file: string; sizeLabel: string; pkg: string }> = {
	st: { file: 'ffmpeg-core.wasm', sizeLabel: '33 MB', pkg: '@ffmpeg/core' },
	jspi: { file: 'ffmpeg-core-jspi.wasm', sizeLabel: '27 MB', pkg: '@ffmpeg/core' },
	mt: { file: 'ffmpeg-core.wasm', sizeLabel: '31 MB', pkg: '@ffmpeg/core-mt' }
};

export const FORMATS = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'gif', 'mp3', 'wav', 'flac', 'ogg', 'opus', 'webp', 'png', 'jpg'] as const;

export const AUDIO_ONLY_FORMATS = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus']);
export const IMAGE_FORMATS = new Set(['webp', 'png', 'jpg']);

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
	const isDev = import.meta.env.DEV;
	const jsName = kind === 'jspi' ? 'ffmpeg-core-jspi.js' : 'ffmpeg-core.js';
	const wasmName = kind === 'jspi' ? 'ffmpeg-core-jspi.wasm' : 'ffmpeg-core.wasm';

	if (customBase) {
		const dir = kind === 'mt' ? 'mt' : 'st';
		return {
			coreURL: `${customBase}/${dir}/${jsName}`,
			wasmURL: `${customBase}/${dir}/${wasmName}`
		};
	}
	if (isDev) {
		const dir = kind === 'mt' ? 'mt' : 'st';
		return {
			coreURL: `/core/${dir}/${jsName}`,
			wasmURL: `/core/${dir}/${wasmName}`
		};
	}
	const pkg = kind === 'mt' ? '@ffmpeg/core-mt@0.13.0' : '@ffmpeg/core@0.13.0';
	const base = `https://cdn.jsdelivr.net/npm/${pkg}/dist/esm`;
	return {
		coreURL: `${base}/${jsName}`,
		wasmURL: `${base}/${wasmName}`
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
			}>;
		};
		const video = json.streams?.find((s) => s.codec_type === 'video');
		const audio = json.streams?.find((s) => s.codec_type === 'audio');
		let fps: number | undefined;
		if (video?.avg_frame_rate && video.avg_frame_rate.includes('/')) {
			const [num, den] = video.avg_frame_rate.split('/').map(Number);
			if (den > 0 && num > 0) fps = Math.round((num / den) * 100) / 100;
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
	const ext =
		opts.mode === 'gif'
			? 'gif'
			: opts.mode === 'audio' && !AUDIO_ONLY_FORMATS.has(opts.format)
				? 'mp3'
				: opts.format;
	return `${stem}_out.${ext}`;
}

export function defaultAudioArgs(format: string, audio: string): string[] {
	if (audio === 'none') return ['-an'];
	if (audio === 'copy') return ['-c:a', 'copy'];
	if (format === 'mp3') return ['-c:a', 'libmp3lame', '-b:a', audio.split('·')[1]?.trim() || '192k'];
	if (format === 'opus') return ['-c:a', 'libopus', '-b:a', audio.split('·')[1]?.trim() || '128k'];
	if (format === 'ogg') return ['-c:a', 'libvorbis', '-q:a', '5'];
	if (format === 'flac') return ['-c:a', 'flac'];
	if (format === 'wav') return ['-c:a', 'pcm_s16le'];
	if (format === 'webm') return ['-c:a', 'libopus', '-b:a', '128k'];
	const [codec, bitrate] = audio.split('·').map((s) => s.trim());
	return bitrate ? ['-c:a', codec, '-b:a', bitrate] : ['-c:a', codec];
}

export function buildCommandArgs(inputName: string, outName: string, opts: ConvertOptions, duration: number): string[] {
	const args: string[] = [];
	const trimmed =
		duration > 0 && (opts.trimStart > 0.05 || opts.trimEnd < duration - 0.05) && opts.trimEnd > opts.trimStart;
	if (trimmed) {
		args.push('-ss', opts.trimStart.toFixed(1), '-to', opts.trimEnd.toFixed(1));
	}
	args.push('-i', inputName);

	if (opts.mode === 'trim') {
		if (opts.trimCopy) {
			args.push('-c', 'copy');
		} else {
			args.push('-c:v', 'libx264', '-crf', String(opts.crf), '-c:a', 'aac', '-b:a', '192k');
		}
		args.push(outName);
		return args;
	}

	if (opts.mode === 'audio' || AUDIO_ONLY_FORMATS.has(opts.format)) {
		args.push('-vn', ...defaultAudioArgs(opts.mode === 'audio' && !AUDIO_ONLY_FORMATS.has(opts.format) ? 'mp3' : opts.format, opts.audio === 'none' ? 'aac · 192k' : opts.audio));
		args.push(outName);
		return args;
	}

	if (opts.mode === 'gif' || opts.format === 'gif') {
		const w = opts.gifWidth || 480;
		const f = opts.gifFps || 12;
		const vf = opts.gifPalette
			? `fps=${f},scale=${w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`
			: `fps=${f},scale=${w}:-1:flags=lanczos`;
		args.push('-vf', vf, outName);
		return args;
	}

	if (IMAGE_FORMATS.has(opts.format)) {
		if (opts.resolution !== 'original') {
			const w = opts.resolution.split('x')[0];
			args.push('-vf', `scale=${w}:-2`);
		}
		args.push('-frames:v', '1', outName);
		return args;
	}

	if (opts.mode === 'compress') {
		const clipDur = trimmed ? Math.max(opts.trimEnd - opts.trimStart, 1) : Math.max(duration, 1);
		const totalKbps = Math.max(150, Math.floor((opts.targetMb * 8192) / clipDur));
		const audioKbps = opts.audio === 'none' ? 0 : 96;
		const videoKbps = Math.max(100, totalKbps - audioKbps);
		if (opts.resolution !== 'original') {
			args.push('-vf', `scale=${opts.resolution.split('x')[0]}:-2`);
		}
		args.push('-c:v', opts.videoCodec, '-b:v', `${videoKbps}k`, '-maxrate', `${videoKbps}k`, '-bufsize', `${videoKbps * 2}k`);
		args.push(...(audioKbps ? ['-c:a', 'aac', '-b:a', `${audioKbps}k`] : ['-an']));
		args.push(outName);
		return args;
	}

	// Standard convert mode
	const vf: string[] = [];
	if (opts.resolution !== 'original') {
		vf.push(`scale=${opts.resolution.split('x')[0]}:-2`);
	}
	if (opts.fps !== 'original') {
		vf.push(`fps=${opts.fps}`);
	}
	if (vf.length) args.push('-vf', vf.join(','));

	if (opts.videoCodec === 'copy') {
		args.push('-c:v', 'copy');
	} else if (opts.videoCodec === 'libvpx-vp9' || opts.videoCodec === 'libvpx') {
		args.push('-c:v', opts.videoCodec, '-crf', String(opts.crf), '-b:v', '0');
	} else {
		args.push('-c:v', opts.videoCodec, '-crf', String(opts.crf));
	}
	args.push(...defaultAudioArgs(opts.format, opts.audio));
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

export function quoteArg(arg: string): string {
	return /[\s"'\\]/.test(arg) ? `"${arg.replace(/(["\\])/g, '\\$1')}"` : arg;
}

export function tokenizeArgs(cmd: string): string[] {
	const stripped = cmd.trim().replace(/^ffmpeg\s+/, '');
	const tokens: string[] = [];
	const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(stripped)) !== null) {
		tokens.push(m[1] ?? m[2] ?? m[3]);
	}
	return tokens;
}
