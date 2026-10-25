// Lista de tarefas do Antigravity: o agente mantém um `task.md` na pasta da conversa
// (<pasta do CLI>/brain/<conversa>/task.md), uma caixinha por tarefa: `[ ]` a fazer, `[/]` em andamento, `[x]` pronta.
// Itens aninhados (recuados) também entram. Só leitura.
import { statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { maskSecrets, truncate } from '../../../shared/activity';
import type { TaskItem, TaskStatus } from '../../../shared/types';

/** Tarefas que entram no painel (um plano enorme não vira uma parede de itens). */
export const MAX_TASKS = 40;
/** Teto do que se lê do arquivo. */
const MAX_BYTES = 256 * 1024;

const ITEM = /^\s*[-*+]\s+\[([ xX/-])\]\s+(.+?)\s*$/;

function statusOf(mark: string): TaskStatus {
  if (mark === 'x' || mark === 'X') return 'completed';
  if (mark === '/') return 'in_progress';
  return 'pending';
}

/** Tira o realce do Markdown (`**negrito**`, `` `código` ``) que só atrapalha numa linha curta. */
function plain(title: string): string {
  return title.replace(/\*\*|__/g, '').replace(/`/g, '').trim();
}

/** As tarefas de um `task.md`. `[-]` (descartada) fica de fora. */
export function parseTaskMd(text: string): TaskItem[] {
  const out: TaskItem[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ITEM.exec(line);
    if (!m || m[1] === '-') continue;
    const title = truncate(maskSecrets(plain(m[2])), 120);
    if (!title) continue;
    out.push({ id: String(out.length + 1), title, status: statusOf(m[1]) });
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

/** Lê o `task.md` da conversa, só quando o arquivo mudou (mtime/tamanho). */
export class TaskFile {
  private sig = '';
  private tasks: TaskItem[] = [];

  constructor(private readonly file: string) {}

  read(): TaskItem[] {
    let sig: string;
    try {
      const st = statSync(this.file);
      sig = `${st.mtimeMs}:${st.size}`;
      if (st.size > MAX_BYTES) sig += ':big';
    } catch {
      this.sig = '';
      this.tasks = [];
      return this.tasks;
    }
    if (sig === this.sig) return this.tasks;
    this.sig = sig;
    try {
      this.tasks = parseTaskMd(readFileSync(this.file, 'utf8').slice(0, MAX_BYTES));
    } catch {
      this.tasks = [];
    }
    return this.tasks;
  }
}

export function taskFilePath(dir: string, conversationId: string): string {
  return join(dir, 'brain', conversationId, 'task.md');
}
