import type { AppNavigator, Screen } from '../main';
import { h } from '../ui/dom';
export class NewPuzzleScreen implements Screen {
  readonly element: HTMLElement;
  constructor(_nav: AppNavigator, _fromPuzzleID: string | undefined, onClose: () => void) { this.element = h('div', {}, h('button', { onclick: onClose }, 'Close')); }
  destroy(): void {}
}
