// Projetos do Maestri (~/.maestri): cada workspace vira uma sala, com o Maestro e os agentes que ele recruta, mesmo que
// rodem em outra pasta ou numa worktree. Só leitura. Sem a pasta do Maestri (ou com um formato que não entendemos), nada
// é agrupado e as salas continuam por pasta.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';
import { pathKey } from './room-aliases';

/** Workspace do Maestri: `root` é a pasta raiz dele (workingDirectory), `name` o nome que a pessoa deu. */
export interface MaestriProject {
  root: string;
  name: string;
}

const PROBE_DIR = /^maestri-usage-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Pasta descartável em que o Maestri roda a CLI só para medir a cota (`maestri-usage-<GUID>`, em %TEMP%). A sessão
 * dura segundos e não é trabalho de ninguém: não vira agente nem sala no escritório.
 */
export function isMaestriProbeDir(cwd: string): boolean {
  return PROBE_DIR.test(pathKey(cwd).split('/').pop() ?? '');
}

const RELOAD_MS = 5_000;
/** Quantos níveis acima da pasta do agente se procura o `.git` de uma worktree. */
const GIT_LOOKUP_DEPTH = 12;

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** `dir` está em `base` ou dentro dela (chaves de `pathKey`). */
function within(dir: string, base: string): boolean {
  return dir === base || dir.startsWith(`${base}/`);
}

export class MaestriWorkspaces {
  private projects: MaestriProject[] = [];
  /** Worktrees criadas pelo próprio Maestri (floors): pasta (pathKey) -> projeto. */
  private floors = new Map<string, MaestriProject>();
  private loadedAt = -Infinity;

  /** `dir` null = desligado (testes e Docker). `now` só para os testes. */
  constructor(
    private readonly dir: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** O projeto a que a pasta `cwd` pertence: dentro da raiz, num floor do Maestri ou numa worktree git do repositório da raiz. */
  resolve(cwd: string): MaestriProject | undefined {
    this.refresh();
    if (!this.projects.length) return undefined;
    const key = pathKey(cwd);
    const direct = this.inside(key);
    if (direct) return direct;
    for (const [floor, project] of this.floors) if (within(key, floor)) return project;
    const main = mainRepoOf(cwd);
    return main ? this.inside(pathKey(main)) : undefined;
  }

  /** Todos os projetos (workspaces) do Maestri: cada um ganha uma sala fixa no escritório. */
  list(): readonly MaestriProject[] {
    this.refresh();
    return this.projects;
  }

  /** O projeto cuja raiz é `path` (para o nome padrão da sala). */
  byRoot(path: string): MaestriProject | undefined {
    this.refresh();
    const key = pathKey(path);
    return this.projects.find((p) => pathKey(p.root) === key);
  }

  /** A raiz mais específica que contém `key`. */
  private inside(key: string): MaestriProject | undefined {
    let best: MaestriProject | undefined;
    let bestLen = -1;
    for (const p of this.projects) {
      const root = pathKey(p.root);
      if (within(key, root) && root.length > bestLen) {
        best = p;
        bestLen = root.length;
      }
    }
    return best;
  }

  private refresh(): void {
    if (!this.dir) return;
    const t = this.now();
    if (t - this.loadedAt < RELOAD_MS) return;
    this.loadedAt = t;
    try {
      this.load(this.dir);
      log.clearOnce('maestri-read');
    } catch (err) {
      this.projects = [];
      this.floors = new Map();
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warnOnce('maestri-read', tr('Não consegui ler os workspaces do Maestri em {0} ({1}); as salas ficam por pasta.', [this.dir, errMsg(err)]));
      }
    }
  }

  private load(dir: string): void {
    const manifest = readJson(join(dir, 'manifest.json')) as { workspaces?: unknown };
    const byId = new Map<string, MaestriProject>();
    const list = Array.isArray(manifest.workspaces) ? manifest.workspaces : [];
    for (const w of list) {
      const entry = (w ?? {}) as Record<string, unknown>;
      const id = str(entry.id);
      const rel = str(entry.path);
      if (!id || !rel) continue;
      try {
        const payload = ((readJson(resolve(dir, rel)) as { payload?: Record<string, unknown> }).payload ?? {}) as Record<string, unknown>;
        const root = str(payload.workingDirectory);
        if (root) byId.set(id, { root, name: str(payload.name) ?? str(entry.name) ?? root });
      } catch {
        // Um workspace ilegível não derruba os outros.
      }
    }
    this.projects = [...byId.values()];
    this.floors = loadFloors(join(dir, 'floors'), byId);
  }
}

function loadFloors(dir: string, byId: ReadonlyMap<string, MaestriProject>): Map<string, MaestriProject> {
  const out = new Map<string, MaestriProject>();
  let workspaces: string[];
  try {
    workspaces = readdirSync(dir);
  } catch {
    return out;
  }
  for (const ws of workspaces) {
    const project = byId.get(ws);
    if (!project) continue;
    let floors: string[];
    try {
      floors = readdirSync(join(dir, ws));
    } catch {
      continue;
    }
    for (const f of floors) {
      try {
        const worktree = str((readJson(join(dir, ws, f, 'floor.json')) as Record<string, unknown>).worktreePath);
        if (worktree) out.set(pathKey(worktree), project);
      } catch {
        // floor.json ausente ou ilegível: ignora.
      }
    }
  }
  return out;
}

/**
 * Se `cwd` está numa worktree git, a pasta do repositório principal: o `.git` da worktree é um arquivo
 * `gitdir: <repo>/.git/worktrees/<nome>`. Pasta comum, repositório normal ou sem acesso: undefined.
 */
export function mainRepoOf(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (let i = 0; i < GIT_LOOKUP_DEPTH; i++) {
    const dotGit = join(dir, '.git');
    try {
      if (statSync(dotGit).isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
        if (!m) return undefined;
        const gitdir = pathKey(resolve(dir, m[1].trim()));
        const at = gitdir.indexOf('/.git/worktrees/');
        return at > 0 ? gitdir.slice(0, at) : undefined;
      }
      return undefined;
    } catch {
      // Sem .git aqui: sobe um nível.
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}
