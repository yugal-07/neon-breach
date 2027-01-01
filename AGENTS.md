# Neon Breach — agent notes

Procedural Three.js FPS (Vite + TS, no backend/assets at runtime). `README.md` is the detailed gameplay/structure doc — don't duplicate it here.

## Git & authorship

- Do not open, create, or submit pull requests unless explicitly asked in that session; when asked, open them as the repository owner, never as a bot.
- Commits must be authored and committed by the repository owner only. Never add a bot, AI agent, or `Co-authored-by` / other author trailer to any commit, contributor list, changelog, or PR body.

## Commands

- `npm run dev` — dev server, `127.0.0.1:5173` (click **SET OUT**, needs pointer lock).
- `npm run build` — `tsc --noEmit && vite build`; this is the type-check gate (no separate typecheck script).
- `npm test` — `node --test tests/*.test.mjs`; loads TS via Vite SSR (`tests/helpers/load.mjs` + DOM/AudioContext stubs in `tests/helpers/dom.mjs`). No browser needed. Run one file with `node --test tests/<name>.test.mjs`.
- `npm run preview` — `127.0.0.1:4173`; production build serves under `/neon-breach/` (`http://127.0.0.1:4173/neon-breach/`), not the root. Node 20+ (CI/dev on 22).
- Tests import TS through `loadModule('/src/game/<file>.ts')` (Vite SSR with `configFile: false`), not native Node TS; modules touching `window`/`document` need the `tests/helpers/dom.mjs` stubs installed before loading. `tsconfig.json` includes only `src`, so `npm run build` does not type-check tests.

## Gotchas

- `vite.config.ts`: production `base` is `/neon-breach/` (GitHub Pages subpath), dev is `/`. Relative URLs in `public/manifest.webmanifest` depend on this; don't hardcode absolute asset paths.
- Deploy is automatic: push to `main` → `.github/workflows/pages.yml` (`npm ci && npm run build` → Pages). No manual deploy step; `dist/` is gitignored.
- Boot is staged async (`src/main.ts` → `Game.init(step)` with yielded stages updating `#boot-label`). Changes to boot order/timing can trap the loader; font loading is capped at 1400ms by design.
- Debug hooks: `?perf=1` overlay; `?vfx=1` auto-fires every element's light/heavy/move at stationary targets (all 12 wind/fire/water/earth attacks); `window.__NEON_BREACH__.perfReport()` returns FPS/frame-time/draw-call/triangle snapshot.
- Fullscreen/orientation-lock/PWA install only validate over HTTPS (LAN HTTP can't); iPhone Safari has no fullscreen API — see README touch section.
- Quality profiles (Ultra/High/Turbo, `src/game/constants.ts`) gate geometry/textures/shadows/enemy caps per tier, desktop vs phone. `QualitySettings.vfx` (2/1/0) gates pooled elemental FX density (`LaserVfx.setQuality`): flash frames, slash arcs, crackle arcs and ground glyphs. Perf changes must check all tiers, not just desktop.
- Persisted state is `localStorage` only (best score, settings, `neon-breach-quality`). No env vars, no server.
- `plan.md` matches `plan*.md` in `.gitignore` — untracked by default, don't rely on it existing.
- Third-person camera: `ChaseCamera` in `src/game/thirdperson.ts` orbits the player's shoulder with the same yaw/pitch as first-person (crosshair = camera forward) and pulls in via `raycastCity`. `Game.updateCamera` switches on `this.thirdPerson`; the weapon view-model gets `WeaponPose.hidden`, `Powers.setThirdPerson(true)` hides the left-hand rig, and casts take avatar palm/chest anchors through `PowerCastContext.handPos/castOrigin/aimDir`. `src/game/avatar.ts` is the procedural cel-batch avatar; its outlines/shadows follow `QualitySettings` (`outlines`, `enemyShadows`). Duel mode keeps its own follow camera. Toggle with `T` or Pause → CAMERA; persisted in `VIEW_MODE_KEY`.
- Ground height: `terrainHeight` in `src/game/terrain.ts` is what `world.ts` bakes the terrain mesh from (keep it pure/deterministic); `walkHeight` raises it over the Vermilion Bridge deck/ramp. Use `walkHeight` for entities, pickups, camera and floor FX so they follow the bridge.
- Weapon view-models are collapsed with `mergeStatic` (`src/game/weapon.ts`); any mesh that must animate (bowstring, nocked arrow, etc.) must be excluded from the merge via the keep-set or it becomes part of the static batch.
- Element rules in `src/game/elements.ts` are pure (no Three.js/DOM) and SSR-tested; keep tuning tables in `constants.ts` (`ELEMENTS`, `ENERGY`, `COMBOS`, `ELEMENT_RULES`). Apply elemental hits through `EnemyManager.hitElement()` so statuses, combos, freeze resistance, knockback and burn spread stay consistent; use `damage(..., silent=true)` only for DoT/ground ticks.
- Runtime Earth pillars use `addDynamicObstacle`/`removeDynamicObstacle` in `city.ts`; this invalidates the cached flow field and adds cover blocking to movement, LOS, projectiles and `raycastCity`. Never push directly into `CITY_OBSTACLES` for temporary objects.
- Power inputs use game-frame hold time (`ENERGY.HOLD_HEAVY`) and touch down/up/cancel callbacks; `Powers` owns a separate left-hand view-model under the camera, so it renders alongside any weapon and must not be merged into weapon groups.
- `src/game/duel/` is a separate `?arena=1` duel mode with its own `duel/powers.ts`; do not confuse it with the campaign element system in `elements.ts` / `powers.ts`.

## Layout (non-obvious)

- `src/game/game.ts` (~4.2k lines) owns loop/player/waves/HUD/settings/perf governor and power input/HUD wiring — most cross-cutting changes land here; check its callees before editing constants.
- `src/game/constants.ts` is the tuning source of truth (weapons, waves, districts, elements, quality).
- `index.html` holds the HUD/menus/touch DOM (`#element-*`, `#touch-element/power/move`, etc.) that `game.ts`/`touch.ts` wire up — class/ID changes there break `collectEls()`, `updateHud()` and touch tests.
- Everything procedural: world/enemies/textures/audio generated in `src/game/*`; no external assets to fetch, fonts are local subsets in `src/assets/fonts/`. `public/` only holds the PWA manifest and icons. `src/assets/vfx/laser/*.png` are local runtime textures extracted from the supplied Laser VFX pack and bundled by Vite; the raw `.unitypackage`/`.shadergraph` in `src/assets/vfx/` are source-only, not loaded at runtime.
- `src/game/ammo.ts` is pure reserve/reload/drop logic with no DOM or Three.js imports — keep it testable under SSR; `weapon.ts` receives it via the `AmmoSource` interface.
- `src/game/elementKits.ts` owns the four winning attack kits (`src/game/vfx/lab/{water-v2,wind-v3,fire-v1,earth-v1}.ts`, copied from the elemental lab handoff) and folds their post/shake hints into one struct consumed by `AnimePass` and `game.ts`. `src/game/powers.ts` owns elemental casts, energy, patches/pillar, the left-hand view-model, the kit beat scheduler and the legacy delayed attack entities (vortex/swirl orb or boulder projectile, hovering sun, fire-ring and tidal-wave projectiles, rock-ring burst; state lives in `orb`/`sun`/`ring`/`wave`/`earthRing` fields and is advanced in `updateAttacks()`). All four elements have their own light/heavy/`V` attack sets: Water (`WATER CRESCENT`/`SWIRLING ORB`/`TIDAL WAVE`), Wind (`CYCLONE`/`VORTEX ORB`/`GALE CANNON`), Fire (`FLAME WHIP`/`HOVERING SUN`/`FIRE RING`), Earth (`ROCK RING`/`BOULDER LAUNCH`/`EARTH SPIKE`). `src/game/laserVfx.ts` owns the pooled laser streams/impacts using `src/assets/vfx/laser/*.png`, two batched quad-FX layers (`QuadFxLayer`: camera-facing flash/slash/arc/dome bursts and ground-aligned shockwave rings/glyphs that follow `walkHeight`) and one batched `RibbonLayer` (helix swirls, ground spirals, tunnel spirals, loop rings, whip arcs, crescents, tidal crests) — avoid per-cast mesh/material creation, and route wall checks through `city.ts` helpers. Earth orbiting rocks reuse the instanced rock pool (`orb` flag on `Rock`). Per-element VFX palette/kind lives in `ELEMENT_VFX` (`constants.ts`).
- `tests/elements.test.mjs` covers combo/freeze/energy/cooldown rules; `tests/touch.test.mjs` covers the power button tap/hold/cancel state machine.
