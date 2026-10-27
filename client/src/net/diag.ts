// Diagnóstico do app aberto: anota no servidor (POST /api/diag -> diagnostico.log) quando a página fica parada, a
// janela é escondida ou mostrada, a página recarrega ou dá erro. Só rótulos e tempos, nada de conteúdo.
type Kind = 'abertura' | 'parada' | 'visibilidade' | 'erro' | 'rede';
interface Ev {
  kind: Kind;
  ms?: number;
  detail?: string;
}

const TICK_MS = 1_000;
/** Atraso do relógio da página a partir do qual ela conta como "parada". */
const STALL_MS = 3_000;
const FLUSH_MS = 5_000;
const MAX_QUEUE = 40;
const MAX_ERRORS_PER_MIN = 5;

export function startDiag(): void {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  let queue: Ev[] = [];
  let off = false;
  let errorsAt: number[] = [];
  const push = (e: Ev): void => {
    if (queue.length < MAX_QUEUE) queue.push(e);
  };
  const flush = (beacon = false): void => {
    if (off || !queue.length) return;
    const body = JSON.stringify({ events: queue });
    queue = [];
    try {
      if (beacon && navigator.sendBeacon) {
        navigator.sendBeacon('/api/diag', new Blob([body], { type: 'application/json' }));
        return;
      }
      void fetch('/api/diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true })
        .then((res) => {
          // Fora do computador do servidor (celular) a rota recusa: para de tentar.
          if (res.status === 403 || res.status === 404) off = true;
        })
        .catch(() => undefined);
    } catch {
      // Sem diagnóstico: o app segue normal.
    }
  };

  const nav = (performance.getEntriesByType?.('navigation')?.[0] as PerformanceNavigationTiming | undefined)?.type;
  push({ kind: 'abertura', detail: `${nav ?? 'desconhecido'}; ${document.visibilityState}` });

  // Se o laço da página fica parado, o intervalo dispara atrasado: a diferença é o tempo parado.
  let last = performance.now();
  setInterval(() => {
    const t = performance.now();
    const late = t - last - TICK_MS;
    last = t;
    if (late > STALL_MS) push({ kind: 'parada', ms: late, detail: document.visibilityState });
  }, TICK_MS);

  document.addEventListener('visibilitychange', () => push({ kind: 'visibilidade', detail: document.visibilityState }));
  window.addEventListener('online', () => push({ kind: 'rede', detail: 'online' }));
  window.addEventListener('offline', () => push({ kind: 'rede', detail: 'offline' }));
  const onError = (what: string): void => {
    const now = Date.now();
    errorsAt = errorsAt.filter((t) => now - t < 60_000);
    if (errorsAt.length >= MAX_ERRORS_PER_MIN) return;
    errorsAt.push(now);
    push({ kind: 'erro', detail: what.slice(0, 160) });
  };
  window.addEventListener('error', (e) => onError(e.message || 'erro'));
  window.addEventListener('unhandledrejection', (e) => onError(`promessa: ${String((e.reason as { message?: unknown } | undefined)?.message ?? e.reason)}`));
  window.addEventListener('pagehide', () => {
    push({ kind: 'visibilidade', detail: 'pagehide' });
    flush(true);
  });

  setInterval(() => flush(), FLUSH_MS);
}
