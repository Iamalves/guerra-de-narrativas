import { test } from 'node:test';
import assert from 'node:assert/strict';

/* economia importa pagamentos, que importa o banco (exige DATABASE_URL; a conexão só abre na primeira consulta) */
process.env.DATABASE_URL ||= 'postgres://x:x@127.0.0.1:1/x';
const { confereEconomia, aplicaDireitos, direitosDe, revogaDados, usaTabela, CREDITO_INICIAL, CREDITO_POR_HORA } = await import('./economia.ts');

usaTabela({
  iniciais: ['militante', 'patriota'],
  exclusivos: { br: ['bolsomito', 'eneaspres', 'flaviohip'], pt: ['lularobo', 'dilmapoderosa', 'erika'] },
  lados: { pt: ['militante', 'dilma', 'marx'], br: ['patriota', 'olavo'] },
  precos: { dilma: 500, marx: 1200, olavo: 800 },
});
const semCompras = direitosDe([]);
const guardado = (dados: unknown, horasAtras = 0, ganho = 0) =>
  ({ dados, janela_inicio: new Date(Date.now() - horasAtras * 3600000), ganho_janela: ganho });

test('herói exclusivo sem compra sai do progresso', () => {
  const r = confereEconomia({ fundo: 0, donos: { bolsomito: 1, militante: 1 } }, null, 0, semCompras);
  assert.equal(r.corrigido, true);
  assert.deepEqual(r.dados.donos, { militante: 1 });
});

test('herói exclusivo comprado fica (e volta se o jogo não mandar)', () => {
  const d = { fundo: 0, donos: {} as Record<string, unknown> };
  aplicaDireitos(d, direitosDe(['boas_dir']));
  assert.equal(d.donos.bolsomito, 1);
});

test('pacote completo libera o lado inteiro, com os exclusivos', () => {
  const d = { fundo: 0, donos: {} as Record<string, unknown> };
  aplicaDireitos(d, direitosDe(['completo_esq']));
  for (const k of ['militante', 'dilma', 'marx', 'lularobo', 'dilmapoderosa', 'erika']) assert.equal(d.donos[k], 1, k);
});

test('F$ além do crédito é cortado', () => {
  const r = confereEconomia({ fundo: 999999, donos: {} }, guardado({ fundo: 1000, donos: {} }, 0, 0), 0, semCompras);
  assert.equal(r.corrigido, true);
  assert.equal(r.dados.fundo, 1000);
});

test('primeira gravação tem o crédito inicial', () => {
  const ok = confereEconomia({ fundo: CREDITO_INICIAL, donos: {} }, null, 0, semCompras);
  assert.equal(ok.corrigido, false);
  const demais = confereEconomia({ fundo: CREDITO_INICIAL + 1, donos: {} }, null, 0, semCompras);
  assert.equal(demais.dados.fundo, CREDITO_INICIAL);
});

test('ganho jogando dentro do crédito do tempo passa', () => {
  const r = confereEconomia({ fundo: 1000 + CREDITO_POR_HORA, donos: {} }, guardado({ fundo: 1000, donos: {} }, 1, 0), 0, semCompras);
  assert.equal(r.corrigido, false);
  assert.equal(r.dados.fundo, 1000 + CREDITO_POR_HORA);
});

test('F$ comprado e entregue no mesmo envio não conta como ganho', () => {
  const r = confereEconomia({ fundo: 1000 + 13500, donos: {} }, guardado({ fundo: 1000, donos: {} }, 0, 0), 13500, semCompras);
  assert.equal(r.corrigido, false);
});

test('personagem novo sem F$ para pagar sai', () => {
  const r = confereEconomia({ fundo: 0, donos: { marx: 1 } }, guardado({ fundo: 0, donos: {} }, 0, 0), 0, semCompras);
  assert.equal(r.corrigido, true);
  assert.equal(r.dados.donos && (r.dados.donos as Record<string, unknown>).marx, undefined);
});

test('personagem comprado com F$ que o jogador tinha passa', () => {
  const r = confereEconomia({ fundo: 300, donos: { marx: 1 } }, guardado({ fundo: 1500, donos: {} }, 0, 0), 0, semCompras);
  assert.equal(r.corrigido, false);
  assert.equal((r.dados.donos as Record<string, unknown>).marx, 1);
});

test('pacote completo: personagens dados de graça ficam anotados', () => {
  const r = confereEconomia({ fundo: 0, donos: { dilma: 1, marx: 1 } }, guardado({ fundo: 0, donos: {} }), 0, direitosDe(['completo_esq']));
  /* o servidor completa o resto do lado (corrigido), e anota só os que vieram agora sem custo */
  assert.equal(r.dados.fundo, 0);
  assert.deepEqual(r.concedidos, { pt: ['dilma', 'marx'] });
});

test('estorno tira o F$ entregue, os personagens dados e os exclusivos', () => {
  const d: Record<string, unknown> = { fundo: 20000, donos: { militante: 1, dilma: 1, marx: 1, lularobo: 1, olavo: 1 } };
  revogaDados(d, 13500, ['dilma', 'marx'], semCompras);
  assert.equal(d.fundo, 6500);
  assert.deepEqual(d.donos, { militante: 1, olavo: 1 });
});

test('estorno não deixa F$ negativo', () => {
  const d: Record<string, unknown> = { fundo: 100, donos: {} };
  revogaDados(d, 13500, [], semCompras);
  assert.equal(d.fundo, 0);
});
