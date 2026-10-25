// Cota vinda da medição que o Maestri já faz (~/.maestri/usage/providers/.status.json). Só leitura de um arquivo local:
// nada de credenciais, rede nem de rodar a CLI das ferramentas (que abriria janelas). O Maestri renova o arquivo a cada
// ~10 min enquanto está aberto; fechado, os números envelhecem e o cartão mostra "desatualizado".
//
// - Antigravity: não tem outra fonte. A conta entra como as de outras ferramentas (AccountsService.setProviderAccounts)
//   e os números, como setUsage. Nome, plano, letra e cor vêm de um item de HABBLAUD_ACCOUNTS com
//   `"provider": "antigravity"`.
// - Codex: a conta e a fonte própria (arquivos de sessão) continuam como são; a medição do Maestri entra ao lado, como
//   mais uma origem. Vale a mais recente (UsageStore), então o cartão não fica parado quando nenhuma sessão do Codex
//   roda.
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AccountUsage, UsageWindow } from '../../shared/types';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';
import { ACCOUNT_COLORS, parseAccountOverrides } from './detect';
import type { AccountsService } from './service';
import { toEpochMs } from './usage';

const FIVE_HOURS_S = 5 * 3600;
const WEEK_S = 7 * 24 * 3600;

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** O item do provedor `id` no status do Maestri, se existir e estiver ligado. */
function findProvider(status: unknown, id: string): Record<string, unknown> | undefined {
  const list = (status as { providers?: unknown } | null)?.providers;
  if (!Array.isArray(list)) return undefined;
  const p = list.find((x) => x && typeof x === 'object' && (x as Record<string, unknown>).id === id) as Record<string, unknown> | undefined;
  return p && p.enabled !== false ? p : undefined;
}

/**
 * Os números do provedor: o primeiro medidor com janela de 5 h e/ou semanal (no Antigravity, "Gemini Models"; o grupo
 * "Claude and GPT models" fica de fora). Sem medição pronta ou sem janelas -> undefined.
 */
export function parseMaestriUsage(provider: Record<string, unknown>, fallbackAt: number): AccountUsage | undefined {
  if (provider.state !== undefined && provider.state !== 'ready') return undefined;
  const meters = Array.isArray(provider.meters) ? provider.meters : [];
  for (const m of meters) {
    const windows = Array.isArray((m as { windows?: unknown } | null)?.windows) ? ((m as { windows: unknown[] }).windows as Record<string, unknown>[]) : [];
    const usage: AccountUsage = { source: 'maestri', fetchedAt: toEpochMs(provider.lastSuccessAt) ?? fallbackAt };
    for (const w of windows) {
      const duration = num(w?.durationSeconds);
      const used = num(w?.usedPercent);
      if (duration === undefined || used === undefined) continue;
      const win: UsageWindow = { utilization: Math.min(100, Math.max(0, used)) };
      const resets = toEpochMs(w.resetsAt);
      if (resets !== undefined) win.resetsAt = resets;
      if (duration <= FIVE_HOURS_S) usage.fiveHour = win;
      else if (duration >= WEEK_S) usage.sevenDay = win;
    }
    if (usage.fiveHour || usage.sevenDay) return usage;
  }
  return undefined;
}

export interface MaestriUsageOptions {
  accounts: AccountsService;
  /** `<pasta do Maestri>/usage/providers/.status.json`. */
  file: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Intervalo de releitura (padrão 30 s). */
  pollMs?: number;
}

export class MaestriUsageSource {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: MaestriUsageOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), this.opts.pollMs ?? 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Relê o arquivo: registra (ou tira) o cartão do Antigravity e empurra os números dele e os do Codex. */
  poll(): void {
    const { file } = this.opts;
    let status: unknown;
    try {
      status = JSON.parse(readFileSync(file, 'utf8'));
      log.clearOnce('maestri-usage-read');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warnOnce('maestri-usage-read', tr('Não consegui ler o uso do Antigravity em {0} ({1}); o cartão fica sem números.', [file, errMsg(err)]));
      }
    }
    this.pollAntigravity(findProvider(status, 'antigravity'));
    this.pollCodex(findProvider(status, 'codex'));
  }

  private pollAntigravity(provider: Record<string, unknown> | undefined): void {
    const { accounts, file } = this.opts;
    if (!provider) {
      accounts.setProviderAccounts('antigravity', []);
      return;
    }
    const ov = parseAccountOverrides(this.opts.env?.HABBLAUD_ACCOUNTS ?? process.env.HABBLAUD_ACCOUNTS).find((o) => o.provider === 'antigravity');
    const plan = str(ov?.plan);
    const [entry] = accounts.setProviderAccounts('antigravity', [
      {
        dir: dirname(file),
        detected: {
          id: 'antigravity',
          configDir: dirname(file),
          short: str(ov?.short)?.slice(0, 3) ?? 'G',
          name: str(ov?.name) ?? 'Antigravity',
          color: str(ov?.color) ?? ACCOUNT_COLORS[2],
          ...(plan ? { plan } : {}),
        },
      },
    ]);
    const usage = parseMaestriUsage(provider, this.now());
    if (usage) accounts.setUsage(entry.id, usage);
    else accounts.clearUsage(entry.id, 'maestri');
  }

  /** O Maestri mede o Codex da pasta padrão: vai para a conta ".codex" (ou, na falta dela, a primeira do Codex). */
  private pollCodex(provider: Record<string, unknown> | undefined): void {
    const { accounts } = this.opts;
    const list = accounts.entriesOf('codex');
    const entry = list.find((e) => e.id === '.codex') ?? list[0];
    if (!entry) return;
    const usage = provider ? parseMaestriUsage(provider, this.now()) : undefined;
    if (usage) accounts.setUsage(entry.id, usage);
    else accounts.clearUsage(entry.id, 'maestri');
  }
}
