import { TOUCH, type WeaponId } from './constants';

export type TouchAction = 'jump' | 'reload' | 'dash' | 'shove' | 'use' | 'pause' | 'upgrade';

export interface TouchHandlers {
  /** Called on any real touch/pen pointerdown on the canvas or touch controls, even when disabled. */
  onTouchActivity(): void;
  /** Joystick vector: x = strafe right (+1), y = forward/up (+1). Zero on release. */
  onMove(x: number, y: number): void;
  /** Raw incremental look deltas in CSS pixels since the last event. */
  onLook(dx: number, dy: number): void;
  onFirePress(): void;
  /** Called after a fire pointer ends; remaining = number of fire fingers still down. */
  onFireRelease(remaining: number): void;
  onAimDown(): void;
  onAimUp(): void;
  onTap(action: TouchAction): void;
  onWeapon(id: WeaponId): void;
  onElementCycle(): void;
  onPowerDown(): void;
  /** Real release (tap or hold end). */
  onPowerUp(): void;
  /** Pointercancel/lostcapture/disable/reset/blur while held: no cast. */
  onPowerCancel(): void;
  onElementMove(): void;
}

const isTouchPointer = (e: PointerEvent): boolean => e.pointerType === 'touch' || e.pointerType === 'pen';
const isWeaponId = (v: string | null): v is WeaponId => v === 'pulse' || v === 'breacher' || v === 'rail' || v === 'wakizashi';
const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

function capture(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* window-level move/up listeners cover the pointer when capture is unavailable */
  }
}

interface TapRecord {
  btn: HTMLElement;
  action: TouchAction | null;
  requireShow: boolean;
  pointerId: number | null;
  onPress: (() => void) | null;
}

interface WeaponSlot {
  id: WeaponId;
  btn: HTMLElement;
  ammoEl: HTMLElement | null;
  ammoKey: string | null;
  reloading: boolean | null;
}

export class TouchControls {
  private readonly canvas: HTMLCanvasElement;
  private readonly handlers: TouchHandlers;
  private enabled = false;

  private readonly stickZone: HTMLElement | null;
  private readonly stick: HTMLElement | null;
  private readonly knob: HTMLElement | null;
  private readonly aimBtn: HTMLElement | null;
  private readonly dashBtn: HTMLElement | null;
  private readonly reloadBtn: HTMLElement | null;
  private readonly useBtn: HTMLElement | null;
  private readonly fireLeft: HTMLElement | null;
  private readonly fireRight: HTMLElement | null;
  private readonly elementBtn: HTMLElement | null;
  private readonly powerBtn: HTMLElement | null;
  private readonly moveBtn: HTMLElement | null;
  private readonly taps: TapRecord[] = [];
  private readonly weaponSlots = new Map<WeaponId, WeaponSlot>();
  private readonly firePointers = new Map<number, HTMLElement>();

  // Pointer ownership. One pointer belongs to at most one control.
  private lookId: number | null = null;
  private lookX = 0;
  private lookY = 0;
  private stickId: number | null = null;
  private stickX = 0;
  private stickY = 0;
  private stickRadius = 0;
  private aimPointerId: number | null = null;
  private aimLatched = false;
  private powerPointerId: number | null = null;
  private melee = false;

  // Latched visuals and DOM write caches.
  private lastKnob = '';
  private activeWeapon: WeaponId | undefined = undefined;
  private lastUse: string | null | undefined = undefined;
  private sprinting = false;
  private lastDash = -1;
  private dashCooling: boolean | null = null;
  private lastReloadCd = -1;
  private reloadingState: boolean | null = null;

  constructor(canvas: HTMLCanvasElement, handlers: TouchHandlers) {
    this.canvas = canvas;
    this.handlers = handlers;

    const byId = (id: string): HTMLElement | null => document.getElementById(id);
    this.stickZone = byId('touch-stick-zone');
    this.stick = byId('touch-stick');
    this.knob = byId('touch-knob');
    this.aimBtn = byId('touch-aim');
    this.dashBtn = byId('touch-dash');
    this.reloadBtn = byId('touch-reload');
    this.useBtn = byId('touch-use');
    this.fireLeft = byId('touch-fire-left');
    this.fireRight = byId('touch-fire-right');
    this.elementBtn = byId('touch-element');
    this.powerBtn = byId('touch-power');
    this.moveBtn = byId('touch-move');

    this.bindLook();
    this.bindStick();
    this.bindFire();
    this.bindAim();
    this.bindTaps();
    this.bindPower();
    this.bindWeapons();
    this.bindWindow();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.reset();
  }

  reset(): void {
    this.lookId = null;
    this.lookX = 0;
    this.lookY = 0;

    this.endStick(false);

    const hadFire = this.firePointers.size > 0;
    if (hadFire) this.firePointers.clear();
    this.refreshFire();

    for (const tap of this.taps) {
      tap.pointerId = null;
      tap.btn.classList.remove('active');
    }

    const hadAim = this.aimPointerId !== null;
    this.aimPointerId = null;
    this.aimLatched = false;
    this.refreshAimClass();

    const hadPower = this.powerPointerId !== null;
    if (hadPower) {
      this.powerPointerId = null;
      this.powerBtn?.classList.remove('active');
    }

    this.setSprintActive(false);

    this.handlers.onMove(0, 0);
    if (hadAim) this.handlers.onAimUp();
    if (hadFire) this.handlers.onFireRelease(0);
    if (hadPower) this.handlers.onPowerCancel();
  }

  setAimActive(active: boolean): void {
    this.aimLatched = active;
    this.refreshAimClass();
  }

  setSprintActive(active: boolean): void {
    if (active === this.sprinting) return;
    this.sprinting = active;
    this.stick?.classList.toggle('sprinting', active);
  }

  setWeaponActive(id: WeaponId): void {
    if (this.activeWeapon === id) return;
    this.activeWeapon = id;
    this.weaponSlots.forEach((slot, slotId) => {
      const active = slotId === id;
      slot.btn.classList.toggle('active', active);
      slot.btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  /** Visually disable aim and reload while the wakizashi is equipped. */
  setMelee(melee: boolean): void {
    if (this.melee === melee) return;
    this.melee = melee;
    this.aimBtn?.classList.toggle('disabled', melee);
    this.reloadBtn?.classList.toggle('disabled', melee);
    this.aimBtn?.setAttribute('aria-disabled', melee ? 'true' : 'false');
    this.reloadBtn?.setAttribute('aria-disabled', melee ? 'true' : 'false');
  }

  setWeaponAmmo(id: WeaponId, ammo: number, mag: number, reloading: boolean): void {
    const slot = this.weaponSlots.get(id);
    if (!slot) return;
    const key = reloading ? 'RLD' : ammo < 0 ? '∞' : `${ammo}/${mag}`;
    if (slot.ammoKey !== key) {
      slot.ammoKey = key;
      if (slot.ammoEl) slot.ammoEl.textContent = key;
    }
    if (slot.reloading !== reloading) {
      slot.reloading = reloading;
      slot.btn.classList.toggle('reloading', reloading);
    }
  }

  setUse(label: string | null): void {
    if (label === this.lastUse) return;
    this.lastUse = label;
    const btn = this.useBtn;
    if (!btn) return;
    if (label === null) {
      btn.classList.remove('show');
      btn.setAttribute('aria-hidden', 'true');
    } else {
      btn.textContent = label;
      btn.classList.add('show');
      btn.setAttribute('aria-hidden', 'false');
    }
  }

  setCooldowns(dash01: number, reloading: boolean, reload01: number): void {
    const dash = clamp01(dash01);
    if (dash !== this.lastDash) {
      this.lastDash = dash;
      this.dashBtn?.style.setProperty('--cd', String(dash));
    }
    const cooling = dash < 0.99;
    if (cooling !== this.dashCooling) {
      this.dashCooling = cooling;
      this.dashBtn?.classList.toggle('cooling', cooling);
    }
    const reloadCd = reloading ? clamp01(reload01) : 1;
    if (reloadCd !== this.lastReloadCd) {
      this.lastReloadCd = reloadCd;
      this.reloadBtn?.style.setProperty('--cd', String(reloadCd));
    }
    if (reloading !== this.reloadingState) {
      this.reloadingState = reloading;
      this.reloadBtn?.classList.toggle('reloading', reloading);
    }
  }

  private bindLook(): void {
    this.canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (!isTouchPointer(e)) return;
        this.handlers.onTouchActivity();
        if (!this.enabled) return;
        if (this.lookId !== null) return;
        e.preventDefault();
        this.lookId = e.pointerId;
        this.lookX = e.clientX;
        this.lookY = e.clientY;
        capture(this.canvas, e.pointerId);
      },
      { passive: false },
    );
  }

  private bindStick(): void {
    const onDown = (e: PointerEvent): void => {
      if (!isTouchPointer(e)) return;
      // #touch-stick may sit inside #touch-stick-zone; handle the press once.
      if (this.stick && e.currentTarget === this.stick) e.stopPropagation();
      this.handlers.onTouchActivity();
      if (!this.enabled) return;
      e.stopPropagation();
      const target = e.target;
      if (target instanceof Element && target.closest('button')) return;
      if (this.stickId !== null || !this.stick) return;
      e.preventDefault();
      // Read geometry once at pointerdown; pointermove only uses these cached values.
      const rect = this.stick.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : 126;
      this.stickId = e.pointerId;
      this.stickX = e.clientX;
      this.stickY = e.clientY;
      this.stickRadius = Math.max(1, width * 0.34);
      this.stick.classList.add('active');
      this.stick.style.left = `${e.clientX}px`;
      this.stick.style.top = `${e.clientY}px`;
      if (this.knob) {
        this.knob.style.transform = '';
        this.lastKnob = '';
      }
      capture(e.currentTarget as Element | null, e.pointerId);
    };
    this.stickZone?.addEventListener('pointerdown', onDown, { passive: false });
    if (this.stick && this.stick !== this.stickZone) {
      this.stick.addEventListener('pointerdown', onDown, { passive: false });
    }
  }

  private bindFire(): void {
    const bind = (btn: HTMLElement | null): void => {
      if (!btn) return;
      btn.addEventListener(
        'pointerdown',
        (e) => {
          if (!isTouchPointer(e)) return;
          this.handlers.onTouchActivity();
          if (!this.enabled) return;
          e.preventDefault();
          e.stopPropagation();
          if (this.firePointers.has(e.pointerId)) return;
          capture(btn, e.pointerId);
          this.firePointers.set(e.pointerId, btn);
          this.refreshFire();
          this.handlers.onFirePress();
        },
        { passive: false },
      );
    };
    bind(this.fireLeft);
    bind(this.fireRight);
  }

  private refreshFire(): void {
    let left = false;
    let right = false;
    for (const btn of this.firePointers.values()) {
      if (btn === this.fireLeft) left = true;
      else if (btn === this.fireRight) right = true;
    }
    this.fireLeft?.classList.toggle('active', left);
    this.fireRight?.classList.toggle('active', right);
  }

  private bindAim(): void {
    const btn = this.aimBtn;
    if (!btn) return;
    btn.addEventListener(
      'pointerdown',
      (e) => {
        if (!isTouchPointer(e)) return;
        this.handlers.onTouchActivity();
        if (!this.enabled || this.melee) return;
        e.preventDefault();
        e.stopPropagation();
        if (this.aimPointerId !== null) return;
        capture(btn, e.pointerId);
        this.aimPointerId = e.pointerId;
        this.refreshAimClass();
        this.handlers.onAimDown();
      },
      { passive: false },
    );
  }

  private refreshAimClass(): void {
    this.aimBtn?.classList.toggle('active', this.aimPointerId !== null || this.aimLatched);
  }

  private bindTaps(): void {
    const add = (
      btn: HTMLElement | null,
      action: TouchAction | null,
      requireShow: boolean,
      onPress: (() => void) | null = null,
    ): void => {
      if (!btn) return;
      const tap: TapRecord = { btn, action, requireShow, pointerId: null, onPress };
      this.taps.push(tap);
      btn.addEventListener(
        'pointerdown',
        (e) => {
          if (!isTouchPointer(e)) return;
          this.handlers.onTouchActivity();
          if (!this.enabled || (this.melee && action === 'reload')) return;
          if (requireShow && !btn.classList.contains('show')) return;
          e.preventDefault();
          e.stopPropagation();
          if (tap.pointerId !== null) return;
          capture(btn, e.pointerId);
          tap.pointerId = e.pointerId;
          btn.classList.add('active');
          if (action) this.handlers.onTap(action);
          else tap.onPress?.();
        },
        { passive: false },
      );
    };
    const byId = (id: string): HTMLElement | null => document.getElementById(id);
    add(byId('touch-jump'), 'jump', false);
    add(byId('touch-reload'), 'reload', false);
    add(byId('touch-dash'), 'dash', false);
    add(byId('touch-shove'), 'shove', false);
    add(this.useBtn, 'use', true);
    add(byId('touch-pause'), 'pause', false);
    add(byId('upgrade-chip'), 'upgrade', true);
    add(this.elementBtn, null, false, () => this.handlers.onElementCycle());
    add(this.moveBtn, null, false, () => this.handlers.onElementMove());
  }

  private bindPower(): void {
    const btn = this.powerBtn;
    if (!btn) return;
    btn.addEventListener(
      'pointerdown',
      (e) => {
        if (!isTouchPointer(e)) return;
        this.handlers.onTouchActivity();
        if (!this.enabled) return;
        e.preventDefault();
        e.stopPropagation();
        if (this.powerPointerId !== null) return;
        capture(btn, e.pointerId);
        this.powerPointerId = e.pointerId;
        btn.classList.add('active');
        this.handlers.onPowerDown();
      },
      { passive: false },
    );
  }

  private bindWeapons(): void {
    document.querySelectorAll<HTMLElement>('.touch-weapon[data-weapon]').forEach((btn) => {
      const id = btn.getAttribute('data-weapon');
      if (!isWeaponId(id) || this.weaponSlots.has(id)) return;
      const slot: WeaponSlot = {
        id,
        btn,
        ammoEl: btn.querySelector<HTMLElement>('.tw-ammo'),
        ammoKey: null,
        reloading: null,
      };
      this.weaponSlots.set(id, slot);
      btn.addEventListener(
        'pointerdown',
        (e) => {
          if (!isTouchPointer(e)) return;
          this.handlers.onTouchActivity();
          if (!this.enabled) return;
          e.preventDefault();
          e.stopPropagation();
          this.handlers.onWeapon(id);
        },
        { passive: false },
      );
    });
  }

  private bindWindow(): void {
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId === this.lookId) {
          e.preventDefault();
          const dx = e.clientX - this.lookX;
          const dy = e.clientY - this.lookY;
          this.lookX = e.clientX;
          this.lookY = e.clientY;
          if (dx !== 0 || dy !== 0) this.handlers.onLook(dx, dy);
        } else if (e.pointerId === this.stickId) {
          e.preventDefault();
          this.moveStick(e);
        }
      },
      { passive: false },
    );
    const up = (e: PointerEvent): void => this.releasePointer(e.pointerId, false);
    const cancel = (e: PointerEvent): void => this.releasePointer(e.pointerId, true);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('lostpointercapture', cancel);
    window.addEventListener('blur', () => this.reset());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.reset();
    });
  }

  private moveStick(e: PointerEvent): void {
    const dx = e.clientX - this.stickX;
    const dy = e.clientY - this.stickY;
    const radius = Math.max(1, this.stickRadius);
    const len = Math.hypot(dx, dy);
    let kx = dx;
    let ky = dy;
    if (len > radius) {
      kx = (dx / len) * radius;
      ky = (dy / len) * radius;
    }
    if (this.knob) {
      const transform = `translate(${kx}px, ${ky}px)`;
      if (transform !== this.lastKnob) {
        this.lastKnob = transform;
        this.knob.style.transform = transform;
      }
    }
    const norm = Math.min(1, len / radius);
    let nx = 0;
    let ny = 0;
    if (norm > TOUCH.DEADZONE) {
      const mag = (norm - TOUCH.DEADZONE) / (1 - TOUCH.DEADZONE);
      nx = (dx / len) * mag;
      ny = (dy / len) * mag;
    }
    this.handlers.onMove(nx, -ny);
  }

  private endStick(emit: boolean): void {
    if (this.stickId === null) return;
    this.stickId = null;
    this.stickRadius = 0;
    this.stick?.classList.remove('active');
    if (this.stick) {
      this.stick.style.left = '';
      this.stick.style.top = '';
    }
    if (this.knob) {
      this.knob.style.transform = '';
      this.lastKnob = '';
    }
    if (emit) this.handlers.onMove(0, 0);
  }

  private releasePointer(id: number, cancelled: boolean): void {
    if (this.lookId === id) this.lookId = null;
    if (this.stickId === id) this.endStick(true);
    if (this.firePointers.has(id)) {
      this.firePointers.delete(id);
      this.refreshFire();
      this.handlers.onFireRelease(this.firePointers.size);
    }
    for (const tap of this.taps) {
      if (tap.pointerId === id) {
        tap.pointerId = null;
        tap.btn.classList.remove('active');
      }
    }
    if (this.aimPointerId === id) {
      this.aimPointerId = null;
      this.refreshAimClass();
      this.handlers.onAimUp();
    }
    if (this.powerPointerId === id) {
      this.powerPointerId = null;
      this.powerBtn?.classList.remove('active');
      if (cancelled) this.handlers.onPowerCancel();
      else this.handlers.onPowerUp();
    }
  }
}
