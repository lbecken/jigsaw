// Minimal tween scheduler driven by the game's own frame loop.

export type Ease = (t: number) => number;
export const easeOutCubic: Ease = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOutCubic: Ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutQuint: Ease = (t) => 1 - Math.pow(1 - t, 5);

interface Tween {
  start: number;
  duration: number;
  ease: Ease;
  update: (v: number) => void;
  done?: () => void;
}

export class Tweens {
  private list: Tween[] = [];

  /** Starts a tween; `update` receives eased progress 0…1. Duration in ms (0 = immediate). */
  add(duration: number, ease: Ease, update: (v: number) => void, done?: () => void): void {
    if (duration <= 0) { update(1); done?.(); return; }
    this.list.push({ start: -1, duration, ease, update, done });
  }

  get active(): boolean { return this.list.length > 0; }

  /** Advances all tweens; returns true while any are running. */
  step(now: number): boolean {
    const finished: Tween[] = [];
    for (const t of this.list) {
      if (t.start < 0) t.start = now;
      const p = Math.min(1, (now - t.start) / t.duration);
      t.update(t.ease(p));
      if (p >= 1) finished.push(t);
    }
    if (finished.length) {
      this.list = this.list.filter((t) => !finished.includes(t));
      for (const t of finished) t.done?.();
    }
    return this.list.length > 0;
  }

  /** Completes every running tween immediately (e.g. when a new touch begins). */
  finishAll(): void {
    while (this.list.length) {
      const current = this.list;
      this.list = [];
      for (const t of current) { t.update(1); t.done?.(); }
    }
  }
}
