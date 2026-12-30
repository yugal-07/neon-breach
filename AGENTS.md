# Neon Breach — agent notes

Procedural Three.js FPS (Vite + TS, no backend/assets at runtime). `README.md` is the detailed gameplay/structure doc — don't duplicate it here.

## Commands

- `npm run dev` — dev server, `127.0.0.1:5173` (click **SET OUT**, needs pointer lock).
- `npm run build` — `tsc --noEmit && vite build`; this is the type-check gate (no separate typecheck script).
- `npm test` — `node --test tests/*.test.mjs`; loads TS via Vite SSR (`tests/helpers/load.mjs` + DOM/AudioContext stubs in `tests/helpers/dom.mjs`). No browser needed. Run one file with `node --test tests/<name>.test.mjs`.
- `npm run preview` — `127.0.0.1:4173`. Node 20+ (CI/dev on 22).
- Tests import TS through `loadModule('/src/game/<file>.ts')` (Vite SSR with `configFile: false`), not native Node TS; modules touching `window`/`document` need the `tests/helpers/dom.mjs` stubs installed before loading. `tsconfig.json` includes only `src`, so `npm run build` does not type-check tests.

## Gotchas

- `vite.config.ts`: production `base` is `/neon-breach/` (GitHub Pages subpath), dev is `/`. Relative URLs in `public/manifest.webmanifest` depend on this; don't hardcode absolute asset paths.
- Deploy is automatic: push to `main` → `.github/workflows/pages.yml` (`npm ci && npm run build` → Pages). No manual deploy step; `dist/` is gitignored.
- Boot is staged async (`src/main.ts` → `Game.init(step)` with yielded stages updating `#boot-label`). Changes to boot order/timing can trap the loader; font loading is capped at 1400ms by design.
- Debug hooks: `?perf=1` overlay; `window.__NEON_BREACH__.perfReport()` returns FPS/frame-time/draw-call/triangle snapshot.
- Fullscreen/orientation-lock/PWA install only validate over HTTPS (LAN HTTP can't); iPhone Safari has no fullscreen API — see README touch section.
- Quality profiles (Ultra/High/Turbo, `src/game/constants.ts`) gate geometry/textures/shadows/enemy caps per tier, desktop vs phone. Perf changes must check all tiers, not just desktop.
- Persisted state is `localStorage` only (best score, settings, `neon-breach-quality`). No env vars, no server.
- `plan.md` matches `plan*.md` in `.gitignore` — untracked by default, don't rely on it existing.
- Ground height: `terrainHeight` in `src/game/terrain.ts` is what `world.ts` bakes the terrain mesh from (keep it pure/deterministic); `walkHeight` raises it over the Vermilion Bridge deck/ramp. Use `walkHeight` for entities, pickups, camera and floor FX so they follow the bridge.
- Weapon view-models are collapsed with `mergeStatic` (`src/game/weapon.ts`); any mesh that must animate (bowstring, nocked arrow, etc.) must be excluded from the merge via the keep-set or it becomes part of the static batch.

## Layout (non-obvious)

- `src/game/game.ts` (~3.7k lines) owns loop/player/waves/HUD/settings/perf governor — most cross-cutting changes land here; check its callees before editing constants.
- `src/game/constants.ts` is the tuning source of truth (weapons, waves, districts, quality).
- `index.html` holds the HUD/menus/touch DOM that `game.ts`/`touch.ts` wire up — class/ID changes there break both.
- Everything procedural: world/enemies/textures/audio generated in `src/game/*`; no external assets to fetch, fonts are local subsets in `src/assets/fonts/`. `public/` only holds the PWA manifest and icons.
- `src/game/ammo.ts` is pure reserve/reload/drop logic with no DOM or Three.js imports — keep it testable under SSR; `weapon.ts` receives it via the `AmmoSource` interface.
