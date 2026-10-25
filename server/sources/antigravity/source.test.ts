import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { setQuiet } from '../../log';
import { MaestriWorkspaces } from '../../model/maestri';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { tempDir } from '../../test/fixtures';
import { AntigravitySource } from './source';

setQuiet(true);

const CONV = 'acf88f45-bf3d-4835-9729-8718ad505d3d';
const OTHER_CONV = '11111111-2222-3333-4444-555555555555';
const LOG_NAME = 'cli-20261025_145554.log';
const T0 = new Date(2026, 9, 25, 15, 0, 0).getTime();
const iso = (ms: number) => new Date(T0 + ms).toISOString();

describe('AntigravitySource', () => {
  let tmp: ReturnType<typeof tempDir>;
  let dir: string;
  let work: string;
  let clock: number;
  let alive: Set<number>;

  beforeEach(() => {
    tmp = tempDir();
    dir = join(tmp.dir, 'antigravity-cli');
    work = join(tmp.dir, 'projetos', 'foxgestor');
    mkdirSync(join(dir, 'log'), { recursive: true });
    mkdirSync(work, { recursive: true });
    clock = T0;
    alive = new Set([31364]);
  });
  afterEach(() => tmp.cleanup());

  const make = (maestri?: MaestriWorkspaces) => {
    const office = new Office({
      names: new NameStore(null),
      ...(maestri ? { maestri } : {}),
      version: 't',
      startedAt: clock,
      accounts: () => [],
      sources: () => [],
      accountName: () => undefined,
      now: () => clock,
    });
    const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {}, now: () => clock });
    const source = new AntigravitySource({ accounts, office, dir, env: {}, now: () => clock, isAlive: (pid) => alive.has(pid), agyPids: () => new Set(alive) });
    return { office, accounts, source };
  };

  const head = (pid = 31364, cwd = work) => [`I1025 14:55:54.316565 54 server.go:1771] Starting language server process with pid ${pid}`, `I1025 14:55:54.854822 1 server.go:305] Creating CLI server backend: product=antigravity workspaceDirs=[${cwd}] appDataDir=x`];
  const created = (conv = CONV) => `I1025 14:56:10.481671 1166 server.go:1225] Created conversation ${conv} (backend=BACKEND_TYPE_UNSPECIFIED)`;
  const writeLog = (lines: string[], name = LOG_NAME) => writeFileSync(join(dir, 'log', name), `${lines.join('\n')}\n`);
  const transcriptFile = (conv = CONV) => join(dir, 'brain', conv, '.system_generated', 'logs', 'transcript.jsonl');
  const step = (over: Record<string, unknown>) => JSON.stringify({ step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(0), ...over });
  const writeTranscript = (lines: string[], conv = CONV) => {
    mkdirSync(join(dir, 'brain', conv, '.system_generated', 'logs'), { recursive: true });
    writeFileSync(transcriptFile(conv), `${lines.join('\n')}\n`);
  };
  const appendTranscript = (lines: string[], conv = CONV) => appendFileSync(transcriptFile(conv), `${lines.join('\n')}\n`);
  const userInput = (index = 0, text = 'Criar a tela de login') => step({ step_index: index, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const planner = (index: number, ms: number, over: Record<string, unknown> = {}) => step({ step_index: index, created_at: iso(ms), ...over });
  const viewFile = [{ name: 'view_file', args: { AbsolutePath: 'D:\\Projetos\\foxgestor\\src\\login.tsx' } }];

  it('sessão viva vira agente principal na sala da pasta de trabalho, com a conta do Antigravity', () => {
    writeLog(head());
    const { office, accounts, source } = make();
    source.poll();
    const a = office.get('antigravity:31364')!;
    expect(a).toMatchObject({ kind: 'main', provider: 'antigravity', account: 'antigravity', roomId: work, status: 'idle' });
    const acc = accounts.list(new Map()).find((x) => x.provider === 'antigravity')!;
    expect(acc).toMatchObject({ id: 'antigravity', short: 'G', name: 'Antigravity' });
    expect(source.sources()).toEqual([{ label: 'antigravity', provider: 'antigravity', path: dir, sessions: 1, ok: true }]);
  });

  it('log de um processo que já saiu não vira agente', () => {
    alive = new Set();
    writeLog(head());
    const { office, source } = make();
    source.poll();
    expect(office.list()).toHaveLength(0);
  });

  it('pid reaproveitado por outro programa (existe, mas não é um agy) não vira agente', () => {
    writeLog(head(4242));
    const { office, accounts } = make();
    const source = new AntigravitySource({ accounts, office, dir, env: {}, now: () => clock, isAlive: () => true, agyPids: () => new Set([31364]) });
    source.poll();
    expect(office.list()).toHaveLength(0);
  });

  it('se não deu para listar os agy, vale só o teste de existência do pid', () => {
    writeLog(head());
    const { office, accounts } = make();
    const source = new AntigravitySource({ accounts, office, dir, env: {}, now: () => clock, isAlive: (pid) => alive.has(pid), agyPids: () => undefined });
    source.poll();
    expect(office.get('antigravity:31364')).toBeDefined();
  });

  it('log que ainda não tem a pasta de trabalho: espera e entra quando ela aparece', () => {
    writeLog(head().slice(0, 1));
    const { office, source } = make();
    source.poll();
    expect(office.list()).toHaveLength(0);
    appendFileSync(join(dir, 'log', LOG_NAME), `${head()[1]}\n`);
    clock += 1_500;
    source.poll();
    expect(office.get('antigravity:31364')).toBeDefined();
  });

  it('log fora do padrão de nome, ou velho demais, é ignorado', () => {
    writeLog(head(), 'qualquer.log');
    writeLog(head(), 'cli-20260101_000000.log');
    const { office, source } = make();
    source.poll();
    expect(office.list()).toHaveLength(0);
  });

  it('transcript: trabalhando com a atividade atual e os números; ao responder sem ferramenta, ocioso', () => {
    writeLog([...head(), created()]);
    writeTranscript([userInput(0), planner(1, 1_000, { input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50, tool_calls: viewFile })]);
    clock = T0 + 2_000;
    const { office, source } = make();
    source.poll();
    const a = office.get('antigravity:31364')!;
    expect(a.status).toBe('working');
    expect(a.sessionId).toBe(CONV);
    expect(a.title).toBe('Criar a tela de login');
    expect(a.activity).toMatchObject({ kind: 'read', text: 'Lendo login.tsx', tool: 'Read' });
    expect(a.stats).toMatchObject({ toolCalls: 1, tokensIn: 1200, tokensOut: 50 });

    appendTranscript([step({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: iso(3_000) }), planner(3, 4_000, { content: 'Pronto, a tela de login está feita.' })]);
    clock = T0 + 5_000;
    source.poll();
    expect(office.get('antigravity:31364')!.status).toBe('idle');
    expect(office.get('antigravity:31364')!.activity?.kind).toBe('done'); // o Office sintetiza o "Concluiu em ..."
  });

  it('lista de tarefas: vem do task.md da conversa, acompanha as mudanças e some ao trocar de conversa', () => {
    writeLog([...head(), created()]);
    writeTranscript([userInput(0)]);
    const taskMd = (conv: string) => join(dir, 'brain', conv, 'task.md');
    writeFileSync(taskMd(CONV), '- [x] Criar a tela\n- [/] Ligar a API\n- [ ] Testar\n');
    clock = T0 + 2_000;
    const { office, source } = make();
    source.poll();
    expect(office.get('antigravity:31364')!.tasks.map((t) => [t.title, t.status])).toEqual([
      ['Criar a tela', 'completed'],
      ['Ligar a API', 'in_progress'],
      ['Testar', 'pending'],
    ]);

    writeFileSync(taskMd(CONV), '- [x] Criar a tela\n- [x] Ligar a API\n- [/] Testar\n');
    utimesSync(taskMd(CONV), new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
    clock += 1_500;
    source.poll();
    expect(office.get('antigravity:31364')!.tasks.map((t) => t.status)).toEqual(['completed', 'completed', 'in_progress']);

    appendFileSync(join(dir, 'log', LOG_NAME), `${created(OTHER_CONV)}\n`);
    clock += 1_500;
    source.poll();
    expect(office.get('antigravity:31364')!.tasks).toEqual([]);
  });

  it('a conversa só aparece no primeiro prompt: o agente é o mesmo, com o mesmo nome, e passa a ter a conversa', () => {
    writeLog(head());
    const { office, source } = make();
    source.poll();
    const before = office.get('antigravity:31364')!;
    expect(before.sessionId).toBe('agy-31364');
    const name = before.name;

    appendFileSync(join(dir, 'log', LOG_NAME), `${created()}\n`);
    writeTranscript([userInput(0), planner(1, 500, { tool_calls: viewFile })]);
    clock = T0 + 1_000;
    source.poll();
    const after = office.get('antigravity:31364')!;
    expect(after.sessionId).toBe(CONV);
    expect(after.name).toBe(name);
    expect(after.status).toBe('working');
  });

  it('abrir outra conversa na mesma sessão recomeça o transcript (números zerados)', () => {
    writeLog([...head(), created()]);
    writeTranscript([userInput(0), planner(1, 500, { tool_calls: viewFile })]);
    const { office, source } = make();
    source.poll();
    expect(office.get('antigravity:31364')!.stats.toolCalls).toBe(1);

    appendFileSync(join(dir, 'log', LOG_NAME), `${created(OTHER_CONV)}\n`);
    writeTranscript([userInput(0, 'Outra coisa')], OTHER_CONV);
    clock = T0 + 2_000;
    source.poll();
    const a = office.get('antigravity:31364')!;
    expect(a.sessionId).toBe(OTHER_CONV);
    expect(a.stats.toolCalls).toBe(0);
    expect(a.title).toBe('Outra coisa');
  });

  it('o processo sai: o agente sai do escritório', () => {
    writeLog(head());
    const { office, source } = make();
    source.poll();
    expect(office.get('antigravity:31364')!.status).toBe('idle');
    alive.delete(31364);
    clock += 1_500;
    source.poll();
    expect(office.get('antigravity:31364')!.status).toBe('offline');
    expect(source.sources()[0].sessions).toBe(0);
  });

  it('transcript grande na primeira leitura: só o final entra no histórico (e nada vai para o feed)', () => {
    writeLog([...head(), created()]);
    const lines = [userInput(0)];
    for (let i = 1; i <= 100; i++) lines.push(planner(i, i * 10, { tool_calls: viewFile }));
    writeTranscript(lines);
    clock = T0 + 5_000;
    const { office, source } = make();
    source.poll();
    const a = office.get('antigravity:31364')!;
    expect(a.stats.toolCalls).toBe(100); // os números contam tudo
    expect(a.recent.length).toBeLessThanOrEqual(30);
    expect(office.commit().feed.length).toBe(0);
  });

  it('transcript regravado do começo (menor que o já lido): relê sem quebrar nem duplicar', () => {
    writeLog([...head(), created()]);
    writeTranscript([userInput(0), planner(1, 500, { tool_calls: viewFile }), planner(2, 900, { tool_calls: viewFile })]);
    const { office, source } = make();
    source.poll();
    expect(office.get('antigravity:31364')!.stats.toolCalls).toBe(2);
    writeTranscript([userInput(0)]);
    clock = T0 + 2_000;
    expect(() => source.poll()).not.toThrow();
    expect(office.get('antigravity:31364')!.stats.toolCalls).toBe(0);
  });

  it('linha cortada no fim do arquivo (escrita pela metade) espera o resto', () => {
    writeLog([...head(), created()]);
    const full = planner(1, 500, { tool_calls: viewFile });
    mkdirSync(join(dir, 'brain', CONV, '.system_generated', 'logs'), { recursive: true });
    writeFileSync(transcriptFile(), `${userInput(0)}\n${full.slice(0, 40)}`);
    const { office, source } = make();
    source.poll();
    expect(office.get('antigravity:31364')!.stats.toolCalls).toBe(0);
    appendFileSync(transcriptFile(), `${full.slice(40)}\n`);
    clock = T0 + 1_000;
    source.poll();
    expect(office.get('antigravity:31364')!.stats.toolCalls).toBe(1);
  });

  it('na pasta de um workspace do Maestri: entra na sala do projeto, e o chefe é homem', () => {
    const maestriDir = join(tmp.dir, 'maestri');
    mkdirSync(join(maestriDir, 'workspaces', 'w-fox'), { recursive: true });
    writeFileSync(join(maestriDir, 'workspaces', 'w-fox', 'workspace.json'), JSON.stringify({ payload: { id: 'w-fox', name: 'FoxGestor', workingDirectory: work } }));
    writeFileSync(join(maestriDir, 'manifest.json'), JSON.stringify({ workspaces: [{ id: 'w-fox', name: 'FoxGestor', path: 'workspaces/w-fox/workspace.json' }] }));
    writeLog(head());
    const { office, source } = make(new MaestriWorkspaces(maestriDir));
    source.poll();
    const a = office.get('antigravity:31364')!;
    expect(office.roomName(a.roomId)).toBe('FoxGestor');
    expect(a.look).toBe('m');
    expect(office.commit().snapshot.rooms.find((r) => r.id === a.roomId)?.pinned).toBe(true);
  });

  it('sem a pasta de logs (Antigravity nunca usado) não há agente e nada quebra', () => {
    const { office, source } = make();
    mkdirSync(join(tmp.dir, 'vazia'));
    const vazia = new AntigravitySource({ accounts: new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {}, now: () => clock }), office, dir: join(tmp.dir, 'vazia'), env: {}, now: () => clock });
    expect(() => vazia.poll()).not.toThrow();
    expect(office.list()).toHaveLength(0);
    void source;
  });

  it('HABBLAUD_ACCOUNTS personaliza nome, plano, letra e cor do Antigravity', () => {
    const { office, accounts } = make();
    const env = { HABBLAUD_ACCOUNTS: JSON.stringify([{ provider: 'antigravity', name: 'AGY', plan: 'Pro', short: 'AG', color: '#112233' }]) };
    new AntigravitySource({ accounts, office, dir, env, now: () => clock });
    expect(accounts.list(new Map()).find((x) => x.provider === 'antigravity')).toMatchObject({ name: 'AGY', plan: 'Pro', short: 'AG', color: '#112233' });
  });

  const ID = 'antigravity:31364';
  const modelLine = (label: string) => `I1025 14:55:56.896143 261 model_config_manager.go:340] Propagating selected model override to backend: label="${label}"`;
  const TASK = `${CONV}/task-3`;
  const bgPlanner = () => planner(1, 500, { tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run dev', toolSummary: 'Subindo o servidor' } }] });
  const bgRunning = () => step({ step_index: 2, type: 'GENERIC', status: 'RUNNING', created_at: iso(1_000), content: `Created At: x\nTool is running as a background task with task id: ${TASK}\nTask logs are available at: file:///C:/x` });
  const bgEnd = (body: string) =>
    step({ step_index: 4, type: 'SYSTEM_MESSAGE', source: 'SYSTEM', created_at: iso(5_000), content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(5_000)} sender=${TASK} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>` });

  it('o modelo vem do log do processo e acompanha a troca com o /model', () => {
    writeLog([...head(), modelLine('Gemini 3.8 Flash (High)')]);
    const { office, source } = make();
    source.poll();
    expect(office.get(ID)!.model).toBe('Gemini 3.8 Flash (High)');
    appendFileSync(join(dir, 'log', LOG_NAME), `${modelLine('Gemini 3.8 Pro')}\n`);
    clock += 1_500;
    source.poll();
    expect(office.get(ID)!.model).toBe('Gemini 3.8 Pro');
  });

  it('comando em segundo plano: o agente parado fica "esperando o shell"; ao avisar o fim, volta a ocioso', () => {
    writeLog([...head(), created()]);
    writeTranscript([userInput(0), bgPlanner(), bgRunning(), planner(3, 2_000, { content: 'O servidor está no ar.' })]);
    clock = T0 + 3_000;
    const { office, source } = make();
    source.poll();
    const a = office.get(ID)!;
    expect(a.status).toBe('shell');
    expect(a.shells).toHaveLength(1);
    expect(a.shells![0]).toMatchObject({ id: TASK, background: true, kind: 'shell' });
    expect(a.shells![0].command).toContain('npm run dev');
    expect(a.activity?.text).toMatch(/shell/i);

    appendTranscript([bgEnd('The command exited with code 0.\nOutput:\nok')]);
    clock = T0 + 6_000;
    source.poll();
    const b = office.get(ID)!;
    expect(b.status).toBe('idle');
    expect(b.shells).toBeUndefined();
  });

  it('comando em segundo plano que falha ou é cancelado também encerra a espera', () => {
    for (const body of ['The command exited with code 1.\nOutput:\nerro', 'Tool execution was canceled']) {
      writeLog([...head(), created()]);
      writeTranscript([userInput(0), bgPlanner(), bgRunning(), planner(3, 2_000, { content: 'No ar.' }), bgEnd(body)]);
      clock = T0 + 6_000;
      const { office, source } = make();
      source.poll();
      expect(office.get(ID)!.status).toBe('idle');
      expect(office.get(ID)!.shells).toBeUndefined();
    }
  });

  describe('subagentes', () => {
    const CHILD = '11111111-2222-3333-4444-555555555555';
    const SUB_ID = `${ID}:${CHILD}`;
    const subs = JSON.stringify([{ Role: 'Pesquisador', TypeName: 'research', Prompt: 'x' }]);
    const parent = () => [
      userInput(0),
      planner(1, 500, { tool_calls: [{ name: 'invoke_subagent', args: { Subagents: subs } }] }),
      step({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: iso(1_000), content: `Created At: x\nCreated the following subagents:\n[{ "conversationId": "${CHILD}" }]` }),
    ];

    it('o subagente pedido pelo agente aparece na sala, trabalha e é entregue quando responde sem ferramenta', () => {
      writeLog([...head(), created()]);
      writeTranscript(parent());
      writeTranscript([userInput(0, 'Pesquise o assunto'), planner(1, 1_500, { tool_calls: viewFile })], CHILD);
      clock = T0 + 2_000;
      const { office, source } = make();
      source.poll();
      const sub = office.get(SUB_ID)!;
      expect(sub).toMatchObject({ kind: 'sub', parentId: ID, provider: 'antigravity', role: 'Pesquisador', sessionId: CHILD, status: 'working', roomId: work });
      expect(sub.stats.toolCalls).toBe(1);

      appendTranscript([planner(2, 3_000, { content: 'Achei o que você pediu.' })], CHILD);
      clock = T0 + 4_000;
      source.poll();
      expect(office.get(SUB_ID)!.status).toBe('done');
    });

    it('subagente que voltou a trabalhar depois de entregar é reativado', () => {
      writeLog([...head(), created()]);
      writeTranscript(parent());
      writeTranscript([userInput(0), planner(1, 1_500, { content: 'Pronto.' })], CHILD);
      clock = T0 + 2_000;
      const { office, source } = make();
      source.poll();
      expect(office.get(SUB_ID)!.status).toBe('done');
      appendTranscript([userInput(2, 'Mais uma coisa'), planner(3, 2_500, { tool_calls: viewFile })], CHILD);
      clock = T0 + 3_000;
      source.poll();
      expect(office.get(SUB_ID)!.status).toBe('working');
    });

    it('subagente sem transcript ainda (acabou de ser criado) entra trabalhando, sem papel quando o pedido não diz', () => {
      writeLog([...head(), created()]);
      writeTranscript([
        userInput(0),
        planner(1, 500, { tool_calls: [{ name: 'invoke_subagent', args: {} }] }),
        step({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: iso(1_000), content: `Created the following subagents:\n[{ "conversationId": "${CHILD}" }]` }),
      ]);
      clock = T0 + 2_000;
      const { office, source } = make();
      source.poll();
      expect(office.get(SUB_ID)).toMatchObject({ kind: 'sub', status: 'working', role: 'Subagente' });
    });

    it('subagente achado já entregue há muito tempo (transcript antigo, boot do escritório) nem entra', () => {
      writeLog([...head(), created()]);
      writeTranscript(parent());
      writeTranscript([userInput(0), planner(1, 1_500, { content: 'Pronto.' })], CHILD);
      clock = T0 + 60 * 60_000;
      const { office, source } = make();
      source.poll();
      expect(office.get(SUB_ID)).toBeUndefined();
    });

    it('abrir outra conversa na mesma sessão entrega os subagentes da anterior', () => {
      writeLog([...head(), created()]);
      writeTranscript(parent());
      writeTranscript([userInput(0), planner(1, 1_500, { tool_calls: viewFile })], CHILD);
      clock = T0 + 2_000;
      const { office, source } = make();
      source.poll();
      expect(office.get(SUB_ID)!.status).toBe('working');
      appendFileSync(join(dir, 'log', LOG_NAME), `${created(OTHER_CONV)}\n`);
      writeTranscript([userInput(0, 'Outra coisa')], OTHER_CONV);
      clock = T0 + 3_000;
      source.poll();
      expect(office.get(SUB_ID)!.status).toBe('done');
    });

    it('quando o processo sai, o subagente sai junto com o agente', () => {
      writeLog([...head(), created()]);
      writeTranscript(parent());
      writeTranscript([userInput(0), planner(1, 1_500, { tool_calls: viewFile })], CHILD);
      clock = T0 + 2_000;
      const { office, source } = make();
      source.poll();
      alive.delete(31364);
      clock += 1_500;
      source.poll();
      expect(office.get(ID)!.status).toBe('offline');
      // O Office encerra os subagentes junto (done) e todos saem do escritório depois do prazo de saída.
      expect(office.get(SUB_ID)!.status).toBe('done');
      clock += 60_000;
      office.tick();
      expect(office.get(ID)).toBeUndefined();
      expect(office.get(SUB_ID)).toBeUndefined();
    });
  });
});
