import * as THREE from 'three';
import { AnimePass } from './anime';
import { AudioEngine } from './audio';
import { BUILDINGS, raycastCity, resolveCircle, spawnPointAround } from './city';
import { terrainHeight } from './terrain';
import {
  ARENA,
  BEST_CAMPAIGN_KEY,
  BEST_ENDLESS_KEY,
  BEST_KEY,
  COMBO_WINDOW,
  DASH,
  DISTRICTS,
  FOV_KEY,
  getWave,
  INVERT_KEY,
  MAX_COMBO,
  MUSIC_KEY,
  OVERDRIVE,
  PLAYER,
  PROGRESS_KEY,
  QUALITY,
  QUALITY_KEY,
  SCORE,
  SENS_KEY,
  SFX_KEY,
  SHAKE_KEY,
  WAVES,
  WEAPON,
  WEAPON_ORDER,
  WEAPONS,
  WORLD,
  type BeaconState,
  type DistrictDef,
  type QualityName,
  type QualitySettings,
  type WeaponId,
} from './constants';
import { Effects } from './effects';
import { EnemyManager, type Enemy, type EnemyKind } from './enemies';
import { PICKUP_HEAL, PICKUP_LIFETIME, Pickups, type PickupKind } from './pickups';
import { createGlowTexture } from './textures';
import { clamp, damp, formatScore, formatTime, lerp, rand, randBell } from './utils';
import { Weapon } from './weapon';
import { createWorld, type World } from './world';

type GameState = 'menu' | 'playing' | 'paused' | 'over' | 'draft';

type UpgradeId = 'damage' | 'fireRate' | 'reload' | 'speed' | 'dashCd' | 'maxHp' | 'magnet' | 'combo';

interface UpgradeDef {
  id: UpgradeId;
  label: string;
  desc: string;
}

const UPGRADES: UpgradeDef[] = [
  { id: 'damage', label: 'INK EDGE +15%', desc: 'All weapon damage rises.' },
  { id: 'fireRate', label: 'SWIFT BRUSH +12%', desc: 'Weapons cycle faster.' },
  { id: 'reload', label: 'STEADY HANDS -20%', desc: 'Reloads and redraws finish faster.' },
  { id: 'speed', label: 'WIND STRIDE +8%', desc: 'Move and sprint faster.' },
  { id: 'dashCd', label: 'KITE STEP -30%', desc: 'Dash recovers sooner.' },
  { id: 'maxHp', label: 'VITALITY +25', desc: 'Maximum life rises; heal 25 now.' },
  { id: 'magnet', label: 'CHARM CALL 2x', desc: 'Charm pickup radius doubled.' },
  { id: 'combo', label: 'LONG CHAIN +2s', desc: 'Kill chains stay alive longer.' },
];
const UPGRADE_MAP: Record<UpgradeId, UpgradeDef> = Object.fromEntries(UPGRADES.map((u) => [u.id, u])) as Record<UpgradeId, UpgradeDef>;

const pad2 = (n: number): string => Math.max(0, Math.floor(n)).toString().padStart(2, '0');
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

interface HudCache {
  hp: number;
  regen: number;
  ammo: number;
  ammoKey: string;
  weapon: string;
  reload: number;
  score: number;
  combo: number;
  wave: number;
  enemies: number;
  boss: string;
  bossHp: string;
  fps: number;
  quality: string;
  dmg: number;
  ads: number;
  gap: number;
  hitT: number;
  reloading: boolean;
  comboOn: boolean;
  comboHot: boolean;
  notice: string;
  dash: number;
  buff: string;
}

/**
 * Neon Breach core: renderer, post-processing, player controller, wave logic and UI wiring.
 */
export class Game {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly anime: AnimePass;
  private readonly world: World;
  private readonly effects: Effects;
  private readonly arsenal: Record<WeaponId, Weapon>;
  private activeWeapon: WeaponId = 'pulse';
  private readonly enemies: EnemyManager;
  private readonly pickups: Pickups;
  private readonly audio = new AudioEngine();
  private readonly glowTex: THREE.Texture;

  private readonly el;

  // settings / perf
  private quality: QualitySettings = QUALITY.high;
  private dprScale = 1;
  private width = 1280;
  private height = 720;
  private bufferW = 1280;
  private bufferH = 720;
  private perfAccum = 0;
  private perfFrames = 0;
  private perfCool = 0;
  private fpsEma = 60;
  private fpsTimer = 0;
  private fpsShown = 60;

  // run state
  private state: GameState = 'menu';
  private elapsed = 0;
  private camGroundY = 0;
  private runTime = 0;
  private lastTime = 0;
  private freeMouse = false;
  private endT = 0;
  private endless = false;

  // player
  private readonly player = {
    pos: new THREE.Vector3(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z),
    vel: new THREE.Vector3(),
    yaw: WORLD.SPAWN_YAW as number,
    pitch: 0,
    onGround: true,
    hp: PLAYER.MAX_HP as number,
    lastHurt: -99,
    bobT: 0,
    stepT: 0,
  };
  private readonly keys = new Set<string>();
  private touchMode = false;
  private touchStickId: number | null = null;
  private touchLookId: number | null = null;
  private touchLookX = 0;
  private touchLookY = 0;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private firing = false;
  private aiming = false;
  private sprinting = false;
  private jumpBuffer = 0;
  private playerSpeed = 0;
  private sens = 1;
  private fovSetting: number = WEAPON.HIP_FOV;
  private invertY = false;
  private shakeEnabled = true;
  private recoilPitch = 0;
  private recoilYaw = 0;
  private shakeAmt = 0;
  private meleeCd = 0;
  private maxHp: number = PLAYER.MAX_HP;
  private upgrades = {
    damage: 1,
    fireRate: 1,
    reload: 1,
    speed: 1,
    dashCd: 1,
    maxHpBonus: 0,
    magnet: 1,
    comboWindow: 0,
  };
  private draftChoices: UpgradeId[] = [];
  private upgradeCharges = 0;
  private landDip = 0;
  private dmgFlash = 0;
  private dread = 0.15;
  private heartT = 0;
  private scopeShown = false;
  private sprintFovT = 0;
  private fireBuffer = 0;
  private dashCd = 0;
  private dashT = 0;
  private dashDirX = 0;
  private dashDirZ = 0;
  private invulnT = 0;
  private dashKick = 0;
  private overdriveT = 0;
  private slowT = 0;
  private multiCount = 0;
  private multiT = 0;

  // waves / stats
  private stats = { score: 0, kills: 0, critKills: 0, shots: 0, hits: 0, bestCombo: 1, damageTaken: 0, time: 0 };
  private bestCampaign = 0;
  private bestEndless = 0;
  private savedProgress: number[] = [];
  private waveIndex = -1;
  private waveActive = false;
  private waveTotal = 0;
  private hordeTriggered = false;
  private toSpawn: EnemyKind[] = [];
  private spawnTimer = 0;
  private intermission = 0;
  private supplyTimer = 35;
  private supplyLife = 0;
  private supplyAge = 0;
  private supplyX = 0;
  private supplyZ = 0;
  private readonly supplyPillar: THREE.Sprite;
  private readonly supplyPillarMat: THREE.SpriteMaterial;
  private pendingVictory = false;
  private districtStates: BeaconState[] = ['available', 'available', 'available', 'available', 'locked'];
  private activeDistrict = -1;
  private pendingReopen = -1;
  private endlessWave = 0;
  private roamTimer = 3;
  private interactTarget = -1;
  private interactKey = '';
  private objectiveKey = '';
  private waypointKey = '';
  private mapTimer = 0;
  private readonly mapCtx: CanvasRenderingContext2D;
  private combo = 0;
  private comboT = 0;
  private bannerT = 0;
  private noticeT = 0;
  private hitT = 0;

  // scratch
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpBase = new THREE.Vector3();
  private readonly tmpEnd = new THREE.Vector3();
  private readonly tmpMuzzle = new THREE.Vector3();
  private readonly menuAnchor = new THREE.Vector3(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z);
  // Flat woodblock pigments: teal (utility), gold (crits / breacher), vermilion (pulse tracer).
  private readonly colCyan = new THREE.Color(0x2f8585);
  private readonly colAmber = new THREE.Color(0xc8963e);
  private readonly colTracer = new THREE.Color(0xc8402a);
  private readonly colRail = new THREE.Color(0x2f8585);
  private readonly pierceSet = new Set<Enemy>();
  private hudCache: HudCache;

  private get weapon(): Weapon {
    return this.arsenal[this.activeWeapon];
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.touchMode = this.detectTouch();
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(48, this.width / this.height, 0.06, 900);
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(7.4, 3.5, 17.6);
    this.scene.add(this.camera);
    this.anime = new AnimePass(this.renderer);

    this.glowTex = createGlowTexture();

    this.world = createWorld(this.scene, this.renderer);
    this.effects = new Effects(this.scene, this.glowTex);
    this.arsenal = {
      pulse: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.pulse),
      breacher: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.breacher),
      rail: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.rail),
    };
    for (const id of WEAPON_ORDER) this.arsenal[id].group.visible = false;
    this.pickups = new Pickups(this.scene, this.glowTex);
    this.supplyPillarMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(0xc8963e), // gold paper ribbon
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.supplyPillar = new THREE.Sprite(this.supplyPillarMat);
    this.supplyPillar.scale.set(2.6, 22, 1);
    this.supplyPillar.visible = false;
    this.scene.add(this.supplyPillar);
    this.enemies = new EnemyManager(this.scene, this.effects, this.audio, this.glowTex, {
      hurtPlayer: (amount, from) => this.hurtPlayer(amount, from),
      onKilled: (e, crit) => this.onEnemyKilled(e, crit),
      shake: (amount) => {
        this.shakeAmt = Math.min(1.2, this.shakeAmt + amount);
      },
    });

    // ---- DOM references
    const pips: HTMLElement[] = [];
    const ammoPips = $('ammo-pips');
    const maxMag = Math.max(...WEAPON_ORDER.map((id) => WEAPONS[id].mag));
    for (let i = 0; i < maxMag; i++) {
      const span = document.createElement('span');
      span.className = 'pip';
      ammoPips.appendChild(span);
      pips.push(span);
    }

    this.el = {
      body: document.body,
      menu: $('menu'),
      pause: $('pause'),
      end: $('end'),
      boot: $('boot'),
      hud: $('hud'),
      waveBanner: $('wave-banner'),
      waveKicker: $('wave-kicker'),
      waveTitle: $('wave-title'),
      waveSub: $('wave-sub'),
      notice: $('notice'),
      crosshair: $('crosshair'),
      killFeed: $('kill-feed'),
      healthValue: $('health-value'),
      healthFill: $('health-fill'),
      healthStatus: $('health-status'),
      regenFill: $('regen-fill'),
      ammoCurrent: $('ammo-current'),
      ammoPips,
      ammoState: $('ammo-state'),
      reloadFill: $('reload-fill'),
      bossBar: $('boss-bar'),
      bossFill: $('boss-fill'),
      bossHp: $('boss-hp'),
      bossName: $('boss-name'),
      enemyCount: $('enemy-count'),
      waveNum: $('wave-num'),
      waveWord: $('wave-word'),
      waveTotal: $('wave-total'),
      minimap: $<HTMLCanvasElement>('minimap'),
      objectiveKicker: $('objective-kicker'),
      objectiveName: $('objective-name'),
      objectiveDist: $('objective-dist'),
      objectiveSub: $('objective-sub'),
      waypoint: $('waypoint'),
      waypointName: $('waypoint-name'),
      waypointDist: $('waypoint-dist'),
      interact: $('interact'),
      interactName: $('interact-name'),
      weaponName: $('weapon-name'),
      weaponMode: $('weapon-mode'),
      ammoMax: $('ammo-max'),
      dashFill: $('dash-fill'),
      buffOverdrive: $('buff-overdrive'),
      buffTimer: $('buff-timer'),
      upgradeChip: $('upgrade-chip'),
      btnUpgrade: $('btn-upgrade'),
      score: $('score'),
      combo: $('combo'),
      fps: $('fps'),
      qualityTag: $('quality-tag'),
      damageVignette: $('damage-vignette'),
      hitDir: $('hit-dir'),
      scopeOverlay: $('scope-overlay'),
      menuBest: $('menu-best'),
      draft: $('draft'),
      draftChoices: $('draft-choices'),
      endModal: document.querySelector('.end-modal') as HTMLElement,
      endKicker: $('end-kicker'),
      endTitle: $('end-title'),
      endSub: $('end-sub'),
      endScore: $('end-score'),
      endBest: $('end-best'),
      endKills: $('end-kills'),
      endCrits: $('end-crits'),
      endAccuracy: $('end-accuracy'),
      endCombo: $('end-combo'),
      endTime: $('end-time'),
      endDamage: $('end-damage'),
      vitals: document.querySelector('.vitals') as HTMLElement,
      ammoPanel: document.querySelector('.ammo') as HTMLElement,
      sensRange: $<HTMLInputElement>('sens-range'),
      sensValue: $('sens-value'),
      fovRange: $<HTMLInputElement>('fov-range'),
      fovValue: $('fov-value'),
      musicRange: $<HTMLInputElement>('music-range'),
      musicValue: $('music-value'),
      sfxRange: $<HTMLInputElement>('sfx-range'),
      sfxValue: $('sfx-value'),
      invertY: $<HTMLInputElement>('invert-y'),
      invertYValue: $('invert-y-value'),
      shakeToggle: $<HTMLInputElement>('shake-toggle'),
      shakeValue: $('shake-value'),
      btnStart: $('btn-start'),
      btnContinue: $('btn-continue'),
      btnResume: $('btn-resume'),
      btnRestartPause: $('btn-restart-pause'),
      btnQuit: $('btn-quit'),
      btnAgain: $('btn-again'),
      btnToTitle: $('btn-to-title'),
      btnEndless: $('btn-endless'),
      btnEndlessEnd: $('btn-endless-end'),
      menuQuality: $('menu-quality'),
      pauseQuality: $('pause-quality'),
      touchUi: $('touch-ui'),
      touchStick: $('touch-stick'),
      touchKnob: $('touch-knob'),
      touchFire: $('touch-fire'),
      touchAim: $('touch-aim'),
      touchDash: $('touch-dash'),
      touchJump: $('touch-jump'),
      touchReload: $('touch-reload'),
      touchShove: $('touch-shove'),
      touchSwap: $('touch-swap'),
      touchUse: $('touch-use'),
      touchPause: $('touch-pause'),
      pips,
    };
    this.mapCtx = this.el.minimap.getContext('2d')!;

    this.hudCache = {
      hp: -1,
      regen: -1,
      ammo: -1,
      ammoKey: '',
      weapon: '',
      reload: -1,
      score: -1,
      combo: -1,
      wave: -1,
      enemies: -1,
      boss: '',
      bossHp: '',
      fps: -1,
      quality: '',
      dmg: -1,
      ads: -1,
      gap: -1,
      hitT: 0,
      reloading: false,
      comboOn: false,
      comboHot: false,
      notice: '',
      dash: -1,
      buff: '',
    };

    // ---- persisted settings
    try {
      this.bestCampaign = Number(localStorage.getItem(BEST_CAMPAIGN_KEY)) || 0;
      this.bestEndless = Number(localStorage.getItem(BEST_ENDLESS_KEY)) || 0;
      const legacyBest = Number(localStorage.getItem(BEST_KEY)) || 0;
      if (legacyBest > this.bestCampaign) {
        this.bestCampaign = legacyBest;
        localStorage.setItem(BEST_CAMPAIGN_KEY, String(this.bestCampaign));
      }
      localStorage.removeItem(BEST_KEY);

      const q = localStorage.getItem(QUALITY_KEY) as QualityName | null;
      if (q && QUALITY[q]) this.quality = QUALITY[q];
      else if (this.touchMode) this.quality = QUALITY.turbo;
      const s = Number(localStorage.getItem(SENS_KEY));
      if (Number.isFinite(s) && s >= 0.3 && s <= 2.5) this.sens = s;
      const rawMusic = localStorage.getItem(MUSIC_KEY);
      const music = rawMusic === null ? NaN : Number(rawMusic);
      if (Number.isFinite(music) && music >= 0 && music <= 100) this.audio.setMusicVolume(music / 100);
      const rawSfx = localStorage.getItem(SFX_KEY);
      const sfx = rawSfx === null ? NaN : Number(rawSfx);
      if (Number.isFinite(sfx) && sfx >= 0 && sfx <= 100) this.audio.setSfxVolume(sfx / 100);
      const rawFov = localStorage.getItem(FOV_KEY);
      const fov = rawFov === null ? NaN : Number(rawFov);
      if (Number.isFinite(fov) && fov >= 70 && fov <= 100) this.fovSetting = fov;
      const inv = localStorage.getItem(INVERT_KEY);
      if (inv !== null) this.invertY = inv === '1';
      const shk = localStorage.getItem(SHAKE_KEY);
      if (shk !== null) this.shakeEnabled = shk !== '0';
      const rawProgress = localStorage.getItem(PROGRESS_KEY);
      if (rawProgress) {
        const parsed = JSON.parse(rawProgress) as unknown;
        if (Array.isArray(parsed)) {
          this.savedProgress = parsed.filter((n): n is number => typeof n === 'number' && n >= 0 && n < 4);
        }
      }
    } catch {
      /* storage unavailable — defaults are fine */
    }

    this.el.menuBest.textContent = formatScore(Math.max(this.bestCampaign, this.bestEndless));
    if (this.touchMode) this.enableTouchMode();
    this.setupSettingsUi();
    this.bindInput();
    this.updateContinueButton();
    this.applyQuality(this.quality.name, false);
    this.onResize();
  }

  async init(): Promise<void> {
    try {
      await Promise.all([
        document.fonts.load('700 100px Rajdhani'),
        document.fonts.load('600 40px Rajdhani'),
        document.fonts.load('400 30px "Share Tech Mono"'),
      ]);
      await document.fonts.ready;
    } catch {
      /* fonts are optional for the world dressing */
    }
    this.el.boot.classList.add('done');
    this.lastTime = performance.now();
    this.updateMenuCamera(0.016);
    const loop = (now: number) => {
      const raw = (now - this.lastTime) / 1000;
      this.lastTime = now;
      this.frame(raw);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ================================================================== settings

  private setupSettingsUi(): void {
    const el = this.el;
    const readPercent = (key: string, fallback: number): number => {
      try {
        const raw = localStorage.getItem(key);
        const v = raw === null ? NaN : Number(raw);
        return Number.isFinite(v) && v >= 0 && v <= 100 ? v : fallback;
      } catch {
        return fallback;
      }
    };
    const music = readPercent(MUSIC_KEY, 50);
    const sfx = readPercent(SFX_KEY, 90);

    el.sensRange.value = String(this.sens);
    el.sensValue.textContent = this.sens.toFixed(2);
    el.sensRange.style.setProperty('--p', `${((this.sens - 0.3) / (2.5 - 0.3)) * 100}%`);

    el.fovRange.value = String(this.fovSetting);
    el.fovValue.textContent = String(Math.round(this.fovSetting));
    el.fovRange.style.setProperty('--p', `${((this.fovSetting - 70) / 30) * 100}%`);

    el.musicRange.value = String(music);
    el.musicValue.textContent = String(Math.round(music));
    el.musicRange.style.setProperty('--p', `${music}%`);
    el.sfxRange.value = String(sfx);
    el.sfxValue.textContent = String(Math.round(sfx));
    el.sfxRange.style.setProperty('--p', `${sfx}%`);

    el.invertY.checked = this.invertY;
    el.invertYValue.textContent = this.invertY ? 'ON' : 'OFF';
    el.shakeToggle.checked = this.shakeEnabled;
    el.shakeValue.textContent = this.shakeEnabled ? 'ON' : 'OFF';

    el.sensRange.addEventListener('input', () => {
      this.sens = clamp(parseFloat(el.sensRange.value) || 1, 0.3, 2.5);
      el.sensValue.textContent = this.sens.toFixed(2);
      el.sensRange.style.setProperty('--p', `${((this.sens - 0.3) / (2.5 - 0.3)) * 100}%`);
      try {
        localStorage.setItem(SENS_KEY, String(this.sens));
      } catch {
        /* ignore */
      }
    });
    el.fovRange.addEventListener('input', () => {
      this.fovSetting = clamp(parseFloat(el.fovRange.value) || WEAPON.HIP_FOV, 70, 100);
      el.fovValue.textContent = String(Math.round(this.fovSetting));
      el.fovRange.style.setProperty('--p', `${((this.fovSetting - 70) / 30) * 100}%`);
      try {
        localStorage.setItem(FOV_KEY, String(this.fovSetting));
      } catch {
        /* ignore */
      }
    });
    el.musicRange.addEventListener('input', () => {
      const v = clamp(parseFloat(el.musicRange.value) || 0, 0, 100);
      el.musicValue.textContent = String(Math.round(v));
      el.musicRange.style.setProperty('--p', `${v}%`);
      this.audio.unlock();
      this.audio.setMusicVolume(v / 100);
      try {
        localStorage.setItem(MUSIC_KEY, String(v));
      } catch {
        /* ignore */
      }
    });
    el.sfxRange.addEventListener('input', () => {
      const v = clamp(parseFloat(el.sfxRange.value) || 0, 0, 100);
      el.sfxValue.textContent = String(Math.round(v));
      el.sfxRange.style.setProperty('--p', `${v}%`);
      this.audio.unlock();
      this.audio.setSfxVolume(v / 100);
      try {
        localStorage.setItem(SFX_KEY, String(v));
      } catch {
        /* ignore */
      }
    });
    el.invertY.addEventListener('change', () => {
      this.invertY = el.invertY.checked;
      el.invertYValue.textContent = this.invertY ? 'ON' : 'OFF';
      try {
        localStorage.setItem(INVERT_KEY, this.invertY ? '1' : '0');
      } catch {
        /* ignore */
      }
    });
    el.shakeToggle.addEventListener('change', () => {
      this.shakeEnabled = el.shakeToggle.checked;
      el.shakeValue.textContent = this.shakeEnabled ? 'ON' : 'OFF';
      if (!this.shakeEnabled) this.shakeAmt = 0;
      try {
        localStorage.setItem(SHAKE_KEY, this.shakeEnabled ? '1' : '0');
      } catch {
        /* ignore */
      }
    });

    const onQualityClick = (ev: Event) => {
      const btn = (ev.target as HTMLElement).closest('button[data-quality]') as HTMLButtonElement | null;
      if (!btn) return;
      const name = btn.dataset.quality as QualityName | undefined;
      if (!name || !QUALITY[name]) return;
      this.audio.unlock();
      this.audio.uiClick();
      this.applyQuality(name, true);
    };
    el.menuQuality.addEventListener('click', onQualityClick);
    el.pauseQuality.addEventListener('click', onQualityClick);
  }

  applyQuality(name: QualityName, persist: boolean): void {
    const q = QUALITY[name];
    this.quality = q;
    this.world.setQuality(q);
    this.anime.setQuality(q);
    this.effects.particleScale = q.particleScale;
    this.dprScale = 1;
    this.perfAccum = 0;
    this.perfFrames = 0;
    this.perfCool = 0;
    this.applyDpr();
    this.el.qualityTag.textContent = q.label;
    this.el.menuQuality.querySelectorAll('button').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.quality === name));
    this.el.pauseQuality.querySelectorAll('button').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.quality === name));
    if (persist) {
      try {
        localStorage.setItem(QUALITY_KEY, name);
      } catch {
        /* ignore */
      }
    }
  }

  private currentDpr(): number {
    const device = window.devicePixelRatio || 1;
    return Math.max(0.55, Math.min(this.quality.dprCap, device * this.dprScale));
  }

  private applyDpr(): void {
    const dpr = this.currentDpr();
    this.bufferW = Math.max(2, Math.floor(this.width * dpr));
    this.bufferH = Math.max(2, Math.floor(this.height * dpr));
    if (Math.abs(dpr - this.renderer.getPixelRatio()) >= 0.001) {
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(this.width, this.height, false);
    }
    this.effects.setViewport(this.bufferH, this.camera.fov);
    this.anime.setSize(this.bufferW, this.bufferH);
  }

  private onResize(): void {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);
    this.applyDpr();
  }

  // ================================================================== input

  private detectTouch(): boolean {
    try {
      const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const noHover = typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;
      return coarse || (navigator.maxTouchPoints > 0 && noHover);
    } catch {
      return false;
    }
  }

  private enableTouchMode(): void {
    this.touchMode = true;
    document.body.classList.add('touch');
    const note = document.querySelector('.lock-note div');
    if (note) note.textContent = 'TOUCH CONTROLS // LEFT STICK MOVE · RIGHT SWIPE LOOK';
  }

  private resetTouchInput(): void {
    this.touchStickId = null;
    this.touchLookId = null;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    if (this.el?.touchKnob) this.el.touchKnob.style.transform = '';
    if (this.el?.touchUi) {
      this.el.touchUi.querySelectorAll('.touch-btn.active').forEach((b) => b.classList.remove('active'));
    }
  }

  private applyLookDelta(mx: number, my: number, scale = 1): void {
    const zoom = lerp(1, 0.6, this.weapon.adsAmount);
    const k = WEAPON.BASE_SENS * this.sens * zoom * scale;
    this.player.yaw -= mx * k;
    const pitchSign = this.invertY ? -1 : 1;
    this.player.pitch = clamp(this.player.pitch - my * k * pitchSign, -1.45, 1.45);
    this.weapon.addSway(mx, my);
  }

  /** Combined keyboard + left-stick input; forward/strafe in [-1, 1], vector clamped to unit length. */
  private moveInput(): { forward: number; strafe: number; magnitude: number } {
    const k = this.keys;
    let forward = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    let strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    if (this.touchMode) {
      forward += -this.touchMoveY;
      strafe += this.touchMoveX;
    }
    const mag = Math.hypot(forward, strafe);
    if (mag > 1) {
      forward /= mag;
      strafe /= mag;
    }
    return { forward, strafe, magnitude: Math.min(1, mag) };
  }

  private bindTouchInput(): void {
    const el = this.el;
    const canvas = this.canvas;

    // Right-side / background swipe look. Buttons sit above the canvas so touches on them don't aim.
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        if (!this.touchMode) this.enableTouchMode();
        if (this.state !== 'playing' || this.touchLookId !== null) return;
        e.preventDefault();
        this.audio.unlock();
        this.touchLookId = e.pointerId;
        this.touchLookX = e.clientX;
        this.touchLookY = e.clientY;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      },
      { passive: false },
    );
    // Left virtual stick: push full deflection forward to sprint.
    const updateStick = (e: PointerEvent) => {
      const rect = el.touchStick.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const radius = Math.max(1, rect.width * 0.34);
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const len = Math.hypot(dx, dy);
      if (len > radius) {
        dx = (dx / len) * radius;
        dy = (dy / len) * radius;
      }
      this.touchMoveX = dx / radius;
      this.touchMoveY = dy / radius;
      el.touchKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    el.touchStick.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch' && !this.touchMode) this.enableTouchMode();
        if (this.state !== 'playing' || this.touchStickId !== null) return;
        e.preventDefault();
        e.stopPropagation();
        this.audio.unlock();
        this.touchStickId = e.pointerId;
        try {
          el.touchStick.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        updateStick(e);
      },
      { passive: false },
    );

    // Window-level move/up so look, stick and held buttons keep working if capture is unsupported
    // or the thumb slides off the control.
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId === this.touchStickId) {
          e.preventDefault();
          updateStick(e);
        } else if (e.pointerId === this.touchLookId && this.state === 'playing') {
          e.preventDefault();
          const dx = e.clientX - this.touchLookX;
          const dy = e.clientY - this.touchLookY;
          this.touchLookX = e.clientX;
          this.touchLookY = e.clientY;
          this.applyLookDelta(dx, dy, 2.2);
        }
      },
      { passive: false },
    );
    const releasePointer = (e: PointerEvent) => {
      if (e.pointerId === this.touchLookId) this.touchLookId = null;
      if (e.pointerId === this.touchStickId) {
        this.touchStickId = null;
        this.touchMoveX = 0;
        this.touchMoveY = 0;
        el.touchKnob.style.transform = '';
      }
    };
    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);

    const holdBtn = (btn: HTMLElement, onDown: () => void, onUp?: () => void): void => {
      let downId: number | null = null;
      const release = (e?: PointerEvent) => {
        if (downId === null || !btn.classList.contains('active')) return;
        if (e && e.pointerId !== downId) return;
        downId = null;
        btn.classList.remove('active');
        onUp?.();
      };
      btn.addEventListener(
        'pointerdown',
        (e) => {
          if (e.pointerType === 'touch' && !this.touchMode) this.enableTouchMode();
          if (this.state !== 'playing') return;
          e.preventDefault();
          e.stopPropagation();
          try {
            btn.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
          downId = e.pointerId;
          btn.classList.add('active');
          this.audio.unlock();
          onDown();
        },
        { passive: false },
      );
      window.addEventListener('pointerup', release);
      window.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', () => release());
    };
    const tapBtn = (btn: HTMLElement, fn: () => void): void => holdBtn(btn, fn);

    holdBtn(
      el.touchFire,
      () => {
        this.firing = true;
        this.fireBuffer = 0.16;
      },
      () => {
        this.firing = false;
        this.fireBuffer = 0;
      },
    );
    holdBtn(el.touchAim, () => (this.aiming = true), () => (this.aiming = false));
    tapBtn(el.touchJump, () => {
      if (this.state === 'playing') this.jumpBuffer = 0.13;
    });
    tapBtn(el.touchReload, () => {
      if (this.state === 'playing') this.weapon.startReload();
    });
    tapBtn(el.touchDash, () => this.tryDash());
    tapBtn(el.touchShove, () => this.tryMelee());
    tapBtn(el.touchSwap, () => {
      if (this.state !== 'playing') return;
      const idx = WEAPON_ORDER.indexOf(this.activeWeapon);
      this.switchWeapon(WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length]!);
    });
    tapBtn(el.touchUse, () => this.tryActivateBeacon());
    tapBtn(el.touchPause, () => this.pauseGame());

    el.upgradeChip.addEventListener('pointerdown', (e) => {
      if (this.state !== 'playing' || this.upgradeCharges <= 0) return;
      e.preventDefault();
      this.audio.unlock();
      this.showUpgradeDraft();
    });
  }

  private pointerActive(): boolean {
    return this.freeMouse || this.touchMode || document.pointerLockElement === this.canvas;
  }

  private requestLock(): void {
    if (this.freeMouse || this.touchMode) return;
    try {
      const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (res && typeof res.catch === 'function') {
        res.catch(() => {
          if (this.state === 'playing') this.pauseGame();
        });
      }
    } catch {
      this.pauseGame();
    }
  }

  private bindInput(): void {
    window.addEventListener('resize', () => this.onResize());
    this.bindTouchInput();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing' && !this.freeMouse) this.pauseGame();
    });

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (locked) {
        if (this.state === 'paused') this.resumeInternal();
      } else if (this.state === 'playing' && !this.freeMouse && !this.touchMode) {
        this.pauseGame();
      }
    });
    document.addEventListener('pointerlockerror', () => {
      if (this.state === 'playing' && !this.freeMouse && !this.touchMode) this.pauseGame();
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.state === 'playing') {
          if (this.freeMouse) this.pauseGame();
          else document.exitPointerLock();
        }
        return;
      }
      if (this.state === 'draft') {
        if (!e.repeat && (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3')) {
          e.preventDefault();
          this.chooseUpgrade(Number(e.code.slice(-1)) - 1);
        }
        return;
      }
      if (this.state === 'paused') {
        if (!e.repeat && e.code === 'KeyU') {
          e.preventDefault();
          this.showUpgradeDraft();
        }
        return;
      }
      if (this.state !== 'playing') return;
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'Space' && !e.repeat) this.jumpBuffer = 0.13;
      if (e.code === 'KeyR' && !e.repeat) this.weapon.startReload();
      if (e.code === 'Digit1' && !e.repeat) this.switchWeapon('pulse');
      if (e.code === 'Digit2' && !e.repeat) this.switchWeapon('breacher');
      if (e.code === 'Digit3' && !e.repeat) this.switchWeapon('rail');
      if (e.code === 'KeyQ' && !e.repeat) this.tryDash();
      if (e.code === 'KeyE' && !e.repeat) this.tryActivateBeacon();
      if (e.code === 'KeyF' && !e.repeat) this.tryMelee();
      if (e.code === 'KeyU' && !e.repeat) this.showUpgradeDraft();
      if (e.code === 'KeyM' && !e.repeat) {
        const muted = this.audio.toggleMute();
        this.showNotice(muted ? 'AUDIO MUTED' : 'AUDIO ON', true, 1.2);
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.resetTouchInput();
      this.firing = false;
      this.fireBuffer = 0;
      this.aiming = false;
    });
    document.addEventListener(
      'gesturestart',
      (e) => {
        if (this.touchMode) e.preventDefault();
      },
      { passive: false },
    );
    window.addEventListener(
      'wheel',
      (e) => {
        if (this.state !== 'playing' || !this.pointerActive() || Math.abs(e.deltaY) < 1) return;
        const idx = WEAPON_ORDER.indexOf(this.activeWeapon);
        const next = WEAPON_ORDER[(idx + (e.deltaY > 0 ? 1 : WEAPON_ORDER.length - 1)) % WEAPON_ORDER.length]!;
        this.switchWeapon(next);
      },
      { passive: true },
    );

    document.addEventListener('mousemove', (e) => {
      if (this.state !== 'playing' || !this.pointerActive() || this.touchMode) return;
      const mx = e.movementX || 0;
      const my = e.movementY || 0;
      this.applyLookDelta(mx, my, 1);
    });

    document.addEventListener('mousedown', (e) => {
      if (this.state !== 'playing' || this.touchMode) return;
      if (!this.pointerActive() && !this.freeMouse) return;
      if (e.button === 0) {
        this.firing = true;
        this.fireBuffer = 0.16;
        this.audio.unlock();
      } else if (e.button === 2) {
        this.aiming = true;
      }
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.firing = false;
        this.fireBuffer = 0;
      } else if (e.button === 2) this.aiming = false;
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());

    // ---- buttons
    const el = this.el;
    const ui = (fn: () => void) => (e: Event) => {
      e.preventDefault();
      this.audio.unlock();
      this.audio.uiClick();
      fn();
    };
    el.btnStart.addEventListener('click', ui(() => this.startRun(false)));
    el.btnContinue.addEventListener('click', ui(() => this.startRun(false, true)));
    el.btnEndless.addEventListener('click', ui(() => this.startRun(true)));
    el.btnResume.addEventListener('click', ui(() => this.resumeFromUi()));
    el.btnUpgrade.addEventListener('click', ui(() => this.showUpgradeDraft()));
    el.btnRestartPause.addEventListener('click', ui(() => this.startRun(this.endless)));
    el.btnQuit.addEventListener('click', ui(() => this.abortToTitle()));
    el.btnAgain.addEventListener('click', ui(() => this.startRun(this.endless)));
    el.btnEndlessEnd.addEventListener('click', ui(() => this.startRun(true)));
    el.btnToTitle.addEventListener('click', ui(() => this.abortToTitle()));
    el.pause.addEventListener('mousedown', (e) => {
      // clicking the dark backdrop resumes, same as the resume button
      if (e.target === el.pause && this.state === 'paused') {
        this.audio.unlock();
        this.resumeFromUi();
      }
    });
    el.draftChoices.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-index]') as HTMLButtonElement | null;
      if (!btn) return;
      e.preventDefault();
      this.audio.unlock();
      this.chooseUpgrade(Number(btn.dataset.index));
    });
  }

  // ================================================================== state changes

  startRun(endless = false, continueCampaign = false): void {
    const el = this.el;
    this.endless = endless;
    this.audio.unlock();
    this.audio.startMusic();
    this.enemies.clear();
    this.pickups.reset();
    this.effects.clear();
    for (const id of WEAPON_ORDER) {
      const wp = this.arsenal[id];
      wp.reset();
      wp.group.visible = false;
    }
    this.activeWeapon = 'pulse';
    this.weapon.group.visible = true;
    el.waveTotal.textContent = endless ? '∞' : `/ ${pad2(DISTRICTS.length)}`;
    el.waveWord.textContent = endless ? 'WAVE' : 'DISTRICTS';
    el.waveNum.textContent = '00';
    el.waypoint.classList.add('hidden');
    el.interact.classList.add('hidden');
    el.touchUse.classList.remove('show');
    this.resetDistricts(endless);
    if (!endless) {
      if (continueCampaign && this.savedProgress.length > 0) {
        for (let i = 0; i < 4; i++) this.setDistrictState(i, this.savedProgress.includes(i) ? 'cleared' : 'available');
        const allOuter = [0, 1, 2, 3].every((i) => this.savedProgress.includes(i));
        this.setDistrictState(4, allOuter ? 'available' : 'locked');
      } else if (this.savedProgress.length > 0) {
        this.savedProgress = [];
        this.saveProgress();
      }
    }

    this.upgrades = {
      damage: 1,
      fireRate: 1,
      reload: 1,
      speed: 1,
      dashCd: 1,
      maxHpBonus: 0,
      magnet: 1,
      comboWindow: 0,
    };
    this.maxHp = PLAYER.MAX_HP;

    const p = this.player;
    p.pos.set(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z);
    p.vel.set(0, 0, 0);
    p.yaw = WORLD.SPAWN_YAW;
    p.pitch = 0;
    p.onGround = true;
    p.hp = this.maxHp;
    p.lastHurt = -99;
    p.bobT = 0;
    p.stepT = 0;

    this.keys.clear();
    this.resetTouchInput();
    this.firing = false;
    this.aiming = false;
    this.sprinting = false;
    this.jumpBuffer = 0;
    this.playerSpeed = 0;
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.shakeAmt = 0;
    this.meleeCd = 0;
    this.landDip = 0;
    this.dmgFlash = 0;
    this.dread = 0.15;
    this.heartT = 0;
    this.sprintFovT = 0;
    this.fireBuffer = 0;
    this.dashCd = 0;
    this.dashT = 0;
    this.invulnT = 0;
    this.dashKick = 0;
    this.overdriveT = 0;
    this.slowT = 0;
    this.multiCount = 0;
    this.multiT = 0;
    this.runTime = 0;
    this.combo = 0;
    this.comboT = 0;
    this.hitT = 0;
    this.noticeT = 0;
    this.bannerT = 0;
    this.endT = 0;
    this.stats = { score: 0, kills: 0, critKills: 0, shots: 0, hits: 0, bestCombo: 1, damageTaken: 0, time: 0 };
    this.waveIndex = -1;
    this.waveActive = false;
    this.waveTotal = 0;
    this.hordeTriggered = false;
    this.toSpawn = [];
    this.spawnTimer = 0;
    this.intermission = 0;
    this.pendingVictory = false;
    this.draftChoices = [];
    this.upgradeCharges = 0;
    this.supplyTimer = rand(35, 55);
    this.supplyLife = 0;
    this.supplyAge = 0;
    this.supplyPillar.visible = false;

    this.hudCache = {
      ...this.hudCache,
      hp: -1,
      regen: -1,
      ammo: -1,
      ammoKey: '',
      weapon: '',
      reload: -1,
      score: -1,
      combo: -1,
      wave: -1,
      enemies: -1,
      boss: '',
      bossHp: '',
      dmg: -1,
      ads: -1,
      gap: -1,
      reloading: false,
      dash: -1,
      buff: '',
    };

    el.killFeed.replaceChildren();
    el.waveBanner.classList.remove('show', 'boss', 'clear');
    el.notice.classList.remove('show');
    el.bossBar.classList.remove('show');
    el.buffOverdrive.classList.remove('show');
    el.upgradeChip.classList.remove('show');
    el.btnUpgrade.classList.add('hidden');
    el.pause.classList.add('hidden');
    el.end.classList.add('hidden');
    el.menu.classList.add('hidden');
    el.draft.classList.add('hidden');
    el.hitDir.classList.remove('show');
    el.pause.setAttribute('aria-hidden', 'true');
    el.end.setAttribute('aria-hidden', 'true');
    el.menu.setAttribute('aria-hidden', 'true');
    el.draft.setAttribute('aria-hidden', 'true');
    el.body.dataset.state = 'playing';
    el.body.dataset.low = 'false';

    this.dprScale = 1;
    this.applyDpr();
    this.camera.fov = this.fovSetting;
    this.camera.updateProjectionMatrix();
    (document.activeElement as HTMLElement | null)?.blur?.();

    this.state = 'playing';
    this.lastTime = performance.now();
    if (!this.freeMouse && !this.touchMode) this.requestLock();
  }

  private pauseGame(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.keys.clear();
    this.resetTouchInput();
    this.firing = false;
    this.aiming = false;
    const el = this.el;
    el.pause.classList.remove('hidden');
    el.pause.setAttribute('aria-hidden', 'false');
    el.body.dataset.state = 'paused';
    this.updateUpgradeOption();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  private resumeInternal(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    const el = this.el;
    el.pause.classList.add('hidden');
    el.pause.setAttribute('aria-hidden', 'true');
    el.body.dataset.state = 'playing';
    this.updateUpgradeOption();
    this.lastTime = performance.now();
    this.perfAccum = 0;
    this.perfFrames = 0;
  }

  private resumeFromUi(): void {
    if (this.state !== 'paused') return;
    if (this.freeMouse || this.touchMode) {
      this.resumeInternal();
      return;
    }
    try {
      const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (res && typeof res.catch === 'function') {
        res.catch(() => {
          /* stay paused until the lock is granted */
        });
      }
    } catch {
      /* stay paused */
    }
  }

  abortToTitle(): void {
    const el = this.el;
    this.dread = 0.18;
    this.heartT = 0;
    this.state = 'menu';
    this.keys.clear();
    this.resetTouchInput();
    this.firing = false;
    this.aiming = false;
    this.sprinting = false;
    this.endT = 0;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.enemies.clear();
    this.pickups.reset();
    this.effects.clear();
    for (const id of WEAPON_ORDER) {
      this.arsenal[id].group.visible = false;
      this.arsenal[id].reset();
    }
    this.dmgFlash = 0;
    this.shakeAmt = 0;
    this.bannerT = 0;
    this.noticeT = 0;
    this.hitT = 0;
    this.el.waveBanner.classList.remove('show', 'boss', 'clear');
    el.notice.classList.remove('show');
    el.bossBar.classList.remove('show');
    this.el.buffOverdrive.classList.remove('show');
    this.el.upgradeChip.classList.remove('show');
    el.btnUpgrade.classList.add('hidden');
    el.waypoint.classList.add('hidden');
    el.interact.classList.add('hidden');
    el.touchUse.classList.remove('show');
    el.draft.classList.add('hidden');
    this.upgradeCharges = 0;
    el.hitDir.classList.remove('show');
    el.crosshair.classList.remove('hit', 'crit', 'kill', 'ads', 'reloading');
    this.supplyLife = 0;
    this.supplyPillar.visible = false;
    this.districtStates = ['available', 'available', 'available', 'available', 'locked'];
    for (let i = 0; i < DISTRICTS.length; i++) this.world.setBeaconState(i, this.districtStates[i]!);
    el.killFeed.replaceChildren();
    el.pause.classList.add('hidden');
    el.end.classList.add('hidden');
    el.menu.classList.remove('hidden');
    el.pause.setAttribute('aria-hidden', 'true');
    el.end.setAttribute('aria-hidden', 'true');
    el.draft.setAttribute('aria-hidden', 'true');
    el.menu.setAttribute('aria-hidden', 'false');
    el.body.dataset.state = 'menu';
    el.body.dataset.low = 'false';
    el.menuBest.textContent = formatScore(Math.max(this.bestCampaign, this.bestEndless));
    el.damageVignette.style.opacity = '0';
    this.updateContinueButton();
    this.lastTime = performance.now();
    this.camera.fov = 48;
    this.camera.updateProjectionMatrix();
  }

  private endRun(win: boolean): void {
    if (this.state === 'over') return;
    const el = this.el;
    this.state = 'over';
    this.stats.time = this.runTime;
    this.keys.clear();
    this.resetTouchInput();
    this.firing = false;
    this.aiming = false;
    this.supplyLife = 0;
    this.supplyPillar.visible = false;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.audio.end(win);
    for (const id of WEAPON_ORDER) this.arsenal[id].group.visible = false;
    this.el.buffOverdrive.classList.remove('show');
    this.el.upgradeChip.classList.remove('show');
    this.el.btnUpgrade.classList.add('hidden');
    this.upgradeCharges = 0;

    const s = this.stats;
    const accuracy = s.shots > 0 ? Math.round((s.hits / s.shots) * 100) : 0;
    const prevBest = this.endless ? this.bestEndless : this.bestCampaign;
    const isBest = s.score > prevBest;
    if (isBest) {
      if (this.endless) {
        this.bestEndless = s.score;
        try {
          localStorage.setItem(BEST_ENDLESS_KEY, String(this.bestEndless));
        } catch {
          /* ignore */
        }
      } else {
        this.bestCampaign = s.score;
        try {
          localStorage.setItem(BEST_CAMPAIGN_KEY, String(this.bestCampaign));
        } catch {
          /* ignore */
        }
      }
    }
    if (!this.endless && this.savedProgress.length > 0) {
      this.savedProgress = [];
      this.saveProgress();
    }
    const shownBest = this.endless ? this.bestEndless : this.bestCampaign;

    const secured = this.districtStates.filter((st) => st === 'cleared').length;
    el.endKicker.textContent = win ? 'PROVINCE PURIFIED' : 'INK CONSUMES YOU';
    el.endTitle.textContent = win ? 'AKANE RESTORED' : 'FALLEN TO THE INK';
    el.endSub.textContent = win
      ? 'All five shrine seals are restored. Shuten-oni is slain and Akane Province wakes anew.'
      : this.endless
        ? `Endless Night held for ${pad2(Math.max(1, this.endlessWave + (this.waveActive ? 1 : 0)))} waves. The province remembers your score.`
        : `You unsealed ${secured} of ${DISTRICTS.length} shrine seals before the ink took you.`;
    el.endScore.textContent = formatScore(s.score);
    el.endBest.textContent = isBest ? 'NEW BEST SCORE' : `BEST ${formatScore(shownBest)}`;
    el.endBest.classList.toggle('new', isBest);
    el.endKills.textContent = String(s.kills);
    el.endCrits.textContent = String(s.critKills);
    el.endAccuracy.textContent = `${accuracy}%`;
    el.endCombo.textContent = `x${s.bestCombo}`;
    el.endTime.textContent = formatTime(s.time);
    el.endDamage.textContent = String(Math.round(s.damageTaken));
    el.endModal.dataset.result = win ? 'win' : 'lose';
    el.btnEndlessEnd.style.display = this.endless ? 'none' : '';
    el.menuBest.textContent = formatScore(Math.max(this.bestCampaign, this.bestEndless));
    el.bossBar.classList.remove('show');
    el.end.classList.remove('hidden');
    el.end.setAttribute('aria-hidden', 'false');
    el.body.dataset.state = 'over';
    el.body.dataset.low = 'false';
    el.crosshair.classList.remove('hit', 'crit', 'kill', 'ads', 'reloading');
    this.endT = 0;
    this.combo = 0;
  }

  private updateContinueButton(): void {
    this.el.btnContinue.classList.toggle('hidden', this.savedProgress.length === 0);
  }

  private saveProgress(): void {
    try {
      if (this.savedProgress.length > 0) localStorage.setItem(PROGRESS_KEY, JSON.stringify(this.savedProgress));
      else localStorage.removeItem(PROGRESS_KEY);
    } catch {
      /* ignore */
    }
    this.updateContinueButton();
  }

  private updateSupplyPillar(dt: number): void {
    if (this.supplyLife <= 0) return;
    this.supplyLife -= dt;
    this.supplyAge += dt;
    if (this.supplyLife <= 0 || (this.supplyAge > 0.9 && !this.pickups.hasActiveNear(this.supplyX, this.supplyZ, 3.5))) {
      this.supplyLife = 0;
      this.supplyPillar.visible = false;
      return;
    }
    this.supplyPillarMat.opacity = 0.72 + 0.22 * Math.sin(this.elapsed * 3.4);
    this.supplyPillar.scale.set(2.6 + Math.sin(this.elapsed * 2.1) * 0.35, 22, 1);
  }

  private spawnSupplyDrop(): void {
    const p = spawnPointAround(this.player.pos.x, this.player.pos.z, 12, 26, 1.1);
    const gyDrop = terrainHeight(p.x, p.z);
    const dropPos = new THREE.Vector3(p.x, gyDrop, p.z);
    this.pickups.spawn(dropPos, 'repair');
    this.pickups.spawn(dropPos, 'overdrive');
    this.supplyX = p.x;
    this.supplyZ = p.z;
    this.supplyLife = PICKUP_LIFETIME;
    this.supplyAge = 0;
    this.supplyTimer = rand(35, 55);
    this.supplyPillar.position.set(p.x, gyDrop + 10.8, p.z);
    this.supplyPillarMat.opacity = 0.85;
    this.supplyPillar.visible = true;
    const dist = Math.round(Math.hypot(p.x - this.player.pos.x, p.z - this.player.pos.z));
    this.showNotice(`CHARM DROP // ${dist} m`, true, 2.4);
    this.effects.ring(new THREE.Vector3(p.x, gyDrop + 0.5, p.z), this.colCyan, { from: 0.5, to: 6.5, life: 0.6, strength: 1.2 });
    this.effects.flash(new THREE.Vector3(p.x, gyDrop + 2.2, p.z), this.colCyan, 3.2, 0.35);
  }

  private showUpgradeDraft(): void {
    if ((this.state !== 'playing' && this.state !== 'paused') || this.upgradeCharges <= 0) return;
    const pool = [...UPGRADES];
    const picks: UpgradeDef[] = [];
    while (picks.length < 3 && pool.length > 0) {
      const idx = Math.floor(Math.random() * pool.length);
      picks.push(pool.splice(idx, 1)[0]!);
    }
    this.draftChoices = picks.map((u) => u.id);
    const btns = this.el.draftChoices.querySelectorAll<HTMLButtonElement>('button[data-index]');
    btns.forEach((btn, i) => {
      const def = picks[i];
      if (!def) return;
      const label = btn.querySelector('.btn-label');
      const desc = btn.querySelector('.draft-desc');
      if (label) label.textContent = `${i + 1} · ${def.label}`;
      if (desc) desc.textContent = def.desc;
    });
    const el = this.el;
    this.state = 'draft';
    this.keys.clear();
    this.resetTouchInput();
    this.firing = false;
    this.aiming = false;
    el.pause.classList.add('hidden');
    el.pause.setAttribute('aria-hidden', 'true');
    el.draft.classList.remove('hidden');
    el.draft.setAttribute('aria-hidden', 'false');
    el.body.dataset.state = 'paused';
    this.updateUpgradeOption();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.lastTime = performance.now();
  }

  private grantUpgrade(): void {
    this.upgradeCharges = Math.min(9, this.upgradeCharges + 1);
    this.updateUpgradeOption();
    if (this.noticeT <= 0.05) this.showNotice('INK BLESSING READY // PAUSE + PRESS U', true, 2.8);
  }

  private updateUpgradeOption(): void {
    this.el.btnUpgrade.classList.toggle('hidden', this.upgradeCharges <= 0);
    this.el.upgradeChip.classList.toggle('show', this.upgradeCharges > 0 && this.state === 'playing');
  }

  private applyUpgrade(id: UpgradeId): void {
    const u = this.upgrades;
    switch (id) {
      case 'damage':
        u.damage *= 1.15;
        break;
      case 'fireRate':
        u.fireRate *= 1.12;
        break;
      case 'reload':
        u.reload = Math.max(0.4, u.reload * 0.8);
        break;
      case 'speed':
        u.speed *= 1.08;
        break;
      case 'dashCd':
        u.dashCd = Math.max(0.35, u.dashCd * 0.7);
        break;
      case 'maxHp':
        u.maxHpBonus += 25;
        this.maxHp = PLAYER.MAX_HP + u.maxHpBonus;
        this.player.hp = Math.min(this.maxHp, this.player.hp + 25);
        break;
      case 'magnet':
        u.magnet *= 2;
        break;
      case 'combo':
        u.comboWindow += 2;
        break;
    }
    this.showNotice(`${UPGRADE_MAP[id].label} BLESSING`, true, 1.8);
  }

  private chooseUpgrade(index: number): void {
    if (this.state !== 'draft') return;
    const id = this.draftChoices[index];
    if (!id) return;
    this.applyUpgrade(id);
    this.upgradeCharges = Math.max(0, this.upgradeCharges - 1);
    this.audio.uiClick();
    const el = this.el;
    el.draft.classList.add('hidden');
    el.draft.setAttribute('aria-hidden', 'true');
    el.body.dataset.state = 'playing';
    this.state = 'playing';
    this.lastTime = performance.now();
    this.updateUpgradeOption();
    if (!this.freeMouse) this.requestLock();
  }

  // ================================================================== callbacks

  private hurtPlayer(amount: number, from: THREE.Vector3): void {
    if (this.state !== 'playing' || this.invulnT > 0) return;
    const p = this.player;
    p.hp -= amount;
    p.lastHurt = this.runTime;
    this.stats.damageTaken += amount;
    this.dmgFlash = clamp(this.dmgFlash + 0.28 + amount / 42, 0, 1);
    this.heartT = Math.min(this.heartT, 0.12);
    this.shakeAmt = Math.min(1.2, this.shakeAmt + 0.2 + amount * 0.008);
    if (from) {
      const dx = from.x - p.pos.x;
      const dz = from.z - p.pos.z;
      if (Math.hypot(dx, dz) > 0.01) {
        const sin = Math.sin(p.yaw);
        const cos = Math.cos(p.yaw);
        const fwd = -dx * sin - dz * cos;
        const right = dx * cos - dz * sin;
        const deg = (Math.atan2(right, fwd) * 180) / Math.PI;
        const d = this.el.hitDir;
        d.style.setProperty('--dir', `${deg.toFixed(1)}deg`);
        d.classList.remove('show');
        void d.offsetWidth;
        d.classList.add('show');
      }
    }
    this.audio.hurt();
    if (p.hp <= 0) {
      p.hp = 0;
      this.endRun(false);
    }
  }

  private onPickup(kind: PickupKind): void {
    if (this.state !== 'playing') return;
    if (kind === 'overdrive') {
      this.overdriveT = OVERDRIVE.DURATION;
      this.audio.pickup(true);
      this.addFeed('FURY CHARM', `${OVERDRIVE.DURATION}s`, 'boss');
      this.showNotice('FURY CHARM // DAMAGE + FIRE RATE UP', true, 1.6);
      this.el.buffOverdrive.classList.add('show');
      return;
    }
    this.player.hp = Math.min(this.maxHp, this.player.hp + PICKUP_HEAL);
    this.audio.pickup();
    this.addFeed('MEDICINE CHARM', `+${PICKUP_HEAL} LIFE`, 'crit');
  }

  private onEnemyKilled(e: Enemy, crit: boolean): void {
    if (this.state !== 'playing') return;
    const s = this.stats;
    // combo chain
    this.combo = this.comboT > 0 ? Math.min(MAX_COMBO, this.combo + 1) : 1;
    this.comboT = COMBO_WINDOW + this.upgrades.comboWindow;
    s.bestCombo = Math.max(s.bestCombo, this.combo);

    const base =
      e.kind === 'brute'
        ? SCORE.brute
        : e.kind === 'spitter'
          ? SCORE.spitter
          : e.kind === 'screamer'
            ? SCORE.screamer
            : e.kind === 'bloater'
              ? SCORE.bloater
              : e.kind === 'crawler'
                ? SCORE.crawler
                : SCORE.shambler;
    const pts = Math.round(base * (crit ? SCORE.critKillMul : 1) * this.combo);
    s.score += pts;
    s.kills++;
    if (crit) s.critKills++;

    const killLabel =
      e.kind === 'brute'
        ? 'SHUTEN-ONI SLAIN'
        : e.kind === 'spitter'
          ? 'NURE-ONNA DOWN'
          : e.kind === 'bloater'
            ? 'BAKE-DANUKI BURST'
            : e.kind === 'screamer'
              ? 'KARASU-TENGU DOWN'
              : e.kind === 'crawler'
                ? 'TSUCHIGUMO DOWN'
                : 'LANTERN YŌKAI DOWN';
    const label = crit ? `CRITICAL // ${killLabel}` : killLabel;
    this.addFeed(label, `+${pts}`, e.kind === 'brute' ? 'boss' : crit ? 'crit' : '');

    // rapid-kill callout chain
    if (this.multiT > 0) this.multiCount++;
    else this.multiCount = 1;
    this.multiT = 1.5;
    if (this.multiCount >= 2) {
      const callout =
        this.multiCount >= 6
          ? `UNSTOPPABLE x${this.multiCount}`
          : this.multiCount === 5
            ? 'RAMPAGE'
            : this.multiCount === 4
              ? 'QUAD KILL'
              : this.multiCount === 3
                ? 'TRIPLE KILL'
                : 'DOUBLE KILL';
      const bonus = 50 * this.multiCount * this.combo;
      s.score += bonus;
      this.addFeed(callout, `+${bonus}`, 'boss');
      this.showNotice(callout, true, 1.3);
      this.shakeAmt = Math.min(1.2, this.shakeAmt + 0.12);
      if (this.multiCount >= 3) this.slowT = Math.max(this.slowT, 0.2);
    }

    if (e.kind === 'brute') {
      this.shakeAmt = Math.min(1.3, this.shakeAmt + 0.6);
      this.slowT = Math.max(this.slowT, 0.55);
      this.showNotice('SHUTEN-ONI SLAIN', false, 2.4);
      // leave a cluster of cores
      this.pickups.spawn(e.pos, 'repair');
      this.pickups.spawn(e.pos, 'repair');
      this.pickups.spawn(e.pos, 'overdrive');
      this.pickups.spawn(e.pos, 'overdrive');
    } else if (e.kind === 'spitter') {
      if (Math.random() < 0.2) this.pickups.spawn(e.pos, 'repair');
      if (Math.random() < 0.11) this.pickups.spawn(e.pos, 'overdrive');
    } else if (e.kind === 'screamer') {
      if (Math.random() < 0.25) this.pickups.spawn(e.pos, 'repair');
      if (Math.random() < 0.14) this.pickups.spawn(e.pos, 'overdrive');
    } else if (e.kind === 'bloater') {
      if (Math.random() < 0.22) this.pickups.spawn(e.pos, 'repair');
      if (Math.random() < 0.12) this.pickups.spawn(e.pos, 'overdrive');
    } else if (e.kind === 'crawler') {
      if (Math.random() < 0.08) this.pickups.spawn(e.pos, 'repair');
      if (Math.random() < 0.14) this.pickups.spawn(e.pos, 'overdrive');
    } else {
      if (Math.random() < (this.player.hp < 50 ? 0.28 : 0.13)) this.pickups.spawn(e.pos, 'repair');
      if (Math.random() < 0.06) this.pickups.spawn(e.pos, 'overdrive');
    }
  }

  // ================================================================== combat

  private switchWeapon(id: WeaponId): void {
    if (this.state !== 'playing' || id === this.activeWeapon) return;
    this.weapon.group.visible = false;
    this.activeWeapon = id;
    const w = this.weapon;
    w.group.visible = true;
    w.raise();
    this.aiming = false;
    this.firing = false;
    this.fireBuffer = 0;
    this.audio.uiClick();
    const c = this.hudCache;
    c.ammo = -1;
    c.ammoKey = '';
    c.weapon = '';
    c.gap = -1;
    c.ads = -1;
    c.reloading = !w.reloading;
  }

  private tryDash(): void {
    if (this.state !== 'playing' || this.dashCd > 0) return;
    const p = this.player;
    const { forward, strafe } = this.moveInput();
    const sin = Math.sin(p.yaw);
    const cos = Math.cos(p.yaw);
    let dx = -sin * forward + cos * strafe;
    let dz = -cos * forward - sin * strafe;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) {
      dx = -sin;
      dz = -cos;
    } else {
      dx /= len;
      dz /= len;
    }
    this.dashDirX = dx;
    this.dashDirZ = dz;
    this.dashT = DASH.TIME;
    this.dashCd = DASH.COOLDOWN * this.upgrades.dashCd;
    this.invulnT = DASH.INVULN;
    this.dashKick = 1;
    p.vel.x = dx * DASH.SPEED;
    p.vel.z = dz * DASH.SPEED;
    if (p.onGround) {
      p.vel.y = Math.max(p.vel.y, 2.2);
      p.onGround = false;
    }
    this.audio.dash();
    const pgy = terrainHeight(p.pos.x, p.pos.z);
    const fxPos = this.tmpMuzzle.set(p.pos.x, pgy + p.pos.y + 0.9, p.pos.z);
    this.effects.ring(fxPos, this.colCyan, {
      from: 0.3,
      to: 1.6,
      life: 0.26,
      strength: 1.1,
      vertical: true,
      face: this.tmpEnd.set(p.pos.x - dx * 4, pgy + p.pos.y + 0.9, p.pos.z - dz * 4),
    });
    this.effects.burst(fxPos, this.colCyan, 10, {
      speed: 5.5,
      life: 0.3,
      size: 0.08,
      gravity: 2,
      drag: 2.5,
      dir: this.tmpDir.set(-dx, 0.15, -dz),
      cone: 0.7,
    });
    this.shakeAmt = Math.min(1, this.shakeAmt + 0.1);
  }

  private tryMelee(): void {
    if (this.state !== 'playing' || this.meleeCd > 0) return;
    const p = this.player;
    this.meleeCd = 0.9;
    const hits = this.enemies.meleeShove(p.pos.x, p.pos.z, p.yaw);
    this.audio.zap();
    const fxPos = this.tmpMuzzle.set(
      p.pos.x - Math.sin(p.yaw) * 1.15,
      terrainHeight(p.pos.x, p.pos.z) + p.pos.y + 1.15,
      p.pos.z - Math.cos(p.yaw) * 1.15,
    );
    this.effects.flash(fxPos, this.colCyan, hits > 0 ? 1.5 : 0.9, 0.1);
    this.effects.burst(fxPos, this.colCyan, hits > 0 ? 8 : 4, {
      speed: 4.5,
      life: 0.24,
      size: 0.07,
      gravity: 3,
      drag: 3,
      dir: this.tmpDir.set(-Math.sin(p.yaw), 0.1, -Math.cos(p.yaw)),
      cone: 0.8,
    });
    this.shakeAmt = Math.min(1, this.shakeAmt + (hits > 0 ? 0.14 : 0.05));
    if (hits > 0) this.showHitmarker(false, false);
  }

  private shoot(): void {
    const w = this.weapon;
    const def = w.def;
    const over = this.overdriveT > 0;
    if (!w.fire((over ? OVERDRIVE.RATE_MUL : 1) * this.upgrades.fireRate)) return;
    this.enemies.hearNoise(this.player.pos.x, this.player.pos.z, 26);
    const s = this.stats;
    s.shots++;
    const ads = w.adsAmount;
    this.recoilPitch += def.recoilPitch * (0.85 + Math.random() * 0.35) * (1 - ads * 0.4);
    this.recoilYaw += randBell() * def.recoilYaw * (1 - ads * 0.5);

    const origin = this.camera.position;
    this.camera.getWorldDirection(this.tmpBase);
    const moveSpread = (this.playerSpeed > 1 ? def.moveSpread : 0) * (this.player.onGround ? 1 : 1.7) * (1 - ads * 0.55);
    const spread = lerp(def.hipSpread, def.adsSpread, ads) + w.bloom * 0.85 + moveSpread;
    const dmgMul = (over ? OVERDRIVE.DAMAGE_MUL : 1) * this.upgrades.damage;
    let anyHit = false;
    let anyCrit = false;
    let anyKill = false;
    let tracerSet = false;
    const exclude = def.pierce > 0 ? this.pierceSet : undefined;

    for (let p = 0; p < def.pellets; p++) {
      const dir = this.tmpDir.copy(this.tmpBase);
      dir.x += randBell() * spread;
      dir.y += randBell() * spread;
      dir.z += randBell() * spread;
      dir.normalize();
      const world = raycastCity(origin, dir, def.range);
      const worldT = world ? world.t : def.range;
      let bestDist = worldT;
      let hitSomething = false;
      let lastHitPoint: THREE.Vector3 | null = null;
      if (exclude) exclude.clear();
      for (let k = 0; k <= def.pierce; k++) {
        const hit = this.enemies.raycast(origin, dir, bestDist, exclude);
        if (!hit) break;
        hitSomething = true;
        exclude?.add(hit.enemy);
        lastHitPoint = hit.point;
        const dmg = def.damage * (hit.crit ? def.critMult : 1) * dmgMul;
        const applied = this.enemies.damage(hit.enemy, dmg, hit.crit);
        if (!applied) continue;
        anyHit = true;
        if (hit.crit) anyCrit = true;
        if (hit.enemy.state === 'dying') anyKill = true;
        const col = hit.crit ? this.colAmber : this.colCyan;
        this.effects.impact(hit.point, col, hit.crit || def.id === 'rail');
        this.effects.burst(hit.point, col, hit.crit ? 9 : def.id === 'breacher' ? 3 : 4, {
          speed: 5.5,
          life: 0.34,
          size: def.id === 'rail' ? 0.12 : 0.09,
          gravity: 9,
          drag: 2.6,
          dir: this.tmpMuzzle.copy(dir).negate(),
          cone: 0.9,
        });
        if (def.pierce === 0) break;
      }
      if (!tracerSet) {
        if (def.pierce > 0) {
          this.tmpEnd.copy(origin).addScaledVector(dir, worldT);
        } else if (lastHitPoint) {
          this.tmpEnd.copy(lastHitPoint);
        } else {
          this.tmpEnd.copy(origin).addScaledVector(dir, worldT);
        }
        tracerSet = true;
      }
      if (!hitSomething && world) {
        const wp = this.tmpMuzzle.set(world.x, world.y, world.z);
        const wcol = world.kind === 'floor' ? this.colCyan : this.colAmber;
        this.effects.impact(wp, wcol, false);
        if (world.kind === 'building') {
          this.effects.burst(wp, wcol, 3, {
            speed: 3.4,
            life: 0.26,
            size: 0.07,
            gravity: 8,
            drag: 2.5,
            dir: this.tmpBase.copy(dir).negate(),
            cone: 0.9,
          });
        }
      }
    }
    if (anyHit) {
      s.hits++;
      this.audio.hit(anyCrit);
      this.showHitmarker(anyCrit, anyKill);
    }

    w.muzzleWorld(this.tmpMuzzle);
    const tracerCol = def.id === 'rail' ? this.colRail : def.id === 'breacher' ? this.colAmber : this.colTracer;
    const tracerW = def.id === 'rail' ? 0.065 : def.id === 'breacher' ? 0.032 : 0.02;
    this.effects.tracer(this.tmpMuzzle, this.tmpEnd, tracerCol, tracerW);
    w.bloom = Math.min(def.maxBloom, w.bloom + (def.id === 'pulse' ? 0.0048 : def.id === 'breacher' ? 0.015 : 0.02));
  }

  private showHitmarker(crit: boolean, kill: boolean): void {
    const ch = this.el.crosshair;
    ch.classList.remove('hit', 'crit', 'kill');
    void ch.offsetWidth;
    ch.classList.add('hit');
    if (crit) ch.classList.add('crit');
    if (kill) ch.classList.add('kill');
    this.hitT = 0.22;
  }

  // ================================================================== player

  private updatePlayer(dt: number): void {
    const p = this.player;
    const k = this.keys;
    const { forward, strafe, magnitude } = this.moveInput();
    const sin = Math.sin(p.yaw);
    const cos = Math.cos(p.yaw);
    let wx = -sin * forward + cos * strafe;
    let wz = -cos * forward - sin * strafe;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) {
      wx /= wl;
      wz /= wl;
    }

    this.dashCd = Math.max(0, this.dashCd - dt);
    this.meleeCd = Math.max(0, this.meleeCd - dt);
    this.invulnT = Math.max(0, this.invulnT - dt);

    const shift = k.has('ShiftLeft') || k.has('ShiftRight') || (this.touchMode && magnitude > 0.88 && forward > 0.45);
    const adsAmt = this.weapon.adsAmount;
    this.sprinting = shift && forward > 0 && wl > 0 && p.onGround && !this.aiming && !this.firing && this.dashT <= 0;
    let maxSpeed: number = this.sprinting ? PLAYER.SPRINT_SPEED : PLAYER.WALK_SPEED;
    if (this.aiming) maxSpeed = PLAYER.ADS_SPEED;
    maxSpeed *= this.upgrades.speed;
    maxSpeed *= lerp(1, 0.72, adsAmt > 0 && !this.aiming ? 1 : 0);

    if (this.dashT > 0) {
      this.dashT -= dt;
      p.vel.x = this.dashDirX * DASH.SPEED;
      p.vel.z = this.dashDirZ * DASH.SPEED;
    } else {
      const accel = p.onGround ? 14 : 3.4;
      p.vel.x = damp(p.vel.x, wx * maxSpeed, accel, dt);
      p.vel.z = damp(p.vel.z, wz * maxSpeed, accel, dt);
    }

    // jump (buffered)
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    if (this.jumpBuffer > 0 && p.onGround) {
      p.vel.y = PLAYER.JUMP_VELOCITY;
      p.onGround = false;
      this.jumpBuffer = 0;
      this.audio.jump();
    }

    // vertical
    if (!p.onGround) {
      p.vel.y -= PLAYER.GRAVITY * dt;
      p.pos.y += p.vel.y * dt;
      if (p.pos.y <= 0) {
        const impact = -p.vel.y;
        p.pos.y = 0;
        p.vel.y = 0;
        p.onGround = true;
        if (impact > 3.5) {
          this.audio.land();
          this.landDip = clamp(impact * 0.014, 0, 0.2);
          if (impact > 9) this.shakeAmt = Math.min(1, this.shakeAmt + 0.18);
        }
      }
    }

    // horizontal + building / boundary collision
    const prevX = p.pos.x;
    const prevZ = p.pos.z;
    p.pos.x += p.vel.x * dt;
    p.pos.z += p.vel.z * dt;
    if (resolveCircle(p.pos, ARENA.PLAYER_RADIUS) && dt > 0) {
      p.vel.x = (p.pos.x - prevX) / dt;
      p.vel.z = (p.pos.z - prevZ) / dt;
    }

    // speed, bob, footsteps
    this.playerSpeed = Math.hypot(p.vel.x, p.vel.z);
    const moveFactor = clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.4);
    if (p.onGround) {
      p.bobT += dt * (1.2 + this.playerSpeed * 1.35);
      p.stepT += dt * this.playerSpeed;
      const stepLen = this.sprinting ? 3.7 : 3.0;
      if (p.stepT > stepLen && this.playerSpeed > 1.2) {
        p.stepT = 0;
        this.audio.footstep(this.sprinting);
        this.shakeAmt = Math.min(1, this.shakeAmt + (this.sprinting ? 0.035 : 0.018) * moveFactor);
      }
    } else {
      p.stepT = 1.5;
    }
    this.sprintFovT = damp(this.sprintFovT, this.sprinting ? 1 : 0, 8, dt);
  }

  private updateCamera(dt: number): void {
    const p = this.player;
    const cam = this.camera;
    const adsAmt = this.weapon.adsAmount;
    this.dashKick = damp(this.dashKick, 0, 7, dt);
    const fovOffset = this.fovSetting - WEAPON.HIP_FOV;
    const fovTarget =
      lerp(WEAPON.HIP_FOV + fovOffset, this.weapon.def.adsFov, adsAmt) +
      5 * this.sprintFovT * (1 - adsAmt) +
      this.dashKick * 9 * (1 - adsAmt);
    cam.fov = damp(cam.fov, fovTarget, 13, dt);
    cam.updateProjectionMatrix();
    this.effects.setViewport(this.bufferH, cam.fov);

    const moveFactor = clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.4);
    const bobAmt = (p.onGround ? Math.sin(p.bobT * 2) * 0.034 * moveFactor : 0) * (1 - adsAmt * 0.65);
    const strafeBob = (p.onGround ? Math.cos(p.bobT) * 0.014 * moveFactor : 0) * (1 - adsAmt * 0.7);
    this.landDip = damp(this.landDip, 0, 10, dt);
    this.shakeAmt = Math.max(0, this.shakeAmt - dt * 2.6);
    this.recoilPitch = damp(this.recoilPitch, 0, 7.5, dt);
    this.recoilYaw = damp(this.recoilYaw, 0, 7.5, dt);

    const t = this.elapsed;
    const sh = this.shakeAmt * (this.shakeEnabled ? 1 : 0);
    const shakeX = (Math.sin(t * 67.3) + Math.sin(t * 41.7) * 0.6) * 0.018 * sh;
    const shakeY = (Math.sin(t * 73.1 + 1.3) + Math.sin(t * 47.9) * 0.6) * 0.018 * sh;
    const shakeR = Math.sin(t * 59.7) * 0.025 * sh;

    const gy = terrainHeight(p.pos.x, p.pos.z);
    if (Math.abs(gy - this.camGroundY) > 3) this.camGroundY = gy;
    this.camGroundY = damp(this.camGroundY, gy, 20, dt);
    cam.position.set(p.pos.x, this.camGroundY + p.pos.y + ARENA.EYE_HEIGHT + bobAmt - this.landDip, p.pos.z);
    cam.rotation.x = clamp(p.pitch + this.recoilPitch + shakeX, -1.52, 1.52);
    cam.rotation.y = p.yaw + this.recoilYaw + shakeY;
    cam.rotation.z = Math.sin(p.bobT) * 0.005 * moveFactor + shakeR;
    // subtle camera roll from strafing (keyboard or touch stick)
    const right = this.moveInput().strafe;
    cam.rotation.z += -right * 0.008 * (1 - adsAmt);
    cam.updateMatrixWorld();
    void strafeBob;
  }

  private updateMenuCamera(dt: number): void {
    const t = this.elapsed;
    const cam = this.camera;
    const ang = 0.5 + t * 0.035;
    const rad = 48 + Math.sin(t * 0.05) * 5;
    cam.position.set(Math.sin(ang) * rad, 36 + Math.sin(t * 0.09) * 3, Math.cos(ang) * rad + 8);
    cam.lookAt(Math.sin(t * 0.06) * 5, 7 + Math.sin(t * 0.05) * 1.5, -8 + Math.cos(t * 0.04) * 5);
    if (Math.abs(cam.fov - 52) > 0.05) {
      cam.fov = damp(cam.fov, 52, 4, dt);
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }

  // ================================================================== waves / districts

  private resetDistricts(endless: boolean): void {
    for (let i = 0; i < DISTRICTS.length; i++) {
      const st: BeaconState = endless ? 'available' : i === 4 ? 'locked' : 'available';
      this.districtStates[i] = st;
      this.world.setBeaconState(i, st);
    }
    this.activeDistrict = -1;
    this.pendingReopen = -1;
    this.endlessWave = 0;
    this.roamTimer = 3.0;
    this.interactTarget = -1;
    this.interactKey = '';
    this.objectiveKey = '';
    this.waypointKey = '';
  }

  private setDistrictState(index: number, state: BeaconState): void {
    this.districtStates[index] = state;
    this.world.setBeaconState(index, state);
  }

  private tryActivateBeacon(): void {
    if (this.state !== 'playing' || this.waveActive || this.intermission > 0) return;
    if (this.interactTarget < 0) return;
    this.activateBeacon(this.interactTarget);
  }

  /** Start the breach assault at a district beacon. */
  private activateBeacon(district: number): void {
    if (this.state !== 'playing' || this.waveActive || this.intermission > 0) return;
    if (this.districtStates[district] !== 'available') return;
    const def = DISTRICTS[district];
    if (!def) return;
    const waveIdx = this.endless ? this.endlessWave : district;
    const w = getWave(waveIdx, this.endless);
    if (!w) return;
    this.activeDistrict = district;
    this.waveIndex = waveIdx;
    this.waveActive = true;
    this.pendingVictory = false;
    this.pendingReopen = -1;
    this.intermission = 0;
    const queue: EnemyKind[] = [];
    for (let k = 0; k < w.spitters; k++) queue.push('spitter');
    for (let k = 0; k < w.crawlers; k++) queue.push('crawler');
    for (let k = 0; k < w.bloater; k++) queue.push('bloater');
    for (let k = 0; k < w.screamer; k++) queue.push('screamer');
    for (let k = 0; k < w.shamblers; k++) queue.push('shambler');
    for (let k = queue.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      const tmp = queue[k]!;
      queue[k] = queue[j]!;
      queue[j] = tmp;
    }
    for (let k = 0; k < w.brute; k++) queue.unshift('brute');
    this.toSpawn = queue;
    this.waveTotal = queue.length;
    this.hordeTriggered = false;
    this.spawnTimer = w.brute > 0 ? 0.5 : 0.25;
    this.setDistrictState(district, 'active');
    this.showBanner(
      {
        kicker: w.brute > 0 ? 'SHUTEN-ONI APPROACHES' : 'YŌKAI AWAKEN',
        title: w.name,
        sub: `${def.name} // ${w.sub}`,
        mode: w.brute > 0 ? 'boss' : '',
      },
      2.5,
    );
    this.audio.waveStart();
    const bp = new THREE.Vector3(def.x, 0, def.z);
    this.effects.shockwave(bp, this.colCyan, 10);
    this.effects.ring(this.tmpEnd.set(def.x, 1.2, def.z), this.colCyan, {
      from: 1,
      to: 10,
      life: 0.5,
      strength: 1.3,
      vertical: true,
      face: this.player.pos,
    });
    this.effects.flash(this.tmpEnd.set(def.x, 2.6, def.z), this.colCyan, 4.5, 0.3);
    this.shakeAmt = Math.min(1, this.shakeAmt + 0.22);
  }

  private waveCleared(): void {
    this.waveActive = false;
    const bonus = SCORE.waveBonus * (this.waveIndex + 1) * (this.endless ? 2 : 1);
    this.stats.score += bonus;
    this.player.hp = Math.min(this.maxHp, this.player.hp + 18);
    this.audio.waveClear();
    this.el.bossBar.classList.remove('show');
    const district = this.activeDistrict;
    const def = district >= 0 ? DISTRICTS[district] : undefined;
    const fx = new THREE.Vector3(def?.x ?? this.player.pos.x, 0.4, def?.z ?? this.player.pos.z);
    this.effects.shockwave(fx, new THREE.Color(0x2f8585), 12);

    if (this.endless) {
      this.endlessWave++;
      if (district >= 0) {
        this.setDistrictState(district, 'cleared');
        this.pendingReopen = district;
      }
      this.showBanner(
        {
          kicker: 'SEAL SECURED',
          title: 'WAVE CLEAR',
          sub: `WAVE ${pad2(this.waveIndex + 1)} // +${bonus} BONUS // LIFE RESTORED +18`,
          mode: 'clear',
        },
        2.2,
      );
      this.pendingVictory = false;
      this.intermission = 2.3;
      this.grantUpgrade();
      return;
    }

    if (district >= 0) this.setDistrictState(district, 'cleared');
    const last = !!def?.boss;
    if (district >= 0 && district < 4) {
      if (!this.savedProgress.includes(district)) this.savedProgress.push(district);
      this.savedProgress.sort((a, b) => a - b);
      this.saveProgress();
    } else if (last) {
      this.savedProgress = [];
      this.saveProgress();
    }
    this.showBanner(
      {
        kicker: last ? 'SHUTEN-ONI SLAIN' : 'DISTRICT PURIFIED',
        title: last ? 'SHUTEN-ONI FALLEN' : 'SEAL RESTORED',
        sub: `${def?.name ?? 'AKANE PROVINCE'} // +${bonus} BONUS // LIFE RESTORED +18`,
        mode: 'clear',
      },
      2.4,
    );
    if (!last) {
      const outerCleared = this.districtStates.slice(0, 4).every((st) => st === 'cleared');
      if (outerCleared && this.districtStates[4] === 'locked') {
        this.setDistrictState(4, 'available');
        this.showNotice('GRAND TORII UNLOCKED', true, 2.6);
      }
    } else {
      this.showNotice('AKANE PROVINCE PURIFIED', false, 2.6);
    }
    this.pendingVictory = last;
    this.intermission = last ? 2.8 : 2.0;
    if (!last) this.grantUpgrade();
  }

  private updateWaves(dt: number): void {
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.el.waveBanner.classList.remove('show');
    }
    if (this.intermission > 0) {
      this.intermission -= dt;
      if (this.intermission <= 0) {
        if (this.pendingVictory) {
          this.pendingVictory = false;
          this.endRun(true);
          return;
        }
        if (this.endless && this.pendingReopen >= 0) {
          this.setDistrictState(this.pendingReopen, 'available');
          this.pendingReopen = -1;
        }
        this.activeDistrict = -1;
        this.waveIndex = -1;
        this.spawnTimer = 0;
        this.roamTimer = 1.8;
      }
      return;
    }

    if (this.waveActive) {
      const waveNow = getWave(this.waveIndex, this.endless);
      // horde surge: once per wave when remaining yokai cross ~60%
      if (waveNow && !this.hordeTriggered && waveNow.horde > 0) {
        const remaining = this.enemies.activeCount + this.toSpawn.length;
        if (this.waveTotal > 0 && remaining <= this.waveTotal * 0.6) {
          this.hordeTriggered = true;
          for (let k = 0; k < waveNow.horde; k++) this.toSpawn.push('shambler');
          this.showNotice('YŌKAI SURGE', true, 2.0);
        }
      }
      if (this.toSpawn.length > 0) {
        this.spawnTimer -= dt;
        if (this.spawnTimer <= 0) {
          const kind = this.toSpawn[0]!;
          const cap = kind === 'brute' ? 5 : 10;
          if (this.enemies.activeCount >= cap) {
            this.spawnTimer = 0.25;
          } else {
            this.toSpawn.shift();
            const wave = getWave(this.waveIndex, this.endless);
            if (!wave) {
              this.waveActive = false;
              return;
            }
            const hp =
              kind === 'shambler'
                ? wave.shamblerHp
                : kind === 'spitter'
                  ? wave.spitterHp
                  : kind === 'crawler'
                    ? wave.crawlerHp
                    : kind === 'bloater'
                      ? wave.bloaterHp
                      : kind === 'screamer'
                        ? wave.screamerHp
                        : wave.bruteHp;
            const e = this.enemies.spawn(kind, hp, wave.speedMul, wave.dmgMul);
            if (e) {
              this.spawnTimer = kind === 'brute' ? 1.4 : rand(0.5, 0.9);
              if (kind === 'brute') {
                this.shakeAmt = Math.min(1.2, this.shakeAmt + 0.5);
                this.showNotice('SHUTEN-ONI INBOUND', true, 2.2);
              }
            } else {
              this.spawnTimer = 0.3;
            }
          }
        }
      }
      if (this.toSpawn.length === 0 && this.enemies.activeCount === 0) this.waveCleared();
      return;
    }

    // Free-roam supply drops + patrols between beacon breaches
    this.supplyTimer -= dt;
    if (this.supplyTimer <= 0 && this.supplyLife <= 0) this.spawnSupplyDrop();
    this.roamTimer -= dt;
    if (this.roamTimer <= 0 && this.enemies.activeCount < 6) {
      const progress = this.endless ? this.endlessWave % 5 : this.districtStates.filter((st) => st === 'cleared').length;
      const w = getWave(this.endless ? this.endlessWave : Math.min(4, progress), this.endless) ?? WAVES[0]!;
      const count = 1 + Math.floor(Math.random() * 2) + (progress >= 2 ? 1 : 0);
      for (let k = 0; k < count; k++) {
        const roll = Math.random();
        let kind: EnemyKind = 'shambler';
        if (progress >= 1 && roll < 0.3) kind = 'crawler';
        else if (progress >= 2 && roll > 0.8) kind = 'spitter';
        else if (progress >= 3 && roll > 0.72 && roll <= 0.8) kind = 'bloater';
        const hp =
          kind === 'shambler'
            ? w.shamblerHp
            : kind === 'spitter'
              ? w.spitterHp
              : kind === 'crawler'
                ? w.crawlerHp
                : kind === 'bloater'
                  ? w.bloaterHp
                  : kind === 'screamer'
                    ? w.screamerHp
                    : w.bruteHp;
        this.enemies.spawn(kind, hp, w.speedMul, w.dmgMul);
      }
      this.roamTimer = rand(6.5, 10);
    }
  }

  private updateVitals(dt: number): void {
    const p = this.player;
    if (p.hp > 0 && p.hp < this.maxHp && this.runTime - p.lastHurt > PLAYER.REGEN_DELAY) {
      p.hp = Math.min(this.maxHp, p.hp + PLAYER.REGEN_RATE * dt);
    }
    this.dmgFlash = Math.max(0, this.dmgFlash - dt * 2.3);
    this.comboT -= dt;
    if (this.comboT <= 0 && this.combo > 0) this.combo = 0;
    this.noticeT -= dt;
    if (this.noticeT <= 0 && this.el.notice.classList.contains('show')) this.el.notice.classList.remove('show');
    this.hitT -= dt;
    if (this.hitT <= 0 && this.hudCache.hitT > 0) {
      this.el.crosshair.classList.remove('hit', 'crit', 'kill');
    }
    this.hudCache.hitT = this.hitT;
    this.overdriveT = Math.max(0, this.overdriveT - dt);
    if (this.overdriveT <= 0 && this.el.buffOverdrive.classList.contains('show')) {
      this.el.buffOverdrive.classList.remove('show');
      this.showNotice('FURY CHARM FADES', false, 1.1);
    }
    this.multiT -= dt;
    if (this.multiT <= 0) this.multiCount = 0;
  }

  // ================================================================== banner/notice/feed

  private showBanner(o: { kicker: string; title: string; sub: string; mode: string }, duration: number): void {
    const el = this.el;
    el.waveKicker.textContent = o.kicker;
    el.waveTitle.textContent = o.title;
    el.waveSub.textContent = o.sub;
    el.waveBanner.classList.remove('boss', 'clear');
    if (o.mode) el.waveBanner.classList.add(o.mode);
    el.waveBanner.classList.remove('show');
    void el.waveBanner.offsetWidth;
    el.waveBanner.classList.add('show');
    this.bannerT = duration;
  }

  private showNotice(text: string, amber: boolean, duration: number): void {
    const el = this.el.notice;
    el.textContent = text;
    el.classList.toggle('amber', amber);
    el.classList.add('show');
    this.noticeT = duration;
  }

  private addFeed(label: string, pts: string, cls: string): void {
    const item = document.createElement('div');
    item.className = `feed-item ${cls}`.trim();
    const a = document.createElement('span');
    a.textContent = label;
    const b = document.createElement('span');
    b.className = 'pts';
    b.textContent = pts;
    item.append(a, b);
    this.el.killFeed.appendChild(item);
    while (this.el.killFeed.children.length > 5) this.el.killFeed.firstElementChild?.remove();
    window.setTimeout(() => item.remove(), 3650);
  }

  // ================================================================== HUD

  private updateOpenWorldHud(): void {
    const el = this.el;
    const p = this.player.pos;
    const c = this.hudCache;
    let secured = 0;
    for (let i = 0; i < this.districtStates.length; i++) if (this.districtStates[i] === 'cleared') secured++;
    const waveShown = this.endless ? (this.waveActive ? this.waveIndex + 1 : this.endlessWave + 1) : secured;
    if (waveShown !== c.wave) {
      c.wave = waveShown;
      el.waveNum.textContent = pad2(waveShown);
    }

    let nearestAvail = -1;
    let nearestD2 = Infinity;
    for (let i = 0; i < DISTRICTS.length; i++) {
      if (this.districtStates[i] !== 'available') continue;
      const d = DISTRICTS[i]!;
      const dx = d.x - p.x;
      const dz = d.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestD2) {
        nearestD2 = d2;
        nearestAvail = i;
      }
    }
    const nearDist = Math.sqrt(nearestD2);
    this.interactTarget =
      !this.waveActive && this.intermission <= 0 && nearestAvail >= 0 && nearDist < 3.8 ? nearestAvail : -1;
    const ik = this.interactTarget >= 0 ? String(this.interactTarget) : '';
    if (ik !== this.interactKey) {
      this.interactKey = ik;
      if (this.interactTarget >= 0) {
        el.interactName.textContent = `UNSEAL ${DISTRICTS[this.interactTarget]!.name}`;
        el.touchUse.textContent = `UNSEAL ${DISTRICTS[this.interactTarget]!.name}`;
        el.interact.classList.remove('hidden');
        el.touchUse.classList.add('show');
      } else {
        el.interact.classList.add('hidden');
        el.touchUse.classList.remove('show');
      }
    }

    let target: DistrictDef | null = null;
    if (this.waveActive) {
      const def = this.activeDistrict >= 0 ? DISTRICTS[this.activeDistrict] : undefined;
      const left = this.enemies.activeCount + this.toSpawn.length;
      el.objectiveKicker.textContent = 'SEAL ACTIVE';
      el.objectiveName.textContent = def?.name ?? 'AKANE PROVINCE';
      el.objectiveDist.textContent = '';
      el.objectiveSub.textContent = `PURIFY THE YŌKAI // ${pad2(left)} LEFT`;
    } else if (this.intermission > 0 && this.pendingVictory) {
      el.objectiveKicker.textContent = 'PROVINCE PURIFIED';
      el.objectiveName.textContent = 'AKANE RESTORED';
      el.objectiveDist.textContent = '';
      el.objectiveSub.textContent = '';
    } else if (nearestAvail >= 0) {
      target = DISTRICTS[nearestAvail]!;
      el.objectiveKicker.textContent = this.endless ? 'NEXT SEAL' : target.boss ? 'PRIORITY TARGET' : 'NEXT TARGET';
      el.objectiveName.textContent = target.name;
      el.objectiveDist.textContent = `${Math.round(nearDist)}m`;
      el.objectiveSub.textContent = target.boss ? 'GRAND TORII // PRESS E' : 'REACH SHRINE SEAL + PRESS E';
    } else if (this.intermission > 0) {
      el.objectiveKicker.textContent = 'STAND BY';
      el.objectiveName.textContent = 'SEAL RESTORED';
      el.objectiveDist.textContent = '';
      el.objectiveSub.textContent = 'REGROUP // NEXT SEAL INBOUND';
    } else {
      el.objectiveKicker.textContent = 'AKANE PROVINCE';
      el.objectiveName.textContent = 'AKANE AT PEACE';
      el.objectiveDist.textContent = '';
      el.objectiveSub.textContent = '';
    }

    if (target && !this.waveActive && this.intermission <= 0 && this.interactTarget < 0) {
      const dist = Math.round(nearDist);
      const v = this.tmpEnd.set(target.x, 2.6, target.z).project(this.camera);
      let sx = v.x;
      let sy = v.y;
      const behind = v.z > 1;
      if (behind) {
        sx = -sx;
        sy = -sy;
      }
      const onScreen = !behind && Math.abs(v.x) <= 0.9 && Math.abs(v.y) <= 0.78;
      const cx = clamp(sx, -0.9, 0.9);
      const cy = clamp(sy, -0.78, 0.78);
      const key = `${nearestAvail}|${Math.round(cx * 50)}|${Math.round(cy * 50)}|${dist}|${onScreen ? 1 : 0}`;
      if (key !== this.waypointKey) {
        this.waypointKey = key;
        el.waypoint.classList.remove('hidden');
        el.waypoint.style.left = `${(cx * 0.5 + 0.5) * 100}%`;
        el.waypoint.style.top = `${(-cy * 0.5 + 0.5) * 100}%`;
        el.waypointName.textContent = target.name;
        el.waypointDist.textContent = `${dist}m`;
        el.waypoint.classList.toggle('off', !onScreen);
      }
    } else if (this.waypointKey !== '') {
      this.waypointKey = '';
      el.waypoint.classList.add('hidden');
    }
  }

  private drawMinimap(dt: number): void {
    this.mapTimer -= dt;
    if (this.mapTimer > 0) return;
    this.mapTimer = 0.1;
    const ctx = this.mapCtx;
    const canvas = this.el.minimap;
    const W = canvas.width;
    const S = W / (WORLD.HALF * 2);
    const tx = (x: number) => (x + WORLD.HALF) * S;
    const tz = (z: number) => (z + WORLD.HALF) * S;
    ctx.clearRect(0, 0, W, W);
    // Parchment sheet with ink grid, indigo blocks and seal-coloured markers.
    ctx.fillStyle = '#EADCB9';
    ctx.fillRect(0, 0, W, W);
    ctx.strokeStyle = 'rgba(26, 23, 20, 0.2)';
    ctx.lineWidth = 1;
    for (const s2 of [-34, 0, 34]) {
      ctx.beginPath();
      ctx.moveTo(tx(s2), 0);
      ctx.lineTo(tx(s2), W);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, tz(s2));
      ctx.lineTo(W, tz(s2));
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(44, 70, 102, 0.55)';
    ctx.strokeStyle = 'rgba(26, 23, 20, 0.75)';
    ctx.lineWidth = 1;
    for (const b of BUILDINGS) {
      const bx = tx(b.x - b.w / 2);
      const bz = tz(b.z - b.d / 2);
      const bw = b.w * S;
      const bd = b.d * S;
      ctx.fillRect(bx, bz, bw, bd);
      ctx.strokeRect(bx + 0.5, bz + 0.5, Math.max(0, bw - 1), Math.max(0, bd - 1));
    }
    for (let i = 0; i < DISTRICTS.length; i++) {
      const d = DISTRICTS[i]!;
      const st = this.districtStates[i]!;
      const r = st === 'active' ? 4.2 : 3;
      ctx.fillStyle = st === 'cleared' ? '#5E7B3D' : st === 'active' ? '#C8963E' : '#C8402A';
      ctx.beginPath();
      ctx.arc(tx(d.x), tz(d.z), r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(26, 23, 20, 0.9)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    this.pickups.forEachActive((x, z, kind) => {
      ctx.fillStyle = kind === 'overdrive' ? '#C8963E' : '#2F8585';
      ctx.fillRect(tx(x) - 1.5, tz(z) - 1.5, 3, 3);
      ctx.strokeStyle = 'rgba(26, 23, 20, 0.8)';
      ctx.lineWidth = 0.75;
      ctx.strokeRect(tx(x) - 1.5, tz(z) - 1.5, 3, 3);
    });
    for (const e of this.enemies.enemies) {
      if (e.state === 'dying') continue;
      ctx.fillStyle =
        e.kind === 'brute' || e.kind === 'spitter' || e.kind === 'screamer'
          ? '#C8402A'
          : e.kind === 'bloater'
            ? '#C8963E'
            : '#5E7B3D';
      ctx.beginPath();
      ctx.arc(
        tx(e.pos.x),
        tz(e.pos.z),
        e.kind === 'brute' ? 3.2 : e.kind === 'bloater' ? 2.3 : 1.7,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    const px = tx(this.player.pos.x);
    const pz = tz(this.player.pos.z);
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(-this.player.yaw);
    ctx.beginPath();
    ctx.moveTo(0, -5.6);
    ctx.lineTo(4.2, 4.6);
    ctx.lineTo(0, 2.4);
    ctx.lineTo(-4.2, 4.6);
    ctx.closePath();
    ctx.strokeStyle = '#1A1714';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = '#C8402A';
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(26, 23, 20, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(0.75, 0.75, W - 1.5, W - 1.5);
  }

  private updateHud(dt: number): void {
    const el = this.el;
    const c = this.hudCache;
    const p = this.player;
    const w = this.weapon;

    // health
    const hp = Math.max(0, Math.ceil(p.hp));
    const hpPct = clamp(p.hp / this.maxHp, 0, 1) * 100;
    if (hp !== c.hp) {
      c.hp = hp;
      el.healthValue.textContent = String(hp);
      el.healthFill.style.width = `${clamp(hpPct, 0, 100)}%`;
      el.vitals.classList.toggle('warn', hpPct <= 60 && hpPct > 30);
      el.vitals.classList.toggle('crit', hpPct <= 30);
      el.healthStatus.textContent = hpPct > 60 ? 'STABLE' : hpPct > 30 ? 'DAMAGED' : 'CRITICAL';
      el.healthStatus.className = hpPct > 60 ? 'status-ok' : hpPct > 30 ? 'status-warn' : 'status-crit';
      el.body.dataset.low = hpPct <= 30 && hp > 0 && this.state === 'playing' ? 'true' : 'false';
    }

    // regen bar
    const regen = p.hp >= this.maxHp - 0.5 ? 1 : clamp((this.runTime - p.lastHurt) / PLAYER.REGEN_DELAY, 0, 1);
    const regenK = Math.round(regen * 50) / 50;
    if (regenK !== c.regen) {
      c.regen = regenK;
      el.regenFill.style.transform = `scaleX(${regenK})`;
      el.vitals.classList.toggle('regen', regenK >= 1 && p.hp < this.maxHp - 0.5);
    }

    // dash cooldown
    const dashK = Math.round((1 - clamp(this.dashCd / (DASH.COOLDOWN * this.upgrades.dashCd), 0, 1)) * 40) / 40;
    if (dashK !== c.dash) {
      c.dash = dashK;
      el.dashFill.style.transform = `scaleX(${dashK})`;
      el.vitals.classList.toggle('dash-ready', dashK >= 0.99);
      el.touchDash.classList.toggle('cooling', dashK < 0.99);
    }

    // overdrive buff chip
    const buffKey = this.overdriveT > 0 ? this.overdriveT.toFixed(1) : '';
    if (buffKey !== c.buff) {
      c.buff = buffKey;
      if (buffKey) {
        el.buffTimer.textContent = buffKey;
        el.buffOverdrive.classList.add('show');
      } else {
        el.buffOverdrive.classList.remove('show');
      }
    }

    // damage vignette
    const dmgK = Math.round(clamp(this.dmgFlash, 0, 1) * 50) / 50;
    if (dmgK !== c.dmg) {
      c.dmg = dmgK;
      el.damageVignette.style.opacity = String(dmgK * 0.9);
    }

    // weapon + ammo
    const def = w.def;
    if (def.id !== c.weapon) {
      c.weapon = def.id;
      el.weaponName.textContent = def.name;
      el.weaponMode.textContent = def.mode;
      el.ammoMax.textContent = String(def.mag);
      for (let i = 0; i < el.pips.length; i++) el.pips[i]!.style.display = i < def.mag ? '' : 'none';
    }
    const lowAmmo = Math.max(2, Math.ceil(def.mag * 0.25));
    if (w.ammo !== c.ammo) {
      c.ammo = w.ammo;
      el.ammoCurrent.textContent = String(w.ammo);
      const spent = def.mag - w.ammo;
      for (let i = 0; i < el.pips.length; i++) el.pips[i]!.classList.toggle('spent', i < spent);
      el.ammoPanel.classList.toggle('low', w.ammo <= lowAmmo && w.ammo > 0);
      el.ammoPanel.classList.toggle('empty', w.ammo === 0);
    }
    const stateKey = w.reloading ? 'reloading' : w.ammo === 0 ? 'empty' : w.ammo <= lowAmmo ? 'low' : 'ready';
    if (stateKey !== c.ammoKey) {
      c.ammoKey = stateKey;
      el.ammoState.textContent =
        stateKey === 'reloading' ? 'RELOADING…' : stateKey === 'empty' ? 'MAGAZINE EMPTY' : stateKey === 'low' ? 'LOW AMMO' : 'MAGAZINE READY';
    }
    const rp = Math.round(w.reloadProgress * 100);
    if (rp !== c.reload) {
      c.reload = rp;
      el.reloadFill.style.width = `${rp}%`;
    }
    if (w.reloading !== c.reloading) {
      c.reloading = w.reloading;
      el.crosshair.classList.toggle('reloading', w.reloading);
    }

    // crosshair
    const adsOn = w.adsAmount > 0.55 ? 1 : 0;
    if (adsOn !== c.ads) {
      c.ads = adsOn;
      el.crosshair.classList.toggle('ads', adsOn === 1);
    }
    const spread =
      lerp(def.hipSpread, def.adsSpread, w.adsAmount) +
      w.bloom * 0.85 +
      (this.playerSpeed > 1 ? def.moveSpread : 0) * (this.player.onGround ? 1 : 2);
    const gap = Math.round((5 + spread * 1500) * 2) / 2;
    if (gap !== c.gap) {
      c.gap = gap;
      el.crosshair.style.setProperty('--gap', `${gap}px`);
    }

    // open-world objectives, minimap, yokai
    this.updateOpenWorldHud();
    this.drawMinimap(dt);
    const enemyShown = this.enemies.activeCount + this.toSpawn.length;
    if (enemyShown !== c.enemies) {
      c.enemies = enemyShown;
      el.enemyCount.textContent = pad2(enemyShown);
    }

    // score / combo
    const scoreShown = Math.round(this.stats.score);
    if (scoreShown !== c.score) {
      c.score = scoreShown;
      el.score.textContent = formatScore(scoreShown);
    }
    const comboShown = Math.max(1, this.combo);
    if (comboShown !== c.combo) {
      c.combo = comboShown;
      el.combo.textContent = `x${comboShown}`;
    }
    const comboOn = this.combo > 1 && this.comboT > 0;
    if (comboOn !== c.comboOn) {
      c.comboOn = comboOn;
      el.combo.classList.toggle('on', comboOn);
    }
    const comboHot = this.combo >= 4 && this.comboT > 0;
    if (comboHot !== c.comboHot) {
      c.comboHot = comboHot;
      el.combo.classList.toggle('hot', comboHot);
    }

    // boss bar
    const boss = this.enemies.brute;
    if (boss) {
      const key = `${boss.id}`;
      if (key !== c.boss) {
        c.boss = key;
        el.bossBar.classList.add('show');
        el.bossName.textContent = 'SHUTEN-ONI';
      }
      const ratio = clamp(boss.hp / boss.maxHp, 0, 1);
      const phaseTag = boss.enraged ? ' // ENRAGED' : boss.phase2 ? ' // PHASE II' : '';
      const hpK = `${Math.round(ratio * 400)}|${boss.enraged ? 'E' : ''}|${boss.phase2 ? 'P2' : ''}`;
      if (hpK !== c.bossHp) {
        c.bossHp = hpK;
        el.bossFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
        el.bossHp.textContent = `${Math.ceil(ratio * 100)}%${phaseTag}`;
      }
    } else if (c.boss !== '') {
      c.boss = '';
      c.bossHp = '';
      el.bossBar.classList.remove('show');
    }

    // fps / quality
    if (this.fpsShown !== c.fps) {
      c.fps = this.fpsShown;
      el.fps.textContent = String(this.fpsShown);
    }
    if (this.quality.label !== c.quality) {
      c.quality = this.quality.label;
      el.qualityTag.textContent = this.quality.label;
    }
  }

  // ================================================================== frame

  private updatePerf(rawDt: number): void {
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.4) {
      this.fpsTimer = 0;
      this.fpsShown = clamp(Math.round(this.fpsEma), 0, 999);
    }
    // Ignore tab-switch / breakpoint stalls so they don't trigger a false downscale.
    if (rawDt <= 0 || rawDt > 0.25) return;
    this.perfAccum += rawDt;
    this.perfFrames++;
    if (this.perfFrames >= 30) {
      const avg = this.perfAccum / this.perfFrames;
      this.perfAccum = 0;
      this.perfFrames = 0;
      if (this.perfCool > 0) {
        this.perfCool--;
        return;
      }
      if (avg > 0.0185 && this.dprScale > 0.55) {
        this.dprScale = Math.max(0.55, this.dprScale - 0.12);
        this.applyDpr();
        this.perfCool = 1;
      } else if (avg < 0.0135 && this.dprScale < 1) {
        this.dprScale = Math.min(1, this.dprScale + 0.06);
        this.applyDpr();
        this.perfCool = 1;
      }
    }
  }

  private frame(rawDt: number): void {
    const dt = Math.min(0.05, Math.max(0.0001, rawDt));
    if (rawDt > 0 && rawDt < 0.5) {
      this.fpsEma = this.fpsEma === 0 ? 1 / rawDt : this.fpsEma * 0.92 + (1 / rawDt) * 0.08;
    }
    if (this.state !== 'paused' && this.state !== 'draft') this.elapsed += dt;

    switch (this.state) {
      case 'menu': {
        this.updateMenuCamera(dt);
        this.world.update(dt, this.elapsed, this.menuAnchor, 0);
        this.effects.update(dt);
        this.dread = damp(this.dread, 0.18, 1.6, dt);
        break;
      }
      case 'playing': {
        this.runTime += dt;
        const slowed = this.slowT > 0;
        if (slowed) this.slowT = Math.max(0, this.slowT - dt);
        const gdt = slowed ? dt * 0.35 : dt;
        this.fireBuffer = Math.max(0, this.fireBuffer - dt);
        this.updatePlayer(gdt);
        this.updateCamera(dt);

        const w = this.weapon;
        const def = w.def;
        const ads = this.aiming && !w.reloading && !this.sprinting;
        w.update(gdt, {
          ads,
          sprint: this.sprinting && !this.aiming && w.adsAmount < 0.5,
          move: clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.3),
          reloadMul: this.upgrades.reload,
        });

        if (this.firing && !w.reloading) {
          if (w.ammo <= 0) {
            if (def.auto || this.fireBuffer > 0) w.startReload();
          } else if ((def.auto || this.fireBuffer > 0) && w.canFire()) {
            this.shoot();
            this.fireBuffer = 0;
          }
        }

        this.enemies.update(gdt, this.elapsed, this.player.pos, this.player.vel);
        this.pickups.update(gdt, this.elapsed, this.player.pos, (kind) => this.onPickup(kind), this.upgrades.magnet);
        this.updateSupplyPillar(gdt);
        this.updateWaves(gdt);
        if (this.state === 'playing') {
          this.updateVitals(dt);
          this.effects.update(dt);
          this.world.update(dt, this.elapsed, this.player.pos, 0);
          this.updateHud(dt);
          this.updatePerf(rawDt);

          // dread climbs with nearby yokai, the Shuten-oni, and low health
          let nearest = 999;
          for (const e of this.enemies.enemies) {
            if (e.state === 'dying') continue;
            const d = Math.hypot(e.pos.x - this.player.pos.x, e.pos.z - this.player.pos.z);
            if (d < nearest) nearest = d;
          }
          const hpDread = clamp(1 - this.player.hp / 45, 0, 1);
          const nearDread = clamp(1 - (nearest - 3) / 20, 0, 1);
          const targetDread = clamp(
            Math.max(hpDread, nearDread * 0.85) + (this.enemies.brute ? 0.22 : 0) + (this.waveActive ? 0.1 : 0),
            0,
            1,
          );
          this.dread = damp(this.dread, targetDread, 2.2, dt);
          this.heartT -= dt;
          if (this.heartT <= 0 && (this.dread > 0.3 || this.player.hp <= 35)) {
            this.heartT = lerp(1.25, 0.46, clamp(this.dread, 0, 1)) * rand(0.88, 1.08);
            this.audio.heartbeat(clamp(0.35 + this.dread * 0.55 + (this.player.hp <= 30 ? 0.2 : 0), 0.2, 1));
          }
        }
        break;
      }
      case 'paused':
      case 'draft': {
        this.world.update(0, this.elapsed, this.player.pos, 0);
        break;
      }
      case 'over': {
        this.endT += dt;
        this.dmgFlash = Math.max(0, this.dmgFlash - dt * 1.6);
        this.dread = damp(this.dread, 0.82, 1.5, dt);
        this.effects.update(dt);
        this.world.update(dt, this.elapsed, this.player.pos, 0);
        const p = this.player.pos;
        const ang = Math.atan2(p.x, p.z) + 0.4 + this.endT * 0.07;
        const rad = 11.8;
        this.camera.position.set(Math.sin(ang) * rad, 3.7 + Math.sin(this.endT * 0.25) * 0.4, Math.cos(ang) * rad);
        this.camera.lookAt(0, 2.5, 0);
        this.camera.fov = damp(this.camera.fov, 52, 3, dt);
        this.camera.updateProjectionMatrix();
        break;
      }
    }

    const scoped = this.state === 'playing' && this.activeWeapon === 'rail' && this.weapon.adsAmount > 0.62 && !this.weapon.reloading;
    if (scoped !== this.scopeShown) {
      this.scopeShown = scoped;
      this.el.scopeOverlay.classList.toggle('on', scoped);
      this.el.crosshair.classList.toggle('scoped', scoped);
    }

    this.anime.render(this.scene, this.camera, this.elapsed, this.dread);
  }

  // ================================================================== debug helpers

  debugStart(endless = false): void {
    this.freeMouse = true;
    this.startRun(endless);
  }

  debugActivate(district: number): void {
    this.activateBeacon(district);
  }

  debugTeleport(x: number, z: number): void {
    this.player.pos.set(x, 0, z);
    this.player.vel.set(0, 0, 0);
    resolveCircle(this.player.pos, ARENA.PLAYER_RADIUS);
  }

  debugStop(): void {
    this.freeMouse = false;
    this.abortToTitle();
  }

  debugSpawn(kind: EnemyKind): void {
    const w = getWave(Math.max(0, this.waveIndex), true) ?? WAVES[0]!;
    const hp =
      kind === 'shambler'
        ? w.shamblerHp
        : kind === 'spitter'
          ? w.spitterHp
          : kind === 'crawler'
            ? w.crawlerHp
            : kind === 'bloater'
              ? w.bloaterHp
              : kind === 'screamer'
                ? w.screamerHp
                : w.bruteHp;
    this.enemies.spawn(kind, hp, 1, 1);
  }

  debugSetHp(hp: number): void {
    this.player.hp = clamp(hp, 1, this.maxHp);
  }

  debugEnd(win: boolean): void {
    this.endRun(win);
  }

  debugSetQuality(name: QualityName): void {
    this.applyQuality(name, false);
  }
}
