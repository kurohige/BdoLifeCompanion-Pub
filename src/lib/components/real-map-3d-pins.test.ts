import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { createMapPins, pinScale } from "./real-map-3d-pins";

function setup() {
	const pins = createMapPins(new Map([[3, new THREE.Color("#2f6fa8")]]));
	const draw = vi.fn<(scene: THREE.Scene, camera: THREE.OrthographicCamera) => void>();
	const renderer = { autoClear: true, clearDepth: vi.fn(), render: draw };
	const render = () => pins.render(renderer as unknown as THREE.WebGLRenderer);
	const batches = () =>
		draw.mock.lastCall![0].children.filter((child) => child instanceof THREE.InstancedMesh);
	return { pins, renderer, draw, render, batches };
}

describe("3D barter pins", () => {
	it("uses curved geometry and holds the tip at the marker through hover and open scaling", () => {
		const { pins, renderer, draw, render, batches } = setup();
		pins.begin(3, 800, 600, new THREE.Matrix4());
		pins.add(270, 310, 12000, pinScale(false, false), 3, false);
		pins.add(270, 310, 90000, pinScale(false, true), 3, false);
		pins.add(270, 310, 40000, pinScale(true, true), 3, true);
		render();
		const [enamel, bezel] = batches();
		enamel.geometry.computeBoundingBox();
		const bounds = enamel.geometry.boundingBox!;
		expect(bounds.min.y).toBe(0);
		expect(bounds.max.y).toBe(26);
		expect(bounds.max.z - bounds.min.z).toBeGreaterThan(18);
		expect(enamel.count).toBe(3);
		expect(bezel.count).toBe(3);
		const camera = draw.mock.lastCall![1];
		camera.updateMatrixWorld();
		const instance = new THREE.Matrix4();
		[1, 1.2, 1.3].forEach((scale, index) => {
			enamel.getMatrixAt(index, instance);
			expect(new THREE.Vector3().setFromMatrixScale(instance).x).toBeCloseTo(scale);
			const tip = new THREE.Vector3().applyMatrix4(instance).project(camera);
			expect((tip.x + 1) * 400).toBeCloseTo(270);
			expect((1 - tip.y) * 300).toBeCloseTo(310);
		});
		const color = new THREE.Color();
		bezel.getColorAt(0, color);
		expect(color.getHex()).toBe(0xb8c9d5);
		bezel.getColorAt(2, color);
		expect(color.getHex()).toBe(0xe4aa43);
		expect(renderer.clearDepth).toHaveBeenCalledOnce();
		expect(renderer.autoClear).toBe(true);
		pins.dispose();
	});

	it("draws only populated batches, moves the key light with the view, and disposes resources", () => {
		const { pins, draw, render, batches } = setup();
		pins.begin(1, 400, 300, new THREE.Matrix4());
		render();
		expect(draw).not.toHaveBeenCalled();
		pins.add(20, 50, 10001, 1, 3, false);
		render();
		const scene = draw.mock.lastCall![0];
		const key = scene.children.find((child) => child instanceof THREE.DirectionalLight && child.intensity === 2.6)!;
		const initialLight = key.position.clone();
		const [oldEnamel] = batches();
		const disposeInstances = vi.fn();
		oldEnamel.addEventListener("dispose", disposeInstances);
		pins.begin(2, 400, 300, new THREE.Matrix4().makeRotationY(Math.PI / 3));
		expect(disposeInstances).toHaveBeenCalledOnce();
		expect(key.position.equals(initialLight)).toBe(false);
		pins.add(20, 50, 10001, 1, 3, false);
		render();
		const [enamel] = batches();
		expect(enamel.count).toBe(1);
		const disposeGeometry = vi.fn();
		enamel.geometry.addEventListener("dispose", disposeGeometry);
		pins.dispose();
		expect(disposeGeometry).toHaveBeenCalledOnce();
		expect(scene.children).toHaveLength(0);
	});
});
