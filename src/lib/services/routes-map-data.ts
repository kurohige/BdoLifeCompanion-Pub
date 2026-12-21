import type { IslandNode, RouteSession } from "$lib/models/bartering";
import type { MapMarker } from "$lib/models/world-map";

export function routesMapData(nodes: IslandNode[], session: RouteSession | null, openId: string | null) {
	const counts = new Map<string, number>();
	const route: string[] = [];
	for (const trade of session?.trades ?? []) {
		counts.set(trade.nodeId, (counts.get(trade.nodeId) ?? 0) + trade.qty);
		if (route.at(-1) !== trade.nodeId) route.push(trade.nodeId);
	}
	const last = route.at(-1);
	const markers: MapMarker[] = nodes.map((node) => ({
		id: node.id,
		name: node.name,
		tier: node.tier,
		region: node.region,
		x: node.x,
		y: node.y,
		count: counts.get(node.id) ?? 0,
		isLast: last === node.id,
		isOpen: openId === node.id,
		isCustom: "custom" in node && node.custom === true,
	}));
	return { markers, route };
}
