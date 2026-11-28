import type { AppNavigator, Screen } from '../main';
import { h } from '../ui/dom';
export class LibraryScreen implements Screen {
  readonly element: HTMLElement;
  constructor(nav: AppNavigator) { this.element = h('div', {}, h('button', { onclick: () => nav.newPuzzle() }, 'New')); }
  destroy(): void {}
}
