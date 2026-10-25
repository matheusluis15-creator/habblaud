// Fonte do Antigravity (CLI `agy`): observa as sessões ABERTAS pelos arquivos que o próprio CLI grava e alimenta o
// Office, como as do Claude Code e do Codex. Só leitura, sem abrir processo (a não ser um `tasklist`/`ps` escondido,
// uma vez por sessão nova, para confirmar que o pid do log é mesmo de um `agy`).
//
//   <pasta do CLI>/log/cli-AAAAMMDD_HHMMSS.log     pid, pasta de trabalho e conversa de cada processo (./log.ts)
//   <pasta do CLI>/brain/<conversa>/.system_generated/logs/transcript.jsonl   os passos do agente (./transcript.ts)
//
// Sessão viva = log cujo pid existe (e é um `agy`). A sala vem da pasta de trabalho, como nas outras fontes (o Office
// agrupa por workspace do Maestri). O estado (trabalhando/ocioso), as atividades e os números saem do transcript.
import { existsSync, openSync, closeSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Activity, SourceInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { ACCOUNT_COLORS, parseAccountOverrides } from '../../accounts/detect';
import type { AccountsService } from '../../accounts/service';
import { log } from '../../log';
import type { Office } from '../../model/office';
import type { AgentSource } from '../source';
import { listAgyPids, logStartedAt, parseCliLog, pidAlive } from './log';
import { AgyTracker, parseStep, stepActivities } from './transcript';

/** Logs com o nome mais velho que isto nem são lidos (uma sessão do Maestro pode durar dias, mas não semanas). */
const MAX_LOG_AGE_MS = 14 * 24 * 3_600_000;
/** Teto do que se lê de um log (pid e pasta estão no começo; a conversa, onde o processo a criou). */
const MAX_LOG_BYTES = 4 * 1024 * 1024;
/** Na primeira leitura de um transcript grande, só o final (as atividades antigas não importam). */
const MAX_FIRST_READ_BYTES = 2 * 1024 * 1024;
/** Atividades do final do transcript que entram no histórico na primeira leitura. */
const BOOT_ACTIVITIES = 30;
/** Log sem pid ou pasta de trabalho: espera isto antes de desistir (o processo ainda está escrevendo o começo). */
const LOG_GRACE_MS = 30_000;

export interface AntigravitySourceOptions {
  accounts: AccountsService;
  office: Office;
  /** Pasta de dados do CLI (~/.gemini/antigravity-cli). */
  dir: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Intervalo de leitura (padrão 1,5 s). */
  pollMs?: number;
  /** Só para os testes. */
  isAlive?: (pid: number) => boolean;
  agyPids?: () => Set<number> | undefined;
}

interface TranscriptState {
  file: string;
  offset: number;
  carry: Buffer;
  tracker: AgyTracker;
  /** Já leu alguma vez (na primeira leitura as atividades antigas vão só para o histórico). */
  started: boolean;
}

interface Session {
  name: string;
  id: string;
  pid: number;
  cwd: string;
  startedAt: number;
  conversationId?: string;
  sessionId: string;
  logSize: number;
  inOffice: boolean;
  transcript?: TranscriptState;
}

export class AntigravitySource implements AgentSource {
  readonly provider = 'antigravity' as const;
  private readonly sessions = new Map<string, Session>();
  /** Logs já decididos (morto, velho demais ou sessão aceita): não são lidos de novo. */
  private readonly known = new Set<string>();
  private readonly firstSeen = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private accountId = 'antigravity';
  private pollPids: Set<number> | undefined | null = null;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly agyPids: () => Set<number> | undefined;

  constructor(private readonly opts: AntigravitySourceOptions) {
    this.now = opts.now ?? Date.now;
    this.isAlive = opts.isAlive ?? pidAlive;
    this.agyPids = opts.agyPids ?? listAgyPids;
    this.registerAccount();
  }

  /** A conta do Antigravity (letra, cor, nome e plano; HABBLAUD_ACCOUNTS com `"provider": "antigravity"` personaliza). */
  private registerAccount(): void {
    const { accounts, dir } = this.opts;
    const ov = parseAccountOverrides(this.opts.env?.HABBLAUD_ACCOUNTS ?? process.env.HABBLAUD_ACCOUNTS).find((o) => o.provider === 'antigravity');
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const plan = str(ov?.plan);
    const [entry] = accounts.setProviderAccounts('antigravity', [
      {
        dir,
        detected: {
          id: 'antigravity',
          configDir: dir,
          short: str(ov?.short)?.slice(0, 3) ?? 'G',
          name: str(ov?.name) ?? 'Antigravity',
          color: str(ov?.color) ?? ACCOUNT_COLORS[2],
          ...(plan ? { plan } : {}),
        },
      },
    ]);
    this.accountId = entry.id;
  }

  start(): void {
    this.opts.office.beginBoot();
    try {
      this.poll();
    } finally {
      this.opts.office.endBoot();
    }
    this.timer = setInterval(() => this.safePoll(), this.opts.pollMs ?? 1_500);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  sources(): SourceInfo[] {
    let open = 0;
    for (const s of this.sessions.values()) if (s.inOffice) open++;
    return [{ label: this.accountId, provider: 'antigravity', path: this.opts.dir, sessions: open, ok: existsSync(this.opts.dir) }];
  }

  /** O formato do transcript é o do Antigravity, não o do Claude Code: sem arquivo para o terminal. */
  transcriptPathOf(): string | undefined {
    return undefined;
  }

  private safePoll(): void {
    try {
      this.poll();
    } catch (err) {
      log.warnOnce('antigravity-poll', tr('Fonte do Antigravity: falha ao ler as sessões ({0}).', [String(err).slice(0, 120)]));
    }
  }

  /** Uma rodada: acha sessões novas (logs novos) e atualiza as abertas. */
  poll(): void {
    const now = this.now();
    this.pollPids = null;
    let names: string[] = [];
    try {
      names = readdirSync(join(this.opts.dir, 'log'));
    } catch {
      // sem pasta de logs: nenhuma sessão
    }
    for (const name of names) if (!this.known.has(name)) this.consider(name, now);
    for (const s of [...this.sessions.values()]) this.refresh(s, now);
  }

  /** Um log ainda não decidido: vira sessão se o processo está vivo e é um `agy`. */
  private consider(name: string, now: number): void {
    const startedAt = logStartedAt(name);
    if (startedAt === undefined || now - startedAt > MAX_LOG_AGE_MS) {
      this.known.add(name);
      return;
    }
    const file = join(this.opts.dir, 'log', name);
    const info = parseCliLog(this.readLog(file));
    const first = this.firstSeen.get(name) ?? now;
    this.firstSeen.set(name, first);
    if (!info.pid || !info.workspaceDir) {
      // O processo ainda está escrevendo o começo do log: tenta de novo; passado o prazo, desiste.
      if (now - first > LOG_GRACE_MS) this.known.add(name);
      return;
    }
    this.known.add(name);
    if (!this.isAlive(info.pid)) return;
    // O pid de um log velho pode ter sido reaproveitado por outro programa: confere que é um `agy`.
    this.pollPids ??= this.agyPids() ?? undefined;
    if (this.pollPids && !this.pollPids.has(info.pid)) return;
    const session: Session = {
      name,
      id: `${this.accountId}:${info.pid}`,
      pid: info.pid,
      cwd: info.workspaceDir,
      startedAt,
      sessionId: info.conversationId ?? `agy-${info.pid}`,
      logSize: 0,
      inOffice: false,
    };
    if (info.conversationId) session.conversationId = info.conversationId;
    this.sessions.set(name, session);
  }

  private readLog(file: string): string {
    try {
      const size = statSync(file).size;
      if (size <= MAX_LOG_BYTES) return readFileSync(file, 'utf8');
      const fd = openSync(file, 'r');
      try {
        const buf = Buffer.alloc(MAX_LOG_BYTES);
        readSync(fd, buf, 0, MAX_LOG_BYTES, 0);
        return buf.toString('utf8');
      } finally {
        closeSync(fd);
      }
    } catch {
      return '';
    }
  }

  /** Uma sessão aberta: confere se o processo continua, entra no Office e lê o que há de novo no transcript. */
  private refresh(s: Session, now: number): void {
    const { office } = this.opts;
    if (!this.isAlive(s.pid)) {
      if (s.inOffice) office.closeMain(s.id);
      this.sessions.delete(s.name);
      return;
    }
    // A conversa aparece no log no primeiro prompt (e muda se a pessoa abre outra).
    const logFile = join(this.opts.dir, 'log', s.name);
    let size = 0;
    try {
      size = statSync(logFile).size;
    } catch {
      // log sumiu: segue com o que já se sabe
    }
    if (size !== s.logSize) {
      s.logSize = size;
      const conv = parseCliLog(this.readLog(logFile)).conversationId;
      if (conv && conv !== s.conversationId) {
        s.conversationId = conv;
        delete s.transcript;
        if (s.inOffice) {
          office.switchSession(s.id, conv);
          s.sessionId = conv;
        } else s.sessionId = conv;
      }
    }
    if (!s.inOffice) {
      office.addMain({ id: s.id, provider: 'antigravity', account: this.accountId, sessionId: s.sessionId, cwd: s.cwd, role: tr('Agente principal'), startedAt: s.startedAt, status: 'idle' });
      s.inOffice = true;
    }
    if (s.conversationId) this.readTranscript(s);
    const t = s.transcript;
    office.setStatus(s.id, t ? t.tracker.status(now) : 'idle');
  }

  private readTranscript(s: Session): void {
    const conv = s.conversationId;
    if (!conv) return;
    const file = join(this.opts.dir, 'brain', conv, '.system_generated', 'logs', 'transcript.jsonl');
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      return; // ainda sem transcript (a conversa acabou de começar)
    }
    let t = s.transcript;
    if (!t || t.file !== file || size < t.offset) {
      // Conversa nova, ou o arquivo foi regravado do começo: recomeça.
      t = { file, offset: 0, carry: Buffer.alloc(0), tracker: new AgyTracker(), started: false };
      s.transcript = t;
    }
    if (size === t.offset) return;
    let from = t.offset;
    const first = !t.started;
    if (first && size > MAX_FIRST_READ_BYTES) from = size - MAX_FIRST_READ_BYTES;
    const chunk = readRange(file, from, size);
    if (!chunk) return;
    t.offset = size;
    const buf = Buffer.concat([t.carry, chunk]);
    const cut = buf.lastIndexOf(0x0a);
    t.carry = cut < 0 ? buf : buf.subarray(cut + 1);
    let text = cut < 0 ? '' : buf.subarray(0, cut + 1).toString('utf8');
    // Começou no meio do arquivo (leitura parcial): a primeira linha pode estar cortada.
    if (first && from > 0) text = text.slice(text.indexOf('\n') + 1);
    const acts: Activity[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const step = parseStep(line);
      if (!step) continue;
      t.tracker.apply(step);
      acts.push(...stepActivities(step, s.id));
    }
    t.started = true;
    const { office } = this.opts;
    // Primeira leitura: só o final entra, como histórico (sem feed); depois, cada passo novo é novidade ao vivo.
    const emit = first ? acts.slice(-BOOT_ACTIVITIES) : acts;
    emit.forEach((a, i) => office.addActivity(s.id, a, i === emit.length - 1 || !first, first ? { feed: false } : {}));
    office.applyTranscript(s.id, { ...(t.tracker.title ? { title: t.tracker.title } : {}), tasks: [], stats: { ...t.tracker.stats }, ...(t.tracker.lastAt ? { lastAt: t.tracker.lastAt } : {}) });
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
