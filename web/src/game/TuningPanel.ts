// Developer tuning panel (open the app with ?tuning). Every GameplayTuning value can be
// adjusted live while playing; values persist on this device until "Reset".

import { DEFAULT_TUNING, GameplayTuning } from '../engine/tuning';
import { Tuning } from '../services/settings';
import { h, icon } from '../ui/dom';
import { Icons } from '../ui/icons';

const RANGES: Partial<Record<keyof GameplayTuning, [number, number, number]>> = {
  trayDragActivationDistance: [2, 24, 0.5],
  upwardDragBias: [0.2, 3, 0.05],
  horizontalScrollBias: [0.2, 3, 0.05],
  trayHoldToLiftDelay: [0, 1.5, 0.02],
  trayDecelerationRate: [0.99, 0.9995, 0.0005],
  boardHitTolerance: [0, 30, 1],
  pinchCancelsDragDistance: [0, 80, 1],
  edgeAutoScrollMargin: [0, 120, 2],
  edgeAutoScrollSpeed: [0, 2000, 20],
  boardDecelerationRate: [0.98, 0.999, 0.0005],
  lockToleranceFraction: [0.02, 0.6, 0.01],
  connectToleranceFraction: [0.02, 0.6, 0.01],
  groupToleranceMultiplier: [1, 2, 0.05],
  minSnapDistance: [2, 40, 1],
  maxSnapDistance: [10, 120, 1],
  maxSnapFractionOfPiece: [0.1, 0.6, 0.01],
  snapAnimationDuration: [0, 0.5, 0.01],
  trayPieceSize: [40, 140, 1],
  trayPieceSpacing: [0, 40, 1],
  trayHeight: [70, 220, 1],
  pieceShadowOpacity: [0, 1, 0.01],
  dragShadowOpacity: [0, 1, 0.01],
  dragShadowOffset: [0, 24, 0.5],
  dragLiftScale: [1, 1.2, 0.005],
  dragScaleTransitionDuration: [0.01, 0.5, 0.01],
  minZoomRelativeToFit: [0.5, 1, 0.05],
  maxPieceSizeOnScreen: [80, 600, 10],
  soundVolume: [0, 1, 0.05],
};

export function openTuningPanel(host: HTMLElement) {
  host.querySelector('.tuning-panel')?.remove();
  const rows = (Object.keys(DEFAULT_TUNING) as (keyof GameplayTuning)[]).map((key) => {
    const [min, max, step] = RANGES[key] ?? [0, 100, 1];
    const value = h('span.tuning-value', {}, String(Tuning.get()[key]));
    const input = h('input', { type: 'range', min, max, step, 'aria-label': key }) as HTMLInputElement;
    input.value = String(Tuning.get()[key]);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      value.textContent = String(v);
      Tuning.update({ [key]: v } as Partial<GameplayTuning>);
    });
    return h('label.tuning-row', {}, h('span.tuning-name', {}, key), input, value);
  });
  const panel = h('div.tuning-panel', { role: 'dialog', 'aria-label': 'Tuning' },
    h('div.tuning-header', {},
      h('strong', {}, 'Tuning'),
      h('button.btn.btn-plain', { onclick: () => { Tuning.reset(); panel.remove(); openTuningPanel(host); } }, 'Reset'),
      h('button.btn-icon', { 'aria-label': 'Close', onclick: () => panel.remove() }, icon(Icons.close))),
    h('div.tuning-body', {}, ...rows));
  host.append(panel);
}
