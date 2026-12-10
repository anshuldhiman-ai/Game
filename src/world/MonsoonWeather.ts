import * as THREE from 'three';

/**
 * Lightweight 60fps Indian Monsoon rain particle system that follows the player.
 * Uses a single LineSegments draw call (650 rain streaks) so GPU load stays minimal.
 */
export class MonsoonWeather {
  public active = false;
  private lines: THREE.LineSegments;
  private positions: Float32Array;
  private speeds: Float32Array;
  private readonly count = 650;
  private readonly radius = 38;
  private readonly height = 28;

  constructor(scene: THREE.Scene) {
    this.positions = new Float32Array(this.count * 2 * 3);
    this.speeds = new Float32Array(this.count);

    for (let i = 0; i < this.count; i++) {
      const x = (Math.random() - 0.5) * this.radius * 2;
      const y = Math.random() * this.height;
      const z = (Math.random() - 0.5) * this.radius * 2;
      this.speeds[i] = 24 + Math.random() * 14;

      const base = i * 6;
      this.positions[base] = x;
      this.positions[base + 1] = y;
      this.positions[base + 2] = z;
      this.positions[base + 3] = x - 0.14;
      this.positions[base + 4] = y + 1.15;
      this.positions[base + 5] = z - 0.06;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xcbe4ff,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });

    this.lines = new THREE.LineSegments(geo, mat);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  public toggle(): boolean {
    this.active = !this.active;
    this.lines.visible = this.active;
    return this.active;
  }

  public update(dt: number, centerPos: THREE.Vector3): void {
    if (!this.active) return;

    this.lines.position.set(centerPos.x, 0, centerPos.z);
    const posAttr = this.lines.geometry.getAttribute('position') as THREE.BufferAttribute;

    for (let i = 0; i < this.count; i++) {
      const base = i * 6;
      const fall = this.speeds[i] * dt;
      this.positions[base + 1] -= fall;
      this.positions[base + 4] -= fall;

      if (this.positions[base + 1] < 0) {
        const y = this.height + Math.random() * 4;
        const x = (Math.random() - 0.5) * this.radius * 2;
        const z = (Math.random() - 0.5) * this.radius * 2;
        this.positions[base] = x;
        this.positions[base + 1] = y;
        this.positions[base + 2] = z;
        this.positions[base + 3] = x - 0.14;
        this.positions[base + 4] = y + 1.15;
        this.positions[base + 5] = z - 0.06;
      }
    }
    posAttr.needsUpdate = true;
  }
}
