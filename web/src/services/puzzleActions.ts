import { restoreEngine, makeSavedGame } from '../engine/savedGame';
import { SeededRandom } from '../engine/random';
import { PuzzleStore } from './store';

/** Resets a puzzle: same image and piece shapes, every piece back in a freshly shuffled tray. */
export async function restartPuzzle(id: string): Promise<void> {
  const [summary, save] = await Promise.all([PuzzleStore.getSummary(id), PuzzleStore.loadSave(id)]);
  if (!summary || !save) return;
  const engine = restoreEngine(save);
  engine.restart(SeededRandom.makeSeed());
  await PuzzleStore.writeProgress(
    { ...summary, lockedCount: 0, completedAt: null, started: false, lastPlayedAt: Date.now() },
    makeSavedGame(engine, { edgesOnly: false }),
  );
}
