import * as THREE from 'three';

/**
 * Shared mesh builders for the vehicle catalogue.
 *
 * Everything here is modelled from primitives plus a rounded-box helper, so
 * the whole fleet is generated in code with no external assets. Proportions
 * are taken from the real Indian-market vehicles each one represents.
 */

/** A rounded rectangle in the XY plane, used as an extrusion profile. */
function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const shape = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  const rr = Math.min(r, Math.min(w, h) / 2 - 0.001);

  shape.moveTo(x + rr, y);
  shape.lineTo(x + w - rr, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + rr);
  shape.lineTo(x + w, y + h - rr);
  shape.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  shape.lineTo(x + rr, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - rr);
  shape.lineTo(x, y + rr);
  shape.quadraticCurveTo(x, y, x + rr, y);
  return shape;
}

/**
 * A rounded box with softly bevelled edges on every side.
 *
 * Car bodies read as cheap when they are hard-edged cubes, so almost every
 * panel in the fleet is built from this instead of BoxGeometry.
 */
export function roundedBoxGeometry(
  w: number,
  h: number,
  d: number,
  radius = 0.06,
  curveSegments = 3,
): THREE.BufferGeometry {
  const bevel = Math.min(radius, w / 2 - 0.001, d / 2 - 0.001, h / 2 - 0.001);
  const depth = Math.max(0.001, h - bevel * 2);
  const shape = roundedRectShape(w - bevel * 2, d - bevel * 2, radius);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: curveSegments,
    curveSegments: Math.max(2, curveSegments),
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  geo.computeVertexNormals();
  return geo;
}

/** A comfortably rounded box mesh. */
export function roundedBox(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  radius = 0.06,
): THREE.Mesh {
  const mesh = new THREE.Mesh(roundedBoxGeometry(w, h, d, radius), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * A wheel that spins about its own local X axis.
 *
 * The returned group is centred on the hub, so it can be dropped straight onto
 * a suspension hard point and driven by the physics wheel's rotation.
 */
export function makeWheel(
  radius: number,
  width: number,
  tyreMat: THREE.Material,
  rimMat: THREE.Material,
  segments = 20,
): THREE.Group {
  const g = new THREE.Group();

  const tyre = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, width, segments, 1),
    tyreMat,
  );
  tyre.rotation.z = Math.PI / 2;
  tyre.castShadow = true;
  g.add(tyre);

  // Sidewall shoulders, flush inside the tyre radius.
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Mesh(
      new THREE.TorusGeometry(radius * 0.88, width * 0.11, 8, segments),
      tyreMat,
    );
    shoulder.rotation.y = Math.PI / 2;
    shoulder.position.x = side * width * 0.36;
    g.add(shoulder);
  }

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, width * 0.72, segments),
    rimMat,
  );
  rim.rotation.z = Math.PI / 2;
  rim.castShadow = true;
  g.add(rim);

  // Spokes, so rotation is actually visible while driving.
  const spokeCount = 5;
  for (let i = 0; i < spokeCount; i++) {
    const angle = (i / spokeCount) * Math.PI * 2;
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.5, radius * 0.5, radius * 0.16),
      rimMat,
    );
    spoke.position.set(0, Math.cos(angle) * radius * 0.3, Math.sin(angle) * radius * 0.3);
    spoke.rotation.x = angle;
    g.add(spoke);
  }

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, width * 0.8, 10),
    rimMat,
  );
  hub.rotation.z = Math.PI / 2;
  g.add(hub);

  return g;
}

export interface DoorBuild {
  /** Hinged at the front edge; rotate about Y to swing it open. */
  pivot: THREE.Group;
  /** +1 opens outward for this side. */
  sign: number;
  /** Maximum swing, radians. */
  maxAngle: number;
}

/**
 * Build a side door hinged at its front edge.
 *
 * `width` runs front-to-back, `height` bottom-to-top, and the panel sits just
 * proud of `surfaceX` so it reads as a real shut line.
 */
export function makeDoor(options: {
  surfaceX: number;
  z: number;
  bottomY: number;
  width: number;
  height: number;
  thickness: number;
  sign: number;
  bodyMat: THREE.Material;
  trimMat: THREE.Material;
  glassMat?: THREE.Material;
  glassTop?: number;
  maxAngle?: number;
  radius?: number;
}): DoorBuild {
  const {
    surfaceX,
    z,
    bottomY,
    width,
    height,
    thickness,
    sign,
    bodyMat,
    trimMat,
    glassMat,
    glassTop,
    maxAngle = 0.95,
    radius = 0.05,
  } = options;

  // The pivot sits on the front edge of the door, inboard of the skin.
  const pivot = new THREE.Group();
  pivot.position.set(surfaceX, bottomY + height / 2, z + (width / 2) * 1);

  const panel = roundedBox(width, height, thickness, bodyMat, radius);
  // Local space: pivot at the hinge, so the panel extends backwards from it.
  panel.position.set(0, 0, -width / 2);
  panel.rotation.y = Math.PI / 2; // panel's width now runs along Z
  pivot.add(panel);

  // Window glass in the upper part of the door.
  if (glassMat) {
    const glassH = glassTop ?? height * 0.42;
    const glass = roundedBox(width * 0.82, glassH, thickness * 0.4, glassMat, 0.03);
    glass.position.set(0, height / 2 - glassH / 2 - 0.03, -width / 2);
    glass.rotation.y = Math.PI / 2;
    pivot.add(glass);
  }

  // A waistline strip breaks up the flat panel.
  const trim = roundedBox(width * 0.9, height * 0.1, thickness * 0.5, trimMat, 0.02);
  trim.position.set(0, -height * 0.18, -width / 2);
  trim.rotation.y = Math.PI / 2;
  pivot.add(trim);

  // Outer handle.
  const handle = roundedBox(0.16, 0.05, 0.05, trimMat, 0.02);
  handle.position.set(sign * thickness * 0.7, -height * 0.05, -width * 0.82);
  pivot.add(handle);

  return { pivot, sign, maxAngle };
}

/** A padded seat, built as base + backrest + headrest. */
export function makeSeat(
  width: number,
  seatMat: THREE.Material,
  options: { depth?: number; backHeight?: number; headrest?: boolean } = {},
): THREE.Group {
  const { depth = 0.5, backHeight = 0.62, headrest = true } = options;
  const g = new THREE.Group();

  const base = roundedBox(width, 0.12, depth, seatMat, 0.05);
  base.position.y = 0.06;
  g.add(base);

  const back = roundedBox(width, backHeight, 0.13, seatMat, 0.05);
  back.position.set(0, backHeight / 2 + 0.06, -depth / 2 + 0.06);
  back.rotation.x = -0.12;
  g.add(back);

  if (headrest) {
    const hr = roundedBox(width * 0.42, 0.17, 0.11, seatMat, 0.05);
    hr.position.set(0, backHeight + 0.17, -depth / 2 + 0.04);
    g.add(hr);
  }

  return g;
}

/**
 * A steering wheel on a raked column.
 * Returned so the driver's hands and the road wheels can be synced to it.
 */
export function makeSteeringWheel(
  radius: number,
  rimMat: THREE.Material,
  hubMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  const rim = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.022, 8, 22), rimMat);
  g.add(rim);

  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2 + Math.PI * 0.5;
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, radius * 0.9, 0.02),
      hubMat,
    );
    spoke.position.set(Math.cos(angle) * radius * 0.45, Math.sin(angle) * radius * 0.45, 0);
    spoke.rotation.z = angle - Math.PI / 2;
    g.add(spoke);
  }

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.22, radius * 0.22, 0.05, 12), hubMat);
  hub.rotation.x = Math.PI / 2;
  g.add(hub);

  return g;
}

/** A lamp cluster: emissive lens in a darker housing. */
export function makeLamp(
  w: number,
  h: number,
  d: number,
  lensMat: THREE.Material,
  housingMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const housing = roundedBox(w * 1.12, h * 1.2, d, housingMat, 0.02);
  g.add(housing);
  const lens = roundedBox(w, h, d * 1.3, lensMat, 0.02);
  g.add(lens);
  return g;
}

/** Doors plus the decorative pillars that frame their apertures. */
export interface CabinSide {
  group: THREE.Group;
  doors: DoorBuild[];
}

/**
 * Build one side of a cabin: the sill below the doors, the pillars between and
 * around them, and the door panels themselves sitting in the apertures.
 *
 * This is what makes an openable door possible — the body genuinely has a hole
 * in it, so opening a door reveals the modelled interior rather than a panel
 * sliding off a solid wall.
 */
export function buildCabinSide(options: {
  sign: number;
  surfaceX: number;
  bodyMat: THREE.Material;
  doorTrimMat: THREE.Material;
  glassMat: THREE.Material;
  /** Apertures, front to back: [centreZ, width, bottomY, height, hasGlass]. */
  apertures: Array<{ z: number; width: number; bottomY: number; height: number; glass?: boolean }>;
  /** Overall cabin extent, for the sill and pillars. */
  cabinZFront: number;
  cabinZBack: number;
  sillY: number;
  roofY: number;
  thickness: number;
  /** Rear-hinged door (for vans and buses). */
}): CabinSide {
  const group = new THREE.Group();
  const doors: DoorBuild[] = [];
  const { sign, surfaceX, bodyMat, doorTrimMat, glassMat, thickness } = options;

  // Sill below the doors.
  const sillDepth = options.cabinZFront - options.cabinZBack;
  const sill = roundedBox(thickness, options.sillY, sillDepth, bodyMat, 0.04);
  sill.position.set(surfaceX, options.sillY / 2, (options.cabinZFront + options.cabinZBack) / 2);
  group.add(sill);

  // Pillars: front, between every pair of apertures, and rear.
  const pillarZs: number[] = [options.cabinZFront];
  for (let i = 0; i < options.apertures.length; i++) {
    const a = options.apertures[i];
    pillarZs.push(a.z - a.width / 2);
    pillarZs.push(a.z + a.width / 2);
  }
  pillarZs.push(options.cabinZBack);

  // Deduplicate and clamp to the cabin, then place a pillar at each boundary.
  const sorted = [...new Set(pillarZs.map((z) => Math.round(z * 1000) / 1000))].sort(
    (a, b) => b - a,
  );
  const pillarHeight = options.roofY - options.sillY;
  for (const z of sorted) {
    if (z > options.cabinZFront || z < options.cabinZBack) continue;
    const pillar = roundedBox(thickness, pillarHeight, 0.11, bodyMat, 0.03);
    pillar.position.set(surfaceX, options.sillY + pillarHeight / 2, z);
    group.add(pillar);
  }

  // Header rail along the top of the apertures.
  const header = roundedBox(thickness, 0.12, sillDepth, bodyMat, 0.03);
  header.position.set(surfaceX, options.roofY - 0.06, (options.cabinZFront + options.cabinZBack) / 2);
  group.add(header);

  // The doors themselves.
  for (const a of options.apertures) {
    const door = makeDoor({
      surfaceX: surfaceX + sign * thickness * 0.15,
      z: a.z,
      bottomY: a.bottomY,
      width: a.width - 0.04,
      height: a.height - 0.04,
      thickness: thickness * 0.85,
      sign,
      bodyMat,
      trimMat: doorTrimMat,
      glassMat: a.glass === false ? undefined : glassMat,
    });
    group.add(door.pivot);
    doors.push(door);
  }

  return { group, doors };
}

/** Dark interior tub: floor, side walls and headlining. */
export function makeInterior(
  width: number,
  length: number,
  sillY: number,
  roofY: number,
  floorMat: THREE.Material,
  liningMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  const floor = roundedBox(width, 0.08, length, floorMat, 0.03);
  floor.position.y = sillY + 0.04;
  g.add(floor);

  const roof = roundedBox(width, 0.06, length, liningMat, 0.03);
  roof.position.y = roofY - 0.05;
  g.add(roof);

  for (const side of [-1, 1]) {
    const wall = roundedBox(0.07, roofY - sillY, length, liningMat, 0.02);
    wall.position.set((side * width) / 2, sillY + (roofY - sillY) / 2, 0);
    g.add(wall);
  }

  const rear = roundedBox(width, roofY - sillY, 0.08, liningMat, 0.02);
  rear.position.set(0, sillY + (roofY - sillY) / 2, -length / 2);
  g.add(rear);

  return g;
}

/** Indian number plate: white with the blue IND band, as on real vehicles. */
export function makePlateTexture(text: string, wide = false): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = wide ? 512 : 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Blue IND band on the left.
  ctx.fillStyle = '#1a3fa0';
  ctx.fillRect(6, 6, canvas.width * 0.14, canvas.height - 12);
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.round(canvas.height * 0.2)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('IND', 6 + canvas.width * 0.07, canvas.height * 0.63);

  ctx.fillStyle = '#0d1117';
  ctx.font = `bold ${Math.round(canvas.height * 0.42)}px monospace`;
  ctx.textAlign = 'center';
  ctx.fillText(text, canvas.width * 0.58, canvas.height * 0.68);

  ctx.strokeStyle = '#0d1117';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, canvas.width - 6, canvas.height - 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Colorful retro Indian "HORN OK PLEASE" truck/auto back decal. */
export function makeHornOkPleaseTexture(variant: 'auto' | 'truck' = 'truck'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 200;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = variant === 'auto' ? '#f2c230' : '#1b3b6f';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Decorative scalloped border triangles
  ctx.fillStyle = variant === 'auto' ? '#2e6fb0' : '#f7b32b';
  for (let x = 0; x < canvas.width; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 12, 14);
    ctx.lineTo(x + 24, 0);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(x, canvas.height);
    ctx.lineTo(x + 12, canvas.height - 14);
    ctx.lineTo(x + 24, canvas.height);
    ctx.fill();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = variant === 'auto' ? '#b3261e' : '#ffffff';
  ctx.font = '900 44px sans-serif';
  ctx.fillText('HORN OK PLEASE', canvas.width / 2, canvas.height * 0.36);

  ctx.fillStyle = variant === 'auto' ? '#1a1a1a' : '#f7e7b0';
  ctx.font = '700 24px sans-serif';
  ctx.fillText('USE DIPPER AT NIGHT', canvas.width / 2, canvas.height * 0.64);

  ctx.fillStyle = variant === 'auto' ? '#b3261e' : '#ff9933';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('★ INDIA HIGHWAY ★', canvas.width / 2, canvas.height * 0.84);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Standard palette so the fleet looks like one coherent game. */
export const VEHICLE_MATERIALS = {
  tyre: () => new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.92, metalness: 0.02 }),
  rim: () => new THREE.MeshStandardMaterial({ color: 0xc3ccd6, roughness: 0.28, metalness: 0.9 }),
  rimDark: () => new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.4, metalness: 0.75 }),
  chrome: () => new THREE.MeshStandardMaterial({ color: 0xdde5ee, roughness: 0.14, metalness: 1.0 }),
  darkTrim: () => new THREE.MeshStandardMaterial({ color: 0x1b1f24, roughness: 0.8, metalness: 0.1 }),
  glass: () =>
    new THREE.MeshStandardMaterial({
      color: 0x9fc4dd,
      transparent: true,
      opacity: 0.36,
      roughness: 0.08,
      metalness: 0.25,
      side: THREE.DoubleSide,
    }),
  headlight: () =>
    new THREE.MeshStandardMaterial({
      color: 0xfdfbf2,
      emissive: 0xfff2cf,
      emissiveIntensity: 1.1,
      roughness: 0.12,
    }),
  tail: () =>
    new THREE.MeshStandardMaterial({
      color: 0x8e1414,
      emissive: 0xd81f1f,
      emissiveIntensity: 0.55,
      roughness: 0.25,
    }),
  indicator: () =>
    new THREE.MeshStandardMaterial({
      color: 0xd98a12,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.5,
      roughness: 0.3,
    }),
  cabin: () => new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.88 }),
  leather: () => new THREE.MeshStandardMaterial({ color: 0x2b2119, roughness: 0.72 }),
  brake: () =>
    new THREE.MeshStandardMaterial({
      color: 0xff2020,
      emissive: 0xff1a1a,
      emissiveIntensity: 0.5,
    }),
};

/** Layered vehicle paint with tempered metallic and clearcoat reflections. */
export function makePaint(color: number, roughness = 0.11, metalness = 0.58): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: Math.max(0.18, roughness),
    metalness: Math.min(0.2, metalness),
    clearcoat: 0.65,
    clearcoatRoughness: 0.14,
    ior: 1.6,
    envMapIntensity: 1.0,
  });
}
