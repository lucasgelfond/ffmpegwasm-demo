<script lang="ts">
	import type { CropRect } from '$lib/ffmpeg';

	let {
		crop = $bindable<CropRect>({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }),
		naturalWidth,
		naturalHeight
	}: {
		crop: CropRect;
		naturalWidth?: number;
		naturalHeight?: number;
	} = $props();

	let container = $state<HTMLDivElement | null>(null);
	type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se';
	let drag: {
		handle: Handle;
		startX: number;
		startY: number;
		orig: CropRect;
	} | null = null;

	const MIN = 0.08;

	const pixelLabel = $derived.by(() => {
		if (!naturalWidth || !naturalHeight) return `${Math.round(crop.w * 100)}% × ${Math.round(crop.h * 100)}%`;
		const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
		return `${even(crop.w * naturalWidth)}×${even(crop.h * naturalHeight)}`;
	});

	function clamp(v: number, lo: number, hi: number): number {
		return Math.max(lo, Math.min(hi, v));
	}

	function onPointerDown(e: PointerEvent, handle: Handle) {
		e.stopPropagation();
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { handle, startX: e.clientX, startY: e.clientY, orig: { ...crop } };
	}

	function onPointerMove(e: PointerEvent) {
		if (!drag || !container) return;
		const rect = container.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const dx = (e.clientX - drag.startX) / rect.width;
		const dy = (e.clientY - drag.startY) / rect.height;
		const o = drag.orig;

		if (drag.handle === 'move') {
			crop = {
				...o,
				x: clamp(o.x + dx, 0, 1 - o.w),
				y: clamp(o.y + dy, 0, 1 - o.h)
			};
			return;
		}

		let x1 = o.x;
		let y1 = o.y;
		let x2 = o.x + o.w;
		let y2 = o.y + o.h;

		if (drag.handle.includes('w')) x1 = clamp(o.x + dx, 0, x2 - MIN);
		if (drag.handle.includes('e')) x2 = clamp(o.x + o.w + dx, x1 + MIN, 1);
		if (drag.handle.includes('n')) y1 = clamp(o.y + dy, 0, y2 - MIN);
		if (drag.handle.includes('s')) y2 = clamp(o.y + o.h + dy, y1 + MIN, 1);

		crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
	}

	function onPointerUp() {
		drag = null;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={container}
	class="absolute inset-0 z-10 overflow-hidden select-none touch-none"
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerUp}
>
	<!-- Crop rectangle with outside mask via box-shadow -->
	<div
		class="absolute cursor-move border border-zinc-100 shadow-[0_0_0_9999px_rgba(0,0,0,0.62)]"
		style="left: {crop.x * 100}%; top: {crop.y * 100}%; width: {crop.w * 100}%; height: {crop.h * 100}%;"
		onpointerdown={(e) => onPointerDown(e, 'move')}
	>
		<!-- Rule of thirds hairlines -->
		<div class="pointer-events-none absolute inset-y-0 left-1/3 w-px bg-white/25"></div>
		<div class="pointer-events-none absolute inset-y-0 left-2/3 w-px bg-white/25"></div>
		<div class="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-white/25"></div>
		<div class="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-white/25"></div>

		<!-- Dimension readout -->
		<div class="pointer-events-none absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[9px] tabular-nums text-zinc-100">
			{pixelLabel}
		</div>

		<!-- Corner handles -->
		<div
			class="absolute -top-1 -left-1 h-3 w-3 cursor-nwse-resize border-t-2 border-l-2 border-white"
			onpointerdown={(e) => onPointerDown(e, 'nw')}
		></div>
		<div
			class="absolute -top-1 -right-1 h-3 w-3 cursor-nesw-resize border-t-2 border-r-2 border-white"
			onpointerdown={(e) => onPointerDown(e, 'ne')}
		></div>
		<div
			class="absolute -bottom-1 -left-1 h-3 w-3 cursor-nesw-resize border-b-2 border-l-2 border-white"
			onpointerdown={(e) => onPointerDown(e, 'sw')}
		></div>
		<div
			class="absolute -right-1 -bottom-1 h-3 w-3 cursor-nwse-resize border-r-2 border-b-2 border-white"
			onpointerdown={(e) => onPointerDown(e, 'se')}
		></div>
	</div>
</div>
