// Leitor incremental de um transcript.jsonl do Antigravity: devolve só os passos novos desde a última leitura, aplicando-os
// a um AgyTracker. Cuida da linha cortada no fim (escrita pela metade), de um arquivo regravado do começo (menor que o
// já lido) e, na primeira leitura de um arquivo grande, lê só o final.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { AgyTracker, parseStep, type AgyStep } from './transcript';

/** Na primeira leitura de um transcript grande, só o final (as atividades antigas não importam). */
export const MAX_FIRST_READ_BYTES = 2 * 1024 * 1024;

export interface TailRead {
  /** Passos novos, já aplicados ao tracker. */
  steps: AgyStep[];
  /** Primeira leitura deste arquivo (as atividades dela são histórico, não novidade). */
  first: boolean;
}

export class TranscriptTail {
  /** Recomeça (novo objeto) quando o arquivo é regravado. */
  tracker = new AgyTracker();
  private offset = 0;
  private carry: Buffer = Buffer.alloc(0);
  private started = false;

  constructor(readonly file: string) {}

  /** O que chegou desde a última leitura; undefined = sem arquivo, vazio ou sem novidade. */
  read(): TailRead | undefined {
    let size: number;
    try {
      size = statSync(this.file).size;
    } catch {
      return undefined; // ainda sem transcript (a conversa acabou de começar)
    }
    if (size < this.offset) {
      this.tracker = new AgyTracker();
      this.offset = 0;
      this.carry = Buffer.alloc(0);
      this.started = false;
    }
    if (size === this.offset) return undefined;
    const first = !this.started;
    let from = this.offset;
    if (first && size > MAX_FIRST_READ_BYTES) from = size - MAX_FIRST_READ_BYTES;
    const chunk = readRange(this.file, from, size);
    if (!chunk) return undefined;
    this.offset = size;
    const buf = Buffer.concat([this.carry, chunk]);
    const cut = buf.lastIndexOf(0x0a);
    this.carry = cut < 0 ? buf : buf.subarray(cut + 1);
    let text = cut < 0 ? '' : buf.subarray(0, cut + 1).toString('utf8');
    // Começou no meio do arquivo (leitura parcial): a primeira linha pode estar cortada.
    if (first && from > 0) text = text.slice(text.indexOf('\n') + 1);
    const steps: AgyStep[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const step = parseStep(line);
      if (!step) continue;
      this.tracker.apply(step);
      steps.push(step);
    }
    this.started = true;
    return { steps, first };
  }
}

function readRange(file: string, from: number, to: number): Buffer | undefined {
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(to - from);
      const n = readSync(fd, buf, 0, to - from, from);
      return buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
