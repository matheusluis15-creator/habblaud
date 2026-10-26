import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { isMaestriProbeDir, MaestriWorkspaces } from './maestri';
import { pickName } from '../../shared/names';
import { NameStore } from './names';
import { Office } from './office';

setQuiet(true);

const fwd = (p: string) => p.replace(/\\/g, '/');

function writeJson(file: string, data: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
}

describe('Maestri: projetos', () => {
  let tmp: ReturnType<typeof tempDir>;
  let maestriDir: string;
  let cernon: string;
  let habblaud: string;

  beforeEach(() => {
    tmp = tempDir();
    maestriDir = join(tmp.dir, 'maestri');
    cernon = join(tmp.dir, 'projetos', 'cernon');
    habblaud = join(tmp.dir, 'projetos', 'habblaud');
    mkdirSync(join(cernon, '.git'), { recursive: true });
    mkdirSync(habblaud, { recursive: true });
    const ws = (id: string, name: string, root: string) =>
      writeJson(join(maestriDir, 'workspaces', id, 'workspace.json'), { payload: { id, name, workingDirectory: root }, schemaVersion: 2 });
    ws('w-cernon', 'Cernon', cernon);
    ws('w-hab', 'Arquitetura Habblaud', habblaud);
    writeJson(join(maestriDir, 'manifest.json'), {
      workspaces: [
        { id: 'w-cernon', name: 'Cernon', path: 'workspaces/w-cernon/workspace.json' },
        { id: 'w-hab', name: 'Arquitetura Habblaud', path: 'workspaces/w-hab/workspace.json' },
      ],
    });
  });
  afterEach(() => tmp.cleanup());

  it('a raiz e as pastas dentro dela são do projeto; o resto não', () => {
    const m = new MaestriWorkspaces(maestriDir);
    expect(m.resolve(cernon)?.name).toBe('Cernon');
    expect(m.resolve(join(cernon, 'src', 'x'))?.name).toBe('Cernon');
    expect(m.resolve(join(habblaud, 'app'))?.name).toBe('Arquitetura Habblaud');
    expect(m.resolve(join(tmp.dir, 'projetos', 'cernon-outro'))).toBeUndefined();
    expect(m.resolve(join(tmp.dir, 'projetos', 'telvan'))).toBeUndefined();
  });

  it('ignora maiúsculas e o tipo de barra ao comparar pastas', () => {
    const m = new MaestriWorkspaces(maestriDir);
    expect(m.resolve(cernon.toUpperCase())?.name).toBe('Cernon');
    expect(m.resolve(fwd(cernon) + '/')?.name).toBe('Cernon');
  });

  it('uma worktree git do repositório da raiz é do projeto, mesmo fora dela', () => {
    const wt = join(tmp.dir, 'worktrees', 'cernon', 'emails');
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${fwd(cernon)}/.git/worktrees/emails\n`);
    const m = new MaestriWorkspaces(maestriDir);
    expect(m.resolve(wt)?.name).toBe('Cernon');
    expect(m.resolve(join(wt, 'src'))?.name).toBe('Cernon');
  });

  it('uma pasta com repositório próprio, sem relação com a raiz, não é do projeto', () => {
    const other = join(tmp.dir, 'worktrees', 'outro');
    mkdirSync(join(other, '.git'), { recursive: true });
    expect(new MaestriWorkspaces(maestriDir).resolve(other)).toBeUndefined();
  });

  it('um floor criado pelo Maestri é do workspace dele', () => {
    const floor = join(tmp.dir, 'floors', 'repo--x');
    mkdirSync(floor, { recursive: true });
    writeJson(join(maestriDir, 'floors', 'w-hab', 'f1', 'floor.json'), { workspaceId: 'w-hab', worktreePath: floor });
    expect(new MaestriWorkspaces(maestriDir).resolve(floor)?.name).toBe('Arquitetura Habblaud');
  });

  it('byRoot devolve o projeto pela raiz', () => {
    const m = new MaestriWorkspaces(maestriDir);
    expect(m.byRoot(cernon)?.name).toBe('Cernon');
    expect(m.byRoot(join(cernon, 'src'))).toBeUndefined();
  });

  it('sem a pasta do Maestri, desligado ou com manifest ilegível: nada é agrupado e nada quebra', () => {
    expect(new MaestriWorkspaces(join(tmp.dir, 'nao-existe')).resolve(cernon)).toBeUndefined();
    expect(new MaestriWorkspaces(null).resolve(cernon)).toBeUndefined();
    writeFileSync(join(maestriDir, 'manifest.json'), '{ quebrado');
    expect(new MaestriWorkspaces(maestriDir).resolve(cernon)).toBeUndefined();
  });

  it('um workspace ilegível não derruba os outros', () => {
    writeFileSync(join(maestriDir, 'workspaces', 'w-cernon', 'workspace.json'), 'x');
    const m = new MaestriWorkspaces(maestriDir);
    expect(m.resolve(cernon)).toBeUndefined();
    expect(m.resolve(habblaud)?.name).toBe('Arquitetura Habblaud');
  });

  it('relê os arquivos depois do intervalo (workspace criado com o escritório aberto)', () => {
    let t = 0;
    const m = new MaestriWorkspaces(maestriDir, () => t);
    const telvan = join(tmp.dir, 'projetos', 'telvan');
    expect(m.resolve(telvan)).toBeUndefined();
    writeJson(join(maestriDir, 'workspaces', 'w-tel', 'workspace.json'), { payload: { name: 'Telvan', workingDirectory: telvan } });
    writeJson(join(maestriDir, 'manifest.json'), { workspaces: [{ id: 'w-tel', name: 'Telvan', path: 'workspaces/w-tel/workspace.json' }] });
    expect(m.resolve(telvan)).toBeUndefined(); // ainda dentro do intervalo
    t += 6_000;
    expect(m.resolve(telvan)?.name).toBe('Telvan');
  });

  describe('no escritório', () => {
    let clock = 1_000_000;
    const make = (names = new NameStore(null)) => {
      const office = new Office({
        names,
        maestri: new MaestriWorkspaces(maestriDir),
        version: 't',
        startedAt: clock,
        accounts: () => [],
        sources: () => [],
        accountName: () => undefined,
        now: () => clock,
      });
      return { office, names };
    };
    const arrive = (office: Office, id: string, sessionId: string, cwd: string) =>
      office.addMain({ id, account: 'acc', sessionId, cwd, role: 'Agente principal', startedAt: clock, status: 'working' });

    it('o Maestro e os ajudantes de worktrees diferentes ficam na mesma sala, com o nome do workspace', () => {
      const wt = join(tmp.dir, 'worktrees', 'cernon', 'emails');
      mkdirSync(wt, { recursive: true });
      writeFileSync(join(wt, '.git'), `gitdir: ${fwd(cernon)}/.git/worktrees/emails\n`);
      const { office } = make();
      arrive(office, 'a:maestro', 's-maestro', cernon);
      arrive(office, 'a:zoe', 's-zoe', wt);
      arrive(office, 'a:solto', 's-solto', join(tmp.dir, 'projetos', 'telvan'));
      const maestro = office.get('a:maestro')!;
      expect(office.get('a:zoe')!.roomId).toBe(maestro.roomId);
      expect(office.get('a:solto')!.roomId).not.toBe(maestro.roomId);
      expect(office.roomName(maestro.roomId)).toBe('Cernon');
    });

    it('o chefe tem a posição 0 e os ajudantes entram na ordem de chegada, sem repetir nome', () => {
      const { office, names } = make();
      arrive(office, 'a:h1', 's-h1', join(cernon, 'x')); // ajudante chegando antes do chefe
      arrive(office, 'a:chefe', 's-chefe', cernon);
      arrive(office, 'a:h2', 's-h2', join(cernon, 'y'));
      const room = office.get('a:chefe')!.roomId;
      expect(office.get('a:chefe')!.name).toBe(names.rosterPerson(room, 0)!.name);
      expect(office.get('a:h1')!.name).toBe(names.rosterPerson(room, 1)!.name);
      expect(office.get('a:h2')!.name).toBe(names.rosterPerson(room, 2)!.name);
      expect(new Set(['a:chefe', 'a:h1', 'a:h2'].map((id) => office.get(id)!.name)).size).toBe(3);
    });

    it('quando um ajudante sai, o próximo ocupa a primeira posição livre (o nome se repete)', () => {
      const { office } = make();
      arrive(office, 'a:chefe', 's-chefe', cernon);
      arrive(office, 'a:h1', 's-h1', join(cernon, 'x'));
      arrive(office, 'a:h2', 's-h2', join(cernon, 'y'));
      const first = office.get('a:h1')!.name;
      office.closeMain('a:h1');
      clock += 60_000;
      office.tick();
      arrive(office, 'a:h3', 's-h3', join(cernon, 'z'));
      expect(office.get('a:h3')!.name).toBe(first);
    });

    it('cada projeto tem os seus nomes: nenhum nome aparece em dois projetos', () => {
      const { office } = make();
      arrive(office, 'a:c', 's-c', cernon);
      arrive(office, 'a:h', 's-h', habblaud);
      for (let i = 0; i < 4; i++) {
        arrive(office, `a:c${i}`, `s-c${i}`, join(cernon, `p${i}`));
        arrive(office, `a:h${i}`, `s-h${i}`, join(habblaud, `p${i}`));
      }
      const names = [...office.commit().snapshot.agents.map((a) => a.name)];
      expect(new Set(names).size).toBe(names.length);
    });

    it('depois de reiniciar o escritório, cada um volta com o mesmo nome', () => {
      const file = join(tmp.dir, 'names.json');
      const first = make(new NameStore(file));
      arrive(first.office, 'a:chefe', 's-chefe', cernon);
      arrive(first.office, 'a:h1', 's-h1', join(cernon, 'x'));
      arrive(first.office, 'a:h2', 's-h2', join(cernon, 'y'));
      const before = ['a:chefe', 'a:h1', 'a:h2'].map((id) => first.office.get(id)!.name);
      first.names.flush();

      const names = new NameStore(file);
      names.load();
      const second = make(names);
      // Outros pids e outras sessões, em outra ordem: o chefe continua com a posição 0 e os ajudantes pela chegada.
      arrive(second.office, 'b:chefe', 's-novo-chefe', cernon);
      arrive(second.office, 'b:h1', 's-novo-1', join(cernon, 'x'));
      arrive(second.office, 'b:h2', 's-novo-2', join(cernon, 'y'));
      expect(['b:chefe', 'b:h1', 'b:h2'].map((id) => second.office.get(id)!.name)).toEqual(before);
    });

    it('a mesma sessão retomada (ex.: Assumir aqui) com o processo antigo ainda saindo mantém a posição', () => {
      const { office } = make();
      arrive(office, 'a:chefe', 's-chefe', cernon);
      arrive(office, 'a:h1', 's-h1', join(cernon, 'x'));
      arrive(office, 'a:h2', 's-h2', join(cernon, 'y'));
      const second = office.get('a:h2')!.name;
      office.closeMain('a:h2');
      arrive(office, 'a:h1b', 's-h1b', join(cernon, 'novo')); // outra sessão chega: pega a posição 3, a 2 é de s-h2
      arrive(office, 'a:h2b', 's-h2', join(cernon, 'y')); // s-h2 volta
      expect(office.get('a:h2b')!.name).toBe(second);
    });

    it('sem projeto do Maestri a sala continua sendo a pasta e o nome vem do sorteio', () => {
      const { office, names } = make();
      arrive(office, 'a:solto', 's-solto', join(tmp.dir, 'projetos', 'telvan'));
      expect(office.get('a:solto')!.roomId).toBe(join(tmp.dir, 'projetos', 'telvan'));
      expect(names.reservedNames().size).toBe(0);
    });

    it('a pasta descartável de medir a cota do Maestri não vira agente nem sala', () => {
      const { office } = make();
      const probe = join(tmp.dir, 'maestri-usage-A6F099C2-1337-4ABC-9DEF-0123456789AB');
      arrive(office, 'a:real', 's-real', cernon);
      arrive(office, 'a:sonda', 's-sonda', probe);
      // O resto do ciclo da sessão fantasma não pode quebrar nem aparecer.
      office.setStatus('a:sonda', 'idle');
      office.closeMain('a:sonda');
      office.switchSession('a:sonda', 's-outra');
      const snap = office.commit().snapshot;
      expect(office.get('a:sonda')).toBeUndefined();
      expect(snap.agents.map((a) => a.id)).toEqual(['a:real']);
      // Só as salas fixas dos dois workspaces: a pasta descartável não ganha sala.
      expect(snap.rooms.map((r) => r.name).sort()).toEqual(['Arquitetura Habblaud', 'Cernon']);
    });

    it('cada workspace do Maestri tem sala fixa, mesmo sem nenhum agente', () => {
      const { office } = make();
      const snap = office.commit().snapshot;
      expect(snap.agents).toHaveLength(0);
      expect(snap.rooms.every((r) => r.pinned === true)).toBe(true);
      expect(snap.rooms.map((r) => ({ name: r.name, path: r.path })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: 'Arquitetura Habblaud', path: habblaud },
        { name: 'Cernon', path: cernon },
      ]);
    });

    it('dispensar o agente (encerrar o expediente): a sala do workspace fica de luz apagada; a de fora do Maestri some', () => {
      const { office } = make();
      const solta = join(tmp.dir, 'projetos', 'telvan');
      arrive(office, 'a:chefe', 's-chefe', cernon);
      arrive(office, 'a:solto', 's-solto', solta);
      office.dismiss({ roomId: cernon });
      office.dismiss({ roomId: solta });
      clock += 60_000;
      office.tick();
      const snap = office.commit().snapshot;
      expect(snap.agents).toHaveLength(0);
      expect(snap.rooms.map((r) => r.name).sort()).toEqual(['Arquitetura Habblaud', 'Cernon']);
      expect(snap.rooms.every((r) => r.pinned === true)).toBe(true);
    });

    it('a sala fixa continua quando o último agente sai; sala de fora do Maestri some', () => {
      const { office } = make();
      const solta = join(tmp.dir, 'projetos', 'telvan');
      arrive(office, 'a:chefe', 's-chefe', cernon);
      arrive(office, 'a:solto', 's-solto', solta);
      const comSolta = office.commit().snapshot.rooms;
      expect(comSolta.map((r) => r.name).sort()).toEqual(['Arquitetura Habblaud', 'Cernon', 'telvan']);
      expect(comSolta.find((r) => r.name === 'telvan')!.pinned).toBeUndefined(); // só as dos workspaces são fixas
      office.closeMain('a:chefe');
      office.closeMain('a:solto');
      clock += 60_000;
      office.tick();
      expect(office.commit().snapshot.rooms.map((r) => r.name).sort()).toEqual(['Arquitetura Habblaud', 'Cernon']);
    });

    it('a sala fixa não repete o aviso "Nova sala" quando o agente chega, e o agente senta nela', () => {
      const { office } = make();
      office.commit();
      arrive(office, 'a:chefe', 's-chefe', cernon);
      const r = office.commit();
      expect(r.notices.map((n) => n.text).filter((t) => t.includes('Nova sala'))).toEqual([]);
      expect(office.get('a:chefe')!.roomId).toBe(r.snapshot.rooms.find((x) => x.name === 'Cernon')!.id);
    });

    it('workspace novo no Maestri ganha sala; o que sai some quando vazio', () => {
      let t = 0;
      const maestri = new MaestriWorkspaces(maestriDir, () => t);
      const office = new Office({ names: new NameStore(null), maestri, version: 't', startedAt: clock, accounts: () => [], sources: () => [], accountName: () => undefined, now: () => clock });
      expect(office.commit().snapshot.rooms).toHaveLength(2);
      const telvan = join(tmp.dir, 'projetos', 'telvan');
      writeJson(join(maestriDir, 'workspaces', 'w-tel', 'workspace.json'), { payload: { name: 'Telvan', workingDirectory: telvan } });
      writeJson(join(maestriDir, 'manifest.json'), { workspaces: [{ id: 'w-tel', name: 'Telvan', path: 'workspaces/w-tel/workspace.json' }] });
      t += 6_000;
      office.tick();
      expect(office.commit().snapshot.rooms.map((r) => r.name)).toEqual(['Telvan']);
    });
  });

  it('isMaestriProbeDir reconhece só o formato exato maestri-usage-<GUID>', () => {
    const guid = 'A6F099C2-1337-4ABC-9DEF-0123456789AB';
    expect(isMaestriProbeDir(`C:\\Users\\mathe\\AppData\\Local\\Temp\\maestri-usage-${guid}`)).toBe(true);
    expect(isMaestriProbeDir(`/tmp/maestri-usage-${guid.toLowerCase()}/`)).toBe(true);
    expect(isMaestriProbeDir('D:\\Projetos\\maestri-usage')).toBe(false);
    expect(isMaestriProbeDir(`D:\\Projetos\\meu-maestri-usage-${guid}`)).toBe(false);
    expect(isMaestriProbeDir(`D:\\Projetos\\maestri-usage-${guid}\\sub`)).toBe(false);
    expect(isMaestriProbeDir('D:\\Projetos\\itracon-system')).toBe(false);
  });
});

describe('chefe do projeto: sempre homem', () => {
  const rooms = Array.from({ length: 60 }, (_, i) => `D:\\Projetos\\projeto-${i}`);

  it('pickName com gênero só devolve nomes desse gênero (e o pool todo, sem ele, como sempre)', () => {
    for (let i = 0; i < 200; i++) {
      expect(pickName(`id-${i}`, new Set(), 'm').look).toBe('m');
      expect(pickName(`id-${i}`, new Set(), 'f').look).toBe('f');
    }
    const looks = new Set(Array.from({ length: 200 }, (_, i) => pickName(`id-${i}`, new Set()).look));
    expect(looks).toEqual(new Set(['f', 'm']));
  });

  it('em qualquer projeto o chefe (posição 0) é homem; os ajudantes seguem no sorteio de homem ou mulher', () => {
    const names = new NameStore(null);
    const helperLooks = new Set<string>();
    for (const room of rooms) {
      expect(names.rosterSlotName(room, 0, new Set()).look).toBe('m');
      for (let slot = 1; slot <= 3; slot++) helperLooks.add(names.rosterSlotName(room, slot, new Set()).look);
    }
    expect(helperLooks).toEqual(new Set(['f', 'm']));
  });

  it('começar pelos ajudantes também deixa o chefe homem (a posição 0 nasce primeiro)', () => {
    const names = new NameStore(null);
    for (const room of rooms) {
      names.rosterSlotName(room, 2, new Set());
      expect(names.rosterPerson(room, 0)!.look).toBe('m');
    }
  });

  it('lista gravada antes da regra, com chefe mulher: o chefe é trocado por um homem uma vez e os ajudantes ficam', () => {
    const tmp = tempDir();
    try {
      const file = join(tmp.dir, 'names.json');
      const room = 'D:\\Projetos\\itracon-system';
      writeFileSync(file, JSON.stringify({ version: 1, names: {}, rosters: { [room]: { at: Date.now(), people: [{ name: 'Helena', look: 'f' }, { name: 'Otto', look: 'm' }, { name: 'Isabela', look: 'f' }] } } }));
      const names = new NameStore(file);
      names.load();
      const chefe = names.rosterSlotName(room, 0, new Set());
      expect(chefe.look).toBe('m');
      expect(chefe.name).not.toBe('Helena');
      expect(names.rosterSlotName(room, 0, new Set())).toEqual(chefe); // fica gravado
      expect(names.rosterSlotName(room, 1, new Set()).name).toBe('Otto');
      expect(names.rosterSlotName(room, 2, new Set()).name).toBe('Isabela');
      names.flush();
    } finally {
      tmp.cleanup();
    }
  });
});
