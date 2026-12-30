import './style.css';
import { Game } from './game/game';

const canvas = document.getElementById('game') as HTMLCanvasElement | null;
const bootLabel = document.getElementById('boot-label');

interface BootUi {
  finish(): void;
  retry(message: string): void;
}

const bootUi = (window as unknown as { __neonBoot?: BootUi }).__neonBoot;

const yieldToBrowser = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 0));

async function loadFonts(): Promise<void> {
  if (typeof document.fonts?.load !== 'function') return;
  const loads = [
    document.fonts.load('500 30px Rajdhani'),
    document.fonts.load('600 30px Rajdhani'),
    document.fonts.load('700 100px Rajdhani'),
    document.fonts.load('400 30px "Share Tech Mono"'),
    document.fonts.load('600 48px Caveat'),
    document.fonts.load('700 48px Caveat'),
    document.fonts.load('400 20px "Patrick Hand"'),
    document.fonts.load('400 20px "Architects Daughter"'),
  ];
  try {
    // Local subset fonts are tiny; cap the wait so a missing face can never trap the loader.
    await Promise.race([
      Promise.all(loads).then(() => document.fonts.ready),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1400)),
    ]);
  } catch {
    /* fonts are optional for world dressing */
  }
}

async function boot(): Promise<void> {
  if (!canvas) return;
  const step = (label: string): void => {
    if (bootLabel) bootLabel.textContent = label;
  };

  try {
    step('LOADING INK');
    await yieldToBrowser();
    await loadFonts();

    step('INKING THE WORLD');
    await yieldToBrowser();

    // Game.init builds renderer, world, systems, DOM and controls in yielded stages (it also updates
    // the boot label via `step`), then hides the boot overlay and starts the frame loop.
    const game = new Game(canvas);
    await game.init(step);
    (window as unknown as { __NEON_BREACH__?: Game }).__NEON_BREACH__ = game;
    bootUi?.finish();
  } catch (err) {
    console.error('[neon-breach] boot failed', err);
    if (bootUi) bootUi.retry('WEBGL UNAVAILABLE — TAP TO RETRY');
    else step('WEBGL UNAVAILABLE — TRY ANOTHER BROWSER');
  }
}

void boot();
