export interface StoredFile {
	name: string;
	size: number;
	lastModified: number;
	kind: 'input' | 'output';
}

export interface StorageStats {
	supported: boolean;
	usage?: number;
	quota?: number;
	files: StoredFile[];
}

const ROOT_DIR = 'ffmpegwasm';
const META_KEY = 'ffmpegwasm:opfs-kinds';

function readKinds(): Record<string, 'input' | 'output'> {
	try {
		return JSON.parse(localStorage.getItem(META_KEY) ?? '{}');
	} catch {
		return {};
	}
}

function writeKinds(map: Record<string, 'input' | 'output'>) {
	try {
		localStorage.setItem(META_KEY, JSON.stringify(map));
	} catch {
		// ignore quota/private-mode storage errors
	}
}

export function opfsSupported(): boolean {
	return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

async function getAppDir(create = true): Promise<FileSystemDirectoryHandle | null> {
	if (!opfsSupported()) return null;
	const root = await navigator.storage.getDirectory();
	return root.getDirectoryHandle(ROOT_DIR, { create });
}

function safeName(name: string): string {
	return name.replace(/[\\/]/g, '_').trim() || 'file';
}

export function uniqueFileName(name: string, existing: Iterable<string>): string {
	const clean = safeName(name);
	const taken = new Set(existing);
	if (!taken.has(clean)) return clean;
	const dot = clean.lastIndexOf('.');
	const stem = dot > 0 ? clean.slice(0, dot) : clean;
	const ext = dot > 0 ? clean.slice(dot) : '';
	// Strip an existing " (n)" suffix so we increment cleanly: foo (2) -> foo (3)
	const base = stem.replace(/ \(\d+\)$/, '');
	let n = 2;
	while (taken.has(`${base} (${n})${ext}`)) n++;
	return `${base} (${n})${ext}`;
}

export async function saveToOpfs(
	name: string,
	data: Blob | Uint8Array | File,
	kind: 'input' | 'output'
): Promise<StoredFile | null> {
	const dir = await getAppDir(true);
	if (!dir) return null;
	const clean = safeName(name);
	const handle = await dir.getFileHandle(clean, { create: true });
	const writable = await handle.createWritable();
	await writable.write(data instanceof Blob ? data : new Uint8Array(data));
	await writable.close();
	const file = await handle.getFile();
	const kinds = readKinds();
	kinds[clean] = kind;
	writeKinds(kinds);
	return {
		name: clean,
		size: file.size,
		lastModified: file.lastModified,
		kind
	};
}

export async function readFromOpfs(name: string): Promise<File | null> {
	const dir = await getAppDir(false).catch(() => null);
	if (!dir) return null;
	try {
		const handle = await dir.getFileHandle(safeName(name));
		return await handle.getFile();
	} catch {
		return null;
	}
}

export async function listOpfs(): Promise<StorageStats> {
	if (!opfsSupported()) return { supported: false, files: [] };
	const kinds = readKinds();
	const files: StoredFile[] = [];
	try {
		const dir = await getAppDir(false).catch(() => null);
		if (dir) {
			for await (const [name, handle] of (dir as unknown as {
				entries(): AsyncIterable<[string, FileSystemHandle]>;
			}).entries()) {
				if (handle.kind !== 'file') continue;
				const f = await (handle as FileSystemFileHandle).getFile();
				files.push({
					name,
					size: f.size,
					lastModified: f.lastModified,
					kind: kinds[name] ?? 'input'
				});
			}
		}
		files.sort((a, b) => b.lastModified - a.lastModified);
	} catch {
		// fall through with partial stats
	}
	const est = await navigator.storage?.estimate?.().catch(() => null);
	return {
		supported: true,
		usage: est?.usage,
		quota: est?.quota,
		files
	};
}

export async function deleteFromOpfs(name: string): Promise<void> {
	const dir = await getAppDir(false).catch(() => null);
	if (!dir) return;
	const clean = safeName(name);
	await dir.removeEntry(clean).catch(() => {});
	const kinds = readKinds();
	delete kinds[clean];
	writeKinds(kinds);
}

export async function clearOpfs(): Promise<void> {
	const dir = await getAppDir(false).catch(() => null);
	if (!dir) return;
	const names: string[] = [];
	for await (const [name] of (dir as unknown as {
		entries(): AsyncIterable<[string, FileSystemHandle]>;
	}).entries()) {
		names.push(name);
	}
	for (const n of names) {
		await dir.removeEntry(n).catch(() => {});
	}
	writeKinds({});
}
