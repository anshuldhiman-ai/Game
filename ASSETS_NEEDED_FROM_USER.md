# Assets Needed for Real BGMI / Free Fire Quality Upgrade

To replace the placeholder box guns, basic character clips, and primitive bot meshes with true BGMI / Free Fire visuals, animations, and feel, here is **exactly what I need from you** (put downloaded `.glb` files in `public/models/` and `.mp3`/`.ogg` files in `public/audio/`):

---

## 1. Real 3D Weapon `.glb` Models (`public/models/weapons/`)
Low-to-medium poly (under **5,000–12,000 triangles** each, PBR textured, origin near the pistol grip, barrel pointing `+Z`):

1. **`m416.glb`** — Assault Rifle (M416 / M4A1 / AKM)
2. **`mp5.glb`** — SMG (MP5 / UMP45)
3. **`awm.glb`** — Sniper Rifle with mounted scope (AWM / Kar98k)
4. **`pan.glb`** — Melee Frying Pan / Combat Knife
5. **`medkit.glb`** *(optional)* — First-Aid / Medkit box for ground pickups & healing animation

---

## 2. Humanoid Combat Animation Clips (`public/character.glb` or `public/models/anims/`)
Currently `public/character.glb` only has **4 clips** (`Idle`, `Walk`, `Jog`, `Wave`).  
Please download these **Mixamo** (or equivalent humanoid rig) animations **with the same skeleton** (or export them in `character.glb` / separate `.glb` files):

1. **Rifle Idle** (`rifle_idle.glb`) — standing ready holding a 2-handed rifle
2. **Rifle Run & Strafe** (`rifle_run.glb`, `rifle_strafe_left.glb`, `rifle_strafe_right.glb`) — smooth directional movement while aiming
3. **Rifle Aim / Firing** (`rifle_fire.glb`) — shoulder recoil kick on shot
4. **Rifle Reload** (`rifle_reload.glb`) — magazine out + magazine in
5. **Tactical Crouch Idle & Crouch Walk** (`crouch_idle.glb`, `crouch_walk.glb`) — real bent-knee crouch (replaces vertical squash)
6. **Jump & Landing** (`jump.glb`) — smooth airborne + landing recovery
7. **Window Vault / Mantle** (`vault.glb`) — climbing smoothly through windows and over walls
8. **Knockdown / Elimination** (`death.glb`, `knocked_crawl.glb`) — proper hit/death collapse

> **Tip**: On Mixamo (`mixamo.com`), pick **"Rifle Pack"** or download each clip as **FBX (Without Skin)** -> convert/combine into `character.glb` in Blender, OR drop the individual `.glb` files in `public/models/anims/` and I will retarget/bind them to `character.glb`.

---

## 3. Weapon & Combat Audio (`public/audio/weapons/`) *(Optional but recommended)*
Short, punchy non-looping `.mp3` or `.ogg` clips:
- `m416_shot.mp3`, `mp5_shot.mp3`, `awm_shot.mp3`
- `reload.mp3`
- `hitmarker.mp3`, `headshot_ding.mp3`
- `pan_hit.mp3`

---

## 4. Gameplay Preferences to Confirm
Before I wire the final BGMI/FF overhaul, please also confirm:
1. **Camera Style**: Over-the-shoulder BGMI/FF TPS camera (tighter right-shoulder offset in Battle Mode) vs centered TPS?
2. **Knockdown vs Instant Kill**: In multiplayer/BR, should `0 HP` knock players down first (15s crawl + teammate revive) or eliminate immediately?
3. **Auto-Pickup**: Should ammo/medkits/armor auto-loot when walking over them (like BGMI/FF) or require pressing `E`/`F`?
