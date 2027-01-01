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
- **Weapons:** Sumi Repeater (auto, `ink` ammo), Tanegashima (break-action scatter gun, `powder` ammo),
  Hankyū Greatbow (drawn shot that pierces, `arrow` ammo), and the Wakizashi (melee blade, no ammo).
  Switch with `1`–`4`, the mouse wheel, or the on-screen weapon slots. Each gun has a magazine and its
  own reserve; reloading moves rounds from reserve to magazine, and partial reloads are allowed.
- **Ammo:** Each gun uses its own ammo (`ink`, `powder`, `arrow`). Yōkai can drop ammo pickups; the
  type is weighted toward what you are short on. After 4 dry kills the next kill drops ammo, blade
  kills have a higher drop chance, and Shuten-oni always drops two bundles of every type. Reserves
  below one magazine are topped up at wave start. With an empty magazine and reserve the gun clicks
  (`NO AMMO`); it never switches to another weapon on its own.
- **Wakizashi:** Fast 100° slash that hits up to 3 yōkai in front, headshots for double damage, and
  every third combo hit deals 1.5× damage with a wider arc. It cannot hit through walls and can
  damage every yōkai, including Shuten-oni. Overdrive speeds it up.
- **Elemental powers:** Water, Wind, Fire, and Earth each have a light cast, heavy cast, and a third
  `V` power on one shared energy bar (max 100, refills after 1 s; each wakizashi hit restores 15).
  Only one element is active at a time; switch with `5`–`8` or `X` (1.5 s cooldown). Tap `C` for
  light, hold `C` for 0.35 s (longer charges Wind/Fire heavy) then release for heavy.
  - **Water — Frozen Moment** (`WATER CRESCENT` / `SWIRLING ORB` / `TIDAL WAVE`): light is
    **Frost Fang** — a crescent that freezes mid-flight then shatters; heavy is **Glacier Lotus** —
    a crystal lotus blooms whorl-by-whorl and shatters in unison; `V` is **Stillwater Requiem** —
    the floor becomes a stopped water-clock with ice tendrils and four lotuses that shatter together.
  - **Wind — Vacuum Ink** (`CYCLONE` / `VORTEX ORB` / `GALE CANNON`): light is **Air Bite** — a
    refraction pinch that snaps with a negative impact cut and ink burst; heavy is **Collapse Well** —
    a vacuum well collapses and bursts; `V` is **Vacuum Collapse** — a 19 m vacuum column tears
    downrange and bursts.
  - **Fire — Phoenix Dive** (`FLAME WHIP` / `HOVERING SUN` / `FIRE RING`): light is **Talon Cinder** —
    three fire-talon rakes arc out; heavy is **Sunrise Barrage** — a hovering sun sigil fires
    sun-feather volleys; `V` is **Phoenix Dive** — a volumetric fire phoenix dives in slow motion
    into a posterised impact and Rebirth Nova.
  - **Earth — Crustbreaker** (`ROCK RING` / `BOULDER LAUNCH` / `EARTH SPIKE`): light is **Stone
    Knuckle** — a pair of colossal basalt fists pistons up around you; heavy is **Titan Piston
    March** — four fists march out along the aim line; `V` is **Titan's Crown** — eight stone
    fingers and a central fist burst through the ground.

  Each kit returns post hints (flash/tint, zoom blur, chroma, frost, heat, radial smear, impact
  posterise, speed lines) that fold into the single `AnimePass` display pass; wind's refraction and
  negative-cut frames run through the same renderer without a second tonemap. Counts (petals, shards,
  ribbons, debris, fire raymarch steps) scale with `QualitySettings.vfx` (2 desktop / 1 / 0 phone).

  Powers work with any weapon, leave weapon/ammo unchanged and drive flash frames, slash arcs,
  shockwave rings and element ground glyphs. Water applies `wet`, Wind `airborne`, Fire `burning`,
  and Earth `staggered`; combos include wet + Wind heavy freeze, wet + Fire steam burst, wet + Earth
  mud, burning + Wind spread, frozen + Earth/wakizashi shatter, and Fire igniting Earth terrain into
  molten ground. Freeze grants 6 s resistance after it ends; Shuten-oni freezes for half duration
  and cannot be knocked back. All four elements are unlocked from the start (campaign, Continue,
  and Endless). Damage and fire-rate bonuses apply to powers, and power kills grant normal score,
  combo, and ammo drops.
- **Movement:** Sprint, jump, aim down sights, dash with brief invulnerability (`Q`), and shove (`F`).
- **Third-person camera:** the campaign defaults to a chase/over-the-shoulder camera following a
  procedural cel-shaded martial-arts brawler avatar (spiky black hair with loose trailing strands,
  black sleeveless gi with a gold dragon and gold-trimmed collar, crossed cream sash lapels over a
  white undershirt, a pauldron on the left shoulder, brown rope belt with hanging cloth tabs,
  white forearm wraps with fingerless gloves and a prayer-bead bracelet, lightning crackle at the
  fists, baggy black trousers and brown lace-up combat boots). Mouse orbits the shoulder camera,
  WASD is camera-relative, and the crosshair stays the true aim line for shots and elemental casts.
  Buildings, terrain and earth pillars pull the camera in; it eases back out. Press `T` (or
  Pause → `CAMERA`) to flip between first and third person; the choice is saved. In third person
  the first-person weapon and left-hand view-models are hidden and shots/casts originate from the
  avatar's hand and chest instead.
- **Score:** Kills, headshot bonuses, wave bonuses, and combo multipliers. Best score,
  along with sensitivity, volume, touch settings, and quality settings, is saved in `localStorage`.
- **Pickups:** Medicine Charms restore health; Fury Charms boost damage and fire rate. Ammo pickups
  (ink bottle, powder pouch, arrow bundle) sit in their own 10-slot pool separate from the 6 charm
  slots, fade after 30 s, and are left on the ground while that reserve is full.
- **Quality profiles:** Ultra / High / Turbo, switchable from the menu or pause screen. Phones use
  lighter overlays automatically (LDR post-processing on phones, a direct-to-canvas path on Turbo,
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
| `1` `2` `3` `4` / wheel | Weapons (4 = Wakizashi) |
| `5` `6` `7` `8` | Select Water, Wind, Fire, Earth |
| `X` | Cycle element |
| `C` | Light power (hold 0.35 s, release for heavy) |
| `V` | Element movement power |
| `T` | Toggle first / third person camera |
| `M` | Mute |
| `Esc` | Pause |

Duel arena (`?arena=1`) uses the same element controls: `5`–`8` or `X` select Water/Wind/Fire/Earth,
tap `C` for the light attack, hold `C` (0.35 s) and release for heavy, and `V` for the element's
third attack.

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
- **Weapons:** four direct-tap slots at the bottom centre (top centre on narrow phones), showing
  mode and live ammo (the Wakizashi shows `∞` on its fourth slot). While the blade is equipped the
  reload and aim buttons are visibly disabled. On very narrow screens the slots move to the top so
  they clear the thumb arc.
- **Actions:** `JUMP`, `DASH`, `SHOVE`, `RLD` (cooldown/reload rings), contextual `UNSEAL`, and the
  top-right pause button. The `INK BLESSING` chip is tappable when charged.
- **Powers:** `ELEMENT` cycles elements, `POWER` taps for light and holds for heavy, and
  `MOVE` casts the movement power. The HUD shows the active element, energy bar, and
  light/heavy/move cooldowns.
- **Aim assist:** touch-only reticle friction near a live yōkai's body/head, off in mouse mode and
  switchable in pause. It never moves the camera by itself.
- **Pause settings:** look sensitivity, ADS sensitivity, aim assist, aim mode (hold/toggle), left
  fire button, button scale and opacity, plus FOV, invert Y, shake, volumes and quality. Settings
  are clamped and persisted.

All devices default to the Ultra profile when no quality preference is saved. The adaptive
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
| `npm test` | Unit tests for ammo/reloads/drops/pickups, elemental rules/combos, touch controls, mobile shell, quality profiles, terrain and paused audio (`node --test`, no extra deps) |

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
  assets/vfx/laser/   Local laser VFX textures extracted from the supplied pack
  game/
    game.ts           Main loop, player, waves, HUD wiring, settings, perf governor
    touch.ts          Multi-touch input engine (floating stick, look, fire, aim, slots, powers)
    constants.ts      Weapons, waves, districts, elements, quality profiles/overlays, touch tuning
    elements.ts       Element tables, status/combos, energy and power cooldowns (pure logic)
    powers.ts         Elemental casts, patches/pillar and hand view-model
    laserVfx.ts       Pooled element laser streams and impact animations (Three.js)
    enemies.ts        Yōkai models/AI, statuses + merged draw groups and quality flags
    weapon.ts         Gun + wakizashi view-models, shooting, reloads and slashes
    avatar.ts         Procedural cel-shaded third-person brawler avatar + procedural animation
    thirdperson.ts    Chase/over-the-shoulder camera rig and pure walk/breath/arm pose math
    world.ts          Province layout, collision, shrine seals, culling/sky quality
    city.ts           Province dressing and streets
    buildings.ts      Procedural Japanese buildings and signage
    textures.ts       Procedural canvas textures (desktop + phone tiers)
    effects.ts        Particles, tracers, explosions, rings
    ammo.ts           Ammo reserves, reload transactions and seeded drop rolls (no DOM/Three.js)
    horror.ts         Shared-material horror additions for the six yōkai kinds
    pickups.ts        Medicine / Fury charms + ammo pickups (separate pools)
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
