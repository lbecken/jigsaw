// Full-screen support. On iPad the best experience is the Home Screen app (Safari → Share →
// Add to Home Screen), which already runs without browser chrome; in a browser tab the
// Fullscreen API hides the address and tab bars (Safari on iPad, Chrome/Safari on Mac).

type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

const doc = document as FsDocument;
const root = document.documentElement as FsElement;

export const Fullscreen = {
  /** Running as an installed Home Screen app (already full screen). */
  get standalone(): boolean {
    return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  },
  /** Whether a full-screen switch makes sense here. */
  get available(): boolean {
    return !this.standalone && (typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function');
  },
  get active(): boolean {
    return !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  },
  async set(on: boolean): Promise<void> {
    try {
      if (on && !this.active) await (root.requestFullscreen?.() ?? root.webkitRequestFullscreen?.());
      else if (!on && this.active) await (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } catch { /* refused (e.g. not triggered by a tap) — ignore */ }
  },
  onChange(listener: () => void): () => void {
    document.addEventListener('fullscreenchange', listener);
    document.addEventListener('webkitfullscreenchange', listener);
    return () => {
      document.removeEventListener('fullscreenchange', listener);
      document.removeEventListener('webkitfullscreenchange', listener);
    };
  },
};
