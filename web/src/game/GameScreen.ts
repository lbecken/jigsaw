// The gameplay screen: loads a puzzle, hosts the GPU game view and the minimal DOM chrome
// (floating toolbar, settings popover, completion card).

import './game.css';
import type { AppNavigator, Screen } from '../main';
import { restoreEngine } from '../engine/savedGame';
import { loadPuzzleTextures, PuzzleTextures } from '../render/PuzzleTextures';
import { BOARD_BACKGROUNDS, BoardBackground, Settings, TraySize, Tuning } from '../services/settings';
import { PuzzleStore } from '../services/store';
import { Fullscreen } from '../services/fullscreen';
import { h, icon } from '../ui/dom';
import { Icons } from '../ui/icons';
import { GameSession } from './GameSession';
import { GameView } from './GameView';
import { openTuningPanel } from './TuningPanel';

export class GameScreen implements Screen {
  readonly element: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly loading: HTMLElement;
  private readonly progressLabel: HTMLElement;
  private readonly edgesButton: HTMLButtonElement;
  private readonly trayNote: HTMLElement;
  private popover: HTMLElement | null = null;
  private completion: HTMLElement | null = null;
  private view: GameView | null = null;
  private textures: PuzzleTextures | null = null;
  private session: GameSession | null = null;
  private destroyed = false;
  private unsubscribe: (() => void) | null = null;
  private locked = 0;
  private total = 0;

  constructor(private readonly nav: AppNavigator, private readonly puzzleID: string) {
    this.surface = h('div.game-surface');
    this.progressLabel = h('span.toolbar-progress', { 'aria-live': 'polite' });
    this.edgesButton = h('button.btn-icon.toolbar-button', { 'aria-label': 'Show only edge pieces', 'aria-pressed': 'false', onclick: () => this.toggleEdges() }, icon(Icons.edges));
    const settingsButton = h('button.btn-icon.toolbar-button', { 'aria-label': 'Settings', onclick: (e: Event) => this.toggleSettings(e.currentTarget as HTMLElement) }, icon(Icons.settings));
    const toolbar = h('div.game-toolbar', { role: 'toolbar', 'aria-label': 'Puzzle controls' },
      h('button.btn-icon.toolbar-button', { 'aria-label': 'Back to puzzles', onclick: () => this.nav.showLibrary() }, icon(Icons.back)),
      h('span.toolbar-divider'),
      this.progressLabel,
      h('span.toolbar-divider.progress-divider'),
      h('button.btn-icon.toolbar-button', { 'aria-label': 'Fit puzzle to screen', onclick: () => this.view?.fitToScreen() }, icon(Icons.fit)),
      this.edgesButton,
      settingsButton,
    );
    this.loading = h('div.game-loading', {}, h('div.spinner'), h('p', {}, 'Preparing pieces…'), h('div.loading-bar', {}, h('div.loading-fill')));
    this.trayNote = h('div.tray-note', { hidden: true });
    this.element = h('div.game', {}, this.surface, toolbar, this.trayNote, this.loading, h('div.safe-probe'));
    this.applyChrome();
    this.unsubscribe = Settings.subscribe(() => this.applyChrome());
    void this.load();
  }

  private applyChrome() {
    const s = Settings.get();
    const theme = BOARD_BACKGROUNDS[s.background];
    this.element.dataset.board = theme.dark ? 'dark' : 'light';
    this.element.style.setProperty('--board-color', `#${theme.board.toString(16).padStart(6, '0')}`);
    this.element.classList.toggle('hide-progress', !s.showProgress);
  }

  private async load() {
    try {
      const [summary, save, image] = await Promise.all([
        PuzzleStore.getSummary(this.puzzleID), PuzzleStore.loadSave(this.puzzleID), PuzzleStore.getImage(this.puzzleID),
      ]);
      if (!summary || !save || !image) throw new Error('This puzzle could not be found.');
      const engine = restoreEngine(save);
      this.session = new GameSession(this.puzzleID, engine, summary);
      this.session.touch();
      this.total = engine.pieceCount;
      this.locked = engine.lockedCount;
      this.updateProgress();
      const fill = this.loading.querySelector<HTMLElement>('.loading-fill')!;
      this.textures = await loadPuzzleTextures(image.image, engine.geometry, {
        onProgress: (f) => { fill.style.transform = `scaleX(${f})`; },
        isCancelled: () => this.destroyed,
      });
      if (this.destroyed) { this.textures.destroy(); this.textures = null; return; }
      this.view = await GameView.create(this.surface, this.session, this.textures, {
        onProgress: (locked, total) => { this.locked = locked; this.total = total; this.updateProgress(); },
        onTrayChanged: (info) => this.updateTrayNote(info),
        onCompleted: () => this.showCompletion(),
      }, { viewport: save.viewport, trayFirstVisiblePiece: save.trayFirstVisiblePiece, edgesOnly: save.edgesOnly });
      if (this.destroyed) { this.view.destroy(); this.view = null; return; }
      if (import.meta.env.DEV) (window as unknown as { __game?: GameView }).__game = this.view;
      this.edgesButton.setAttribute('aria-pressed', String(this.view.edgesOnly));
      this.element.classList.add('ready');
      if (engine.isComplete) this.element.classList.add('completed');
      window.setTimeout(() => this.loading.remove(), 400);
    } catch (error) {
      console.error(error);
      this.loading.replaceChildren(
        h('p', {}, (error as Error)?.message || 'This puzzle could not be opened.'),
        h('button.btn.btn-secondary', { onclick: () => this.nav.showLibrary() }, 'Back to Puzzles'),
      );
    }
  }

  private updateProgress() {
    const pct = this.total ? Math.floor((this.locked / this.total) * 100) : 0;
    this.progressLabel.textContent = `${pct}%`;
    this.progressLabel.setAttribute('aria-label', `${this.locked} of ${this.total} pieces placed`);
  }

  private updateTrayNote(info: { displayed: number; remaining: number; edgesOnly: boolean }) {
    if (info.displayed > 0 || this.element.classList.contains('completed')) { this.trayNote.hidden = true; return; }
    this.trayNote.hidden = false;
    if (info.edgesOnly && info.remaining > 0) {
      this.trayNote.replaceChildren(
        h('span', {}, 'All edge pieces are on the board.'),
        h('button.btn.btn-plain', { onclick: () => this.toggleEdges(false) }, 'Show all pieces'),
      );
    } else {
      this.trayNote.replaceChildren(h('span', {}, 'All pieces are on the board.'));
    }
  }

  private toggleEdges(force?: boolean) {
    if (!this.view) return;
    const on = force ?? !this.view.edgesOnly;
    this.view.setEdgesOnly(on);
    this.edgesButton.setAttribute('aria-pressed', String(on));
  }

  // MARK: Settings popover

  private toggleSettings(anchor: HTMLElement) {
    if (this.popover) { this.closePopover(); return; }
    const s = Settings.get();
    const toggle = (label: string, value: boolean, set: (v: boolean) => void) => {
      const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label }) as HTMLInputElement;
      input.checked = value;
      input.addEventListener('change', () => set(input.checked));
      return h('label.setting-row', {}, h('span', {}, label), h('span.switch', {}, input, h('span.switch-track', {}, h('span.switch-thumb'))));
    };
    const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Board colour' },
      ...(Object.keys(BOARD_BACKGROUNDS) as BoardBackground[]).map((key) => {
        const b = BOARD_BACKGROUNDS[key];
        const button = h('button.swatch', {
          role: 'radio', 'aria-checked': String(s.background === key), 'aria-label': b.name, title: b.name,
          style: `--swatch:#${b.board.toString(16).padStart(6, '0')}`,
          onclick: () => { Settings.update({ background: key }); swatches.querySelectorAll('.swatch').forEach((el) => el.setAttribute('aria-checked', String(el === button))); },
        });
        return button;
      }));
    const sizes: TraySize[] = ['small', 'medium', 'large'];
    const segmented = h('div.segmented', { role: 'radiogroup', 'aria-label': 'Tray size' },
      ...sizes.map((size) => {
        const button = h('button.segment', {
          role: 'radio', 'aria-checked': String(s.traySize === size),
          onclick: () => { Settings.update({ traySize: size }); segmented.querySelectorAll('.segment').forEach((el) => el.setAttribute('aria-checked', String(el === button))); },
        }, size[0].toUpperCase() + size.slice(1));
        return button;
      }));
    const popover = h('div.popover.settings-popover', { role: 'dialog', 'aria-label': 'Settings' },
      Fullscreen.available ? toggle('Full screen', Fullscreen.active, (v) => { void Fullscreen.set(v); }) : null,
      toggle('Sound effects', s.sound, (v) => Settings.update({ sound: v })),
      toggle('Show progress', s.showProgress, (v) => Settings.update({ showProgress: v })),
      toggle('Piece shadows', s.shadows, (v) => Settings.update({ shadows: v })),
      h('div.setting-group', {}, h('div.setting-label', {}, 'Board colour'), swatches),
      h('div.setting-group', {}, h('div.setting-label', {}, 'Tray size'), segmented),
      Tuning.panelEnabled ? h('button.btn.btn-plain.tuning-link', { onclick: () => { this.closePopover(); openTuningPanel(this.element); } }, 'Tuning…') : null,
    );
    const r = anchor.getBoundingClientRect();
    const host = this.element.getBoundingClientRect();
    popover.style.top = `${r.bottom - host.top + 10}px`;
    popover.style.right = `${Math.max(12, host.right - r.right - 60)}px`;
    this.element.append(popover);
    this.popover = popover;
    requestAnimationFrame(() => popover.classList.add('open'));
    const outside = (e: PointerEvent) => {
      if (!popover.contains(e.target as Node) && !anchor.contains(e.target as Node)) this.closePopover();
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') this.closePopover(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    this.closePopoverListeners = () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }
  private closePopoverListeners: (() => void) | null = null;

  private closePopover() {
    this.closePopoverListeners?.();
    this.closePopoverListeners = null;
    const p = this.popover;
    this.popover = null;
    if (!p) return;
    p.classList.remove('open');
    window.setTimeout(() => p.remove(), 180);
  }

  // MARK: Completion

  private showCompletion() {
    this.element.classList.add('completed');
    if (this.completion) return;
    const card = h('div.completion-card', { role: 'status' },
      h('div.completion-badge', {}, icon(Icons.check)),
      h('div.completion-text', {},
        h('h2', {}, 'Puzzle complete'),
        h('p', {}, `${this.total} pieces`)),
      h('button.btn.btn-primary', { onclick: () => this.nav.showLibrary() }, 'Done'),
      h('button.btn-icon.completion-close', { 'aria-label': 'Hide message', onclick: () => card.classList.add('dismissed') }, icon(Icons.close)),
    );
    this.completion = card;
    this.element.append(card);
    requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add('visible')));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.closePopover();
    this.unsubscribe?.();
    if (this.view) {
      void this.view.flush();
      this.view.destroy();
      this.view = null;
    } else {
      void this.session?.flush();
    }
    this.textures?.destroy();
    this.textures = null;
  }
}
