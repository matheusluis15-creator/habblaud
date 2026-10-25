// Fonte do Antigravity (CLI `agy`): observa as sessões ABERTAS pelos arquivos que o próprio CLI grava e alimenta o
// Office, como as do Claude Code e do Codex. Só leitura, sem abrir processo (a não ser um `tasklist`/`ps` escondido,
// uma vez por sessão nova, para confirmar que o pid do log é mesmo de um `agy`).
//
//   <pasta do CLI>/log/cli-AAAAMMDD_HHMMSS.log     pid, pasta de trabalho, conversa e modelo de cada processo (./log.ts)
//   <pasta do CLI>/brain/<conversa>/.system_generated/logs/transcript.jsonl   os passos do agente (./transcript.ts)
//
// Sessão viva = log cujo pid existe (e é um `agy`). A sala vem da pasta de trabalho, como nas outras fontes (o Office
// agrupa por workspace do Maestri). O estado (trabalhando/esperando o shell/ocioso), as atividades, os números, os
// comandos em segundo plano e os subagentes (cada um com a própria conversa) saem do transcript.
import { existsSync, openSync, closeSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Activity, AgentStatus, SourceInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { ACCOUNT_COLORS, parseAccountOverrides } from '../../accounts/detect';
import type { AccountsService } from '../../accounts/service';
import { log } from '../../log';
import type { Office } from '../../model/office';
import type { AgentSource } from '../source';
import { listAgyPids, logStartedAt, parseCliLog, pidAlive } from './log';
import { TaskFile, taskFilePath } from './tasks';
import { TranscriptTail, type TailRead } from './tail';
import { stepActivities, type AgyStep, type AgySub } from './transcript';

/** Logs com o nome mais velho que isto nem são lidos (uma sessão do Maestro pode durar dias, mas não semanas). */
const MAX_LOG_AGE_MS = 14 * 24 * 3_600_000;
/** Teto do que se lê de um log (pid e pasta estão no começo; a conversa, onde o processo a criou). */
const MAX_LOG_BYTES = 4 * 1024 * 1024;
/** Atividades do final do transcript que entram no histórico na primeira leitura. */
const BOOT_ACTIVITIES = 30;
/** Log sem pid ou pasta de trabalho: espera isto antes de desistir (o processo ainda está escrevendo o começo). */
const LOG_GRACE_MS = 30_000;
/** Subagente já entregue há mais que isto, achado ao ler o transcript do pai (boot): nem entra no escritório. */
const SUB_RECENT_MS = 10 * 60_000;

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

/** Um subagente: a conversa filha pedida pelo pai (invoke_subagent), com o transcript próprio. */
interface SubState extends AgySub {
  id: string;
  tail: TranscriptTail;
  added: boolean;
  done: boolean;
  /** Já entregue quando o escritório o achou: fica de fora. */
  skipped: boolean;
}

interface Session {
  name: string;
  id: string;
  pid: number;
  cwd: string;
  startedAt: number;
  conversationId?: string;
  sessionId: string;
  model?: string;
  logSize: number;
  inOffice: boolean;
  tail?: TranscriptTail;
  /** O `task.md` da conversa (a lista de tarefas do agente). */
  taskFile?: TaskFile;
  subs: Map<string, SubState>;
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
      subs: new Map(),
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

  private transcriptFile(conversationId: string): string {
    return join(this.opts.dir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  }

  /** Uma sessão aberta: confere se o processo continua, entra no Office e lê o que há de novo (log e transcripts). */
  private refresh(s: Session, now: number): void {
    const { office } = this.opts;
    if (!this.isAlive(s.pid)) {
      if (s.inOffice) office.closeMain(s.id);
      this.sessions.delete(s.name);
      return;
    }
    this.readLogChanges(s);
    if (!s.inOffice) {
      office.addMain({ id: s.id, provider: 'antigravity', account: this.accountId, sessionId: s.sessionId, cwd: s.cwd, role: tr('Agente principal'), startedAt: s.startedAt, status: 'idle' });
      s.inOffice = true;
    }
    if (s.conversationId && !s.tail) s.tail = new TranscriptTail(this.transcriptFile(s.conversationId));
    if (s.conversationId && !s.taskFile) s.taskFile = new TaskFile(taskFilePath(this.opts.dir, s.conversationId));
    const read = s.tail?.read();
    if (read) this.emit(s.id, read);
    const tracker = s.tail?.tracker;
    office.applyTranscript(s.id, {
      ...(tracker?.title ? { title: tracker.title } : {}),
      tasks: s.taskFile?.read() ?? [],
      stats: tracker ? { ...tracker.stats } : { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
      ...(s.model ? { model: s.model } : {}),
      ...(tracker?.lastAt ? { lastAt: tracker.lastAt } : {}),
    });

    // Comandos em segundo plano: com algum rodando e o agente parado, ele "espera o shell".
    const running = tracker?.runningShells(now) ?? [];
    office.setShells(
      s.id,
      running.map((j) => ({ id: j.id, label: j.label, ...(j.command ? { command: j.command } : {}), startedAt: j.startedAt, background: true, kind: 'shell' as const })),
    );
    for (const end of tracker?.takeEnded() ?? []) {
      const { job } = end;
      office.shellDone(s.id, { id: job.id, label: job.label, startedAt: job.startedAt, ...(job.command ? { command: job.command } : {}) }, end.outcome, end.at, { live: !read?.first });
    }

    for (const sub of tracker?.takeNewSubs() ?? []) {
      if (!s.subs.has(sub.conversationId)) s.subs.set(sub.conversationId, { ...sub, id: `${s.id}:${sub.conversationId}`, tail: new TranscriptTail(this.transcriptFile(sub.conversationId)), added: false, done: false, skipped: false });
    }
    for (const sub of s.subs.values()) this.refreshSub(s, sub, now);

    let status: AgentStatus = tracker ? tracker.status(now) : 'idle';
    if (status === 'idle' && running.length) status = 'shell';
    office.setStatus(s.id, status);
    if (status === 'shell') office.fillShellActivity(s.id);
  }

  /** Mudanças no log do processo: a conversa (aparece no primeiro prompt e muda se a pessoa abre outra) e o modelo (/model). */
  private readLogChanges(s: Session): void {
    const logFile = join(this.opts.dir, 'log', s.name);
    let size = 0;
    try {
      size = statSync(logFile).size;
    } catch {
      return; // log sumiu: segue com o que já se sabe
    }
    if (size === s.logSize) return;
    s.logSize = size;
    const info = parseCliLog(this.readLog(logFile));
    if (info.model) s.model = info.model;
    const conv = info.conversationId;
    if (conv && conv !== s.conversationId) {
      s.conversationId = conv;
      delete s.tail;
      delete s.taskFile;
      this.endSubs(s);
      if (s.inOffice) this.opts.office.switchSession(s.id, conv);
      s.sessionId = conv;
    }
  }

  /** Outra conversa na mesma sessão: os subagentes da anterior terminam. */
  private endSubs(s: Session): void {
    for (const sub of s.subs.values()) if (sub.added && !sub.done) this.opts.office.completeSub(sub.id, { notify: false });
    s.subs.clear();
  }

  /** Um subagente: lê o transcript dele, entra no escritório (trabalhando) e é entregue quando o modelo responde sem ferramenta. */
  private refreshSub(s: Session, sub: SubState, now: number): void {
    if (sub.skipped) return;
    const { office } = this.opts;
    const read = sub.tail.read();
    const t = sub.tail.tracker;
    const started = t.lastAt > 0;
    if (!sub.added) {
      // Subagente achado já entregue (boot do escritório, transcript antigo): nem entra.
      if (started && t.status(now) === 'idle' && now - t.lastAt > SUB_RECENT_MS) {
        sub.skipped = true;
        return;
      }
      const added = office.addSub({ id: sub.id, parentId: s.id, sessionId: sub.conversationId, role: sub.role ?? tr('Subagente'), background: true, startedAt: sub.at || now });
      if (!added) return;
      sub.added = true;
    }
    if (read) this.emit(sub.id, read);
    office.applyTranscript(sub.id, { tasks: [], stats: { ...t.stats }, ...(t.lastAt ? { lastAt: t.lastAt } : {}) });
    // Sem passos ainda = recém-criado (trabalhando); com passos, trabalha enquanto o modelo ou uma ferramenta tem a vez.
    const working = !started || t.status(now) === 'working';
    if (working && sub.done) {
      office.reactivateSub(sub.id);
      sub.done = false;
    } else if (!working && !sub.done) {
      office.completeSub(sub.id);
      sub.done = true;
    }
  }

  /** As atividades dos passos novos: na primeira leitura só o final entra, como histórico (sem feed); depois, ao vivo. */
  private emit(id: string, read: TailRead): void {
    const acts: Activity[] = read.steps.flatMap((step: AgyStep) => stepActivities(step, id));
    const list = read.first ? acts.slice(-BOOT_ACTIVITIES) : acts;
    list.forEach((a, i) => this.opts.office.addActivity(id, a, i === list.length - 1 || !read.first, read.first ? { feed: false } : {}));
  }
}
