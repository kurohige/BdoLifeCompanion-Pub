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

	// Collapsible sections per task
	let showApDp = $state<Record<string, boolean>>({});
	let showFirstClear = $state<Record<string, boolean>>({});

	function toggleApDp(taskId: string) {
		showApDp = { ...showApDp, [taskId]: !showApDp[taskId] };
	}

	function toggleFirstClearSection(taskId: string) {
		showFirstClear = { ...showFirstClear, [taskId]: !showFirstClear[taskId] };
	}

	function handleStageChange(taskId: string, value: string) {
		const n = parseInt(value || "0", 10);
		if (!isNaN(n)) setHighestStage(taskId, n);
	}

	function incrementStage(task: WeeklyTaskDefinition) {
		const p = getProgress(task.id);
		if (p.highestStageCleared < task.stages.length) {
			setHighestStage(task.id, p.highestStageCleared + 1);
		}
	}

	function decrementStage(task: WeeklyTaskDefinition) {
		const p = getProgress(task.id);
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

<div class="space-y-3">
	<!-- Header -->
	<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
		<h2 class="screen-title">{m.weekly_title()}</h2>
		<div class="flex items-center gap-2 text-fs-meta text-muted-foreground whitespace-nowrap">
			<span>{m.weekly_reset_label()}</span>
			<span class="font-mono text-foreground">{formatResetCountdown(weeklyResetMs)}</span>
		</div>
	</div>

	<!-- Task Cards -->
	{#if $weeklyTasksDataStore}
		{#each $weeklyTasksDataStore.tasks as task (task.id)}
			{@const progress = getProgress(task.id)}
			{@const pct = task.stages.length > 0 ? Math.round((progress.highestStageCleared / task.stages.length) * 100) : 0}
			<div class="paper-card rounded-lg p-3 space-y-2.5">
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
					<div class="flex gap-[2px] h-4 rounded overflow-hidden">
						{#each task.stages as s (s.stage)}
							{@const cleared = s.stage <= progress.highestStageCleared}
							{@const isBoss = s.category === "boss"}
							{@const segClass = cleared
								? (isBoss ? "seg-boss-cleared" : "bg-primary")
								: (isBoss ? "seg-boss" : "bg-secondary")}
							<div
								class="flex-1 transition-colors relative group {segClass}"
								title={m.weekly_segment_title({ stage: s.stage, category: localizeCategory(s.category), ap: s.apRequired, dp: s.dpRequired })}
							>
								{#if isBoss}
									<div class="seg-b absolute inset-0 flex items-center justify-center text-fs-body leading-none font-bold">B</div>
								{/if}
							</div>
						{/each}
					</div>
					<p class="text-fs-meta" style="color: var(--ink-muted)">{m.weekly_boss_legend()}</p>
					<div class="flex items-center justify-between text-fs-meta text-muted-foreground">
						<span>{m.weekly_stage_label({ n: 1 })}</span>
						<span class="font-mono text-foreground">{pct}%</span>
						<span>{m.weekly_stage_label({ n: task.stages.length })}</span>
					</div>
				</div>

				<!-- Stage Selector -->
				<div class="flex items-center gap-2">
					<span class="text-fs-meta text-muted-foreground w-20 shrink-0">{m.weekly_highest_cleared()}</span>
					<button
						onclick={() => decrementStage(task)}
						disabled={progress.highestStageCleared <= 0}
						class="w-6 h-6 flex items-center justify-center text-fs-body paper-input rounded hover:bg-white/5"
					>-</button>
					<input
						type="number"
						value={progress.highestStageCleared}
						onchange={(e) => handleStageChange(task.id, (e.target as HTMLInputElement).value)}
						min="0"
						max={task.stages.length}
						class="paper-input text-fs-body px-2 py-1 w-14 text-center font-mono no-spinner"
					/>
					<button
						onclick={() => incrementStage(task)}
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

				<!-- AP/DP Reference (collapsible) -->
				<div>
					<button
						onclick={() => toggleApDp(task.id)}
						class="flex items-center gap-1 text-left text-fs-meta text-muted-foreground hover:text-foreground transition-colors"
					>
						<span class="text-fs-body">{showApDp[task.id] ? "▼" : "▶"}</span>
						<span class="font-headline font-bold uppercase tracking-eyebrow">{m.weekly_apdp_header()}</span>
					</button>
					{#if showApDp[task.id]}
						<div class="mt-1.5 overflow-hidden rounded border">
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
										<tr class="border-t
											{cleared ? 'opacity-50' : ''}">
											<td class="px-2 py-0.5 font-mono">{s.stage}</td>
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
						class="flex items-center gap-1 text-left text-fs-meta text-muted-foreground hover:text-foreground transition-colors"
					>
						<span class="text-fs-body">{showFirstClear[task.id] ? "▼" : "▶"}</span>
						<span class="font-headline font-bold uppercase tracking-eyebrow">{m.weekly_first_clear_header()}</span>
						<span class="text-fs-body font-mono text-foreground ml-1">
							{progress.firstClearStages.length}/{task.stages.length}
						</span>
					</button>
					{#if showFirstClear[task.id]}
						<div class="mt-1.5 grid grid-cols-7 gap-1">
							{#each task.stages as s (s.stage)}
								{@const claimed = progress.firstClearStages.includes(s.stage)}
								<button
									onclick={() => toggleFirstClear(task.id, s.stage)}
									class="h-7 flex items-center justify-center rounded text-fs-body font-mono transition-colors border
										{claimed
											? 'bg-primary/20 border-primary/50 text-primary'
											: s.category === 'boss'
												? 'fc-boss text-foreground hover:border-foreground'
												: 'border-outline-variant text-muted-foreground hover:border-foreground'}"
									title={m.weekly_first_clear_btn_title({ stage: s.stage, category: localizeCategory(s.category), state: claimed ? m.weekly_first_clear_claimed() : m.weekly_first_clear_unclaimed() })}
								>
									{s.stage}
								</button>
							{/each}
						</div>
					{/if}
				</div>
			</div>
		{/each}
	{:else}
		<div class="text-center py-8">
			<p class="text-fs-meta text-muted-foreground">{m.weekly_loading()}</p>
		</div>
	{/if}
</div>

<style>
	/* Boss stages: amber ground carrying ink text (5:1+), so the B and the
	   "Boss" chip read at 11px. Uncleared = tint, cleared = solid. */
	.seg-boss { background: color-mix(in srgb, var(--amber) 28%, var(--track)); }
	.seg-boss-cleared { background: var(--amber); }
	.seg-b { color: var(--ink); }
	.boss-chip {
		display: inline-block;
		padding: 0 6px;
		border-radius: 6px;
		background: var(--amber);
		color: var(--ink);
		font-weight: var(--fw-strong);
		font-size: var(--fs-eyebrow);
		line-height: 1.5;
	}
	.fc-boss { border-color: var(--amber); }
	.done-toggle:focus-visible { outline: 2px solid var(--teal); outline-offset: 2px; border-radius: 6px; }
</style>
