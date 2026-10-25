// Transcript de uma conversa do Antigravity: <pasta do CLI>/brain/<conversa>/.system_generated/logs/transcript.jsonl, um
// passo por linha: {step_index, type, status, created_at, content?, tool_calls?: [{name, args}], thinking?,
// input_tokens?, cache_read_tokens?, output_tokens?}. Tipos: USER_INPUT, PLANNER_RESPONSE (a fala do modelo, com as
// ferramentas que ele chama), GENERIC (o resultado de uma ferramenta, um por chamada e na mesma ordem; status
// RUNNING/DONE/ERROR/INVALID), SYSTEM_MESSAGE e CHECKPOINT. Cada passo aparece uma vez: um RUNNING não é atualizado
// depois (o fim de um comando em segundo plano chega numa SYSTEM_MESSAGE). Só leitura.
import { describePrompt, describeShellJob, describeTool, maskSecrets, SPECIAL, truncate, type ActivityDescription, type ShellOutcome } from '../../../shared/activity';
import type { Activity, AgentStats, AgentStatus } from '../../../shared/types';

/** Um comando rodando há mais que isto sem passo novo já não conta como "trabalhando" (ficou para trás). */
export const RUNNING_MAX_MS = 30 * 60_000;
/** Sem resposta do modelo nem do comando há mais que isto: ocioso (a sessão parou no meio do turno). */
export const WORKING_MAX_MS = 10 * 60_000;
/** Comando em segundo plano sem aviso de fim há mais que isto: deixa de contar como "esperando o shell". */
export const SHELL_MAX_AGE_MS = 12 * 3_600_000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** `Tool is running as a background task with task id: <conversa>/task-N` (resultado RUNNING do run_command). */
const BACKGROUND_TASK = /background task with task id:\s*(\S+)/;
/** `sender=<conversa>/task-N` numa SYSTEM_MESSAGE: quem avisa (o mesmo id da tarefa em segundo plano). */
const SENDER = /sender=(\S+\/task-\d+)/;
// O texto do aviso mudou entre versões do agy: "The command exited with code 0." e "Command exited with code 0.".
const EXIT_CODE = /command exited with code (-?\d+)/i;
const CANCELED = /was canceled with result|Tool execution was canceled/i;
const FINISHED = /finished with result:/i;
/** O resultado do invoke_subagent lista as conversas filhas (`"conversationId": "..."`), na ordem em que foram pedidas. */
const CONVERSATION_ID = new RegExp(`"conversationId"\\s*:\\s*"(${UUID})"`, 'g');

export interface AgyToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface AgyStep {
  index: number;
  type: string;
  status: string;
  /** Epoch ms (0 se a linha não trouxe a hora). */
  at: number;
  content?: string;
  toolCalls: AgyToolCall[];
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

/** Um comando em segundo plano que ainda não avisou que terminou. */
export interface AgyShell {
  id: string;
  label: string;
  command?: string;
  startedAt: number;
}

export interface AgyShellEnd {
  job: AgyShell;
  outcome: ShellOutcome;
  at: number;
}

/** Uma conversa filha (subagente) pedida por esta conversa. */
export interface AgySub {
  conversationId: string;
  role?: string;
  /** Hora em que o pai a pediu (epoch ms). */
  at: number;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** O resumo (toolSummary) vem do modelo entre aspas ("Find x"): tira as aspas de fora. */
function summaryOf(a: Record<string, unknown>): string | undefined {
  const raw = str(a.toolSummary) ?? str(a.Description);
  return raw?.replace(/^(["“])([\s\S]*)(["”])$/, '$2').trim() || undefined;
}

/** Uma linha do transcript; undefined se não for um passo. */
export function parseStep(line: string): AgyStep | undefined {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object') return undefined;
  const r = j as Record<string, unknown>;
  if (typeof r.step_index !== 'number' || typeof r.type !== 'string') return undefined;
  const at = typeof r.created_at === 'string' ? Date.parse(r.created_at) : NaN;
  const calls = Array.isArray(r.tool_calls) ? r.tool_calls : [];
  const step: AgyStep = {
    index: r.step_index,
    type: r.type,
    status: typeof r.status === 'string' ? r.status : '',
    at: Number.isFinite(at) ? at : 0,
    toolCalls: calls
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string')
      .map((c) => ({ name: c.name as string, args: c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? (c.args as Record<string, unknown>) : {} })),
    inputTokens: num(r.input_tokens),
    cacheReadTokens: num(r.cache_read_tokens),
    outputTokens: num(r.output_tokens),
  };
  const content = str(r.content);
  if (content) step.content = content;
  return step;
}

/** O texto que a pessoa digitou: o Antigravity embrulha o pedido em <USER_REQUEST>...</USER_REQUEST>. */
export function userText(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*(?:<\/USER_REQUEST>|$)/.exec(content);
  return str(m ? m[1] : content);
}

/** Converte uma chamada de ferramenta do Antigravity na atividade equivalente do Claude Code (mesmos ícones e textos). */
export function describeAgyTool(call: AgyToolCall): { desc: ActivityDescription; tool: string } {
  const a = call.args;
  const summary = summaryOf(a);
  switch (call.name) {
    case 'run_command':
      return { desc: describeTool('Bash', { command: maskSecrets(str(a.CommandLine) ?? ''), description: summary }), tool: 'Bash' };
    case 'view_file':
      return { desc: describeTool('Read', { file_path: str(a.AbsolutePath) }), tool: 'Read' };
    case 'read_file':
      return { desc: describeTool('Read', { file_path: str(a.Path) }), tool: 'Read' };
    case 'write_to_file':
      return { desc: describeTool('Write', { file_path: str(a.TargetFile) }), tool: 'Write' };
    case 'write_file':
      return { desc: describeTool('Write', { file_path: str(a.Path) }), tool: 'Write' };
    case 'replace_file_content':
      return { desc: describeTool('Edit', { file_path: str(a.TargetFile) }), tool: 'Edit' };
    case 'edit_file':
      return { desc: describeTool('Edit', { file_path: str(a.Path) }), tool: 'Edit' };
    case 'search_web':
      return { desc: describeTool('WebSearch', { query: str(a.query) }), tool: 'WebSearch' };
    case 'invoke_subagent':
    case 'manage_subagents':
      return { desc: describeTool('Agent', { description: summary }), tool: 'Agent' };
    default: {
      const desc = describeTool(call.name, {});
      return { desc: summary ? { ...desc, detail: truncate(maskSecrets(summary), 300) } : desc, tool: call.name };
    }
  }
}

/** As atividades de um passo (ids estáveis: `<chave>#<passo>.<n>`, para a releitura não duplicar). */
export function stepActivities(step: AgyStep, key: string): Activity[] {
  const mk = (n: number, desc: ActivityDescription, extra: Partial<Activity> = {}): Activity => ({ id: `${key}#${step.index}.${n}`, at: step.at, ...desc, ...extra });
  switch (step.type) {
    case 'USER_INPUT': {
      const text = userText(step.content);
      return text ? [mk(0, describePrompt(maskSecrets(text)))] : [];
    }
    case 'PLANNER_RESPONSE': {
      if (step.toolCalls.length) {
        return step.toolCalls.map((c, i) => {
          const { desc, tool } = describeAgyTool(c);
          return mk(i, desc, { tool });
        });
      }
      return [mk(0, SPECIAL.respond(step.content ? truncate(maskSecrets(step.content), 300) : undefined))];
    }
    case 'GENERIC':
      return step.status === 'ERROR' ? [mk(0, SPECIAL.error(), { error: true })] : [];
    default:
      return [];
  }
}

/** Os papéis (`Role`) pedidos num invoke_subagent: o argumento `Subagents` é uma lista JSON de {Role, TypeName, Prompt, Model?}. */
function subagentRoles(args: Record<string, unknown>): (string | undefined)[] {
  const raw = args.Subagents;
  try {
    const v: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (Array.isArray(v) ? v : [v]).map((x) => str((x as Record<string, unknown> | null)?.Role));
  } catch {
    return [];
  }
}

/** O que o transcript diz até agora: números, título, comandos em segundo plano, subagentes e se está trabalhando. */
export class AgyTracker {
  readonly stats: AgentStats = { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 };
  title?: string;
  /** Hora do passo mais recente (epoch ms; 0 = nenhum). */
  lastAt = 0;
  private last?: AgyStep;
  private readonly seen = new Set<number>();
  /** Chamadas pedidas pelo modelo e ainda sem resultado: cada passo GENERIC é o resultado da primeira da fila. */
  private readonly pending: AgyToolCall[] = [];
  private readonly shells = new Map<string, AgyShell>();
  private ended: AgyShellEnd[] = [];
  private readonly subs = new Map<string, AgySub>();
  private newSubs: AgySub[] = [];

  apply(step: AgyStep): void {
    if (step.at > this.lastAt) this.lastAt = step.at;
    // Um passo pode reaparecer (arquivo regravado): tudo abaixo conta uma vez.
    const first = !this.seen.has(step.index);
    this.seen.add(step.index);
    if (step.type === 'SYSTEM_MESSAGE') {
      if (first) this.systemMessage(step);
      return;
    }
    if (step.type === 'CHECKPOINT') return;
    this.last = step;
    if (first) {
      this.stats.toolCalls += step.toolCalls.length;
      this.stats.subagents += step.toolCalls.filter((c) => c.name === 'invoke_subagent').length;
      this.stats.tokensIn += step.inputTokens + step.cacheReadTokens;
      this.stats.tokensOut += step.outputTokens;
      if (step.type === 'PLANNER_RESPONSE') this.pending.push(...step.toolCalls);
      else if (step.type === 'GENERIC') this.toolResult(step, this.pending.shift());
    }
    if (step.type === 'USER_INPUT' && !this.title) {
      const t = userText(step.content);
      if (t) this.title = truncate(maskSecrets(t), 80);
    }
  }

  /** O resultado de uma ferramenta: abre um comando em segundo plano ou registra as conversas filhas de um subagente. */
  private toolResult(step: AgyStep, call: AgyToolCall | undefined): void {
    if (!call) return;
    if (call.name === 'run_command' && step.status === 'RUNNING') {
      const id = BACKGROUND_TASK.exec(step.content ?? '')?.[1];
      if (id && !this.shells.has(id)) {
        const d = describeShellJob('Bash', { command: maskSecrets(str(call.args.CommandLine) ?? ''), description: summaryOf(call.args) });
        this.shells.set(id, { id, label: d.label, ...(d.command ? { command: d.command } : {}), startedAt: step.at });
      }
    } else if (call.name === 'invoke_subagent' && step.status !== 'ERROR') {
      const roles = subagentRoles(call.args);
      [...(step.content ?? '').matchAll(CONVERSATION_ID)].forEach((m, i) => {
        if (this.subs.has(m[1])) return;
        const sub: AgySub = { conversationId: m[1], at: step.at, ...(roles[i] ? { role: roles[i] } : {}) };
        this.subs.set(m[1], sub);
        this.newSubs.push(sub);
      });
    }
  }

  /** O fim de um comando em segundo plano: uma SYSTEM_MESSAGE de `sender=<tarefa>` com o código de saída (ou cancelamento). */
  private systemMessage(step: AgyStep): void {
    const text = step.content ?? '';
    const id = SENDER.exec(text)?.[1];
    const job = id ? this.shells.get(id) : undefined;
    if (!id || !job) return;
    const code = EXIT_CODE.exec(text)?.[1];
    // Cancelado; senão o código de saída; sem código mas "terminou com resultado": sucesso.
    const outcome: ShellOutcome | undefined = CANCELED.test(text) ? 'killed' : code !== undefined ? (code === '0' ? 'ok' : 'failed') : FINISHED.test(text) ? 'ok' : undefined;
    if (!outcome) return;
    this.shells.delete(id);
    this.ended.push({ job, outcome, at: step.at });
  }

  /** Comandos em segundo plano que ainda não avisaram o fim (os muito antigos ficam de fora). */
  runningShells(now: number): AgyShell[] {
    return [...this.shells.values()].filter((j) => now - j.startedAt < SHELL_MAX_AGE_MS);
  }

  /** Comandos que terminaram desde a última chamada (cada um sai uma vez). */
  takeEnded(): AgyShellEnd[] {
    const out = this.ended;
    this.ended = [];
    return out;
  }

  /** Subagentes pedidos desde a última chamada (cada um sai uma vez). */
  takeNewSubs(): AgySub[] {
    const out = this.newSubs;
    this.newSubs = [];
    return out;
  }

  /** Trabalhando (a vez é do modelo ou de uma ferramenta) ou ocioso (o modelo respondeu sem chamar ferramenta). */
  status(now: number): AgentStatus {
    const s = this.last;
    if (!s) return 'idle';
    const age = this.lastAt ? now - this.lastAt : 0;
    if (s.type === 'GENERIC' && s.status === 'RUNNING') return age < RUNNING_MAX_MS ? 'working' : 'idle';
    if (s.type === 'PLANNER_RESPONSE' && s.toolCalls.length === 0) return 'idle';
    return age < WORKING_MAX_MS ? 'working' : 'idle';
  }
}
