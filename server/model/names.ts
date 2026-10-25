// Nomes dos personagens, persistidos por sessão/subagente em <dataDir>/names.json para que cada um mantenha o nome
// entre reinícios do servidor, e o personagem escolhido para cada projeto (sala) no editor (ver Office.setCharacter),
// com a sessão dona dele, para que um reinício não o entregue a outra sessão aberta.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { nameKey, parseAppearanceParts, parseCharacterName, parseSeed, type AppearanceParts } from '../../shared/appearance';
import { pickName, type PersonName } from '../../shared/names';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

interface StoredName {
  name: string;
  look: 'f' | 'm';
  at: number;
}

/**
 * Personagem escolhido para uma sala (chave: cwd normalizado). `owner` = sessionId da sessão que o está usando;
 * `at` = último uso, para a expiração.
 */
export interface StoredCharacter {
  name: string;
  look: 'f' | 'm';
  seed: number;
  parts?: AppearanceParts;
  owner?: string;
  at: number;
}

const MAX_OWNER_LENGTH = 200;

/**
 * Nomes fixos de um projeto do Maestri (chave: sala). A posição 0 é do chefe (o Maestro); as seguintes, dos
 * ajudantes, na ordem em que foram precisando. Uma vez dado, o nome fica naquela posição para sempre.
 */
interface StoredRoster {
  people: PersonName[];
  at: number;
}

interface NamesFile {
  version: 1;
  names: Record<string, StoredName>;
  rooms?: Record<string, StoredCharacter>;
  rosters?: Record<string, StoredRoster>;
}

function parseRoster(raw: unknown): StoredRoster | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as { people?: unknown; at?: unknown };
  if (!Array.isArray(v.people)) return null;
  const people: PersonName[] = [];
  for (const p of v.people) {
    const q = (p ?? {}) as Record<string, unknown>;
    if (typeof q.name !== 'string' || !q.name || (q.look !== 'f' && q.look !== 'm')) return null;
    people.push({ name: q.name, look: q.look });
  }
  return { people, at: typeof v.at === 'number' ? v.at : 0 };
}

/** Entrada de `rooms` lida do arquivo, ou null se algo estiver fora do formato. */
function parseStoredCharacter(raw: unknown): StoredCharacter | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const name = parseCharacterName(v.name);
  const seed = parseSeed(v.seed);
  const parts = v.parts === undefined ? {} : parseAppearanceParts(v.parts);
  if (!name || seed === null || (v.look !== 'f' && v.look !== 'm') || !parts) return null;
  const c: StoredCharacter = { name, look: v.look, seed, at: typeof v.at === 'number' ? v.at : 0 };
  if (Object.keys(parts).length) c.parts = parts;
  // Dono fora do formato não invalida a entrada: ela volta a valer para quem chegar primeiro.
  if (typeof v.owner === 'string' && v.owner && v.owner.length <= MAX_OWNER_LENGTH) c.owner = v.owner;
  return c;
}

function copyCharacter(c: StoredCharacter): StoredCharacter {
  return c.parts ? { ...c, parts: { ...c.parts } } : { ...c };
}

/**
 * Nomes em uso, comparados sem diferenciar caixa nem forma Unicode: pickName e NameStore.assign só chamam `has`, então
 * "Ana" (guardado ou do pool) conta como ocupado quando "ana" foi escolhido para uma sala.
 */
export class NameSet extends Set<string> {
  private folded = new Set<string>();
  override add(name: string): this {
    // O construtor de Set chama add antes dos campos existirem: só use `new NameSet()` sem argumentos.
    this.folded?.add(nameKey(name));
    return super.add(name);
  }
  override has(name: string): boolean {
    return this.folded.has(nameKey(name));
  }
}

const MAX_ENTRIES = 4000;
const MAX_AGE_MS = 60 * 24 * 3_600_000;

export class NameStore {
  private names = new Map<string, StoredName>();
  private rooms = new Map<string, StoredCharacter>();
  private rosters = new Map<string, StoredRoster>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  /** `file` null = só em memória (testes ou diretório de dados indisponível). */
  constructor(
    private readonly file: string | null,
    opts: { now?: () => number } = {},
  ) {
    this.now = opts.now ?? Date.now;
  }

  load(): void {
    if (!this.file) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<NamesFile>;
      for (const [key, v] of Object.entries(j.names ?? {})) {
        if (v && typeof v.name === 'string' && (v.look === 'f' || v.look === 'm')) {
          this.names.set(key, { name: v.name, look: v.look, at: typeof v.at === 'number' ? v.at : 0 });
        }
      }
      const rooms = j.rooms && typeof j.rooms === 'object' && !Array.isArray(j.rooms) ? j.rooms : {};
      for (const [roomId, v] of Object.entries(rooms)) {
        const c = parseStoredCharacter(v);
        if (c) this.rooms.set(roomId, c);
      }
      const rosters = j.rosters && typeof j.rosters === 'object' && !Array.isArray(j.rosters) ? j.rosters : {};
      for (const [roomId, v] of Object.entries(rosters)) {
        const r = parseRoster(v);
        if (r) this.rosters.set(roomId, r);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('names.json ilegível ({0}); começando do zero.', [errMsg(err)]));
    }
  }

  /** Nome de `key`: o persistido, se não colidir com `used`; senão um novo do pool. */
  assign(key: string, used: ReadonlySet<string>): PersonName {
    const stored = this.names.get(key);
    if (stored && !used.has(stored.name)) {
      stored.at = this.now();
      this.scheduleFlush();
      return { name: stored.name, look: stored.look };
    }
    const person = pickName(key, used);
    this.remember(key, person);
    return person;
  }

  /** Associa `person` a mais uma chave (ex.: a sessão nova depois de um /clear). */
  remember(key: string, person: PersonName): void {
    this.names.set(key, { name: person.name, look: person.look, at: this.now() });
    this.scheduleFlush();
  }

  get(key: string): PersonName | undefined {
    const s = this.names.get(key);
    return s ? { name: s.name, look: s.look } : undefined;
  }

  // ---------------------------------------------------------------- personagem de cada sala (projeto)

  character(roomId: string): StoredCharacter | undefined {
    const c = this.rooms.get(roomId);
    return c ? copyCharacter(c) : undefined;
  }

  /** A sessão `sessionId` passa a usar o personagem da sala: vira a dona e renova a expiração. */
  claimCharacter(roomId: string, sessionId: string): void {
    const c = this.rooms.get(roomId);
    if (!c) return;
    c.at = this.now();
    c.owner = sessionId;
    this.scheduleFlush();
  }

  setCharacter(roomId: string, c: Omit<StoredCharacter, 'at'>): void {
    this.rooms.set(roomId, copyCharacter({ ...c, at: this.now() }));
    this.scheduleFlush();
  }

  clearCharacter(roomId: string): void {
    if (this.rooms.delete(roomId)) this.scheduleFlush();
  }

  /** Nomes reservados às salas (nome -> sala), sem a `exceptRoom`: o personagem escolhido e os nomes fixos do projeto. */
  reservedNames(exceptRoom?: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const [roomId, c] of this.rooms) if (roomId !== exceptRoom) out.set(c.name, roomId);
    for (const [roomId, r] of this.rosters) if (roomId !== exceptRoom) for (const p of r.people) out.set(p.name, roomId);
    return out;
  }

  // ---------------------------------------------------------------- nomes fixos de cada projeto do Maestri

  /** Quem ocupa a posição `slot` do projeto, se já foi dada. */
  rosterPerson(roomId: string, slot: number): PersonName | undefined {
    const p = this.rosters.get(roomId)?.people[slot];
    return p ? { ...p } : undefined;
  }

  /** Posição de `name` no projeto (-1 se não é dele). */
  rosterSlot(roomId: string, name: string): number {
    const people = this.rosters.get(roomId)?.people ?? [];
    return people.findIndex((p) => nameKey(p.name) === nameKey(name));
  }

  /**
   * Nome da posição `slot` do projeto. Se ainda não existe, sorteia (de modo determinístico) um nome que nenhum
   * outro projeto, personagem de sala ou agente em `taken` use, e grava para sempre.
   */
  rosterSlotName(roomId: string, slot: number, taken: ReadonlySet<string>): PersonName {
    let r = this.rosters.get(roomId);
    if (!r) {
      r = { people: [], at: this.now() };
      this.rosters.set(roomId, r);
    }
    r.at = this.now();
    // O chefe do projeto (posição 0) é sempre homem. Lista gravada antes dessa regra, com chefe mulher: troca uma vez.
    if (r.people[0] && r.people[0].look !== 'm') r.people[0] = this.pickRosterName(roomId, 0, taken, r.people, 'm');
    while (r.people.length <= slot) r.people.push(this.pickRosterName(roomId, r.people.length, taken, r.people, r.people.length === 0 ? 'm' : undefined));
    this.scheduleFlush();
    return { ...r.people[slot] };
  }

  /** Nome da posição `index` do projeto: livre entre os agentes (`taken`), os reservados às salas e a lista do projeto. */
  private pickRosterName(roomId: string, index: number, taken: ReadonlySet<string>, people: readonly PersonName[], look?: PersonName['look']): PersonName {
    const avoid = new NameSet();
    for (const n of taken) avoid.add(n);
    for (const n of this.reservedNames(roomId).keys()) avoid.add(n);
    for (const p of people) avoid.add(p.name);
    return pickName(`${roomId}#${index}`, avoid, look);
  }

  private scheduleFlush(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 2_000);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const now = this.now();
    const fresh = <T extends { at: number }>(m: Map<string, T>): [string, T][] =>
      [...m]
        .filter(([, v]) => now - v.at < MAX_AGE_MS)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_ENTRIES);
    const kept = fresh(this.names);
    const rooms = fresh(this.rooms);
    const rosters = fresh(this.rosters);
    this.names = new Map(kept);
    this.rooms = new Map(rooms);
    this.rosters = new Map(rosters);
    const data: NamesFile = { version: 1, names: Object.fromEntries(kept) };
    if (rooms.length) data.rooms = Object.fromEntries(rooms);
    if (rosters.length) data.rosters = Object.fromEntries(rosters);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(data));
      renameSync(tmp, this.file);
      log.clearOnce('names-write');
    } catch (err) {
      log.warnOnce('names-write', tr('Não foi possível gravar {0} ({1}); os nomes valem só nesta execução.', [this.file, errMsg(err)]));
    }
  }
}
