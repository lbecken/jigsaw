// Small anchored popover menu (iPadOS context-menu style). Dismissed by an outside tap,
// Escape, Tab, a resize or choosing an item; focus returns to the anchor.

import './menu.css';
import { h, icon } from './dom';

export interface MenuItem {
  label: string;
  icon?: string;
  destructive?: boolean;
  disabled?: boolean;
  /** Draws a separator above this item. */
  separated?: boolean;
  action: () => void;
}

const MARGIN = 12;
const GAP = 6;

export interface MenuOptions {
  /** Accessible name of the menu. */
  label?: string;
  /** Called once when the menu closes, however it was dismissed. */
  onClose?: () => void;
}

/** Opens a menu next to `anchor`; returns a function that closes it. */
export function showMenu(anchor: HTMLElement, items: MenuItem[], options: MenuOptions = {}): () => void {
  const label = options.label ?? 'Options';
  const buttons: HTMLButtonElement[] = [];
  const menu = h('div.menu', { role: 'menu', 'aria-label': label });
  for (const item of items) {
    if (item.separated) menu.append(h('div.menu-separator', { role: 'separator' }));
    const button = h(`button.menu-item${item.destructive ? '.is-destructive' : ''}`, {
      type: 'button', role: 'menuitem', tabindex: -1, disabled: item.disabled,
    }, h('span.menu-label', {}, item.label), item.icon ? icon(item.icon, 'icon menu-icon') : null);
    button.addEventListener('click', () => {
      close();
      item.action();
    });
    buttons.push(button);
    menu.append(button);
  }
  const catcher = h('div.menu-catcher');
  const layer = h('div.menu-layer', {}, catcher, menu);
  document.body.append(layer);
  anchor.setAttribute('aria-expanded', 'true');

  // Position: below the anchor, trailing edges aligned; flip above when there is no room.
  // offset sizes ignore the scale-in animation's transform.
  const a = anchor.getBoundingClientRect();
  const m = { width: menu.offsetWidth, height: menu.offsetHeight };
  menu.style.width = `${m.width}px`;
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = Math.min(a.right - m.width + 6, vw - MARGIN - m.width);
  left = Math.max(MARGIN, left);
  let top = a.bottom + GAP;
  let origin = 'top';
  if (top + m.height > vh - MARGIN && a.top - GAP - m.height >= MARGIN) {
    top = a.top - GAP - m.height;
    origin = 'bottom';
  }
  top = Math.max(MARGIN, Math.min(top, vh - MARGIN - m.height));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  const originX = Math.max(0, Math.min(m.width, a.left + a.width / 2 - left));
  menu.style.transformOrigin = `${Math.round(originX)}px ${origin === 'top' ? '0' : '100%'}`;

  const enabled = () => buttons.filter((b) => !b.disabled);
  const focusAt = (index: number) => {
    const list = enabled();
    if (!list.length) return;
    list[(index + list.length) % list.length].focus({ preventScroll: true });
  };

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    if (menu.contains(document.activeElement)) anchor.focus({ preventScroll: true });
    layer.classList.add('is-closing');
    window.setTimeout(() => layer.remove(), 140);
    options.onClose?.();
  }

  function onKey(e: KeyboardEvent) {
    const list = enabled();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    switch (e.key) {
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(); anchor.focus({ preventScroll: true }); break;
      case 'Tab': close(); break;
      case 'ArrowDown': e.preventDefault(); focusAt(index + 1); break;
      case 'ArrowUp': e.preventDefault(); focusAt(index < 0 ? -1 : index - 1); break;
      case 'Home': e.preventDefault(); focusAt(0); break;
      case 'End': e.preventDefault(); focusAt(-1); break;
    }
  }

  catcher.addEventListener('pointerdown', (e) => { e.preventDefault(); close(); });
  catcher.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', close);
  // Keyboard users land on the first item; pointer users see no focus ring (focus-visible).
  focusAt(0);
  return close;
}
