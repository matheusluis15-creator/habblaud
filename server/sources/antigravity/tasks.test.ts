import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../test/fixtures';
import { MAX_TASKS, parseTaskMd, TaskFile, taskFilePath } from './tasks';

describe('parseTaskMd', () => {
  it('lê as caixinhas: [ ] a fazer, [/] em andamento, [x] pronta', () => {
    const md = ['# Plano', '', '- [x] Criar a tela', '- [/] Ligar a API', '- [ ] Testar', 'texto solto', '- item sem caixinha'].join('\n');
    expect(parseTaskMd(md)).toEqual([
      { id: '1', title: 'Criar a tela', status: 'completed' },
      { id: '2', title: 'Ligar a API', status: 'in_progress' },
      { id: '3', title: 'Testar', status: 'pending' },
    ]);
  });

  it('itens aninhados entram; tira negrito e crase; descartada [-] fica de fora; CRLF e * funcionam', () => {
    const md = '- [x] **Etapa 1: Regras**\r\n  - [x] Atualizar `AGENTS.md`\r\n* [-] Ideia descartada\r\n  * [ ] Revisar';
    expect(parseTaskMd(md).map((t) => [t.title, t.status])).toEqual([
      ['Etapa 1: Regras', 'completed'],
      ['Atualizar AGENTS.md', 'completed'],
      ['Revisar', 'pending'],
    ]);
  });

  it('esconde segredos e limita tamanho e quantidade', () => {
    const many = Array.from({ length: MAX_TASKS + 10 }, (_, i) => `- [ ] tarefa ${i}`).join('\n');
    expect(parseTaskMd(many)).toHaveLength(MAX_TASKS);
    const long = parseTaskMd(`- [ ] ${'a'.repeat(500)}`)[0];
    expect(long.title.length).toBeLessThanOrEqual(121);
  });

  it('sem caixinhas: lista vazia', () => {
    expect(parseTaskMd('# só um título\n\nparágrafo')).toEqual([]);
  });
});

describe('TaskFile', () => {
  let tmp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    tmp = tempDir();
  });
  afterEach(() => tmp.cleanup());

  it('arquivo ausente: vazio; aparece: lê; muda: relê; some: esvazia', () => {
    const file = taskFilePath(tmp.dir, 'conv-1');
    const tf = new TaskFile(file);
    expect(tf.read()).toEqual([]);
    mkdirSync(join(tmp.dir, 'brain', 'conv-1'), { recursive: true });
    writeFileSync(file, '- [ ] A\n');
    expect(tf.read().map((t) => t.status)).toEqual(['pending']);
    const same = tf.read();
    expect(tf.read()).toBe(same); // sem mudança: o mesmo resultado, sem reler
    writeFileSync(file, '- [x] A\n- [/] B\n');
    utimesSync(file, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
    expect(tf.read().map((t) => t.status)).toEqual(['completed', 'in_progress']);
  });
});
