<script lang="ts">
	import type { CropRect } from '$lib/ffmpeg';

	let {
		crop = $bindable<CropRect>({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }),
		naturalWidth,
		naturalHeight,
		aspectRatio = null
	}: {
		crop: CropRect;
		naturalWidth?: number;
		naturalHeight?: number;
		aspectRatio?: number | null; // width / height in pixels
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
		return `${even(crop.w * naturalWidth)}×${even(crop.h * naturalHeight)} px`;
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

		let w = x2 - x1;
		let h = y2 - y1;

		if (aspectRatio && rect.height > 0) {
			const containerRatio = (naturalWidth && naturalHeight ? naturalWidth / naturalHeight : rect.width / rect.height);
			// w_norm * containerRatio / h_norm === aspectRatio
			const targetNormRatio = aspectRatio / containerRatio;
			if (w / h > targetNormRatio) {
				w = h * targetNormRatio;
			} else {
				h = w / targetNormRatio;
			}
			if (drag.handle.includes('w')) x1 = x2 - w;
			else x2 = x1 + w;
			if (drag.handle.includes('n')) y1 = y2 - h;
			else y2 = y1 + h;

			if (x1 < 0) { x1 = 0; w = Math.min(x2, 1); h = w / targetNormRatio; }
			if (y1 < 0) { y1 = 0; h = Math.min(y2, 1); w = h * targetNormRatio; }
			if (x1 + w > 1) { w = 1 - x1; h = w / targetNormRatio; }
			if (y1 + h > 1) { h = 1 - y1; w = h * targetNormRatio; }
		}

		crop = { x: x1, y: y1, w: Math.max(MIN, w), h: Math.max(MIN, h) };
	}

	function onPointerUp() {
		drag = null;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={container}
	class="absolute inset-0 z-10 select-none touch-none"
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerUp}
>
	<!-- Clipped outside mask + rule-of-thirds overlay -->
	<div class="pointer-events-none absolute inset-0 overflow-hidden">
		<div
			class="absolute border border-zinc-100 shadow-[0_0_0_9999px_rgba(0,0,0,0.62)]"
			style="left: {crop.x * 100}%; top: {crop.y * 100}%; width: {crop.w * 100}%; height: {crop.h * 100}%;"
		>
			<!-- Rule of thirds hairlines -->
			<div class="absolute inset-y-0 left-1/3 w-px bg-white/25"></div>
			<div class="absolute inset-y-0 left-2/3 w-px bg-white/25"></div>
			<div class="absolute inset-x-0 top-1/3 h-px bg-white/25"></div>
			<div class="absolute inset-x-0 top-2/3 h-px bg-white/25"></div>

			<!-- Live pixel dimension readout -->
			<div class="absolute top-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[9px] tabular-nums text-zinc-100">
				{pixelLabel}
			</div>
		</div>
	</div>

	<!-- Interactive crop move region + generous 44×44px corner touch handles (unclipped at edges) -->
	<div
		class="absolute cursor-move"
		style="left: {crop.x * 100}%; top: {crop.y * 100}%; width: {crop.w * 100}%; height: {crop.h * 100}%;"
		onpointerdown={(e) => onPointerDown(e, 'move')}
	>
		<div
			aria-label="Resize top-left crop corner"
			class="absolute -top-[14px] -left-[14px] z-20 flex h-[44px] w-[44px] cursor-nwse-resize items-start justify-start p-[12px] touch-none"
			onpointerdown={(e) => onPointerDown(e, 'nw')}
		>
			<div class="pointer-events-none h-[16px] w-[16px] border-t-[3px] border-l-[3px] border-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:h-[13px] sm:w-[13px] sm:border-t-2 sm:border-l-2"></div>
		</div>
		<div
			aria-label="Resize top-right crop corner"
			class="absolute -top-[14px] -right-[14px] z-20 flex h-[44px] w-[44px] cursor-nesw-resize items-start justify-end p-[12px] touch-none"
			onpointerdown={(e) => onPointerDown(e, 'ne')}
		>
			<div class="pointer-events-none h-[16px] w-[16px] border-t-[3px] border-r-[3px] border-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:h-[13px] sm:w-[13px] sm:border-t-2 sm:border-r-2"></div>
		</div>
		<div
			aria-label="Resize bottom-left crop corner"
			class="absolute -bottom-[14px] -left-[14px] z-20 flex h-[44px] w-[44px] cursor-nesw-resize items-end justify-start p-[12px] touch-none"
			onpointerdown={(e) => onPointerDown(e, 'sw')}
		>
			<div class="pointer-events-none h-[16px] w-[16px] border-b-[3px] border-l-[3px] border-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:h-[13px] sm:w-[13px] sm:border-b-2 sm:border-l-2"></div>
		</div>
		<div
			aria-label="Resize bottom-right crop corner"
			class="absolute -right-[14px] -bottom-[14px] z-20 flex h-[44px] w-[44px] cursor-nwse-resize items-end justify-end p-[12px] touch-none"
			onpointerdown={(e) => onPointerDown(e, 'se')}
		>
			<div class="pointer-events-none h-[16px] w-[16px] border-r-[3px] border-b-[3px] border-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:h-[13px] sm:w-[13px] sm:border-r-2 sm:border-b-2"></div>
		</div>
	</div>
</div>
