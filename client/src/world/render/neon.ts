// PROTÓTIPO DESCARTÁVEL (branch spike-sala-foxgestor): letreiro neon da FoxPlay para a parede da sala (no lugar do
// pôster): "FOX" em roxo sobre "PLAY" em ciano, com brilho. Letras de 3x5 pixels.
const GLYPHS: Record<string, readonly string[]> = {
  F: ['###', '#..', '##.', '#..', '#..'],
  O: ['###', '#.#', '#.#', '#.#', '###'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  P: ['###', '#.#', '###', '#..', '#..'],
  L: ['#..', '#..', '#..', '#..', '###'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
};

const PURPLE = '#c58bff';
const PURPLE_GLOW = '#8f4ff0';
const CYAN = '#7df3ff';
const CYAN_GLOW = '#35e0ff';

function word(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, glow: string): void {
  // brilho: as mesmas letras, borradas, por baixo
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 3;
  ctx.fillStyle = color;
  let cx = x;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) continue;
    g.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) if (row[rx] === '#') ctx.fillRect(cx + rx, y + ry, 1, 1);
    });
    cx += 4;
  }
  ctx.restore();
}

/** Desenha o letreiro numa caixa (x, y, w, h) em px de mundo, centrado. */
export function drawNeonFoxPlay(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const pw = Math.max(w, 19);
  const ph = Math.max(h, 17);
  const px = Math.round(x + (w - pw) / 2);
  const py = Math.round(y + (h - ph));
  ctx.save();
  ctx.fillStyle = '#150a28';
  ctx.fillRect(px, py, pw, ph);
  ctx.fillStyle = '#5b2fa8';
  ctx.fillRect(px, py, pw, 1);
  ctx.fillRect(px, py + ph - 1, pw, 1);
  ctx.fillRect(px, py, 1, ph);
  ctx.fillRect(px + pw - 1, py, 1, ph);
  ctx.restore();
  const top = py + Math.floor((ph - 11) / 2);
  word(ctx, 'FOX', px + Math.floor((pw - 11) / 2), top, PURPLE, PURPLE_GLOW);
  word(ctx, 'PLAY', px + Math.floor((pw - 15) / 2), top + 6, CYAN, CYAN_GLOW);
}
