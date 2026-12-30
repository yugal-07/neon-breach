# Neon Breach

Neon Breach is a procedural 3D action FPS set in a moonlit medieval Japanese province.
Unseal five shrine seals across Akane Province, face the yōkai, and survive the night —
ending with Shuten-oni at the Grand Torii.

**Play online:** [yugal-07.github.io/neon-breach](https://yugal-07.github.io/neon-breach/)

Built with [Three.js](https://threejs.org/), TypeScript, and [Vite](https://vite.dev/).
Everything is procedural: the province, yōkai, buildings, textures, effects, and audio are
generated in code. There are no servers, accounts, or external assets to download at runtime.

## Gameplay

- **Campaign:** Unseal five districts in order — Vermilion Bridge, Lantern Market, Windmill Heights,
  Moon Pagoda, then the Grand Torii. Each shrine seal triggers a wave; clearing all five draws out Shuten-oni.
- **Endless Night:** After the campaign (or straight from the menu), scaling endless waves
  with Shuten-oni returning every fifth wave.
- **Yōkai:** Lantern Yōkai (horde melee), Tsuchigumo (fast pouncers), Nure-onna (ranged ink-spit),
  Bake-danuki (bursting brutes), Karasu-Tengu (screamers), and Shuten-oni (slam, volley, enrage).
  Headshots are critical hits.
- **Weapons:** Sumi Repeater (auto), Tanegashima (break-action scatter gun),
  and Hankyū Greatbow (drawn shot that pierces). Switch with `1`–`3` or the on-screen weapon slots.
- **Movement:** Sprint, jump, aim down sights, dash with brief invulnerability (`Q`), and shove (`F`).
- **Score:** Kills, headshot bonuses, wave bonuses, and combo multipliers. Best score,
  along with sensitivity, volume, touch settings, and quality settings, is saved in `localStorage`.
- **Pickups:** Medicine Charms restore health; Fury Charms boost damage and fire rate.
- **Quality profiles:** Ultra / High / Turbo, switchable from the menu or pause screen. Phones use
  lighter overlays automatically (LDR post-processing on High, a direct-to-canvas path on Turbo,
  reduced shadows/sky/textures, simplified phone-tier world geometry that cuts the world from
  ~1.7M to ~330k triangles, lighter weapon/world batching, and an adaptive resolution governor),
  and cap concurrent enemies (Turbo 4, High 5, boss included) to hold the phone draw-call budget.
  Desktop Ultra/High keeps the original look, geometry and enemy pacing.

## Controls

### Desktop (keyboard + mouse)

| Input | Action |
|---|---|
| `W A S D` / arrows | Move |
| `Shift` | Sprint |
| `Space` | Jump |
| `Mouse` | Look (pointer lock) |
| `LMB` | Fire |
| `RMB` | Aim |
| `R` | Reload |
| `Q` | Dash |
| `E` | Unseal shrine seal |
| `F` | Shove |
| `U` | Open Ink Blessing draft (when charged) |
| `1` `2` `3` / wheel | Weapons |
| `M` | Mute |
| `Esc` | Pause |

### Phones + tablets (touch)

Touch devices automatically switch to touch mode; `Pause → Touch Controls` can force
`Auto / On / Off` on hybrids. The game is designed for **landscape fullscreen**:

- **Fullscreen + orientation:** starting or resuming requests fullscreen on the whole app and
  locks landscape where the browser allows it. Exiting fullscreen pauses the run, and `PAUSE →
  FULLSCREEN` re-enters it without resuming. On touch devices held in portrait, a rotate gate
  pauses and blocks play until the phone is turned sideways.
- **iOS fallback:** Safari does not offer fullscreen/orientation lock for ordinary web pages on
  iPhone. In-browser, the rotate gate still enforces landscape play; use **Share → Add to Home
  Screen** and launch the installed app for true landscape fullscreen. Android Chrome can install
  the PWA from the browser menu as well.
- **Move:** floating left joystick (touches anywhere in the lower-left zone). Push fully forward to
  sprint; the stick glows green while sprinting.
- **Look:** drag anywhere on the open screen. One look finger; buttons sit above the look surface.
- **Fire:** `FIRE R` for the right thumb and `FIRE L` above the joystick for the index finger.
  Both share the firing state — auto weapons repeat while held, Tanegashima/Greatbow fire once per
  fresh press, and releasing one finger keeps firing while the other stays down.
- **Aim:** hold or toggle (setting); the rail scope overlay works on touch too.
- **Weapons:** three direct-tap slots at the bottom centre (top centre on narrow phones), showing
  mode and live ammo. On very narrow screens the slots move to the top so they clear the thumb arc.
- **Actions:** `JUMP`, `DASH`, `SHOVE`, `RLD` (cooldown/reload rings), contextual `UNSEAL`, and the
  top-right pause button. The `INK BLESSING` chip is tappable when charged.
- **Aim assist:** touch-only reticle friction near a live yōkai's body/head, off in mouse mode and
  switchable in pause. It never moves the camera by itself.
- **Pause settings:** look sensitivity, ADS sensitivity, aim assist, aim mode (hold/toggle), left
  fire button, button scale and opacity, plus FOV, invert Y, shake, volumes and quality. Settings
  are clamped and persisted.

Touch devices default to the Turbo profile when no quality preference is saved. The adaptive
governor lowers internal resolution first, then trims post effects, and on phones may drop to Turbo
once if the device cannot hold target frame rates.

## Quick start

Requires Node.js 20+ (developed on Node 22).

```bash
npm install
npm run dev
```

Then open <http://127.0.0.1:5173> and click **SET OUT** / tap **SET OUT** on a phone.

For phone testing of fullscreen, orientation lock and PWA install, serve the production build over
HTTPS (GitHub Pages or a tunnel); LAN HTTP cannot validate those APIs.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Dev server at `http://127.0.0.1:5173` |
| `npm run build` | Type-check (`tsc --noEmit`) and production build into `dist/` |
| `npm run preview` | Preview the production build at `http://127.0.0.1:4173` |
| `npm test` | Unit tests for touch controls, mobile shell, quality profiles and paused audio (`node --test`, no extra deps) |

`npm run build` is the type-check gate; `npm test` covers the mobile input/shell/audio contracts with
DOM/AudioContext stubs.

### Perf probe

Append `?perf=1` to the URL to show a small FPS/frame-time/draw-call overlay. For scripted runs,
`window.__NEON_BREACH__.perfReport()` returns the current snapshot (p50/p95/1% low frame time,
draw calls, triangles, textures, DPR, active enemies, boot ms, long tasks, and per-stage boot
timestamps in `bootStages`).

## Project structure

```
index.html            Page shell, HUD, touch controls, menus, onboarding, rotate gate
public/               PWA manifest + local generated icons
tests/                Node test runner suites + DOM/AudioContext stubs (no runtime deps)
src/
  main.ts             Staged boot: critical fonts, then awaits yielded Game.init() stages + labels
  mobile-shell.ts     Fullscreen, landscape lock, rotate gate, viewport/orientation wiring
  style.css           All UI/HUD/touch/mobile-shell styling
  assets/fonts/       Locally subset WOFF2 fonts (~155 KB total; no network requests)
  game/
    game.ts           Main loop, player, waves, HUD wiring, settings, perf governor
    touch.ts          Multi-touch input engine (floating stick, look, fire, aim, slots)
    constants.ts      Weapons, waves, districts, quality profiles/overlays, touch tuning
    enemies.ts        Yōkai models/AI + merged draw groups and quality flags
    weapon.ts         Weapon view-models and shooting
    world.ts          Province layout, collision, shrine seals, culling/sky quality
    city.ts           Province dressing and streets
    buildings.ts      Procedural Japanese buildings and signage
    textures.ts       Procedural canvas textures (desktop + phone tiers)
    effects.ts        Particles, tracers, explosions, rings
    pickups.ts        Medicine / Fury charm pickups
    audio.ts          Procedural WebAudio SFX and music with voice governor
    cel.ts, anime.ts, utils.ts   Rendering helpers + HDR/LDR/direct post paths
```

## Notes

- Static site: `npm run build` output in `dist/` can be served by any static host.
- No environment variables or backend are needed.
- Progress (best scores and settings) lives only in the browser's `localStorage`.
- `manifest.webmanifest` uses relative `start_url` / `scope` so the GitHub Pages project subpath
  (`/neon-breach/`) installs correctly; no service worker is included.
- The full mobile implementation plan is in `plan.md` (not tracked by git by default).
