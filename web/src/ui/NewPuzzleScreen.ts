// New-puzzle sheet: choose a photo (or reuse an existing puzzle's photo), optionally crop it to
// a fixed aspect, pick a piece count, and start.

import './newPuzzle.css';
import type { AppNavigator, Screen } from '../main';
import { h, icon, prefersReducedMotion } from './dom';
import { Icons } from './icons';
import { CropView } from './cropView';
import { PIECE_COUNT_OPTIONS, GridDimensions, pieceCountOf } from '../engine/grid';
import type { PuzzleSummary } from '../engine/savedGame';
import { PuzzleStore } from '../services/store';
import {
  DecodedImage, ImageImportError, createPuzzle, createPuzzleFromExisting, decodeImageFile, gridFor,
  outputSize, prepareImage, releaseDecodedImage,
} from '../services/imageImport';

const LAST_TARGET_KEY = 'jigsaw.lastPieceTarget';
const DEFAULT_TARGET = 96;

interface AspectOption { id: string; label: string; ratio: number | null; spoken: string }

const ASPECTS: AspectOption[] = [
  { id: 'original', label: 'Original', ratio: null, spoken: 'Original, no crop' },
  { id: '1:1', label: 'Square', ratio: 1, spoken: 'Square' },
  { id: '4:3', label: '4:3', ratio: 4 / 3, spoken: '4 by 3' },
  { id: '3:4', label: '3:4', ratio: 3 / 4, spoken: '3 by 4' },
  { id: '3:2', label: '3:2', ratio: 3 / 2, spoken: '3 by 2' },
  { id: '2:3', label: '2:3', ratio: 2 / 3, spoken: '2 by 3' },
  { id: '16:9', label: '16:9', ratio: 16 / 9, spoken: '16 by 9' },
  { id: '9:16', label: '9:16', ratio: 9 / 16, spoken: '9 by 16' },
];

function loadTarget(): number {
  try {
    const value = Number(localStorage.getItem(LAST_TARGET_KEY));
    if ((PIECE_COUNT_OPTIONS as readonly number[]).includes(value)) return value;
  } catch { /* storage unavailable */ }
  return DEFAULT_TARGET;
}

function saveTarget(value: number) {
  try { localStorage.setItem(LAST_TARGET_KEY, String(value)); } catch { /* ignore */ }
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 0)));

function aspectGlyph(ratio: number | null): HTMLElement {
  if (ratio === null) return icon(Icons.photo, 'icon np-glyph np-glyph-photo');
  const max = 19;
  const w = ratio >= 1 ? max : max * ratio;
  const hgt = ratio >= 1 ? max / ratio : max;
  return h('span.np-glyph', { 'aria-hidden': 'true' },
    h('span.np-glyph-shape', { style: `width:${w.toFixed(1)}px;height:${hgt.toFixed(1)}px` }));
}

interface ChipOption<T> { value: T; label: string; spoken?: string; glyph?: HTMLElement }

/** A radio group of chips with roving focus and arrow-key selection. */
function chipGroup<T>(label: string, className: string, options: ChipOption<T>[], selected: T, onSelect: (value: T) => void): HTMLElement {
  const group = h(`div.np-chips.${className}`, { role: 'radiogroup', 'aria-label': label });
  const buttons = options.map((option) => h('button.np-chip', {
    type: 'button', role: 'radio', 'aria-label': option.spoken ?? null,
  }, option.glyph ?? null, h('span.np-chip-label', {}, option.label)));
  const select = (index: number, focus: boolean) => {
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === index));
      b.tabIndex = i === index ? 0 : -1;
    });
    if (focus) buttons[index].focus();
    onSelect(options[index].value);
  };
  buttons.forEach((b, i) => {
    const on = options[i].value === selected;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
    b.addEventListener('click', () => { if (b.getAttribute('aria-checked') !== 'true') select(i, false); });
  });
  group.addEventListener('keydown', (e) => {
    const current = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    select((current + delta + buttons.length) % buttons.length, true);
  });
  group.append(...buttons);
  return group;
}

export class NewPuzzleScreen implements Screen {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private decoded: DecodedImage | null = null;
  private existing: PuzzleSummary | null = null;
  private storedURL: string | null = null;
  private cropView: CropView | null = null;
  private aspect: AspectOption = ASPECTS[0];
  private target = loadTarget();
  private busy = false;
  private decoding = false;
  private destroyed = false;
  private leaving = false;
  private dragDepth = 0;
  private readonly inerted: HTMLElement[] = [];

  // Elements of the current step.
  private chooseButton: HTMLButtonElement | null = null;
  private changeButton: HTMLButtonElement | null = null;
  private errorEl: HTMLElement | null = null;
  private resultEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private startButton: HTMLButtonElement | null = null;
  private lastResult = '';

  constructor(private readonly nav: AppNavigator, private readonly fromPuzzleID: string | undefined, private readonly onClose: () => void) {
    this.closeButton = h('button.btn-icon.np-close', { type: 'button', 'aria-label': 'Close', onclick: () => this.close() }, icon(Icons.close));
    this.fileInput = h('input.visually-hidden', { type: 'file', accept: 'image/*', tabindex: -1, 'aria-hidden': 'true' });
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.useFile(file);
    });

    const header = h('header.np-header', {},
      h('h1#np-title.np-title', {}, 'New Puzzle'),
      this.closeButton);
    this.body = h('div.np-body');
    this.element = h('div.np-sheet.is-entering', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'np-title', tabindex: -1 },
      header, this.body, h('div.np-drop-overlay', { 'aria-hidden': 'true' }, h('span', {}, 'Drop to Use This Photo')), this.fileInput);

    // iOS Safari only applies :active press states when a touch listener is present.
    this.element.addEventListener('touchstart', () => {}, { passive: true });

    if (fromPuzzleID) {
      this.renderMessage(h('div.spinner', { role: 'status', 'aria-label': 'Loading' }));
      void this.loadExisting(fromPuzzleID);
    } else {
      this.renderChoose();
      this.installDrop();
    }
    document.addEventListener('keydown', this.onKey);
  }

  didAppear(): void {
    const parent = this.element.parentElement;
    if (parent) {
      for (const sibling of Array.from(parent.children)) {
        if (sibling !== this.element && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          this.inerted.push(sibling);
        }
      }
    }
    void this.element.offsetWidth; // commit the entering state so the transition runs
    requestAnimationFrame(() => this.element.classList.remove('is-entering'));
    this.element.focus({ preventScroll: true });
  }

  destroy(): void {
    this.destroyed = true;
    document.removeEventListener('keydown', this.onKey);
    for (const el of this.inerted) el.inert = false;
    this.inerted.length = 0;
    this.cropView?.destroy();
    this.cropView = null;
    if (this.decoded) { releaseDecodedImage(this.decoded); this.decoded = null; }
    if (this.storedURL) { URL.revokeObjectURL(this.storedURL); this.storedURL = null; }
  }

  // MARK: Sheet

  private close() {
    if (this.busy || this.leaving) return;
    this.leaving = true;
    this.element.classList.add('is-leaving');
    // Skip if the app already closed this sheet: onClose closes whichever overlay is current.
    window.setTimeout(() => { if (!this.destroyed) this.onClose(); }, prefersReducedMotion() ? 0 : 240);
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    this.close();
  };

  private installDrop() {
    const accepts = (e: DragEvent) => !this.busy && !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    this.element.addEventListener('dragenter', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      this.dragDepth++;
      this.element.classList.add('is-drop-target');
    });
    this.element.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    });
    this.element.addEventListener('dragleave', (e) => {
      if (!accepts(e)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (!this.dragDepth) this.element.classList.remove('is-drop-target');
    });
    this.element.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dragDepth = 0;
      this.element.classList.remove('is-drop-target');
      if (this.busy) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      const file = files.find((f) => f.type.startsWith('image/')) ?? files[0];
      if (file) void this.useFile(file);
    });
  }

  // MARK: Choosing a photo

  private pick() {
    if (this.busy || this.decoding) return;
    this.fileInput.click();
  }

  private async useFile(file: File) {
    if (this.busy || this.decoding) return;
    if (file.type && !file.type.startsWith('image/')) {
      this.showError('That file isn’t an image. Choose a photo instead.');
      return;
    }
    this.setDecoding(true);
    try {
      const decoded = await decodeImageFile(file);
      if (this.destroyed) { releaseDecodedImage(decoded); return; }
      const previous = this.decoded;
      this.decoded = decoded;
      this.aspect = ASPECTS[0];
      this.setDecoding(false);
      this.renderEdit();
      if (previous) releaseDecodedImage(previous);
    } catch (e) {
      if (this.destroyed) return;
      this.setDecoding(false);
      this.showError(e instanceof ImageImportError ? e.message : 'This photo couldn’t be opened. Try another one.');
    }
  }

  private setDecoding(on: boolean) {
    this.decoding = on;
    this.element.classList.toggle('is-decoding', on);
    const button = this.chooseButton ?? this.changeButton;
    if (!button) return;
    button.disabled = on;
    if (this.chooseButton) {
      this.chooseButton.replaceChildren(...(on
        ? [h('span.np-spinner', { 'aria-hidden': 'true' }), 'Opening…']
        : [icon(Icons.photo, 'icon np-choose-icon'), 'Choose Photo']));
    }
    if (on) this.showError('');
  }

  // MARK: Steps

  private resetStep() {
    this.cropView?.destroy();
    this.cropView = null;
    this.chooseButton = this.changeButton = this.startButton = null;
    this.errorEl = this.resultEl = this.hintEl = null;
    this.lastResult = '';
  }

  private renderMessage(...content: (Node | string)[]) {
    this.resetStep();
    this.body.className = 'np-body is-message';
    this.body.replaceChildren(h('div.np-message', {}, ...content));
  }

  private renderChoose() {
    this.resetStep();
    this.chooseButton = h('button.btn.btn-primary.np-choose', { type: 'button', onclick: () => this.pick() },
      icon(Icons.photo, 'icon np-choose-icon'), 'Choose Photo');
    this.errorEl = h('p.np-error', { role: 'alert' });
    this.body.className = 'np-body is-choose';
    this.body.replaceChildren(h('div.np-drop', {},
      h('div.np-drop-art', {}, icon(Icons.photo, 'icon')),
      h('h2.np-drop-title', {}, 'Choose a Photo'),
      h('p.np-drop-text', {}, 'Pick one from your library, take a new one, or drag an image here.'),
      this.chooseButton,
      this.errorEl,
      h('p.np-drop-note', {}, 'Your photos stay on this device.')));
  }

  private renderEdit() {
    const decoded = this.decoded!;
    this.resetStep();
    const cropView = new CropView({ interactive: true, onChange: () => this.updateResult() });
    cropView.setImage(decoded.objectURL, decoded.width, decoded.height);
    this.cropView = cropView;

    this.hintEl = h('span.np-hint', {}, 'Drag to reposition · Pinch to zoom');
    this.changeButton = h('button.btn.btn-plain.np-change', { type: 'button', onclick: () => this.pick() },
      icon(Icons.photo, 'icon np-change-icon'), 'Choose Different Photo');
    const stage = h('section.np-stage', { 'aria-label': 'Photo' },
      h('div.np-canvas', {}, cropView.element),
      h('div.np-stage-bar', {}, this.hintEl, this.changeButton));

    const aspects = chipGroup('Crop', 'np-aspects',
      ASPECTS.map((a) => ({ value: a, label: a.label, spoken: a.spoken, glyph: aspectGlyph(a.ratio) })),
      this.aspect, (a) => this.setAspect(a));

    const controls = h('aside.np-controls', {},
      h('section.np-section', {}, h('h2.np-label', {}, 'Crop'), aspects),
      this.piecesSection(),
      this.footer());

    this.body.className = 'np-body is-edit';
    this.body.replaceChildren(stage, controls);
    this.updateHint();
    this.updateResult();
  }

  private async loadExisting(id: string) {
    let summary: PuzzleSummary | undefined, stored;
    try {
      [summary, stored] = await Promise.all([PuzzleStore.getSummary(id), PuzzleStore.getImage(id)]);
    } catch { /* handled below */ }
    if (this.destroyed) return;
    if (!summary || !stored) {
      this.renderMessage(
        h('h2.np-drop-title', {}, 'Photo Unavailable'),
        h('p.np-drop-text', {}, 'The original photo for this puzzle could not be found.'),
        h('button.btn.btn-secondary', { type: 'button', onclick: () => this.close() }, 'Close'));
      return;
    }
    this.existing = summary;
    this.storedURL = URL.createObjectURL(stored.image);
    this.resetStep();
    const cropView = new CropView({ interactive: false });
    cropView.setImage(this.storedURL, summary.imageWidth, summary.imageHeight);
    this.cropView = cropView;

    const stage = h('section.np-stage', { 'aria-label': 'Photo' }, h('div.np-canvas', {}, cropView.element));
    const controls = h('aside.np-controls.is-existing', {},
      h('section.np-section.np-intro', {},
        h('h2.np-intro-title', {}, 'Same Photo, New Puzzle'),
        h('p.np-intro-text', {}, 'Choose a piece count. Your current puzzle stays just as it is.')),
      this.piecesSection(),
      this.footer());
    this.body.className = 'np-body is-edit is-existing';
    this.body.replaceChildren(stage, controls);
    this.updateResult();
  }

  private piecesSection(): HTMLElement {
    const counts = chipGroup('Pieces', 'np-counts',
      PIECE_COUNT_OPTIONS.map((n) => ({ value: n as number, label: String(n), spoken: `About ${n} pieces` })),
      this.target, (n) => { this.target = n; saveTarget(n); this.updateResult(); });
    this.resultEl = h('p.np-result', { 'aria-live': 'polite' });
    return h('section.np-section', {}, h('h2.np-label', {}, 'Pieces'), counts, this.resultEl);
  }

  private footer(): HTMLElement {
    this.errorEl = h('p.np-error', { role: 'alert' });
    this.startButton = h('button.btn.btn-primary.np-start', { type: 'button', onclick: () => void this.start() }, 'Start Puzzle');
    return h('div.np-footer', {}, this.errorEl, this.startButton);
  }

  // MARK: Updates

  private setAspect(aspect: AspectOption) {
    this.aspect = aspect;
    this.cropView?.setAspect(aspect.ratio);
    this.updateHint();
    this.updateResult();
  }

  private updateHint() {
    this.hintEl?.classList.toggle('is-visible', this.aspect.ratio !== null);
  }

  /** The grid the puzzle will really get (same inputs createPuzzle will see). */
  private currentGrid(): GridDimensions | null {
    if (this.existing) return gridFor(this.existing.imageWidth, this.existing.imageHeight, this.target);
    if (!this.decoded) return null;
    const crop = this.cropView?.getCropPixels();
    const size = outputSize(crop?.width ?? this.decoded.width, crop?.height ?? this.decoded.height);
    return gridFor(size.width, size.height, this.target);
  }

  private updateResult() {
    const grid = this.currentGrid();
    if (!grid || !this.resultEl) return;
    const key = `${grid.columns}x${grid.rows}`;
    if (key === this.lastResult) return;
    this.lastResult = key;
    this.resultEl.replaceChildren(
      h('span.np-result-grid', {}, `${grid.columns} × ${grid.rows}`),
      h('span.np-result-dot', { 'aria-hidden': 'true' }, '·'),
      h('strong.np-result-count', {}, `${pieceCountOf(grid)} pieces`));
  }

  private showError(message: string) {
    if (!this.errorEl) return;
    this.errorEl.textContent = message;
    this.errorEl.classList.toggle('is-visible', !!message);
  }

  private setBusy(on: boolean) {
    this.busy = on;
    this.element.classList.toggle('is-busy', on);
    this.closeButton.disabled = on;
    if (this.changeButton) this.changeButton.disabled = on;
    if (!this.startButton) return;
    this.startButton.disabled = on;
    this.startButton.replaceChildren(...(on ? [h('span.np-spinner', { 'aria-hidden': 'true' }), 'Preparing…'] : ['Start Puzzle']));
  }

  private async start() {
    if (this.busy || this.decoding) return;
    this.showError('');
    this.setBusy(true);
    await nextFrame(); // let the busy state paint before the synchronous canvas work
    try {
      let id: string;
      if (this.fromPuzzleID) {
        id = await createPuzzleFromExisting(this.fromPuzzleID, this.target);
      } else {
        if (!this.decoded) throw new ImageImportError('Choose a photo first.');
        const prepared = await prepareImage(this.decoded, this.cropView?.getCropPixels() ?? undefined);
        id = await createPuzzle(prepared, this.target);
      }
      if (this.destroyed) return;
      this.nav.openPuzzle(id);
    } catch (e) {
      if (this.destroyed) return;
      this.setBusy(false);
      const quota = e instanceof DOMException && e.name === 'QuotaExceededError';
      this.showError(e instanceof ImageImportError ? e.message
        : quota ? 'There isn’t enough storage on this device to save the puzzle.'
          : 'The puzzle couldn’t be created. Please try again.');
    }
  }
}
