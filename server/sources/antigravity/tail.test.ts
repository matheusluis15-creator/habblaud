import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../test/fixtures';
import { MAX_FIRST_READ_BYTES, TranscriptTail } from './tail';

const T0 = Date.parse('2026-10-25T17:56:00Z');
const line = (index: number, over: Record<string, unknown> = {}) =>
  JSON.stringify({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(T0 + index * 1000).toISOString(), tool_calls: [{ name: 'view_file', args: { AbsolutePath: 'D:\\a.ts' } }], ...over });

describe('TranscriptTail', () => {
  let tmp: ReturnType<typeof tempDir>;
  let file: string;

  beforeEach(() => {
    tmp = tempDir();
    mkdirSync(join(tmp.dir, 'x'));
    file = join(tmp.dir, 'x', 'transcript.jsonl');
  });
  afterEach(() => tmp.cleanup());

  it('arquivo que ainda não existe, ou vazio: nada a ler', () => {
    const tail = new TranscriptTail(file);
    expect(tail.read()).toBeUndefined();
    writeFileSync(file, '');
    expect(tail.read()).toBeUndefined();
  });

  it('a primeira leitura é marcada como tal; as seguintes trazem só o que chegou', () => {
    writeFileSync(file, `${line(0)}\n${line(1)}\n`);
    const tail = new TranscriptTail(file);
    const a = tail.read()!;
    expect(a.first).toBe(true);
    expect(a.steps.map((s) => s.index)).toEqual([0, 1]);
    expect(tail.read()).toBeUndefined(); // nada novo
    appendFileSync(file, `${line(2)}\n`);
    const b = tail.read()!;
    expect(b.first).toBe(false);
    expect(b.steps.map((s) => s.index)).toEqual([2]);
    expect(tail.tracker.stats.toolCalls).toBe(3);
  });

  it('linha escrita pela metade espera o resto (inclusive com acento cortado ao meio)', () => {
    const full = line(1, { content: 'ação concluída' });
    const bytes = Buffer.from(`${line(0)}\n${full}`, 'utf8');
    const cut = bytes.indexOf(Buffer.from('ç')) + 1; // no meio do "ç" (2 bytes em UTF-8)
    writeFileSync(file, bytes.subarray(0, cut));
    const tail = new TranscriptTail(file);
    expect(tail.read()!.steps.map((s) => s.index)).toEqual([0]);
    appendFileSync(file, Buffer.concat([bytes.subarray(cut), Buffer.from('\n')]));
    const r = tail.read()!;
    expect(r.steps.map((s) => s.index)).toEqual([1]);
    expect(r.steps[0].content).toBe('ação concluída');
  });

  it('arquivo regravado do começo (menor que o já lido): recomeça com um tracker novo', () => {
    writeFileSync(file, `${line(0)}\n${line(1)}\n${line(2)}\n`);
    const tail = new TranscriptTail(file);
    tail.read();
    expect(tail.tracker.stats.toolCalls).toBe(3);
    writeFileSync(file, `${line(0)}\n`);
    const r = tail.read()!;
    expect(r.first).toBe(true);
    expect(r.steps.map((s) => s.index)).toEqual([0]);
    expect(tail.tracker.stats.toolCalls).toBe(1);
  });

  it('linhas que não são passos são ignoradas', () => {
    writeFileSync(file, `lixo\n${line(0)}\n{"sem":"tipo"}\n`);
    const tail = new TranscriptTail(file);
    expect(tail.read()!.steps.map((s) => s.index)).toEqual([0]);
  });

  it('na primeira leitura de um arquivo grande só o final é lido (sem a linha cortada do começo)', () => {
    const filler = 'x'.repeat(900);
    const lines: string[] = [];
    let total = 0;
    for (let i = 0; total < MAX_FIRST_READ_BYTES + 200_000; i++) {
      const l = line(i, { content: filler });
      lines.push(l);
      total += l.length + 1;
    }
    writeFileSync(file, `${lines.join('\n')}\n`);
    const tail = new TranscriptTail(file);
    const r = tail.read()!;
    expect(r.first).toBe(true);
    expect(r.steps.length).toBeLessThan(lines.length);
    expect(r.steps.length).toBeGreaterThan(1_000);
    expect(r.steps.at(-1)!.index).toBe(lines.length - 1);
    // todo passo lido está inteiro (a linha cortada do começo foi descartada)
    expect(r.steps.every((s) => s.content === filler)).toBe(true);
  });
});
