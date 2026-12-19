/**
 * Lazy-loads libheif-js only when a user drops/selects a .heic/.heif file,
 * keeping the main bundle free of extra WASM bytes.
 */
interface HeifImage {
	get_width(): number;
	get_height(): number;
	display(imageData: ImageData, cb: (displayData: ImageData | null) => void): void;
	free?(): void;
}

interface LibHeifModule {
	HeifDecoder: new () => { decode(data: Uint8Array): HeifImage[] };
}

let loaderPromise: Promise<LibHeifModule> | null = null;

async function loadLibHeif(): Promise<LibHeifModule> {
	if (!loaderPromise) {
		const url = 'https://cdn.jsdelivr.net/npm/libheif-js@1.18.2/libheif-wasm/libheif-bundle.mjs';
		loaderPromise = import(/* @vite-ignore */ url).then((m) => (m.default ?? m) as LibHeifModule);
	}
	return loaderPromise;
}

export function isHeifFile(file: File): boolean {
	const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
	return ext === 'heic' || ext === 'heif' || file.type === 'image/heic' || file.type === 'image/heif';
}

const MAX_DIM = 16384;
const MAX_PIXELS = 100_000_000;

export async function decodeHeifToPng(file: File): Promise<File> {
	const libheif = await loadLibHeif();
	const decoder = new libheif.HeifDecoder();
	const bytes = new Uint8Array(await file.arrayBuffer());
	const images = decoder.decode(bytes);
	try {
		const img = images?.[0];
		if (!img) throw new Error('No image frames found in HEIF file.');

		const width = img.get_width();
		const height = img.get_height();
		if (
			!Number.isInteger(width) ||
			!Number.isInteger(height) ||
			width <= 0 ||
			height <= 0 ||
			width > MAX_DIM ||
			height > MAX_DIM ||
			width * height > MAX_PIXELS
		) {
			throw new Error(`HEIF dimensions out of supported bounds (${width}x${height}).`);
		}
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('Canvas 2D context unavailable.');
		const imageData = ctx.createImageData(width, height);

		await new Promise<void>((resolve, reject) => {
			img.display(imageData, (displayData) => {
				if (!displayData) reject(new Error('Failed to decode HEIF image data.'));
				else {
					ctx.putImageData(displayData, 0, 0);
					resolve();
				}
			});
		});

		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
		if (!blob) throw new Error('Failed to encode decoded HEIF as PNG.');
		const stem = file.name.replace(/\.(heic|heif)$/i, '') || 'image';
		return new File([blob], `${stem}.png`, { type: 'image/png' });
	} finally {
		for (const frame of images ?? []) frame.free?.();
	}
}
