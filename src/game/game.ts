import * as THREE from 'three';
import { MobileShell } from '../mobile-shell';
import { AmmoStore, rollAmmoDrop, type AmmoKind } from './ammo';
import { AnimePass } from './anime';
import { AudioEngine } from './audio';
import { BUILDINGS, raycastCity, resolveCircle, spawnPointAround } from './city';
import { walkHeight } from './terrain';
import {
  ADS_TOGGLE_KEY,
  AMMO,
  AMMO_TYPES,
  ARENA,
  BEST_CAMPAIGN_KEY,
  BEST_ENDLESS_KEY,
  BEST_KEY,
  BTN_OPACITY_KEY,
  BTN_SCALE_KEY,
  COMBO_WINDOW,
  DASH,
  DISTRICTS,
  ELEMENT_RULES,
  ELEMENTS,
  effectiveQuality,
  ENERGY,
  FOV_KEY,
  getWave,
  INVERT_KEY,
  LEFT_FIRE_KEY,
  MAX_COMBO,
  MUSIC_KEY,
  OVERDRIVE,
  PLAYER,
  PROGRESS_KEY,
  QUALITY_KEY,
  SCORE,
  SENS_KEY,
  SFX_KEY,
  SHAKE_KEY,
  TOUCH,
  TOUCH_ADS_SENS_KEY,
  TOUCH_ASSIST_KEY,
  TOUCH_MODE_KEY,
  TOUCH_ONBOARDED_KEY,
  TOUCH_SENS_KEY,
  VIEW_MODE_KEY,
  WAKIZASHI,
  WAVES,
  WEAPON,
  WEAPON_ORDER,
  WEAPONS,
  WORLD,
  type AmmoType,
  type BeaconState,
  type DistrictDef,
  type ElementId,
  type QualityName,
  type QualitySettings,
  type TextureTier,
  type WeaponId,
} from './constants';
import { Avatar } from './avatar';
import { Effects } from './effects';
import { restoreEnergy, unlockedElements } from './elements';
import { EnemyManager, type Enemy, type EnemyKind } from './enemies';
import { PICKUP_HEAL, PICKUP_LIFETIME, Pickups, type PickupKind } from './pickups';
import { Powers, type PowerCastContext } from './powers';
import { createGlowTexture } from './textures';
import { ChaseCamera, THIRD_PERSON } from './thirdperson';
import { TouchControls, type TouchAction } from './touch';
import { DuelMode } from './duel/duel-mode';
import { emptyCommand, type DuelCommand } from './duel/commands';
import { clamp, damp, formatScore, formatTime, lerp, rand, randBell, yieldToMain } from './utils';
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


function collectEls() {
  const pips: HTMLElement[] = [];
  const ammoPips = $('ammo-pips');
  const maxMag = Math.max(...WEAPON_ORDER.map((id) => WEAPONS[id].mag));
  for (let i = 0; i < maxMag; i++) {
    const span = document.createElement('span');
    span.className = 'pip';
    ammoPips.appendChild(span);
    pips.push(span);
  }
  return {
    body: document.body,
    menu: $('menu'),
    pause: $('pause'),
    end: $('end'),
    boot: $('boot'),
    bootLabel: $('boot-label'),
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
    ammoReserve: $('ammo-reserve'),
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
    powerFlash: $('power-flash'),
    dreadEdge: $('dread-edge'),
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
    touchSensRange: $<HTMLInputElement>('touch-sens-range'),
    touchSensValue: $('touch-sens-value'),
    touchAdsRange: $<HTMLInputElement>('touch-ads-sens-range'),
    touchAdsValue: $('touch-ads-sens-value'),
    touchAssistToggle: $<HTMLInputElement>('touch-assist-toggle'),
    touchAssistValue: $('touch-assist-value'),
    adsModeGroup: $('ads-mode-group'),
    leftFireToggle: $<HTMLInputElement>('left-fire-toggle'),
    leftFireValue: $('left-fire-value'),
    btnScaleRange: $<HTMLInputElement>('btn-scale-range'),
    btnScaleValue: $('btn-scale-value'),
    btnOpacityRange: $<HTMLInputElement>('btn-opacity-range'),
    btnOpacityValue: $('btn-opacity-value'),
    touchModeGroup: $('touch-mode-group'),
    viewModeGroup: $('view-mode-group'),
    onboard: $('onboard'),
    btnOnboardDone: $('btn-onboard-done'),
    onboardIos: $('onboard-ios'),
    btnControls: $('btn-controls'),
    btnFullscreen: $('btn-fullscreen'),
    touchFireLeft: $('touch-fire-left'),
    elementHud: $('element-hud'),
    elementName: $('element-name'),
    elementEnergyFill: $('element-energy-fill'),
    elementCdLight: $('element-cd-light'),
    elementCdHeavy: $('element-cd-heavy'),
    elementCdMove: $('element-cd-move'),
    touchElementName: $('touch-element-name'),
    touchMoveName: $('touch-move-name'),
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
    pips,
  };
}

interface HudCache {
  hp: number;
  regen: number;
  ammo: number;
  ammoReserve: number;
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
  dreadEdge: number;
  element: string;
  energy: number;
  powerCds: string;
  powerFlash: boolean;
  castFlash: number;
}

/**
 * Neon Breach core: renderer, post-processing, player controller, wave logic and UI wiring.
 */
export class Game {
  private readonly canvas: HTMLCanvasElement;
  private renderer!: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private camera!: THREE.PerspectiveCamera;
  private anime!: AnimePass;
  private world!: World;
  private effects!: Effects;
  private arsenal!: Record<WeaponId, Weapon>;
  private activeWeapon: WeaponId = 'pulse';
  private readonly ammoStore = new AmmoStore();
  private killsSinceDrop = 0;
  private bladeHitT = -1;
  private bladeCombo = 0;
  private bladeComboT = 0;
  private bladeThird = false;
  private bladeArc = WAKIZASHI.ARC_DEG as number;
  private bladeDmg = 0;
  private hitStopT = 0;
  private readonly fxFocus = new THREE.Vector3();
  private enemies!: EnemyManager;
  private pickups!: Pickups;
  private readonly audio = new AudioEngine();
  private glowTex!: THREE.Texture;

  // settings / perf
  private quality: QualitySettings = effectiveQuality('ultra', false);
  private qualityName: QualityName = 'ultra';
  private qualitySaved = false;
  private textureTier: TextureTier = 'desktop';
  private dprScale = 1;
  private width = 1280;
  private height = 720;
  private bufferW = 1280;
  private bufferH = 720;
  private perfWindow: number[] = [];
  private perfWindowTime = 0;
  private perfCooldown = 0;
  private perfFastStreak = 0;
  private perfStep = 0;
  private perfSamples: number[] = [];
  private fpsEma = 60;
  private fpsTimer = 0;
  private fpsShown = 60;
  private perfEnabled = false;
  private perfEl: HTMLElement | null = null;
  private perfHudTimer = 0;
  private perfLastReport = {
    fps: 60,
    p50: 0,
    p95: 0,
    low1: 0,
    calls: 0,
    triangles: 0,
    points: 0,
    textures: 0,
    geometries: 0,
    programs: 0,
    dpr: 1,
    enemies: 0,
    quality: 'HIGH',
    bootMs: 0,
    longTasks: 0,
    dprScale: 1,
    bootStages: [] as Array<{ label: string; ms: number }>,
  };
  private perfLongTasks = 0;
  private bootMs = 0;
  private readonly bootStages: Array<{ label: string; ms: number }> = [];
  private initPromise: Promise<void> | null = null;
  private bootDone = false;
  private contextLost = false;
  private contextReloadArmed = false;
  private contextRecoverTimer = 0;
  private contextRetryTimer = 0;
  private contextRestoreExt: WEBGL_lose_context | null = null;

  // mobile / touch shell
  private shell!: MobileShell;
  private touchControls!: TouchControls;

  // Elemental Duel arena (plan.md milestones 1-3, reached with ?arena=1)
  private duel: DuelMode | null = null;
  private duelActive = false;
  private readonly duelArenaMode =
    typeof location !== 'undefined' && new URLSearchParams(location.search).get('arena') === '1';
  private readonly duelBrainDebug =
    typeof location !== 'undefined' && new URLSearchParams(location.search).get('brain') === '1';
  private readonly vfxGalleryMode =
    typeof location !== 'undefined' && new URLSearchParams(location.search).get('vfx') === '1';
  private vfxGalleryActive = false;
  private vfxGalleryT = 0;
  private vfxGalleryStep = 0;
  private readonly duelInput = { attack: false, guard: false, dodge: false, jump: false, lockOn: false };
  private touchModePref: 'auto' | 'on' | 'off' = 'auto';
  private touchSens = 1;
  private touchAdsSens: number = TOUCH.ADS_SENS_DEFAULT;
  private touchAssist = true;
  private adsToggle = false;
  private leftFire = true;
  private btnScale = 1;
  private btnOpacity = 1;
  private touchOnboarded = false;
  private touchAimHeld = false;
  private el!: ReturnType<typeof collectEls>;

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
  private powers!: Powers;
  private avatar!: Avatar;
  private readonly chase = new ChaseCamera();
  private thirdPerson = true;
  private keyPowerHeld = false;
  private touchPowerHeld = false;
  private powerHoldT = 0;
  private lastCastHold = 0;
  private powerReleasePending = false;
  private powerMovePending = false;
  private powerFlashT = 0;
  private castFlashT = 0;
  private castFlashColor = '255,255,255';
  private powerMoveT = 0;
  private powerMoveVx = 0;
  private powerMoveVz = 0;
  private glideT = 0;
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
  private supplyPillar!: THREE.Sprite;
  private supplyPillarMat!: THREE.SpriteMaterial;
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
  private mapCtx!: CanvasRenderingContext2D;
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
  private readonly tmpHand = new THREE.Vector3();
  private readonly tmpCastOrigin = new THREE.Vector3();
  private readonly tmpCastDir = new THREE.Vector3();
  private readonly tmpAimPoint = new THREE.Vector3();
  private readonly tmpAimDir = new THREE.Vector3();
  private readonly tmpCamA = new THREE.Vector3();
  private readonly menuAnchor = new THREE.Vector3(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z);
  // Flat woodblock pigments: teal (utility), gold (crits / breacher), vermilion (pulse tracer).
  private readonly colCyan = new THREE.Color(0x2f8585);
  private readonly colAmber = new THREE.Color(0xc8963e);
  private readonly colTracer = new THREE.Color(0xc8402a);
  private readonly colRail = new THREE.Color(0x2f8585);
  private readonly pierceSet = new Set<Enemy>();
  private hudCache!: HudCache;

  private get weapon(): Weapon {
    return this.arsenal[this.activeWeapon];
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.touchModePref = this.readTouchModePref();
    this.touchMode = this.touchModePref === 'on' ? true : this.touchModePref === 'off' ? false : this.detectTouch();
    this.textureTier = this.touchMode ? 'phone' : 'desktop';
    this.width = window.innerWidth;
    this.height = window.innerHeight;
  }

  /**
   * Cooperative boot: builds renderer, world, gameplay systems, DOM and controls across yielded
   * stages so no single main-thread task dominates. Idempotent; resolves once the loop is running.
   */
  init(onStage?: (label: string) => void): Promise<void> {
    if (!this.initPromise) this.initPromise = this.boot(onStage);
    return this.initPromise;
  }

  private async boot(onStage?: (label: string) => void): Promise<void> {
    const report = (label: string): void => {
      this.bootStages.push({ label, ms: Math.round(performance.now()) });
      onStage?.(label);
    };
    const stage = async (label: string): Promise<void> => {
      report(label);
      await yieldToMain();
    };

    // ---- 1. renderer, post-processing, camera
    await stage('WARMING THE ENGINE');
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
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
    this.renderer.info.autoReset = false;
    try {
      this.contextRestoreExt = this.renderer.getContext().getExtension('WEBGL_lose_context');
    } catch {
      this.contextRestoreExt = null;
    }
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.camera = new THREE.PerspectiveCamera(48, this.width / this.height, 0.06, 900);
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(7.4, 3.5, 17.6);
    this.scene.add(this.camera);
    this.anime = new AnimePass(this.renderer);
    this.glowTex = createGlowTexture();

    // ---- 2. world (self-staged: sky, ground, grass, city, landmarks, props, seals, night map)
    this.world = await createWorld(this.scene, this.renderer, {
      textureTier: this.textureTier,
      glowTex: this.glowTex,
      onStage: report,
    });

    // ---- 3. effects, weapon view-models, pickups
    await stage('SHAPING EFFECTS');
    this.effects = new Effects(this.scene, this.glowTex);
    await stage('BRUSHING WEAPONS');
    this.arsenal = {
      pulse: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.pulse, this.ammoStore),
      breacher: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.breacher, this.ammoStore),
      rail: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.rail, this.ammoStore),
      wakizashi: new Weapon(this.camera, this.glowTex, this.audio, WEAPONS.wakizashi, this.ammoStore),
    };
    for (const id of WEAPON_ORDER) this.arsenal[id].group.visible = false;
    await stage('SETTING OUT PICKUPS');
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

    // ---- 4. yokai textures, shared geometry and projectile pool
    await stage('SUMMONING YOKAI');
    this.enemies = new EnemyManager(this.scene, this.effects, this.audio, this.glowTex, {
      hurtPlayer: (amount, from) => this.hurtPlayer(amount, from),
      onKilled: (e, crit, byBlade) => this.onEnemyKilled(e, crit, byBlade),
      shake: (amount) => {
        this.shakeAmt = Math.min(1.2, this.shakeAmt + amount);
      },
      hitStop: (seconds) => {
        if (this.shakeEnabled) this.hitStopT = Math.max(this.hitStopT, seconds);
      },
      nudgeCamera: (_dx, _dz, strength) => {
        if (!this.shakeEnabled) return;
        this.shakeAmt = Math.min(1.2, this.shakeAmt + strength);
        this.recoilPitch = Math.min(0.05, this.recoilPitch + strength * 0.06);
      },
    });
    this.powers = new Powers(this.scene, this.camera, this.enemies, this.effects, this.audio, this.glowTex);
    this.powers.setVisible(false);
    this.powers.setThirdPerson(this.thirdPerson);
    this.avatar = new Avatar(this.glowTex);
    this.avatar.setWeapon(this.activeWeapon);
    this.scene.add(this.avatar.root);

    // ---- 5. DOM references, pips, persisted settings, audio prefs
    await stage('INKING THE HUD');
    this.el = collectEls();
    this.el.boot.addEventListener('click', () => {
      if (this.contextReloadArmed) window.location.reload();
    });
    this.mapCtx = this.el.minimap.getContext('2d')!;

    this.hudCache = {
      hp: -1,
      regen: -1,
      ammo: -1,
      ammoReserve: -1,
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
      dreadEdge: -1,
      element: '',
      energy: -1,
      powerCds: '',
      powerFlash: false,
      castFlash: -1,
    };

    await stage('READING THE LEDGER');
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
      if (q === 'ultra' || q === 'high' || q === 'turbo') {
        this.qualityName = q;
        this.qualitySaved = true;
      }
      const s = Number(localStorage.getItem(SENS_KEY));
      if (Number.isFinite(s) && s >= 0.3 && s <= 2.5) this.sens = s;
      const rawTouchSens = localStorage.getItem(TOUCH_SENS_KEY);
      const touchSens = rawTouchSens === null ? NaN : Number(rawTouchSens);
      if (Number.isFinite(touchSens)) this.touchSens = clamp(touchSens, TOUCH.LOOK_SENS_MIN, TOUCH.LOOK_SENS_MAX);
      const rawTouchAds = localStorage.getItem(TOUCH_ADS_SENS_KEY);
      const touchAds = rawTouchAds === null ? NaN : Number(rawTouchAds);
      if (Number.isFinite(touchAds)) this.touchAdsSens = clamp(touchAds, TOUCH.ADS_SENS_MIN, TOUCH.ADS_SENS_MAX);
      const rawAssist = localStorage.getItem(TOUCH_ASSIST_KEY);
      if (rawAssist !== null) this.touchAssist = rawAssist !== '0';
      const rawAdsToggle = localStorage.getItem(ADS_TOGGLE_KEY);
      if (rawAdsToggle !== null) this.adsToggle = rawAdsToggle === '1';
      const rawLeftFire = localStorage.getItem(LEFT_FIRE_KEY);
      if (rawLeftFire !== null) this.leftFire = rawLeftFire !== '0';
      const rawBtnScale = localStorage.getItem(BTN_SCALE_KEY);
      const btnScale = rawBtnScale === null ? NaN : Number(rawBtnScale);
      if (Number.isFinite(btnScale)) this.btnScale = clamp(btnScale, TOUCH.BTN_SCALE_MIN, TOUCH.BTN_SCALE_MAX);
      const rawBtnOpacity = localStorage.getItem(BTN_OPACITY_KEY);
      const btnOpacity = rawBtnOpacity === null ? NaN : Number(rawBtnOpacity);
      if (Number.isFinite(btnOpacity)) this.btnOpacity = clamp(btnOpacity, TOUCH.BTN_OPACITY_MIN, TOUCH.BTN_OPACITY_MAX);
      const rawOnboarded = localStorage.getItem(TOUCH_ONBOARDED_KEY);
      if (rawOnboarded !== null) this.touchOnboarded = rawOnboarded === '1';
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
      const viewMode = localStorage.getItem(VIEW_MODE_KEY);
      if (viewMode === 'first' || viewMode === 'third') this.thirdPerson = viewMode === 'third';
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
    // ---- 6. touch controls, mobile shell, UI wiring, quality, resize
    await stage('WIRING THE CONTROLS');
    this.touchControls = new TouchControls(this.canvas, {
      onTouchActivity: () => this.onTouchActivity(),
      onMove: (x, y) => {
        this.touchMoveX = x;
        this.touchMoveY = y;
      },
      onLook: (dx, dy) => this.applyTouchLook(dx, dy),
      onFirePress: () => {
        this.firing = true;
        this.fireBuffer = 0.16;
        this.audio.unlock();
      },
      onFireRelease: (remaining) => {
        if (remaining === 0) {
          this.firing = false;
          this.fireBuffer = 0;
        }
      },
      onAimDown: () => this.onTouchAimDown(),
      onAimUp: () => this.onTouchAimUp(),
      onTap: (action) => this.onTouchTap(action),
      onWeapon: (id) => this.switchWeapon(id),
      onElementCycle: () => this.cyclePowerElement(),
      onPowerDown: () => this.beginPowerHold('touch'),
      onPowerUp: () => this.endPowerHold('touch'),
      onPowerCancel: () => this.cancelPowerHold(),
      onElementMove: () => {
        this.powerMovePending = true;
      },
    });
    this.shell = new MobileShell({
      isTouchMode: () => this.touchMode,
      isPlaying: () => this.state === 'playing',
      onPauseRequested: () => this.pauseGame(),
      onLayoutChange: () => this.onResize(),
    });
    this.applyInputModeUi();
    this.setupSettingsUi();
    this.bindInput();
    this.updateContinueButton();
    this.applyQuality(this.qualityName, false);
    this.applyTouchPrefs();
    this.onResize();
    this.shell.refresh();

    // ---- 7. boot overlay, perf probe, first frame, menu camera, onboarding
    await stage('READY');
    this.bootMs = performance.now();
    this.bootDone = true;
    if (!this.contextLost) this.el.boot.classList.add('done');
    this.setupPerfProbe();
    this.lastTime = performance.now();
    this.updateMenuCamera(0.016);
    this.shell.refresh();
    if (this.duelArenaMode) this.startDuelArena();
    else if (this.vfxGalleryMode) this.startVfxGallery();
    else this.maybeShowOnboarding();
    const loop = (now: number) => {
      const raw = (now - this.lastTime) / 1000;
      this.lastTime = now;
      this.frame(raw);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private showBootOverlay(text: string): void {
    const boot = document.getElementById('boot');
    const label = document.getElementById('boot-label');
    if (label) label.textContent = text;
    if (boot) boot.classList.remove('done');
  }

  /** Mobile GPUs can drop the WebGL context on memory pressure or app switches. */
  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    if (this.contextLost) return;
    this.contextLost = true;
    this.contextReloadArmed = false;
    if (this.state === 'playing') this.pauseGame();
    this.showBootOverlay('RESTORING RENDERER');
    document.getElementById('boot')?.classList.remove('retry');
    window.clearTimeout(this.contextRecoverTimer);
    window.clearTimeout(this.contextRetryTimer);
    // Ask the browser to restore after a short grace period; most phones restore on their own.
    this.contextRecoverTimer = window.setTimeout(() => {
      if (!this.contextLost) return;
      try {
        if (this.renderer.getContext().isContextLost()) this.contextRestoreExt?.restoreContext();
      } catch {
        /* browser may refuse or already be restoring */
      }
    }, 900);
    this.contextRetryTimer = window.setTimeout(() => {
      if (!this.contextLost) return;
      this.contextReloadArmed = true;
      this.showBootOverlay('RENDERER STOPPED — TAP TO RELOAD');
      document.getElementById('boot')?.classList.add('retry');
    }, 6000);
  };

  private readonly handleContextRestored = (): void => {
    if (!this.contextLost) return;
    this.contextLost = false;
    this.contextReloadArmed = false;
    window.clearTimeout(this.contextRecoverTimer);
    window.clearTimeout(this.contextRetryTimer);
    this.anime?.invalidate();
    try {
      this.renderer.shadowMap.needsUpdate = true;
    } catch {
      /* renderer not ready yet */
    }
    if (this.effects) this.onResize();
    const boot = document.getElementById('boot');
    const label = document.getElementById('boot-label');
    if (this.bootDone) {
      boot?.classList.remove('retry');
      boot?.classList.add('done');
      if (label) label.textContent = 'READY';
    }
  };

  // ================================================================== settings

  private readTouchModePref(): 'auto' | 'on' | 'off' {
    try {
      const raw = localStorage.getItem(TOUCH_MODE_KEY);
      if (raw === 'on' || raw === 'off' || raw === 'auto') return raw;
    } catch {
      /* storage unavailable */
    }
    return 'auto';
  }

  private store(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  private setRangeFill(input: HTMLInputElement): void {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const v = Number(input.value);
    input.style.setProperty('--p', `${clamp((v - min) / Math.max(0.0001, max - min), 0, 1) * 100}%`);
  }

  private markSegmented(group: HTMLElement | null, dataKey: string, value: string): void {
    group?.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.classList.toggle('active', b.dataset[dataKey] === value);
    });
  }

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

    const syncSens = (): void => {
      el.sensRange.value = String(this.sens);
      el.sensValue.textContent = this.sens.toFixed(2);
      this.setRangeFill(el.sensRange);
    };
    const syncTouchSens = (): void => {
      el.touchSensRange.value = String(this.touchSens);
      el.touchSensValue.textContent = this.touchSens.toFixed(2);
      this.setRangeFill(el.touchSensRange);
    };
    const syncTouchAds = (): void => {
      el.touchAdsRange.value = String(this.touchAdsSens);
      el.touchAdsValue.textContent = this.touchAdsSens.toFixed(2);
      this.setRangeFill(el.touchAdsRange);
    };
    const syncBtnScale = (): void => {
      el.btnScaleRange.value = String(this.btnScale);
      el.btnScaleValue.textContent = this.btnScale.toFixed(2);
      this.setRangeFill(el.btnScaleRange);
    };
    const syncBtnOpacity = (): void => {
      el.btnOpacityRange.value = String(this.btnOpacity);
      el.btnOpacityValue.textContent = this.btnOpacity.toFixed(2);
      this.setRangeFill(el.btnOpacityRange);
    };

    syncSens();
    el.fovRange.value = String(this.fovSetting);
    el.fovValue.textContent = String(Math.round(this.fovSetting));
    this.setRangeFill(el.fovRange);

    el.musicRange.value = String(music);
    el.musicValue.textContent = String(Math.round(music));
    this.setRangeFill(el.musicRange);
    el.sfxRange.value = String(sfx);
    el.sfxValue.textContent = String(Math.round(sfx));
    this.setRangeFill(el.sfxRange);

    el.invertY.checked = this.invertY;
    el.invertYValue.textContent = this.invertY ? 'ON' : 'OFF';
    el.shakeToggle.checked = this.shakeEnabled;
    el.shakeValue.textContent = this.shakeEnabled ? 'ON' : 'OFF';

    syncTouchSens();
    syncTouchAds();
    el.touchAssistToggle.checked = this.touchAssist;
    el.touchAssistValue.textContent = this.touchAssist ? 'ON' : 'OFF';
    this.markSegmented(el.adsModeGroup, 'adsMode', this.adsToggle ? 'toggle' : 'hold');
    el.leftFireToggle.checked = this.leftFire;
    el.leftFireValue.textContent = this.leftFire ? 'ON' : 'OFF';
    syncBtnScale();
    syncBtnOpacity();
    this.markSegmented(el.touchModeGroup, 'touchMode', this.touchModePref);
    this.markSegmented(el.viewModeGroup, 'view', this.thirdPerson ? 'third' : 'first');

    el.sensRange.addEventListener('input', () => {
      this.sens = clamp(parseFloat(el.sensRange.value) || 1, 0.3, 2.5);
      el.sensValue.textContent = this.sens.toFixed(2);
      this.setRangeFill(el.sensRange);
      this.store(SENS_KEY, String(this.sens));
    });
    el.fovRange.addEventListener('input', () => {
      this.fovSetting = clamp(parseFloat(el.fovRange.value) || WEAPON.HIP_FOV, 70, 100);
      el.fovValue.textContent = String(Math.round(this.fovSetting));
      this.setRangeFill(el.fovRange);
      this.store(FOV_KEY, String(this.fovSetting));
    });
    el.musicRange.addEventListener('input', () => {
      const v = clamp(parseFloat(el.musicRange.value) || 0, 0, 100);
      el.musicValue.textContent = String(Math.round(v));
      this.setRangeFill(el.musicRange);
      this.audio.unlock();
      this.audio.setMusicVolume(v / 100);
      this.store(MUSIC_KEY, String(v));
    });
    el.sfxRange.addEventListener('input', () => {
      const v = clamp(parseFloat(el.sfxRange.value) || 0, 0, 100);
      el.sfxValue.textContent = String(Math.round(v));
      this.setRangeFill(el.sfxRange);
      this.audio.unlock();
      this.audio.setSfxVolume(v / 100);
      this.store(SFX_KEY, String(v));
    });
    el.invertY.addEventListener('change', () => {
      this.invertY = el.invertY.checked;
      el.invertYValue.textContent = this.invertY ? 'ON' : 'OFF';
      this.store(INVERT_KEY, this.invertY ? '1' : '0');
    });
    el.shakeToggle.addEventListener('change', () => {
      this.shakeEnabled = el.shakeToggle.checked;
      el.shakeValue.textContent = this.shakeEnabled ? 'ON' : 'OFF';
      if (!this.shakeEnabled) this.shakeAmt = 0;
      this.store(SHAKE_KEY, this.shakeEnabled ? '1' : '0');
    });

    // touch-only feel settings
    el.touchSensRange.addEventListener('input', () => {
      this.touchSens = clamp(parseFloat(el.touchSensRange.value) || 1, TOUCH.LOOK_SENS_MIN, TOUCH.LOOK_SENS_MAX);
      el.touchSensValue.textContent = this.touchSens.toFixed(2);
      this.setRangeFill(el.touchSensRange);
      this.store(TOUCH_SENS_KEY, String(this.touchSens));
    });
    el.touchAdsRange.addEventListener('input', () => {
      this.touchAdsSens = clamp(parseFloat(el.touchAdsRange.value) || TOUCH.ADS_SENS_DEFAULT, TOUCH.ADS_SENS_MIN, TOUCH.ADS_SENS_MAX);
      el.touchAdsValue.textContent = this.touchAdsSens.toFixed(2);
      this.setRangeFill(el.touchAdsRange);
      this.store(TOUCH_ADS_SENS_KEY, String(this.touchAdsSens));
    });
    el.touchAssistToggle.addEventListener('change', () => {
      this.touchAssist = el.touchAssistToggle.checked;
      el.touchAssistValue.textContent = this.touchAssist ? 'ON' : 'OFF';
      this.store(TOUCH_ASSIST_KEY, this.touchAssist ? '1' : '0');
    });
    el.adsModeGroup.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest('button[data-ads-mode]') as HTMLButtonElement | null;
      if (!btn) return;
      const mode = btn.dataset.adsMode;
      if (mode !== 'hold' && mode !== 'toggle') return;
      this.adsToggle = mode === 'toggle';
      this.markSegmented(el.adsModeGroup, 'adsMode', mode);
      this.store(ADS_TOGGLE_KEY, this.adsToggle ? '1' : '0');
      if (this.aiming && !this.touchAimHeld) {
        this.aiming = false;
        this.touchControls.setAimActive(false);
      }
    });
    el.leftFireToggle.addEventListener('change', () => {
      this.leftFire = el.leftFireToggle.checked;
      el.leftFireValue.textContent = this.leftFire ? 'ON' : 'OFF';
      this.store(LEFT_FIRE_KEY, this.leftFire ? '1' : '0');
      this.applyTouchPrefs();
    });
    el.btnScaleRange.addEventListener('input', () => {
      this.btnScale = clamp(parseFloat(el.btnScaleRange.value) || 1, TOUCH.BTN_SCALE_MIN, TOUCH.BTN_SCALE_MAX);
      el.btnScaleValue.textContent = this.btnScale.toFixed(2);
      this.setRangeFill(el.btnScaleRange);
      this.store(BTN_SCALE_KEY, String(this.btnScale));
      this.applyTouchPrefs();
    });
    el.btnOpacityRange.addEventListener('input', () => {
      this.btnOpacity = clamp(parseFloat(el.btnOpacityRange.value) || 1, TOUCH.BTN_OPACITY_MIN, TOUCH.BTN_OPACITY_MAX);
      el.btnOpacityValue.textContent = this.btnOpacity.toFixed(2);
      this.setRangeFill(el.btnOpacityRange);
      this.store(BTN_OPACITY_KEY, String(this.btnOpacity));
      this.applyTouchPrefs();
    });
    el.touchModeGroup.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest('button[data-touch-mode]') as HTMLButtonElement | null;
      if (!btn) return;
      const mode = btn.dataset.touchMode;
      if (mode !== 'auto' && mode !== 'on' && mode !== 'off') return;
      this.touchModePref = mode;
      this.store(TOUCH_MODE_KEY, mode);
      this.markSegmented(el.touchModeGroup, 'touchMode', mode);
      if (mode === 'on') this.setInputMode(true);
      else if (mode === 'off') this.setInputMode(false);
      else this.setInputMode(this.detectTouch());
    });

    el.viewModeGroup.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest('button[data-view]') as HTMLButtonElement | null;
      if (!btn) return;
      const view = btn.dataset.view;
      if (view !== 'first' && view !== 'third') return;
      this.audio.unlock();
      this.audio.uiClick();
      this.setViewMode(view === 'third', true);
    });

    const onQualityClick = (ev: Event) => {
      const btn = (ev.target as HTMLElement).closest('button[data-quality]') as HTMLButtonElement | null;
      if (!btn) return;
      const name = btn.dataset.quality as QualityName | undefined;
      if (name !== 'ultra' && name !== 'high' && name !== 'turbo') return;
      this.audio.unlock();
      this.audio.uiClick();
      this.applyQuality(name, true);
    };
    el.menuQuality.addEventListener('click', onQualityClick);
    el.pauseQuality.addEventListener('click', onQualityClick);
  }

  private applyTouchPrefs(): void {
    const root = document.documentElement;
    root.style.setProperty('--btn-scale', String(this.btnScale));
    root.style.setProperty('--btn-opacity', String(this.btnOpacity));
    this.el.touchFireLeft?.classList.toggle('off', !this.leftFire);
    this.touchControls?.setAimActive(this.aiming);
  }

  private applyInputModeUi(): void {
    document.body.classList.toggle('touch', this.touchMode);
    const note = document.querySelector('.lock-note div');
    if (note) {
      note.textContent = this.touchMode
        ? 'TOUCH CONTROLS // LEFT STICK MOVE · DRAG TO LOOK · FIRE L / R'
        : 'CLICK TO LOCK MOUSE';
    }
    this.markSegmented(this.el.touchModeGroup, 'touchMode', this.touchModePref);
    this.el.touchFireLeft?.classList.toggle('off', !this.leftFire);
    this.touchControls?.setEnabled(this.touchMode && this.state === 'playing' && !this.shell.isPortrait());
  }

  /**
   * Switch input mode. Touch mode applies the phone quality overlay and shows touch UI;
   * mouse mode keeps desktop controls, pointer lock and desktop visuals.
   */
  private setInputMode(touch: boolean): void {
    if (this.touchMode === touch) {
      this.applyInputModeUi();
      return;
    }
    this.touchMode = touch;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
    if (touch) {
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    } else {
      this.touchControls.reset();
      this.firing = false;
      this.fireBuffer = 0;
      this.aiming = false;
    }
    this.applyQuality(this.qualityName, false);
    this.applyInputModeUi();
    this.applyTouchPrefs();
    this.shell.refresh();
    if (!touch && this.state === 'playing' && !this.freeMouse) this.requestLock();
  }

  private onTouchActivity(): void {
    this.audio.unlock();
    if (this.touchMode) return;
    if (this.touchModePref === 'off') return;
    this.setInputMode(true);
  }

  private onTouchAimDown(): void {
    if (this.weapon.isMelee) return;
    this.touchAimHeld = true;
    this.aiming = this.adsToggle ? !this.aiming : true;
    this.touchControls.setAimActive(this.aiming);
  }

  private onTouchAimUp(): void {
    this.touchAimHeld = false;
    if (!this.adsToggle) {
      this.aiming = false;
      this.touchControls.setAimActive(false);
    }
  }

  private onTouchTap(action: TouchAction): void {
    if (this.state !== 'playing') return;
    switch (action) {
      case 'jump':
        this.jumpBuffer = 0.13;
        break;
      case 'reload':
        this.weapon.startReload();
        break;
      case 'dash':
        this.tryDash();
        break;
      case 'shove':
        this.tryMelee();
        break;
      case 'use':
        this.tryActivateBeacon();
        break;
      case 'pause':
        this.pauseGame();
        break;
      case 'upgrade':
        this.showUpgradeDraft();
        break;
    }
  }

  private isIosBrowser(): boolean {
    const ua = navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
    if (!ios) return false;
    const standalone =
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
    return !standalone;
  }

  private maybeShowOnboarding(): void {
    if (!this.touchMode || this.touchOnboarded || this.state !== 'menu') return;
    this.showOnboarding();
  }

  private showOnboarding(): void {
    if (!this.touchMode) return;
    this.el.onboardIos.classList.toggle('hidden', !this.isIosBrowser());
    this.el.onboard.classList.remove('hidden');
    this.el.onboard.setAttribute('aria-hidden', 'false');
  }

  private closeOnboarding(): void {
    this.el.onboard.classList.add('hidden');
    this.el.onboard.setAttribute('aria-hidden', 'true');
    if (!this.touchOnboarded) {
      this.touchOnboarded = true;
      this.store(TOUCH_ONBOARDED_KEY, '1');
    }
  }

  applyQuality(name: QualityName, persist: boolean): void {
    const q = effectiveQuality(name, this.touchMode);
    this.qualityName = name;
    this.quality = q;
    this.renderer.shadowMap.enabled = q.shadow > 0;
    this.world.setQuality(q);
    this.anime.setQuality(q);
    this.enemies.setQuality(q);
    this.effects.particleScale = q.particleScale;
    this.powers?.setQuality(q);
    this.avatar?.setQuality(q);
    this.dprScale = 1;
    this.perfWindow = [];
    this.perfWindowTime = 0;
    this.perfCooldown = 1.5;
    this.perfFastStreak = 0;
    this.perfStep = 0;
    this.applyDpr();
    this.el.qualityTag.textContent = q.label;
    this.markSegmented(this.el.menuQuality, 'quality', name);
    this.markSegmented(this.el.pauseQuality, 'quality', name);
    if (persist) {
      this.qualitySaved = true;
      this.store(QUALITY_KEY, name);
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
    this.avatar?.setViewport(this.bufferH);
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

  private rotateView(yawDelta: number, pitchDelta: number, swayX: number, swayY: number): void {
    this.player.yaw -= yawDelta;
    const pitchSign = this.invertY ? -1 : 1;
    this.player.pitch = clamp(this.player.pitch - pitchDelta * pitchSign, -1.45, 1.45);
    this.weapon.addSway(swayX, swayY);
  }

  private applyLookDelta(mx: number, my: number, scale = 1): void {
    const zoom = lerp(1, 0.6, this.weapon.adsAmount);
    const k = WEAPON.BASE_SENS * this.sens * zoom * scale;
    this.rotateView(mx * k, my * k, mx, my);
  }

  /** Touch look: independent touch sensitivity + ADS multiplier, with optional reticle friction. */
  private applyTouchLook(dx: number, dy: number): void {
    if (this.state !== 'playing') return;
    let k = TOUCH.LOOK_BASE * this.touchSens;
    if (this.aiming) k *= this.touchAdsSens;
    if (this.touchAssist) k *= this.touchAssistFriction();
    this.rotateView(dx * k, dy * k, dx * 0.5, dy * 0.5);
  }

  /**
   * Reticle friction for touch: slows look deltas near a live yokai's body/crit sphere.
   * Returns a scale in [1 - ASSIST_STRENGTH, 1]; never moves the camera on its own.
   */
  private touchAssistFriction(): number {
    const list = this.enemies?.enemies;
    if (!list || list.length === 0) return 1;
    const p = this.player;
    const cp = Math.cos(p.pitch);
    const sp = Math.sin(p.pitch);
    const sy = Math.sin(p.yaw);
    const cy = Math.cos(p.yaw);
    const fx = -sy * cp;
    const fy = sp;
    const fz = -cy * cp;
    const px = p.pos.x;
    const py = this.camGroundY + p.pos.y + ARENA.EYE_HEIGHT;
    const pz = p.pos.z;
    const rangeSq = TOUCH.ASSIST_RANGE * TOUCH.ASSIST_RANGE;
    const bodyCone = TOUCH.ASSIST_CONE_BODY;
    const critCone = TOUCH.ASSIST_CONE_CRIT;
    let origin: THREE.Vector3 | undefined;
    let look: THREE.Vector3 | undefined;
    const blockedByBuilding = (dist: number): boolean => {
      origin ??= new THREE.Vector3(px, py, pz);
      look ??= new THREE.Vector3(fx, fy, fz);
      const hit = raycastCity(origin, look, dist);
      return hit !== null && hit.kind === 'building' && hit.t < dist - 0.3;
    };
    let best = 1;
    for (const e of list) {
      if (e.state === 'dying') continue;
      const ex = e.pos.x - px;
      const ez = e.pos.z - pz;
      if (ex * ex + ez * ez > rangeSq) continue;
      const baseY = e.group.position.y + e.hitBaseY;
      // body centre
      let vx = ex;
      let vy = baseY + e.bodyY - py;
      let vz = ez;
      const bodyDist = Math.hypot(vx, vy, vz);
      let inv = 1 / Math.max(0.0001, bodyDist);
      let dot = clamp((vx * fx + vy * fy + vz * fz) * inv, -1, 1);
      let angle = Math.acos(dot);
      if (angle < bodyCone) {
        const scale = 1 - TOUCH.ASSIST_STRENGTH * (1 - angle / bodyCone);
        if (scale < best && !blockedByBuilding(bodyDist)) best = scale;
      }
      // crit (head) centre, offset forward along enemy yaw
      vx = ex + Math.sin(e.yaw) * e.critFwd;
      vy = baseY + e.critY - py;
      vz = ez + Math.cos(e.yaw) * e.critFwd;
      const critDist = Math.hypot(vx, vy, vz);
      inv = 1 / Math.max(0.0001, critDist);
      dot = clamp((vx * fx + vy * fy + vz * fz) * inv, -1, 1);
      angle = Math.acos(dot);
      if (angle < critCone) {
        const scale = 1 - TOUCH.ASSIST_STRENGTH * (1 - angle / critCone);
        if (scale < best && !blockedByBuilding(critDist)) best = scale;
      }
    }
    return best;
  }

  /** Combined keyboard + left-stick input; forward/strafe in [-1, 1], vector clamped to unit length. */
  private moveInput(): { forward: number; strafe: number; magnitude: number } {
    const k = this.keys;
    let forward = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    let strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    if (this.touchMode) {
      forward += this.touchMoveY;
      strafe += this.touchMoveX;
    }
    const mag = Math.hypot(forward, strafe);
    if (mag > 1) {
      forward /= mag;
      strafe /= mag;
    }
    return { forward, strafe, magnitude: Math.min(1, mag) };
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
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.audio.suspend();
        if (this.state === 'playing' && !this.freeMouse) this.pauseGame();
      } else if (this.state === 'playing') {
        this.audio.resume();
      }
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
      if (!this.el.onboard.classList.contains('hidden')) {
        if (e.code === 'Escape') this.closeOnboarding();
        return;
      }
      if (e.code === 'Escape') {
        if (this.state === 'playing') {
          if (this.freeMouse || this.touchMode || (this.duelActive && document.pointerLockElement !== this.canvas)) {
            this.pauseGame();
          } else document.exitPointerLock();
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
      if (this.duelActive) {
        if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
        this.keys.add(e.code);
        if (e.code === 'Tab' && !e.repeat) this.duelInput.lockOn = true;
        if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyQ') && !e.repeat) {
          this.duelInput.dodge = true;
        }
        if (e.code === 'Space' && !e.repeat) this.duelInput.jump = true;
        if (e.code === 'KeyR' && !e.repeat) {
          this.duel?.resetFight();
          this.showNotice('FIGHT RESET', false, 1.0);
        }
        if (e.code === 'KeyM' && !e.repeat) {
          const muted = this.audio.toggleMute();
          this.showNotice(muted ? 'AUDIO MUTED' : 'AUDIO ON', true, 1.2);
        }
        return;
      }
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'Space' && !e.repeat) this.jumpBuffer = 0.13;
      if (e.code === 'KeyR' && !e.repeat) this.weapon.startReload();
      if (e.code === 'Digit1' && !e.repeat) this.switchWeapon('pulse');
      if (e.code === 'Digit2' && !e.repeat) this.switchWeapon('breacher');
      if (e.code === 'Digit3' && !e.repeat) this.switchWeapon('rail');
      if (e.code === 'Digit4' && !e.repeat) this.switchWeapon('wakizashi');
      if (e.code === 'Digit5' && !e.repeat) this.selectPowerElement('water');
      if (e.code === 'Digit6' && !e.repeat) this.selectPowerElement('wind');
      if (e.code === 'Digit7' && !e.repeat) this.selectPowerElement('fire');
      if (e.code === 'Digit8' && !e.repeat) this.selectPowerElement('earth');
      if (e.code === 'KeyX' && !e.repeat) this.cyclePowerElement();
      if (e.code === 'KeyC' && !e.repeat) this.beginPowerHold('key');
      if (e.code === 'KeyV' && !e.repeat) this.powerMovePending = true;
      if (e.code === 'KeyQ' && !e.repeat) this.tryDash();
      if (e.code === 'KeyE' && !e.repeat) this.tryActivateBeacon();
      if (e.code === 'KeyF' && !e.repeat) this.tryMelee();
      if (e.code === 'KeyU' && !e.repeat) this.showUpgradeDraft();
      if (e.code === 'KeyM' && !e.repeat) {
        const muted = this.audio.toggleMute();
        this.showNotice(muted ? 'AUDIO MUTED' : 'AUDIO ON', true, 1.2);
      }
      if (e.code === 'KeyT' && !e.repeat) this.toggleViewMode();
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyC') this.endPowerHold('key');
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.touchControls.reset();
      this.resetDuelInput();
      this.cancelPowerHold();
      this.firing = false;
      this.fireBuffer = 0;
      this.aiming = false;
      this.touchAimHeld = false;
      this.touchControls.setAimActive(false);
      if (this.touchMode && this.state === 'playing' && !this.freeMouse) this.pauseGame();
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
        if (this.state !== 'playing' || this.duelActive || !this.pointerActive() || this.touchMode || Math.abs(e.deltaY) < 1) return;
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
      if (this.duelActive) {
        const k = WEAPON.BASE_SENS * this.sens * 1.35;
        this.duel?.followCam.look(mx * k, my * k);
        return;
      }
      this.applyLookDelta(mx, my, 1);
    });

    document.addEventListener('mousedown', (e) => {
      if (this.state !== 'playing') return;
      if (this.duelActive) {
        if (this.touchMode) return;
        if (!this.pointerActive() && !this.freeMouse) {
          this.requestLock();
          return;
        }
        if (e.button === 0) {
          this.duelInput.attack = true;
          this.audio.unlock();
        } else if (e.button === 2) {
          this.duelInput.guard = true;
        }
        return;
      }
      if (this.touchMode) {
        // Hybrid devices: a real mouse click on the arena returns to mouse controls.
        if (this.touchModePref === 'auto' && e.target === this.canvas) this.setInputMode(false);
        return;
      }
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
      if (this.touchMode) return;
      if (this.duelActive) {
        if (e.button === 2) this.duelInput.guard = false;
        return;
      }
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
    const playUi = (fn: () => void) => (e: Event) => {
      this.shell.enterPlayShell();
      ui(fn)(e);
    };
    el.btnStart.addEventListener('click', playUi(() => {
      if (this.duelArenaMode) this.startDuelArena();
      else this.startRun(false);
    }));
    el.btnContinue.addEventListener('click', playUi(() => this.startRun(false, true)));
    el.btnEndless.addEventListener('click', playUi(() => this.startRun(true)));
    el.btnResume.addEventListener('click', playUi(() => this.resumeFromUi()));
    el.btnUpgrade.addEventListener('click', ui(() => this.showUpgradeDraft()));
    el.btnRestartPause.addEventListener('click', playUi(() => {
      if (this.duelActive) this.startDuelArena();
      else this.startRun(this.endless);
    }));
    el.btnQuit.addEventListener('click', ui(() => this.abortToTitle()));
    el.btnAgain.addEventListener('click', playUi(() => this.startRun(this.endless)));
    el.btnEndlessEnd.addEventListener('click', playUi(() => this.startRun(true)));
    el.btnToTitle.addEventListener('click', ui(() => this.abortToTitle()));
    el.btnControls.addEventListener('click', ui(() => this.showOnboarding()));
    el.btnFullscreen.addEventListener('click', ui(() => this.shell.enterPlayShell()));
    el.btnOnboardDone.addEventListener('click', ui(() => this.closeOnboarding()));
    el.pause.addEventListener('mousedown', (e) => {
      // clicking the dark backdrop resumes, same as the resume button (mouse only)
      if (e.target === el.pause && this.state === 'paused' && !this.touchMode) {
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

  // ================================================================== elemental duel arena

  private resetDuelInput(): void {
    this.duelInput.attack = false;
    this.duelInput.guard = false;
    this.duelInput.dodge = false;
    this.duelInput.jump = false;
    this.duelInput.lockOn = false;
  }

  /** Enter the third-person duel test arena (`?arena=1`). */
  private startDuelArena(): void {
    this.powers?.reset(['water']);
    this.powers?.setVisible(false);
    this.cancelPowerHold();
    if (!this.duel) {
      this.duel = new DuelMode({
        scene: this.scene,
        camera: this.camera,
        effects: this.effects,
        audio: this.audio,
        brainDebug: this.duelBrainDebug,
        notice: (text, amber, duration) => this.showNotice(text, amber, duration),
        banner: (kicker, title, sub, mode) => this.showBanner({ kicker, title, sub, mode: mode ?? '' }, 3.2),
        onPlayerHurt: (amount) => {
          this.dmgFlash = clamp(this.dmgFlash + clamp(amount / 40, 0.2, 1), 0, 1);
          this.stats.damageTaken += amount;
        },
        shake: (amount) => {
          if (this.shakeEnabled) this.shakeAmt = Math.min(1.2, this.shakeAmt + amount);
        },
      });
    }
    const el = this.el;
    this.enemies.clear();
    this.pickups.reset();
    this.effects.clear();
    for (const id of WEAPON_ORDER) {
      this.arsenal[id].group.visible = false;
      this.arsenal[id].reset();
    }
    this.keys.clear();
    this.touchControls.reset();
    this.touchControls.setEnabled(false);
    this.touchControls.setUse(null);
    this.firing = false;
    this.aiming = false;
    this.sprinting = false;
    this.resetDuelInput();
    this.duelActive = true;
    this.endless = false;
    this.runTime = 0;
    this.stats = { score: 0, kills: 0, critKills: 0, shots: 0, hits: 0, bestCombo: 1, damageTaken: 0, time: 0 };
    this.shakeAmt = 0;
    this.dmgFlash = 0;
    this.hitStopT = 0;
    this.dread = 0.2;
    el.killFeed.replaceChildren();
    el.waveBanner.classList.remove('show', 'boss', 'clear');
    el.notice.classList.remove('show');
    el.bossBar.classList.remove('show');
    el.pause.classList.add('hidden');
    el.end.classList.add('hidden');
    el.menu.classList.add('hidden');
    el.draft.classList.add('hidden');
    el.pause.setAttribute('aria-hidden', 'true');
    el.end.setAttribute('aria-hidden', 'true');
    el.menu.setAttribute('aria-hidden', 'true');
    el.draft.setAttribute('aria-hidden', 'true');
    el.body.dataset.state = 'playing';
    el.body.dataset.low = 'false';
    el.body.classList.add('duel-mode');
    this.camera.fov = 58;
    this.camera.updateProjectionMatrix();
    this.state = 'playing';
    this.duel.resetFight();
    this.audio.unlock();
    this.audio.startMusic();
    this.audio.resume();
    this.shell.refresh();
    this.lastTime = performance.now();
    this.showNotice('CLICK TO LOCK MOUSE · TAB TO LOCK-ON', false, 4.0);
  }

  private stopDuel(): void {
    if (!this.duelActive) return;
    this.duelActive = false;
    this.duel?.dispose();
    this.duel = null;
    this.resetDuelInput();
    this.shakeAmt = 0;
    this.dmgFlash = 0;
    this.el.body.classList.remove('duel-mode');
    this.el.hud.classList.remove('hidden');
  }

  private buildDuelCommand(): DuelCommand {
    const k = this.keys;
    const moveX = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const moveZ = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const inp = this.duelInput;
    const cmd: DuelCommand = {
      ...emptyCommand(),
      moveX: clamp(moveX, -1, 1),
      moveZ: clamp(moveZ, -1, 1),
      attack: inp.attack,
      guard: inp.guard,
      dodge: inp.dodge,
      jump: inp.jump,
      lockOn: inp.lockOn,
    };
    inp.attack = false;
    inp.dodge = false;
    inp.jump = false;
    inp.lockOn = false;
    return cmd;
  }

  // ================================================================== state changes

  startRun(endless = false, continueCampaign = false): void {
    const el = this.el;
    this.stopDuel();
    this.endless = endless;
    this.audio.unlock();
    this.audio.startMusic();
    this.enemies.clear();
    this.pickups.reset();
    this.effects.clear();
    this.ammoStore.reset();
    this.killsSinceDrop = 0;
    this.bladeHitT = -1;
    this.bladeCombo = 0;
    this.bladeComboT = 0;
    this.bladeThird = false;
    this.hitStopT = 0;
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
    this.touchControls.setUse(null);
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
    const clearedDistricts = endless ? 4 : this.savedProgress.filter((i) => i >= 0 && i < 4).length;
    this.powers.reset(unlockedElements(clearedDistricts, endless));
    this.powers.setVisible(true);
    this.cancelPowerHold();
    this.powerFlashT = 0;
    this.castFlashT = 0;
    this.powerMoveT = 0;
    this.powerMoveVx = 0;
    this.powerMoveVz = 0;
    this.glideT = 0;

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
    this.touchControls.reset();
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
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
      ammoReserve: -1,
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
      dreadEdge: -1,
      element: '',
      energy: -1,
      powerCds: '',
      powerFlash: false,
      castFlash: -1,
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
    this.touchControls.setEnabled(this.touchMode && !this.shell.isPortrait());
    this.shell.refresh();
    this.audio.resume();
    this.lastTime = performance.now();
    if (!this.freeMouse && !this.touchMode) this.requestLock();
    if (this.touchMode && this.shell.isPortrait() && this.state === 'playing') this.pauseGame();
  }

  private pauseGame(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.keys.clear();
    this.cancelPowerHold();
    this.powers.setVisible(false);
    this.touchControls.setEnabled(false);
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
    this.firing = false;
    this.fireBuffer = 0;
    this.aiming = false;
    this.audio.suspend();
    const el = this.el;
    el.pause.classList.remove('hidden');
    el.pause.setAttribute('aria-hidden', 'false');
    el.body.dataset.state = 'paused';
    this.updateUpgradeOption();
    this.shell.refresh();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  private resumeInternal(): void {
    if (this.state !== 'paused') return;
    if (this.touchMode && this.shell.isPortrait()) return;
    this.state = 'playing';
    const el = this.el;
    el.pause.classList.add('hidden');
    el.pause.setAttribute('aria-hidden', 'true');
    el.body.dataset.state = 'playing';
    this.touchControls.setEnabled(this.touchMode);
    if (!this.duelActive) this.powers.setVisible(true);
    this.audio.resume();
    this.updateUpgradeOption();
    this.perfWindow = [];
    this.perfWindowTime = 0;
    this.perfCooldown = 1;
    this.lastTime = performance.now();
  }

  private resumeFromUi(): void {
    if (this.state !== 'paused') return;
    if (this.touchMode && this.shell.isPortrait()) return;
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
    this.stopDuel();
    this.cancelPowerHold();
    this.powers.setVisible(false);
    this.dread = 0.18;
    this.heartT = 0;
    this.state = 'menu';
    this.keys.clear();
    this.touchControls.setEnabled(false);
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
    this.firing = false;
    this.aiming = false;
    this.sprinting = false;
    this.endT = 0;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.enemies.clear();
    this.pickups.reset();
    this.effects.clear();
    this.ammoStore.reset();
    this.killsSinceDrop = 0;
    this.bladeHitT = -1;
    this.hitStopT = 0;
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
    this.touchControls.setUse(null);
    el.draft.classList.add('hidden');
    this.upgradeCharges = 0;
    el.hitDir.classList.remove('show');
    el.crosshair.classList.remove('hit', 'crit', 'kill', 'ads', 'reloading', 'melee');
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
    this.audio.resume();
    this.shell.refresh();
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
    this.cancelPowerHold();
    this.powers.setVisible(false);
    this.touchControls.setEnabled(false);
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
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
    el.crosshair.classList.remove('hit', 'crit', 'kill', 'ads', 'reloading', 'melee');
    this.endT = 0;
    this.combo = 0;
    this.shell.refresh();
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
    const gyDrop = walkHeight(p.x, p.z);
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
    this.touchControls.setEnabled(false);
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimHeld = false;
    this.firing = false;
    this.fireBuffer = 0;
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
    const msg = this.touchMode ? 'INK BLESSING READY // TAP CHIP OR PAUSE' : 'INK BLESSING READY // PAUSE + PRESS U';
    if (this.noticeT <= 0.05) this.showNotice(msg, true, 2.8);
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
    if (this.touchMode) this.shell.enterPlayShell();
    el.body.dataset.state = 'playing';
    this.state = 'playing';
    this.touchControls.setEnabled(this.touchMode && !this.shell.isPortrait());
    this.lastTime = performance.now();
    this.updateUpgradeOption();
    if (!this.freeMouse && !this.touchMode) this.requestLock();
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
    this.avatar?.flinch(clamp(amount / 12, 0.4, 1.4));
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

  private ammoTypeOf(kind: PickupKind): AmmoType | null {
    if (kind === 'ammo-ink') return 'ink';
    if (kind === 'ammo-powder') return 'powder';
    if (kind === 'ammo-arrow') return 'arrow';
    return null;
  }

  private canCollectPickup(kind: PickupKind): boolean {
    const type = this.ammoTypeOf(kind);
    if (!type) return true;
    return this.ammoStore.get(type) < AMMO[type].max;
  }

  private onPickup(kind: PickupKind): void {
    if (this.state !== 'playing') return;
    const ammoType = this.ammoTypeOf(kind);
    if (ammoType) {
      const got = this.ammoStore.add(ammoType, AMMO[ammoType].drop);
      if (got <= 0) return;
      this.audio.pickupAmmo();
      this.addFeed(`${AMMO[ammoType].label} RESERVE`, `+${got}`, 'crit');
      this.showNotice(`+${got} ${AMMO[ammoType].label}`, true, 1.25);
      this.hudCache.ammoReserve = -1;
      return;
    }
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

  private onEnemyKilled(e: Enemy, crit: boolean, byBlade = false): void {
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

    // Ammo drops: separate pool, weighted toward scarce reserves, pity after 4 dry kills.
    const drops = rollAmmoDrop(e.kind as AmmoKind, this.ammoStore.snapshot(), this.killsSinceDrop, byBlade);
    if (drops.length > 0) {
      this.killsSinceDrop = 0;
      for (const drop of drops) {
        for (let b = 0; b < drop.bundles; b++) this.pickups.spawn(e.pos, `ammo-${drop.type}` as PickupKind);
      }
    } else {
      this.killsSinceDrop++;
    }
  }

  // ================================================================== combat

  private switchWeapon(id: WeaponId): void {
    if (this.state !== 'playing' || id === this.activeWeapon) return;
    this.weapon.group.visible = false;
    this.activeWeapon = id;
    this.bladeHitT = -1;
    this.bladeCombo = 0;
    this.bladeComboT = 0;
    const w = this.weapon;
    w.group.visible = true;
    w.raise();
    this.aiming = false;
    this.firing = false;
    this.fireBuffer = 0;
    this.touchAimHeld = false;
    this.touchControls.setAimActive(false);
    this.audio.uiClick();
    const c = this.hudCache;
    c.ammo = -1;
    c.ammoReserve = -1;
    c.ammoKey = '';
    c.weapon = '';
    c.gap = -1;
    c.ads = -1;
    c.reloading = !w.reloading;
  }

  // ================================================================== elemental powers

  private selectPowerElement(id: ElementId): void {
    if (this.state !== 'playing' || this.duelActive || !this.powers) return;
    this.audio.unlock();
    if (!this.powers.state.unlocked.includes(id)) {
      this.audio.emptyClick();
      this.showNotice(`${ELEMENTS[id].name} LOCKED`, false, 1.0);
      return;
    }
    if (this.powers.selectElement(id, this.elapsed)) {
      this.audio.uiClick();
    } else if (this.powers.activeElement !== id) {
      this.audio.emptyClick();
    }
  }

  private cyclePowerElement(): void {
    if (this.state !== 'playing' || this.duelActive || !this.powers) return;
    this.audio.unlock();
    const state = this.powers.state;
    if (state.unlocked.length <= 1) {
      if (state.unlocked.length === 1) this.audio.uiClick();
      return;
    }
    if (this.powers.cycleElement(this.elapsed)) this.audio.uiClick();
    else this.audio.emptyClick();
  }

  private beginPowerHold(source: 'key' | 'touch'): void {
    if (this.state !== 'playing' || this.duelActive) return;
    this.audio.unlock();
    const wasHeld = this.keyPowerHeld || this.touchPowerHeld;
    if (source === 'key') this.keyPowerHeld = true;
    else this.touchPowerHeld = true;
    if (!wasHeld) {
      this.powerHoldT = 0;
      this.powerReleasePending = false;
    }
  }

  private endPowerHold(source: 'key' | 'touch'): void {
    if (source === 'key') this.keyPowerHeld = false;
    else this.touchPowerHeld = false;
    if (this.keyPowerHeld || this.touchPowerHeld) return;
    if (this.state === 'playing' && !this.duelActive) {
      this.powerReleasePending = true;
    } else {
      this.powerHoldT = 0;
      this.powerReleasePending = false;
    }
  }

  private cancelPowerHold(): void {
    this.keyPowerHeld = false;
    this.touchPowerHeld = false;
    this.powerHoldT = 0;
    this.powerReleasePending = false;
    this.powerMovePending = false;
  }

  private handlePowerFrame(gdt: number): void {
    if (this.powerMovePending) {
      this.powerMovePending = false;
      this.castPowerSlot('move');
    }
    if (this.powerReleasePending) {
      this.powerReleasePending = false;
      const held = this.powerHoldT;
      const heavy = held >= ENERGY.HOLD_HEAVY;
      this.powerHoldT = 0;
      this.lastCastHold = held;
      this.castPowerSlot(heavy ? 'heavy' : 'light');
      this.lastCastHold = 0;
      this.powers.setHold(false, 0);
    } else if (this.keyPowerHeld || this.touchPowerHeld) {
      this.powerHoldT += gdt;
      this.powers.setHold(true, this.powerHoldT);
    } else {
      this.powers.setHold(false, 0);
    }
  }

  private buildPowerCastContext(): PowerCastContext {
    const p = this.player;
    const over = this.overdriveT > 0;
    return {
      now: this.elapsed,
      camera: this.camera,
      playerPos: p.pos,
      yaw: p.yaw,
      pitch: p.pitch,
      onGround: p.onGround,
      damageMul: (over ? OVERDRIVE.DAMAGE_MUL : 1) * this.upgrades.damage,
      cooldownMul: (over ? OVERDRIVE.RATE_MUL : 1) * this.upgrades.fireRate,
      holdT: this.lastCastHold,
      onHeal: (amount) => {
        this.player.hp = Math.min(this.maxHp, this.player.hp + amount);
        this.showNotice(`+${amount} LIFE`, true, 1.2);
      },
      onSlide: (dirX, dirZ, speed, duration) => this.startPowerMove('slide', dirX, dirZ, speed, duration),
      onJetDash: (dirX, dirZ, speed, duration) => this.startPowerMove('dash', dirX, dirZ, speed, duration),
      onJump: (lift, duration) => this.startPowerGlide(lift, duration),
      onCameraKick: (amount) => {
        if (this.shakeEnabled) this.shakeAmt = Math.min(1.2, this.shakeAmt + amount);
        this.recoilPitch = Math.min(0.05, this.recoilPitch + amount * 0.03);
      },
      onScreenFlash: (element, strength) => {
        if (this.quality.vfx < 1) return;
        const c = ELEMENTS[element].color;
        this.castFlashColor = `${(c >> 16) & 255},${(c >> 8) & 255},${c & 255}`;
        this.castFlashT = Math.min(1, Math.max(this.castFlashT, strength));
      },
      onHitStop: (seconds) => {
        if (this.shakeEnabled) this.hitStopT = Math.max(this.hitStopT, seconds);
      },
      ...(this.thirdPerson && !this.duelActive && this.avatar
        ? { handPos: this.tmpHand, castOrigin: this.tmpCastOrigin, aimDir: this.tmpAimDir }
        : {}),
    };
  }

  private castPowerSlot(slot: 'light' | 'heavy' | 'move'): void {
    if (this.state !== 'playing' || this.duelActive || !this.powers) return;
    const ctx = this.buildPowerCastContext();
    const ok = slot === 'light' ? this.powers.pressLight(ctx) : slot === 'heavy' ? this.powers.pressHeavy(ctx) : this.powers.pressMove(ctx);
    if (ok && this.thirdPerson && this.avatar) {
      const id = this.powers.activeElement;
      if (id) this.avatar.cast(id, slot === 'heavy' ? 0.46 : 0.3);
    }
  }

  private startPowerMove(kind: 'slide' | 'dash', dirX: number, dirZ: number, speed: number, duration: number): void {
    this.powerMoveT = duration;
    this.powerMoveVx = dirX * speed;
    this.powerMoveVz = dirZ * speed;
    this.dashKick = Math.max(this.dashKick, kind === 'dash' ? 0.55 : 0.25);
  }

  private startPowerGlide(lift: number, duration: number): void {
    const p = this.player;
    p.vel.y = Math.max(p.vel.y, lift);
    p.onGround = false;
    p.pos.y = Math.max(p.pos.y, 0.01);
    this.glideT = Math.max(this.glideT, duration);
    this.audio.jump();
  }

  /** Refresh unlock list after a campaign district clears. */
  private refreshPowerUnlocks(): void {
    if (!this.powers) return;
    const before = new Set(this.powers.state.unlocked);
    const cleared = this.savedProgress.filter((i) => i >= 0 && i < 4).length;
    const next = unlockedElements(cleared, this.endless);
    this.powers.setUnlocked(next);
    for (const id of next) {
      if (!before.has(id)) this.showNotice(`${ELEMENTS[id].name} UNLOCKED`, true, 1.8);
    }
  }

  private tryDash(): void {
    if (this.state !== 'playing' || this.dashCd > 0) return;
    this.powerMoveT = 0;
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
    const pgy = walkHeight(p.pos.x, p.pos.z);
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
      walkHeight(p.pos.x, p.pos.z) + p.pos.y + 1.15,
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

  private startBladeSwing(): void {
    const w = this.weapon;
    if (!w.isMelee) return;
    const over = this.overdriveT > 0;
    const rate = (over ? OVERDRIVE.RATE_MUL : 1) * this.upgrades.fireRate;
    const combo = this.bladeComboT > 0 ? this.bladeCombo % 3 : 0;
    if (!w.startSwing(rate, combo)) return;
    this.bladeCombo = combo + 1;
    this.bladeComboT = WAKIZASHI.COMBO_WINDOW;
    this.bladeThird = combo === 2;
    this.bladeArc = this.bladeThird ? WAKIZASHI.WIDE_ARC_DEG : WAKIZASHI.ARC_DEG;
    this.bladeDmg =
      WEAPONS.wakizashi.damage *
      (over ? OVERDRIVE.DAMAGE_MUL : 1) *
      this.upgrades.damage *
      (this.bladeThird ? WAKIZASHI.COMBO_MULT : 1);
    this.bladeHitT = WAKIZASHI.HIT_TIME;
    this.audio.bladeSwing();
    if (this.thirdPerson && !this.duelActive) this.avatar.kick(this.bladeThird ? 1.3 : 0.9);
  }

  private applyBladeHit(): void {
    const p = this.player;
    const res = this.enemies.meleeSlash(p.pos.x, p.pos.z, p.yaw, p.pitch, {
      range: WAKIZASHI.RANGE,
      arcDeg: this.bladeArc,
      maxTargets: WAKIZASHI.TARGETS,
      damage: this.bladeDmg,
    });
    const gy = walkHeight(p.pos.x, p.pos.z);
    const reach = 1.55;
    const sideA = p.yaw - (this.bladeArc * Math.PI) / 360;
    const sideB = p.yaw + (this.bladeArc * Math.PI) / 360;
    const hitY = gy + p.pos.y + 1.3;
    const ax = p.pos.x - Math.sin(sideA) * reach;
    const az = p.pos.z - Math.cos(sideA) * reach;
    const bx = p.pos.x - Math.sin(sideB) * reach;
    const bz = p.pos.z - Math.cos(sideB) * reach;
    // Ink slash trail across the arc, with an extra broad stroke on the third hit.
    this.effects.tracer(this.tmpBase.set(ax, hitY, az), this.tmpEnd.set(bx, hitY, bz), this.colCyan, this.bladeThird ? 0.13 : 0.075);
    if (this.bladeThird) {
      const mid = p.yaw;
      this.effects.tracer(
        this.tmpBase.set(p.pos.x - Math.sin(mid) * 0.7, hitY + 0.25, p.pos.z - Math.cos(mid) * 0.7),
        this.tmpEnd.set(p.pos.x - Math.sin(mid) * 2.15, hitY, p.pos.z - Math.cos(mid) * 2.15),
        this.colRail,
        0.12,
      );
    }
    for (const point of res.points) this.effects.impact(point, this.colCyan, res.crits > 0);
    // Small camera kick (goes away with the screen-shake setting).
    if (this.shakeEnabled) {
      this.recoilPitch += res.hits > 0 ? 0.009 : 0.004;
      this.shakeAmt = Math.min(1, this.shakeAmt + (res.hits > 0 ? 0.1 : 0.035));
    }
    if (res.hits > 0) {
      restoreEnergy(this.powers.state, ENERGY.BLADE_RESTORE * res.hits);
      this.enemies.hearNoise(p.pos.x, p.pos.z, 12);
      this.audio.bladeHit(res.crits > 0);
      this.showHitmarker(res.crits > 0, res.kills > 0);
      if (this.shakeEnabled) this.hitStopT = Math.max(this.hitStopT, WAKIZASHI.HIT_STOP);
    }
  }

  private shoot(): void {
    const w = this.weapon;
    const def = w.def;
    const over = this.overdriveT > 0;
    if (!w.fire((over ? OVERDRIVE.RATE_MUL : 1) * this.upgrades.fireRate)) return;
    if (this.thirdPerson && !this.duelActive) this.avatar.kick(def.id === 'breacher' ? 1.3 : def.id === 'rail' ? 1.15 : 0.75);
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

    if (this.thirdPerson && !this.duelActive) this.avatar.muzzleWorld(this.tmpMuzzle);
    else w.muzzleWorld(this.tmpMuzzle);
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
      wx = (wx / wl) * magnitude;
      wz = (wz / wl) * magnitude;
    }

    this.dashCd = Math.max(0, this.dashCd - dt);
    this.meleeCd = Math.max(0, this.meleeCd - dt);
    this.invulnT = Math.max(0, this.invulnT - dt);

    const touchPush = Math.hypot(this.touchMoveX, this.touchMoveY);
    const shift =
      k.has('ShiftLeft') ||
      k.has('ShiftRight') ||
      (this.touchMode && touchPush > TOUCH.SPRINT_FORWARD && this.touchMoveY > 0.45);
    const adsAmt = this.weapon.adsAmount;
    this.sprinting = shift && forward > 0 && wl > 0 && p.onGround && !this.aiming && !this.firing && this.dashT <= 0;
    this.touchControls.setSprintActive(this.sprinting);
    let maxSpeed: number = this.sprinting ? PLAYER.SPRINT_SPEED : PLAYER.WALK_SPEED;
    if (this.aiming) maxSpeed = PLAYER.ADS_SPEED;
    maxSpeed *= this.upgrades.speed;
    maxSpeed *= lerp(1, 0.72, adsAmt > 0 && !this.aiming ? 1 : 0);

    if (this.dashT > 0) {
      this.dashT -= dt;
      p.vel.x = this.dashDirX * DASH.SPEED;
      p.vel.z = this.dashDirZ * DASH.SPEED;
    } else if (this.powerMoveT > 0) {
      this.powerMoveT = Math.max(0, this.powerMoveT - dt);
      p.vel.x = this.powerMoveVx;
      p.vel.z = this.powerMoveVz;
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
      if (this.glideT > 0) {
        this.glideT = Math.max(0, this.glideT - dt);
        p.vel.y = Math.max(p.vel.y, -ELEMENT_RULES.GLIDE_FALL_SPEED);
      }
      p.pos.y += p.vel.y * dt;
      if (p.pos.y <= 0) {
        const impact = -p.vel.y;
        p.pos.y = 0;
        p.vel.y = 0;
        p.onGround = true;
        this.glideT = 0;
        if (impact > 3.5) {
          this.audio.land();
          this.landDip = clamp(impact * 0.014, 0, 0.2);
          if (impact > 9) this.shakeAmt = Math.min(1, this.shakeAmt + 0.18);
        }
      }
    } else {
      this.glideT = 0;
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
    const third = this.thirdPerson && !this.duelActive;
    const adsAmt = this.weapon.adsAmount;
    this.dashKick = damp(this.dashKick, 0, 7, dt);
    const fovOffset = this.fovSetting - WEAPON.HIP_FOV;
    const fovAdd = third ? THIRD_PERSON.FOV_ADD : 0;
    const fovTarget =
      lerp(WEAPON.HIP_FOV + fovOffset + fovAdd, this.weapon.def.adsFov + fovAdd, adsAmt) +
      5 * this.sprintFovT * (1 - adsAmt) +
      this.dashKick * 9 * (1 - adsAmt);
    cam.fov = damp(cam.fov, fovTarget, 13, dt);
    cam.updateProjectionMatrix();
    this.effects.setViewport(this.bufferH, cam.fov);

    const moveFactor = clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.4);
    const bobAmt = (p.onGround ? Math.sin(p.bobT * 2) * 0.034 * moveFactor : 0) * (1 - adsAmt * 0.65);
    this.landDip = damp(this.landDip, 0, 10, dt);
    this.shakeAmt = Math.max(0, this.shakeAmt - dt * 2.6);
    this.recoilPitch = damp(this.recoilPitch, 0, 7.5, dt);
    this.recoilYaw = damp(this.recoilYaw, 0, 7.5, dt);

    const t = this.elapsed;
    const sh = this.shakeAmt * (this.shakeEnabled ? 1 : 0);
    const shakeX = (Math.sin(t * 67.3) + Math.sin(t * 41.7) * 0.6) * 0.018 * sh;
    const shakeY = (Math.sin(t * 73.1 + 1.3) + Math.sin(t * 47.9) * 0.6) * 0.018 * sh;
    const shakeR = Math.sin(t * 59.7) * 0.025 * sh;

    const gy = walkHeight(p.pos.x, p.pos.z);
    if (Math.abs(gy - this.camGroundY) > 3) this.camGroundY = gy;
    this.camGroundY = damp(this.camGroundY, gy, 20, dt);

    // subtle camera roll from strafing (keyboard or touch stick)
    const right = this.moveInput().strafe;
    if (third) {
      this.chase.update(
        dt,
        {
          x: p.pos.x,
          y: p.pos.y,
          z: p.pos.z,
          groundY: this.camGroundY,
          yaw: p.yaw + this.recoilYaw + shakeY,
          pitch: p.pitch + this.recoilPitch + shakeX,
          aim: adsAmt,
        },
        cam,
        (from, to) => this.cameraWallFraction(from, to),
        walkHeight,
      );
      cam.rotation.z = -right * 0.01 * (1 - adsAmt) + shakeR;
      cam.updateMatrixWorld();
      return;
    }

    cam.position.set(p.pos.x, this.camGroundY + p.pos.y + ARENA.EYE_HEIGHT + bobAmt - this.landDip, p.pos.z);
    cam.rotation.x = clamp(p.pitch + this.recoilPitch + shakeX, -1.52, 1.52);
    cam.rotation.y = p.yaw + this.recoilYaw + shakeY;
    cam.rotation.z = Math.sin(p.bobT) * 0.005 * moveFactor + shakeR;
    cam.rotation.z += -right * 0.008 * (1 - adsAmt);
    cam.updateMatrixWorld();
  }

  /** Wall/terrain hit fraction for the third-person chase camera. */
  private cameraWallFraction(from: THREE.Vector3, to: THREE.Vector3): number | null {
    this.tmpCamA.subVectors(to, from);
    const len = this.tmpCamA.length();
    if (len < 0.01) return null;
    this.tmpCamA.divideScalar(len);
    const hit = raycastCity(from, this.tmpCamA, len);
    if (!hit) return null;
    return clamp(hit.t / len, 0, 1);
  }

  private setViewMode(third: boolean, persist: boolean): void {
    this.thirdPerson = third;
    this.chase.snap();
    this.powers?.setThirdPerson(third);
    if (persist) this.store(VIEW_MODE_KEY, third ? 'third' : 'first');
    this.markSegmented(this.el?.viewModeGroup ?? null, 'view', third ? 'third' : 'first');
    if (this.avatar) this.avatar.setVisible(third && this.state === 'playing' && !this.duelActive);
    if (!third && this.weapon) this.weapon.group.visible = true;
  }

  private toggleViewMode(): void {
    this.setViewMode(!this.thirdPerson, true);
    this.showNotice(this.thirdPerson ? 'THIRD PERSON' : 'FIRST PERSON', true, 1.1);
    this.audio.uiClick();
  }

  /** Place and animate the third-person avatar; view-model visibility follows the camera mode. */
  private updateAvatar(dt: number): void {
    if (!this.avatar) return;
    const p = this.player;
    this.avatar.root.position.set(p.pos.x, this.camGroundY + p.pos.y, p.pos.z);
    this.avatar.root.rotation.y = p.yaw;
    if (!this.thirdPerson || this.duelActive) return;
    const element = this.powers?.activeElement ?? null;
    this.avatar.setWeapon(this.activeWeapon);
    this.avatar.setElement(element);
    if (this.weapon.reloading && !this.avatar.isReloading) this.avatar.reload(this.weapon.def.reloadTime);
    const sinY = Math.sin(p.yaw);
    const cosY = Math.cos(p.yaw);
    const forward = (-sinY * p.vel.x - cosY * p.vel.z) / PLAYER.WALK_SPEED;
    const strafe = (cosY * p.vel.x - sinY * p.vel.z) / PLAYER.WALK_SPEED;
    this.avatar.update(dt, {
      time: this.elapsed,
      move: clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.4),
      sprint: this.sprinting ? 1 : 0,
      onGround: p.onGround,
      velY: p.vel.y,
      aiming: this.weapon.adsAmount,
      charging: (this.keyPowerHeld || this.touchPowerHeld) && this.powerHoldT > 0.02,
      element,
      forward,
      strafe,
    });
    const fx = this.avatar.fx;
    if (fx.shake > 0.002 && this.shakeEnabled) this.shakeAmt = Math.min(1.2, Math.max(this.shakeAmt, fx.shake * 0.22));
    if (fx.zoom > 0.002) this.recoilPitch = Math.min(0.05, Math.max(this.recoilPitch, fx.zoom * 0.035));
    if (fx.flash > 0.002) {
      this.castFlashColor = '255,255,255';
      this.castFlashT = Math.max(this.castFlashT, clamp(fx.flash * 0.35, 0, 0.55));
    }
  }

  /** World-space cast anchors for third person: palm, chest ray origin and hand-to-crosshair aim. */
  private syncCastAnchors(): void {
    if (!this.thirdPerson || this.duelActive || !this.avatar) return;
    this.avatar.leftHandWorld(this.tmpHand);
    this.avatar.castOrigin(this.tmpCastOrigin);
    this.camera.getWorldDirection(this.tmpCastDir);
    const hit = raycastCity(this.camera.position, this.tmpCastDir, 60);
    const dist = hit ? hit.t : 60;
    this.tmpAimPoint.copy(this.camera.position).addScaledVector(this.tmpCastDir, dist);
    this.tmpAimDir.subVectors(this.tmpAimPoint, this.tmpHand);
    if (this.tmpAimDir.lengthSq() < 1e-6) this.tmpAimDir.copy(this.tmpCastDir);
    else this.tmpAimDir.normalize();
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
    // Each wave starts with at least one full magazine in reserve for every gun.
    for (const id of WEAPON_ORDER) {
      const def = WEAPONS[id];
      if (def.ammoType) this.ammoStore.floor(def.ammoType, def.mag);
    }
    this.hudCache.ammoReserve = -1;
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
      this.refreshPowerUnlocks();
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

  private spawnCapFor(kind: EnemyKind): number {
    if (!this.touchMode) return kind === 'brute' ? 5 : 10;
    // Mobile concession: fewer concurrent enemy meshes to stay within the phone draw-call budget.
    return this.qualityName === 'turbo' ? 4 : 5;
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
          const cap = this.spawnCapFor(kind);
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
    if (this.bladeComboT > 0) {
      this.bladeComboT -= dt;
      if (this.bladeComboT <= 0) this.bladeCombo = 0;
    }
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
        const label = `UNSEAL ${DISTRICTS[this.interactTarget]!.name}`;
        el.interactName.textContent = label;
        this.touchControls.setUse(label);
        el.interact.classList.remove('hidden');
      } else {
        el.interact.classList.add('hidden');
        this.touchControls.setUse(null);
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
      const hint = this.touchMode ? 'TAP UNSEAL' : 'PRESS E';
      el.objectiveSub.textContent = target.boss ? `GRAND TORII // ${hint}` : `REACH SHRINE SEAL + ${hint}`;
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
    this.mapTimer = this.touchMode && this.qualityName === 'turbo' ? 0.18 : 0.1;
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
      ctx.fillStyle =
        kind === 'overdrive'
          ? '#C8963E'
          : kind === 'ammo-powder'
            ? '#D98A32'
            : kind === 'ammo-arrow'
              ? '#C8402A'
              : kind === 'ammo-ink'
                ? '#3BA7C9'
                : '#2F8585';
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
    }
    this.touchControls.setCooldowns(dashK, w.reloading, w.reloadProgress);
    this.touchControls.setWeaponActive(this.activeWeapon);
    for (const id of WEAPON_ORDER) {
      const wp = this.arsenal[id];
      if (wp.isMelee) this.touchControls.setWeaponAmmo(id, -1, 0, false);
      else this.touchControls.setWeaponAmmo(id, wp.ammo, wp.def.mag, wp.reloading);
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

    // elemental power HUD: active element, energy bar, slot cooldowns
    const pstate = this.powers.state;
    const activeId = pstate.active ?? 'water';
    const spec = ELEMENTS[activeId];
    const elementKey = `${activeId}|${spec.name}`;
    if (elementKey !== c.element) {
      c.element = elementKey;
      const hex = `#${spec.color.toString(16).padStart(6, '0')}`;
      el.elementHud.style.setProperty('--element-color', hex);
      el.elementName.textContent = spec.name;
      el.touchElementName.textContent = spec.name;
      el.touchMoveName.textContent = spec.move.name;
    }
    const energyPct = Math.round(clamp(pstate.energy / ENERGY.MAX, 0, 1) * 100);
    if (energyPct !== c.energy) {
      c.energy = energyPct;
      el.elementEnergyFill.style.width = `${energyPct}%`;
      el.elementHud.classList.toggle('low', energyPct <= 20);
    }
    const cdRead = (slot: 'light' | 'heavy' | 'move'): { remain: number; text: string } => {
      const remain = this.powers.getCooldown(activeId, slot, this.elapsed);
      return { remain, text: remain > 0 ? `${remain.toFixed(1)}s` : 'READY' };
    };
    const cdLight = cdRead('light');
    const cdHeavy = cdRead('heavy');
    const cdMove = cdRead('move');
    const cdKey = `${cdLight.text}|${cdHeavy.text}|${cdMove.text}`;
    if (cdKey !== c.powerCds) {
      c.powerCds = cdKey;
      el.elementCdLight.textContent = cdLight.text;
      el.elementCdHeavy.textContent = cdHeavy.text;
      el.elementCdMove.textContent = cdMove.text;
      el.elementCdLight.classList.toggle('cooling', cdLight.remain > 0);
      el.elementCdHeavy.classList.toggle('cooling', cdHeavy.remain > 0);
      el.elementCdMove.classList.toggle('cooling', cdMove.remain > 0);
    }
    if (this.powers.consumeEnergyFlash()) this.powerFlashT = 0.35;
    this.powerFlashT = Math.max(0, this.powerFlashT - dt);
    const flashing = this.powerFlashT > 0;
    if (flashing !== c.powerFlash) {
      c.powerFlash = flashing;
      el.elementHud.classList.toggle('flash', flashing);
    }

    // damage vignette
    const dmgK = Math.round(clamp(this.dmgFlash, 0, 1) * 50) / 50;
    if (dmgK !== c.dmg) {
      c.dmg = dmgK;
      el.damageVignette.style.opacity = String(dmgK * 0.9);
    }
    // elemental cast flash frame
    this.castFlashT = Math.max(0, this.castFlashT - dt * 4.4);
    const flashK = Math.round(clamp(this.castFlashT, 0, 1) * 40) / 40;
    if (flashK !== c.castFlash) {
      c.castFlash = flashK;
      const pf = el.powerFlash;
      if (pf) {
        pf.style.setProperty('--power-flash-color', this.castFlashColor);
        pf.style.opacity = String(flashK * 0.8);
      }
    }
    // Direct-render phones have no AnimePass post grade, so drive the vermilion dread edge in CSS.
    const dreadEdge = this.quality.post === 'direct' ? Math.round(clamp((this.dread - 0.2) * 0.62, 0, 0.48) * 20) / 20 : 0;
    if (dreadEdge !== c.dreadEdge) {
      c.dreadEdge = dreadEdge;
      el.dreadEdge.style.opacity = String(dreadEdge);
    }

    // weapon + ammo
    const def = w.def;
    const melee = w.isMelee;
    const reserve = def.ammoType ? this.ammoStore.get(def.ammoType) : 0;
    if (def.id !== c.weapon) {
      c.weapon = def.id;
      el.weaponName.textContent = def.name;
      el.weaponMode.textContent = def.mode;
      el.ammoPanel.classList.toggle('melee', melee);
      el.crosshair.classList.toggle('melee', melee);
      el.ammoMax.textContent = String(def.mag);
      for (let i = 0; i < el.pips.length; i++) el.pips[i]!.style.display = !melee && i < def.mag ? '' : 'none';
      this.touchControls.setMelee(melee);
      c.ammo = -1;
      c.ammoReserve = -1;
    }
    if (melee) {
      if (c.ammo !== -2) {
        c.ammo = -2;
        el.ammoCurrent.textContent = '∞';
        el.ammoReserve.textContent = '—';
        el.ammoState.textContent = 'NO AMMO NEEDED';
        el.ammoPanel.classList.remove('low', 'empty');
      }
      c.ammoKey = '';
    } else {
      const total = w.ammo + reserve;
      const lowTotal = total <= def.mag;
      if (w.ammo !== c.ammo || reserve !== c.ammoReserve) {
        c.ammo = w.ammo;
        c.ammoReserve = reserve;
        el.ammoCurrent.textContent = String(w.ammo);
        el.ammoReserve.textContent = String(reserve);
        const spent = def.mag - w.ammo;
        for (let i = 0; i < el.pips.length; i++) el.pips[i]!.classList.toggle('spent', i < spent);
        el.ammoPanel.classList.toggle('low', lowTotal && total > 0);
        el.ammoPanel.classList.toggle('empty', total === 0);
      }
      const stateKey = w.reloading ? 'reloading' : total === 0 ? 'noammo' : w.ammo === 0 ? 'empty' : lowTotal ? 'low' : 'ready';
      if (stateKey !== c.ammoKey) {
        c.ammoKey = stateKey;
        el.ammoState.textContent =
          stateKey === 'reloading'
            ? 'RELOADING…'
            : stateKey === 'noammo'
              ? 'NO AMMO'
              : stateKey === 'empty'
                ? 'MAGAZINE EMPTY'
                : stateKey === 'low'
                  ? 'LOW AMMO'
                  : 'MAGAZINE READY';
      }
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

  private setupPerfProbe(): void {
    try {
      this.perfEnabled = new URLSearchParams(window.location.search).has('perf');
    } catch {
      this.perfEnabled = false;
    }
    try {
      if (typeof PerformanceObserver !== 'undefined') {
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.duration >= 50) this.perfLongTasks++;
        });
        obs.observe({ type: 'longtask', buffered: true } as PerformanceObserverInit);
      }
    } catch {
      /* longtask unsupported */
    }
    if (!this.perfEnabled) return;
    const el = document.createElement('div');
    el.id = 'perf-probe';
    el.style.cssText =
      'position:fixed;left:8px;bottom:112px;z-index:500;padding:4px 8px;background:rgba(0,0,0,.78);color:#7dff70;font:10px/1.4 monospace;white-space:pre;pointer-events:none;border-radius:4px;';
    document.body.appendChild(el);
    this.perfEl = el;
  }

  /** JSON snapshot for phone perf runs (`window.__NEON_BREACH__.perfReport()`). */
  perfReport(): typeof this.perfLastReport {
    const s = this.perfSamples.length > 1 ? [...this.perfSamples].sort((a, b) => a - b) : [1 / 60];
    const at = (p: number): number => s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]!;
    const p50 = at(0.5);
    const p95 = at(0.95);
    const lowN = Math.max(1, Math.floor(s.length * 0.01));
    let worst = 0;
    for (let i = 0; i < lowN; i++) worst += s[s.length - 1 - i]!;
    const info = this.renderer.info;
    const report = {
      fps: Math.round(1 / Math.max(0.0001, p50)),
      p50: +(p50 * 1000).toFixed(1),
      p95: +(p95 * 1000).toFixed(1),
      low1: Math.round(lowN / Math.max(0.0001, worst)),
      calls: info.render.calls,
      triangles: info.render.triangles,
      points: info.render.points,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
      programs: info.programs?.length ?? 0,
      dpr: +this.renderer.getPixelRatio().toFixed(2),
      enemies: this.enemies.activeCount,
      quality: this.quality.label,
      bootMs: Math.round(this.bootMs),
      longTasks: this.perfLongTasks,
      dprScale: +this.dprScale.toFixed(2),
      bootStages: this.bootStages.map((s) => ({ label: s.label, ms: s.ms })),
    };
    this.perfLastReport = report;
    return report;
  }

  /** Last-resort effect trim once DPR reaches its floor, before an automatic Turbo downgrade. */
  private applyGovernorEffects(): void {
    const q = this.quality;
    const reduced: QualitySettings = {
      ...q,
      bloom: 0,
      msaa: 0,
      beams: false,
      skyDetail: 'cheap',
      grass: Math.max(0.15, q.grass * 0.6),
      lampLights: Math.max(0, q.lampLights - 1),
      particleScale: q.particleScale * 0.75,
      vfx: Math.max(0, q.vfx - 1),
    };
    this.quality = reduced;
    this.world.setQuality(reduced);
    this.anime.setQuality(reduced);
    this.enemies.setQuality(reduced);
    this.effects.particleScale = reduced.particleScale;
    this.powers?.setQuality(reduced);
    this.avatar?.setQuality(reduced);
  }

  private updatePerf(rawDt: number): void {
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.4) {
      this.fpsTimer = 0;
      this.fpsShown = clamp(Math.round(this.fpsEma), 0, 999);
    }
    // Ignore tab-switch / breakpoint stalls so they never trigger a false downscale.
    if (rawDt <= 0 || rawDt > 0.25) return;
    if (this.perfCooldown > 0) {
      this.perfCooldown = Math.max(0, this.perfCooldown - rawDt);
      return;
    }
    this.perfWindow.push(rawDt);
    this.perfWindowTime += rawDt;
    if (this.perfWindowTime < 1.0) return;
    const sorted = [...this.perfWindow].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
    this.perfWindow = [];
    this.perfWindowTime = 0;
    // Phone Turbo targets a 30 fps floor; HIGH and desktop target 60 fps.
    const slowLimit = this.touchMode ? (this.qualityName === 'turbo' ? 0.034 : 0.021) : 0.02;
    const fastLimit = this.touchMode ? 0.0165 : 0.0155;
    if (p95 > slowLimit) {
      this.perfFastStreak = 0;
      if (this.dprScale > 0.551) {
        this.dprScale = Math.max(0.55, this.dprScale - 0.1);
        this.applyDpr();
        this.perfCooldown = 0.8;
      } else if (this.perfStep === 0) {
        this.perfStep = 1;
        this.applyGovernorEffects();
        this.perfCooldown = 1.2;
      } else if (this.touchMode && this.qualityName !== 'turbo' && this.perfStep === 1) {
        this.perfStep = 2;
        this.applyQuality('turbo', false);
        this.showNotice('TURBO MODE // AUTO', true, 2.0);
        this.perfCooldown = 2.0;
      }
    } else if (p95 < fastLimit && this.dprScale < 0.999) {
      this.perfFastStreak++;
      if (this.perfFastStreak >= 3) {
        this.perfFastStreak = 0;
        this.dprScale = Math.min(1, this.dprScale + 0.05);
        this.applyDpr();
        this.perfCooldown = 1.0;
      }
    } else {
      this.perfFastStreak = 0;
    }
  }

  private frame(rawDt: number): void {
    this.renderer.info.reset();
    if (this.avatar) this.avatar.setVisible(this.thirdPerson && this.state === 'playing' && !this.duelActive);
    if (rawDt > 0 && rawDt < 1.0) {
      this.perfSamples.push(rawDt);
      if (this.perfSamples.length > 300) this.perfSamples.shift();
    }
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
        if (this.duelActive && this.duel) {
          this.duel.update(dt, this.buildDuelCommand());
          this.effects.update(dt);
          this.world.update(dt, this.elapsed, this.duel.playerPos(), 0);
          this.dmgFlash = Math.max(0, this.dmgFlash - dt * 2.3);
          this.el.damageVignette.style.opacity = String(clamp(this.dmgFlash, 0, 1) * 0.9);
          this.shakeAmt = Math.max(0, this.shakeAmt - dt * 2.6);
          if (this.shakeAmt > 0 && this.shakeEnabled) {
            const sh = this.shakeAmt;
            const t = this.elapsed;
            this.camera.position.x += Math.sin(t * 67.3) * 0.05 * sh;
            this.camera.position.y += Math.sin(t * 41.7) * 0.04 * sh;
            this.camera.rotation.z += Math.sin(t * 59.7) * 0.012 * sh;
            this.camera.updateMatrixWorld();
          }
          this.updatePerf(rawDt);
          // Banner / notice timers (the FPS HUD path runs its own).
          if (this.bannerT > 0) {
            this.bannerT -= dt;
            if (this.bannerT <= 0) this.el.waveBanner.classList.remove('show');
          }
          if (this.noticeT > 0) {
            this.noticeT -= dt;
            if (this.noticeT <= 0) this.el.notice.classList.remove('show');
          }
          break;
        }
        const slowed = this.slowT > 0;
        if (slowed) this.slowT = Math.max(0, this.slowT - dt);
        let gdt = slowed ? dt * 0.35 : dt;
        if (this.hitStopT > 0) {
          this.hitStopT = Math.max(0, this.hitStopT - dt);
          gdt = 0;
        }
        this.fireBuffer = Math.max(0, this.fireBuffer - dt);
        this.updatePlayer(gdt);
        this.updateCamera(dt);
        this.updateAvatar(gdt);
        this.syncCastAnchors();
        this.handlePowerFrame(gdt);
        if (this.vfxGalleryActive) this.updateVfxGallery(gdt);

        const w = this.weapon;
        const def = w.def;
        const ads = this.aiming && !w.reloading && !this.sprinting;
        w.update(gdt, {
          ads,
          sprint: this.sprinting && !this.aiming && w.adsAmount < 0.5,
          move: clamp(this.playerSpeed / PLAYER.WALK_SPEED, 0, 1.3),
          reloadMul: this.upgrades.reload,
          hidden: this.thirdPerson,
        });

        if (w.isMelee) {
          if ((this.firing || this.fireBuffer > 0) && w.canFire()) this.startBladeSwing();
          if (this.bladeHitT >= 0) {
            this.bladeHitT -= gdt;
            if (this.bladeHitT <= 0) {
              this.bladeHitT = -1;
              this.applyBladeHit();
            }
          }
        } else if (this.firing && !w.reloading) {
          if (w.ammo <= 0) {
            const type = def.ammoType;
            const reserve = type ? this.ammoStore.get(type) : 0;
            if (reserve <= 0) {
              if (this.fireBuffer > 0) {
                this.audio.emptyClick();
                this.showNotice('NO AMMO', false, 1.1);
                this.fireBuffer = 0;
              }
            } else if (def.auto || this.fireBuffer > 0) {
              w.startReload();
            }
          } else if ((def.auto || this.fireBuffer > 0) && w.canFire()) {
            this.shoot();
            this.fireBuffer = 0;
          }
        }

        this.enemies.update(gdt, this.elapsed, this.player.pos, this.player.vel);
        if (this.thirdPerson && !this.duelActive) {
          this.powers.update(gdt, this.camera, this.player.pos, this.tmpHand, this.tmpCastOrigin, this.tmpAimDir);
        } else {
          this.powers.update(gdt, this.camera, this.player.pos);
        }
        this.pickups.update(gdt, this.elapsed, this.player.pos, (kind) => this.onPickup(kind), this.upgrades.magnet, (kind) => this.canCollectPickup(kind));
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

    const kp = this.state === 'playing' ? this.powers?.kitPost : null;
    if (kp) {
      if (kp.shake > 0.002 && this.shakeEnabled) this.shakeAmt = Math.min(1.2, Math.max(this.shakeAmt, kp.shake * 0.55));
      if (kp.fovKick > 0.002) this.recoilPitch = Math.min(0.05, Math.max(this.recoilPitch, kp.fovKick * 0.05));
      let fu = 0.5;
      let fv = 0.5;
      let has = false;
      if (kp.focusValid) {
        this.fxFocus.set(kp.focusX, kp.focusY, kp.focusZ).project(this.camera);
        if (this.fxFocus.z > -1 && this.fxFocus.z < 1) {
          fu = this.fxFocus.x * 0.5 + 0.5;
          fv = this.fxFocus.y * 0.5 + 0.5;
          has = true;
        }
      }
      this.anime.setFx({
        flash: kp.flash, tintR: kp.tintR, tintG: kp.tintG, tintB: kp.tintB,
        zoomBlur: kp.zoomBlur, chroma: kp.chroma, desat: kp.desat, speedLines: kp.speedLines,
        frost: kp.frost, heat: kp.heat, heatX: kp.heatX, heatY: kp.heatY, radial: kp.radial,
        impact: kp.impact, bloom: kp.bloom, focusU: fu, focusV: fv, hasFocus: has,
      });
    } else {
      this.anime.setFx(null);
    }
    if (kp && this.powers?.kits.windWantsPass && this.quality.post !== 'direct') {
      this.powers.kits.renderWind(this.renderer, this.scene, this.camera);
    } else {
      this.anime.render(this.scene, this.camera, this.elapsed, this.dread);
    }

    if (this.perfEnabled) {
      this.perfHudTimer += rawDt;
      if (this.perfHudTimer >= 0.3) {
        this.perfHudTimer = 0;
        const r = this.perfReport();
        if (this.perfEl) {
          this.perfEl.textContent = `${r.fps} fps  p50 ${r.p50.toFixed(1)}  p95 ${r.p95.toFixed(1)}  low1% ${r.low1}\ncalls ${r.calls}  tris ${(r.triangles / 1000).toFixed(0)}k  dpr ${r.dpr} (s ${r.dprScale})  ${r.quality}  enemies ${r.enemies}\nboot ${r.bootMs}ms  longtasks ${r.longTasks}`;
        }
      }
    }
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

  /** Select an element for testing; unlocks it if the current run has not yet. */
  debugElement(id: ElementId): void {
    if (!this.powers) return;
    const unlocked = [...new Set([...this.powers.state.unlocked, id])];
    this.powers.setUnlocked(unlocked);
    this.powers.state.switchReadyAt = 0;
    this.powers.selectElement(id, this.elapsed);
    this.powers.state.energy = ENERGY.MAX;
  }

  debugSetAmmo(type: AmmoType, n: number): void {
    const id = AMMO_TYPES.includes(type) ? type : 'ink';
    this.ammoStore.take(id, this.ammoStore.get(id));
    this.ammoStore.add(id, n);
    this.hudCache.ammoReserve = -1;
  }

  debugEnd(win: boolean): void {
    this.endRun(win);
  }

  debugSetQuality(name: QualityName): void {
    this.applyQuality(name, false);
  }

  // ================================================================== ?vfx=1 elemental gallery

  /** Auto-fire every element light/heavy/move at a stationary target so the VFX can be eyeballed fast. */
  private startVfxGallery(): void {
    this.freeMouse = true;
    this.startRun(true);
    this.vfxGalleryActive = true;
    this.vfxGalleryT = 0.9;
    this.vfxGalleryStep = 0;
  }

  private updateVfxGallery(dt: number): void {
    this.player.hp = this.maxHp;
    this.vfxGalleryT -= dt;
    if (this.vfxGalleryT > 0) return;
    this.vfxGalleryT = 1.45;
    const order: ElementId[] = ['water', 'wind', 'fire', 'earth'];
    const slots: Array<'light' | 'heavy' | 'move'> = ['light', 'heavy', 'move'];
    const step = this.vfxGalleryStep++;
    const id = order[Math.floor(step / slots.length) % order.length]!;
    const slot = slots[step % slots.length]!;
    const yaw = WORLD.SPAWN_YAW as number;
    this.player.pos.set(WORLD.SPAWN_X, 0, WORLD.SPAWN_Z);
    this.player.vel.set(0, 0, 0);
    this.player.yaw = yaw;
    this.player.pitch = slot === 'move' ? -0.2 : 0.02;
    this.updateCamera(0.0001);
    // fresh stationary targets at two ranges so every attack has something to hit
    this.enemies.clear();
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    this.enemies.spawn('shambler', 99999, 0, 0, new THREE.Vector3(WORLD.SPAWN_X + fx * 3.0, 0, WORLD.SPAWN_Z + fz * 3.0));
    this.enemies.spawn('shambler', 99999, 0, 0, new THREE.Vector3(WORLD.SPAWN_X + fx * 7.5, 0, WORLD.SPAWN_Z + fz * 7.5));
    this.enemies.spawn('shambler', 99999, 0, 0, new THREE.Vector3(WORLD.SPAWN_X + fx * 12, 0, WORLD.SPAWN_Z + fz * 12));
    this.powers.state.energy = ENERGY.MAX;
    this.powers.state.switchReadyAt = 0;
    if (this.powers.activeElement !== id) this.powers.selectElement(id, this.elapsed);
    this.powers.state.readyAt[id][slot] = 0;
    this.showNotice(`${ELEMENTS[id].name} // ${slot === 'light' ? ELEMENTS[id].light.name : slot === 'heavy' ? ELEMENTS[id].heavy.name : ELEMENTS[id].move.name}`, false, 1.2);
    this.lastCastHold = slot === 'heavy' ? 0.95 : 0;
    this.castPowerSlot(slot);
    this.lastCastHold = 0;
  }
}
