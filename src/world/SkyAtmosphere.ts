import * as THREE from 'three';

function makeRadialGlowTexture(inner: string, mid: string, outer: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 6, 128, 128, 128);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.35, mid);
  grad.addColorStop(1, outer);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeMoonTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#e5ebf5';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle lunar maria and craters
  const craters: Array<[number, number, number, string]> = [
    [90, 95, 36, 'rgba(130, 145, 168, 0.32)'],
    [155, 80, 28, 'rgba(120, 136, 160, 0.28)'],
    [135, 155, 42, 'rgba(138, 152, 174, 0.30)'],
    [75, 165, 22, 'rgba(115, 130, 155, 0.25)'],
    [182, 135, 18, 'rgba(110, 125, 150, 0.35)'],
    [115, 55, 14, 'rgba(105, 120, 145, 0.28)'],
  ];
  for (const [cx, cy, r, col] of craters) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Realistic Sun (core + corona halo), cratered Moon (+ moonlight halo),
 * and drifting 3D multi-puff clouds that tint naturally with time of day.
 */
export class SkyAtmosphere {
  public readonly group = new THREE.Group();

  private sunGroup = new THREE.Group();
  private sunCore: THREE.Mesh;
  private sunHalo: THREE.Sprite;

  private moonGroup = new THREE.Group();
  private moonDisc: THREE.Mesh;
  private moonHalo: THREE.Sprite;

  private clouds: THREE.Group[] = [];
  private cloudMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Scene) {
    // 1. Realistic Sun
    this.sunCore = new THREE.Mesh(
      new THREE.SphereGeometry(8.5, 24, 18),
      new THREE.MeshBasicMaterial({ color: 0xfff8dc }),
    );
    this.sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeRadialGlowTexture(
          'rgba(255, 248, 210, 0.95)',
          'rgba(255, 195, 95, 0.38)',
          'rgba(255, 150, 50, 0)',
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.sunHalo.scale.set(56, 56, 1);
    this.sunGroup.add(this.sunCore, this.sunHalo);
    this.group.add(this.sunGroup);

    // 2. Realistic Cratered Moon
    this.moonDisc = new THREE.Mesh(
      new THREE.SphereGeometry(7.2, 24, 18),
      new THREE.MeshBasicMaterial({ map: makeMoonTexture(), color: 0xf1f5f9 }),
    );
    this.moonHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeRadialGlowTexture(
          'rgba(220, 235, 255, 0.72)',
          'rgba(140, 175, 235, 0.25)',
          'rgba(80, 120, 200, 0)',
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.moonHalo.scale.set(36, 36, 1);
    this.moonGroup.add(this.moonDisc, this.moonHalo);
    this.group.add(this.moonGroup);

    // 3. Drifting 3D Multi-Puff Clouds
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.88,
    });
    const puffGeo = new THREE.SphereGeometry(1, 10, 8);
    const cloudCoords: Array<[number, number, number, number]> = [
      [-115, 72, -95, 1.3], [-55, 78, -110, 1.1], [25, 74, -105, 1.4], [95, 70, -85, 1.0],
      [-125, 68, -20, 1.1], [-40, 82, -25, 1.35], [45, 76, -15, 1.2], [118, 73, -10, 1.15],
      [-95, 75, 55, 1.25], [-15, 79, 48, 1.05], [65, 71, 60, 1.35], [125, 77, 70, 1.0],
      [-105, 73, 118, 1.15], [-25, 70, 112, 1.2], [55, 76, 115, 1.1], [110, 74, 120, 1.25],
    ];

    for (const [cx, cy, cz, scale] of cloudCoords) {
      const cluster = new THREE.Group();
      cluster.position.set(cx, cy, cz);
      const puffs: Array<[number, number, number, number, number, number]> = [
        [0, 0, 0, 7.5, 3.6, 5.2],
        [-5.2, -0.6, 0.8, 5.4, 2.8, 4.2],
        [5.4, -0.5, -0.6, 5.8, 3.0, 4.4],
        [-2.2, 1.4, -0.8, 4.6, 2.6, 3.8],
        [2.6, 1.2, 0.9, 4.8, 2.7, 3.9],
      ];
      for (const [px, py, pz, sx, sy, sz] of puffs) {
        const m = new THREE.Mesh(puffGeo, this.cloudMat);
        m.position.set(px * scale, py * scale, pz * scale);
        m.scale.set(sx * scale, sy * scale, sz * scale);
        cluster.add(m);
      }
      this.clouds.push(cluster);
      this.group.add(cluster);
    }

    scene.add(this.group);
  }

  public updateTimeOfDay(timeIndex: number, sunDir: THREE.Vector3): void {
    const isNight = timeIndex === 3;
    const isSunset = timeIndex === 2;

    if (isNight) {
      this.sunGroup.visible = false;
      this.moonGroup.visible = true;
      this.moonGroup.position.copy(sunDir).multiplyScalar(235);
      this.cloudMat.color.setHex(0x2d3f5e);
      this.cloudMat.opacity = 0.65;
    } else if (isSunset) {
      this.sunGroup.visible = true;
      this.sunGroup.position.copy(sunDir).multiplyScalar(235);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setHex(0xff9d47);
      this.sunHalo.scale.set(74, 74, 1);
      this.moonGroup.visible = true;
      this.moonGroup.position.copy(sunDir).negate().setY(0.28).normalize().multiplyScalar(235);
      this.cloudMat.color.setHex(0xffb88c);
      this.cloudMat.opacity = 0.86;
    } else {
      this.sunGroup.visible = true;
      this.sunGroup.position.copy(sunDir).multiplyScalar(235);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setHex(0xfff9e2);
      this.sunHalo.scale.set(56, 56, 1);
      this.moonGroup.visible = false;
      this.cloudMat.color.setHex(0xffffff);
      this.cloudMat.opacity = 0.9;
    }
  }

  public update(dt: number): void {
    for (const c of this.clouds) {
      c.position.x += dt * 1.4;
      if (c.position.x > 155) c.position.x = -155;
    }
  }
}
