// Transcript de uma conversa do Antigravity: <pasta do CLI>/brain/<conversa>/.system_generated/logs/transcript.jsonl, um
// passo por linha: {step_index, type, status, created_at, content?, tool_calls?: [{name, args}], thinking?,
// input_tokens?, cache_read_tokens?, output_tokens?}. Tipos: USER_INPUT, PLANNER_RESPONSE (a fala do modelo, com as
// ferramentas que ele chama), GENERIC (o resultado de uma ferramenta; status RUNNING/DONE/ERROR/INVALID),
// SYSTEM_MESSAGE e CHECKPOINT. Só leitura.
import { describePrompt, describeTool, maskSecrets, SPECIAL, truncate, type ActivityDescription } from '../../../shared/activity';
import type { Activity, AgentStats, AgentStatus } from '../../../shared/types';

/** Um comando rodando há mais que isto sem passo novo já não conta como "trabalhando" (ficou para trás). */
export const RUNNING_MAX_MS = 30 * 60_000;
/** Sem resposta do modelo nem do comando há mais que isto: ocioso (a sessão parou no meio do turno). */
export const WORKING_MAX_MS = 10 * 60_000;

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

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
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
  const summary = str(a.toolSummary) ?? str(a.Description);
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

/** O que o transcript diz até agora: números, título e se está trabalhando. */
export class AgyTracker {
  readonly stats: AgentStats = { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 };
  title?: string;
  /** Hora do passo mais recente (epoch ms; 0 = nenhum). */
  lastAt = 0;
  private last?: AgyStep;
  private readonly seen = new Set<number>();

  apply(step: AgyStep): void {
    if (step.at > this.lastAt) this.lastAt = step.at;
    if (step.type === 'SYSTEM_MESSAGE' || step.type === 'CHECKPOINT') return;
    this.last = step;
    // Um passo pode reaparecer (RUNNING e depois DONE): os números contam uma vez.
    if (!this.seen.has(step.index)) {
      this.seen.add(step.index);
      this.stats.toolCalls += step.toolCalls.length;
      this.stats.subagents += step.toolCalls.filter((c) => c.name === 'invoke_subagent').length;
      this.stats.tokensIn += step.inputTokens + step.cacheReadTokens;
      this.stats.tokensOut += step.outputTokens;
    }
    if (step.type === 'USER_INPUT' && !this.title) {
      const t = userText(step.content);
      if (t) this.title = truncate(maskSecrets(t), 80);
    }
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
