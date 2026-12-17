import * as THREE from 'three';
import type { WetProfileName } from './WetSurfaces';

/**
 * Procedural PBR texture sets for the ground and road network.
 *
 * Each surface gets an albedo, a tangent-space normal map derived from a
 * height canvas, and a roughness map. That triple is what separates a flat,
 * painted-looking road from one that reads as real asphalt under a moving sky:
 * the normal map scatters the sunlight across the aggregate, and the roughness
 * map gives polished wheel tracks and wet patches a different specular
 * response from the dry surface around them.
 */

export interface SurfaceMaps {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
}

function canvas(size: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return { c, ctx: c.getContext('2d')! };
}

function configureSampling(tex: THREE.CanvasTexture, repeat: number): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 16;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function finishAlbedo(c: HTMLCanvasElement, repeat: number, srgb = true): THREE.CanvasTexture {
  const tex = configureSampling(new THREE.CanvasTexture(c), repeat);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Convert a greyscale height canvas into an OpenGL-convention tangent-space
 * normal map. Canvas Y runs downwards, so the green channel is flipped.
 */
function heightToNormal(
  src: HTMLCanvasElement,
  strength: number,
  repeat: number,
): THREE.CanvasTexture {
  const w = src.width;
  const h = src.height;
  const srcData = src.getContext('2d')!.getImageData(0, 0, w, h).data;

  const height = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) height[i] = srcData[i * 4] / 255;

  const out = new ImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xl = height[y * w + ((x - 1 + w) % w)];
      const xr = height[y * w + ((x + 1) % w)];
      const yu = height[((y - 1 + h) % h) * w + x];
      const yd = height[((y + 1) % h) * w + x];

      let nx = (xl - xr) * strength;
      let ny = (yd - yu) * strength; // flipped for canvas-down
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;

      const i4 = (y * w + x) * 4;
      out.data[i4] = Math.round((nx * 0.5 + 0.5) * 255);
      out.data[i4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out.data[i4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out.data[i4 + 3] = 255;
    }
  }

  const { c, ctx } = canvas(w);
  ctx.putImageData(out, 0, 0);
  const tex = configureSampling(new THREE.CanvasTexture(c), repeat);
  tex.colorSpace = THREE.NoColorSpace; // normal data is linear
  return tex;
}

function finishData(c: HTMLCanvasElement, repeat: number): THREE.CanvasTexture {
  const tex = configureSampling(new THREE.CanvasTexture(c), repeat);
  tex.colorSpace = THREE.NoColorSpace; // roughness is linear
  return tex;
}

/** Seamless periodic value noise, used to make aggregate and turf tile cleanly. */
function fbm(width: number, height: number, base: number): Float32Array {
  const grid = new Float32Array(width * height);
  const octaves = 4;
  for (let o = 0; o < octaves; o++) {
    const freq = base * Math.pow(2, o);
    const amp = 1 / Math.pow(2, o);
    const gw = Math.max(2, Math.round(freq));
    const gh = Math.max(2, Math.round(freq));
    const coarse = new Float32Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) coarse[i] = Math.random();

    for (let y = 0; y < height; y++) {
      const gy = (y / height) * gh;
      const y0 = Math.floor(gy) % gh;
      const y1 = (y0 + 1) % gh;
      const ty = gy - Math.floor(gy);
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < width; x++) {
        const gx = (x / width) * gw;
        const x0 = Math.floor(gx) % gw;
        const x1 = (x0 + 1) % gw;
        const tx = gx - Math.floor(gx);
        const sx = tx * tx * (3 - 2 * tx);
        const a = coarse[y0 * gw + x0];
        const b = coarse[y0 * gw + x1];
        const c = coarse[y1 * gw + x0];
        const d = coarse[y1 * gw + x1];
        const top = a + (b - a) * sx;
        const bot = c + (d - c) * sx;
        grid[y * width + x] += (top + (bot - top) * sy) * amp;
      }
    }
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] < min) min = grid[i];
    if (grid[i] > max) max = grid[i];
  }
  const range = max - min || 1;
  for (let i = 0; i < grid.length; i++) grid[i] = (grid[i] - min) / range;
  return grid;
}

/**
 * Weathered Indian bitumen: coarse aggregate, tar repair patches, polished
 * wheel tracks, a centre line and painted edge lines.
 */
let cachedAsphaltMaps: SurfaceMaps | null = null;
let cachedJunctionMaps: SurfaceMaps | null = null;
let cachedGrassMaps: SurfaceMaps | null = null;
const cachedSandMaps = new Map<number, SurfaceMaps>();

const clonedSurfaceTextures: THREE.Texture[] = [];

function upgradeTextureFromUrl(target: THREE.Texture, url: string, srgb: boolean): void {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    target.image = img;
    target.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    target.needsUpdate = true;
    for (const c of clonedSurfaceTextures) {
      if (c.source === target.source || c.userData?.parentTex === target) {
        c.image = img;
        c.colorSpace = target.colorSpace;
        c.needsUpdate = true;
      }
    }
  };
  img.src = url;
}

export function makeAsphaltMaps(): SurfaceMaps {
  if (cachedAsphaltMaps) return cachedAsphaltMaps;
  const S = 256;
  const repeat = 6;

  // --- height ---------------------------------------------------------------
  const hgt = canvas(S);
  const heights = fbm(S, S, 24);
  const himg = hgt.ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    // Crisp mineral aggregate grain on top of broad bitumen undulation.
    const grain = (Math.random() - 0.5) * 86;
    const v = 92 + heights[i] * 84 + grain;
    const px = Math.max(0, Math.min(255, v));
    himg.data[i * 4] = px;
    himg.data[i * 4 + 1] = px;
    himg.data[i * 4 + 2] = px;
    himg.data[i * 4 + 3] = 255;
  }
  hgt.ctx.putImageData(himg, 0, 0);

  // Slightly raised paint thickness for lane markings in height map
  hgt.ctx.fillStyle = 'rgba(215, 215, 215, 0.35)';
  for (let y = 4; y < S; y += 160) {
    hgt.ctx.fillRect(S / 2 - 5, y, 10, 74);
  }
  hgt.ctx.fillRect(32, 0, 5, S);
  hgt.ctx.fillRect(S - 37, 0, 5, S);

  // --- albedo ---------------------------------------------------------------
  const alb = canvas(S);
  const ctx = alb.ctx;

  // Shoulder/curb strips down each edge of the tile.
  ctx.fillStyle = '#5c5952';
  ctx.fillRect(0, 0, 24, S);
  ctx.fillRect(S - 24, 0, 24, S);

  // Forza Horizon-grade deep charcoal bitumen asphalt base.
  ctx.fillStyle = '#181b20';
  ctx.fillRect(24, 0, S - 48, S);

  // Subtle twin lane tire-wear tracks for photorealistic highway depth.
  const drawTrack = (x0: number, x1: number, alpha: number): void => {
    const g = ctx.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, 'rgba(10,12,15,0)');
    g.addColorStop(0.5, `rgba(9,11,14,${alpha})`);
    g.addColorStop(1, 'rgba(10,12,15,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x0, 0, x1 - x0, S);
  };
  drawTrack(68, 212, 0.36);
  drawTrack(S - 212, S - 68, 0.36);

  // Crisp fine mineral aggregate micro-grain (basalt + quartz flecks).
  for (let i = 0; i < 40000; i++) {
    const isLightFleck = Math.random() > 0.92;
    const v = isLightFleck ? 58 + Math.floor(Math.random() * 34) : 20 + Math.floor(Math.random() * 40);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    const sz = Math.random() > 0.88 ? 2 : 1;
    ctx.fillRect(24 + Math.random() * (S - 48), Math.random() * S, sz, sz);
  }

  // Subtle bitumen tar-sealant cracks for street realism.
  ctx.strokeStyle = 'rgba(10, 11, 14, 0.55)';
  ctx.lineWidth = 1.4;
  for (let c = 0; c < 4; c++) {
    let cx = 56 + Math.random() * (S - 112);
    let cy = Math.random() * S;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (Math.random() - 0.5) * 18;
      cy += 10 + Math.random() * 14;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  // Centre line: crisp Indian highway dashed amber markings.
  ctx.fillStyle = 'rgba(246,198,64,0.96)';
  for (let y = 4; y < S; y += 160) {
    ctx.fillRect(S / 2 - 5, y, 10, 74);
  }
  // Crisp white shoulder edge lines.
  ctx.fillStyle = 'rgba(244,246,250,0.92)';
  ctx.fillRect(32, 0, 5, S);
  ctx.fillRect(S - 37, 0, 5, S);

  // Light weathering speckles on road markings.
  ctx.globalAlpha = 0.24;
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = 'rgba(24,27,32,0.75)';
    ctx.fillRect(24 + Math.random() * (S - 48), Math.random() * S, 2, 2);
  }
  ctx.globalAlpha = 1;

  // --- roughness (polished wheel tracks + gritty aggregate + semi-gloss paint) ---
  const rough = canvas(S);
  const rctx = rough.ctx;
  rctx.fillStyle = '#d8d8d8';
  rctx.fillRect(0, 0, S, S);

  // Polished tire tracks catch low-angle sun & headlights realistically
  const drawRoughTrack = (x0: number, x1: number): void => {
    const g = rctx.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, 'rgba(138,138,138,0)');
    g.addColorStop(0.5, 'rgba(138,138,138,0.52)');
    g.addColorStop(1, 'rgba(138,138,138,0)');
    rctx.fillStyle = g;
    rctx.fillRect(x0, 0, x1 - x0, S);
  };
  drawRoughTrack(68, 212);
  drawRoughTrack(S - 212, S - 68);

  for (let i = 0; i < 10000; i++) {
    const rv = 175 + Math.floor(Math.random() * 58);
    rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
    rctx.fillRect(24 + Math.random() * (S - 48), Math.random() * S, 2, 2);
  }

  // Painted lines are slightly smoother than raw bitumen
  rctx.fillStyle = '#a6a6a6';
  for (let y = 4; y < S; y += 160) {
    rctx.fillRect(S / 2 - 5, y, 10, 74);
  }
  rctx.fillRect(32, 0, 5, S);
  rctx.fillRect(S - 37, 0, 5, S);

  cachedAsphaltMaps = {
    albedo: finishAlbedo(alb.c, repeat),
    normal: heightToNormal(hgt.c, 3.4, repeat),
    roughness: finishData(rough.c, repeat),
  };
  upgradeTextureFromUrl(cachedAsphaltMaps.albedo, '/textures/road/base.webp', true);
  upgradeTextureFromUrl(cachedAsphaltMaps.normal, '/textures/road/norm.webp', false);
  upgradeTextureFromUrl(cachedAsphaltMaps.roughness, '/textures/road/orm.webp', false);
  return cachedAsphaltMaps;
}

let cachedCobbleMaps: SurfaceMaps | null = null;
export function makeCobblestoneMaps(): SurfaceMaps {
  if (cachedCobbleMaps) return cachedCobbleMaps;
  const S = 128;
  const fallback = canvas(S);
  fallback.ctx.fillStyle = '#4b5548';
  fallback.ctx.fillRect(0, 0, S, S);
  const normFb = canvas(S);
  normFb.ctx.fillStyle = '#8080ff';
  normFb.ctx.fillRect(0, 0, S, S);
  const roughFb = canvas(S);
  roughFb.ctx.fillStyle = '#888888';
  roughFb.ctx.fillRect(0, 0, S, S);

  cachedCobbleMaps = {
    albedo: finishAlbedo(fallback.c, 16),
    normal: finishData(normFb.c, 16),
    roughness: finishData(roughFb.c, 16),
  };
  upgradeTextureFromUrl(cachedCobbleMaps.albedo, '/textures/cobble/base.webp', true);
  upgradeTextureFromUrl(cachedCobbleMaps.normal, '/textures/cobble/norm.webp', false);
  upgradeTextureFromUrl(cachedCobbleMaps.roughness, '/textures/cobble/orm.webp', false);
  return cachedCobbleMaps;
}

/** Junction pads: same asphalt, zebra crossings on all four approaches. */
export function makeJunctionMaps(): SurfaceMaps {
  if (cachedJunctionMaps) return cachedJunctionMaps;
  const S = 256;
  const maps = makeAsphaltMaps();
  const { c, ctx } = canvas(S);

  // Paint the base asphalt (without the roadway lines) then zebra bars.
  ctx.fillStyle = '#1b1e24';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 22000; i++) {
    const isLightFleck = Math.random() > 0.92;
    const v = isLightFleck ? 58 + Math.floor(Math.random() * 34) : 20 + Math.floor(Math.random() * 44);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 4})`;
    ctx.fillRect(Math.random() * S, Math.random() * S, 2, 2);
  }
  ctx.fillStyle = 'rgba(242,244,248,0.88)';
  for (let i = 46; i < S - 46; i += 34) {
    ctx.fillRect(i, 16, 18, 40);
    ctx.fillRect(i, S - 56, 18, 40);
    ctx.fillRect(16, i, 40, 18);
    ctx.fillRect(S - 56, i, 40, 18);
  }
  // Light tyre scuffing across zebra crossings
  ctx.globalAlpha = 0.18;
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = '#181b20';
    ctx.fillRect(Math.random() * S, Math.random() * S, 2, 2);
  }
  ctx.globalAlpha = 1;

  const tex = configureSampling(new THREE.CanvasTexture(c), 1);
  tex.colorSpace = THREE.SRGBColorSpace;

  cachedJunctionMaps = {
    albedo: tex,
    normal: maps.normal,
    roughness: maps.roughness,
  };
  return cachedJunctionMaps;
}

/** Turf: rich organic patches, high-contrast grass blades, clover & dry earth. */
export function makeGrassMaps(): SurfaceMaps {
  if (cachedGrassMaps) return cachedGrassMaps;
  const S = 256;
  const repeat = 40;

  const hgt = canvas(S);
  const heights = fbm(S, S, 32);
  const himg = hgt.ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const v = 42 + heights[i] * 172 + (Math.random() - 0.5) * 64;
    const px = Math.max(0, Math.min(255, v));
    himg.data[i * 4] = px;
    himg.data[i * 4 + 1] = px;
    himg.data[i * 4 + 2] = px;
    himg.data[i * 4 + 3] = 255;
  }
  hgt.ctx.putImageData(himg, 0, 0);

  const alb = canvas(S);
  const ctx = alb.ctx;
  // Deep lush turf base
  ctx.fillStyle = '#3b5c26';
  ctx.fillRect(0, 0, S, S);

  // Broad soil, moss, and sunlit meadow variation patches
  for (let i = 0; i < 520; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const r = 6 + Math.random() * 24;
    const pick = Math.random();
    ctx.fillStyle =
      pick < 0.38
        ? 'rgba(42,76,26,0.38)'
        : pick < 0.76
          ? 'rgba(104,136,52,0.30)'
          : 'rgba(116,92,56,0.26)'; // warm earth/loam patch
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // High-contrast layered grass blades (also etched into height map for crisp normals)
  for (let i = 0; i < 24000; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const len = 5 + Math.random() * 9;
    const lean = (Math.random() - 0.5) * 4.2;
    const shade = Math.random();
    ctx.strokeStyle =
      shade < 0.30
        ? 'rgba(30,62,20,0.85)'
        : shade < 0.65
          ? 'rgba(78,128,42,0.78)'
          : shade < 0.90
            ? 'rgba(136,168,68,0.68)'
            : 'rgba(168,186,86,0.58)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + lean, y - len);
    ctx.stroke();

    if (i % 3 === 0) {
      hgt.ctx.strokeStyle = shade < 0.4 ? 'rgba(155,155,155,0.45)' : 'rgba(235,235,235,0.55)';
      hgt.ctx.lineWidth = 1.2;
      hgt.ctx.beginPath();
      hgt.ctx.moveTo(x, y);
      hgt.ctx.lineTo(x + lean, y - len);
      hgt.ctx.stroke();
    }
  }

  // Clover clusters & fine dry earth / pebble flecks
  for (let i = 0; i < 1200; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    if (Math.random() > 0.62) {
      ctx.fillStyle = 'rgba(128,98,60,0.46)';
      ctx.fillRect(x, y, 2, 2);
    } else {
      ctx.fillStyle = 'rgba(144,188,76,0.52)';
      ctx.beginPath();
      ctx.arc(x, y, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const rough = canvas(S);
  rough.ctx.fillStyle = '#e0e0e0';
  rough.ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 400; i++) {
    rough.ctx.fillStyle = 'rgba(176,176,176,0.46)';
    rough.ctx.beginPath();
    rough.ctx.arc(Math.random() * S, Math.random() * S, 8 + Math.random() * 28, 0, Math.PI * 2);
    rough.ctx.fill();
  }

  cachedGrassMaps = {
    albedo: finishAlbedo(alb.c, repeat),
    normal: heightToNormal(hgt.c, 2.75, repeat),
    roughness: finishData(rough.c, repeat),
  };
  return cachedGrassMaps;
}

/**
 * Golden Thar Desert sand: wind-rippled dunes, warm ochre mineral tones,
 * and fine quartz grain that tiles seamlessly across the Rajasthan desert.
 */
export function makeSandMaps(repeat = 8): SurfaceMaps {
  const existing = cachedSandMaps.get(repeat);
  if (existing) return existing;
  const S = 256;

  const hgt = canvas(S);
  const heights = fbm(S, S, 10);
  const himg = hgt.ctx.createImageData(S, S);

  const alb = canvas(S);
  const aimg = alb.ctx.createImageData(S, S);

  const rough = canvas(S);
  const rimg = rough.ctx.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    const vNorm = y / S;
    for (let x = 0; x < S; x++) {
      const uNorm = x / S;
      const idx = y * S + x;
      const f = heights[idx];

      // Periodic wind ripples (integer cycles so edges tile seamlessly)
      const ripplePhase = (uNorm * 18 + vNorm * 6) * Math.PI * 2 + f * 4.2;
      const ripple = Math.sin(ripplePhase) * 0.5 + 0.5;
      const grain = (Math.random() - 0.5) * 0.14;

      const hVal = Math.max(0, Math.min(1, f * 0.45 + ripple * 0.45 + 0.05 + grain));
      const hPx = Math.round(hVal * 255);
      const i4 = idx * 4;
      himg.data[i4] = hPx;
      himg.data[i4 + 1] = hPx;
      himg.data[i4 + 2] = hPx;
      himg.data[i4 + 3] = 255;

      // Golden Thar sand palette: warm ochre troughs -> sunlit golden crests
      const shade = f * 0.55 + ripple * 0.35 + (Math.random() - 0.5) * 0.1;
      const r = Math.max(0, Math.min(255, Math.round(196 + shade * 46)));
      const g = Math.max(0, Math.min(255, Math.round(150 + shade * 44)));
      const b = Math.max(0, Math.min(255, Math.round(86 + shade * 36)));
      aimg.data[i4] = r;
      aimg.data[i4 + 1] = g;
      aimg.data[i4 + 2] = b;
      aimg.data[i4 + 3] = 255;

      // Matte sand with slightly smoother wind-swept crests
      const rPx = Math.max(195, Math.min(248, Math.round(238 - ripple * 24 + (Math.random() - 0.5) * 14)));
      rimg.data[i4] = rPx;
      rimg.data[i4 + 1] = rPx;
      rimg.data[i4 + 2] = rPx;
      rimg.data[i4 + 3] = 255;
    }
  }

  hgt.ctx.putImageData(himg, 0, 0);
  alb.ctx.putImageData(aimg, 0, 0);
  rough.ctx.putImageData(rimg, 0, 0);

  const result = {
    albedo: finishAlbedo(alb.c, repeat),
    normal: heightToNormal(hgt.c, 1.45, repeat),
    roughness: finishData(rough.c, repeat),
  };
  cachedSandMaps.set(repeat, result);
  return result;
}

/**
 * Build a MeshStandardMaterial from a map set, cloning the textures so each
 * mesh can have its own repeat without affecting the others.
 */
export function surfaceMaterial(
  maps: SurfaceMaps,
  opts: {
    repeatX: number;
    repeatY: number;
    roughness?: number;
    metalness?: number;
    envMapIntensity?: number;
    normalScale?: number;
    /** Rain profile this surface soaks into when the monsoon turns on. */
    wet?: WetProfileName;
  },
): THREE.MeshStandardMaterial {
  const clone = (t: THREE.Texture): THREE.Texture => {
    const c = t.clone();
    c.userData.parentTex = t;
    c.needsUpdate = true;
    c.wrapS = THREE.RepeatWrapping;
    c.wrapT = THREE.RepeatWrapping;
    c.repeat.set(opts.repeatX, opts.repeatY);
    c.anisotropy = 4;
    clonedSurfaceTextures.push(c);
    return c;
  };

  return new THREE.MeshStandardMaterial({
    map: clone(maps.albedo),
    normalMap: clone(maps.normal),
    normalScale: new THREE.Vector2(opts.normalScale ?? 1, opts.normalScale ?? 1),
    roughnessMap: clone(maps.roughness),
    roughness: opts.roughness ?? 1,
    metalness: opts.metalness ?? 0,
    envMapIntensity: opts.envMapIntensity ?? 1,
    // Picked up later by WetSurfaces.scan when the monsoon starts.
    ...(opts.wet ? { userData: { wet: opts.wet } } : {}),
  });
}
