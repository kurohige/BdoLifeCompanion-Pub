import { SAILOR_SPEED_TABLE, type SailorStatus } from "$lib/models/bartering";

const outgoingRolls = new Map(SAILOR_SPEED_TABLE.map((entry) => [entry.level, entry]));

const likelyRoll: Record<SailorStatus, (entry: (typeof SAILOR_SPEED_TABLE)[number]) => number> = {
	below_average: (entry) => entry.medianRoll * 0.7,
	average: (entry) => entry.medianRoll,
	above_average: (entry) => entry.maxRoll * 0.8,
};

/** Project level-10 speed from the rolls leaving each remaining level. */
export function projectSpeed(level: number, speed: number, status: SailorStatus): { likely: number; max: number } {
	if (level >= 10) return { likely: speed, max: speed };

	let likelyGain = 0;
	let maxGain = 0;
	const getLikelyRoll = likelyRoll[status] ?? likelyRoll.below_average;
	for (let currentLevel = level; currentLevel < 10; currentLevel++) {
		const entry = outgoingRolls.get(currentLevel);
		if (!entry) continue;
		likelyGain += getLikelyRoll(entry);
		maxGain += entry.maxRoll;
	}

	return {
		likely: Math.round((speed + likelyGain) * 100) / 100,
		max: Math.round((speed + maxGain) * 100) / 100,
	};
}
