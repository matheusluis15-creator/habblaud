import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiContext } from './context';

const state = { local: true };
vi.mock('../net/access', () => ({ access: () => ({ local: state.local }) }));

const { canDismissAgent, canDismissRoom, dismissRequest } = await import('./dismiss');

const ctx = (over: { mock?: boolean; replaying?: boolean; terminal?: boolean } = {}) =>
  ({ store: { mock: over.mock ?? false, replaying: over.replaying ?? false, snapshot: { meta: { terminal: over.terminal ?? true } } } }) as unknown as UiContext;
const MAIN = { id: '.claude:1', kind: 'main', status: 'idle' } as const;

beforeEach(() => {
  state.local = true;
});

describe('canDismissAgent', () => {
  it('só o principal real, ao vivo, que não está saindo', () => {
    expect(canDismissAgent(ctx(), MAIN, true)).toBe(true);
    expect(canDismissAgent(ctx(), MAIN, false)).toBe(false);
    expect(canDismissAgent(ctx(), { ...MAIN, kind: 'sub' }, true)).toBe(false);
    expect(canDismissAgent(ctx(), { ...MAIN, status: 'offline' }, true)).toBe(false);
    expect(canDismissAgent(ctx(), { ...MAIN, id: 'demo:x-1' }, true)).toBe(false);
  });

  it('exige o acesso local com a trava do terminal, e nada de mock ou replay', () => {
    expect(canDismissAgent(ctx({ terminal: false }), MAIN, true)).toBe(false);
    expect(canDismissAgent(ctx({ mock: true }), MAIN, true)).toBe(false);
    expect(canDismissAgent(ctx({ replaying: true }), MAIN, true)).toBe(false);
    state.local = false;
    expect(canDismissAgent(ctx(), MAIN, true)).toBe(false);
  });
});

describe('canDismissRoom', () => {
  it('precisa de algum principal ainda na sala', () => {
    expect(canDismissRoom(ctx(), '/p/a', [MAIN])).toBe(true);
    expect(canDismissRoom(ctx(), '/p/a', [])).toBe(false);
    expect(canDismissRoom(ctx(), '/p/a', [{ ...MAIN, kind: 'sub' }, { ...MAIN, status: 'offline' }])).toBe(false);
    state.local = false;
    expect(canDismissRoom(ctx(), '/p/a', [MAIN])).toBe(false);
  });
});

describe('dismissRequest', () => {
  it('manda o POST e devolve a mensagem de erro do servidor', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      calls.push([url, JSON.parse(init.body)]);
      return calls.length === 1 ? { ok: true } : { ok: false, status: 404, json: async () => ({ error: 'nada para dispensar' }) };
    });
    expect(await dismissRequest({ agentId: 'a' })).toBeUndefined();
    expect(await dismissRequest({ roomId: '/p/a' })).toBe('nada para dispensar');
    expect(calls).toEqual([
      ['/api/dismiss', { agentId: 'a' }],
      ['/api/dismiss', { roomId: '/p/a' }],
    ]);
    vi.unstubAllGlobals();
  });
});
