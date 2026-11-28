import './styles.css';
import { LibraryScreen } from './ui/LibraryScreen';
import { NewPuzzleScreen } from './ui/NewPuzzleScreen';
import { GameScreen } from './game/GameScreen';
import { PuzzleStore } from './services/store';
import { Audio } from './services/audio';
import { prefersReducedMotion } from './ui/dom';

/** A full-screen view managed by the app shell. */
export interface Screen {
  readonly element: HTMLElement;
  /** Called after the element is attached (layout is available). */
  didAppear?(): void;
  /** Releases resources (GPU textures, listeners, timers). Must flush any pending save. */
  destroy(): void | Promise<void>;
}

/** Navigation entry points shared by all screens. */
export interface AppNavigator {
  showLibrary(): void;
  openPuzzle(id: string): void;
  /** Opens the new-puzzle flow; `fromPuzzleID` reuses an existing puzzle's image. */
  newPuzzle(options?: { fromPuzzleID?: string }): void;
}

class App implements AppNavigator {
  private current: Screen | null = null;
  private overlay: Screen | null = null;

  constructor(private readonly root: HTMLElement) {}

  start() {
    void PuzzleStore.requestPersistence();
    Audio.installUnlock();
    // Development convenience: ?play=<puzzle id> opens a puzzle directly.
    const play = import.meta.env.DEV ? new URLSearchParams(location.search).get('play') : null;
    if (play) this.openPuzzle(play); else this.showLibrary();
  }

  showLibrary(): void {
    this.closeOverlay();
    this.present(new LibraryScreen(this));
  }

  openPuzzle(id: string): void {
    this.closeOverlay();
    this.present(new GameScreen(this, id));
  }

  newPuzzle(options?: { fromPuzzleID?: string }): void {
    this.closeOverlay();
    const sheet: Screen = new NewPuzzleScreen(this, options?.fromPuzzleID, () => { if (this.overlay === sheet) this.closeOverlay(); });
    this.overlay = sheet;
    this.root.append(sheet.element);
    sheet.didAppear?.();
  }

  private closeOverlay() {
    if (!this.overlay) return;
    const sheet = this.overlay;
    this.overlay = null;
    void sheet.destroy();
    sheet.element.remove();
  }

  private present(next: Screen) {
    const previous = this.current;
    this.current = next;
    next.element.classList.add('screen');
    this.root.append(next.element);
    next.didAppear?.();
    if (!previous) return;
    void previous.destroy();
    if (prefersReducedMotion()) {
      previous.element.remove();
      return;
    }
    next.element.classList.add('screen-enter');
    previous.element.classList.add('screen-exit');
    requestAnimationFrame(() => next.element.classList.remove('screen-enter'));
    window.setTimeout(() => previous.element.remove(), 320);
  }
}

// Block Safari's page-level pinch zoom and double-tap zoom everywhere; the board implements
// its own zoom. (touch-action in CSS covers most cases; gesture events cover the rest.)
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* offline support is best-effort */ });
  });
}

new App(document.getElementById('app')!).start();
