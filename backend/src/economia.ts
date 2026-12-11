/* Contra trapaça no progresso: a mesma regra de backend-php/api/lib/economia.php. O jogo roda no navegador, então quem
   souber mexer nos dados consegue mudar o próprio progresso. O servidor não confia nele cegamente:
   1) heróis exclusivos (só com dinheiro): só ficam na conta que comprou o pacote; os comprados sempre voltam;
   2) "Pacote Completo": libera o lado inteiro para quem comprou;
   3) F$: o ganho jogando tem um teto por tempo (crédito que se renova com o tempo), e cada personagem novo liberado
      precisa ter custado o preço dele em F$ (tabela precos.json, tirada do motor do jogo).
   O que passar disso é corrigido (não recusado), e o jogo recebe a versão corrigida. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { PACOTES_HEROIS, heroisDe, todosDe } from './pagamentos.ts';

export const CREDITO_POR_HORA = 15000; // F$ que dá para ganhar jogando por hora (bem acima do que um jogador consegue)
export const CREDITO_MAXIMO = 45000;   // acumula no máximo 3 horas (quem joga sem internet e sincroniza depois)
export const CREDITO_INICIAL = 20000;  // primeira gravação da conta (pode trazer o progresso de quem jogava sem conta)
const PRECO_DESCONHECIDO = 250;        // personagem fora da tabela: pelo menos o menor preço da loja

export interface TabelaPrecos {
  iniciais: string[];
  exclusivos: Record<string, string[]>;
  lados: Record<string, string[]>;
  precos: Record<string, number>;
}

/* a tabela é gerada por ferramentas/gera-precos.mjs e fica junto do backend PHP (PRECOS_JSON troca o caminho) */
let tabela: TabelaPrecos | null = null;
export function tabelaPrecos(): TabelaPrecos {
  if (tabela) return tabela;
  const arquivo = process.env.PRECOS_JSON || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend-php', 'api', 'precos.json');
  try {
    const t = JSON.parse(readFileSync(arquivo, 'utf8'));
    tabela = { iniciais: t.iniciais ?? [], exclusivos: t.exclusivos ?? {}, lados: t.lados ?? {}, precos: t.precos ?? {} };
  } catch (e) {
    console.error(`Tabela de preços ${arquivo} não foi lida: o teto de F$ continua valendo, mas os preços ficam no mínimo.`, e);
    tabela = { iniciais: [], exclusivos: {}, lados: {}, precos: {} };
  }
  return tabela;
}
/** troca a tabela (para os testes) */
export function usaTabela(t: TabelaPrecos | null) { tabela = t; }

/** exclusivo: os da tabela e, mesmo sem a tabela, todos os heróis vendidos nos pacotes de heróis */
function ehExclusivo(k: string): boolean {
  for (const ks of Object.values(tabelaPrecos().exclusivos)) if (ks.includes(k)) return true;
  return Object.values(PACOTES_HEROIS).some(p => (p.herois as readonly string[]).includes(k));
}

export interface Direitos { herois: Set<string>; lados: Set<string> }

/** o que a conta comprou com dinheiro: heróis exclusivos e lados completos */
export async function direitos(db: pg.Pool | pg.PoolClient, jogadorId: string): Promise<Direitos> {
  const r = await db.query<{ pacote: string }>("SELECT DISTINCT pacote FROM compras WHERE jogador_id = $1 AND status = 'aprovada'", [jogadorId]);
  return direitosDe(r.rows.map(x => x.pacote));
}
export function direitosDe(pacotes: string[]): Direitos {
  const herois = new Set<string>(), lados = new Set<string>();
  for (const p of pacotes) {
    for (const k of heroisDe(p)) herois.add(k);
    const l = todosDe(p);
    if (l) lados.add(l);
  }
  for (const l of lados) for (const k of tabelaPrecos().exclusivos[l] ?? []) herois.add(k);
  return { herois, lados };
}

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** heróis comprados sempre presentes, e exclusivos não comprados fora (usado ao gravar e ao ler). true = mudou */
export function aplicaDireitos(dados: Record<string, unknown>, dir: Direitos): boolean {
  let mudou = false;
  if (!obj(dados.donos)) { dados.donos = {}; mudou = true; }
  const donos = dados.donos as Record<string, unknown>;
  for (const k of Object.keys(donos)) if (ehExclusivo(k) && !dir.herois.has(k)) { delete donos[k]; mudou = true; }
  for (const k of dir.herois) if (!Object.hasOwn(donos, k)) { donos[k] = 1; mudou = true; }
  for (const l of dir.lados) for (const k of tabelaPrecos().lados[l] ?? []) if (!Object.hasOwn(donos, k)) { donos[k] = 1; mudou = true; }
  return mudou;
}

export interface Guardado { dados: unknown; janela_inicio: Date | null; ganho_janela: number }
/** concedidos: personagens que entraram agora de graça pelo "Pacote Completo" (lado → personagens); ficam anotados na
    compra, para sair se ela for estornada */
export interface Conferido { dados: Record<string, unknown>; corrigido: boolean; credito: number; horaCredito: Date; concedidos: Record<string, string[]> }

/** confere o progresso novo contra o guardado. entregueFs: F$ das compras entregues neste mesmo envio */
export function confereEconomia(novo: Record<string, unknown>, guardado: Guardado | null, entregueFs: number, dir: Direitos, agora = new Date()): Conferido {
  let corrigido = aplicaDireitos(novo, dir);
  const tab = tabelaPrecos();
  const antigo = guardado && obj(guardado.dados) ? guardado.dados : null;
  const fundoAntigo = antigo && typeof antigo.fundo === 'number' && Number.isFinite(antigo.fundo) ? antigo.fundo : 0;
  const donosAntigos = antigo && obj(antigo.donos) ? antigo.donos : {};

  /* crédito de ganho: renova com o tempo desde a última gravação */
  let credito: number;
  if (guardado && guardado.janela_inicio) {
    const horas = Math.max(0, agora.getTime() - guardado.janela_inicio.getTime()) / 3600000;
    credito = Math.floor(Math.min(CREDITO_MAXIMO, guardado.ganho_janela + horas * CREDITO_POR_HORA));
  } else credito = guardado ? CREDITO_POR_HORA : CREDITO_INICIAL;

  /* personagens novos que precisam ter custado F$ (não contam iniciais, exclusivos, nem os do lado completo comprado) */
  const donos = novo.donos as Record<string, unknown>;
  const novos = new Map<string, number>(), concedidos: Record<string, string[]> = {};
  for (const k of Object.keys(donos)) {
    if (Object.hasOwn(donosAntigos, k) || tab.iniciais.includes(k) || ehExclusivo(k)) continue;
    const doLadoCompleto = [...dir.lados].find(l => (tab.lados[l] ?? []).includes(k));
    if (doLadoCompleto === undefined) novos.set(k, Math.trunc(tab.precos[k] ?? PRECO_DESCONHECIDO));
    else (concedidos[doLadoCompleto] ??= []).push(k);
  }
  let fundoNovo = novo.fundo as number;
  const soma = () => [...novos.values()].reduce((a, b) => a + b, 0);
  /* ganho jogando = o que apareceu além do que já havia, do que foi comprado com dinheiro e do que foi gasto na loja */
  let ganho = fundoNovo + soma() - fundoAntigo - entregueFs;
  if (ganho > credito) {
    let excesso = ganho - credito;
    const tira = Math.min(fundoNovo, Math.ceil(excesso));
    fundoNovo -= tira; excesso -= tira;
    /* ainda sobrou: os personagens liberados sem F$ suficiente saem (os mais caros primeiro) */
    for (const [k, preco] of [...novos].sort((a, b) => b[1] - a[1])) {
      if (excesso <= 0) break;
      delete donos[k]; novos.delete(k); excesso -= preco;
    }
    novo.fundo = fundoNovo;
    ganho = fundoNovo + soma() - fundoAntigo - entregueFs;
    corrigido = true;
    console.warn('Progresso corrigido (ganho acima do possível)');
  }
  return { dados: novo, corrigido, credito: Math.max(0, credito - Math.max(0, ganho)), horaCredito: agora, concedidos };
}

/** anota na compra do "Pacote Completo" de cada lado os personagens que ela deu de graça (para o estorno) */
export async function anotaConcedidos(c: pg.PoolClient, jogadorId: string, concedidos: Record<string, string[]>): Promise<void> {
  for (const [lado, ks] of Object.entries(concedidos)) {
    const pacotes = Object.keys(PACOTES_HEROIS).filter(k => todosDe(k) === lado);
    if (!pacotes.length || !ks.length) continue;
    const r = (await c.query<{ id: string; concedidos: string[] | null }>(
      `SELECT id, concedidos FROM compras WHERE jogador_id = $1 AND status = 'aprovada' AND pacote = ANY($2::text[])
       ORDER BY aprovada_em LIMIT 1 FOR UPDATE`, [jogadorId, pacotes])).rows[0];
    if (!r) continue;
    await c.query('UPDATE compras SET concedidos = $2 WHERE id = $1', [r.id, JSON.stringify([...new Set([...(r.concedidos ?? []), ...ks])])]);
  }
}

/** tira do progresso o que uma compra estornada entregou: o F$ (se já foi entregue) e os personagens que ela deu de graça.
    Os heróis exclusivos saem sozinhos (direitos() só conta compras aprovadas). Zera o crédito de ganho, para o jogo não
    trazer de volta o F$ tirado na próxima gravação. O objeto de dados é alterado no lugar */
export function revogaDados(d: Record<string, unknown>, fsEntregue: number, concedidos: string[], dir: Direitos): void {
  if (fsEntregue > 0) d.fundo = Math.max(0, (typeof d.fundo === 'number' ? d.fundo : 0) - fsEntregue);
  if (obj(d.donos)) for (const k of concedidos) delete d.donos[k];
  aplicaDireitos(d, dir);
}
/** revogaDados no banco, dentro da transação do pagamento (com a linha do jogador já travada) */
export async function revogaCompra(c: pg.PoolClient, compra: { jogador_id: string; fs: number; entregue_em: Date | null; concedidos: string[] | null }): Promise<void> {
  const g = (await c.query<{ dados: unknown }>('SELECT dados FROM progresso WHERE jogador_id = $1 FOR UPDATE', [compra.jogador_id])).rows[0];
  if (!g || !obj(g.dados)) return;
  revogaDados(g.dados, compra.entregue_em ? Number(compra.fs) : 0, compra.concedidos ?? [], await direitos(c, String(compra.jogador_id)));
  await c.query('UPDATE progresso SET dados = $2, atualizado_em = now(), janela_inicio = now(), ganho_janela = 0 WHERE jogador_id = $1',
    [compra.jogador_id, JSON.stringify(g.dados)]);
}
