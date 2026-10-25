import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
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
});
