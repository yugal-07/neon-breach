# Ōkami Visual Style Bible for Neon Breach

Research notes and visual rules for remaking **Neon Breach**'s look in the visual language of
**Ōkami** (Clover Studio / Capcom, 2006), without copying its characters, logos, or art assets.

This file is the reference. [`plan.md`](./plan.md) maps these rules onto the actual codebase.

---

## 1. Target in one paragraph

**Neon Breach: Ink Night.** Keep the game's cyberpunk-outbreak theme — Sector 09, five district
beacons, infected enemies, the Rat King, pulse rifles and shard weapons — but render it as a
luminous **sumi-e / ukiyo-e scroll**: warm washi paper is the dominant light, forms are built from
flat woodblock colour planes, everything is drawn with confident sumi ink contours, and colour is
rationed to a small set of Japanese pigments. Neon signs become vermilion/gold/teal woodblock
cartouches, the blood moon becomes a paper moon over indigo ink-wash clouds, and infection becomes
vermilion ink corruption rather than photoreal gore.

The test for every screenshot: **if it could be mistaken for a dark neon game with a sepia filter,
it is not Ōkami-like enough.** Paper must be bright, ink must be black and calligraphic, colour must
be flat and deliberate.

---

## 2. Evidence reviewed

| Source | What was observed | Takeaway for Neon Breach |
| --- | --- | --- |
| `Okami-compare.jpg` (Wikipedia, Ōkami) | Left: an early realistic grey-white wolf in a green forest. Right: final game — flat white wolf, thick uneven black contour, vermilion flame markings, black cloud-like tail, flat turquoise water and foliage, orange-red flame accents. | The style is not a filter on realism. It is a replacement of surface and lighting with **flat fills + bold ink + saturated motif colours**. |
| `Okami-brush.jpg` (Wikipedia, Ōkami) | Pause overlay: aged tan washi canvas, a heavy black dry-brush loop with visible bristle gaps, brush icon and ink wells, the underlying world reduced to a pale ink sketch. | The brush moment is a **paper takeover**: the 3D scene recedes and the UI becomes a physical sheet of washi with ink, not a translucent HUD panel. |
| `OkamiNTSCcoverFinal.jpg` / `Okami-issun.jpg` (Wikipedia, Ōkami) | Cream/pink-gold paper ground, huge flat vermilion sun disc, black calligraphic logotype, red seal, dynamic diagonal wolf with red flame swirls and black ink tail; secondary character in flat red/purple. | Poster grammar: **one bold shape, one accent colour, one calligraphic gesture, lots of paper**. |
| [Ōkami — Wikipedia](https://en.wikipedia.org/wiki/%C5%8Ckami) | Cel-shaded style drawing on sumi-e, ukiyo-e, Japanese watercolour and wood carving; Hokusai cited. Style adopted partly for PS2 performance and to express restoring nature. The Celestial Brush pauses play onto a washi canvas; gestures paint wind, slash, bridges, bloom, etc. | Style is a coherent production choice: **simplify geometry and shading, put the detail into line and colour**. Brush interaction is a first-class visual motif. |
| [Ink wash painting — Wikipedia](https://en.wikipedia.org/wiki/Ink_wash_painting) | Monochrome ink in varied dilutions; spirit over imitation; tonal variation within one stroke from ink load and pressure; negative space as fog/void; red seals. | One ink can carry the whole image: **value comes from ink dilution, brush pressure and empty paper**, not from gradients or bloom. |
| [Washi — Wikipedia](https://en.wikipedia.org/wiki/Washi) | Handmade Japanese paper from mulberry/gampi/mitsumata fibres; thin, tough, ivory, visible long fibres; used for painting, prints, screens, scrolls and lanterns. | Paper is a **visible material**: warm ivory, long fibres, soft mottling, slightly irregular edges. Never neutral grey or pure white. |
| [Ukiyo-e — Wikipedia](https://en.wikipedia.org/wiki/Ukiyo-e) | Woodblock prints: bold flat linework, unmodulated flat colour areas, defined contours, asymmetric crops, nishiki-e colour blocks, `bokashi` gradation, Prussian blue in Hokusai/Hiroshige landscapes, registration marks. | Environment should read as **woodblock-printed architecture**: keyblock contours, flat colour blocks, a few `bokashi` bands, stylised waves/clouds, vertical cartouches. |

Reference images were downloaded to `/tmp/opencode/okami/` during research (not committed). They are
study references only; no Ōkami asset, character, brush icon, logo or texture should be copied into
the game.

---

## 3. Seven visual pillars

1. **Ink line carries the form.** Objects are first a drawing. Contours are confident, variable in
   width, occasionally broken/dry, and coloured sumi-black rather than pure `#000`.
2. **Flat colour, not PBR.** Surfaces are 2–3 flat value bands (paper-lit, local colour, indigo
   shadow). No glossy plastic, brushed metal, smooth falloff, or cross-hatched pencil shading.
3. **Paper is the light source.** The brightest large area of the frame is warm washi, not a
   vignette. Even night scenes are luminous indigo-and-paper scenes, not black ones.
4. **A small pigment set, used boldly.** Washi, sumi and indigo cover most of the frame.
   Vermilion, ochre/gold, moss, teal and a little blossom pink are accents with real saturation.
5. **Nature and effects are motifs.** Clouds are curled bands, water is flat turquoise with ink
   ripples, trees/grass are brush clusters, fire is a red swirl, impact is an ink splash or petal
   burst. Nothing looks like a photographic particle or a bloom sprite.
6. **Negative space and asymmetry.** Leave open paper: sky, road, fog between buildings, empty
   scroll margins. Prefer diagonal composition and cropped, off-centre framing over centred symmetry.
7. **The brush is visible in motion and UI.** Edges have pressure variation; transitions are
   unrolled scrolls, stamped seals and painted circles; HUD elements look printed or brushed onto
   paper.

---

## 4. Pigment palette

sRGB approximations for canvas, CSS and `THREE.Color` hex inputs. Treat these as pigments, not
lighting values; materials should use flat colour and let the stepped shading create the shadow.

| Role | Hex | Where it goes | Rough frame share |
| --- | --- | --- | --- |
| Washi | `#F1E6CC` | Sky horizon, paper margins, moon, light panels, UI ground, fog into distance | 35–50% |
| Aged washi | `#E2CFA9` | Pause/scroll overlays, shaded paper, sign boards, fibre texture | within washi share |
| Sumi ink | `#1A1714` | Contours, calligraphy, deep shadow accents, title, seal outlines | 15–25% |
| Indigo wash | `#2C4666` | Night sky top, shadows on paper/architecture, far silhouettes | 15–25% |
| Prussian blue | `#1F4E79` | Deep water/glass, roof tiles, distant towers, HUD data panels | within indigo share |
| Vermilion | `#C8402A` | Neon signs, sun disc, seals, infection, danger, beacon "available", boss bar | 5–10% |
| Ochre / gold | `#C8963E` | Lit windows, beacon "active", brass accents, paper lanterns | 2–5% |
| Moss green | `#5E7B3D` | Beacon "cleared", healing, stylised foliage/vines, safe states | 2–4% |
| Teal water | `#2F8585` | Water/glass, repair pickups, cool neon, player-friendly highlights | 2–5% |
| Blossom pink | `#D78E93` | Petals, small celebratory accents, rare enemy/UI highlight | <2% |

Practical mapping of existing Neon Breach colours:

- Current `PENCIL` teal / prussian / ochre / terracotta / olive / cream become **teal / Prussian /
  gold / vermilion / moss / washi**.
- Beacons: `locked` = indigo/sumi; `available` = vermilion; `active` = gold; `cleared` = moss/teal.
- Pickups: repair = teal/moss on a washi charm; overdrive = vermilion/gold on a washi charm.
- Infection and danger = vermilion ink, with sumi splatter; **not** dark red gore, not neon magenta.
- Neon signage keeps its role as the city's colour, but each sign is a flat woodblock panel using
  vermilion, gold or teal on sumi/washi — no additive glow, no bloom halo.

**Discipline:** if a screenshot is >70% dark pixels, the balance is wrong. Dark areas should be
indigo ink shapes sitting on paper, not a dark screen.

---

## 5. Rendering rules

### 5.1 Value and shading

- Use three values: **paper-lit**, **flat local colour**, **indigo-tinted shadow**. A fourth, darker
  sumi value is allowed only for small crevices or silhouettes.
- Shadow is a colour shift toward indigo (`#2C4666`) with a modest darkening; never neutral grey
  and never crushed black.
- Remove specular highlights from world surfaces. A single flat paper-coloured rim is acceptable on
  characters to separate them from the background; no Fresnel neon rim.
- No PBR metalness/roughness, environment reflections, ACES filmic roll-off, or physically plausible
  bloom. The look is printed/painted, not photographed.
- Ink-wash gradients (`bokashi`) are allowed only as deliberate broad bands: sky gradients, the
  bottom of a wall, a pool of shadow. Not as soft airbrush shading on every object.

### 5.2 Ink contours

- Contour colour is sumi `#1A1714`, never pure `#000000` and never coloured-pencil grey.
- Hierarchy by distance/importance:
  - hero objects, enemies, weapon, foreground props: 3–6 px equivalent, bold and slightly irregular;
  - mid-ground buildings/streets: 2–3 px;
  - distant skyline: 1–2 px or no contour, dissolved into paper fog.
- Line quality: variable thickness, tapered ends, occasional dry-brush gaps/bristle streaks, gentle
  wobble. Lines should feel drawn in one confident pass, not vector-uniform.
- Draw exterior silhouettes and major form breaks (roof edges, window frames, shoulder planes). Do
  not outline every polygon or every window pane.
- Sparse sumi hatching is allowed only in deep shadow pockets and should be almost absent at normal
  viewing distance; the current cross-hatch pencil look must go.

### 5.3 Paper surface

- Washi is warm ivory with long, faint fibres, soft mottling and tiny darker flecks. It should be
  visible in sky, fog and UI panels, and subtly in light colour areas.
- Paper texture is screen-stable and low-contrast. It is not film grain, not noise per frame, not
  scanlines.
- UI panels can have slightly torn/deckled edges and a faint drop shadow like layered paper; game
  HUD stays readable and should not look like a physical scrapbook glued over the action.

### 5.4 What post-processing does — and does not do

The full-screen pass is the **paper + ink printing step**, not the whole style:

- It applies the washi substrate, keeps flat colours intact, adds ink contour extraction from depth
  and luminance, adds dry-brush variation, and maps corruption (`dread`) to vermilion ink bleed.
- It must **not** remap every lit pixel to a coloured-pencil palette, add scanlines/film grain,
  flicker the frame, or darken the edges with a blood-red vignette.
- Most of the style still comes from scene content: flat materials, bright washi sky/fog, woodblock
  textures, ink-outlined actors and brush-shaped VFX. A post shader alone cannot turn dark PBR boxes
  into Ōkami.

### 5.5 Sky and atmosphere

- Sky is a vertical ink-wash scroll: Prussian/indigo at the top, fading through pale blue-grey to a
  washi horizon. At night, keep it deep indigo but **luminous**, never near-black.
- Moon: a clean, flat warm-ivory disc with a thin sumi or soft ochre edge, optionally crossed by a
  flat stylised cloud band. No blood moon, mottled photoreal craters, red halo, or twinkling stars.
- Clouds: 2–3 flat, curling/stacked bands (ukiyo-e / Ōkami cloud motifs) in washi, pale blue-grey
  and indigo, with dry-brush edges. Slow horizontal drift only.
- Fog: pale washi/indigo haze. Distant towers fade to flat pale silhouettes like a print's
  background block, not into black.
- Remove sickly flicker from lights and signs. A gentle breathing pulse is enough for beacons.

### 5.6 Architecture, streets and props

- Buildings are simplified into strong silhouettes: boxy towers are fine for the cyberpunk city,
  but give key buildings upturned eaves, tiled roof caps, stacked balconies and vertical signboards
  so the skyline reads as woodblock architecture rather than grey boxes.
- Facades: flat plaster/wood/indigo wall planes, bold keyblock outlines around storeys and bays,
  flat dark window rectangles with a few warm-gold lit windows, decorative lattice or wave patterns.
  No pencil hatching, grime gradients or photoreal concrete.
- Signs: vertical or horizontal washi/wood cartouches with brush-drawn lettering and a vermilion
  seal; district names can remain English, styled as painted signage. No holographic scanline look.
- Gates: reimagine the existing district gates as vermilion torii-inspired breach gates with sumi
  posts and a hanging seal/rope; keep their collision and placement.
- Streets: broad flat planes of warm grey/indigo wash with large dry-brush seams, painted kerbs and
  brush-stroke road marks. The centre emblem becomes a painted enso / district crest, not a glowing
  decal.
- Lamps and lanterns: paper lanterns with warm flat glow and ink ribs; no cold neon tubes.
- Street-level infection: ink splashes, vermilion stains and stylised thorn/vine brush marks on
  walls and ground; keep the existing decal positions and gameplay readability.

### 5.7 Characters, enemies, weapons and pickups

- Characters and enemies get thick sumi inverted-hull contours on the main masses, flat 2–3 tone cel
  fills, and simple pigment-block costumes. Do not outline every finger or thin limb part.
- Enemy palette shifts from dark horror to woodblock yōkai: washi bone, indigo cloth, moss/ochre
  bodies, vermilion infection accents and sumi markings. They remain threatening through silhouette,
  posture and colour contrast, not through realistic darkness/gore.
- Blood/ichor effects become vermilion ink splashes, sumi droplets and occasional blossom-pink
  petals. Gore textures are replaced by painted ink-bloom decals.
- First-person weapons are drawn props: bold silhouette, flat indigo/charcoal metal blocks, warm wood
  and gold/vermilion/teal accents, thick ink contour, paper-white muzzle flash.
- Pickups become paper charms (`ofuda`-like cards) or folded-paper shapes: teal/moss for repair,
  vermilion/gold for overdrive, with a thin brushed ring. No HDR octahedron or additive glow sprite.

### 5.8 VFX language

| Gameplay event | Current language | Ōkami-like replacement |
| --- | --- | --- |
| Muzzle flash | additive HDR sprite | flat washi/gold starburst or short ink flick |
| Tracer | additive cylinder | tapered sumi/vermilion brush streak, normal blending |
| Impact / kill | additive sparks + flash + rings | ink splash, petals, flat vermilion/gold burst, enso ring |
| Shockwave / spawn portal | additive ring + flash | brushed enso circle (uneven width, dry gaps) |
| Blood | additive dark-red particles/decals | vermilion ink splats and petals |
| Beacon beam | additive energy column | vertical brushed ink ribbon / painted light shaft, no bloom |
| Damage feedback | orange/red glow vignette | vermilion ink blot bleeding in from the edge + paper shake |

All VFX should remain high-contrast and readable against washi and indigo. Normal alpha blending
with flat pigment colours replaces additive HDR blending almost everywhere.

### 5.9 UI, HUD and menus

- Ground: washi panels with sumi borders, slightly rotated/torn edges, layered-paper shadows. Panels
  are mostly opaque paper so text stays legible over bright sky and busy streets.
- Type: thick brush/calligraphic display for titles and district names; hand-brushed caps for labels;
  a restrained mono/hand font only for small numeric telemetry. Existing `Caveat`/`Patrick Hand` can
  stand in initially; one OFL brush display font (e.g. Yuji Boku / Yuji Syuku / Zen Antique) would
  sell the title far better and can be bundled locally.
- Seals: small vermilion square/round stamp motifs for sector numbers, district state, boss tags,
  "breach" prompts and menu highlights. A red seal on cream paper is the signature accent.
- Title screen: washi scroll composition with a large flat vermilion sun disc behind the wordmark,
  black brush title, red seal, thin ink rules and plenty of negative space. Keep all existing
  buttons, quality selector, brief and controls.
- HUD: health/ammo as small horizontal scroll strips or woodblock cartouches; boss bar as a long
  sumi brush stroke filled with vermilion; crosshair as a small ink ring/dot, hit marker as a
  brushed tick; wave banner as a large stamped calligraphy band.
- Minimap: parchment ground (`#EADCB9`), ink grid, indigo block silhouettes, seal-dot beacons
  (vermilion = available/locked, gold = active, moss = cleared), player as a vermilion brush arrow.
- Pause, draft and end screens: unrolled hanging scrolls. Draft cards are three paper talismans;
  end stats are a stamped ledger. Touch controls use paper buttons with ink borders, keeping
  current sizes and hit areas.

### 5.10 Celestial Brush moments (visual only)

Ōkami's signature interaction is the game pausing onto a washi canvas while the player paints. Neon
Breach has no painting mechanic and this plan does **not** add one. Borrow the visual moment:

- **Pause:** the canvas behind the pause scroll desaturates/warms and gains a paper wash; an enso
  ring and brush-stroke flourish frame the menu.
- **Beacon breach:** the interaction ring is painted as a thick ink enso, completing into a seal
  stamp when captured; the beam becomes a brushed ribbon.
- **Upgrade draft:** three washi talismans unroll; picking one stamps it with a vermilion seal.
- Optional later (not required): a short "hold E to paint the breach circle" flourish that is purely
  an animation over the existing hold/use timing.

---

## 6. Do / Don't

| Do | Don't |
| --- | --- |
| Make washi the brightest, largest field; let indigo/sumi shapes sit on it | Keep the screen near-black with a sepia filter or dark vignette |
| Use 2–3 flat colour bands per surface | Use PBR roughness/metalness, glossy specular, ACES roll-off |
| Draw bold, varied sumi contours on main forms | Outline every mesh edge uniformly or flood with coloured-pencil hatching |
| Keep a small palette with real vermilion/gold/teal accents | Use rainbow neon, bloom halos, HDR additive white |
| Stylise clouds, water, foliage, fire, impacts as flat motifs | Use photoreal particles, smoke sprites, gore, scanlines, film grain |
| Treat UI as washi, ink, seals and brush type | Keep dark translucent neon-glass panels with glow text |
| Keep the cyberpunk outbreak theme, district names, weapons and gameplay | Copy Ōkami characters, wolf, brush icon, logo, textures or UI art |

---

## 7. Sources

- Ōkami — Wikipedia: https://en.wikipedia.org/wiki/%C5%8Ckami
- Ink wash painting — Wikipedia: https://en.wikipedia.org/wiki/Ink_wash_painting
- Washi — Wikipedia: https://en.wikipedia.org/wiki/Washi
- Ukiyo-e — Wikipedia: https://en.wikipedia.org/wiki/Ukiyo-e
- Reference images (study only, downloaded during research):
  - https://en.wikipedia.org/wiki/File:Okami-compare.jpg
  - https://en.wikipedia.org/wiki/File:Okami-brush.jpg
  - https://en.wikipedia.org/wiki/File:Okami-issun.jpg
  - https://en.wikipedia.org/wiki/File:OkamiNTSCcoverFinal.jpg

> Note: general web search was unavailable during research (HTTP 402), so this bible relies on the
> above primary/encyclopaedic sources plus direct visual analysis of the four reference images.
> Additional art-book or developer-interview material would be useful for a later pass on brush
> animation timing and UI ornament, but the rules above are sufficient to drive the remake.
