/**
 * Loads the five fishing files of `map/fishing/` (docs/FISHING_ZONES_DESIGN.md sections 1 and 5):
 * the two JSON files and the polygons and spans files, each checked against the manifest block's
 * size and SHA-256 before it is parsed. The index (3D only) is loaded apart, by `loadFishingIndex`,
 * when 3D starts.
 *
 * Pure apart from `fetch`, which is passed in, so it is tested without the Tauri scheme. Never
 * throws: a bad file gives `{ ok: false, reason }`.
 */
import type { FishingBlock, FishingFish, FishingZonesFile, FishingFishFile, FishZones, ZoneIndex, ZoneShape, ZoneSpans } from "$lib/models/fishing";
import { invertFishZones, parseFishFile, parseZonesFile, readIndex, readPolygons, readSpans } from "./fishing-zones";

export interface FishingData {
	block: FishingBlock;
	zones: FishingZonesFile;
	fish: FishingFishFile;
	fishById: Map<number, FishingFish>;
	/** One shape per zone index; empty for land and void. */
	shapes: ZoneShape[];
	spans: ZoneSpans;
	/** Fish item id to its zones, inverted from the zones' loot rows and sightings. */
	byFish: Map<number, FishZones>;
}

export type FishingLoad = { ok: true; data: FishingData } | { ok: false; reason: string };

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** zlib-deflated bytes back to the original (`DecompressionStream`, in every WebView2 and in Node). */
export async function inflate(bytes: ArrayBuffer): Promise<ArrayBuffer> {
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
	return new Response(stream).arrayBuffer();
}

type UrlFor = (path: string, revision: string) => string;

/** A file's stored bytes, with its length and hash checked; `null` with the reason in `why`. */
async function fetchChecked(
	ref: { file: string; bytes: number; sha256: string },
	revision: string,
	urlFor: UrlFor,
	fetchFn: typeof fetch,
	why: string[],
): Promise<ArrayBuffer | null> {
	let res: Response;
	try {
		res = await fetchFn(urlFor(ref.file, revision));
	} catch {
		why.push(`${ref.file} could not be fetched`);
		return null;
	}
	if (!res.ok) {
		why.push(`${ref.file} could not be read (${res.status})`);
		return null;
	}
	const bytes = await res.arrayBuffer();
	if (bytes.byteLength !== ref.bytes) {
		why.push(`${ref.file} has the wrong size`);
		return null;
	}
	if ((await sha256Hex(bytes)) !== ref.sha256) {
		why.push(`${ref.file} fails its SHA-256`);
		return null;
	}
	return bytes;
}

export async function loadFishingFiles(
	block: FishingBlock,
	urlFor: UrlFor,
	fetchFn: typeof fetch = fetch,
): Promise<FishingLoad> {
	const why: string[] = [];
	const rev = block.revision;
	const f = block.files;
	try {
		const [zonesRaw, fishRaw, polyRaw, spansRaw] = await Promise.all([
			fetchChecked(f.zones, rev, urlFor, fetchFn, why),
			fetchChecked(f.fish, rev, urlFor, fetchFn, why),
			fetchChecked(f.polygons, rev, urlFor, fetchFn, why),
			fetchChecked(f.spans, rev, urlFor, fetchFn, why),
		]);
		if (!zonesRaw || !fishRaw || !polyRaw || !spansRaw) return { ok: false, reason: why.join("; ") };

		const zones = parseZonesFile(JSON.parse(new TextDecoder().decode(zonesRaw)));
		if (!zones) return { ok: false, reason: "fishing-zones.json failed validation" };
		const fish = parseFishFile(JSON.parse(new TextDecoder().decode(fishRaw)));
		if (!fish) return { ok: false, reason: "fishing-fish.json failed validation" };

		const polyBytes = await inflate(polyRaw);
		if (polyBytes.byteLength !== f.polygons.inflated) return { ok: false, reason: "zone-polygons.bin inflates to the wrong size" };
		const shapes = readPolygons(polyBytes);
		if (!shapes) return { ok: false, reason: "zone-polygons.bin failed validation" };

		const spanBytes = await inflate(spansRaw);
		if (spanBytes.byteLength !== f.spans.inflated) return { ok: false, reason: "zone-spans.bin inflates to the wrong size" };
		const spans = readSpans(spanBytes);
		if (!spans) return { ok: false, reason: "zone-spans.bin failed validation" };

		if (zones.zones.length !== block.zoneCount || shapes.length !== block.zoneCount) {
			return { ok: false, reason: "the files disagree on the zone count" };
		}
		return {
			ok: true,
			data: {
				block,
				zones,
				fish,
				fishById: new Map(fish.fish.map((x) => [x.id, x])),
				shapes,
				spans,
				byFish: invertFishZones(zones.zones),
			},
		};
	} catch (e) {
		return { ok: false, reason: String(e) };
	}
}

export type FishingIndexLoad = { ok: true; index: ZoneIndex } | { ok: false; reason: string };

/**
 * `zone-index.bin`, for the 3D highlight only (loaded when 3D starts, never by 2D): size and SHA-256
 * against the block, the inflated length, the header, and the header's size against the block's.
 * Never throws.
 */
export async function loadFishingIndex(
	block: FishingBlock,
	urlFor: UrlFor,
	fetchFn: typeof fetch = fetch,
): Promise<FishingIndexLoad> {
	const why: string[] = [];
	const ref = block.files.index;
	try {
		const raw = await fetchChecked(ref, block.revision, urlFor, fetchFn, why);
		if (!raw) return { ok: false, reason: why.join("; ") };
		const bytes = await inflate(raw);
		if (bytes.byteLength !== ref.inflated) return { ok: false, reason: "zone-index.bin inflates to the wrong size" };
		const index = readIndex(bytes);
		if (!index) return { ok: false, reason: "zone-index.bin failed validation" };
		if (index.width !== ref.width || index.height !== ref.height || index.pxPerTexel !== ref.pxPerTexel) {
			return { ok: false, reason: "zone-index.bin does not match the manifest's size" };
		}
		return { ok: true, index };
	} catch (e) {
		return { ok: false, reason: String(e) };
	}
}
