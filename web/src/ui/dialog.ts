// Modal confirmation dialog (replaces window.confirm). Focus is trapped inside while open,
// the rest of the page is made inert, Escape or a tap outside cancels, and focus returns to
// whatever was focused before.

import './dialog.css';
import { h } from './dom';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Styles the confirm button as destructive (red). */
  destructive?: boolean;
  /** Optional image URL shown above the title (e.g. the puzzle's thumbnail). */
  imageURL?: string;
  /** Shows only the confirm button (an informational alert). */
  hideCancel?: boolean;
  /** Runs synchronously inside the confirm tap (for APIs that need a user gesture, e.g. share). */
  onConfirm?: () => void;
}

let nextID = 0;

/** Shows a confirmation dialog; resolves to true when the user confirms. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const id = `dialog-${++nextID}`;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const cancel = h('button.btn.dialog-button.dialog-cancel', { type: 'button' }, options.cancelLabel ?? 'Cancel');
    const confirm = h(`button.btn.dialog-button${options.destructive ? '.dialog-destructive' : '.btn-primary'}`, { type: 'button' }, options.confirmLabel);
    const panel = h('div.dialog-panel', {
      role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-title`,
      'aria-describedby': options.message ? `${id}-message` : null,
    },
    options.imageURL ? h('div.dialog-image', {}, h('img', { src: options.imageURL, alt: '' })) : null,
    h('h2.dialog-title', { id: `${id}-title` }, options.title),
    options.message ? h('p.dialog-message', { id: `${id}-message` }, options.message) : null,
    h(`div.dialog-actions${options.hideCancel ? '.dialog-actions-single' : ''}`, {}, options.hideCancel ? null : cancel, confirm));
    const backdrop = h('div.dialog-backdrop');
    const root = h('div.dialog-root', {}, backdrop, panel);

    // Make everything else inert while the dialog is open.
    const inerted: HTMLElement[] = [];
    for (const child of Array.from(document.body.children)) {
      if (child instanceof HTMLElement && !child.inert && child.tagName !== 'SCRIPT') {
        child.inert = true;
        inerted.push(child);
      }
    }
    document.body.append(root);

    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      root.classList.add('is-closing');
      for (const el of inerted) el.inert = false;
      previousFocus?.focus({ preventScroll: true });
      window.setTimeout(() => root.remove(), 180);
      resolve(result);
    };

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (!options.hideCancel) (document.activeElement === cancel ? confirm : cancel).focus();
      }
    }

    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => { options.onConfirm?.(); finish(true); });
    backdrop.addEventListener('pointerdown', (e) => { e.preventDefault(); finish(false); });
    document.addEventListener('keydown', onKey, true);
    // Destructive actions default to the safe choice.
    (options.destructive && !options.hideCancel ? cancel : confirm).focus({ preventScroll: true });
  });
}
