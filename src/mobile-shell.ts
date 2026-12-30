export interface MobileShellOptions {
  isTouchMode(): boolean;
  isPlaying(): boolean;
  onPauseRequested(): void;
  onLayoutChange(): void;
}

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
}

interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface LockableOrientation {
  lock?: (orientation: string) => Promise<void> | void;
}

export class MobileShell {
  private readonly options: MobileShellOptions;
  private gateWasShown = false;
  private lastW: number;
  private lastH: number;

  constructor(options: MobileShellOptions) {
    this.options = options;
    this.lastW = window.innerWidth;
    this.lastH = window.innerHeight;
    window.addEventListener('resize', this.onViewportChange);
    window.addEventListener('orientationchange', this.onViewportChange);
    window.visualViewport?.addEventListener('resize', this.onViewportChange);
    try {
      const orientation = screen.orientation as (ScreenOrientation & { addEventListener?: ScreenOrientation['addEventListener'] }) | undefined;
      orientation?.addEventListener?.('change', this.onViewportChange);
    } catch {
      /* orientation events unsupported — resize/orientationchange still cover rotation */
    }
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);
  }

  enterPlayShell(): void {
    if (!this.options.isTouchMode()) return;
    if (this.isFullscreen()) {
      this.lockLandscape();
      return;
    }
    const root = document.documentElement as WebkitElement;
    try {
      if (typeof root.requestFullscreen === 'function') {
        const res = root.requestFullscreen({ navigationUI: 'hide' }) as Promise<void> | undefined;
        Promise.resolve(res)
          .then(() => this.lockLandscape())
          .catch(() => {});
      } else if (typeof root.webkitRequestFullscreen === 'function') {
        Promise.resolve(root.webkitRequestFullscreen())
          .then(() => this.lockLandscape())
          .catch(() => {});
      } else {
        this.lockLandscape();
      }
    } catch {
      /* fullscreen refused or unsupported — play continues */
    }
  }

  refresh(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sizeChanged = w !== this.lastW || h !== this.lastH;
    this.lastW = w;
    this.lastH = h;
    this.syncGate();
    if (sizeChanged) this.options.onLayoutChange();
  }

  isPortrait(): boolean {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (h > w) return true;
    if (h < w) return false;
    try {
      return typeof window.matchMedia === 'function' && window.matchMedia('(orientation: portrait)').matches;
    } catch {
      return false;
    }
  }

  isFullscreen(): boolean {
    const doc = document as WebkitDocument;
    return !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  }

  private lockLandscape(): void {
    try {
      const orientation = screen.orientation as unknown as LockableOrientation | undefined;
      if (orientation && typeof orientation.lock === 'function') {
        const res = orientation.lock('landscape') as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch {
      /* orientation lock unsupported or denied */
    }
  }

  private syncGate(): void {
    const portrait = this.isPortrait();
    document.body.dataset.orientation = portrait ? 'portrait' : 'landscape';
    const gate = portrait && this.options.isTouchMode();
    const el = document.querySelector<HTMLElement>('#rotate-gate');
    if (el) {
      el.classList.toggle('show', gate);
      el.setAttribute('aria-hidden', gate ? 'false' : 'true');
    }
    if (gate && !this.gateWasShown && this.options.isPlaying()) this.options.onPauseRequested();
    this.gateWasShown = gate;
  }

  private readonly onViewportChange = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sizeChanged = w !== this.lastW || h !== this.lastH;
    this.refresh();
    if (!sizeChanged) this.options.onLayoutChange();
  };

  private readonly onFullscreenChange = (): void => {
    if (!this.isFullscreen() && this.options.isTouchMode() && this.options.isPlaying()) {
      this.options.onPauseRequested();
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sizeChanged = w !== this.lastW || h !== this.lastH;
    this.refresh();
    if (!sizeChanged) this.options.onLayoutChange();
  };
}
