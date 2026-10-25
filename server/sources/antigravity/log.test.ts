import { describe, expect, it } from 'vitest';
import { listAgyPids, logStartedAt, parseCliLog, pidAlive } from './log';

const CONV = 'acf88f45-bf3d-4835-9729-8718ad505d3d';
const LOG = [
  'I1025 14:55:54.316565      54 server.go:1771] Starting language server process with pid 31364',
  'I1025 14:55:54.853033       1 auto_updater.go:334] Spawned background update process with PID 38764',
  'I1025 14:55:54.854822       1 server.go:305] Creating CLI server backend: product=antigravity workspaceDirs=[D:\\Projetos\\foxgestor] appDataDir=C:\\Users\\mathe\\.gemini\\antigravity-cli language',
  'I1025 14:55:55.041052     185 manager.go:1005] Full redraw completed (RerenderAll) for conversation  (epoch 0, items 1) in 2ms',
  `I1025 14:56:10.481671    1166 server.go:1225] Created conversation ${CONV} (backend=BACKEND_TYPE_UNSPECIFIED)`,
  `I1025 14:56:10.482695    1166 server.go:3273] GetConversationDetail: found conversation ${CONV} (active=true)`,
].join('\n');

describe('parseCliLog', () => {
  it('lê pid, pasta de trabalho e conversa do log de um processo do agy', () => {
    expect(parseCliLog(LOG)).toEqual({ pid: 31364, workspaceDir: 'D:\\Projetos\\foxgestor', conversationId: CONV });
  });

  it('antes do primeiro prompt a sessão ainda não tem conversa', () => {
    const info = parseCliLog(LOG.split('\n').slice(0, 4).join('\n'));
    expect(info.pid).toBe(31364);
    expect(info.workspaceDir).toBe('D:\\Projetos\\foxgestor');
    expect(info.conversationId).toBeUndefined();
  });

  it('com várias pastas (e espaços no caminho) vale a primeira', () => {
    const log = 'workspaceDirs=[D:\\Projetos\\meu projeto D:\\outro] x';
    expect(parseCliLog(log).workspaceDir).toBe('D:\\Projetos\\meu projeto');
  });

  it('retomar uma conversa (GetConversationDetail) também conta; vale a última', () => {
    const other = '11111111-2222-3333-4444-555555555555';
    const log = `Created conversation ${CONV} x\nGetConversationDetail: found conversation ${other} (active=true)`;
    expect(parseCliLog(log).conversationId).toBe(other);
  });

  it('o modelo é o último "selected model override" do log (muda com o /model)', () => {
    const line = (label: string) => `I1025 14:55:56.896143 261 model_config_manager.go:340] Propagating selected model override to backend: label="${label}"`;
    expect(parseCliLog(`${line('Gemini 3.8 Flash (High)')}\n${line('Gemini 3.8 Flash (High)')}`).model).toBe('Gemini 3.8 Flash (High)');
    expect(parseCliLog(`${line('Gemini 3.8 Flash (High)')}\nx\n${line('Gemini 3.8 Pro')}\n`).model).toBe('Gemini 3.8 Pro');
    expect(parseCliLog(LOG).model).toBeUndefined();
  });

  it('texto sem nada disso não devolve nada', () => {
    expect(parseCliLog('qualquer coisa')).toEqual({});
  });
});

describe('logStartedAt', () => {
  it('lê o horário local do nome do arquivo', () => {
    expect(logStartedAt('cli-20261025_145554.log')).toBe(new Date(2026, 9, 25, 14, 55, 54).getTime());
    expect(logStartedAt('C:\\x\\log\\cli-20261025_145554.log')).toBe(new Date(2026, 9, 25, 14, 55, 54).getTime());
  });

  it('nome fora do padrão: undefined', () => {
    expect(logStartedAt('outra-coisa.log')).toBeUndefined();
    expect(logStartedAt('cli-2026.log')).toBeUndefined();
  });
});

describe('pidAlive / listAgyPids', () => {
  it('o próprio processo existe; um pid impossível não', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2_147_483_000)).toBe(false);
  });

  it('listar os agy do computador não quebra (devolve um conjunto, ou undefined se não deu)', () => {
    const pids = listAgyPids();
    expect(pids === undefined || pids instanceof Set).toBe(true);
  });
});
