import type { ConvertOptions, CoreKind, MediaInfo } from '$lib/ffmpeg';
import type { StorageStats } from '$lib/opfs';

export interface AgentJobSummary {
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
}

export interface AgentBridge {
	getState: () => {
		core: CoreKind;
		loadedCore: CoreKind | null;
		file: { name: string; size: number } | null;
		media: MediaInfo | null;
		options: ConvertOptions;
		jobs: AgentJobSummary[];
	};
	listFiles: () => Promise<StorageStats>;
	loadFile: (input: { name?: string; file?: File }) => Promise<{ ok: boolean; name: string; media: MediaInfo | null }>;
	deleteFile: (name: string) => Promise<StorageStats>;
	clearStorage: () => Promise<StorageStats>;
	probe: (name?: string) => Promise<MediaInfo | null>;
	convert: (patch?: Partial<ConvertOptions> & { inputName?: string; outputName?: string }) => Promise<{
		id: number;
		inputName: string;
		outputName: string;
		size: number;
		elapsedSec: number;
		args: string[];
	}>;
	exec: (args: string[], inputName?: string) => Promise<{
		exitCode: number;
		outputName?: string;
		size?: number;
		elapsedSec: number;
		stderr: string[];
	}>;
	listJobs: () => AgentJobSummary[];
	cancelJob: (id?: number) => boolean;
	previewJob: (id: number) => boolean;
}

export interface ToolDef {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	execute: (args: Record<string, unknown>) => Promise<unknown>;
}

interface ModelContextLike {
	registerTool?: (tool: ToolDef) => void | Promise<void>;
	unregisterTool?: (name: string) => void;
}

declare global {
	interface Window {
		__ffmpegwasm?: AgentBridge & {
			webmcp: boolean;
			tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
		};
	}
}

export function buildTools(bridge: AgentBridge): ToolDef[] {
	return [
		{
			name: 'ffmpeg_get_state',
			description: 'Return active core, loaded file metadata, current export options, and job queue.',
			inputSchema: { type: 'object', properties: {} },
			execute: async () => bridge.getState()
		},
		{
			name: 'ffmpeg_list_files',
			description: 'List media files persisted in browser OPFS storage and storage quota usage.',
			inputSchema: { type: 'object', properties: {} },
			execute: async () => bridge.listFiles()
		},
		{
			name: 'ffmpeg_load_file',
			description: 'Select a file already stored in OPFS by name as the active input and run ffprobe.',
			inputSchema: {
				type: 'object',
				required: ['name'],
				properties: { name: { type: 'string', description: 'Filename stored in OPFS' } }
			},
			execute: async (args) => bridge.loadFile({ name: String(args.name ?? '') })
		},
		{
			name: 'ffmpeg_delete_file',
			description: 'Delete a single file from OPFS storage.',
			inputSchema: {
				type: 'object',
				required: ['name'],
				properties: { name: { type: 'string' } }
			},
			execute: async (args) => bridge.deleteFile(String(args.name ?? ''))
		},
		{
			name: 'ffmpeg_clear_storage',
			description: 'Evict all files stored in OPFS.',
			inputSchema: { type: 'object', properties: {} },
			execute: async () => bridge.clearStorage()
		},
		{
			name: 'ffmpeg_probe',
			description: 'Run ffprobe on the active input (or a named OPFS file) and return JSON metadata.',
			inputSchema: {
				type: 'object',
				properties: { name: { type: 'string', description: 'Optional OPFS filename' } }
			},
			execute: async (args) => bridge.probe(typeof args.name === 'string' ? args.name : undefined)
		},
		{
			name: 'ffmpeg_convert',
			description: 'Convert, trim, compress, extract audio, or make a GIF locally via ffmpeg.wasm and save the output in OPFS.',
			inputSchema: {
				type: 'object',
				properties: {
					inputName: { type: 'string', description: 'Optional OPFS filename to load before converting' },
					outputName: { type: 'string', description: 'Optional output filename override' },
					format: { type: 'string', description: 'mp4, webm, mkv, mov, avi, gif, mp3, wav, flac, ogg, opus, webp, png, jpg' },
					qualityMode: { type: 'string', enum: ['crf', 'size'] },
					crf: { type: 'number', description: 'CRF value (14-40, lower = higher quality)' },
					targetMb: { type: 'number', description: 'Target output size in MB when qualityMode is size' },
					resolution: { type: 'string', description: 'original or WxH e.g. 1280x720' },
					fps: { type: 'string', description: 'original or numeric fps e.g. 30' },
					audio: { type: 'string', description: 'Audio preset e.g. aac · 192k, libopus · 128k, copy, none' },
					videoCodec: { type: 'string', description: 'auto, libx264, libvpx-vp9, libvpx, libtheora, mpeg4, copy' },
					trimStart: { type: 'number', description: 'Trim start in seconds' },
					trimEnd: { type: 'number', description: 'Trim end in seconds' },
					gifWidth: { type: 'number' },
					gifFps: { type: 'number' },
					gifPalette: { type: 'boolean' }
				}
			},
			execute: async (args) => bridge.convert(args as Parameters<AgentBridge['convert']>[0])
		},
		{
			name: 'ffmpeg_exec',
			description: 'Run arbitrary ffmpeg CLI args locally via ffmpeg.wasm (last arg treated as output file if it looks like a filename).',
			inputSchema: {
				type: 'object',
				required: ['args'],
				properties: {
					args: { type: 'array', items: { type: 'string' } },
					inputName: { type: 'string', description: 'Optional OPFS filename to make available in the virtual FS' }
				}
			},
			execute: async (args) =>
				bridge.exec(
					Array.isArray(args.args) ? args.args.map(String) : [],
					typeof args.inputName === 'string' ? args.inputName : undefined
				)
		},
		{
			name: 'ffmpeg_cancel_job',
			description: 'Cancel a running ffmpeg job by id (or the active job if omitted).',
			inputSchema: {
				type: 'object',
				properties: { id: { type: 'number' } }
			},
			execute: async (args) => ({ cancelled: bridge.cancelJob(typeof args.id === 'number' ? args.id : undefined) })
		}
	];
}

export function installAgentAPI(bridge: AgentBridge): () => void {
	const tools = buildTools(bridge);
	const mc = (navigator as Navigator & { modelContext?: ModelContextLike }).modelContext;
	const hasWebMCP = typeof mc?.registerTool === 'function';

	if (hasWebMCP && mc?.registerTool) {
		for (const tool of tools) {
			try {
				void mc.registerTool(tool);
			} catch {
				// ignore unsupported browser registration failures
			}
		}
	}

	window.__ffmpegwasm = {
		...bridge,
		webmcp: hasWebMCP,
		tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
	};

	return () => {
		if (hasWebMCP && mc?.unregisterTool) {
			for (const tool of tools) {
				try {
					mc.unregisterTool(tool.name);
				} catch {
					// ignore
				}
			}
		}
		delete window.__ffmpegwasm;
	};
}
