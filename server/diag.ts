// Registro de diagnóstico (<dataDir>/diagnostico.log): pausas do servidor e eventos do app aberto no navegador
// (página parada, janela escondida, recarga, erro). Serve para descobrir por que o app às vezes trava ou recarrega.
// Só guarda tempos e rótulos curtos, nunca conteúdo de conversas. Passa de 256 KB, o arquivo vira diagnostico.log.1.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_BYTES = 256 * 1024;
const MAX_TEXT = 200;
/** Eventos que o app pode mandar (rótulo -> texto no log). */
export const CLIENT_EVENTS = { abertura: 'abertura', parada: 'parada', visibilidade: 'visibilidade', erro: 'erro', rede: 'rede' } as const;
export type ClientEventKind = keyof typeof CLIENT_EVENTS;

export class DiagLog {
  /** `file` null = desligado (testes). */
  constructor(
    private readonly file: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  write(source: 'servidor' | 'app', text: string): void {
    if (!this.file) return;
    const line = `${new Date(this.now()).toISOString()} [${source}] ${text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)}\n`;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      try {
        if (statSync(this.file).size > MAX_BYTES) renameSync(this.file, `${this.file}.1`);
      } catch {
        // Arquivo ainda não existe.
      }
      appendFileSync(this.file, line);
    } catch {
      // O diagnóstico nunca derruba o servidor.
    }
  }
}

/**
 * Registra quando o laço de eventos do servidor fica parado (relógio atrasado) por mais de `limitMs`: se o app trava
 * junto, a causa está aqui. Devolve a função que para o vigia.
 */
export function watchEventLoop(diag: DiagLog, opts: { intervalMs?: number; limitMs?: number; now?: () => number } = {}): () => void {
  const interval = opts.intervalMs ?? 500;
  const limit = opts.limitMs ?? 1_500;
  const now = opts.now ?? Date.now;
  let last = now();
  const timer = setInterval(() => {
    const t = now();
    const late = t - last - interval;
    last = t;
    if (late > limit) diag.write('servidor', `laço de eventos parado por ${Math.round(late)} ms`);
  }, interval);
  timer.unref();
  return () => clearInterval(timer);
}

/** Evento vindo do app: só rótulos conhecidos e números/textos curtos. Devolve a linha ou null se não for válido. */
export function clientEventLine(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as { kind?: unknown; ms?: unknown; detail?: unknown };
  if (typeof e.kind !== 'string' || !Object.prototype.hasOwnProperty.call(CLIENT_EVENTS, e.kind)) return null;
  const parts: string[] = [CLIENT_EVENTS[e.kind as ClientEventKind]];
  if (typeof e.ms === 'number' && Number.isFinite(e.ms)) parts.push(`${Math.round(e.ms)} ms`);
  if (typeof e.detail === 'string' && e.detail) parts.push(e.detail.slice(0, 160));
  return parts.join(' · ');
}
