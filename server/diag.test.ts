import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientEventLine, DiagLog, watchEventLoop } from './diag';
import { tempDir } from './test/fixtures';

describe('DiagLog', () => {
  it('grava uma linha por registro, sem quebras de linha dentro; null não grava', () => {
    const tmp = tempDir();
    const file = join(tmp.dir, 'diagnostico.log');
    const log = new DiagLog(file, () => Date.UTC(2026, 9, 27, 13, 0, 0));
    log.write('app', 'parada · 4200 ms\nsegunda linha');
    log.write('servidor', 'iniciado');
    expect(readFileSync(file, 'utf8').trim().split('\n')).toEqual([
      '2026-10-27T13:00:00.000Z [app] parada · 4200 ms segunda linha',
      '2026-10-27T13:00:00.000Z [servidor] iniciado',
    ]);
    new DiagLog(null).write('app', 'nada');
    tmp.cleanup();
  });

  it('passa de 256 KB: vira .1 e recomeça', () => {
    const tmp = tempDir();
    const file = join(tmp.dir, 'diagnostico.log');
    writeFileSync(file, 'x'.repeat(256 * 1024 + 1));
    new DiagLog(file).write('app', 'novo');
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(readFileSync(file, 'utf8')).toMatch(/\[app\] novo\n$/);
    tmp.cleanup();
  });
});

describe('clientEventLine', () => {
  it('aceita só rótulos conhecidos, com tempo e detalhe curtos', () => {
    expect(clientEventLine({ kind: 'parada', ms: 4200.4, detail: 'visible' })).toBe('parada · 4200 ms · visible');
    expect(clientEventLine({ kind: 'abertura' })).toBe('abertura');
    expect(clientEventLine({ kind: 'qualquer' })).toBeNull();
    expect(clientEventLine({ kind: '__proto__' })).toBeNull();
    expect(clientEventLine('x')).toBeNull();
    expect(clientEventLine({ kind: 'erro', detail: 'a'.repeat(500) })!.length).toBeLessThan(180);
  });
});

describe('watchEventLoop', () => {
  afterEach(() => vi.useRealTimers());

  it('registra só quando o relógio atrasa além do limite', () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    let t = 0;
    const stop = watchEventLoop({ write: (_s: string, text: string) => lines.push(text) } as unknown as DiagLog, { intervalMs: 500, limitMs: 1_500, now: () => t });
    t = 500;
    vi.advanceTimersByTime(500); // em dia
    t = 500 + 500 + 3_000; // o laço ficou 3 s parado
    vi.advanceTimersByTime(500);
    stop();
    expect(lines).toEqual(['laço de eventos parado por 3000 ms']);
  });
});
