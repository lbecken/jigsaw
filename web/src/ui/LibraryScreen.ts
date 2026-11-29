// Home screen: the player's puzzles as a grid of large photo cards, most recently played first.

import './library.css';
import type { AppNavigator, Screen } from '../main';
import { h, icon, prefersReducedMotion, relativeDay } from './dom';
import { Icons } from './icons';
import { showMenu } from './menu';
import { confirmDialog } from './dialog';
import { PuzzleStore } from '../services/store';
import { restartPuzzle } from '../services/puzzleActions';
import { BackupError, deliverFile, exportBackup, formatBytes, restoreBackup } from '../services/backup';
import { PuzzleSummary, summaryCompleted, summaryProgress } from '../engine/savedGame';

const line = (body: string) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
/** Photo with a plus: "new puzzle from this image". */
const photoPlus = line('<path d="M20.5 12.5V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V8A2.5 2.5 0 0 1 6 5.5h7"/><circle cx="9" cy="10.5" r="1.5"/><path d="M20.5 17l-4.5-4.5-8 7"/><path d="M18.5 2.5v6M15.5 5.5h6"/>');
const checkBold = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12.5l4 4L18 8"/></svg>';

interface CardView {
  root: HTMLElement;
  frame: HTMLButtonElement;
  img: HTMLImageElement;
  title: HTMLElement;
  sub: HTMLElement;
  more: HTMLButtonElement;
  summary: PuzzleSummary;
  thumbRequested: boolean;
}

function statusText(s: PuzzleSummary): string {
  if (summaryCompleted(s)) return 'Completed';
  if (!s.started && s.lockedCount === 0) return 'Not started';
  return `${Math.floor(summaryProgress(s) * 100)}% complete`;
}

export class LibraryScreen implements Screen {
  readonly element: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly content: HTMLElement;
  private grid: HTMLElement | null = null;
  private readonly cards = new Map<string, CardView>();
  private readonly viewsByFrame = new WeakMap<Element, CardView>();
  private readonly thumbURLs = new Map<string, string>();
  private readonly observer: IntersectionObserver | null;
  private closeMenu: (() => void) | null = null;
  private destroyed = false;
  private scrollFrame = 0;
  private firstRender = true;
  private puzzleCount = 0;
  private readonly restoreInput: HTMLInputElement;

  constructor(private readonly nav: AppNavigator) {
    const newPuzzle = () => nav.newPuzzle();
    const moreButton = h('button.btn-icon.library-more', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Backup and restore' },
      icon(Icons.more, 'icon'));
    moreButton.addEventListener('click', () => this.openLibraryMenu(moreButton));
    const header = h('header.library-header', {},
      h('h1.library-title', {}, 'Puzzles'),
      h('div.library-actions', {},
        moreButton,
        h('button.btn.btn-primary.library-new', { type: 'button', onclick: newPuzzle },
          icon(Icons.plus, 'icon library-new-icon'), 'New Puzzle')));
    this.restoreInput = h('input.visually-hidden', { type: 'file', accept: '.zip,application/zip,application/x-zip-compressed', tabindex: -1, 'aria-hidden': 'true' }) as HTMLInputElement;
    this.restoreInput.addEventListener('change', () => {
      const file = this.restoreInput.files?.[0];
      this.restoreInput.value = '';
      if (file) void this.restore(file);
    });
    this.content = h('div.library-content');
    this.scroller = h('div.library-scroll', {}, h('div.library-inner', {}, header, this.content));

    // Compact bar that fades in once the large title has scrolled away (keeps New Puzzle reachable).
    const bar = h('div.library-bar', { 'aria-hidden': 'true' },
      h('span.library-bar-title', {}, 'Puzzles'),
      h('button.btn.btn-primary.library-bar-new', { type: 'button', tabindex: -1, onclick: newPuzzle, 'aria-label': 'New Puzzle' },
        icon(Icons.plus, 'icon library-new-icon'), 'New Puzzle'));

    this.element = h('div.library', {}, this.scroller, bar, this.restoreInput);
    // iOS Safari only applies :active press states when a touch listener is present.
    this.element.addEventListener('touchstart', () => {}, { passive: true });
    this.scroller.addEventListener('scroll', () => {
      if (this.scrollFrame) return;
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = 0;
        const scrolled = this.scroller.scrollTop > header.offsetHeight - 40;
        if (scrolled !== this.element.classList.contains('is-scrolled')) {
          this.element.classList.toggle('is-scrolled', scrolled);
          bar.setAttribute('aria-hidden', String(!scrolled));
          bar.querySelector('button')!.tabIndex = scrolled ? 0 : -1;
        }
      });
    }, { passive: true });

    this.observer = 'IntersectionObserver' in window
      ? new IntersectionObserver((entries) => this.onIntersect(entries), { root: this.scroller, rootMargin: '600px 0px' })
      : null;

    void this.refresh();
  }

  destroy(): void {
    this.destroyed = true;
    this.closeMenu?.();
    this.observer?.disconnect();
    if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame);
    for (const url of this.thumbURLs.values()) URL.revokeObjectURL(url);
    this.thumbURLs.clear();
  }

  // MARK: Data

  private async refresh(): Promise<void> {
    let summaries: PuzzleSummary[];
    try {
      summaries = await PuzzleStore.listSummaries();
    } catch {
      if (!this.destroyed) this.renderError();
      return;
    }
    if (this.destroyed) return;
    this.puzzleCount = summaries.length;
    if (summaries.length === 0) this.renderEmpty();
    else this.renderGrid(summaries);
    this.firstRender = false;
  }

  // MARK: Rendering

  private renderEmpty() {
    this.resetGrid();
    this.element.classList.add('is-empty');
    this.content.replaceChildren(h('div.library-empty', {},
      h('div.library-empty-art', { 'aria-hidden': 'true' },
        h('span.empty-photo.empty-photo-left'),
        h('span.empty-photo.empty-photo-right'),
        h('span.empty-photo.empty-photo-front', {}, icon(Icons.piece, 'icon'))),
      h('h2.library-empty-title', {}, 'No Puzzles Yet'),
      h('p.library-empty-text', {}, 'Turn your photos into jigsaw puzzles.'),
      h('button.btn.btn-primary.library-new.library-empty-button', { type: 'button', onclick: () => this.nav.newPuzzle() },
        icon(Icons.plus, 'icon library-new-icon'), 'New Puzzle'),
      h('button.btn.btn-plain.library-restore-link', { type: 'button', onclick: () => this.restoreInput.click() }, 'Restore from Backup…')));
  }

  private renderError() {
    this.resetGrid();
    this.element.classList.add('is-empty');
    this.content.replaceChildren(h('div.library-empty', {},
      h('h2.library-empty-title', {}, 'Your Puzzles Couldn’t Be Loaded'),
      h('p.library-empty-text', {}, 'Storage may be unavailable in this browsing mode.'),
      h('button.btn.btn-secondary', { type: 'button', onclick: () => void this.refresh() }, 'Try Again')));
  }

  private resetGrid() {
    this.grid = null;
    this.observer?.disconnect();
    this.cards.clear();
  }

  private renderGrid(summaries: PuzzleSummary[]) {
    this.element.classList.remove('is-empty');
    if (!this.grid) {
      this.grid = h('div.library-grid', { role: 'list' });
      this.content.replaceChildren(this.grid);
    }
    const live = new Set(summaries.map((s) => s.id));
    for (const [id, view] of this.cards) {
      if (live.has(id)) continue;
      this.observer?.unobserve(view.frame);
      view.root.remove();
      this.cards.delete(id);
      const url = this.thumbURLs.get(id);
      if (url) { URL.revokeObjectURL(url); this.thumbURLs.delete(id); }
    }
    summaries.forEach((summary, index) => {
      let view = this.cards.get(summary.id);
      if (!view) {
        view = this.createCard(summary);
        if (this.firstRender) view.root.style.setProperty('--enter-delay', `${Math.min(index, 8) * 40}ms`);
        this.cards.set(summary.id, view);
      } else {
        view.summary = summary;
        this.fillMeta(view);
      }
      this.grid!.append(view.root); // appending re-orders existing cards
    });
  }

  private createCard(summary: PuzzleSummary): CardView {
    const img = h('img.card-image', { alt: '', decoding: 'async', draggable: 'false' });
    const frame = h('button.card-frame', { type: 'button' }, img);
    const more = h('button.btn-icon.card-more', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'More options' },
      icon(Icons.more, 'icon'));
    const title = h('div.card-title');
    const sub = h('div.card-sub');
    const meta = h('div.card-meta', {}, h('div.card-row', {}, title, more), sub);
    const root = h('article.card', { role: 'listitem' }, frame, meta);
    const view: CardView = { root, frame, img, title, sub, more, summary, thumbRequested: false };
    this.viewsByFrame.set(frame, view);
    const open = () => this.nav.openPuzzle(view.summary.id);
    frame.addEventListener('click', open);
    meta.addEventListener('click', (e) => { if (!(e.target as Element).closest('.card-more')) open(); });
    more.addEventListener('click', () => this.openMenu(view));
    // Long-press / secondary click on the photo opens the same menu.
    frame.addEventListener('contextmenu', (e) => { e.preventDefault(); this.openMenu(view); });
    this.fillMeta(view);
    if (this.observer) this.observer.observe(frame);
    else void this.loadThumbnail(view);
    return view;
  }

  private fillMeta(view: CardView) {
    const s = view.summary;
    const completed = summaryCompleted(s);
    const notStarted = !completed && !s.started && s.lockedCount === 0;
    const percent = completed ? 100 : Math.floor(summaryProgress(s) * 100);
    const day = relativeDay(s.lastPlayedAt);
    view.frame.setAttribute('aria-label', `${s.pieceCount} pieces, ${statusText(s)}, last played ${day.toLowerCase()}`);
    view.more.setAttribute('aria-label', `Options for ${s.pieceCount}-piece puzzle`);
    view.root.classList.toggle('is-completed', completed);

    let status: HTMLElement;
    if (completed) {
      status = h('span.card-status.card-status-done', {},
        h('span.card-check', {}, icon(checkBold, 'icon')),
        h('span.card-done-label', {}, 'Completed'),
        h('span.card-sep', { 'aria-hidden': 'true' }, '·'),
        h('span.card-percent', {}, '100%'));
    } else if (notStarted) {
      status = h('span.card-status', {}, 'Not started');
    } else {
      status = h('span.card-status', {},
        h('span.card-progress', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, 'aria-label': 'Progress' },
          h('span.card-progress-fill', { style: `width:${Math.max(percent, 1.5)}%` })),
        h('span.card-percent', {}, `${percent}%`));
    }
    view.title.textContent = `${s.pieceCount} pieces`;
    view.sub.replaceChildren(status, h('span.card-date', {}, day));
    if (completed && !view.frame.querySelector('.card-badge')) {
      view.frame.append(h('span.card-badge', { 'aria-hidden': 'true' }, icon(checkBold, 'icon')));
    } else if (!completed) {
      view.frame.querySelector('.card-badge')?.remove();
    }
  }

  // MARK: Thumbnails (loaded lazily as cards approach the viewport)

  private onIntersect(entries: IntersectionObserverEntry[]) {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      this.observer?.unobserve(entry.target);
      const view = this.viewsByFrame.get(entry.target);
      if (view) void this.loadThumbnail(view);
    }
  }

  private async loadThumbnail(view: CardView) {
    if (view.thumbRequested) return;
    view.thumbRequested = true;
    const id = view.summary.id;
    let url = this.thumbURLs.get(id);
    if (!url) {
      let stored;
      try { stored = await PuzzleStore.getImage(id); } catch { stored = undefined; }
      if (this.destroyed || !stored) return;
      url = URL.createObjectURL(stored.thumbnail);
      this.thumbURLs.set(id, url);
    }
    view.img.src = url;
    try { await view.img.decode(); } catch { /* shown when it loads */ }
    if (!this.destroyed) view.img.classList.add('is-loaded');
  }

  // MARK: Card actions

  private openMenu(view: CardView) {
    this.closeMenu?.();
    const s = view.summary;
    const canRestart = s.started || s.lockedCount > 0 || summaryCompleted(s);
    view.root.classList.add('is-menu-open');
    this.closeMenu = showMenu(view.more, [
      { label: 'New Puzzle from This Image', icon: photoPlus, action: () => this.nav.newPuzzle({ fromPuzzleID: s.id }) },
      { label: 'Export Puzzle…', icon: Icons.share, action: () => void this.backup([s.id]) },
      { label: 'Restart…', icon: Icons.restart, disabled: !canRestart, action: () => void this.confirmRestart(view) },
      { label: 'Delete…', icon: Icons.trash, destructive: true, separated: true, action: () => void this.confirmDelete(view) },
    ], {
      label: 'Puzzle options',
      onClose: () => { view.root.classList.remove('is-menu-open'); this.closeMenu = null; },
    });
  }

  // MARK: Backup & restore

  private openLibraryMenu(anchor: HTMLElement) {
    this.closeMenu?.();
    this.closeMenu = showMenu(anchor, [
      { label: 'Back Up All Puzzles…', icon: Icons.share, disabled: this.puzzleCount === 0, action: () => void this.backup() },
      { label: 'Restore from Backup…', icon: Icons.download, action: () => this.restoreInput.click() },
    ], { label: 'Backup and restore', onClose: () => { this.closeMenu = null; } });
  }

  private async backup(ids?: string[]) {
    let built: { file: File; count: number };
    try {
      built = await exportBackup(ids);
    } catch (e) {
      await confirmDialog({ title: 'Backup Failed', message: e instanceof BackupError ? e.message : 'The backup could not be created.', confirmLabel: 'OK', hideCancel: true });
      return;
    }
    if (this.destroyed) return;
    const { file, count } = built;
    const what = count === 1 ? '1 puzzle' : `${count} puzzles`;
    await confirmDialog({
      title: ids ? 'Puzzle Ready to Export' : 'Backup Ready',
      message: `${what} · ${formatBytes(file.size)}. Save the file to Files or iCloud Drive to keep it safe. To bring puzzles back, choose Restore from Backup and pick this file.`,
      confirmLabel: 'Save…',
      // Called inside the tap so the share sheet is allowed to open.
      onConfirm: () => { void deliverFile(file); },
    });
  }

  private async restore(file: File) {
    let message: string;
    let title = 'Puzzles Restored';
    try {
      const r = await restoreBackup(file);
      const parts: string[] = [];
      if (r.added) parts.push(`${r.added} ${r.added === 1 ? 'puzzle was' : 'puzzles were'} added`);
      if (r.updated) parts.push(`${r.updated} updated with newer progress`);
      if (r.upToDate) parts.push(`${r.upToDate} already up to date`);
      if (r.invalid) parts.push(`${r.invalid} couldn’t be read`);
      if (!r.added && !r.updated) title = 'Nothing to Restore';
      message = parts.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.';
    } catch (e) {
      title = 'Restore Failed';
      message = e instanceof BackupError ? e.message : 'The backup could not be restored.';
    }
    if (this.destroyed) return;
    await this.refresh();
    await confirmDialog({ title, message, confirmLabel: 'OK', hideCancel: true });
  }

  private thumbFor(view: CardView): string | undefined {
    return this.thumbURLs.get(view.summary.id);
  }

  private async confirmRestart(view: CardView) {
    const ok = await confirmDialog({
      title: 'Restart Puzzle?',
      message: 'All pieces go back to the tray and your progress on this puzzle is lost.',
      confirmLabel: 'Restart',
      imageURL: this.thumbFor(view),
    });
    if (!ok || this.destroyed) return;
    try { await restartPuzzle(view.summary.id); } catch { /* the refreshed card shows the real state */ }
    if (!this.destroyed) {
      await this.refresh();
      this.scroller.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  private async confirmDelete(view: CardView) {
    const ok = await confirmDialog({
      title: 'Delete Puzzle?',
      message: 'This puzzle and its progress will be removed from this device. This can’t be undone.',
      confirmLabel: 'Delete',
      destructive: true,
      imageURL: this.thumbFor(view),
    });
    if (!ok || this.destroyed) return;
    try { await PuzzleStore.deletePuzzle(view.summary.id); } catch { /* refresh shows the real state */ }
    if (this.destroyed) return;
    view.root.classList.add('is-removing');
    await new Promise((r) => window.setTimeout(r, prefersReducedMotion() ? 0 : 220));
    if (!this.destroyed) await this.refresh();
  }
}
