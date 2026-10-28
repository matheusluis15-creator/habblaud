// PROTÓTIPO DESCARTÁVEL (branch spike-sala-foxgestor): identidade própria de uma sala (paleta e mascote).
// Não faz parte do produto; se for para valer, vira configuração por projeto, com testes e i18n.
import type { RoomTheme } from './api';

export interface RoomIdentity {
  theme: Partial<RoomTheme>;
  pet?: 'fox';
  /** Letreiro neon no lugar do pôster da parede. */
  sign?: 'foxplay';
}

const FOXGESTOR: RoomIdentity = {
  theme: {
    // FoxPlay: roxo neon e ciano (raposa roxa, raios nas orelhas), mesas escuras de "streaming"
    carpet: '#cbb8ea',
    carpet2: '#bda6e2',
    wall: { base: '#efe8fb', trim: '#7c3fd6', pattern: 'plain' },
    accent: '#8f4ff0',
    deskVariant: 'dark',
    chairVariant: 'black',
  },
  pet: 'fox',
  sign: 'foxplay',
};

/** A identidade da sala, ou undefined (sala comum). Por enquanto só o FoxGestor, achado pelo caminho da pasta. */
export function roomIdentity(room: { id: string; path?: string }): RoomIdentity | undefined {
  return /foxgestor/i.test(room.id) || /foxgestor/i.test(room.path ?? '') ? FOXGESTOR : undefined;
}

export function applyIdentity(theme: RoomTheme, room: { id: string; path?: string }): RoomTheme {
  const id = roomIdentity(room);
  return id ? { ...theme, ...id.theme, wall: { ...theme.wall, ...id.theme.wall } } : theme;
}
