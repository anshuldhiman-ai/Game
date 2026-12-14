# Mini India 3D — Battle Royale & GTA Open-World Master Plan (`gants.md`)

> **Single-Codebase Strategy:** Keep **Vite + TypeScript + Three.js + Rapier3D** on the Web (`npm run dev` / Vercel) for instant simultaneous testing, and package the exact same `dist/` build into a dedicated **Android `.apk`** and **Windows Desktop `.exe`** without maintaining separate codebases.

---

## Part 1: Cross-Platform Packaging (Web + Android APK + Desktop EXE)

### 1. Simultaneous Web Testing (Current Workflow)
- **Dev:** `npm run dev` (instant HMR in browser).
- **Prod Verification:** `npm run build` (`tsc && vite build` → outputs `dist/`).
- **Live Multiplayer Test:** Vercel auto-deploys `main`, or local LAN via `vite --host`.

### 2. Dedicated Android `.apk` / `.aab` (Recommended: **Capacitor**)
Why **Capacitor** (`@capacitor/core`, `@capacitor/android`):
- Wraps `dist/` directly in Android System WebView (Chromium-based with full **WebGL2**, **WebAssembly** for Rapier3D, and **WebRTC** for voice chat).
- Supports native fullscreen immersive mode, locked landscape orientation, and native back-button handling.

**Setup & Build Pipeline (when ready to package):**
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "Mini India 3D" "com.hackerwork.miniindia3d" --web-dir=dist
npx cap add android
npm run build && npx cap sync android
# Build APK via Android Studio or Gradle:
# cd android && ./gradlew assembleRelease
```
**Mobile Scaling Guardrails:**
- Keep total initial download `< 80 MB` by lazy-loading heavy `.glb` vehicles/aircraft on demand or via CDN caching.
- Default mobile devices to `performance` / `balanced` preset (`pixelRatio <= 1.25`, `512`–`1024` shadow map, `GTAOPass` off) + **DRS Frame-Time Governor** active.
- Enable `android:hardwareAccelerated="true"` and `android:largeHeap="true"` in `AndroidManifest.xml`.

### 3. Dedicated Desktop `.exe` (Recommended: **Tauri v2** or **Electron**)
| Option | Binary Size | WebGL2 / WASM Consistency | Best For |
| :--- | :--- | :--- | :--- |
| **Tauri v2** (Recommended) | ~8–12 MB | Uses Windows WebView2 (Edge Chromium) | Lightweight installer, fast startup, low RAM |
| **Electron** | ~95–120 MB | Bundles exact Chromium version | Guaranteed identical GPU/WebGL behavior across all Windows PCs |

**Tauri v2 Setup (when ready to package):**
```bash
npm install -D @tauri-apps/cli
npx tauri init   # frontendDist: ../dist, devUrl: http://localhost:5173
npm run tauri build   # outputs .exe / .msi installer in src-tauri/target/release/bundle/
```
**Desktop Scaling Guardrails:**
- Uncap frame rate (`requestAnimationFrame` follows `120Hz`/`144Hz`/`240Hz` monitors automatically).
- Unlock `high` and `quality` presets (`2x`–`4x` MSAA, `2048` shadow map, `GTAOPass`, bloom, sharpening).
- Add native pointer-lock (`requestPointerLock`) + optional gamepad (`navigator.getGamepads()`) support.

### 4. Scaling & Memory Architecture (Web + APK + EXE)
- **Draco + Meshopt Compression:** Compress all `.glb` models (`gltf-transform`) so vehicles/aircraft stay `< 500 KB` each.
- **KTX2 / Basis Universal Textures (Future):** Move procedural/large textures to GPU-compressed KTX2 to cut VRAM usage by 4–6× on mobile GPUs.
- **Asset Preload Tiering:** Load core city + player + nearby vehicles at startup; stream distant/optional aircraft & interiors asynchronously.

---

## Part 2: Battle Royale + GTA Implementation Phases

### Phase 1: Core Battle Royale Match Loop
**Target Files:** `src/game/MatchManager.ts` (new), `src/game/GameApp.ts`, `src/entities/MaleCharacter.ts`, `index.html`, `src/style.css`
1. **Pre-Match Lobby & Dropship (`10–50` Players):**
   - Match countdown in lobby → players board a flying **IAF C-17 Dropship** crossing the `880m × 880m` map.
   - Press `F`/`Space` to eject, freefall with directional glide, and deploy **Parachute** (`Space` or auto-deploy at `35m` AGL) with landing roll.
2. **Shrinking Safe Zone ("Sandstorm / Monsoon Ring"):**
   - 6-phase shrinking circle synced deterministically via room start timestamp (`Date.now()`).
   - 3D translucent glowing storm cylinder + white/blue current & next zone rings on minimap.
   - Progressive storm tick damage + red/amber screen-edge vignette.
3. **Health, Armor, Knockdown (DBNO) & Revive:**
   - `100 HP` + **Level 1 / 2 / 3 Helmet & Vest** damage absorption.
   - Squad/Duo **Knockdown** state (crawl + `E` **5s Teammate Revive**) and **Reboot Vans** at *Bharat Petroleum* & *India Gate*.
   - **Victory ("VIJETA / WINNER")** screen with Kills, Headshots, Damage, and Survival Rank.

### Phase 2: Gunplay, 3D Ground Loot & Airdrops
**Target Files:** `src/game/LootManager.ts` (new), `src/game/WeaponSystem.ts` (new), `src/entities/MaleCharacter.ts`, `src/audio/SoundManager.ts`
1. **3D Ground Loot Spawns:**
   - Spawn glowing weapon/item pickups inside the **8 accessible multi-storey homes**, **Hawa Mahal**, **Charminar**, **Cricket Stadium**, and **Airport Hangar**:
     - **Weapons:** *AK-47*, *INSAS / M416*, *AWM Sniper* (**Right-Click ADS + 4x/8x Scope**), *MP5 SMG*, *Pump Shotgun*, *Frag & Smoke Grenades*.
     - **Consumables:** *Medkit*, *Bandage*, *Energy Chai* (speed + regen boost), *Jerrycan* (portable fuel).
2. **Cargo Plane Airdrops:**
   - Drops a red-smoke **Airdrop Crate** each zone phase containing Level-3 Armor + AWM Sniper.
3. **Tactical Ballistics & Drive-By Combat:**
   - **Headshot (`2.2x`) vs Body (`1.0x`)** hit detection, weapon recoil & spread, reload animation, hitmarkers, and **passenger drive-by shooting** from vehicles and helicopters.

### Phase 3: Multi-Seat Vehicle & Air Combat
**Target Files:** `src/entities/Vehicle.ts`, `src/physics/VehiclePhysics.ts`, `src/game/GameApp.ts`, `src/net/MultiplayerClient.ts`
1. **Multi-Seat Squad Vehicles:**
   - Driver + up to 3 passengers in *Samrat 4x4*, *Volvo Bus* (10 seats), *Auto Rickshaw*, and *Chetak / Rudra / VIP Helicopters*.
2. **Vehicle HP, Tire Popping & Mid-Air Bailout:**
   - Shooting tires reduces lateral grip & top speed; `0 HP` triggers fire + blast radius explosion.
   - Exiting *Tejas Jet*, *Citation*, *C172*, or *Helicopters* mid-air triggers **Ejector Seat + Parachute**.
3. **Fuel & Pit-Stop Strategy:**
   - Built on `Vehicle.fuel` (`0..100%`) + *Bharat Petroleum* / *Airport Apron* / *Helipad* refuel pads + portable Jerrycans.

### Phase 4: Indian Drop Zones (POIs) & Tactical Cover
**Target Files:** `src/world/IndiaWorld.ts`, `src/world/CityLandmarks.ts`
- Named POIs on Minimap & World Gantries:
  - *India Gate & Kartavya Path* (Central Hot-Drop)
  - *Taj Mahal Charbagh* (Sniper sightlines)
  - *Jaipur Hawa Mahal & Thar Desert* (Dunes & sandstone cover)
  - *Cricket Stadium Bowl* (High-tier loot arena)
  - *Charminar Old Bazaar* (Close-quarters alleys)
  - *IGI Airport & 2km Runway* (Hangar loot + 6 aircraft)
  - *Railway Fatak & Express Train* (Dynamic moving hazard/cover)
  - *8 Accessible Multi-Storey Homes* (Rooftop sniper perches & indoor CQC)

### Phase 5: GTA-Level Realistic Graphics at 60–120 FPS
**Target Files:** `src/game/PostFX.ts`, `src/world/SkyAtmosphere.ts`, `src/world/WetSurfaces.ts`, `src/game/GameApp.ts`
- **Contact Shadows & Baked AO:** Ground contact decals under buildings, trees, and vehicles.
- **Water Reflections:** Specular/planar reflections on *Marine Drive* sea and *Taj Charbagh* reflecting pool.
- **Dynamic Weather & Time Progression:** Smooth match transitions (*Golden Hour → Night Neon Headlights → Monsoon Storm*).

### Phase 6: Authoritative Multiplayer (30–50 Players) & Ranks
**Target Files:** `src/net/MultiplayerClient.ts`, `server/` (new lightweight Node/WebSocket or Colyseus authoritative room server)
- **Authoritative Match Server:** Validates bullet hits, prevents duplicate loot pickups, and syncs safe-zone timers, airdrops, and vehicle seats.
- **Indian Rank Ladder:** *Bronze → Silver → Gold → Maharaja → Bharat Legend* with K/D, Wins, and unlockable skins.

---

## Part 3: Optimization & Faster Execution Architecture

To maintain **60–120 FPS** across Web, Android APK, and Desktop EXE without sacrificing graphics:

1. **Draw-Call Budgeting (`< 150` draw calls/frame):**
   - Merge all static world/landmark meshes by `(material, castShadow, receiveShadow)` using `mergeGeometries`.
   - Use `THREE.InstancedMesh` for repeated props (grass tufts, road reflectors, street lamps, sleepers, loot crates).
   - Freeze static transforms (`matrixAutoUpdate = false`) after `updateMatrix()`.
2. **Shadow Pass Budgeting:**
   - Tight directional shadow frustum (`±24m`) snapped to shadow-map texels (`updateShadowCenter`) to eliminate shadow shimmer.
   - Set `castShadow = false` on small trims (`< 0.85m`), grass, interior stairs/railings, and distant buildings (`> 160m`).
3. **Dynamic Resolution Scaling (DRS) Governor:**
   - Monitor rolling 1.0s frame rate; step `pixelRatio` smoothly (`0.78×..1.0×`) if FPS `< 52`, and restore when FPS `>= 58`.
4. **Zero-GC Hot Loops & Object Pooling:**
   - Pre-allocate scratch `THREE.Vector3` / `THREE.Quaternion` instances (zero `new Vector3()` in `loop()`).
   - Pool bullets, muzzle flashes, shell casings, grenade explosions, and loot pickups instead of creating/destroying meshes per shot.
5. **Spatial Grid & Distance Culling (HLOD):**
   - Partition distant city blocks/props into spatial cells and hide/simplify non-landmark cells `> 300m` from the camera.
   - Throttle distant AI traffic & pedestrian updates to `15–30 Hz` when far or airborne.
6. **Off-Main-Thread Work (Web Workers):**
   - Move procedural PBR texture generation (`RoadTextures.ts`) and heavy pathfinding/spatial queries into Web Workers / `OffscreenCanvas` so startup and gameplay stay hitch-free.
7. **Binary / Delta Network Sync:**
   - Quantize positions/quaternions and send compact state deltas at `20 Hz` with client-side Hermite/slerp interpolation.
