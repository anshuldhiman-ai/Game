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
    gl_PointSize = aSize * (280.0 / max(-mvPos.z, 1.0));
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
 * atmospheric horizon haze, twinkling night starfield, and high-altitude
 * drifting 3D multi-puff clouds (y = 140..210) for aircraft fly-throughs.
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
      new THREE.SphereGeometry(8.5, 24, 18),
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
    this.sunHalo.scale.set(62, 62, 1);
    this.sunGroup.add(this.sunCore, this.sunHalo);
    this.group.add(this.sunGroup);

    // 2. Realistic Cratered Moon
    this.moonDisc = new THREE.Mesh(
      new THREE.SphereGeometry(7.2, 24, 18),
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
    this.moonHalo.scale.set(40, 40, 1);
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
      const r = 243;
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
      new THREE.SphereGeometry(241, 36, 16, 0, Math.PI * 2, 0, Math.PI * 0.54),
      this.hazeMaterial,
    );
    this.horizonHaze.frustumCulled = false;
    this.group.add(this.horizonHaze);

    // 5. High-Altitude Drifting 3D Multi-Puff Clouds (y = 140..210)
    // Positioned at aviation altitude so planes & helicopters can fly near/through them.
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
      [-135, 152, -110, 1.65, 1.3], [-60, 178, -125, 1.45, 1.6], [28, 162, -115, 1.8, 1.2], [110, 190, -95, 1.35, 1.5],
      [-145, 168, -25, 1.5, 1.4], [-45, 198, -30, 1.75, 1.1], [52, 148, -18, 1.55, 1.7], [130, 174, -12, 1.45, 1.3],
      [-105, 184, 62, 1.6, 1.5], [-18, 156, 54, 1.4, 1.2], [75, 204, 68, 1.7, 1.4], [140, 164, 78, 1.35, 1.6],
      [-118, 144, 128, 1.5, 1.35], [-28, 188, 120, 1.6, 1.5], [62, 170, 125, 1.45, 1.25], [122, 196, 132, 1.65, 1.45],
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
      this.moonGroup.position.copy(sunDir).multiplyScalar(235);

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
      this.sunGroup.position.copy(sunDir).multiplyScalar(235);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.6, 0.92, 0.42);
      this.sunHalo.scale.set(84, 84, 1);

      this.moonGroup.visible = true;
      this.moonGroup.position.copy(sunDir).negate().setY(0.28).normalize().multiplyScalar(235);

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
      this.sunGroup.position.copy(sunDir).multiplyScalar(235);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.45, 1.38, 1.15);
      this.sunHalo.scale.set(66, 66, 1);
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
      this.sunGroup.position.copy(sunDir).multiplyScalar(235);
      (this.sunCore.material as THREE.MeshBasicMaterial).color.setRGB(1.5, 1.46, 1.32);
      this.sunHalo.scale.set(58, 58, 1);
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
      if (c.group.position.x > 165) c.group.position.x = -165;
    }
  }
}
