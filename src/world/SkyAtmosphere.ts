import * as THREE from 'three';

function makeRadialGlowTexture(inner: string, mid: string, outer: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.3, mid);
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
  const baseGrad = ctx.createRadialGradient(108, 108, 18, 128, 128, 132);
  baseGrad.addColorStop(0, '#f4f7fc');
  baseGrad.addColorStop(0.7, '#dce4f0');
  baseGrad.addColorStop(1, '#9fb0c8');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle lunar maria and craters
  const craters: Array<[number, number, number, string]> = [
    [90, 95, 38, 'rgba(118, 134, 160, 0.36)'],
    [155, 80, 30, 'rgba(110, 126, 152, 0.30)'],
    [135, 155, 44, 'rgba(128, 142, 168, 0.32)'],
    [75, 165, 22, 'rgba(105, 122, 148, 0.28)'],
    [182, 135, 18, 'rgba(100, 118, 142, 0.36)'],
    [115, 55, 15, 'rgba(98, 114, 140, 0.30)'],
    [148, 118, 12, 'rgba(215, 226, 242, 0.35)'],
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

const STAR_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  varying float vTwinkle;
  varying vec3 vColor;

  void main() {
    vColor = aColor;
    vTwinkle = 0.68 + 0.32 * sin(uTime * 1.8 + aPhase);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (1350.0 / max(-mvPos.z, 1.0));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STAR_FRAGMENT = /* glsl */ `
  uniform float uOpacity;
  varying float vTwinkle;
  varying vec3 vColor;

  void main() {
    vec2 d = gl_PointCoord - vec2(0.5);
    float dist = length(d);
    if (dist > 0.5) discard;
    float alpha = smoothstep(0.5, 0.05, dist) * uOpacity * vTwinkle;
    gl_FragColor = vec4(vColor, alpha);
  }
`;

const HAZE_VERTEX = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HAZE_FRAGMENT = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uHazeColor;
  uniform vec3 uSunGlowColor;
  uniform float uOpacity;
  varying vec3 vWorldDir;

  void main() {
    float elev = clamp(vWorldDir.y, -0.05, 1.0);
    float band = exp(-max(elev, 0.0) * 6.5) * smoothstep(-0.04, 0.03, elev);
    float sunAlign = max(dot(normalize(vWorldDir), normalize(uSunDir)), 0.0);
    float mie = pow(sunAlign, 5.0) * 0.75 + pow(sunAlign, 18.0) * 0.55;
    vec3 col = uHazeColor * band + uSunGlowColor * mie * band;
    float alpha = clamp(band * (0.42 + mie * 0.58) * uOpacity, 0.0, 0.85);
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Realistic Sun (core + corona halo), cratered Moon (+ moonlight halo),
 * atmospheric horizon haze, twinkling night starfield, and drifting 3D
 * multi-puff clouds (y = 92..126) so aircraft at y = 135..240 fly above them.
 */
export class SkyAtmosphere {
  public readonly group = new THREE.Group();

  private sunGroup = new THREE.Group();
  private sunCore: THREE.Mesh;
  private sunHalo: THREE.Sprite;

  private moonGroup = new THREE.Group();
  private moonDisc: THREE.Mesh;
  private moonHalo: THREE.Sprite;

  private starField: THREE.Points;
  private starMaterial: THREE.ShaderMaterial;

  private horizonHaze: THREE.Mesh;
  private hazeMaterial: THREE.ShaderMaterial;

  private clouds: Array<{ group: THREE.Group; speed: number }> = [];
  private cloudMat: THREE.MeshStandardMaterial;
  private elapsed = 0;

  constructor(scene: THREE.Scene) {
    // 1. Realistic Sun (HDR-bright core + warm corona)
    this.sunCore = new THREE.Mesh(
      new THREE.SphereGeometry(40, 24, 18),
      new THREE.MeshBasicMaterial({ color: 0xfff8dc, toneMapped: false }),
    );
    this.sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeRadialGlowTexture(
          'rgba(255, 250, 220, 0.96)',
          'rgba(255, 195, 95, 0.44)',
          'rgba(255, 140, 45, 0)',
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.sunHalo.scale.set(295, 295, 1);
    this.sunGroup.add(this.sunCore, this.sunHalo);
    this.group.add(this.sunGroup);

    // 2. Realistic Cratered Moon
    this.moonDisc = new THREE.Mesh(
      new THREE.SphereGeometry(34, 24, 18),
      new THREE.MeshBasicMaterial({ map: makeMoonTexture(), color: 0xf1f5f9, toneMapped: false }),
    );
    this.moonHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeRadialGlowTexture(
          'rgba(220, 235, 255, 0.78)',
          'rgba(135, 175, 240, 0.28)',
          'rgba(70, 115, 200, 0)',
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.moonHalo.scale.set(190, 190, 1);
    this.moonGroup.add(this.moonDisc, this.moonHalo);
    this.group.add(this.moonGroup);

    // 3. Twinkling Starfield for Deep Navy Night Sky & Twilight
    const starCount = 900;
    const positions = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);
    const phases = new Float32Array(starCount);
    const colors = new Float32Array(starCount * 3);
    const palette = [
      new THREE.Color(0xdbeafe), // cool blue-white
      new THREE.Color(0xffffff), // pure white
      new THREE.Color(0xfef3c7), // warm gold
    ];

    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.06 + Math.random() * 0.94); // upper hemisphere
      const r = 1180;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      sizes[i] = 1.2 + Math.pow(Math.random(), 2.2) * 2.8;
      phases[i] = Math.random() * Math.PI * 2;
      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    this.starMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
      },
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.starField = new THREE.Points(starGeo, this.starMaterial);
    this.starField.frustumCulled = false;
    this.starField.visible = false;
    this.group.add(this.starField);

    // 4. Atmospheric Horizon Haze Band
    this.hazeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 0.4, 1) },
        uHazeColor: { value: new THREE.Color(0xd8e8f5) },
        uSunGlowColor: { value: new THREE.Color(0xffd29a) },
        uOpacity: { value: 0.45 },
      },
      vertexShader: HAZE_VERTEX,
      fragmentShader: HAZE_FRAGMENT,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.horizonHaze = new THREE.Mesh(
      new THREE.SphereGeometry(1165, 36, 16, 0, Math.PI * 2, 0, Math.PI * 0.54),
      this.hazeMaterial,
    );
    this.horizonHaze.frustumCulled = false;
    this.group.add(this.horizonHaze);

    // 5. Drifting 3D Multi-Puff Clouds (y = 92..126, radius = 650)
    // Positioned below cruise altitude so planes at y = 135..240 fly cleanly above them.
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x3b485e,
      emissiveIntensity: 0.25,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      fog: false,
    });
    const puffGeo = new THREE.SphereGeometry(1, 10, 8);
    const cloudCoords: Array<[number, number, number, number, number]> = [
      [-520, 96, -420, 1.85, 1.3], [-210, 114, -480, 1.65, 1.6], [140, 102, -450, 2.0, 1.2], [440, 122, -360, 1.55, 1.5],
      [-560, 108, -110, 1.7, 1.4], [-170, 125, -130, 1.95, 1.1], [190, 94, -85, 1.75, 1.7], [510, 112, -55, 1.65, 1.3],
      [-430, 118, 220, 1.8, 1.5], [-75, 98, 195, 1.6, 1.2], [290, 126, 245, 1.9, 1.4], [540, 106, 290, 1.55, 1.6],
      [-460, 92, 480, 1.7, 1.35], [-115, 120, 460, 1.8, 1.5], [240, 109, 475, 1.65, 1.25], [485, 124, 500, 1.85, 1.45],
    ];

    for (const [cx, cy, cz, scale, speed] of cloudCoords) {
      const cluster = new THREE.Group();
      cluster.position.set(cx, cy, cz);
      const puffs: Array<[number, number, number, number, number, number]> = [
        [0, 0.2, 0, 8.8, 4.0, 6.0],
        [-6.2, -0.7, 1.0, 6.4, 3.1, 4.8],
        [6.4, -0.6, -0.8, 6.8, 3.3, 5.1],
        [-2.8, 1.8, -1.0, 5.4, 3.0, 4.4],
        [3.1, 1.5, 1.1, 5.6, 3.1, 4.5],
        [0.4, -1.0, 2.6, 5.8, 2.4, 4.2],
      ];
      for (const [px, py, pz, sx, sy, sz] of puffs) {
        const m = new THREE.Mesh(puffGeo, this.cloudMat);
        m.position.set(px * scale, py * scale, pz * scale);
        m.scale.set(sx * scale, sy * scale, sz * scale);
        cluster.add(m);
      }
      this.clouds.push({ group: cluster, speed });
      this.group.add(cluster);
    }

    scene.add(this.group);
  }

  public updateTimeOfDay(timeIndex: number, sunDir: THREE.Vector3): void {
    const isNight = timeIndex === 3;
    const isSunset = timeIndex === 2;
    const isMorning = timeIndex === 0;

    this.hazeMaterial.uniforms.uSunDir.value.copy(sunDir).normalize();

    if (isNight) {
      this.sunGroup.visible = false;
      this.moonGroup.visible = true;
      this.moonGroup.position.copy(sunDir).multiplyScalar(1120);

      this.starField.visible = true;
      this.starMaterial.uniforms.uOpacity.value = 0.95;

      this.horizonHaze.visible = true;
      this.hazeMaterial.uniforms.uHazeColor.value.setHex(0x12264d);
      this.hazeMaterial.uniforms.uSunGlowColor.value.setHex(0x3a62a8);
      this.hazeMaterial.uniforms.uOpacity.value = 0.28;

      this.cloudMat.color.setHex(0x2d4266);
      this.cloudMat.emissive.setHex(0x0f1a30);
      this.cloudMat.emissiveIntensity = 0.45;
      this.cloudMat.opacity = 0.58;
    } else if (isSunset) {
      this.sunGroup.visible = true;
      this.sunGroup.position.copy(sunDir).multiplyScalar(1120);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.6, 0.92, 0.42);
      this.sunHalo.scale.set(400, 400, 1);

      this.moonGroup.visible = true;
      this.moonGroup.position.copy(sunDir).negate().setY(0.28).normalize().multiplyScalar(1120);

      this.starField.visible = true;
      this.starMaterial.uniforms.uOpacity.value = 0.28;

      this.horizonHaze.visible = true;
      this.hazeMaterial.uniforms.uHazeColor.value.setHex(0xd97d4a);
      this.hazeMaterial.uniforms.uSunGlowColor.value.setHex(0xffa95c);
      this.hazeMaterial.uniforms.uOpacity.value = 0.68;

      this.cloudMat.color.setHex(0xffbe8c);
      this.cloudMat.emissive.setHex(0x63322c);
      this.cloudMat.emissiveIntensity = 0.36;
      this.cloudMat.opacity = 0.84;
    } else if (isMorning) {
      this.sunGroup.visible = true;
      this.sunGroup.position.copy(sunDir).multiplyScalar(1120);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.45, 1.38, 1.15);
      this.sunHalo.scale.set(315, 315, 1);
      this.moonGroup.visible = false;

      this.starField.visible = false;
      this.starMaterial.uniforms.uOpacity.value = 0;

      this.horizonHaze.visible = true;
      this.hazeMaterial.uniforms.uHazeColor.value.setHex(0xcbe0f0);
      this.hazeMaterial.uniforms.uSunGlowColor.value.setHex(0xffe0ad);
      this.hazeMaterial.uniforms.uOpacity.value = 0.46;

      this.cloudMat.color.setHex(0xfff5e8);
      this.cloudMat.emissive.setHex(0x6a788c);
      this.cloudMat.emissiveIntensity = 0.25;
      this.cloudMat.opacity = 0.85;
    } else {
      // Noon
      this.sunGroup.visible = true;
      this.sunGroup.position.copy(sunDir).multiplyScalar(1120);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.5, 1.46, 1.32);
      this.sunHalo.scale.set(275, 275, 1);
      this.moonGroup.visible = false;

      this.starField.visible = false;
      this.starMaterial.uniforms.uOpacity.value = 0;

      this.horizonHaze.visible = true;
      this.hazeMaterial.uniforms.uHazeColor.value.setHex(0xc2dcf0);
      this.hazeMaterial.uniforms.uSunGlowColor.value.setHex(0xfff2d6);
      this.hazeMaterial.uniforms.uOpacity.value = 0.34;

      this.cloudMat.color.setHex(0xffffff);
      this.cloudMat.emissive.setHex(0x6b7d94);
      this.cloudMat.emissiveIntensity = 0.26;
      this.cloudMat.opacity = 0.84;
    }
  }

  public update(dt: number): void {
    this.elapsed += dt;
    this.starMaterial.uniforms.uTime.value = this.elapsed;
    for (const c of this.clouds) {
      c.group.position.x += dt * c.speed;
      if (c.group.position.x > 650) c.group.position.x = -650;
    }
  }
}
