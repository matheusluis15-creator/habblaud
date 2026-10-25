// Log de cada processo do CLI do Antigravity (`agy`), em <pasta do CLI>/log/cli-AAAAMMDD_HHMMSS.log (horário local do
// início). Nele estão o pid, a pasta de trabalho e o id da conversa, o que liga processo, projeto e conversa sem
// adivinhar. Só leitura; o resto do log (e das conversas) não é lido.
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

export interface CliLogInfo {
  /** Pid do processo (`Starting language server process with pid N`). */
  pid?: number;
  /** Primeira pasta do workspace (`workspaceDirs=[D:\Projetos\x]`). */
  workspaceDir?: string;
  /** Conversa atual: a última criada ou aberta (a sessão ainda não tem conversa antes do primeiro prompt). */
  conversationId?: string;
  /** Modelo em uso (o último `Propagating selected model override ... label="..."`; muda com o /model). */
  model?: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PID = /Starting language server process with pid (\d+)/;
const WORKSPACE = /workspaceDirs=\[([^\]\r\n]*)\]/;
const MODEL = /Propagating selected model override to backend: label="([^"\r\n]+)"/g;
const CONVERSATION = new RegExp(`(?:Created conversation|GetConversationDetail: found conversation) (${UUID})`, 'g');
/** Uma pasta com letra de drive: o Go imprime a lista separada por espaço, e um caminho pode ter espaços dentro. */
const DRIVE_PATH = /[A-Za-z]:[\\/].*?(?=\s+[A-Za-z]:[\\/]|$)/g;

/** Lê pid, pasta de trabalho e conversa do texto do log (ou do começo dele, que é onde estão pid e pasta). */
export function parseCliLog(text: string): CliLogInfo {
  const info: CliLogInfo = {};
  const pid = PID.exec(text)?.[1];
  if (pid) info.pid = Number(pid);
  const dirs = WORKSPACE.exec(text)?.[1];
  const first = dirs ? [...dirs.trim().matchAll(DRIVE_PATH)][0]?.[0]?.trim() : undefined;
  if (first) info.workspaceDir = first;
  let last: string | undefined;
  for (const m of text.matchAll(CONVERSATION)) last = m[1];
  if (last) info.conversationId = last;
  let model: string | undefined;
  for (const m of text.matchAll(MODEL)) model = m[1].trim();
  if (model) info.model = model;
  return info;
}

/** Início do processo, pelo nome do arquivo (cli-20261025_145554.log, horário local); undefined se o nome não segue o padrão. */
export function logStartedAt(file: string): number | undefined {
  const m = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/.exec(basename(file));
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = new Date(y, mo - 1, d, h, mi, s).getTime();
  return Number.isNaN(t) ? undefined : t;
}

/** O processo existe? (EPERM = existe, de outro usuário.) */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Pids dos processos `agy` do computador, para confirmar que um pid de um log velho não foi reaproveitado por outro
 * programa. Sem janela (windowsHide). undefined = não deu para listar (quem chama aceita só o teste de existência).
 */
export function listAgyPids(): Set<number> | undefined {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq agy.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] });
      const pids = new Set<number>();
      for (const line of out.split(/\r?\n/)) {
        const m = /^"agy\.exe","(\d+)"/i.exec(line.trim());
        if (m) pids.add(Number(m[1]));
      }
      return pids;
    }
    const out = execFileSync('ps', ['-A', '-o', 'pid=,comm='], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const pids = new Set<number>();
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (m && /(^|\/)agy$/.test(m[2].trim())) pids.add(Number(m[1]));
    }
    return pids;
  } catch {
    return undefined;
  }
}
