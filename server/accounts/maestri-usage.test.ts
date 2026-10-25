import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { MaestriUsageSource, parseAntigravityUsage } from './maestri-usage';
import { AccountsService } from './service';

setQuiet(true);

/** Formato do .status.json do Maestri (uso real, sem dados pessoais). */
const antigravity = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  id: 'antigravity',
  lastSuccessAt: '2026-10-25T00:01:48Z',
  state: 'ready',
  name: 'Antigravity',
  meters: [
    {
      id: 'Gemini Models',
      windows: [
        { durationSeconds: 604800, id: 'gemini-weekly', resetsAt: '2026-10-31T21:14:27Z', usedPercent: 0.8 },
        { durationSeconds: 18000, id: 'gemini-5h', resetsAt: '2026-10-25T02:14:27Z', usedPercent: 2.8 },
      ],
    },
    { id: 'Claude and GPT models', windows: [{ durationSeconds: 18000, id: '3p-5h', usedPercent: 99 }] },
  ],
  ...over,
});

describe('parseAntigravityUsage', () => {
  it('lê as janelas de 5 h e da semana do primeiro medidor, com o horário da última medição', () => {
    const u = parseAntigravityUsage(antigravity(), 1)!;
    expect(u).toMatchObject({ source: 'maestri', fetchedAt: Date.parse('2026-10-25T00:01:48Z') });
    expect(u.fiveHour).toEqual({ utilization: 2.8, resetsAt: Date.parse('2026-10-25T02:14:27Z') });
    expect(u.sevenDay).toEqual({ utilization: 0.8, resetsAt: Date.parse('2026-10-31T21:14:27Z') });
  });

  it('o outro grupo de modelos não entra (o 99% dele não aparece)', () => {
    expect(parseAntigravityUsage(antigravity(), 1)!.fiveHour!.utilization).toBe(2.8);
  });

  it('medição que não está pronta, sem janelas ou sem a data usa o que dá', () => {
    expect(parseAntigravityUsage(antigravity({ state: 'error' }), 1)).toBeUndefined();
    expect(parseAntigravityUsage(antigravity({ meters: [] }), 1)).toBeUndefined();
    expect(parseAntigravityUsage(antigravity({ meters: [{ windows: [{ id: 'x' }] }] }), 1)).toBeUndefined();
    expect(parseAntigravityUsage(antigravity({ lastSuccessAt: undefined }), 777)!.fetchedAt).toBe(777);
  });

  it('percentual fora de 0 a 100 é limitado', () => {
    const u = parseAntigravityUsage(antigravity({ meters: [{ windows: [{ durationSeconds: 18000, usedPercent: 140 }] }] }), 1)!;
    expect(u.fiveHour!.utilization).toBe(100);
  });
});

describe('MaestriUsageSource', () => {
  let tmp: ReturnType<typeof tempDir>;
  let file: string;
  let clock = Date.parse('2026-10-25T00:05:00Z');
  const make = (env: NodeJS.ProcessEnv = {}) => {
    const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {}, now: () => clock });
    const source = new MaestriUsageSource({ accounts, file, env, now: () => clock });
    return { accounts, source };
  };
  const write = (providers: unknown[]) => writeFileSync(file, JSON.stringify({ providers, updatedAt: '2026-10-25T00:03:00Z' }));
  const list = (a: AccountsService) => a.list(new Map()).filter((x) => x.provider === 'antigravity');

  beforeEach(() => {
    tmp = tempDir();
    file = join(tmp.dir, 'usage', 'providers', '.status.json');
    mkdirSync(join(tmp.dir, 'usage', 'providers'), { recursive: true });
    clock = Date.parse('2026-10-25T00:05:00Z');
  });
  afterEach(() => tmp.cleanup());

  it('registra o cartão do Antigravity com os números do Maestri', () => {
    write([antigravity()]);
    const { accounts, source } = make();
    source.poll();
    const [acc] = list(accounts);
    expect(acc).toMatchObject({ id: 'antigravity', provider: 'antigravity', name: 'Antigravity', short: 'G', usageStatus: 'ok' });
    expect(acc.usage).toMatchObject({ source: 'maestri', fiveHour: { utilization: 2.8 }, sevenDay: { utilization: 0.8 } });
  });

  it('nome, plano, letra e cor vêm de HABBLAUD_ACCOUNTS (item com provider antigravity)', () => {
    write([antigravity()]);
    const env = { HABBLAUD_ACCOUNTS: JSON.stringify([{ id: '.claude', name: 'Claude' }, { provider: 'antigravity', name: 'AGY', plan: 'Pro', short: 'AG', color: '#112233' }]) };
    const { accounts, source } = make(env);
    source.poll();
    expect(list(accounts)[0]).toMatchObject({ name: 'AGY', plan: 'Pro', short: 'AG', color: '#112233' });
  });

  it('sem o arquivo do Maestri não há cartão', () => {
    const { accounts, source } = make();
    source.poll();
    expect(list(accounts)).toHaveLength(0);
  });

  it('o cartão some quando o provedor sai do arquivo e volta quando reaparece', () => {
    write([antigravity()]);
    const { accounts, source } = make();
    source.poll();
    expect(list(accounts)).toHaveLength(1);
    write([antigravity({ enabled: false })]);
    source.poll();
    expect(list(accounts)).toHaveLength(0);
    write([antigravity()]);
    source.poll();
    expect(list(accounts)).toHaveLength(1);
  });

  it('medição com erro mantém o cartão, mas sem números', () => {
    write([antigravity({ state: 'error' })]);
    const { accounts, source } = make();
    source.poll();
    const [acc] = list(accounts);
    expect(acc.usage).toBeUndefined();
    expect(acc.usageStatus).toBe('disabled');
  });

  it('com o Maestri fechado os números envelhecem e o cartão fica desatualizado', () => {
    write([antigravity()]);
    const { accounts, source } = make();
    source.poll();
    expect(list(accounts)[0].usageStatus).toBe('ok');
    clock += 31 * 60_000;
    expect(list(accounts)[0].usageStatus).toBe('stale');
  });

  it('arquivo ilegível não derruba nada', () => {
    writeFileSync(file, '{ quebrado');
    const { accounts, source } = make();
    expect(() => source.poll()).not.toThrow();
    expect(list(accounts)).toHaveLength(0);
    rmSync(file);
  });
});
