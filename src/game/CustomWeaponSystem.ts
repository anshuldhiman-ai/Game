import * as THREE from 'three';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WeaponSlotId } from './CombatSystem';
import { ensureGameSession } from '../net/GameBackend';

export type CustomWeaponStatus = 'pending' | 'approved' | 'rejected';
export type WeaponAttachment = 'optic' | 'grip' | 'stock' | 'muzzle';

export interface CustomWeaponBlueprint {
  baseChassis: WeaponSlotId;
  attachments: WeaponAttachment[];
  colors: { primary: number; secondary: number; accent: number };
  finish: 'matte' | 'gloss' | 'anodized';
  stats: { damage: number; accuracy: number; fireRate: number; control: number };
  creatorName: string;
  status: CustomWeaponStatus;
}

interface ApprovedBlueprint {
  id: string;
  creatorId: string;
  blueprint: CustomWeaponBlueprint;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBlueprint(value: unknown): CustomWeaponBlueprint | null {
  if (!isRecord(value) || !isRecord(value.colors) || !isRecord(value.stats)) return null;
  const chassis = value.baseChassis;
  const status = value.status;
  const finish = value.finish;
  const colors = value.colors;
  const stats = value.stats;
  if (
    !['m416', 'mp5', 'awm', 'pan'].includes(String(chassis)) ||
    !['pending', 'approved', 'rejected'].includes(String(status)) ||
    !['matte', 'gloss', 'anodized'].includes(String(finish)) ||
    typeof value.creatorName !== 'string' ||
    ![colors.primary, colors.secondary, colors.accent].every((n) => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= 0xffffff) ||
    !['damage', 'accuracy', 'fireRate', 'control'].every((key) => Number.isInteger(stats[key]) && Number(stats[key]) >= 0)
  ) {
    return null;
  }
  const attachments = Array.isArray(value.attachments)
    ? value.attachments.filter((item): item is WeaponAttachment => ['optic', 'grip', 'stock', 'muzzle'].includes(String(item)))
    : [];
  const budget =
    Number(stats.damage) + Number(stats.accuracy) + Number(stats.fireRate) + Number(stats.control);
  if (budget > 100) return null;
  return {
    baseChassis: chassis as WeaponSlotId,
    attachments,
    colors: {
      primary: Number(colors.primary),
      secondary: Number(colors.secondary),
      accent: Number(colors.accent),
    },
    finish: finish as CustomWeaponBlueprint['finish'],
    stats: {
      damage: Number(stats.damage),
      accuracy: Number(stats.accuracy),
      fireRate: Number(stats.fireRate),
      control: Number(stats.control),
    },
    creatorName: value.creatorName.slice(0, 24),
    status: status as CustomWeaponStatus,
  };
}

export class CustomWeaponSystem {
  private readonly approved = new Map<string, ApprovedBlueprint>();
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly reviewList: HTMLElement;
  private readonly approvedSelect: HTMLSelectElement;
  private readonly blueprintSelect: HTMLSelectElement;
  private readonly statsInputs: Record<keyof CustomWeaponBlueprint['stats'], HTMLInputElement>;
  private activeBlueprint: CustomWeaponBlueprint | null = null;

  constructor(
    private readonly client: SupabaseClient | null,
    private readonly displayName: string,
    private readonly getActiveSlot: () => WeaponSlotId,
    private readonly getWeaponRoot: () => THREE.Group | null,
    private readonly onApplied: (creatorName: string | null) => void,
    private readonly onToast: (message: string) => void,
  ) {
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.textContent = '🔧 Gun Workshop';
    this.button.className = 'pill mic-btn';
    this.button.style.position = 'fixed';
    this.button.style.right = '12px';
    this.button.style.bottom = '92px';
    this.button.style.zIndex = '1200';
    document.body.appendChild(this.button);

    this.panel = document.createElement('section');
    this.panel.hidden = true;
    this.panel.setAttribute('aria-label', 'Custom weapon workshop');
    this.panel.style.cssText =
      'position:fixed;right:12px;bottom:140px;z-index:1201;width:min(360px,calc(100vw - 24px));max-height:70vh;overflow:auto;padding:14px;background:#0f172af2;color:#f8fafc;border:1px solid #475569;border-radius:12px;font:13px system-ui,sans-serif;box-shadow:0 12px 40px #0009';
    this.panel.innerHTML = `
      <h3 style="margin:0 0 10px">Custom Gun Workshop</h3>
      <label>Base chassis <select id="cw-chassis"><option value="m416">M416</option><option value="mp5">MP5</option><option value="awm">AWM</option><option value="pan">Combat Pan</option></select></label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0">
        <label>Primary <input id="cw-primary" type="color" value="#d97706"></label>
        <label>Secondary <input id="cw-secondary" type="color" value="#1e293b"></label>
        <label>Accent <input id="cw-accent" type="color" value="#facc15"></label>
        <label>Finish <select id="cw-finish"><option value="matte">Matte</option><option value="gloss">Gloss</option><option value="anodized">Anodized</option></select></label>
      </div>
      <div id="cw-attachments" style="display:flex;flex-wrap:wrap;gap:8px">
        <label><input type="checkbox" value="optic"> Optic</label><label><input type="checkbox" value="grip"> Grip</label>
        <label><input type="checkbox" value="stock"> Stock</label><label><input type="checkbox" value="muzzle"> Muzzle</label>
      </div>
      <p style="margin:10px 0 4px">Stat points: total budget 100</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        <label>Damage <input id="cw-damage" type="number" min="0" max="100" value="25"></label>
        <label>Accuracy <input id="cw-accuracy" type="number" min="0" max="100" value="25"></label>
        <label>Fire rate <input id="cw-fireRate" type="number" min="0" max="100" value="25"></label>
        <label>Control <input id="cw-control" type="number" min="0" max="100" value="25"></label>
      </div>
      <button id="cw-submit" type="button" style="margin-top:10px">Submit for admin approval</button>
      <hr style="border-color:#334155">
      <label>Approved designs <select id="cw-approved"><option value="">Choose design</option></select></label>
      <button id="cw-apply" type="button">Apply approved design</button>
      <div id="cw-review-list" style="margin-top:8px"></div>
      <p id="cw-status" role="status" style="margin:8px 0 0;color:#fde68a"></p>`;
    document.body.appendChild(this.panel);
    this.statusEl = this.panel.querySelector('#cw-status')!;
    this.reviewList = this.panel.querySelector('#cw-review-list')!;
    this.approvedSelect = this.panel.querySelector('#cw-approved')!;
    this.blueprintSelect = this.panel.querySelector('#cw-chassis')!;
    this.statsInputs = {
      damage: this.panel.querySelector('#cw-damage')!,
      accuracy: this.panel.querySelector('#cw-accuracy')!,
      fireRate: this.panel.querySelector('#cw-fireRate')!,
      control: this.panel.querySelector('#cw-control')!,
    };

    this.button.addEventListener('click', () => {
      this.panel.hidden = !this.panel.hidden;
      if (!this.panel.hidden) void this.refreshApproved();
    });
    this.panel.querySelector('#cw-submit')?.addEventListener('click', () => void this.submit());
    this.panel.querySelector('#cw-apply')?.addEventListener('click', () => this.applySelected());
  }

  public getCreatorFor(slot: WeaponSlotId): string | null {
    return this.activeBlueprint?.status === 'approved' && this.activeBlueprint.baseChassis === slot
      ? this.activeBlueprint.creatorName
      : null;
  }

  public getDamageMultiplier(slot: WeaponSlotId): number {
    if (this.activeBlueprint?.status !== 'approved' || this.activeBlueprint.baseChassis !== slot) return 1;
    return 0.9 + this.activeBlueprint.stats.damage / 200;
  }

  public getCooldownMultiplier(slot: WeaponSlotId): number {
    if (this.activeBlueprint?.status !== 'approved' || this.activeBlueprint.baseChassis !== slot) return 1;
    return 1.15 - this.activeBlueprint.stats.fireRate / 400;
  }

  public applyForSlot(slot: WeaponSlotId, root: THREE.Group): void {
    if (this.activeBlueprint?.status === 'approved' && this.activeBlueprint.baseChassis === slot) {
      this.applyBlueprint(root, this.activeBlueprint);
    }
  }

  public async reviewBlueprint(id: string, status: 'approved' | 'rejected', note = ''): Promise<void> {
    if (!this.client) throw new Error('Supabase is not configured.');
    await ensureGameSession(this.client);
    const { error } = await this.client.rpc('review_custom_weapon', {
      p_blueprint_id: id,
      p_status: status,
      p_note: note.slice(0, 240),
    });
    if (error) throw error;
    await this.refreshApproved();
  }

  public dispose(): void {
    this.button.remove();
    this.panel.remove();
    document.getElementById('custom-weapon-credit')?.remove();
  }

  private async refreshApproved(): Promise<void> {
    if (!this.client) {
      this.statusEl.textContent = 'Connect Supabase to submit or browse approved designs.';
      return;
    }
    try {
      await ensureGameSession(this.client);
      const { data, error } = await this.client
        .from('custom_weapon_blueprints')
        .select('id, creator_id, blueprint, status')
        .in('status', ['approved', 'pending'])
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) throw error;
      this.approved.clear();
      this.approvedSelect.replaceChildren(new Option('Choose design', ''));
      this.reviewList.replaceChildren();
      const { data: userData, error: userError } = await this.client.auth.getUser();
      if (userError) throw userError;
      const isAdmin = userData.user?.app_metadata?.role === 'admin';
      if (isAdmin) {
        const heading = document.createElement('strong');
        heading.textContent = 'Pending admin review';
        this.reviewList.appendChild(heading);
      }
      for (const row of data ?? []) {
        const blueprint = parseBlueprint(row.blueprint);
        if (!blueprint) continue;
        if (row.status === 'approved' && blueprint.status === 'approved') {
          this.approved.set(row.id, { id: row.id, creatorId: row.creator_id, blueprint });
          this.approvedSelect.add(new Option(`${blueprint.baseChassis.toUpperCase()} • ${blueprint.creatorName}`, row.id));
        } else if (isAdmin && row.status === 'pending') {
          const reviewRow = document.createElement('div');
          reviewRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:6px';
          const label = document.createElement('span');
          label.textContent = `${blueprint.baseChassis.toUpperCase()} • ${blueprint.creatorName}`;
          const approve = document.createElement('button');
          approve.type = 'button';
          approve.textContent = 'Approve';
          approve.addEventListener('click', () => void this.reviewBlueprint(row.id, 'approved').catch((reviewError: unknown) => {
            this.statusEl.textContent = 'Admin review failed.';
            console.error('[workshop] Review failed:', reviewError);
          }));
          const reject = document.createElement('button');
          reject.type = 'button';
          reject.textContent = 'Reject';
          reject.addEventListener('click', () => void this.reviewBlueprint(row.id, 'rejected').catch((reviewError: unknown) => {
            this.statusEl.textContent = 'Admin review failed.';
            console.error('[workshop] Review failed:', reviewError);
          }));
          reviewRow.append(label, approve, reject);
          this.reviewList.appendChild(reviewRow);
        }
      }
      this.statusEl.textContent = `${this.approved.size} approved designs available.`;
    } catch (error) {
      this.statusEl.textContent = 'Could not load approved designs.';
      console.error('[workshop] Could not load designs:', error);
    }
  }

  private async submit(): Promise<void> {
    const blueprint = this.readForm();
    if (!blueprint) return;
    if (!this.client) {
      this.statusEl.textContent = 'Supabase is not configured; approval submission is unavailable.';
      return;
    }
    try {
      await ensureGameSession(this.client);
      const { error } = await this.client.rpc('submit_custom_weapon', { p_blueprint: blueprint });
      if (error) throw error;
      this.statusEl.textContent = 'Submitted. Design stays pending until an admin approves it.';
      this.onToast('Custom weapon submitted for admin approval.');
    } catch (error) {
      this.statusEl.textContent = 'Submission failed. Check your connection and account settings.';
      console.error('[workshop] Could not submit design:', error);
    }
  }

  private readForm(): CustomWeaponBlueprint | null {
    const attachments = Array.from(this.panel.querySelectorAll<HTMLInputElement>('#cw-attachments input:checked'))
      .map((input) => input.value as WeaponAttachment);
    const stats = Object.fromEntries(
      Object.entries(this.statsInputs).map(([key, input]) => [key, Number(input.value)]),
    ) as CustomWeaponBlueprint['stats'];
    const budget = stats.damage + stats.accuracy + stats.fireRate + stats.control;
    if (
      Object.values(stats).some((value) => !Number.isInteger(value) || value < 0 || value > 100) ||
      budget > 100
    ) {
      this.statusEl.textContent = `Stat budget is ${budget}; keep the total at or below 100.`;
      return null;
    }
    const color = (selector: string) =>
      Number.parseInt((this.panel.querySelector(selector) as HTMLInputElement).value.slice(1), 16);
    return {
      baseChassis: this.blueprintSelect.value as WeaponSlotId,
      attachments,
      colors: {
        primary: color('#cw-primary'),
        secondary: color('#cw-secondary'),
        accent: color('#cw-accent'),
      },
      finish: (this.panel.querySelector('#cw-finish') as HTMLSelectElement).value as CustomWeaponBlueprint['finish'],
      stats,
      creatorName: this.displayName.slice(0, 24),
      status: 'pending',
    };
  }

  private applySelected(): void {
    const entry = this.approved.get(this.approvedSelect.value);
    if (!entry) {
      this.statusEl.textContent = 'Select an approved design first.';
      return;
    }
    if (entry.blueprint.baseChassis !== this.getActiveSlot()) {
      this.statusEl.textContent = `Equip ${entry.blueprint.baseChassis.toUpperCase()} before applying this design.`;
      return;
    }
    const root = this.getWeaponRoot();
    if (!root) {
      this.statusEl.textContent = 'Weapon model is still loading.';
      return;
    }
    this.activeBlueprint = entry.blueprint;
    this.applyBlueprint(root, entry.blueprint);
    this.onApplied(entry.blueprint.creatorName);
    this.statusEl.textContent = `Applied • Designed by ${entry.blueprint.creatorName}`;
  }

  private applyBlueprint(root: THREE.Group, blueprint: CustomWeaponBlueprint): void {
    const previous = root.getObjectByName('custom-weapon-parts');
    if (previous) root.remove(previous);

    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || object.parent?.name === 'custom-weapon-parts') return;
      const source = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mesh.material = source.map((material, index) => {
        const clone = material.clone();
        const name = material.name.toLowerCase();
        const color = /barrel|rail|bolt|muzzle/.test(name) ? blueprint.colors.secondary : index === 0
          ? blueprint.colors.primary
          : blueprint.colors.accent;
        if ('color' in clone) (clone as THREE.MeshStandardMaterial).color.setHex(color);
        if (clone instanceof THREE.MeshStandardMaterial) {
          clone.roughness = blueprint.finish === 'matte' ? 0.78 : blueprint.finish === 'gloss' ? 0.2 : 0.38;
          clone.metalness = blueprint.finish === 'anodized' ? 0.86 : blueprint.finish === 'gloss' ? 0.62 : 0.28;
        }
        return clone;
      });
    });

    const parts = new THREE.Group();
    parts.name = 'custom-weapon-parts';
    const accent = new THREE.MeshStandardMaterial({
      color: blueprint.colors.accent,
      roughness: blueprint.finish === 'matte' ? 0.75 : 0.24,
      metalness: blueprint.finish === 'anodized' ? 0.84 : 0.45,
    });
    for (const attachment of blueprint.attachments) {
      let geometry: THREE.BufferGeometry;
      let position: THREE.Vector3;
      if (attachment === 'optic') {
        geometry = new THREE.BoxGeometry(0.13, 0.1, 0.15);
        position = new THREE.Vector3(0, 0.12, 0.06);
      } else if (attachment === 'grip') {
        geometry = new THREE.BoxGeometry(0.09, 0.18, 0.1);
        position = new THREE.Vector3(0, -0.12, 0.03);
      } else if (attachment === 'stock') {
        geometry = new THREE.BoxGeometry(0.11, 0.12, 0.24);
        position = new THREE.Vector3(0, -0.02, -0.26);
      } else {
        geometry = new THREE.CylinderGeometry(0.045, 0.045, 0.28, 8);
        geometry.rotateX(Math.PI / 2);
        position = new THREE.Vector3(0, 0, 0.42);
      }
      const piece = new THREE.Mesh(geometry, accent);
      piece.position.copy(position);
      parts.add(piece);
    }
    root.add(parts);
  }
}
