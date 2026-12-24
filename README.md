# NEON BREACH

A sketch-style, open-world FPS set in Sector 09. Breach five district beacons,
purge the infected, and survive the outbreak — ending with the Brute at Ground Zero.

**Play online:** [yugal-07.github.io/neon-breach](https://yugal-07.github.io/neon-breach/)

Built with [Three.js](https://threejs.org/), TypeScript, and [Vite](https://vite.dev/).
Everything is procedural: the city, enemies, textures, effects, and audio are generated
in code. There are no servers, accounts, or external assets to download at runtime.

## Gameplay

- **Campaign:** Breach five districts in order — Neon Quarter, Static Market, Helix Yards,
  Ghost Tower, then Ground Zero. Each beacon triggers a wave; clearing all five draws out the Brute.
- **Endless Siege:** After the campaign (or straight from the menu), scaling endless waves
  with the Brute returning every fifth wave.
- **Enemies:** Shamblers (horde melee), Crawlers (fast pouncers), Spitters (ranged bile),
  and the Brute boss (slam, volley, enrage). Headshots are critical hits.
- **Weapons:** VK-7 Pulse Rifle (auto), BR-12 Breacher (pump-action shotgun),
  and LR-9 Rail Driver (charged shot that pierces). Switch with `1`–`3`.
- **Movement:** Sprint, jump, aim down sights, and a dash with brief invulnerability (`Q`).
- **Score:** Kills, headshot bonuses, wave bonuses, and combo multipliers. Best score,
  along with sensitivity, volume, and quality settings, is saved in `localStorage`.
- **Pickups:** Repair cores restore health; Overdrive cores boost damage and fire rate.
- **Quality profiles:** Ultra / High / Turbo render settings (resolution cap, shadows,
  particles), switchable from the menu or pause screen.

## Controls

| Input | Action |
|---|---|
| `W A S D` | Move |
| `Shift` | Sprint |
| `Space` | Jump |
| `Mouse` | Look (pointer lock) |
| `LMB` | Fire |
| `RMB` | Aim |
| `R` | Reload |
| `Q` | Dash |
| `E` | Breach beacon |
| `1` `2` `3` | Weapons |
| `M` | Mute |
| `Esc` | Pause |

A keyboard and mouse work on desktop (pointer lock engages when a run starts).
Phones/tablets automatically switch to touch controls: left stick to move
(push forward to sprint), swipe anywhere to look, hold FIRE/AIM, and tap
SWAP / SHOVE / RLD / DASH / JUMP / BREACH / PAUSE. Touch devices default to
the Turbo render profile when no quality preference is saved.

## Quick start

Requires Node.js 20+ (developed on Node 22).

```bash
npm install
npm run dev
```

Then open <http://127.0.0.1:5173> and click **START RUN**.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Dev server at `http://127.0.0.1:5173` |
| `npm run build` | Type-check (`tsc --noEmit`) and production build into `dist/` |
| `npm run preview` | Preview the production build at `http://127.0.0.1:4173` |

There are no tests or linters configured; `npm run build` is the type-check gate.

## Project structure

```
index.html            Page shell, HUD, menus, and overlays
src/
  main.ts             Boot: font loading, then starts the game
  style.css           All UI/HUD styling
  game/
    game.ts           Main loop, player, waves, HUD wiring
    constants.ts      Weapons, waves, districts, quality profiles, scoring
    enemies.ts        Shambler / Crawler / Spitter / Brute models and AI
    weapon.ts         Weapon view-models and shooting
    world.ts          City layout, collision, beacons
    city.ts           City dressing and streets
    buildings.ts      Procedural buildings and signage
    textures.ts       Procedural canvas textures
    effects.ts        Particles, tracers, explosions, rings
    pickups.ts        Repair / Overdrive pickups
    audio.ts          Procedural WebAudio SFX and music
    cel.ts, anime.ts, utils.ts   Rendering helpers
  assets/fonts/       Bundled fonts (loaded locally, no network requests)
```

## Notes

- Static site: `npm run build` output in `dist/` can be served by any static host.
- No environment variables or backend are needed.
- Progress (best score and settings) lives only in the browser's `localStorage`.
