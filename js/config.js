/**
 * LUDOCO — 15x15 Board Geometry, Curated Studio Palette & Coordinate Helpers
 */

export const BOARD_SIZE = 15;
export const MAX_PROGRESS = 56; // -1 yard, 0..50 track, 51..55 home lane, 56 finished

export const TEAMS = [
  {
    id: 0,
    key: 'coral',
    name: 'Coral',
    botName: 'Nova',
    color: '#FF4D3D',
    shade: '#B81F14',
    highlight: '#FF8A7A',
    ink: '#FFFFFF',
    startIndex: 0,
    yardCoords: [
      [1.36, 10.52],
      [3.64, 10.52],
      [1.36, 12.80],
      [3.64, 12.80],
    ],
    homeLane: [
      [7, 13],
      [7, 12],
      [7, 11],
      [7, 10],
      [7, 9],
    ],
    finishCoords: [
      [6.55, 8.20],
      [6.85, 8.26],
      [7.15, 8.26],
      [7.45, 8.20],
    ],
    podiumCoord: [7.0, 8.18],
  },
  {
    id: 1,
    key: 'cobalt',
    name: 'Cobalto',
    botName: 'Kai',
    color: '#3B82FF',
    shade: '#1447B8',
    highlight: '#84B4FF',
    ink: '#FFFFFF',
    startIndex: 13,
    yardCoords: [
      [1.36, 1.52],
      [3.64, 1.52],
      [1.36, 3.80],
      [3.64, 3.80],
    ],
    homeLane: [
      [1, 7],
      [2, 7],
      [3, 7],
      [4, 7],
      [5, 7],
    ],
    finishCoords: [
      [5.80, 6.55],
      [5.74, 6.85],
      [5.74, 7.15],
      [5.80, 7.45],
    ],
    podiumCoord: [5.82, 7.0],
  },
  {
    id: 2,
    key: 'mint',
    name: 'Menta',
    botName: 'Mira',
    color: '#14D98E',
    shade: '#078A57',
    highlight: '#70F5C2',
    ink: '#041C13',
    startIndex: 26,
    yardCoords: [
      [10.36, 1.52],
      [12.64, 1.52],
      [10.36, 3.80],
      [12.64, 3.80],
    ],
    homeLane: [
      [7, 1],
      [7, 2],
      [7, 3],
      [7, 4],
      [7, 5],
    ],
    finishCoords: [
      [6.55, 5.80],
      [6.85, 5.74],
      [7.15, 5.74],
      [7.45, 5.80],
    ],
    podiumCoord: [7.0, 5.82],
  },
  {
    id: 3,
    key: 'gold',
    name: 'Ámbar',
    botName: 'Rex',
    color: '#FFB800',
    shade: '#B87B00',
    highlight: '#FFE066',
    ink: '#171000',
    startIndex: 39,
    yardCoords: [
      [10.36, 10.52],
      [12.64, 10.52],
      [10.36, 12.80],
      [12.64, 12.80],
    ],
    homeLane: [
      [13, 7],
      [12, 7],
      [11, 7],
      [10, 7],
      [9, 7],
    ],
    finishCoords: [
      [8.20, 6.55],
      [8.26, 6.85],
      [8.26, 7.15],
      [8.20, 7.45],
    ],
    podiumCoord: [8.18, 7.0],
  },
];

// 52 clockwise main track cells [col, row]
export const MAIN_TRACK = [
  [6, 13], [6, 12], [6, 11], [6, 10], [6, 9],
  [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  [0, 7],
  [0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6],
  [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0],
  [7, 0],
  [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5],
  [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6],
  [14, 7],
  [14, 8], [13, 8], [12, 8], [11, 8], [10, 8], [9, 8],
  [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14],
  [7, 14], [6, 14],
];

export const SAFE_TRACK_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const STAR_ONLY_INDICES = new Set([8, 21, 34, 47]);

export function progressToTrackIndex(teamId, progress) {
  if (progress < 0 || progress > 50) return null;
  return (TEAMS[teamId].startIndex + progress) % MAIN_TRACK.length;
}

export function teamToVisualSlot(teamId, viewerTeam = 0) {
  return (teamId - viewerTeam + 4) % 4;
}

export function rotateBoardCoord(col, row, viewerTeam = 0) {
  const v = ((viewerTeam % 4) + 4) % 4;
  if (v === 1) return [row, BOARD_SIZE - 1 - col];
  if (v === 2) return [BOARD_SIZE - 1 - col, BOARD_SIZE - 1 - row];
  if (v === 3) return [BOARD_SIZE - 1 - row, col];
  return [col, row];
}

export function getTokenCoords(teamId, tokenIndex, progress) {
  const team = TEAMS[teamId];
  if (progress < 0) return team.yardCoords[tokenIndex];
  if (progress <= 50) return MAIN_TRACK[progressToTrackIndex(teamId, progress)];
  if (progress <= 55) return team.homeLane[progress - 51];
  return team.finishCoords[tokenIndex];
}

export function getStackOffset(indexInStack, totalInStack) {
  if (totalInStack <= 1) return { dx: 0, dy: 0, scale: 1 };
  // Level side-by-side pair so neither pawn looks weirdly lifted above the other
  if (totalInStack === 2) {
    const pts = [[-0.185, 0], [0.185, 0]];
    const [dx, dy] = pts[indexInStack % 2];
    return { dx, dy, scale: 0.65 };
  }
  if (totalInStack === 3) {
    const pts = [[0, -0.18], [-0.23, 0.14], [0.23, 0.14]];
    const [dx, dy] = pts[indexInStack % 3];
    return { dx, dy, scale: 0.60 };
  }
  const pts = [[-0.22, -0.18], [0.22, -0.18], [-0.22, 0.18], [0.22, 0.18]];
  const [dx, dy] = pts[indexInStack % 4];
  return { dx, dy, scale: 0.54 };
}

export const DICE_ROTATIONS = {
  1: { x: 0, y: 0 },
  2: { x: 0, y: 180 },
  3: { x: 0, y: -90 },
  4: { x: 0, y: 90 },
  5: { x: -90, y: 0 },
  6: { x: 90, y: 0 },
};

export const COMIC_CALLOUTS = {
  capture: ['¡KO!', '¡POW!', '¡FUERA!', '¡BOOM!'],
  six: ['¡6×!', '¡SEIS!', '¡OTRA!'],
  safe: ['SEGURO', 'A SALVO'],
  finish: ['¡CORONA!', '¡PUNTO!'],
  extraRoll: ['+1 TIRO!'],
  shieldBlock: ['¡ESCUDO!', 'BLOQUEADO'],
};

export const POWER_TYPES = {
  extra: { id: 'extra', label: '+1 Tiro', short: '+1', color: '#14D98E', ink: '#041C13', instant: true },
  double: { id: 'double', label: 'Doble', short: '×2', color: '#FFB800', ink: '#171000', instant: false },
  shield: { id: 'shield', label: 'Escudo', short: 'Escudo', color: '#38BDF8', ink: '#041824', instant: false },
  control: { id: 'control', label: 'Control', short: 'Control', color: '#A855F7', ink: '#FFFFFF', instant: false },
};

export const POWER_POOL = ['extra', 'double', 'shield', 'control'];
