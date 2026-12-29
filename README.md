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
  and Hankyū Greatbow (drawn shot that pierces). Switch with `1`–`3`.
- **Movement:** Sprint, jump, aim down sights, and a dash with brief invulnerability (`Q`).
- **Score:** Kills, headshot bonuses, wave bonuses, and combo multipliers. Best score,
  along with sensitivity, volume, and quality settings, is saved in `localStorage`.
- **Pickups:** Medicine Charms restore health; Fury Charms boost damage and fire rate.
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
| `E` | Unseal shrine seal |
| `1` `2` `3` | Weapons |
| `M` | Mute |
| `Esc` | Pause |

A keyboard and mouse work on desktop (pointer lock engages when a run starts).
Phones/tablets automatically switch to touch controls: left stick to move
(push forward to sprint), swipe anywhere to look, hold FIRE/AIM, and tap
SWAP / SHOVE / RLD / DASH / JUMP / UNSEAL / PAUSE. Touch devices default to
the Turbo render profile when no quality preference is saved.

## Quick start

Requires Node.js 20+ (developed on Node 22).

```bash
npm install
npm run dev
```

Then open <http://127.0.0.1:5173> and click **SET OUT**.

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
    enemies.ts        Yōkai models and AI
    weapon.ts         Weapon view-models and shooting
    world.ts          Province layout, collision, shrine seals
    city.ts           Province dressing and streets
    buildings.ts      Procedural Japanese buildings and signage
    textures.ts       Procedural canvas textures
    effects.ts        Particles, tracers, explosions, rings
    pickups.ts        Medicine / Fury charm pickups
    audio.ts          Procedural WebAudio SFX and music
    cel.ts, anime.ts, utils.ts   Rendering helpers
  assets/fonts/       Bundled fonts (loaded locally, no network requests)
```

## Notes

- Static site: `npm run build` output in `dist/` can be served by any static host.
- No environment variables or backend are needed.
- Progress (best score and settings) lives only in the browser's `localStorage`.
