import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModule } from './helpers/load.mjs';

const { LaserVfx } = await loadModule('/src/game/laserVfx.ts');
const { effectiveQuality } = await loadModule('/src/game/constants.ts');

const ELEMENTS = ['water', 'wind', 'fire', 'earth'];

function makeVfx() {
  const scene = new THREE.Scene();
  const glow = new THREE.Texture();
  const vfx = new LaserVfx(scene, glow);
  return { scene, vfx };
}

function settle(vfx, seconds = 4) {
  for (let t = 0; t < seconds; t += 0.05) vfx.update(0.05);
}

test('every element impact spawns pooled flash/slash/ring FX and expires cleanly', () => {
  const at = new THREE.Vector3(2, 1, -3);
  for (const el of ELEMENTS) {
    const { scene, vfx } = makeVfx();
    vfx.impact(el, at);
    assert.ok(vfx.activeFx > 0, `${el} light impact spawns pooled FX`);
    vfx.update(0.05);
    settle(vfx, 3);
    assert.equal(vfx.activeFx, 0, `${el} light impact FX expires`);

    vfx.impact(el, at, { heavy: true, radius: 1.4 });
    assert.ok(vfx.activeFx > 0, `${el} heavy impact spawns pooled FX`);
    vfx.update(0.05);
    settle(vfx, 4);
    assert.equal(vfx.activeFx, 0, `${el} heavy impact FX expires`);
    // The pooled FX meshes are regular meshes, never sprites/RingGeometry (single batched draw call each).
    for (const child of scene.children) {
      assert.ok(!child.isSprite, 'no flash sprites');
      assert.notEqual(child.geometry?.type, 'RingGeometry', 'no ring meshes');
    }
    vfx.dispose();
    assert.equal(scene.children.length, 0);
  }
});

test('cast pulse, shockwave and ground glyph spawn pooled FX and clear immediately', () => {
  const { vfx } = makeVfx();
  const at = new THREE.Vector3(0, 1.3, -2);
  vfx.castPulse('fire', at, true);
  vfx.shockwave('water', 2, 3, 3, true);
  vfx.groundGlyph('earth', 2, 3, 2.4, 1.4);
  assert.ok(vfx.activeFx >= 3, 'cast pulse, ring and glyph all pooled');
  vfx.update(0.01);
  vfx.clear();
  assert.equal(vfx.activeFx, 0, 'clear drops pooled FX');
  assert.equal(vfx.activeParticles, 0);
  vfx.dispose();
});

test('quality tiers gate pooled FX density (ultra > phone turbo)', () => {
  const at = new THREE.Vector3(1, 1, -4);
  const ultra = makeVfx();
  ultra.vfx.setQuality(effectiveQuality('ultra', false));
  ultra.vfx.impact('wind', at, { heavy: true });
  const ultraFx = ultra.vfx.activeFx;

  const turbo = makeVfx();
  turbo.vfx.setQuality(effectiveQuality('turbo', true));
  turbo.vfx.impact('wind', at, { heavy: true });
  const turboFx = turbo.vfx.activeFx;

  assert.ok(ultraFx > turboFx, `ultra ${ultraFx} should spawn more FX than phone turbo ${turboFx}`);
  assert.ok(turboFx > 0, 'phone turbo still shows a readable flash and ring');
  ultra.vfx.dispose();
  turbo.vfx.dispose();
});
test('wind and fire signature FX are pooled, batched and gated by quality tier', () => {
  const { scene, vfx } = makeVfx();
  const gy = 0;
  // Wind: cyclone ribbons, orb charge/launch, dome, tunnel.
  vfx.windCyclone(0, gy, 0, 4.2);
  assert.ok(vfx.activeRibbons > 0, 'cyclone spawns ribbon swirls');
  assert.ok(vfx.activeFx > 0, 'cyclone spawns flash/ring FX');
  vfx.windOrbCharge(0, 1.2, -1, 0.5);
  vfx.windOrbLaunch(0, 1.2, -1, 0, 0, -1, 26, 0.5, 0.5);
  vfx.windDome(0, 1, -5, 3);
  vfx.windTunnel(0, 1, 0, 0, 0, -1, 16, 1.5);
  assert.ok(vfx.activeRibbons > 0, 'tunnel spawns helix + loop ribbons');
  vfx.update(0.05);
  settle(vfx, 4);
  assert.equal(vfx.activeRibbons, 0, 'wind ribbons expire');
  assert.equal(vfx.activeFx, 0, 'wind billboard/ground FX expire');

  // Fire: whip ribbon, hand charge, sun hover/column/explosion, ring launch/shatter.
  vfx.fireWhip(0, 1.2, 0, 0, 1.0, -5);
  vfx.fireChargeOrb(0, 1.2, -0.4, 0.6);
  vfx.fireSunHover(0, -6, 0.5);
  vfx.fireColumn(0, -6);
  vfx.fireExplosion(0, -6, 4.2);
  vfx.fireRingLaunch(0, 1, -1, 0, -1, 24, 0.8);
  vfx.fireRingTrail(0, 1, -3, 0, -1);
  vfx.fireRingShatter(0, -6);
  assert.ok(vfx.activeRibbons > 0, 'fire spawns ribbon plumes/columns');
  assert.ok(vfx.activeFx > 0, 'fire spawns flash/ring/glyph FX');
  vfx.update(0.05);
  settle(vfx, 5);
  assert.equal(vfx.activeRibbons, 0, 'fire ribbons expire');
  assert.equal(vfx.activeFx, 0, 'fire FX expire');

  // Phone turbo keeps only the core flashes/rings (no ribbons/glyphs).
  file: {
    const a = makeVfx();
    a.vfx.setQuality(effectiveQuality('ultra', false));
    a.vfx.windCyclone(0, 0, 0, 4.2);
    const full = a.vfx.activeRibbons;
    a.vfx.dispose();
    const b = makeVfx();
    b.vfx.setQuality(effectiveQuality('turbo', true));
    b.vfx.windCyclone(0, 0, 0, 4.2);
    const low = b.vfx.activeRibbons;
    assert.ok(full > low, `ultra ribbons ${full} > phone turbo ribbons ${low}`);
    b.vfx.dispose();
  }
  vfx.dispose();
  assert.equal(scene.children.length, 0);
});

test('water and earth signature FX are pooled, batched and gated by quality tier', () => {
  const { scene, vfx } = makeVfx();
  // Water: crescent ribbon, charge/launch/trail, splash, tidal wave crest/trail/crash.
  vfx.waterCrescent(0, 0, 0, 0, -1, 7.5);
  assert.ok(vfx.activeRibbons > 0, 'water crescent spawns a ribbon arc');
  assert.ok(vfx.activeFx > 0, 'water crescent spawns slit/ring FX');
  vfx.waterOrbCharge(0, 1.2, -1, 0.6);
  vfx.waterOrbLaunch(0, 1.2, -1, 0, 0, -1, 24, 0.6, 0.6);
  vfx.waterOrbTrail(0, 1.2, -4, 0, 0, -1);
  vfx.waterSplash(0, -8, 2.5);
  vfx.tidalWaveLaunch(0, 0, 0, 0, -1, 20, 0.9, 3);
  vfx.tidalWaveTrail(0, 1, -5, 0, -1, 3);
  vfx.tidalWaveCrash(0, -10, 3);
  assert.ok(vfx.activeRibbons > 0, 'water tidal wave spawns crest ribbons');
  assert.ok(vfx.activeFx > 0, 'water splash spawns flash/ring/glyph FX');
  assert.ok(vfx.activeParticles > 0, 'water spray emits pooled particles');
  vfx.update(0.05);
  settle(vfx, 5);
  assert.equal(vfx.activeRibbons, 0, 'water ribbons expire');
  assert.equal(vfx.activeFx, 0, 'water billboard/ground FX expire');
  assert.equal(vfx.activeParticles, 0, 'water particles expire');

  // Earth: rock ring (orbit rocks), burst, boulder charge/launch/trail/burst, spike eruption.
  vfx.earthRockRing(0, 0, 0, 3.6, 7);
  assert.ok(vfx.activeParticles >= 3, 'rock ring spawns orbiting instanced rocks');
  vfx.earthRockBurst(0, 0, 0, 3.6);
  vfx.earthBoulderCharge(0, 1.0, 0, 0.5, 0.3);
  vfx.earthBoulderLaunch(0, 1.2, -1, 0, 0, -1, 27, 0.6);
  vfx.earthBoulderTrail(0, 1.2, -4, 0, 0, -1);
  vfx.earthBoulderBurst(0, -8, 2.4);
  vfx.earthSpikeErupt(0, -5, 2.6);
  assert.ok(vfx.activeFx > 0, 'earth bursts spawn flash/ring/glyph FX');
  assert.ok(vfx.activeParticles > 0, 'earth emits rocks/dust/spikes');
  vfx.update(0.05);
  settle(vfx, 5);
  assert.equal(vfx.activeFx, 0, 'earth FX expire');
  assert.equal(vfx.activeParticles, 0, 'earth rocks/dust/spikes expire');

  // Phone turbo keeps only the core flashes/rings (fewer ribbons/particles than ultra).
  const a = makeVfx();
  a.vfx.setQuality(effectiveQuality('ultra', false));
  a.vfx.waterCrescent(0, 0, 0, 0, -1, 7.5);
  const fullR = a.vfx.activeRibbons;
  a.vfx.dispose();
  const b = makeVfx();
  b.vfx.setQuality(effectiveQuality('turbo', true));
  b.vfx.waterCrescent(0, 0, 0, 0, -1, 7.5);
  const lowR = b.vfx.activeRibbons;
  assert.ok(fullR > lowR, `ultra ribbons ${fullR} > phone turbo ribbons ${lowR}`);
  b.vfx.dispose();

  vfx.dispose();
  assert.equal(scene.children.length, 0);
});

test('element table exposes the reference-named wind/fire/water/earth attacks', async () => {
  const { ELEMENTS } = await loadModule('/src/game/constants.ts');
  assert.equal(ELEMENTS.wind.light.name, 'CYCLONE');
  assert.equal(ELEMENTS.wind.heavy.name, 'VORTEX ORB');
  assert.equal(ELEMENTS.wind.move.name, 'GALE CANNON');
  assert.equal(ELEMENTS.fire.light.name, 'FLAME WHIP');
  assert.equal(ELEMENTS.fire.heavy.name, 'HOVERING SUN');
  assert.equal(ELEMENTS.fire.move.name, 'FIRE RING');
  assert.equal(ELEMENTS.water.light.name, 'WATER CRESCENT');
  assert.equal(ELEMENTS.water.heavy.name, 'SWIRLING ORB');
  assert.equal(ELEMENTS.water.move.name, 'TIDAL WAVE');
  assert.equal(ELEMENTS.earth.light.name, 'ROCK RING');
  assert.equal(ELEMENTS.earth.heavy.name, 'BOULDER LAUNCH');
  assert.equal(ELEMENTS.earth.move.name, 'EARTH SPIKE');
});
