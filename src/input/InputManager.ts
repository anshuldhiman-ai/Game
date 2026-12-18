import type { InputState } from '../types';

export class InputManager {
  public cameraYaw = 0;
  /** True while a fullscreen UI (explore map) is open — blocks game input. */
  public uiBlocked = false;
  public cameraPitch = 0.18;
  public cameraDistance = 5.0;
  public cameraSensitivity = 1.0;
  public isDragging = false;
  private isTouchDevice = false;

  private keys = new Set<string>();
  private interactQueued = false;
  private cameraSwitchQueued = false;
  private crouchToggleQueued = false;
  private hornQueued = false;
  private timeToggleQueued = false;
  private radioQueued = false;
  private giantToggleQueued = false;
  private weatherToggleQueued = false;
  private postQualityQueued = false;
  private headlightToggleQueued = false;
  private slapQueued = false;
  private voiceToggleQueued = false;
  private speedCheatToggleQueued = false;
  private resetCarsQueued = false;
  private fireQueued = false;
  private fireHeld = false;
  private adsHeld = false;
  private battleToggleQueued = false;
  private sprintToggleQueued = false;
  private ytToggleQueued = false;
  private weaponSlotQueued: 1 | 2 | 3 | 4 | 5 | undefined = undefined;
  private battleMode = false;
  private lastSpeedCheatDigitAt = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private domElement: HTMLElement;

  constructor(domElement: HTMLElement) {
    this.domElement = domElement;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: true });
    this.setupMobileButtons();
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.uiBlocked) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    if (!e.repeat && (e.code === 'KeyE' || e.code === 'KeyF')) {
      this.interactQueued = true;
    }
    if (!e.repeat && e.code === 'KeyZ') {
      this.cameraSwitchQueued = true;
    }
    if (!e.repeat && e.code === 'KeyC') {
      this.crouchToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyH') {
      this.hornQueued = true;
    }
    if (!e.repeat && e.code === 'KeyT') {
      this.timeToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyR') {
      this.radioQueued = true;
    }
    if (!e.repeat && e.code === 'KeyG') {
      this.giantToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyK') {
      this.weatherToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyP') {
      this.postQualityQueued = true;
    }
    if (!e.repeat && e.code === 'KeyL') {
      this.headlightToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyQ') {
      this.slapQueued = true;
    }
    if (!e.repeat && e.code === 'KeyV') {
      this.voiceToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyU') {
      this.resetCarsQueued = true;
    }
    if (!e.repeat && e.code === 'KeyY') {
      this.ytToggleQueued = true;
    }
    if (!e.repeat && e.code === 'KeyB') this.battleToggleQueued = true;
    if (!e.repeat && e.code === 'Digit1') this.weaponSlotQueued = 1;
    else if (!e.repeat && e.code === 'Digit2') this.weaponSlotQueued = 2;
    else if (!e.repeat && e.code === 'Digit3') this.weaponSlotQueued = 3;
    else if (!e.repeat && e.code === 'Digit4') this.weaponSlotQueued = 4;
    else if (!e.repeat && e.code === 'Digit5') this.weaponSlotQueued = 5;
    // Shift is a sprint TOGGLE: one press latches sprint on, next press off.
    if (!e.repeat && (e.code === 'ShiftLeft' || e.code === 'ShiftRight')) {
      this.sprintToggleQueued = true;
    }
    if (!e.repeat && (e.code === 'Digit6' || e.code === 'Numpad6')) {
      this.lastSpeedCheatDigitAt = performance.now();
    } else if (!e.repeat && (e.code === 'Digit9' || e.code === 'Numpad9')) {
      if (performance.now() - this.lastSpeedCheatDigitAt <= 1500) {
        this.speedCheatToggleQueued = true;
      }
      this.lastSpeedCheatDigitAt = 0;
    } else if (!e.repeat && this.lastSpeedCheatDigitAt > 0) {
      this.lastSpeedCheatDigitAt = 0;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (this.battleMode) e.preventDefault();
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.uiBlocked) return;
    if (e.button === 2 && this.battleMode) {
      this.adsHeld = true;
      return;
    }
    if (e.button === 0) {
      // Never trigger weapons/bombs from touch camera drags or unlocked camera orbit drags.
      // Touch users use the dedicated #touch-fire button or KeyX.
      if (e.pointerType !== 'touch' && (this.battleMode || document.pointerLockElement === this.domElement)) {
        this.fireQueued = true;
      }
      if (this.battleMode && e.pointerType !== 'touch') {
        this.fireHeld = true;
        if (document.pointerLockElement !== this.domElement) void this.toggleMouseMode();
        return;
      }
    }
    this.isDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  public setBattleMode(enabled: boolean): void {
    this.battleMode = enabled;
    const touchFire = document.getElementById('touch-fire');
    if (touchFire) touchFire.hidden = !enabled;
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.uiBlocked) return;
    if (!this.isDragging && document.pointerLockElement !== this.domElement) return;
    const locked = document.pointerLockElement === this.domElement;
    const dx = locked ? e.movementX : e.clientX - this.lastPointerX;
    const dy = locked ? e.movementY : e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    this.cameraYaw -= dx * 0.0055 * this.cameraSensitivity;
    this.cameraPitch = Math.max(-0.55, Math.min(1.15, this.cameraPitch + dy * 0.0045 * this.cameraSensitivity));
  };

  public async toggleMouseMode(): Promise<void> {
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock();
      return;
    }
    try {
      await this.domElement.requestPointerLock();
    } catch {
      // Pointer lock may be unavailable in an embedded or insecure context.
    }
  }

  private onPointerUp = (e: PointerEvent): void => {
    this.isDragging = false;
    if (e.button === 0) this.fireHeld = false;
    if (e.button === 2) this.adsHeld = false;
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.uiBlocked) return;
    this.cameraDistance = Math.max(4.5, Math.min(18, this.cameraDistance + e.deltaY * 0.008));
  };

  public setTouchMode(mode: 'auto' | 'on' | 'off'): void {
    const mobileControls = document.getElementById('mobile-controls');
    if (!mobileControls) return;
    mobileControls.hidden = mode === 'off' ? true : mode === 'on' ? false : !this.isTouchDevice;
  }

  private setupMobileButtons(): void {
    this.isTouchDevice =
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches;
    const mobileControls = document.getElementById('mobile-controls');
    if (this.isTouchDevice && mobileControls) {
      mobileControls.hidden = false;
    }

    document.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((btn) => {
      const code = btn.dataset.key;
      if (!code) return;
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.keys.add(code);
        if (code === 'KeyQ') this.slapQueued = true;
        else if (code === 'KeyL') this.headlightToggleQueued = true;
        else if (code === 'KeyZ') this.cameraSwitchQueued = true;
        else if (code === 'KeyC') this.crouchToggleQueued = true;
        else if (code === 'KeyR') this.radioQueued = true;
        else if (code === 'KeyV') this.voiceToggleQueued = true;
        else if (code === 'KeyH') this.hornQueued = true;
        else if (code === 'KeyT') this.timeToggleQueued = true;
        else if (code === 'KeyG') this.giantToggleQueued = true;
        else if (code === 'KeyK') this.weatherToggleQueued = true;
        else if (code === 'KeyP') this.postQualityQueued = true;
      });
      const release = () => this.keys.delete(code);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
    });

    const touchInteract = document.getElementById('touch-interact');
    touchInteract?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.interactQueued = true;
    });

    const touchFire = document.getElementById('touch-fire');
    touchFire?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.fireQueued = true;
      this.fireHeld = true;
    });
    const relFire = () => {
      this.fireHeld = false;
    };
    touchFire?.addEventListener('pointerup', relFire);
    touchFire?.addEventListener('pointercancel', relFire);
    touchFire?.addEventListener('pointerleave', relFire);
  }

  public sample(): InputState {
    // Fullscreen UI open: return a neutral frame and drop any presses that
    // were queued just before it opened so nothing fires on close.
    if (this.uiBlocked) {
      this.interactQueued = false;
      this.cameraSwitchQueued = false;
      this.hornQueued = false;
      this.timeToggleQueued = false;
      this.radioQueued = false;
      this.giantToggleQueued = false;
      this.weatherToggleQueued = false;
      this.postQualityQueued = false;
      this.headlightToggleQueued = false;
      this.slapQueued = false;
      this.voiceToggleQueued = false;
      this.speedCheatToggleQueued = false;
      this.resetCarsQueued = false;
      this.fireQueued = false;
      this.fireHeld = false;
      this.adsHeld = false;
      this.battleToggleQueued = false;
      this.sprintToggleQueued = false;
      this.ytToggleQueued = false;
      return {
        forward: false,
        backward: false,
        left: false,
        right: false,
        sprint: false,
        sprintPressed: false,
        crouch: false,
        jump: false,
        interactPressed: false,
        cameraSwitchPressed: false,
        hornPressed: false,
        timeTogglePressed: false,
        radioPressed: false,
        giantTogglePressed: false,
        weatherTogglePressed: false,
        postQualityPressed: false,
        headlightTogglePressed: false,
        slapPressed: false,
        voiceTogglePressed: false,
        speedCheatTogglePressed: false,
        resetCarsPressed: false,
        grenadeHeld: false,
        firePressed: false,
        fireHeld: false,
        adsHeld: false,
        battleTogglePressed: false,
        ytTogglePressed: false,
      };
    }
    const interactPressed = this.interactQueued;
    this.interactQueued = false;
    const cameraSwitchPressed = this.cameraSwitchQueued;
    this.cameraSwitchQueued = false;
    const hornPressed = this.hornQueued;
    this.hornQueued = false;
    const timeTogglePressed = this.timeToggleQueued;
    this.timeToggleQueued = false;
    const radioPressed = this.radioQueued;
    this.radioQueued = false;
    const giantTogglePressed = this.giantToggleQueued;
    this.giantToggleQueued = false;
    const weatherTogglePressed = this.weatherToggleQueued;
    this.weatherToggleQueued = false;
    const postQualityPressed = this.postQualityQueued;
    this.postQualityQueued = false;
    const headlightTogglePressed = this.headlightToggleQueued;
    this.headlightToggleQueued = false;
    const slapPressed = this.slapQueued;
    this.slapQueued = false;
    const voiceTogglePressed = this.voiceToggleQueued;
    this.voiceToggleQueued = false;
    const speedCheatTogglePressed = this.speedCheatToggleQueued;
    this.speedCheatToggleQueued = false;
    const resetCarsPressed = this.resetCarsQueued;
    this.resetCarsQueued = false;
    const firePressed = this.fireQueued;
    this.fireQueued = false;
    const battleTogglePressed = this.battleToggleQueued;
    this.battleToggleQueued = false;
    const ytTogglePressed = this.ytToggleQueued;
    this.ytToggleQueued = false;
    const sprintPressed = this.sprintToggleQueued;
    this.sprintToggleQueued = false;
    const crouchTogglePressed = this.crouchToggleQueued;
    this.crouchToggleQueued = false;
    const weaponSlotPressed = this.weaponSlotQueued;
    this.weaponSlotQueued = undefined;

    return {
      forward: this.keys.has('KeyW') || this.keys.has('ArrowUp'),
      backward: this.keys.has('KeyS') || this.keys.has('ArrowDown'),
      left: this.keys.has('KeyA') || this.keys.has('ArrowLeft'),
      right: this.keys.has('KeyD') || this.keys.has('ArrowRight'),
      sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      sprintPressed,
      crouch: this.keys.has('ControlLeft') || this.keys.has('ControlRight'),
      crouchTogglePressed,
      jump: this.keys.has('Space'),
      interactPressed,
      cameraSwitchPressed,
      hornPressed,
      timeTogglePressed,
      radioPressed,
      giantTogglePressed,
      weatherTogglePressed,
      postQualityPressed,
      headlightTogglePressed,
      slapPressed,
      voiceTogglePressed,
      speedCheatTogglePressed,
      resetCarsPressed,
      grenadeHeld: this.keys.has('KeyX'),
      firePressed,
      fireHeld: this.fireHeld,
      adsHeld: this.adsHeld,
      battleTogglePressed,
      ytTogglePressed,
      weaponSlotPressed,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
  }
}
