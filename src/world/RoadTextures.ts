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

function finishAlbedo(c: HTMLCanvasElement, repeat: number, srgb = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 16;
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
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 16;
  tex.colorSpace = THREE.NoColorSpace; // normal data is linear
  return tex;
}

function finishData(c: HTMLCanvasElement, repeat: number): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace; // roughness is linear
  return tex;
}

/** Value noise, used to make the aggregate look non-randomly-random. */
function fbm(width: number, height: number, base: number): Float32Array {
  const grid = new Float32Array(width * height);
  const octaves = 4;
  for (let o = 0; o < octaves; o++) {
    const freq = base * Math.pow(2, o);
    const amp = 1 / Math.pow(2, o);
    const cell = Math.max(1, Math.floor(width / freq));
    const coarse: number[] = [];
    const gw = Math.ceil(width / cell) + 2;
    const gh = Math.ceil(height / cell) + 2;
    for (let i = 0; i < gw * gh; i++) coarse.push(Math.random());

    for (let y = 0; y < height; y++) {
      const gy = y / cell;
      const y0 = Math.floor(gy);
      const ty = gy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const x0 = Math.floor(gx);
        const tx = gx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = coarse[y0 * gw + x0];
        const b = coarse[y0 * gw + x0 + 1];
        const c = coarse[(y0 + 1) * gw + x0];
        const d = coarse[(y0 + 1) * gw + x0 + 1];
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
export function makeAsphaltMaps(): SurfaceMaps {
  const S = 512;
  const repeat = 6;

  // --- height ---------------------------------------------------------------
  const hgt = canvas(S);
  const heights = fbm(S, S, 24);
  const himg = hgt.ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    // Fine aggregate on top of broad undulation.
    const v = 90 + heights[i] * 90 + (Math.random() - 0.5) * 70;
    const px = Math.max(0, Math.min(255, v));
    himg.data[i * 4] = px;
    himg.data[i * 4 + 1] = px;
    himg.data[i * 4 + 2] = px;
    himg.data[i * 4 + 3] = 255;
  }
  hgt.ctx.putImageData(himg, 0, 0);

  // --- albedo ---------------------------------------------------------------
  const alb = canvas(S);
  const ctx = alb.ctx;

  // Shoulder/curb strips down each edge of the tile.
  ctx.fillStyle = '#6a665e';
  ctx.fillRect(0, 0, 24, S);
  ctx.fillRect(S - 24, 0, 24, S);

  // Deep asphalt base.
  ctx.fillStyle = '#23262b';
  ctx.fillRect(24, 0, S - 48, S);

  // Broad tonal variation, so the road is not a flat grey.
  for (let i = 0; i < 40; i++) {
    const x = 24 + Math.random() * (S - 48);
    const y = Math.random() * S;
    const r = 30 + Math.random() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = Math.random() > 0.5;
    g.addColorStop(0, light ? 'rgba(58,62,70,0.18)' : 'rgba(10,12,15,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Aggregate speckle.
  for (let i = 0; i < 22000; i++) {
    const v = 26 + Math.floor(Math.random() * 58);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 4})`;
    const sz = Math.random() > 0.85 ? 2 : 1;
    ctx.fillRect(24 + Math.random() * (S - 48), Math.random() * S, sz, sz);
  }

  // Longitudinal tyre-polished wheel tracks in each lane.
  for (const cx of [S * 0.3, S * 0.7]) {
    const g = ctx.createLinearGradient(cx - 55, 0, cx + 55, 0);
    g.addColorStop(0, 'rgba(8,10,12,0)');
    g.addColorStop(0.5, 'rgba(8,10,12,0.34)');
    g.addColorStop(1, 'rgba(8,10,12,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 55, 0, 110, S);
  }

  // Tar repair patches.
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = 'rgba(14,16,20,0.6)';
    const px = 50 + Math.random() * (S - 130);
    const py = Math.random() * (S - 70);
    ctx.fillRect(px, py, 26 + Math.random() * 60, 16 + Math.random() * 46);
  }

  // Hairline cracks.
  ctx.strokeStyle = 'rgba(12,13,16,0.5)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 14; i++) {
    let x = 40 + Math.random() * (S - 80);
    let y = Math.random() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 8; k++) {
      x += (Math.random() - 0.5) * 22;
      y += 8 + Math.random() * 12;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Centre line: Indian highways use dashed amber. One tile covers 16 m of
  // road, so a 160 px step is a 5 m gap with a 2.25 m painted dash.
  ctx.fillStyle = 'rgba(240,196,74,0.9)';
  for (let y = 4; y < S; y += 160) {
    ctx.fillRect(S / 2 - 5, y, 10, 72);
  }
  // White shoulder lines.
  ctx.fillStyle = 'rgba(240,242,246,0.86)';
  ctx.fillRect(32, 0, 5, S);
  ctx.fillRect(S - 37, 0, 5, S);

  // Rub the paint slightly so it does not look freshly applied.
  ctx.globalAlpha = 0.35;
  for (let i = 0; i < 2400; i++) {
    ctx.fillStyle = 'rgba(35,38,43,0.7)';
    ctx.fillRect(24 + Math.random() * (S - 48), Math.random() * S, 2, 2);
  }
  ctx.globalAlpha = 1;

  // --- roughness ------------------------------------------------------------
  const rough = canvas(S);
  const rctx = rough.ctx;
  rctx.fillStyle = '#d4d4d4'; // rough dry asphalt
  rctx.fillRect(0, 0, S, S);
  // Wheel tracks are polished smoother by traffic.
  for (const cx of [S * 0.3, S * 0.7]) {
    const g = rctx.createLinearGradient(cx - 55, 0, cx + 55, 0);
    g.addColorStop(0, 'rgba(120,120,120,0)');
    g.addColorStop(0.5, 'rgba(120,120,120,0.55)');
    g.addColorStop(1, 'rgba(120,120,120,0)');
    rctx.fillStyle = g;
    rctx.fillRect(cx - 55, 0, 110, S);
  }
  // Wet patches: dark = smooth = glossy reflections.
  for (let i = 0; i < 5; i++) {
    const x = 40 + Math.random() * (S - 80);
    const y = Math.random() * S;
    const r = 26 + Math.random() * 60;
    const g = rctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(20,20,20,0.85)');
    g.addColorStop(1, 'rgba(20,20,20,0)');
    rctx.fillStyle = g;
    rctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  void heights;

  return {
    albedo: finishAlbedo(alb.c, repeat),
    normal: heightToNormal(hgt.c, 2.6, repeat),
    roughness: finishData(rough.c, repeat),
  };
}

/** Junction pads: same asphalt, zebra crossings on all four approaches. */
export function makeJunctionMaps(): SurfaceMaps {
  const S = 512;
  const maps = makeAsphaltMaps();
  const { c, ctx } = canvas(S);

  // Paint the base asphalt (without the roadway lines) then zebra bars.
  ctx.fillStyle = '#23262b';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 16000; i++) {
    const v = 26 + Math.floor(Math.random() * 52);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 4})`;
    ctx.fillRect(Math.random() * S, Math.random() * S, 2, 2);
  }
  ctx.fillStyle = 'rgba(240,242,246,0.8)';
  for (let i = 46; i < S - 46; i += 34) {
    ctx.fillRect(i, 16, 18, 40);
    ctx.fillRect(i, S - 56, 18, 40);
    ctx.fillRect(16, i, 40, 18);
    ctx.fillRect(S - 56, i, 40, 18);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;

  return {
    albedo: tex,
    normal: maps.normal,
    roughness: maps.roughness,
  };
}

/** Turf: organic patches, individual blades and faint dry earth. */
export function makeGrassMaps(): SurfaceMaps {
  const S = 512;
  const repeat = 40;

  const hgt = canvas(S);
  const heights = fbm(S, S, 40);
  const himg = hgt.ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const v = 60 + heights[i] * 140 + (Math.random() - 0.5) * 40;
    const px = Math.max(0, Math.min(255, v));
    himg.data[i * 4] = px;
    himg.data[i * 4 + 1] = px;
    himg.data[i * 4 + 2] = px;
    himg.data[i * 4 + 3] = 255;
  }
  hgt.ctx.putImageData(himg, 0, 0);

  const alb = canvas(S);
  const ctx = alb.ctx;
  ctx.fillStyle = '#4a6733';
  ctx.fillRect(0, 0, S, S);

  for (let i = 0; i < 420; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const r = 6 + Math.random() * 20;
    ctx.fillStyle = Math.random() > 0.45 ? 'rgba(60,92,40,0.3)' : 'rgba(104,126,62,0.22)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 16000; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const len = 4 + Math.random() * 7;
    const lean = (Math.random() - 0.5) * 3;
    const shade = Math.random();
    ctx.strokeStyle =
      shade < 0.33
        ? 'rgba(48,76,30,0.72)'
        : shade < 0.66
          ? 'rgba(88,124,50,0.66)'
          : 'rgba(124,148,70,0.5)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + lean, y - len);
    ctx.stroke();
  }

  for (let i = 0; i < 700; i++) {
    ctx.fillStyle = Math.random() > 0.7 ? 'rgba(132,110,72,0.35)' : 'rgba(150,178,86,0.35)';
    ctx.fillRect(Math.random() * S, Math.random() * S, 2, 2);
  }

  const rough = canvas(S);
  rough.ctx.fillStyle = '#e0e0e0';
  rough.ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 300; i++) {
    rough.ctx.fillStyle = 'rgba(180,180,180,0.4)';
    rough.ctx.beginPath();
    rough.ctx.arc(Math.random() * S, Math.random() * S, 8 + Math.random() * 30, 0, Math.PI * 2);
    rough.ctx.fill();
  }

  return {
    albedo: finishAlbedo(alb.c, repeat),
    normal: heightToNormal(hgt.c, 1.5, repeat),
    roughness: finishData(rough.c, repeat),
  };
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
    c.needsUpdate = true;
    c.wrapS = THREE.RepeatWrapping;
    c.wrapT = THREE.RepeatWrapping;
    c.repeat.set(opts.repeatX, opts.repeatY);
    c.anisotropy = 16;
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