import * as THREE from "three";
import type { BarterTier } from "$lib/models/bartering";

const PIN_HEIGHT = 26;

export function pinScale(open: boolean, hovered: boolean) {
	return open ? 1.3 : hovered ? 1.2 : 1;
}

/** CSS-pixel coordinates, with each complete model above its ground point. */
export function createMapPins(tierColors: ReadonlyMap<BarterTier, THREE.Color>) {
	const scene = new THREE.Scene();
	const camera = new THREE.OrthographicCamera(0, 1, 0, -1, 1, 4_000_000);
	camera.position.z = 3_900_000;
	const profile = [
		[0, 0], [0.8, 1.2], [2, 3], [3.7, 5.2], [5.4, 7.6], [7.1, 10.2],
		[8.6, 13], [9.4, 15.8], [9.5, 17.4], [9, 20], [7.6, 22.6],
		[5.6, 24.5], [3, 25.6], [0, PIN_HEIGHT],
	].map(([radius, height]) => new THREE.Vector2(radius, height));
	const enamel = new THREE.LatheGeometry(profile, 24);
	const bezel = new THREE.TorusGeometry(3.2, 0.9, 8, 24);
	bezel.translate(0, 16, 8.8);
	const materials = [
		new THREE.MeshPhongMaterial({ specular: 0xfff7eb, shininess: 48 }),
		new THREE.MeshPhongMaterial({ specular: 0xffffff, shininess: 125 }),
	];
	materials[0].onBeforeCompile = (shader) => {
		shader.fragmentShader = shader.fragmentShader.replace(
			"#include <opaque_fragment>",
			`// Soft reflection along the curved sides of the enamel.
			float edge = 1.0 - clamp(normal.z, 0.0, 1.0);
			outgoingLight += vec3(0.39, 0.48, 0.58) * smoothstep(0.45, 1.0, edge);
			#include <opaque_fragment>`,
		);
	};
	const geometries = [enamel, bezel];
	const fill = new THREE.DirectionalLight(0xffefd7, 1);
	fill.position.set(3, -2, 2);
	const key = new THREE.DirectionalLight(0xffffff, 2.6);
	const worldLight = new THREE.Vector3(-0.65, 1, 0.6).normalize();
	const keyOffset = new THREE.Vector3(-0.88, 1.1, 0.53);
	const silver = new THREE.Color(0xb8c9d5);
	const brass = new THREE.Color(0xe4aa43);
	const white = new THREE.Color(0xffffff);
	scene.add(new THREE.AmbientLight(0xdce9ff, 1.15), fill, key);

	let capacity = 0;
	let batches: THREE.InstancedMesh[] = [];
	let visible = 0;
	let instancesChanged = false;
	const matrix = new THREE.Matrix4();

	return {
		begin(total: number, width: number, height: number, worldToView: THREE.Matrix4) {
			visible = 0;
			instancesChanged = true;
			if (total > capacity) {
				for (const batch of batches) {
					scene.remove(batch);
					batch.dispose();
				}
				capacity = Math.max(total, capacity * 2);
				batches = geometries.map((geometry, index) => {
					const batch = new THREE.InstancedMesh(geometry, materials[index], capacity);
					batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
					batch.frustumCulled = false;
					return batch;
				});
				scene.add(...batches);
			}
			if (camera.right !== width || camera.bottom !== -height) {
				camera.right = width;
				camera.bottom = -height;
				camera.updateProjectionMatrix();
			}
			// The bezel stays readable from above. Rotate the key with the map so the
			// specular response moves across the curved surface during orbit and tilt.
			key.position.copy(worldLight).transformDirection(worldToView);
			key.position.multiplyScalar(0.52).add(keyOffset);
		},
		add(x: number, y: number, order: number, scale: number, tier: BarterTier, custom: boolean) {
			matrix.makeScale(scale, scale, scale);
			// Leave room for the full pin depth between DOM-equivalent stacking orders.
			matrix.setPosition(x, -y, order * 40);
			for (const batch of batches) batch.setMatrixAt(visible, matrix);
			batches[0].setColorAt(visible, tierColors.get(tier) ?? white);
			batches[1].setColorAt(visible, custom ? brass : silver);
			visible++;
		},
		render(renderer: THREE.WebGLRenderer) {
			if (!visible) return;
			if (instancesChanged) {
				for (const batch of batches) {
					batch.count = visible;
					batch.instanceMatrix.needsUpdate = true;
					if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
				}
				instancesChanged = false;
			}
			const autoClear = renderer.autoClear;
			renderer.autoClear = false;
			try {
				renderer.clearDepth();
				renderer.render(scene, camera);
			} finally {
				renderer.autoClear = autoClear;
			}
		},
		dispose() {
			for (const batch of batches) batch.dispose();
			for (const geometry of geometries) geometry.dispose();
			for (const material of materials) material.dispose();
			scene.clear();
		},
	};
}
