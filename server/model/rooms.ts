// Salas do escritório: identidade (cwd normalizado), nome exibido e posição (slot) no prédio.

/** cwd normalizado: sem barras repetidas nem barra final. */
export function normalizeCwd(cwd: string): string {
  const p = cwd.trim().replace(/\/{2,}/g, '/');
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function segments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

/**
 * Nome de cada sala: o basename do caminho; salas com o mesmo basename ganham o(s) diretório(s)
 * pai até ficarem distintas (ex.: "applications/app" e "outro/app").
 */
export function roomDisplayNames(rooms: ReadonlyMap<string, string>): Map<string, string> {
  const segs = new Map([...rooms].map(([id, path]) => [id, segments(path)]));
  const depth = new Map([...rooms.keys()].map((id) => [id, 1]));
  const nameOf = (id: string) => {
    const s = segs.get(id)!;
    return s.length ? s.slice(-depth.get(id)!).join('/') : rooms.get(id) || '/';
  };
  for (let guard = 0; guard < 16; guard++) {
    const groups = new Map<string, string[]>();
    for (const id of rooms.keys()) {
      const n = nameOf(id);
      groups.set(n, [...(groups.get(n) ?? []), id]);
    }
    let grew = false;
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        if (depth.get(id)! < segs.get(id)!.length) {
          depth.set(id, depth.get(id)! + 1);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }
  return new Map([...rooms.keys()].map((id) => [id, nameOf(id)]));
}

/**
 * Distribui slots: a sala nova pega o menor slot livre que não esteja em espera.
 * Um slot liberado só volta a ser usado após `cooldownMs` (tempo da animação de saída).
 */
export class SlotAllocator {
  private slots = new Map<string, number>();
  private freedAt = new Map<number, number>();

  /** Lugar de cada sala fixa, lembrado entre reinícios: a sala volta ao mesmo lugar e as outras desviam dele. */
  private preferred = new Map<string, number>();

  constructor(
    private readonly cooldownMs = 30_000,
    preferred: ReadonlyMap<string, number> = new Map(),
  ) {
    this.preferred = new Map(preferred);
  }

  /** Ajusta as alocações ao conjunto atual de salas. Devolve true se algo mudou. */
  sync(ids: Iterable<string>, now: number): boolean {
    const live = new Set(ids);
    let changed = false;
    for (const [id, slot] of [...this.slots]) {
      if (live.has(id)) continue;
      this.slots.delete(id);
      this.freedAt.set(slot, now);
      changed = true;
    }
    for (const id of live) {
      if (this.slots.has(id)) continue;
      const want = this.preferred.get(id);
      if (want !== undefined && ![...this.slots.values()].includes(want)) {
        this.freedAt.delete(want);
        this.slots.set(id, want);
      } else this.slots.set(id, this.firstFree(now, id));
      changed = true;
    }
    return changed;
  }

  slotOf(id: string): number | undefined {
    return this.slots.get(id);
  }

  /** Guarda o lugar atual de `ids` (salas fixas). Devolve true se a lista lembrada mudou. */
  remember(ids: Iterable<string>): boolean {
    let changed = false;
    for (const id of ids) {
      const slot = this.slots.get(id);
      if (slot === undefined || this.preferred.get(id) === slot) continue;
      this.preferred.set(id, slot);
      changed = true;
    }
    return changed;
  }

  /** Esquece o lugar de `id` (a sala deixou de ser fixa). */
  forget(id: string): boolean {
    return this.preferred.delete(id);
  }

  remembered(): ReadonlyMap<string, number> {
    return this.preferred;
  }

  private firstFree(now: number, forId?: string): number {
    const used = new Set(this.slots.values());
    // Lugares guardados para outras salas ficam reservados, mesmo que elas ainda não tenham chegado.
    for (const [id, slot] of this.preferred) if (id !== forId) used.add(slot);
    for (let slot = 0; ; slot++) {
      if (used.has(slot)) continue;
      const freed = this.freedAt.get(slot);
      if (freed !== undefined && now - freed < this.cooldownMs) continue;
      this.freedAt.delete(slot);
      return slot;
    }
  }
}
