// Lugar de cada sala fixa (workspace do Maestri) no prédio, persistido em <dataDir>/room-slots.json para que um
// reinício (ou outra ordem de chegada) não troque as salas de lugar. Ver SlotAllocator.remember.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

export class RoomSlotStore {
  /** `file` null = só em memória (testes). */
  constructor(private readonly file: string | null) {}

  load(): Map<string, number> {
    const out = new Map<string, number>();
    if (!this.file) return out;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { slots?: Record<string, unknown> };
      const taken = new Set<number>();
      for (const [id, v] of Object.entries(j.slots ?? {})) {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 999 || taken.has(v)) continue;
        taken.add(v);
        out.set(id, v);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('room-slots.json ilegível ({0}); as salas escolhem o lugar de novo.', [errMsg(err)]));
    }
    return out;
  }

  save(slots: ReadonlyMap<string, number>): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ version: 1, slots: Object.fromEntries(slots) }, null, 2));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      log.warn(tr('Não consegui gravar {0}: {1}', [this.file, errMsg(err)]));
    }
  }
}
