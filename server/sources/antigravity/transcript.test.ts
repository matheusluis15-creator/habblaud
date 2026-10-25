import { describe, expect, it } from 'vitest';
import { AgyTracker, describeAgyTool, parseStep, RUNNING_MAX_MS, stepActivities, userText, WORKING_MAX_MS } from './transcript';

const T0 = Date.parse('2026-10-25T17:56:00Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();

function line(over: Record<string, unknown>): string {
  return JSON.stringify({ step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(0), ...over });
}

const step = (over: Record<string, unknown>) => parseStep(line(over))!;

describe('parseStep', () => {
  it('lê tipo, status, hora, tokens e ferramentas', () => {
    const s = step({ step_index: 3, input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50, tool_calls: [{ name: 'view_file', args: { AbsolutePath: 'D:\\x\\a.ts' } }] });
    expect(s).toMatchObject({ index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', at: T0, inputTokens: 1000, cacheReadTokens: 200, outputTokens: 50 });
    expect(s.toolCalls).toEqual([{ name: 'view_file', args: { AbsolutePath: 'D:\\x\\a.ts' } }]);
  });

  it('linha que não é um passo (JSON ruim, sem tipo, sem índice) é ignorada', () => {
    expect(parseStep('{ quebrado')).toBeUndefined();
    expect(parseStep('{"type":"USER_INPUT"}')).toBeUndefined();
    expect(parseStep('{"step_index":1}')).toBeUndefined();
    expect(parseStep('42')).toBeUndefined();
  });

  it('sem hora válida, at = 0; argumentos que não são objeto viram {}', () => {
    const s = step({ created_at: 'ontem', tool_calls: [{ name: 'schedule', args: 'x' }, { semNome: true }] });
    expect(s.at).toBe(0);
    expect(s.toolCalls).toEqual([{ name: 'schedule', args: {} }]);
  });
});

describe('userText', () => {
  it('tira o <USER_REQUEST> que o Antigravity coloca em volta do pedido', () => {
    expect(userText('<USER_REQUEST>\nCriar a tela de login\n</USER_REQUEST>')).toBe('Criar a tela de login');
    expect(userText('<USER_REQUEST>\nsem fechar')).toBe('sem fechar');
    expect(userText('texto solto')).toBe('texto solto');
    expect(userText(undefined)).toBeUndefined();
    expect(userText('   ')).toBeUndefined();
  });
});

describe('describeAgyTool', () => {
  it('traduz as ferramentas do Antigravity para as atividades do Claude Code', () => {
    const d = (name: string, args: Record<string, unknown>) => describeAgyTool({ name, args });
    expect(d('view_file', { AbsolutePath: 'D:\\p\\src\\login.tsx' })).toMatchObject({ tool: 'Read', desc: { kind: 'read', text: 'Lendo login.tsx' } });
    expect(d('read_file', { Path: 'D:\\p\\a.ts' })).toMatchObject({ tool: 'Read', desc: { kind: 'read' } });
    expect(d('write_to_file', { TargetFile: 'D:\\p\\novo.ts' })).toMatchObject({ tool: 'Write', desc: { kind: 'write', text: 'Escrevendo novo.ts' } });
    expect(d('write_file', { Path: 'D:\\p\\novo2.ts' })).toMatchObject({ tool: 'Write', desc: { kind: 'write' } });
    expect(d('replace_file_content', { TargetFile: 'D:\\p\\a.ts' })).toMatchObject({ tool: 'Edit', desc: { kind: 'edit', text: 'Editando a.ts' } });
    expect(d('edit_file', { Path: 'D:\\p\\b.ts' })).toMatchObject({ tool: 'Edit', desc: { kind: 'edit' } });
    expect(d('run_command', { CommandLine: 'npm test' })).toMatchObject({ tool: 'Bash', desc: { kind: 'test' } }); // o mesmo reconhecimento de comandos do Claude Code
    expect(d('run_command', { CommandLine: 'git status' })).toMatchObject({ tool: 'Bash', desc: { kind: 'git' } });
    expect(d('search_web', { query: 'react 19' })).toMatchObject({ tool: 'WebSearch', desc: { kind: 'web' } });
    expect(d('invoke_subagent', { toolSummary: 'revisar' })).toMatchObject({ tool: 'Agent' });
  });

  it('ferramenta desconhecida vira uma atividade genérica com o resumo, sem quebrar', () => {
    const r = describeAgyTool({ name: 'manage_task', args: { toolSummary: 'Atualizando as tarefas' } });
    expect(r.tool).toBe('manage_task');
    expect(r.desc.text.length).toBeGreaterThan(0);
    expect(r.desc.detail).toBe('Atualizando as tarefas');
  });

  it('o comando não leva segredo para a tela', () => {
    const r = describeAgyTool({ name: 'run_command', args: { CommandLine: 'curl -H "Authorization: Bearer sk-ant-abcdefghijklmnop1234567890" https://x' } });
    expect(JSON.stringify(r.desc)).not.toContain('abcdefghijklmnop1234567890');
  });
});

describe('stepActivities', () => {
  it('pedido da pessoa: atividade "prompt" sem o <USER_REQUEST>', () => {
    const [a] = stepActivities(step({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nCriar a tela de login\n</USER_REQUEST>' }), 'antigravity:1');
    expect(a).toMatchObject({ id: 'antigravity:1#0.0', kind: 'prompt', at: T0 });
    expect(a.text).toContain('Criar a tela de login');
    expect(a.text).not.toContain('USER_REQUEST');
  });

  it('o modelo chama duas ferramentas: duas atividades, com ids diferentes', () => {
    const acts = stepActivities(step({ step_index: 4, tool_calls: [{ name: 'view_file', args: { AbsolutePath: 'D:\\a.ts' } }, { name: 'run_command', args: { CommandLine: 'ls' } }] }), 'k');
    expect(acts.map((a) => a.id)).toEqual(['k#4.0', 'k#4.1']);
    expect(acts.map((a) => a.tool)).toEqual(['Read', 'Bash']);
  });

  it('resposta sem ferramenta: "escrevendo a resposta"; erro de ferramenta: atividade de erro', () => {
    expect(stepActivities(step({ step_index: 5, content: 'Pronto, terminei.' }), 'k')[0]).toMatchObject({ kind: 'respond' });
    expect(stepActivities(step({ step_index: 6, type: 'GENERIC', status: 'ERROR' }), 'k')[0]).toMatchObject({ kind: 'error', error: true });
    expect(stepActivities(step({ step_index: 7, type: 'GENERIC', status: 'DONE' }), 'k')).toEqual([]);
    expect(stepActivities(step({ step_index: 8, type: 'CHECKPOINT' }), 'k')).toEqual([]);
  });
});

describe('AgyTracker', () => {
  const tool = [{ name: 'run_command', args: { CommandLine: 'npm test' } }];

  it('sem passos: ocioso', () => {
    expect(new AgyTracker().status(T0)).toBe('idle');
  });

  it('pedido da pessoa e o modelo chamando ferramenta: trabalhando; resposta final sem ferramenta: ocioso', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nfaça\n</USER_REQUEST>' }));
    expect(t.status(T0 + 1_000)).toBe('working');
    t.apply(step({ step_index: 1, created_at: iso(2_000), tool_calls: tool }));
    expect(t.status(T0 + 3_000)).toBe('working');
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: iso(5_000) }));
    expect(t.status(T0 + 6_000)).toBe('working');
    t.apply(step({ step_index: 3, created_at: iso(9_000), content: 'Pronto.' }));
    expect(t.status(T0 + 10_000)).toBe('idle');
  });

  it('comando rodando (GENERIC RUNNING) segue trabalhando por bastante tempo; depois, ocioso', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: tool }));
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'RUNNING', created_at: iso(1_000) }));
    expect(t.status(T0 + RUNNING_MAX_MS - 1_000)).toBe('working');
    expect(t.status(T0 + RUNNING_MAX_MS + 5_000)).toBe('idle');
  });

  it('turno que parou no meio (sem passo novo há muito) vira ocioso', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 0, type: 'USER_INPUT', content: 'x' }));
    expect(t.status(T0 + WORKING_MAX_MS - 1_000)).toBe('working');
    expect(t.status(T0 + WORKING_MAX_MS + 1_000)).toBe('idle');
  });

  it('SYSTEM_MESSAGE e CHECKPOINT não mudam o estado', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, content: 'Pronto.' }));
    t.apply(step({ step_index: 2, type: 'SYSTEM_MESSAGE', created_at: iso(500) }));
    t.apply(step({ step_index: 3, type: 'CHECKPOINT', created_at: iso(600) }));
    expect(t.status(T0 + 1_000)).toBe('idle');
  });

  it('números: ferramentas, subagentes e tokens; um passo que reaparece não conta duas vezes; título é o primeiro pedido', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nPrimeiro pedido\n</USER_REQUEST>' }));
    t.apply(step({ step_index: 1, input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50, tool_calls: [...tool, { name: 'invoke_subagent', args: {} }] }));
    t.apply(step({ step_index: 1, input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50, tool_calls: [...tool, { name: 'invoke_subagent', args: {} }] }));
    t.apply(step({ step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\nSegundo\n</USER_REQUEST>' }));
    expect(t.stats).toEqual({ toolCalls: 2, subagents: 1, tokensIn: 1200, tokensOut: 50 });
    expect(t.title).toBe('Primeiro pedido');
    expect(t.lastAt).toBe(T0);
  });
});
