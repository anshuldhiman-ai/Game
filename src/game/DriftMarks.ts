import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';

const FLOATS_PER_SEGMENT = 18;

export class DriftMarks {
  public readonly group = new THREE.Group();

  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.MeshBasicMaterial({
    color: 0x141414,
    depthWrite: false,
    opacity: 0.56,
    side: THREE.DoubleSide,
    transparent: true,
  });
  private readonly previous: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly direction = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly segment = new Float32Array(FLOATS_PER_SEGMENT);
  private capacity = 512;
  private vertexCount = 0;
  private tracking = false;
  private fullUploadRequired = false;

  constructor() {
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(this.capacity * FLOATS_PER_SEGMENT), 3),
    );
    this.geometry.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.group.renderOrder = 1;
  }

  public update(vehicle: Vehicle | null): void {
    if (!vehicle || !vehicle.isSliding || vehicle.isAirborne || vehicle.speed < 4) {
      this.tracking = false;
      return;
    }

    const points = vehicle.getDriftWheelPositions();
    if (!this.tracking) {
      this.previous[0].copy(points[0]);
      this.previous[1].copy(points[1]);
      this.tracking = true;
      return;
    }

    const firstVertex = this.vertexCount;
    const width = THREE.MathUtils.clamp(
      0.11 + Math.abs(vehicle.physics.lateralSpeed) * 0.006,
      0.11,
      0.2,
    );
    for (let wheel = 0; wheel < 2; wheel++) {
      const from = this.previous[wheel];
      const to = points[wheel];
      const distance = from.distanceTo(to);
      if (distance < 0.08) continue;

      this.direction.subVectors(to, from).setY(0);
      if (this.direction.lengthSq() < 1e-8) continue;
      this.direction.normalize();
      this.side.set(this.direction.z, 0, -this.direction.x).multiplyScalar(width * 0.5);
      this.appendQuad(from, to, this.side);
      from.copy(to);
    }

    if (this.vertexCount > firstVertex) {
      const attribute = this.geometry.getAttribute('position') as THREE.BufferAttribute;
      attribute.clearUpdateRanges();
      if (this.fullUploadRequired) {
        attribute.addUpdateRange(0, this.vertexCount * 3);
        this.fullUploadRequired = false;
      } else {
        attribute.addUpdateRange(firstVertex * 3, (this.vertexCount - firstVertex) * 3);
      }
      attribute.needsUpdate = true;
    }
  }

  private appendQuad(from: THREE.Vector3, to: THREE.Vector3, side: THREE.Vector3): void {
    this.ensureCapacity(this.vertexCount + 6);
    this.segment.set([
      from.x - side.x, from.y, from.z - side.z,
      from.x + side.x, from.y, from.z + side.z,
      to.x + side.x, to.y, to.z + side.z,
      from.x - side.x, from.y, from.z - side.z,
      to.x + side.x, to.y, to.z + side.z,
      to.x - side.x, to.y, to.z - side.z,
    ]);
    const attribute = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    (attribute.array as Float32Array).set(this.segment, this.vertexCount * 3);
    this.vertexCount += 6;
    this.geometry.setDrawRange(0, this.vertexCount);
  }

  private ensureCapacity(requiredVertices: number): void {
    if (requiredVertices <= this.capacity * 6) return;
    this.capacity *= 2;
    const current = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const expanded = new Float32Array(this.capacity * FLOATS_PER_SEGMENT);
    expanded.set(current.array as Float32Array, 0);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(expanded, 3));
    this.fullUploadRequired = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
