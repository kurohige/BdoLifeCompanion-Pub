<script lang="ts">
	import {
		weeklyTasksDataStore,
		weeklyTasksProgressStore,
		setHighestStage,
		toggleCompletedThisWeek,
		markFirstClear,
		unmarkFirstClear,
		tickStore,
		checkWeeklyRollover,
	} from "$lib/stores";
	import type { WeeklyTaskDefinition, WeeklyTaskProgress } from "$lib/models/weekly-tasks";
	import { getNextWeeklyReset, formatResetCountdown } from "$lib/utils/reset";
	import { m } from "$lib/paraglide/messages";
	import { Button } from "$lib/components/ui";

	function localizeCategory(cat: string): string {
		return cat === "boss" ? m.weekly_type_boss() : m.weekly_type_normal();
	}

	// The task data carries no prose: descriptions are looked up by task id.
	// Task names are game proper nouns and stay English (data).
	const TASK_DESCRIPTIONS: Record<string, () => string> = {
		altar_of_blood: () => m.weekly_task_altar_of_blood_desc(),
	};
	function taskDescription(id: string): string {
		return TASK_DESCRIPTIONS[id]?.() ?? "";
	}

	// Roll progress over if the weekly reset passes while the app is open.
	// Re-checked on the shared tick (and on mount); a no-op while the week key matches.
	$effect(() => {
		void checkWeeklyRollover($tickStore);
	});

	// Weekly reset countdown (Sunday 00:00 UTC)
	let weeklyResetMs = $derived(getNextWeeklyReset(new Date($tickStore)).getTime() - $tickStore);

	let progressMap = $derived(
		new Map($weeklyTasksProgressStore.map((p) => [p.taskId, p]))
	);

	const EMPTY_PROGRESS: WeeklyTaskProgress = {
		taskId: "",
		highestStageCleared: 0,
		completedThisWeek: false,
		firstClearStages: [],
		weekStartIso: "",
	};

	function getProgress(taskId: string): WeeklyTaskProgress {
		return progressMap.get(taskId) ?? EMPTY_PROGRESS;
	}

	// Older builds accepted out-of-range manual entries. Display the nearest
	// valid stage without rewriting progress just because the screen opened.
	function visibleProgress(task: WeeklyTaskDefinition): WeeklyTaskProgress {
		const progress = getProgress(task.id);
		const stage = Math.max(0, Math.min(task.stages.length, progress.highestStageCleared));
		return stage === progress.highestStageCleared ? progress : { ...progress, highestStageCleared: stage };
	}

	// Collapsible sections per task
	let showApDp = $state<Record<string, boolean>>({});
	let showFirstClear = $state<Record<string, boolean>>({});

	function toggleApDp(taskId: string) {
		showApDp = { ...showApDp, [taskId]: !showApDp[taskId] };
	}

	function toggleFirstClearSection(taskId: string) {
		showFirstClear = { ...showFirstClear, [taskId]: !showFirstClear[taskId] };
	}

	function handleStageChange(task: WeeklyTaskDefinition, input: HTMLInputElement) {
		const stage = Math.max(0, Math.min(task.stages.length, Math.trunc(input.valueAsNumber || 0)));
		// At an unchanged boundary the store won't cause a new DOM write.
		input.value = String(stage);
		if (stage !== getProgress(task.id).highestStageCleared) setHighestStage(task.id, stage);
	}

	function incrementStage(task: WeeklyTaskDefinition) {
		const p = visibleProgress(task);
		if (p.highestStageCleared < task.stages.length) {
			setHighestStage(task.id, p.highestStageCleared + 1);
		}
	}

	function decrementStage(task: WeeklyTaskDefinition) {
		const p = visibleProgress(task);
		if (p.highestStageCleared > 0) {
			setHighestStage(task.id, p.highestStageCleared - 1);
		}
	}

	function toggleFirstClear(taskId: string, stage: number) {
		const p = getProgress(taskId);
		if (p.firstClearStages.includes(stage)) {
			unmarkFirstClear(taskId, stage);
		} else {
			markFirstClear(taskId, stage);
		}
	}
</script>

<div class="weekly space-y-3">
	<!-- Header -->
	<header class="gold-header flex flex-wrap items-center gap-x-2 gap-y-1">
		<img class="weekly-icon w-9 h-9" src="/icons/weekly.png" alt="" />
		<h2 class="screen-title">{m.weekly_title()}</h2>
		<div class="reset gold-subtitle flex items-center flex-wrap gap-x-2 text-fs-meta">
			<span>{m.weekly_reset_label()}</span>
			<strong class="font-mono">{formatResetCountdown(weeklyResetMs)}</strong>
		</div>
	</header>

	<!-- Task Cards -->
	{#if $weeklyTasksDataStore}
		{#each $weeklyTasksDataStore.tasks as task (task.id)}
			{@const progress = visibleProgress(task)}
			{@const pct = task.stages.length > 0 ? Math.round((progress.highestStageCleared / task.stages.length) * 100) : 0}
			<section class="task paper-card rounded-lg p-3 space-y-2.5" aria-label={task.name}>
				<!-- Card Header -->
				<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
					<div class="flex-1 min-w-[min(100%,12rem)]">
						<h3 class="text-fs-title font-headline font-bold text-foreground">{task.name}</h3>
						<p class="help-text">{taskDescription(task.id)}</p>
					</div>
					<div class="flex items-center gap-2 ml-auto">
						<span class="text-fs-meta font-mono font-bold {progress.highestStageCleared > 0 ? 'text-foreground' : 'text-muted-foreground'}">
							{progress.highestStageCleared}/{task.stages.length}
						</span>
						<button
							onclick={() => toggleCompletedThisWeek(task.id)}
							role="checkbox"
							aria-checked={progress.completedThisWeek}
							class="done-toggle flex items-center gap-1.5 text-fs-body text-foreground"
							title={progress.completedThisWeek ? m.weekly_mark_incomplete() : m.weekly_mark_done()}
						>
							<span class="done-box w-5 h-5 flex items-center justify-center rounded border text-fs-body transition-colors
								{progress.completedThisWeek
									? 'bg-primary/20 border-primary/50 text-primary'
									: 'border-outline-variant text-muted-foreground'}">{progress.completedThisWeek ? "✓" : ""}</span>
							<span>{m.weekly_done_label()}</span>
						</button>
					</div>
				</div>

				<!-- Stage Progress Bar -->
				<div class="space-y-1">
					<div class="stages" role="progressbar" aria-label={m.weekly_highest_cleared()} aria-valuenow={progress.highestStageCleared} aria-valuemax={task.stages.length}>
						{#each task.stages as s (s.stage)}
							{@const cleared = s.stage <= progress.highestStageCleared}
							{@const isBoss = s.category === "boss"}
							{@const segClass = cleared
								? (isBoss ? "seg-boss-cleared" : "seg-cleared")
								: (isBoss ? "seg-boss" : "seg-pending")}
							<div
								class="segment transition-colors {segClass}"
								title={m.weekly_segment_title({ stage: s.stage, category: localizeCategory(s.category), ap: s.apRequired, dp: s.dpRequired })}
							>
								{#if isBoss}
									<span class="seg-b">B</span>
								{:else if cleared}
									<span class="stage-mark" aria-hidden="true"></span>
								{/if}
							</div>
						{/each}
					</div>
					<p class="text-fs-meta text-muted-foreground">{m.weekly_boss_legend()}</p>
					<div class="flex items-center justify-between text-fs-meta text-muted-foreground">
						<span>{m.weekly_stage_label({ n: 1 })}</span>
						<span class="font-mono text-foreground">{pct}%</span>
						<span>{m.weekly_stage_label({ n: task.stages.length })}</span>
					</div>
				</div>

				<!-- Stage Selector -->
				<div class="stage-controls flex flex-wrap items-center gap-2">
					<span class="text-fs-meta text-muted-foreground">{m.weekly_highest_cleared()}</span>
					<div class="flex items-center gap-1">
						<button
							onclick={() => decrementStage(task)}
							aria-label={`− ${m.weekly_highest_cleared()}`}
							disabled={progress.highestStageCleared <= 0}
							class="w-6 h-6 flex items-center justify-center text-fs-body paper-input rounded hover:bg-white/5"
						>-</button>
						<input
							type="number"
							aria-label={m.weekly_highest_cleared()}
							value={progress.highestStageCleared}
							onchange={(e) => handleStageChange(task, e.currentTarget)}
							min="0"
							max={task.stages.length}
							class="paper-input text-fs-body px-2 py-1 w-14 text-center font-mono no-spinner"
						/>
						<button
							onclick={() => incrementStage(task)}
							aria-label={`+ ${m.weekly_highest_cleared()}`}
							disabled={progress.highestStageCleared >= task.stages.length}
							class="w-6 h-6 flex items-center justify-center text-fs-body paper-input rounded hover:bg-white/5"
						>+</button>
						<Button
							variant="secondary"
							size="sm"
							onclick={() => setHighestStage(task.id, task.stages.length)}
							disabled={progress.highestStageCleared >= task.stages.length}
						>{m.weekly_btn_max()}</Button>
					</div>
				</div>

				<!-- AP/DP Reference (collapsible) -->
				<div>
					<button
						onclick={() => toggleApDp(task.id)}
						aria-expanded={!!showApDp[task.id]}
						class="flex items-center gap-1 text-left text-fs-meta text-muted-foreground hover:text-foreground transition-colors"
					>
						<span class="text-fs-body" aria-hidden="true">{showApDp[task.id] ? "▼" : "▶"}</span>
						<span class="font-headline font-bold uppercase tracking-eyebrow">{m.weekly_apdp_header()}</span>
					</button>
					{#if showApDp[task.id]}
						<div class="mt-1.5 overflow-x-auto rounded border">
							<table class="w-full text-fs-body">
								<thead>
									<tr class="bg-white/5">
										<th class="px-2 py-1 text-left text-muted-foreground font-medium">{m.weekly_table_stage()}</th>
										<th class="px-2 py-1 text-center text-muted-foreground font-medium">{m.weekly_table_type()}</th>
										<th class="px-2 py-1 text-center text-muted-foreground font-medium">{m.weekly_table_ap()}</th>
										<th class="px-2 py-1 text-center text-muted-foreground font-medium">{m.weekly_table_dp()}</th>
									</tr>
								</thead>
								<tbody>
									{#each task.stages as s (s.stage)}
										{@const cleared = s.stage <= progress.highestStageCleared}
										<tr class="border-t" class:cleared>
											<td class="px-2 py-0.5 font-mono">{s.stage}{cleared ? " ✓" : ""}</td>
											<td class="px-2 py-0.5 text-center">
												{#if s.category === 'boss'}
													<span class="boss-chip">{localizeCategory(s.category)}</span>
												{:else}
													<span class="text-foreground/70">{localizeCategory(s.category)}</span>
												{/if}
											</td>
											<td class="px-2 py-0.5 text-center font-mono">{s.apRequired}</td>
											<td class="px-2 py-0.5 text-center font-mono">{s.dpRequired}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</div>

				<!-- First Clear Tracker (collapsible) -->
				<div>
					<button
						onclick={() => toggleFirstClearSection(task.id)}
						aria-expanded={!!showFirstClear[task.id]}
						class="flex items-center gap-1 text-left text-fs-meta text-muted-foreground hover:text-foreground transition-colors"
					>
						<span class="text-fs-body" aria-hidden="true">{showFirstClear[task.id] ? "▼" : "▶"}</span>
						<span class="font-headline font-bold uppercase tracking-eyebrow">{m.weekly_first_clear_header()}</span>
						<span class="text-fs-body font-mono text-foreground ml-1">
							{progress.firstClearStages.length}/{task.stages.length}
						</span>
					</button>
					{#if showFirstClear[task.id]}
						<div class="rewards mt-1.5 grid gap-1">
							{#each task.stages as s (s.stage)}
								{@const claimed = progress.firstClearStages.includes(s.stage)}
								<button
									onclick={() => toggleFirstClear(task.id, s.stage)}
									aria-pressed={claimed}
									aria-label={m.weekly_first_clear_btn_title({ stage: s.stage, category: localizeCategory(s.category), state: claimed ? m.weekly_first_clear_claimed() : m.weekly_first_clear_unclaimed() })}
									class="h-7 flex items-center justify-center rounded text-fs-body font-mono transition-colors border
										{claimed
											? 'bg-primary/20 border-primary/50 text-primary'
											: s.category === 'boss'
												? 'fc-boss text-foreground hover:border-foreground'
												: 'border-outline-variant text-muted-foreground hover:border-foreground'}"
									title={m.weekly_first_clear_btn_title({ stage: s.stage, category: localizeCategory(s.category), state: claimed ? m.weekly_first_clear_claimed() : m.weekly_first_clear_unclaimed() })}
								>
									{s.stage}{claimed ? "✓" : ""}
								</button>
							{/each}
						</div>
					{/if}
				</div>
			</section>
		{/each}
	{:else}
		<div class="text-center py-8" role="status">
			<p class="text-fs-meta text-muted-foreground">{m.weekly_loading()}</p>
		</div>
	{/if}
</div>

<style>
	.weekly {
		container: weekly / inline-size;
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.weekly .gold-header { padding: 9px 12px; }
	.reset { margin-left: auto; }
	.reset strong { color: var(--gold-heading); }
	.task {
		box-shadow: none;
		background: linear-gradient(135deg, var(--gold-wash), transparent 38%), var(--card-bg);
	}
	.task h3, .task button[aria-expanded] { color: var(--gold-ink); }
	.task button[aria-expanded] {
		width: 100%;
		min-height: 30px;
		padding-top: 6px;
		border-top: 1px solid var(--hairline);
	}
	.task button[aria-expanded]:hover { color: var(--ink); }
	.done-toggle {
		border-radius: 6px;
		padding: 4px 7px;
		background: var(--chip);
	}
	.done-toggle[aria-checked="true"] { color: var(--live-ink); }
	.done-toggle:hover, .stage-controls button:not(:disabled):hover,
	.rewards button:hover { background: var(--gold-selected); }
	.stage-controls { justify-content: space-between; }
	.stage-controls .paper-input { border-radius: 6px; }
	.stage-controls button:disabled { cursor: default; }
	.stage-controls button.paper-input:disabled { color: var(--ink-faint); }
	.stages {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(15px, 1fr));
		gap: 2px;
	}
	.segment {
		display: grid;
		place-items: center;
		height: 19px;
		border-radius: 3px;
		font-size: var(--fs-meta);
		line-height: 1;
		font-weight: var(--fw-strong);
	}
	.seg-pending { background: var(--track); }
	.seg-cleared { background: var(--gold-ink); }
	.stage-mark {
		width: 6px;
		height: 6px;
		transform: rotate(45deg);
		background: var(--card-bg);
	}
	/* A hollow, dashed boss segment becomes a solid underlined B after clearing. */
	.seg-boss { border: 1px dashed var(--amber-ink); color: var(--amber-ink); }
	.seg-boss-cleared .seg-b { text-decoration: underline; }
	.seg-boss-cleared, .boss-chip {
		background: var(--amber);
		color: #21180d;
	}
	.boss-chip {
		display: inline-block;
		padding: 0 6px;
		border-radius: 6px;
		font-weight: var(--fw-strong);
		font-size: var(--fs-eyebrow);
		line-height: 1.5;
	}
	.cleared { background: var(--gold-wash); }
	.rewards { grid-template-columns: repeat(auto-fit, minmax(42px, 1fr)); }
	.fc-boss { border-color: var(--amber-ink); border-style: dashed; }
	.rewards button[aria-pressed="true"] {
		color: var(--live-ink);
		background: color-mix(in srgb, var(--live-ink) 8%, var(--card-bg));
		border-color: var(--live-ink);
	}
	@container weekly (max-width: 459px) {
		.weekly .gold-header { padding: 6px 8px; }
		.weekly-icon { display: none; }
		.reset { margin-left: 0; }
		.task { padding: 9px; }
		.stages { grid-template-columns: repeat(12, minmax(0, 1fr)); }
		.stage-controls > div { flex-wrap: wrap; }
		th, td { padding-inline: 4px; }
	}
</style>
