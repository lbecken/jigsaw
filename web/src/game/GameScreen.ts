// PLACEHOLDER — the real gameplay screen is being implemented separately.
import type { AppNavigator, Screen } from '../main';
import { h } from '../ui/dom';

export class GameScreen implements Screen {
  readonly element: HTMLElement;
  constructor(nav: AppNavigator, id: string) {
    this.element = h('div.game-placeholder', { style: 'display:grid;place-items:center;height:100%' },
      h('button.btn.btn-primary', { onclick: () => nav.showLibrary() }, `Back (puzzle ${id.slice(0, 6)})`));
  }
  destroy(): void {}
}
