<script lang="ts">
	import { Select } from 'bits-ui';
	import { ChevronDown, Check } from '@lucide/svelte';

	export interface SelectOption {
		value: string;
		label: string;
		group?: string;
	}

	let {
		id,
		value = $bindable(''),
		options,
		ariaLabel,
		disabled = false
	}: {
		id?: string;
		value: string;
		options: SelectOption[];
		ariaLabel?: string;
		disabled?: boolean;
	} = $props();

	const selectedLabel = $derived(options.find((o) => o.value === value)?.label ?? value);

	const groups = $derived.by(() => {
		const map = new Map<string, SelectOption[]>();
		for (const opt of options) {
			const key = opt.group ?? '';
			const list = map.get(key) ?? [];
			list.push(opt);
			map.set(key, list);
		}
		return Array.from(map.entries());
	});
</script>

<Select.Root
	type="single"
	bind:value
	items={options.map((o) => ({ value: o.value, label: o.label }))}
	{disabled}
>
	<Select.Trigger
		{id}
		aria-label={ariaLabel}
		class="flex w-full items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-900/90 px-2.5 py-1.5 text-left text-[12px] text-zinc-100 outline-none transition-colors duration-150 hover:border-zinc-700 focus-visible:border-zinc-400 disabled:opacity-40"
	>
		<span class="truncate">{selectedLabel}</span>
		<ChevronDown class="h-3.5 w-3.5 shrink-0 text-zinc-500" />
	</Select.Trigger>
	<Select.Portal>
		<Select.Content
			sideOffset={4}
			align="start"
			class="mono-popover z-50 max-h-64 min-w-[var(--bits-select-anchor-width)] overflow-y-auto rounded border border-zinc-700 bg-zinc-950 p-1 shadow-xl outline-none"
		>
			<Select.Viewport>
				{#each groups as [groupName, items]}
					{#if groupName}
						<Select.Group>
							<Select.GroupHeading class="px-2 pt-1.5 pb-0.5 text-[9px] font-medium tracking-wider text-zinc-500 uppercase">
								{groupName}
							</Select.GroupHeading>
							{#each items as opt (opt.value)}
								<Select.Item
									value={opt.value}
									label={opt.label}
									class="flex cursor-pointer items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-[11px] text-zinc-300 outline-none select-none data-[highlighted]:bg-zinc-100 data-[highlighted]:text-zinc-950 data-[selected]:text-zinc-50 data-[selected]:data-[highlighted]:text-zinc-950"
								>
									{#snippet children({ selected })}
										<span class="truncate">{opt.label}</span>
										{#if selected}
											<Check class="h-3 w-3 shrink-0" />
										{/if}
									{/snippet}
								</Select.Item>
							{/each}
						</Select.Group>
					{:else}
						{#each items as opt (opt.value)}
							<Select.Item
								value={opt.value}
								label={opt.label}
								class="flex cursor-pointer items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-[11px] text-zinc-300 outline-none select-none data-[highlighted]:bg-zinc-100 data-[highlighted]:text-zinc-950 data-[selected]:text-zinc-50 data-[selected]:data-[highlighted]:text-zinc-950"
							>
								{#snippet children({ selected })}
									<span class="truncate">{opt.label}</span>
									{#if selected}
										<Check class="h-3 w-3 shrink-0" />
									{/if}
								{/snippet}
							</Select.Item>
						{/each}
					{/if}
				{/each}
			</Select.Viewport>
		</Select.Content>
	</Select.Portal>
</Select.Root>
