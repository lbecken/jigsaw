/** Rows and columns of a puzzle. */
export interface GridDimensions {
  rows: number;
  columns: number;
}

/** Approximate piece-count choices offered when creating a puzzle. */
export const PIECE_COUNT_OPTIONS = [12, 24, 48, 96, 150, 200, 300, 500] as const;

export const pieceCountOf = (g: GridDimensions) => g.rows * g.columns;

/**
 * Picks the grid whose piece count is close to `targetCount` while keeping each cell as
 * square as possible for the image's aspect ratio (width / height). The image is never
 * distorted: cells are simply width/columns × height/rows.
 */
export function bestGrid(targetCount: number, aspectRatio: number): GridDimensions {
  if (!(aspectRatio > 0)) throw new Error('aspect ratio must be positive');
  const target = Math.max(4, targetCount);
  const idealColumns = Math.sqrt(target * aspectRatio);
  let best: GridDimensions | null = null;
  let bestScore = Infinity;
  const lower = Math.max(2, Math.trunc(idealColumns * 0.5));
  const upper = Math.max(lower, Math.ceil(idealColumns * 1.6) + 1);
  for (let columns = lower; columns <= upper; columns++) {
    const idealRows = target / columns;
    const rowLow = Math.max(2, Math.floor(idealRows) - 1);
    const rowHigh = Math.max(2, Math.ceil(idealRows) + 1);
    for (let rows = rowLow; rows <= rowHigh; rows++) {
      const count = rows * columns;
      const cellAspect = (aspectRatio * rows) / columns;
      const squareness = Math.abs(Math.log(cellAspect));
      const countError = Math.abs(count - target) / target;
      const score = countError * 1.0 + squareness * 1.6;
      if (score < bestScore - 1e-9) {
        bestScore = score;
        best = { rows, columns };
      }
    }
  }
  return best ?? { rows: 2, columns: 2 };
}
