// PROTÓTIPO DESCARTÁVEL (branch spike-sala-foxgestor): a raposa da FoxPlay (roxa, com raios ciano nas orelhas). Passeia
// pelos tiles livres da sala, para de vez em quando e dorme enquanto a luz da sala está apagada. Desenhada por pixels:
// de lado (para os dois lados), de frente e de costas, com passada em 4 tempos presa à distância andada.
import { hash32, mulberry32 } from '../../../../shared/hash';
import { TILE } from '../constants';
import type { WalkGrid } from '../path/grid';
import { FREE } from '../path/grid';
import { shadowSprite } from './props';

// p roxo, P roxo escuro, l lavanda (focinho, peito, ponta da cauda), c ciano neon, k quase preto
const PALETTE: Record<string, string> = { p: '#8b43d9', P: '#5a2a9c', l: '#d8bbf8', c: '#35e0ff', k: '#1f1030' };

type Grid = string[][];
const blank = (w: number, h: number): Grid => Array.from({ length: h }, () => Array<string>(w).fill('.'));
function blit(g: Grid, rows: readonly string[], ox: number, oy: number): void {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] !== '.' && g[oy + y]) g[oy + y][ox + x] = row[x];
  });
}
function bake(g: Grid): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = g[0].length;
  c.height = g.length;
  const ctx = c.getContext('2d')!;
  g.forEach((row, y) =>
    row.forEach((ch, x) => {
      const color = PALETTE[ch];
      if (!color) return;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }),
  );
  return c;
}

// ---------------------------------------------------------------- de lado (virada para a direita)
const SIDE_W = 22;
const SIDE_H = 12;
const SIDE_BODY = [
  '...............p...p..',
  'lll...........ppp.ppp.',
  'lllp..........pcpppcp.',
  'lppp..........ppppppp.',
  'ppppppppppppppppkppp..',
  'ppppppppppcpppppplllk.',
  '.ppppppppppcpplllll...',
  '..PPPPPPPPPPllll......',
];
// rabo balançando: o mesmo corpo com a ponta do rabo um pixel mais baixa
const SIDE_BODY_LOW_TAIL = [...SIDE_BODY];
SIDE_BODY_LOW_TAIL[1] = '.............pppp.ppp.';
SIDE_BODY_LOW_TAIL[2] = 'll............pcpppcp.';
SIDE_BODY_LOW_TAIL[3] = 'lllp..........ppppppp.';

/** Perna: x base, deslocamento da passada e se está levantada (o pé sai do chão). */
function sideLeg(g: Grid, x: number, off: number, lifted: boolean): void {
  const cx = x + off;
  for (let y = 8; y <= 9; y++) {
    g[y][cx] = 'p';
    g[y][cx + 1] = 'p';
  }
  if (lifted) {
    g[10][cx] = 'k';
    g[10][cx + 1] = 'k';
  } else {
    g[10][cx] = 'P';
    g[10][cx + 1] = 'P';
    g[11][cx] = 'k';
    g[11][cx + 1] = 'k';
  }
}

function sideWalk(frame: number): Grid {
  const g = blank(SIDE_W, SIDE_H);
  const high = frame % 2 === 1; // passando: corpo um pixel mais alto
  blit(g, frame % 2 === 0 ? SIDE_BODY : SIDE_BODY_LOW_TAIL, 0, high ? 0 : 1);
  // pares diagonais: A = pata da frente de perto + de trás de longe; B = o outro par
  const stride = [1, 0, -1, 0][frame];
  const aLift = frame === 1;
  const bLift = frame === 3;
  sideLeg(g, 3, stride, aLift); // trás de longe (A)
  sideLeg(g, 13, stride, aLift); // frente de perto (A)
  sideLeg(g, 6, -stride, bLift); // trás de perto (B)
  sideLeg(g, 10, -stride, bLift); // frente de longe (B)
  return g;
}

const SIT_ROWS = [
  ...SIDE_BODY,
  '...PPPPPPPP.pp........',
  '...kkkkkkkk.kk........',
];
function sideSit(): Grid {
  const g = blank(SIDE_W, SIT_ROWS.length);
  blit(g, SIT_ROWS, 0, 0);
  return g;
}

const SLEEP_ROWS = [
  '..............p..p....',
  '.....PPPPPPPPpcppcp...',
  '...pppppppppppppppp...',
  '.llppppppppppppplllk..',
  'lllpppppppppppplllll..',
  'llpPPPPPPPPPPPPpl.....',
  '..pppppppppppp........',
];
function sideSleep(): Grid {
  const g = blank(SIDE_W, SLEEP_ROWS.length);
  blit(g, SLEEP_ROWS, 0, 0);
  return g;
}

// ---------------------------------------------------------------- de frente (S) e de costas (N)
const FRONT_W = 12;
const FRONT_H = 13;
const FRONT_BODY = [
  '.p........p.',
  '.pc......cp.',
  '.pcp....pcp.',
  '.pppppppppp.',
  '.pppppppppp.',
  '.ppkppppkpp.',
  '.ppllllllpp.',
  '..plllkllp..',
  '...pppppp...',
  '..ppllllpp..',
];
const BACK_BODY = [
  '.p........p.',
  '.pp......pp.',
  '.pppppppppp.',
  '.pppppppppp.',
  '.pppppppppp.',
  '..pppppppp..',
  '..pppppppp..',
  '..pppppppp..',
  '...pppppp...',
  '...pppppp...',
];

function vertLeg(g: Grid, x: number, lifted: boolean): void {
  g[10][x] = 'p';
  g[10][x + 1] = 'p';
  if (lifted) return;
  g[11][x] = 'P';
  g[11][x + 1] = 'P';
  g[12][x] = 'k';
  g[12][x + 1] = 'k';
}

function frontWalk(frame: number, back: boolean): Grid {
  const g = blank(FRONT_W, FRONT_H);
  const high = frame % 2 === 1;
  blit(g, back ? BACK_BODY : FRONT_BODY, 0, high ? 0 : 1);
  vertLeg(g, 2, frame === 0);
  vertLeg(g, 8, frame === 2);
  if (back) {
    // o rabo desce entre as pernas, com a ponta clara
    g[10][5] = 'p';
    g[10][6] = 'p';
    g[11][5] = 'l';
    g[11][6] = 'l';
  }
  return g;
}

interface Frames {
  side: HTMLCanvasElement[];
  sit: HTMLCanvasElement;
  sleep: HTMLCanvasElement;
  front: HTMLCanvasElement[];
  back: HTMLCanvasElement[];
}
let sprites: Frames | null = null;
function frames(): Frames {
  return (sprites ??= {
    side: [0, 1, 2, 3].map((f) => bake(sideWalk(f))),
    sit: bake(sideSit()),
    sleep: bake(sideSleep()),
    front: [0, 1, 2, 3].map((f) => bake(frontWalk(f, false))),
    back: [0, 1, 2, 3].map((f) => bake(frontWalk(f, true))),
  });
}

// ---------------------------------------------------------------- comportamento
type PetState = 'walk' | 'sit' | 'sleep';
type Heading = 'E' | 'W' | 'N' | 'S';

export interface RoomPet {
  roomId: string;
  /** Onde a sala estava quando o bicho nasceu ("x,y,w,h" em tiles): se a sala mudar de lugar, ele nasce de novo nela. */
  anchor: string;
  /** px de mundo: pés do bicho. */
  x: number;
  y: number;
  tx: number;
  ty: number;
  toX: number;
  toY: number;
  heading: Heading;
  /** Último lado horizontal (para sentar e dormir virada para onde estava indo). */
  side: 1 | -1;
  /** Distância andada em px: a passada acompanha, então os pés nunca "patinam". */
  dist: number;
  state: PetState;
  until: number;
  rng: () => number;
}

const SPEED = 24; // px/s
const STRIDE_PX = 4; // px andados por quadro da passada

export const rectAnchor = (r: { x: number; y: number; w: number; h: number }): string => `${r.x},${r.y},${r.w},${r.h}`;

export function newPet(roomId: string, anchor: string, tx: number, ty: number): RoomPet {
  return {
    roomId,
    anchor,
    x: tx * TILE + TILE / 2,
    y: (ty + 1) * TILE - 2,
    tx,
    ty,
    toX: tx,
    toY: ty,
    heading: 'E',
    side: 1,
    dist: 0,
    state: 'sit',
    until: 0,
    rng: mulberry32(hash32(`pet:${roomId}`)),
  };
}

const DIRS: Record<Heading, [number, number]> = { E: [1, 0], W: [-1, 0], S: [0, 1], N: [0, -1] };
const OPPOSITE: Record<Heading, Heading> = { E: 'W', W: 'E', S: 'N', N: 'S' };

/** Um passo da simulação: `lit` = luz da sala acesa; `rect` = sala em tiles. */
export function stepPet(p: RoomPet, grid: WalkGrid, rect: { x: number; y: number; w: number; h: number }, lit: boolean, now: number, dt: number): void {
  const moving = p.toX !== p.tx || p.toY !== p.ty;
  if (moving) {
    const gx = p.toX * TILE + TILE / 2;
    const gy = (p.toY + 1) * TILE - 2;
    const dx = gx - p.x;
    const dy = gy - p.y;
    const dist = Math.hypot(dx, dy);
    const step = SPEED * dt;
    if (dist <= step) {
      p.dist += dist;
      p.x = gx;
      p.y = gy;
      p.tx = p.toX;
      p.ty = p.toY;
      // Sem parar a cada tile: com chance alta já escolhe o próximo, e a passada continua sem tranco.
      if (lit && p.rng() > 0.1) pickNext(p, grid, rect, true);
    } else {
      p.dist += step;
      p.x += (dx / dist) * step;
      p.y += (dy / dist) * step;
    }
    return;
  }
  if (!lit) {
    if (p.state !== 'sleep') {
      p.state = 'sleep';
      p.until = 0;
    }
    return;
  }
  if (p.state === 'sleep') {
    // acordou: espera um pouco antes de sair andando
    p.state = 'sit';
    p.until = now + 800;
    return;
  }
  if (now < p.until) return;
  if (p.state === 'walk') {
    p.state = 'sit';
    p.until = now + 1500 + p.rng() * 4000;
    return;
  }
  pickNext(p, grid, rect, false);
  if (p.toX === p.tx && p.toY === p.ty) p.until = now + 2000;
}

/** Escolhe o próximo tile: segue em frente com preferência (caminhos retos e contínuos), sem voltar atrás à toa. */
function pickNext(p: RoomPet, grid: WalkGrid, rect: { x: number; y: number; w: number; h: number }, chained: boolean): void {
  const free = (h: Heading): boolean => {
    const [dx, dy] = DIRS[h];
    const nx = p.tx + dx;
    const ny = p.ty + dy;
    return nx >= rect.x && ny >= rect.y && nx < rect.x + rect.w && ny < rect.y + rect.h && grid.get(nx, ny) === FREE;
  };
  const all: Heading[] = ['E', 'W', 'S', 'N'];
  let options = all.filter(free);
  if (!options.length) {
    if (chained) p.state = 'sit';
    return;
  }
  const noBack = options.filter((h) => h !== OPPOSITE[p.heading]);
  if (noBack.length) options = noBack;
  // Dá preferência às corridas horizontais (como uma raposa de perfil) e a manter o rumo.
  let pick: Heading;
  if (options.includes(p.heading) && p.rng() < 0.75) pick = p.heading;
  else {
    const horizontal = options.filter((h) => h === 'E' || h === 'W');
    const pool = horizontal.length && p.rng() < 0.7 ? horizontal : options;
    pick = pool[Math.floor(p.rng() * pool.length)];
  }
  const [dx, dy] = DIRS[pick];
  p.toX = p.tx + dx;
  p.toY = p.ty + dy;
  p.heading = pick;
  if (pick === 'E') p.side = 1;
  else if (pick === 'W') p.side = -1;
  p.state = 'walk';
}

/** Desenha a raposa (ctx já na escala do mundo). Devolve o ponto de cima do bicho, para o "zzz". */
export function drawPet(ctx: CanvasRenderingContext2D, p: RoomPet, _now: number): { x: number; y: number } {
  const f = frames();
  const step = Math.floor(p.dist / STRIDE_PX) % 4;
  let img: HTMLCanvasElement;
  let flip = p.side < 0;
  if (p.state === 'sleep') img = f.sleep;
  else if (p.state === 'sit') img = f.sit;
  else if (p.heading === 'S') (img = f.front[step]), (flip = false);
  else if (p.heading === 'N') (img = f.back[step]), (flip = false);
  else {
    img = f.side[step];
    flip = p.heading === 'W';
  }
  const w = img.width;
  const h = img.height;
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  const shadow = shadowSprite();
  ctx.drawImage(shadow.canvas, x - shadow.ax, y - shadow.ay);
  ctx.save();
  ctx.translate(x, y - h + 1);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -Math.floor(w / 2), 0);
  ctx.restore();
  return { x, y: y - h };
}
