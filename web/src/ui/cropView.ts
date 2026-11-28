// Image preview with an optional fixed-aspect crop window.
//
// The crop window stays fixed in the middle of the view; the photo moves underneath it (one
// finger pans, a pinch or ctrl+wheel zooms, plain wheel / trackpad scroll pans, arrow keys
// and +/- work too). The crop is kept in decoded-image pixels and is always clamped so it
// stays inside the image. With no aspect ("Original") the whole image is shown, contained.

import { h } from './dom';
import type { Rect } from '../engine/geometry';

interface Point { x: number; y: number }

export interface CropViewOptions {
  /** Enables panning and zooming while a crop aspect is set. */
  interactive: boolean;
  /** Called whenever the crop changes. */
  onChange?: () => void;
}

const PADDING = 28;
/** Deepest zoom, relative to the largest crop that fits the image. */
const MAX_ZOOM = 6;
/** The crop's short side never gets smaller than this many image pixels (unless the image is). */
const MIN_CROP_SHORT_SIDE = 240;
const ANIMATION_MS = 380;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class CropView {
  readonly element: HTMLDivElement;
  private readonly under: HTMLImageElement;
  private readonly over: HTMLImageElement;
  private readonly window: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver;
  private imageW = 0;
  private imageH = 0;
  private ratio: number | null = null;
  private crop: Rect = { x: 0, y: 0, width: 1, height: 1 };
  private box = { width: 0, height: 0 };
  private frame: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly pointers = new Map<number, Point>();
  private origin: Point = { x: 0, y: 0 };
  private renderFrame = 0;
  private animationTimer = 0;
  private idleTimer = 0;
  private gestureScale = 1;

  constructor(private readonly options: CropViewOptions) {
    this.under = h('img.crop-under', { alt: '', draggable: 'false' });
    this.over = h('img.crop-over', { alt: '', draggable: 'false' });
    this.window = h('div.crop-window', {}, this.over, h('div.crop-grid'));
    this.element = h('div.crop-view', {}, this.under, this.window);
    this.over.addEventListener('load', () => this.element.classList.add('is-loaded'));

    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(this.element);

    if (options.interactive) {
      this.element.addEventListener('pointerdown', this.onPointerDown);
      this.element.addEventListener('pointermove', this.onPointerMove);
      this.element.addEventListener('pointerup', this.onPointerUp);
      this.element.addEventListener('pointercancel', this.onPointerUp);
      this.element.addEventListener('lostpointercapture', this.onPointerUp);
      this.element.addEventListener('wheel', this.onWheel, { passive: false });
      this.element.addEventListener('keydown', this.onKey);
      // Safari reports trackpad pinches as gesture events (touch pinches arrive as pointers).
      this.element.addEventListener('gesturestart', this.onGesture as EventListener);
      this.element.addEventListener('gesturechange', this.onGesture as EventListener);
    }
  }

  setImage(url: string, width: number, height: number): void {
    this.element.classList.remove('is-loaded');
    this.under.src = url;
    this.over.src = url;
    this.imageW = width;
    this.imageH = height;
    this.crop = { x: 0, y: 0, width, height };
    this.ratio = null;
    this.updateMode();
    this.layout();
  }

  /** Sets the crop aspect (width / height), or null for the whole image. */
  setAspect(ratio: number | null, animate = true): void {
    if (ratio === this.ratio || !this.imageW) return;
    const cx = this.crop.x + this.crop.width / 2;
    const cy = this.crop.y + this.crop.height / 2;
    const zoom = this.ratio === null ? 1 : this.maxCropWidth(this.ratio) / this.crop.width;
    this.ratio = ratio;
    if (ratio === null) {
      this.crop = { x: 0, y: 0, width: this.imageW, height: this.imageH };
    } else {
      const width = clamp(this.maxCropWidth(ratio) / zoom, this.minCropWidth(ratio), this.maxCropWidth(ratio));
      const height = width / ratio;
      this.crop = { x: cx - width / 2, y: cy - height / 2, width, height };
      this.clampPosition();
    }
    this.updateMode();
    if (animate) {
      this.element.classList.add('is-animating');
      window.clearTimeout(this.animationTimer);
      this.animationTimer = window.setTimeout(() => this.element.classList.remove('is-animating'), ANIMATION_MS);
    }
    this.layout();
    this.options.onChange?.();
  }

  /** The crop in whole decoded-image pixels, or null when showing the whole image. */
  getCropPixels(): Rect | null {
    if (this.ratio === null) return null;
    const width = clamp(Math.round(this.crop.width), 1, this.imageW);
    const height = clamp(Math.round(this.crop.height), 1, this.imageH);
    return {
      x: clamp(Math.round(this.crop.x), 0, this.imageW - width),
      y: clamp(Math.round(this.crop.y), 0, this.imageH - height),
      width, height,
    };
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    if (this.renderFrame) cancelAnimationFrame(this.renderFrame);
    window.clearTimeout(this.animationTimer);
    window.clearTimeout(this.idleTimer);
    this.under.removeAttribute('src');
    this.over.removeAttribute('src');
  }

  // MARK: Geometry

  private maxCropWidth(ratio: number) { return Math.min(this.imageW, this.imageH * ratio); }

  private minCropWidth(ratio: number) {
    const maxW = this.maxCropWidth(ratio);
    const short = Math.min(maxW, maxW / ratio);
    const minShort = Math.min(short, Math.max(short / MAX_ZOOM, MIN_CROP_SHORT_SIDE));
    return ratio >= 1 ? minShort * ratio : minShort;
  }

  private clampPosition() {
    this.crop.x = clamp(this.crop.x, 0, Math.max(0, this.imageW - this.crop.width));
    this.crop.y = clamp(this.crop.y, 0, Math.max(0, this.imageH - this.crop.height));
  }

  private updateMode() {
    const cropping = this.ratio !== null;
    this.element.classList.toggle('is-cropping', cropping);
    if (!this.options.interactive) {
      this.element.setAttribute('role', 'img');
      this.element.setAttribute('aria-label', 'Photo preview');
      return;
    }
    if (cropping) {
      this.element.tabIndex = 0;
      this.element.setAttribute('role', 'group');
      this.element.setAttribute('aria-roledescription', 'crop area');
      this.element.setAttribute('aria-label', 'Crop. Drag to reposition, pinch to zoom; or use the arrow keys and plus or minus.');
    } else {
      this.element.removeAttribute('tabindex');
      this.element.removeAttribute('aria-roledescription');
      this.element.setAttribute('role', 'img');
      this.element.setAttribute('aria-label', 'Photo preview');
    }
  }

  private measure() {
    const r = this.element.getBoundingClientRect();
    if (r.width === this.box.width && r.height === this.box.height) return;
    this.box = { width: r.width, height: r.height };
    this.layout();
  }

  /** Recomputes the on-screen crop window from the view size and aspect. */
  private layout() {
    if (!this.imageW || !this.box.width || !this.box.height) return;
    const ratio = this.ratio ?? this.imageW / this.imageH;
    const availW = Math.max(1, this.box.width - PADDING * 2);
    const availH = Math.max(1, this.box.height - PADDING * 2);
    let width: number, height: number;
    if (availW / availH > ratio) { height = availH; width = height * ratio; } else { width = availW; height = width / ratio; }
    this.frame = { x: (this.box.width - width) / 2, y: (this.box.height - height) / 2, width, height };
    this.render();
  }

  private render() {
    this.renderFrame = 0;
    const { frame, crop } = this;
    if (!frame.width) return;
    const s = frame.width / crop.width;
    const w = this.imageW * s, hgt = this.imageH * s;
    const px = (v: number) => `${v.toFixed(2)}px`;
    Object.assign(this.under.style, { left: px(frame.x - crop.x * s), top: px(frame.y - crop.y * s), width: px(w), height: px(hgt) });
    Object.assign(this.window.style, { left: px(frame.x), top: px(frame.y), width: px(frame.width), height: px(frame.height) });
    Object.assign(this.over.style, { left: px(-crop.x * s), top: px(-crop.y * s), width: px(w), height: px(hgt) });
    this.element.classList.add('is-laid-out');
  }

  private commit() {
    this.clampPosition();
    if (!this.renderFrame) this.renderFrame = requestAnimationFrame(() => this.render());
    this.options.onChange?.();
  }

  private zoomAround(focus: Point, factor: number) {
    if (this.ratio === null || !(factor > 0)) return;
    const { frame, crop } = this;
    const s = frame.width / crop.width;
    const ix = crop.x + (focus.x - frame.x) / s;
    const iy = crop.y + (focus.y - frame.y) / s;
    const width = clamp(crop.width / factor, this.minCropWidth(this.ratio), this.maxCropWidth(this.ratio));
    const s2 = frame.width / width;
    this.crop = { x: ix - (focus.x - frame.x) / s2, y: iy - (focus.y - frame.y) / s2, width, height: width / this.ratio };
  }

  private panBy(dx: number, dy: number) {
    const s = this.frame.width / this.crop.width;
    this.crop.x -= dx / s;
    this.crop.y -= dy / s;
  }

  /** Shows the thirds grid briefly (wheel / keyboard), or while a pointer is down. */
  private showGuides() {
    this.element.classList.add('is-adjusting');
    this.element.classList.remove('is-animating');
    window.clearTimeout(this.idleTimer);
    if (this.pointers.size === 0) {
      this.idleTimer = window.setTimeout(() => this.element.classList.remove('is-adjusting'), 600);
    }
  }

  // MARK: Input

  private local(e: { clientX: number; clientY: number }): Point {
    return { x: e.clientX - this.origin.x, y: e.clientY - this.origin.y };
  }

  private gesture(): { center: Point; spread: number } {
    let x = 0, y = 0;
    for (const p of this.pointers.values()) { x += p.x; y += p.y; }
    const n = this.pointers.size || 1;
    const center = { x: x / n, y: y / n };
    let spread = 0;
    for (const p of this.pointers.values()) spread += Math.hypot(p.x - center.x, p.y - center.y);
    return { center, spread: spread / n };
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.ratio === null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    if (this.pointers.size === 0) {
      const r = this.element.getBoundingClientRect();
      this.origin = { x: r.left, y: r.top };
    }
    try { this.element.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    this.pointers.set(e.pointerId, this.local(e));
    this.showGuides();
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    const before = this.gesture();
    this.pointers.set(e.pointerId, this.local(e));
    const after = this.gesture();
    if (this.pointers.size >= 2 && before.spread > 0) this.zoomAround(before.center, after.spread / before.spread);
    this.panBy(after.center.x - before.center.x, after.center.y - before.center.y);
    this.commit();
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size === 0) this.showGuides();
  };

  private readonly onWheel = (e: WheelEvent) => {
    if (this.ratio === null) return;
    e.preventDefault();
    const r = this.element.getBoundingClientRect();
    this.origin = { x: r.left, y: r.top };
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.box.height : 1;
    if (e.ctrlKey) this.zoomAround(this.local(e), Math.exp(-e.deltaY * unit * 0.01));
    else this.panBy(-e.deltaX * unit, -e.deltaY * unit);
    this.showGuides();
    this.commit();
  };

  private readonly onGesture = (e: Event & { scale?: number; clientX?: number; clientY?: number }) => {
    if (this.ratio === null || this.pointers.size > 0 || typeof e.scale !== 'number') return;
    e.preventDefault();
    if (e.type === 'gesturestart') { this.gestureScale = 1; return; }
    const r = this.element.getBoundingClientRect();
    this.origin = { x: r.left, y: r.top };
    const focus = e.clientX !== undefined && e.clientY !== undefined
      ? this.local({ clientX: e.clientX, clientY: e.clientY })
      : { x: this.frame.x + this.frame.width / 2, y: this.frame.y + this.frame.height / 2 };
    this.zoomAround(focus, e.scale / this.gestureScale);
    this.gestureScale = e.scale;
    this.showGuides();
    this.commit();
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (this.ratio === null) return;
    const step = e.shiftKey ? 60 : 16;
    const center = { x: this.frame.x + this.frame.width / 2, y: this.frame.y + this.frame.height / 2 };
    switch (e.key) {
      case 'ArrowLeft': this.panBy(step, 0); break;
      case 'ArrowRight': this.panBy(-step, 0); break;
      case 'ArrowUp': this.panBy(0, step); break;
      case 'ArrowDown': this.panBy(0, -step); break;
      case '+': case '=': this.zoomAround(center, 1.15); break;
      case '-': case '_': this.zoomAround(center, 1 / 1.15); break;
      default: return;
    }
    e.preventDefault();
    this.showGuides();
    this.commit();
  };
}
