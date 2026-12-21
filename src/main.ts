import './style.css';
import { Game } from './game/game';

const canvas = document.getElementById('game') as HTMLCanvasElement | null;

async function boot(): Promise<void> {
  if (!canvas) return;
  try {
    await Promise.all([
      document.fonts.load('500 30px Rajdhani'),
      document.fonts.load('600 30px Rajdhani'),
      document.fonts.load('700 100px Rajdhani'),
      document.fonts.load('400 30px "Share Tech Mono"'),
      document.fonts.load('600 48px Caveat'),
      document.fonts.load('700 48px Caveat'),
      document.fonts.load('400 20px "Patrick Hand"'),
      document.fonts.load('400 20px "Architects Daughter"'),
    ]);
    await document.fonts.ready;
  } catch {
    /* fonts are optional for the world dressing */
  }
  const game = new Game(canvas);
  (window as unknown as { __NEON_BREACH__?: Game }).__NEON_BREACH__ = game;
  void game.init();
}

void boot();
