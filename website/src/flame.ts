import * as THREE from 'three';

/** A ring of blue flame that flickers. */
export function flame(radius: number) {
  const count = 36;
  const geometry = new THREE.ConeGeometry(0.0045, 0.026, 6, 1, true);
  geometry.translate(0, 0.013, 0);
  const material = new THREE.MeshBasicMaterial({ color: '#3f7dff', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  const tips = new THREE.MeshBasicMaterial({ color: '#9fc2ff', transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
  const group = new THREE.Group();
  for (const [mesh, scale] of [[new THREE.InstancedMesh(geometry, material, count), 1], [new THREE.InstancedMesh(geometry, tips, count), 0.55]] as const) {
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2;
      matrix.compose(new THREE.Vector3(Math.cos(angle) * radius, 0.018, Math.sin(angle) * radius),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(angle) * 0.75, 0, -Math.cos(angle) * 0.75)), new THREE.Vector3(scale, scale, scale));
      mesh.setMatrixAt(i, matrix);
    }
    group.add(mesh);
  }
  const halo = new THREE.Mesh(new THREE.RingGeometry(radius * 0.8, radius * 1.45, 48), new THREE.MeshBasicMaterial({ color: '#2a5cff', transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.021;
  group.add(halo);
  return group;
}
