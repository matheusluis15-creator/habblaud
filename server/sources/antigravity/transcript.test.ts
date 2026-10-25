import { describe, expect, it } from 'vitest';
import { AgyTracker, describeAgyTool, parseStep, RUNNING_MAX_MS, SHELL_MAX_AGE_MS, stepActivities, userText, WORKING_MAX_MS } from './transcript';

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

describe('AgyTracker: comandos em segundo plano', () => {
  const CONV = 'acf88f45-bf3d-4835-9729-8718ad505d3d';
  const TASK = `${CONV}/task-3`;
  const runCall = [{ name: 'run_command', args: { CommandLine: 'npm run dev', toolSummary: 'Subindo o servidor de desenvolvimento' } }];
  const running = (index: number, ms: number) =>
    step({ step_index: index, type: 'GENERIC', status: 'RUNNING', created_at: iso(ms), content: `Created At: x\nTool is running as a background task with task id: ${TASK}\nTask logs are available at: file:///C:/x` });
  const sysMsg = (index: number, ms: number, body: string) =>
    step({
      step_index: index,
      type: 'SYSTEM_MESSAGE',
      source: 'SYSTEM',
      created_at: iso(ms),
      content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(ms)} sender=${TASK} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>`,
    });

  it('o resultado RUNNING de um run_command abre um comando em segundo plano (com o rótulo e o comando)', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: runCall }));
    t.apply(running(2, 1_000));
    const jobs = t.runningShells(T0 + 2_000);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: TASK, startedAt: T0 + 1_000 });
    expect(jobs[0].command).toContain('npm run dev');
    expect(jobs[0].label.length).toBeGreaterThan(0);
  });

  it('o resumo que o modelo escreve entre aspas aparece sem as aspas de fora', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: [{ name: 'run_command', args: { CommandLine: 'node x.js', toolSummary: '"Find statusline functions in agy.exe"' } }] }));
    t.apply(running(2, 1_000));
    const [job] = t.runningShells(T0 + 2_000);
    expect(job.label).not.toMatch(/^["“]|["”]$/);
    expect(job.label).toContain('Find statusline functions');
    const { desc } = describeAgyTool({ name: 'manage_task', args: { toolSummary: '“Atualizando as tarefas”' } });
    expect(desc.detail).toBe('Atualizando as tarefas');
  });

  it('a SYSTEM_MESSAGE do mesmo task-N com código 0 encerra com sucesso; código diferente, falha; cancelado, interrompido', () => {
    const outcomeOf = (body: string) => {
      const t = new AgyTracker();
      t.apply(step({ step_index: 1, tool_calls: runCall }));
      t.apply(running(2, 1_000));
      t.apply(sysMsg(3, 5_000, body));
      expect(t.runningShells(T0 + 6_000)).toHaveLength(0);
      return t.takeEnded();
    };
    expect(outcomeOf('The command exited with code 0.')).toMatchObject([{ outcome: 'ok', at: T0 + 5_000 }]);
    expect(outcomeOf('The command exited with code 1.')).toMatchObject([{ outcome: 'failed' }]);
    expect(outcomeOf('Tool execution was canceled')).toMatchObject([{ outcome: 'killed' }]);
  });

  it('o texto novo do agy ("Task id ... finished with result:" e "Command exited with code N.") também encerra', () => {
    const outcomeOf = (body: string) => {
      const t = new AgyTracker();
      t.apply(step({ step_index: 1, tool_calls: runCall }));
      t.apply(running(2, 1_000));
      t.apply(sysMsg(3, 5_000, `Task id "${TASK}" ${body}`));
      return t.takeEnded().map((e) => e.outcome);
    };
    expect(outcomeOf('finished with result:\nCommand exited with code 0.\nCommand output:\nok')).toEqual(['ok']);
    expect(outcomeOf('finished with result:\nCommand exited with code 2.\nCommand output:\nerro')).toEqual(['failed']);
    expect(outcomeOf('was canceled with result:\nTool execution was canceled\nLog: file:///C:/x')).toEqual(['killed']);
    expect(outcomeOf('finished with result:\nsem código de saída')).toEqual(['ok']);
  });

  it('mensagem de outro task, sem código de saída ou repetida não encerra nada; cada fim sai uma vez', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: runCall }));
    t.apply(running(2, 1_000));
    t.apply(step({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: iso(2_000), content: 'sender=outra-conversa/task-9 content=The command exited with code 0.' }));
    t.apply(sysMsg(4, 3_000, 'ainda rodando, sem código de saída'));
    expect(t.runningShells(T0 + 4_000)).toHaveLength(1);
    t.apply(sysMsg(5, 5_000, 'The command exited with code 0.'));
    t.apply(sysMsg(5, 5_000, 'The command exited with code 0.'));
    expect(t.takeEnded()).toHaveLength(1);
    expect(t.takeEnded()).toHaveLength(0);
  });

  it('comando em primeiro plano (resultado DONE) não vira shell; comando antigo demais deixa de contar', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: runCall }));
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'saída' }));
    expect(t.runningShells(T0 + 1_000)).toHaveLength(0);
    const u = new AgyTracker();
    u.apply(step({ step_index: 1, tool_calls: runCall }));
    u.apply(running(2, 0));
    expect(u.runningShells(T0 + SHELL_MAX_AGE_MS - 1_000)).toHaveLength(1);
    expect(u.runningShells(T0 + SHELL_MAX_AGE_MS + 1_000)).toHaveLength(0);
  });

  it('o resultado liga ao comando certo mesmo com várias chamadas no mesmo passo', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: [{ name: 'view_file', args: { AbsolutePath: 'D:\\a.ts' } }, ...runCall] }));
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'conteúdo do arquivo' }));
    t.apply(running(3, 1_000));
    expect(t.runningShells(T0 + 2_000)).toHaveLength(1);
  });

  it('o comando não leva segredo para a tela', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: [{ name: 'run_command', args: { CommandLine: 'curl -H "Authorization: Bearer sk-ant-abcdefghijklmnop1234567890" https://x' } }] }));
    t.apply(running(2, 1_000));
    expect(JSON.stringify(t.runningShells(T0 + 2_000))).not.toContain('abcdefghijklmnop1234567890');
  });
});

describe('AgyTracker: subagentes', () => {
  const CHILD = '11111111-2222-3333-4444-555555555555';
  const CHILD2 = '66666666-7777-8888-9999-aaaaaaaaaaaa';
  const subs = JSON.stringify([{ Role: 'Pesquisador', TypeName: 'research', Prompt: 'x' }, { Role: 'Revisor', TypeName: 'review', Prompt: 'y' }]);
  const created = (...ids: string[]) =>
    `Created At: x\nCreated the following subagents:\n[${ids.map((id) => `{ "conversationId":  "${id}", "logAbsoluteUri":  "file:///C:/x" }`).join(', ')}]`;

  it('o resultado do invoke_subagent traz as conversas filhas, na ordem, com os papéis pedidos', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: [{ name: 'invoke_subagent', args: { Subagents: subs } }] }));
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'DONE', content: created(CHILD, CHILD2) }));
    expect(t.takeNewSubs()).toEqual([{ conversationId: CHILD, role: 'Pesquisador', at: T0 }, { conversationId: CHILD2, role: 'Revisor', at: T0 }]);
    expect(t.takeNewSubs()).toEqual([]);
    expect(t.stats.subagents).toBe(1);
  });

  it('argumento sem papéis legíveis: a conversa vem sem papel; a mesma conversa não repete; erro não cria subagente', () => {
    const t = new AgyTracker();
    t.apply(step({ step_index: 1, tool_calls: [{ name: 'invoke_subagent', args: { Subagents: 'não é json' } }, { name: 'invoke_subagent', args: {} }] }));
    t.apply(step({ step_index: 2, type: 'GENERIC', status: 'DONE', content: created(CHILD) }));
    t.apply(step({ step_index: 3, type: 'GENERIC', status: 'ERROR', content: created(CHILD2) }));
    expect(t.takeNewSubs()).toEqual([{ conversationId: CHILD, at: T0 }]);
  });
});

