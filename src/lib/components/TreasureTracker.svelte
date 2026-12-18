<script lang="ts">
	import {
		treasureDataStore,
		treasureProgressStore,
		markPieceObtained,
		unmarkPieceObtained,
		setHoursSpent,
		type TreasureDefinition,
		type PieceProgress,
	} from "$lib/stores";
	import { m } from "$lib/paraglide/messages";
	import { onDestroy } from "svelte";
	import { createArmConfirm } from "$lib/utils/arm-confirm";

	// Build a Map<pieceId, PieceProgress> for O(1) lookups
	const progressMap = $derived(
		new Map($treasureProgressStore.map((p) => [p.pieceId, p]))
	);

	// Get progress for a piece (returns defaults if not tracked yet)
	function getPieceProgress(pieceId: string): PieceProgress {
		return progressMap.get(pieceId) ?? {
			pieceId,
			treasureId: "",
			hoursSpent: 0,
			obtained: false,
			obtainedDate: null,
		};
	}

	// Per-treasure stats
	function getTreasureStats(treasure: TreasureDefinition) {
		const total = treasure.pieces.length;
		let obtained = 0;
		let totalHours = 0;

		for (const piece of treasure.pieces) {
			const prog = getPieceProgress(piece.id);
			if (prog.obtained) obtained++;
			totalHours += prog.hoursSpent;
		}

		const avgHours = obtained > 0 ? totalHours / obtained : 0;
		const remaining = obtained > 0 ? avgHours * (total - obtained) : 0;
		const pct = total > 0 ? Math.round((obtained / total) * 100) : 0;

		return { total, obtained, totalHours, avgHours, remaining, pct };
	}

	// Overall stats across all treasures
	const overallStats = $derived(() => {
		if (!$treasureDataStore) return { total: 0, obtained: 0, totalHours: 0, avgHours: 0, remaining: 0 };

		let total = 0;
		let obtained = 0;
		let totalHours = 0;

		for (const treasure of $treasureDataStore.treasures) {
			for (const piece of treasure.pieces) {
				total++;
				const prog = getPieceProgress(piece.id);
				if (prog.obtained) obtained++;
				totalHours += prog.hoursSpent;
			}
		}

		const avgHours = obtained > 0 ? totalHours / obtained : 0;
		const remaining = obtained > 0 ? avgHours * (total - obtained) : 0;

		return { total, obtained, totalHours, avgHours, remaining };
	});

	// Expand/collapse state per treasure
	let expandedTreasures = $state<Set<string>>(new Set(["compass", "hp_potion", "mp_potion", "map", "merchant_ring"]));

	function toggleExpand(treasureId: string) {
		expandedTreasures = new Set(expandedTreasures);
		if (expandedTreasures.has(treasureId)) {
			expandedTreasures.delete(treasureId);
		} else {
			expandedTreasures.add(treasureId);
		}
	}

	let armedPieceId = $state<string | null>(null);
	const arm = createArmConfirm((id) => (armedPieceId = id));
	onDestroy(() => arm.disarm());

	// Handle toggling obtained
	function handleToggleObtained(pieceId: string, treasureId: string) {
		const prog = getPieceProgress(pieceId);
		if (prog.obtained) {
			// One piece: arm-to-confirm on the checkbox; blur or 3 s disarms and changes nothing.
			if (arm.press(pieceId)) unmarkPieceObtained(pieceId, treasureId);
		} else {
			markPieceObtained(pieceId, treasureId);
		}
	}

	// Handle hours change
	function handleHoursChange(pieceId: string, treasureId: string, value: string) {
		const hours = parseFloat(value);
		if (!isNaN(hours)) {
			setHoursSpent(pieceId, treasureId, hours);
		} else if (value === "") {
			setHoursSpent(pieceId, treasureId, 0);
		}
	}

	// Type badge styling — labels resolved as thunks for live re-translation
	function typeBadge(type: "grind" | "craft" | "exchange"): { label: () => string; classes: string } {
		switch (type) {
			case "grind":
				return { label: () => m.treasure_type_grind(), classes: "bg-secondary text-muted-foreground" };
			case "craft":
				return { label: () => m.treasure_type_craft(), classes: "bg-primary/10 text-primary" };
			case "exchange":
				return { label: () => m.treasure_type_exchange(), classes: "bg-secondary text-muted-foreground" };
		}
	}
</script>

<div class="treasure-root flex flex-col h-full min-h-0 gap-3">
	{#if !$treasureDataStore}
		<div class="text-center py-6 text-muted-foreground text-fs-meta">
			<p class="text-fs-title mb-1">{m.treasure_loading()}</p>
		</div>
	{:else}
		<!-- Overall Stats Bar -->
		<div class="treasure-stats grid grid-cols-4 gap-2 shrink-0">
			<div class="paper-stats p-2 text-center">
				<p class="text-fs-figure font-bold font-mono text-foreground">
					{overallStats().obtained}/{overallStats().total}
				</p>
				<p class="text-fs-meta text-muted-foreground">{m.treasure_stat_pieces()}</p>
			</div>
			<div class="paper-stats p-2 text-center">
				<p class="text-fs-figure font-bold font-mono text-foreground">
					{overallStats().totalHours.toFixed(1)}h
				</p>
				<p class="text-fs-meta text-muted-foreground">{m.treasure_stat_total_hours()}</p>
			</div>
			<div class="paper-stats p-2 text-center">
				<p class="text-fs-figure font-bold font-mono text-foreground">
					{overallStats().avgHours.toFixed(1)}h
				</p>
				<p class="text-fs-meta text-muted-foreground">{m.treasure_stat_avg_piece()}</p>
			</div>
			<div class="paper-stats p-2 text-center">
				<p class="text-fs-figure font-bold font-mono text-foreground">
					~{overallStats().remaining.toFixed(0)}h
				</p>
				<p class="text-fs-meta text-muted-foreground">{m.treasure_stat_est_left()}</p>
			</div>
		</div>

		<!-- Treasure Cards -->
		<div class="space-y-2 flex-1 min-h-0 overflow-auto">
			{#each $treasureDataStore.treasures as treasure (treasure.id)}
				{@const stats = getTreasureStats(treasure)}
				{@const isExpanded = expandedTreasures.has(treasure.id)}
				{@const isComplete = stats.obtained === stats.total}

				<div class="paper-card rounded-lg overflow-hidden {isComplete ? 'border-l-2 border-l-primary' : ''}">
					<!-- Card Header -->
					<button
						onclick={() => toggleExpand(treasure.id)}
						class="treasure-head w-full flex items-center gap-3 px-3 py-2 hover:bg-secondary/30 transition-colors text-left"
					>
						<!-- Expand/Collapse Icon -->
						<span class="text-fs-meta text-muted-foreground transition-transform {isExpanded ? 'rotate-90' : ''}">
							▶
						</span>

						<!-- Treasure Name -->
						<span class="text-fs-body font-bold flex-1 truncate text-foreground" title={treasure.name}>
							{treasure.name}
						</span>

						<!-- Complete Badge -->
						{#if isComplete}
							<span class="px-1.5 py-0.5 text-fs-body font-bold bg-primary/20 text-primary rounded">
								{m.treasure_complete_badge()}
							</span>
						{/if}

						<!-- Progress Bar + Count -->
						<div class="treasure-progress flex items-center gap-2 shrink-0">
							<div class="w-20 h-1.5 bg-secondary rounded-full overflow-hidden">
								<div
									class="h-full rounded-full transition-all bg-primary"
									style="width: {stats.pct}%"
								></div>
							</div>
							<span class="text-fs-meta text-muted-foreground min-w-14 whitespace-nowrap text-right font-mono">
								{stats.obtained}/{stats.total} ({stats.pct}%)
							</span>
						</div>
					</button>

					<!-- Expanded Piece List -->
					{#if isExpanded}
						<div class="border-t border-border">
							{#each treasure.pieces as piece (piece.id)}
								{@const prog = getPieceProgress(piece.id)}
								{@const badge = typeBadge(piece.type)}

								<div class="treasure-row flex items-center gap-2 px-3 py-1.5 border-b border-border/50 last:border-b-0 {prog.obtained ? 'opacity-60' : ''}">
									<!-- Checkbox -->
									<button
										onclick={() => handleToggleObtained(piece.id, treasure.id)}
										onblur={() => arm.disarm()}
										class="min-h-4 flex items-center justify-center rounded border {armedPieceId === piece.id ? 'px-1 whitespace-nowrap text-fs-meta font-bold border-destructive text-destructive' : prog.obtained ? 'w-4 h-4 bg-primary border-primary text-primary-foreground' : 'w-4 h-4 border-border hover:border-primary'} transition-colors shrink-0"
										title={prog.obtained ? m.treasure_unmark_obtained() : m.treasure_mark_obtained()}
										aria-label={armedPieceId === piece.id ? m.treasure_unmark_armed() : prog.obtained ? m.treasure_unmark_obtained() : m.treasure_mark_obtained()}
									>
										{#if armedPieceId === piece.id}
											{m.treasure_unmark_armed()}
										{:else if prog.obtained}
											<svg viewBox="0 0 24 24" class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
												<polyline points="20 6 9 17 4 12"></polyline>
											</svg>
										{/if}
									</button>

									<!-- Piece Icon -->
									{#if piece.image}
										<img src={"/" + piece.image} alt="" class="w-8 h-8 object-contain shrink-0 icon-frame" />
									{/if}

									<!-- Piece Name -->
									<span class="treasure-name text-fs-body flex-1 min-w-0 truncate {prog.obtained ? 'line-through text-muted-foreground' : 'text-foreground'}">
										{piece.name}
									</span>

									<!-- Zone -->
									<span class="treasure-zone text-fs-meta text-muted-foreground shrink-0 w-44 truncate text-right" title={piece.zone}>
										{piece.zone}
									</span>

									<!-- Hours Input (grind pieces only) -->
									{#if piece.type === "grind"}
										<input
											type="number"
											step="0.5"
											min="0"
											value={prog.hoursSpent || ""}
											placeholder="0"
											oninput={(e) => handleHoursChange(piece.id, treasure.id, e.currentTarget.value)}
											class="w-14 bg-secondary text-foreground border border-border rounded px-1 py-0.5 text-fs-body font-mono text-center focus:outline-hidden focus:ring-1 focus:ring-primary no-spinner shrink-0"
										/>
										<span class="text-fs-meta text-muted-foreground shrink-0">{m.treasure_hours_suffix()}</span>
									{:else}
										<span class="treasure-spacer w-14 shrink-0"></span>
										<span class="treasure-spacer text-fs-meta text-muted-foreground shrink-0 w-1.5"></span>
									{/if}

									<!-- Type Badge -->
									<span class="px-1.5 py-0.5 text-fs-body font-bold rounded shrink-0 {badge.classes}">
										{badge.label()}
									</span>

									<!-- Obtained Date -->
									{#if prog.obtained && prog.obtainedDate}
										<span class="text-fs-meta text-muted-foreground shrink-0 w-16 text-right">
											{prog.obtainedDate}
										</span>
									{:else}
										<span class="treasure-spacer w-16 shrink-0"></span>
									{/if}
								</div>
							{/each}

							<!-- Card Footer Stats -->
							<div class="flex items-center justify-center gap-4 px-3 py-1.5 bg-secondary/30 text-fs-meta text-muted-foreground">
								<span>{m.treasure_footer_total({ hours: stats.totalHours.toFixed(1) })}</span>
								<span class="text-[color:var(--ink-faint)]">|</span>
								<span>{m.treasure_footer_avg({ hours: stats.avgHours.toFixed(1) })}</span>
								{#if stats.obtained < stats.total && stats.obtained > 0}
									<span class="text-[color:var(--ink-faint)]">|</span>
									<span>{m.treasure_footer_remaining({ hours: stats.remaining.toFixed(0) })}</span>
								{/if}
							</div>
						</div>
					{/if}
				</div>
			{/each}
		</div>
	{/if}

	<!-- Empty State (when no treasures loaded but not loading) -->
	{#if $treasureDataStore && $treasureDataStore.treasures.length === 0}
		<div class="text-center py-8 text-muted-foreground text-fs-meta">
			<p>{m.treasure_no_data()}</p>
		</div>
	{/if}
</div>

<style>
	/* Narrow pane (378 CSS px): stats 2x2, header's progress on its own line, piece rows
	   wrap to two lines (name, then zone / hours / type / date). Shared breakpoint 460. */
	.treasure-root { container-type: inline-size; }
	@container (max-width: 460px) {
		.treasure-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
		.treasure-head { flex-wrap: wrap; row-gap: 4px; }
		.treasure-progress { flex: 1 1 100%; }
		.treasure-progress > div:first-child { flex: 1 1 auto; width: auto; }
		.treasure-row { flex-wrap: wrap; row-gap: 2px; }
		.treasure-name { flex: 1 1 calc(100% - 4rem); }
		.treasure-zone { flex: 1 1 4rem; width: auto; text-align: left; }
		.treasure-spacer { display: none; }
	}
</style>
