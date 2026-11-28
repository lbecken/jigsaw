import { InvariantViolation, PieceGroup, PuzzleEngine } from './engine';
import { CURRENT_GEOMETRY_VERSION, GroupID, PieceID, PuzzleDescriptor, PuzzleGeometry } from './puzzleGeometry';

export const CURRENT_FORMAT_VERSION = 1;

/**
 * Versioned save format for a puzzle in progress. Positions are in world units (never screen
 * pixels), so saves restore identically on any screen size, orientation or zoom. Geometry is not
 * stored: it is regenerated deterministically from the descriptor (seed + geometry version).
 */
export interface SavedGame {
  formatVersion: number;
  descriptor: PuzzleDescriptor;
  tray: PieceID[];
  locked: PieceID[];
  groups: SavedGroup[];
  nextGroupID: GroupID;
  nextZ: number;
  viewport?: SavedViewport;
  trayFirstVisiblePiece?: PieceID;
  edgesOnly?: boolean;
}

export interface SavedGroup { id: GroupID; pieces: PieceID[]; x: number; y: number; z: number }

/** Board camera in a screen-independent form. */
export interface SavedViewport {
  /** Zoom divided by the fit-to-screen zoom at save time. */
  zoomRelativeToFit: number;
  /** World point at the centre of the visible board. */
  centerX: number;
  centerY: number;
}

export class SaveLoadError extends Error {}

export function makeSavedGame(engine: PuzzleEngine, extras: Pick<SavedGame, 'viewport' | 'trayFirstVisiblePiece' | 'edgesOnly'> = {}): SavedGame {
  const s = engine.state;
  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    descriptor: engine.geometry.descriptor,
    tray: [...s.tray],
    locked: [...s.locked].sort((a, b) => a - b),
    groups: [...s.groups.values()].sort((a, b) => a.id - b.id)
      .map((g) => ({ id: g.id, pieces: [...g.pieces], x: g.offset.x, y: g.offset.y, z: g.z })),
    nextGroupID: s.nextGroupID,
    nextZ: s.nextZ,
    ...extras,
  };
}

/** Rebuilds an engine from a save, validating every invariant. */
export function restoreEngine(saved: SavedGame, geometry?: PuzzleGeometry): PuzzleEngine {
  if (!(saved.formatVersion >= 1) || saved.formatVersion > CURRENT_FORMAT_VERSION) {
    throw new SaveLoadError(`Unsupported save format version ${saved.formatVersion}`);
  }
  if (saved.descriptor.geometryVersion > CURRENT_GEOMETRY_VERSION) {
    throw new SaveLoadError(`Unsupported geometry version ${saved.descriptor.geometryVersion}`);
  }
  const geo = geometry ?? new PuzzleGeometry(saved.descriptor);
  const groups = new Map<GroupID, PieceGroup>();
  for (const g of saved.groups) {
    if (groups.has(g.id)) throw new SaveLoadError(`Duplicate group ${g.id}`);
    groups.set(g.id, { id: g.id, pieces: [...g.pieces].sort((a, b) => a - b), offset: { x: g.x, y: g.y }, z: g.z });
  }
  try {
    return new PuzzleEngine(geo, { tray: [...saved.tray], locked: new Set(saved.locked), groups, nextGroupID: saved.nextGroupID, nextZ: saved.nextZ });
  } catch (e) {
    if (e instanceof InvariantViolation) throw new SaveLoadError(`Invalid saved state: ${e.message}`);
    throw e;
  }
}

/** Lightweight per-puzzle summary used by the library. */
export interface PuzzleSummary {
  id: string;
  createdAt: number;
  lastPlayedAt: number;
  completedAt: number | null;
  pieceCount: number;
  rows: number;
  columns: number;
  lockedCount: number;
  imageWidth: number;
  imageHeight: number;
  /** True once the player has moved at least one piece. */
  started: boolean;
}

export const summaryProgress = (s: PuzzleSummary) => (s.pieceCount ? s.lockedCount / s.pieceCount : 0);
export const summaryCompleted = (s: PuzzleSummary) => s.completedAt !== null || (s.pieceCount > 0 && s.lockedCount === s.pieceCount);
