// "Encerrar o expediente": dispensa um agente (ou todos os de uma sala) do escritório sem fechar a sessão. Eles saem
// andando e a sala apaga a luz; voltam sozinhos quando fizerem algo de novo (POST /api/dismiss, model/office.ts).
import { isDemoId } from '../../../shared/timeline';
import type { AgentInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { access } from '../net/access';
import type { UiContext } from './context';

/** O servidor recusa demo, quem não abriu pelo próprio computador e o Habblaud exposto na rede; mock e timelapse não têm servidor. */
function canAct(ctx: UiContext): boolean {
  const s = ctx.store;
  return !s.mock && !s.replaying && !!s.snapshot?.meta.terminal && access().local;
}

/** Só o agente principal real que ainda está no escritório (quem está saindo já foi). */
export function canDismissAgent(ctx: UiContext, a: Pick<AgentInfo, 'id' | 'kind' | 'status'>, live: boolean): boolean {
  return live && a.kind === 'main' && a.status !== 'offline' && !isDemoId(a.id) && canAct(ctx);
}

/** A sala tem algum principal real para dispensar. */
export function canDismissRoom(ctx: UiContext, roomId: string, agents: readonly Pick<AgentInfo, 'id' | 'kind' | 'status'>[]): boolean {
  return !isDemoId(roomId) && canAct(ctx) && agents.some((a) => a.kind === 'main' && a.status !== 'offline' && !isDemoId(a.id));
}

/** Devolve undefined se deu certo, ou a mensagem de erro. */
export async function dismissRequest(target: { agentId: string } | { roomId: string }): Promise<string | undefined> {
  let res: Response;
  try {
    res = await fetch('/api/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) });
  } catch {
    return tr('Sem conexão com o Habblaud.');
  }
  if (res.ok) return undefined;
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === 'string') return data.error;
  } catch {
    // Resposta sem JSON: usa a mensagem padrão.
  }
  return tr('Não foi possível encerrar o expediente (erro {0}).', [res.status]);
}
