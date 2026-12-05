import db, { emLotes } from "../db.js";
import { semMaster } from "../auth.js";
import { eventosDeAtribuicao, noPeriodo, recebidosEm, passagensEm } from "./movimento.js";
import { semDisparo } from "./marca-disparo.js";
import { naoEncerra } from "./encerra.js";
import { etapaNoInstante, etapasDoComercial } from "./marcos.js";
import { marcosDoPeriodo, marcosDeQuem } from "./conversao.js";

/* Score de performance e recomendação de direcionamento.

   Duas honestidades importantes sobre este arquivo:

   1) NÃO é modelo de linguagem. É estatística do histórico da própria
      imobiliária — média, mediana e percentual. Chamar de "IA" na tela é
      escolha de produto; aqui embaixo é conta, e conta que dá para conferir.

   2) Percentual com pouco histórico MENTE. Um corretor que fechou 2 de 5 leads
      aparece com "40% de conversão" e a recomendação vira ruído. Por isso
      existe AMOSTRA_MINIMA: abaixo dela a resposta é "sem histórico
      suficiente" em vez de um número inventado. É preferível calar a boca a
      empurrar o gestor para a decisão errada com ar de certeza.

   Perfil do lead = TEMPERATURA (quente/morno/frio), decidido com o Ali. */

export const AMOSTRA_MINIMA = 5;   // leads já resolvidos, por temperatura
const PRIORIDADES = ["QUENTE", "MORNO", "FRIO"];

/* "SEM" é o quarto grupo, e é a maioria da base desde 14/08/2026: a
   temperatura só existe quando alguém a colocou — o corretor na ficha ou a IA
   na análise por corretor que o gestor pediu. Antes o lead sem temperatura era
   contado como MORNO, e isso enchia o grupo do meio com centenas de leads que
   ninguém avaliou; a conversão "dos mornos" era, na prática, a conversão da
   base inteira com outro nome. */
const SEM_TEMPERATURA = "SEM";
const GRUPOS = [...PRIORIDADES, SEM_TEMPERATURA];
const grupoDe = (lead) => (lead.priority || SEM_TEMPERATURA).toUpperCase();

// Etapas que encerram o ciclo: o lead virou venda ou virou perda. Só elas
// contam para conversão — lead em andamento ainda não é acerto nem erro.
const VENDIDO = "Venda";
const PERDIDO = "Perdido";
/* "Perdido" pelo TIPO da etapa, não só pelo nome (30/09/2026). Num funil
   próprio a etapa de perda chama "Descartado", "Sem interesse"… e a conta pelo
   nome nunca a achava: todo lead perdido virava "em andamento", e a perda do
   corretor ficava sempre em 0%. `_tipo` é carimbado em `ranking()`, uma
   consulta só para a casa inteira. */
const perdido = (l) => l.stage === PERDIDO || l._tipo === "perdido";
const resolvido = (l) => l.stage === VENDIDO || perdido(l);

export const mediana = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};
/* UMA função de percentual para o CRM inteiro, exportada de propósito.

   A tela de Relatórios tinha a sua e o score tinha a sua: uma arredondava para
   inteiro, a outra guardava uma casa decimal. Resultado, para o mesmo corretor
   no mesmo período: 33% na tabela e 33,3% no score. Números certos, e mesmo
   assim o relatório desmonta na primeira pessoa que conferir.

   Enquanto forem duas funções, elas voltam a divergir na próxima mudança. */
export const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
/* CONVERSÃO = VENDAS DO PERÍODO ÷ LEADS RECEBIDOS NO PERÍODO, com uma casa
   (18/11/2026, regra do Ali: "recebeu 151 leads nesse mês, fez 2 vendas…
   tudo acompanha o período que estamos filtrando"). Era a coorte — leads
   que NASCERAM no período e ainda estão com a pessoa, na etapa chamada
   "Venda" —, e não batia com as colunas Recebidos e Vendas da mesma tabela.
   Sem lead recebido, 0 (não há base). Os dois números são os que a tabela
   mostra; por isso a conta é sempre conferível de cabeça. */
export const taxaConversao = (vendas, recebidos) => (recebidos ? Math.round((vendas / recebidos) * 1000) / 10 : 0);
// Nota 0–100 entre dois limites, com o melhor podendo ser o menor valor.
const nota = (valor, bom, ruim) => {
  if (valor == null) return null;
  const t = (valor - ruim) / (bom - ruim);
  return Math.max(0, Math.min(100, Math.round(t * 100)));
};

/* ===== OS DOIS TEMPOS, E POR QUE ELES SÃO DE PESSOAS DIFERENTES =====

   O CRM tem dois relógios, e eles respondem a perguntas diferentes:

   - 1ª RESPOSTA: quanto o cliente esperou pela PRIMEIRA palavra depois que o
     lead caiu na mão de alguém. Mede a largada.
   - ATENDIMENTO: quanto o cliente espera a CADA pergunta ao longo da conversa.
     Mede o ritmo. A largada pode ser rápida e o resto arrastado.

   O ERRO QUE ESTAVA AQUI: os dois eram medidos por lead, sem olhar QUEM
   respondeu nem QUANDO o lead virou daquela pessoa.

   Na Conecta a atendente faz o primeiro contato e repassa. Então o campo
   `first_resp_at` do lead guarda a hora da mensagem DELA — e era esse número
   que aparecia como "1ª resposta do corretor". O corretor que recebeu o lead
   repassado carregava o tempo de outra pessoa, para o bem e para o mal, e a
   própria agilidade dele não aparecia em lugar nenhum. Um ranking montado
   assim não descreve o trabalho de ninguém.

   Agora as duas contas são POR PESSOA: contam do momento em que o lead ficou
   com ela (`assigned_at`) e só olham as mensagens que ela mesma escreveu. */

/* Espera do cliente a cada pergunta. Com `userId`, conta só as esperas que
   ESSA pessoa fez o cliente esperar — mas a resposta de um colega encerra a
   espera do mesmo jeito, porque do lado do cliente ele foi atendido.

   `desde` (Map lead → instante em que o lead ficou com a pessoa): a espera
   conta a partir do MAIOR entre a pergunta do cliente e a chegada do lead na
   mão dela (28/10/2026, pedido do Fernando). Sem isso, a pergunta feita
   enquanto o lead estava com a atendente entrava inteira na conta do corretor
   que o recebeu horas depois. */
export function temposDeResposta(leadIds, userId = null, desde = null, contar = null) {
  if (!leadIds.length) return [];
  const msgs = emLotes(leadIds, (marcas, lote) => db.prepare(
    `SELECT lead_id,direction,from_user_id,created_at FROM messages WHERE lead_id IN (${marcas}) AND ${semDisparo()} AND ${naoEncerra()} ORDER BY lead_id, created_at`
  ).all(...lote));

  const esperas = [];
  let leadAtual = null, perguntaEm = null;
  for (const m of msgs) {
    if (m.lead_id !== leadAtual) { leadAtual = m.lead_id; perguntaEm = null; }
    if (m.direction === "in") { if (perguntaEm == null) perguntaEm = m.created_at; }
    else if (perguntaEm != null) {
      if ((!userId || m.from_user_id === userId) && (!contar || contar(m.lead_id, m.created_at))) {
        const inicio = Math.max(perguntaEm, (desde && desde.get(m.lead_id)) || 0);
        esperas.push(Math.max(0, m.created_at - inicio) / 60000);
      }
      perguntaEm = null;
    }
  }
  return esperas;
}

/* Tempo até a primeira palavra DESTA pessoa, contado de quando o lead ficou
   com ela.

   Sem `assigned_at` (lead que nunca foi repassado, ou anterior ao carimbo),
   vale a data de entrada — que nesse caso é a mesma coisa. */
export function primeirasRespostas(leads, userId) {
  if (!leads.length) return [];
  const linhas = emLotes(leads.map(l => l.id), (marcas, lote) => db.prepare(
    `SELECT lead_id, MIN(created_at) q FROM messages
     WHERE lead_id IN (${marcas}) AND direction='out' AND from_user_id = ?
     GROUP BY lead_id`).all(...lote, userId));
  const primeira = new Map(linhas.map(l => [l.lead_id, l.q]));

  const esperas = [];
  for (const l of leads) {
    const desde = l.assigned_at || l.created_at;
    const q = primeira.get(l.id);
    // Resposta anterior à entrega não é resposta a esta entrega.
    if (q != null && q >= desde) esperas.push((q - desde) / 60000);
  }
  return esperas;
}

/* ===== OS DOIS TEMPOS DO CORRETOR, PELA ETAPA (07/11/2026, pedido do
   Fernando) =====
   - 1ª RESPOSTA: só o lead que chegou na mão dele numa etapa de ENTRADA do
     funil comercial ("Novo", "Lead", "Atendimento" — as que vêm antes do
     primeiro marco; `etapasDoComercial`). O lead que ele pegou no Inbox ou no
     funil de SDR é trabalho de SDR e conta para o SDR. Conta da chegada à
     primeira mensagem dele depois dela.
   - ATENDIMENTO: a espera a cada pergunta, só nas respostas dele dadas no
     período com o lead num funil comercial (todas as etapas, menos Inbox).
   `atendidos` é quantos dos leads recebidos no período ele escreveu,
   em qualquer etapa. */
export function temposDoCorretor(orgId, userId, recebidos, de, ate, ctx = {}) {
  const etapas = ctx.etapas || (ctx.etapas = etapasDoComercial(orgId));
  const ids = recebidos.map(e => e.lead_id);
  const minhas = db.prepare(`SELECT DISTINCT m.lead_id id FROM messages m JOIN leads l ON l.id = m.lead_id
    WHERE l.org_id = ? AND m.direction = 'out' AND m.from_user_id = ? AND m.created_at BETWEEN ? AND ?`).all(orgId, userId, de, ate).map(r => r.id);
  const todos = [...new Set([...ids, ...minhas])];
  const etapaEm = etapaNoInstante(orgId, todos);
  const primeira = new Map(emLotes(ids, (marcas, lote) => db.prepare(
    `SELECT lead_id, created_at t FROM messages WHERE lead_id IN (${marcas}) AND direction='out' AND from_user_id = ?
     ORDER BY created_at`).all(...lote, userId)).reduce((acc, r) => { (acc.get(r.lead_id) || acc.set(r.lead_id, []).get(r.lead_id)).push(r.t); return acc; }, new Map()));
  const ligou = new Map(emLotes(ids, (marcas, lote) => db.prepare(
    `SELECT lead_id, created_at t FROM ligacoes WHERE lead_id IN (${marcas}) AND user_id = ? AND resultado = 'falou'`).all(...lote, userId))
    .reduce((acc, r) => { (acc.get(r.lead_id) || acc.set(r.lead_id, []).get(r.lead_id)).push(r.t); return acc; }, new Map()));
  const esperas = [];
  let atendidos = 0;
  const naoAtendidos = [];
  for (const e of recebidos) {
    const q = (primeira.get(e.lead_id) || []).find(t => t >= (e.chegou ?? e.quando));
    /* Ligação em que ELE FALOU com o cliente (resultado "falou") também é
       atendimento (25/11/2026, decisão do Ali). Tentativa, caixa postal e
       "não atendeu" não contam. Só entra em Atendidos/Perdidos por
       consequência — a 1ª resposta continua sendo a primeira mensagem. */
    const falou = (ligou.get(e.lead_id) || []).some(t => t >= (e.chegou ?? e.quando));
    if (q != null || falou) atendidos++; else naoAtendidos.push(e.lead_id);
    if (q == null || !etapas.entrada.has(etapaEm(e.lead_id, e.chegou ?? e.quando))) continue;
    esperas.push((q - (e.chegou ?? e.quando)) / 60000);
  }
  // A chegada mais recente de cada lead na mão dele, para a espera começar dali.
  const desde = new Map();
  const chegadas = ctx.eventos ? ctx.eventos.recebidos.filter(e => e.user_id === userId && (e.chegou ?? e.quando) <= ate) : recebidos;
  for (const e of chegadas) desde.set(e.lead_id, Math.max(desde.get(e.lead_id) || 0, e.chegou ?? e.quando));
  const atendimento = temposDeResposta(minhas, userId, desde,
    (lead, t) => t >= de && t <= ate && etapas.comerciais.has(etapaEm(lead, t)));
  return { primeiras: esperas, atendidos, naoAtendidos, atendimento, etapas };
}

/* PERDIDOS POR CONSEQUÊNCIA (25/11/2026, pedido do Ali: "301 leads perdidos
   pela corretora que não receberam atendimento"). Dos leads que a pessoa
   RECEBEU no período, os que ela nunca escreveu nem falou por ligação
   depois de receber — é exatamente Recebidos − Atendidos, a mesma régua dos dois cartões, para os
   três números fecharem na tela. NÃO substitui "Perdidos" (lead que foi para
   a etapa de perda): aquele é negócio que caiu, este é atendimento que não
   aconteceu. `saiu` = quantos desses já não estão com ela (repassados pela
   catraca, pela gestão, por prazo vencido) — o que de fato se perdeu; o resto
   ainda está na mão dela, esperando a primeira mensagem. */
/* Desde 25/11/2026 "recebidos" é só o lead que ESTÁ com a pessoa (a regra do
   Kanban). O lead que passou por ela sem contato e já saiu não está mais nos
   recebidos — mas é justamente o perdido por consequência. Por isso esta
   conta olha as PASSAGENS (todo lead que chegou na mão dela no período). */
export function perdidosPorConsequenciaNoPeriodo(orgId, userId, eventos, de, ate, ctx = {}) {
  if (!eventos || !eventos.passagens) return { total: 0, saiu: 0 };
  const t = temposDoCorretor(orgId, userId, passagensEm(eventos, userId, de, ate), de, ate, { etapas: ctx.etapas });
  return perdidosPorConsequencia(orgId, userId, t.naoAtendidos);
}
export function perdidosPorConsequencia(orgId, userId, naoAtendidos) {
  const ids = [...new Set(naoAtendidos || [])];
  if (!ids.length) return { total: 0, saiu: 0 };
  const comEla = emLotes(ids, (marcas, lote) => db.prepare(
    `SELECT id FROM leads WHERE org_id = ? AND assigned_to = ? AND id IN (${marcas})`).all(orgId, userId, ...lote)).length;
  return { total: ids.length, saiu: ids.length - comEla };
}

/* QUALIFICADOS, AGENDADOS, VISITAS E PROPOSTAS DE UMA PESSOA NO PERÍODO: a
   conta ÚNICA dos marcos (`marcosDoPeriodo`, services/conversao.js) — a
   mesma do funil de conversão e do Painel, para quem estava com o lead
   quando ele chegou à etapa. */
export function marcosDaPessoa(orgId, userId, de, ate, ctx = {}) {
  const todos = marcosDoPeriodo(orgId, {}, de, ate);
  const r = {};
  for (const k of ["qualificado", "agendado", "visita", "proposta"]) r[k] = marcosDeQuem(todos[k], userId);
  const q = r.qualificado, g = r.agendado, v = r.visita, p = r.proposta;
  const pul = (x) => x.filter(y => y.inferido).length;
  return { qualificados: q.length, agendados: g.length, visitas: v.length, propostas: p.length,
    pulados: { qualificados: pul(q), agendados: pul(g), visitas: pul(v), propostas: pul(p) } };
}

// Quantos destes leads esta pessoa de fato respondeu.
// Quando cada lead ficou com quem está com ele — o começo da conta da pessoa.
export const desdeDe = (leads) => new Map(leads.map(l => [l.id, l.assigned_at || l.created_at || 0]));

export const quantosRespondeu = (leads, userId) => primeirasRespostas(leads, userId).length;

/* Números de um atendente no período.

   TUDO AQUI USA A MESMA DEFINIÇÃO DA TELA DE RELATÓRIOS. Não é preciosismo:
   o score e a tela mostravam números diferentes para a mesma pessoa no mesmo
   período, e aí nenhum dos dois servia para levar a uma reunião.

   As três diferenças que existiam, e como ficaram:

   - VENDA. A tela conta pela `sale_date` (venda fechada HOJE de um lead de
     junho é venda deste mês); o score contava lead da coorte que hoje está na
     etapa "Venda". Agora as duas contam pela data da venda. De quebra, some o
     caso do lead arrastado para "Venda" no funil sem valor lançado — que
     virava venda no score e não existia na tela.
   - CONVERSÃO. A tela divide pelos RECEBIDOS; o score dividia pelos
     RESOLVIDOS (só os já fechados), o que dá um percentual muito maior para
     quem tem poucos casos encerrados. Agora as duas dividem pelos recebidos.
   - PERÍODO. A tela usa o intervalo que o gestor escolheu; o score usava
     "últimos 90 dias" fixos. Agora o score recebe o mesmo intervalo. */
function metricas(orgId, u, leads, ligacoesPorUsuario, vendasDoPeriodo, eventos, de, ate, ctx = {}) {
  const meus = leads.filter(l => l.assigned_to === u.id);
  const ids = meus.map(l => l.id);
  /* "RECEBIDOS" É O EVENTO — o instante em que o lead ficou com ele —, não a
     data em que o lead nasceu no CRM (`created_at`, o que `meus` acima mede)
     nem o dono ATUAL (`leads.assigned_to`, que muda sozinho quando o lead é
     repassado de novo). Duas queixas do Ali, corrigidas juntas: (18/09) "ele
     recebe 4 leads no dia, aparece que recebeu 2 ou 7"; (19/09) "se eu
     transferir um lead, ele não pode sair do relatório do antigo — teve um
     atendimento feito por aquele antigo". `eventosDeAtribuicao`
     (services/movimento.js) é o REGISTRO de cada troca de dono, não o
     estado de agora — por isso o "recebidos" de um período já fechado não
     muda mais depois que o lead é repassado adiante. `meus` continua certo
     para o resto desta função (conversão, visitas, temperatura — tudo de
     COORTE, de propósito), só o "recebidos" muda de pergunta. */
  const recebidosEventos = eventos ? recebidosEm(eventos, u.id, de, ate) : meus;
  /* "LEADS PERDIDOS PARA OUTRO CORRETOR" (19/09/2026, pedido do Ali): quantos
     leads SAÍRAM da mão dele no período, por decisão de gente (`motivo ===
     "mao"` — não a redistribuição automática de uma etapa nem a saída de um
     colega da equipe: nenhuma das duas é desempenho DELE). Vira PENALIDADE
     no componente "leads_perdidos" logo abaixo. */
  const perdidosEventos = eventos ? noPeriodo(eventos.perdidos, u.id, de, ate).filter(e => e.motivo === "mao" || e.motivo === "ao_gerente") : [];
  const fechados = meus.filter(resolvido);
  // Mesma conta da tela: venda é a que FECHOU no período, venha o lead de quando vier.
  const vendas = vendasDoPeriodo.filter(l => l.assigned_to === u.id);
  const vendasDaCoorte = meus.filter(l => l.stage === VENDIDO);
  const perdidos = meus.filter(perdido);
  // Os dois tempos, medidos por pessoa e pela etapa (ver temposDoCorretor).
  const tempos = temposDoCorretor(orgId, u.id, eventos ? recebidosEventos : [], de, ate, { eventos, etapas: ctx.etapas });
  ctx.etapas = ctx.etapas || tempos.etapas;
  const primeiras = tempos.primeiras;
  const mk = marcosDaPessoa(orgId, u.id, de, ate, ctx);

  // Conversão por temperatura: a base da recomendação.
  const porTemperatura = {};
  for (const p of GRUPOS) {
    const doPerfil = meus.filter(l => grupoDe(l) === p);
    const fechadosPerfil = doPerfil.filter(resolvido);
    const vendasPerfil = doPerfil.filter(l => l.stage === VENDIDO);
    porTemperatura[p] = {
      recebidos: doPerfil.length,
      resolvidos: fechadosPerfil.length,
      vendas: vendasPerfil.length,
      conversao: pct(vendasPerfil.length, fechadosPerfil.length),
      confiavel: fechadosPerfil.length >= AMOSTRA_MINIMA,
    };
  }

  return {
    id: u.id, nome: u.name, papel: u.role, cargo: u.cargo || null,
    recebidos: recebidosEventos.length,
    /* Nome com "_para_outro" de propósito: "perdidos" (abaixo) já significa
       negócio que caiu na etapa "Perdido" — isto é sobre DONO, não sobre
       negócio. Mesma coluna que a tela de Relatórios mostra. */
    leads_perdidos_para_outro: perdidosEventos.length,
    resposta_min: mediana(primeiras),
    // Quantos leads ele de fato respondeu — sem isso, "mediana de 4 min" com
    // dois leads respondidos parece o mesmo que com trinta.
    respondidos: primeiras.length,
    atendimento_min: mediana(tempos.atendimento),
    atendidos: tempos.atendidos,
    ...(() => { const pc = perdidosPorConsequenciaNoPeriodo(orgId, u.id, eventos, de, ate, ctx);
      return { perdidos_consequencia: pc.total, perdidos_consequencia_saiu: pc.saiu }; })(),
    // Vendas do período ÷ recebidos do período (ver taxaConversao). Mesma
    // conta da tela de Relatórios.
    conversao: taxaConversao(vendas.length, recebidosEventos.length),
    resolvidos: fechados.length,
    vendas: vendas.length,
    vendas_da_coorte: vendasDaCoorte.length,
    valor_vendido: vendas.reduce((s, l) => s + (l.sale_moeda === "USD" ? 0 : (l.sale_value || 0)), 0),
    perdidos: perdidos.length,
    perda: pct(perdidos.length, fechados.length),
    /* AGENDADOS E VISITAS (07/11/2026): os que ELE fez chegar ao agendamento e
       à visita no período, com a etapa pulada contando. Era "visitas
       confirmadas 0/0" — leads da coorte cuja etapa ATUAL foi posta por gente
       —, que ninguém conseguia ler. `visitas_pct` (o que entra na nota) é
       agendados ÷ recebidos, a mesma régua de 40% de antes. */
    qualificados: mk.qualificados,
    visitas_agendadas: mk.agendados,
    visitas_realizadas: mk.visitas,
    propostas: mk.propostas,
    visitas: mk.agendados,
    visitas_confirmadas: mk.agendados,
    /* No máximo 100% (20/11/2026): os agendamentos do período podem ser de
       leads recebidos antes dele, e "133%" na tela parece defeito. */
    visitas_pct: Math.min(100, pct(mk.agendados, recebidosEventos.length)),
    ligacoes: ligacoesPorUsuario[u.id] || 0,
    por_temperatura: porTemperatura,
  };
}

/* ===== A NOTA, ABERTA =====

   Os pesos dizem o que a Conecta valoriza: converter e responder rápido pesam
   mais que volume de atividade — corretor que liga muito e não fecha não pode
   ficar à frente de quem fecha.

   Cada parte sai da conta com o VALOR, a RÉGUA e o PESO. É o que permite levar
   isto para uma reunião: quando o corretor perguntar "por que eu tirei 62?", a
   resposta está na tela, item por item, e não numa fórmula que só o sistema
   conhece. Nota fechada sem as partes é palavra contra palavra.

   Réguas absolutas x comparativas, e a diferença importa na hora de explicar:
   conversão, resposta, visitas e perda têm alvo fixo — não dependem de como a
   equipe foi neste mês. Vendas e ligações são comparativas com o melhor da
   equipe, porque não existe número absoluto de "quantas vendas é bom": depende
   do mês, do estoque e de quantos leads entraram. */
const COMPONENTES = [
  { chave: "conversao", rotulo: "Conversão", peso: 30, unidade: "%", bom: 8, ruim: 0,
    como: "Vendas fechadas no período ÷ leads recebidos no período. As mesmas colunas Vendas e Recebidos da tabela.",
    regua: "8% ou mais = 100. 0% = 0." },
  { chave: "resposta", rotulo: "Tempo da 1ª resposta", peso: 25, unidade: "min", bom: 5, ruim: 60,
    como: "Mediana do tempo entre o lead chegar na mão dele numa etapa de entrada do funil comercial (Novo, Lead, Atendimento — antes do primeiro marco) e a primeira mensagem dele. O lead pego no Inbox ou no funil de SDR conta para o SDR. Mediana, não média: um lead esquecido no fim de semana não pode definir o mês inteiro.",
    regua: "Até 5 min = 100. 60 min ou mais = 0." },
  { chave: "visitas", rotulo: "Leads que ele agendou", peso: 15, unidade: "%", bom: 40, ruim: 0,
    como: "Agendamentos do período ÷ leads recebidos no período — a mesma coluna Agendamentos da tabela (chegou à etapa de agendamento, ou pulou direto para visita, proposta ou venda). Vai no máximo a 100%: um agendamento do período pode ser de lead recebido antes.",
    regua: "40% ou mais = 100. 0% = 0." },
  { chave: "perda", rotulo: "Perda", peso: 15, unidade: "%", bom: 0, ruim: 60,
    como: "Dos atendimentos já encerrados (venda ou perdido), quantos foram perdidos.",
    regua: "0% = 100. 60% ou mais = 0." },
  /* PENALIDADE NOVA (19/09/2026, pedido do Ali): "se ele teve leads que foi
     transferido dele para outro corretor, isso gera uma penalidade... uma
     diminuição no score dele de performance."

     Em PORCENTAGEM dos recebidos, não em contagem crua — a mesma régua da
     "Perda" logo acima. Contagem crua penalizaria quem recebe mais leads só
     por receber mais; quem recebeu 20 e perdeu 2 (10%) não pode tirar a
     mesma nota de quem recebeu 4 e perdeu 2 (50%).

     Só entra o repasse por MOTIVO "mao" (decisão de gente tirando o lead da
     mão dele) — ver o filtro em `metricas()`, alguns parágrafos acima. A
     redistribuição automática de uma etapa e a saída de um colega da equipe
     não são desempenho DELE, e contá-las aqui inventaria uma culpa.

     30% é o teto escolhido para este primeiro corte — sem histórico da
     Conecta com este número ainda, é um chute deliberadamente conservador
     (fácil de perder nota por isto de verdade, não por um limiar apertado
     demais). Ajustável aqui, num lugar só, se a régua se mostrar errada na
     prática. */
  { chave: "leads_perdidos", rotulo: "Leads perdidos para outro corretor", peso: 10, unidade: "%", bom: 0, ruim: 30,
    como: "Dos leads que ele recebeu no período, quantos saíram da mão dele por repasse manual para outro corretor — não pela regra automática de uma etapa, nem pela saída de um colega da equipe.",
    regua: "0% = 100. 30% ou mais = 0." },
  { chave: "vendas", rotulo: "Vendas fechadas", peso: 10, comparativo: true,
    como: "Vendas com data DENTRO do período, venha o lead de quando vier. Mesma conta da tela.",
    regua: "Comparativo: quem mais vendeu na equipe = 100." },
  { chave: "ligacoes", rotulo: "Ligações", peso: 5, comparativo: true,
    como: "Tentativas de ligação registradas pelo botão Ligar.",
    regua: "Comparativo: quem mais ligou na equipe = 100." },
];

const VALOR_DA_PARTE = {
  conversao: (m) => m.conversao,
  resposta: (m) => m.resposta_min,
  visitas: (m) => m.visitas_pct,
  perda: (m) => m.perda,
  leads_perdidos: (m) => pct(m.leads_perdidos_para_outro, m.recebidos),
  vendas: (m) => m.vendas,
  ligacoes: (m) => m.ligacoes,
};

/* PARTE SEM BASE FICA FORA DA CONTA (30/09/2026, vídeo do Fernando: dois
   corretores com nota 23 e todas as colunas vazias). "Perda" é a fração dos
   atendimentos ENCERRADOS que foram perdidos — com nenhum encerrado, a conta
   dava 0% e 0% valia nota 100. Quem não tinha feito nada levava 15 pontos de
   perda "perfeita" e mais 10 de "nenhum lead tirado dele", e aparecia no
   ranking com 23 sem ter atendido ninguém. Aqui a parte sem base sai do
   cálculo (o peso dela não entra na média) em vez de virar nota máxima; é a
   régua de sempre deste CRM: número sem medição não vira acerto. */
const SEM_BASE = {
  perda: (m) => !m.resolvidos,
  leads_perdidos: (m) => !m.recebidos,
};

function pontuar(m, teto) {
  const partes = COMPONENTES.map(c => {
    if (SEM_BASE[c.chave] && SEM_BASE[c.chave](m)) return {
      chave: c.chave, rotulo: c.rotulo, peso: c.peso, nota: null, valor: null, fora: true,
      valor_texto: c.chave === "perda" ? "nenhum atendimento encerrado" : "nenhum lead recebido",
      como: c.como, regua: c.regua, comparativo: !!c.comparativo, contribuiu: 0,
    };
    const valor = VALOR_DA_PARTE[c.chave](m);
    const n = c.comparativo
      ? (teto[c.chave] ? Math.round((valor / teto[c.chave]) * 100) : 0)
      // Nunca respondeu é zero, não "sem dado": o cliente esperou de verdade.
      : (valor == null ? 0 : nota(valor, c.bom, c.ruim));
    return {
      chave: c.chave, rotulo: c.rotulo, peso: c.peso, nota: n,
      valor: valor == null ? 0 : valor,
      valor_texto: c.chave === "resposta"
        ? (valor == null ? "sem resposta" : `${valor} min`)
        : c.unidade === "%" ? `${valor}%` : String(valor),
      como: c.como, regua: c.regua,
      comparativo: !!c.comparativo,
      // Quanto esta parte contribuiu para a nota final. É o número que
      // responde "onde eu perdi ponto".
      contribuiu: Math.round(n * c.peso / 100),
    };
  });
  const contam = partes.filter(p => !p.fora);
  const pesoTotal = contam.reduce((s, p) => s + p.peso, 0);
  // Quanto cada parte somou À NOTA FINAL: sobre o peso do que entrou na conta,
  // para a coluna "contribuiu" fechar com a nota (antes dividia por 100 com
  // pesos somando 110, e a soma nunca batia).
  for (const p of contam) p.contribuiu = pesoTotal ? Math.round(p.nota * p.peso / pesoTotal) : 0;
  const total = contam.reduce((s, p) => s + p.nota * p.peso, 0);
  return {
    score: pesoTotal ? Math.round(total / pesoTotal) : 0,
    partes,
    // Formato antigo, para não quebrar quem já lia `partes.conversao`.
    partes_nota: Object.fromEntries(partes.map(p => [p.chave, p.nota])),
  };
}

// A régua completa, para a tela e o relatório imprimirem a definição de cada
// número em vez de pedirem confiança.
export const COMPONENTES_DO_SCORE = COMPONENTES.map(({ chave, rotulo, peso, como, regua, comparativo }) =>
  ({ chave, rotulo, peso, como, regua, comparativo: !!comparativo }));

/* Ranking da equipe.

   `periodo` pode ser um número de dias (uso antigo, e o que a recomendação de
   direcionamento continua usando) ou o mesmo intervalo {de, ate} que o gestor
   escolheu na tela de Relatórios. A segunda forma existe para o relatório de
   reunião: score e tela precisam falar do MESMO pedaço de tempo, senão os dois
   números estão certos e mesmo assim não batem. */
/* QUEM ENTRA NA CONTA DA EQUIPE (28/10/2026, pedido do Fernando: "o gestor
   acaba não aparecendo nas métricas"). Corretor ativo entra sempre. O GESTOR
   entra quando atendeu no período — recebeu lead, vendeu ou ligou: em muita
   imobiliária o dono também atende, e o trabalho dele sumia do relatório. O
   gestor que só gerencia continua fora, senão o ranking ganharia uma linha
   "sem dados" para cada um. A atendente continua no bloco próprio dela. */
export function equipeDeAtendimento(orgId, de, ate, eventos = null) {
  /* Participação nos indicadores (CETRO 23.2, `users.participa_indicadores`):
     nulo = a regra de sempre; 1 = sempre entra (o diretor que também produz);
     0 = nunca entra. */
  const corretores = db.prepare(
    `SELECT u.id,u.name,u.role,u.cargo FROM users u WHERE u.org_id=? AND u.role='corretor' AND u.status='ativo' AND COALESCE(u.participa_indicadores,1)=1${semMaster("u")}`
  ).all(orgId);
  corretores.push(...db.prepare(
    `SELECT u.id,u.name,u.role,u.cargo FROM users u WHERE u.org_id=? AND u.role<>'corretor' AND u.status='ativo' AND u.participa_indicadores=1${semMaster("u")}`
  ).all(orgId));
  const gestores = db.prepare(
    `SELECT u.id,u.name,u.role,u.cargo FROM users u WHERE u.org_id=? AND u.role='adm' AND u.status='ativo' AND u.participa_indicadores IS NULL${semMaster("u")}`
  ).all(orgId);
  if (gestores.length) {
    const ev = eventos || eventosDeAtribuicao(orgId);
    const vendeu = db.prepare("SELECT 1 FROM leads WHERE org_id=? AND assigned_to=? AND sale_value IS NOT NULL AND sale_date BETWEEN ? AND ? LIMIT 1");
    const ligou = db.prepare("SELECT 1 FROM ligacoes WHERE user_id=? AND created_at BETWEEN ? AND ? LIMIT 1");
    for (const g of gestores)
      if (recebidosEm(ev, g.id, de, ate).length || vendeu.get(orgId, g.id, de, ate) || ligou.get(g.id, de, ate))
        corretores.push(g);
  }
  /* QUEM VENDEU SEMPRE APARECE (18/11/2026, regra do Ali: "toda venda do
     período tem que aparecer"). A atendente que registrou uma venda no nome
     dela ficava fora da tabela, e a soma por pessoa não fechava com o total. */
  const vendeuNoPeriodo = db.prepare(`SELECT DISTINCT u.id,u.name,u.role,u.cargo FROM users u JOIN leads l ON l.assigned_to = u.id
    WHERE u.org_id=? AND u.status='ativo' AND u.participa_indicadores IS NULL AND l.org_id=u.org_id
      AND l.sale_value IS NOT NULL AND l.sale_date BETWEEN ? AND ?${semMaster("u")}`).all(orgId, de, ate);
  for (const v of vendeuNoPeriodo) if (!corretores.some(c => c.id === v.id)) corretores.push(v);
  return corretores.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export function ranking(orgId, periodo = 90) {
  const { de, ate } = typeof periodo === "object" && periodo
    ? { de: periodo.de, ate: periodo.ate ?? Date.now() }
    : { de: Date.now() - periodo * 86400000, ate: Date.now() };

  // Só CORRETOR entra no ranking. A atendente faz o primeiro contato e repassa
  // — a venda não é dela, e cobrá-la por conversão seria medir a pessoa errada.
  // Mais o gestor que atendeu no período — ver `equipeDeAtendimento`.
  const eventos = eventosDeAtribuicao(orgId);
  const equipe = equipeDeAtendimento(orgId, de, ate, eventos);
  const leads = db.prepare("SELECT * FROM leads WHERE org_id=? AND created_at BETWEEN ? AND ?").all(orgId, de, ate);
  const tipoDaEtapa = new Map(db.prepare("SELECT id, status_type FROM pipeline_stages WHERE org_id = ?")
    .all(orgId).map(e => [e.id, e.status_type]));
  for (const l of leads) l._tipo = l.stage_id ? tipoDaEtapa.get(l.stage_id) || null : null;
  // Exatamente a mesma busca da tela de Relatórios — de propósito.
  const vendasDoPeriodo = db.prepare(
    "SELECT * FROM leads WHERE org_id=? AND sale_value IS NOT NULL AND sale_date BETWEEN ? AND ?").all(orgId, de, ate);
  // Uma vez para a imobiliária inteira, não uma consulta por corretor dentro
  // do `.map` abaixo — mesma razão de `leads`/`vendasDoPeriodo` também serem
  // calculados aqui fora do laço.
  /* As ligações são filtradas pela imobiliária. Antes a busca varria a tabela
     inteira e só depois pegava as linhas dos usuários desta casa: dava o
     resultado certo, mas lendo o movimento das outras — e com o CRM já rodando
     em mais de uma imobiliária isso é leitura que não deveria acontecer. */
  const ligacoesPorUsuario = {};
  for (const r of db.prepare(`SELECT g.user_id, COUNT(*) n FROM ligacoes g
      JOIN users u ON u.id = g.user_id
      WHERE u.org_id = ? AND g.created_at BETWEEN ? AND ? GROUP BY g.user_id`).all(orgId, de, ate))
    ligacoesPorUsuario[r.user_id] = r.n;

  const ctx = {};
  const brutas = equipe.map(u => metricas(orgId, u, leads, ligacoesPorUsuario, vendasDoPeriodo, eventos, de, ate, ctx));
  const teto = {
    vendas: Math.max(0, ...brutas.map(m => m.vendas)),
    ligacoes: Math.max(0, ...brutas.map(m => m.ligacoes)),
  };
  return brutas
    .map(m => {
      // Sem lead no período não há o que avaliar. Dar nota baixa a quem não
      // recebeu nada seria acusar de mau desempenho quem nem entrou em campo.
      /* Sem NADA no período não há o que avaliar — e "nada" agora inclui não
         ter fechado venda nem registrado ligação, não só não ter recebido
         lead. Com a venda contada pela data de fechamento, o corretor que não
         recebeu nenhum lead novo mas fechou um negócio de abril entrava aqui e
         desaparecia do ranking justamente no mês em que produziu. */
      if (!m.recebidos && !m.vendas && !m.ligacoes)
        return { ...m, score: null, sem_dados: true, partes: [], partes_nota: {} };
      return { ...m, ...pontuar(m, teto), sem_dados: false };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

/* Recomendação de para quem mandar um lead que ainda não tem corretor.

   Compara a conversão de cada CORRETOR disponível naquela temperatura. Só
   recomenda quando os dois lados têm amostra — comparar 40% (2 de 5) com 8%
   (1 de 12) seria enganoso. */
/* `contas` guarda o ranking e a lista de disponíveis para quem pede várias
   recomendações seguidas (28/09/2026, teste de carga): o painel de
   recomendações chamava isto para 200 leads, e cada chamada refazia o ranking
   da equipe inteira — duas vezes. Numa imobiliária grande foram 163 segundos
   com o servidor parado (sem receber WhatsApp) a cada vez que um gestor abria
   o Painel. O ranking não muda de um lead para o outro na mesma leitura. */
/* O ranking que ALIMENTA A RECOMENDAÇÃO fica guardado por um minuto por
   imobiliária: o cartão "para quem mandar" aparece a cada ficha aberta, e
   refazer o ranking a cada abertura custava ~1 s numa casa grande. Sugestão
   de direcionamento com um minuto de idade é a mesma sugestão. O ranking da
   tela de Score continua sempre fresco — lá é outro caminho. */
const guardados = new Map();
function rankingGuardado(orgId, dias) {
  const chave = `${orgId}|${dias}`, agora = Date.now();
  const g = guardados.get(chave);
  if (g && agora - g.em < 60000) return g.lista;
  const lista = ranking(orgId, dias);
  guardados.set(chave, { lista, em: agora });
  return lista;
}

export function recomendar(orgId, lead, contas = {}) {
  /* Lead sem temperatura não vira "morno" para caber na conta. Ele é comparado
     no grupo SEM — e, como esse grupo quase nunca tem 5 atendimentos
     resolvidos, a sugestão cai no desempenho da semana, que é a resposta
     honesta: "não sei como este perfil converte, mas sei quem está atendendo
     bem agora". */
  const temperatura = (lead.priority || "").toUpperCase() || null;
  const grupo = temperatura || SEM_TEMPERATURA;
  // O dono atual entra na comparação: a recomendação vale para lead novo e para
  // lead já em andamento. Se quem está com ele já é o melhor, o retorno diz isso
  // em vez de sugerir troca por trocar.
  const lista = contas.lista ??= rankingGuardado(orgId, 90);
  const disponiveis = contas.disponiveis ??= new Set(
    db.prepare(`SELECT u.id FROM users u WHERE u.org_id=? AND u.role='corretor' AND u.status='ativo' AND u.available=1${semMaster("u")}`).all(orgId).map(u => u.id)
  );

  const candidatos = lista
    .filter(m => disponiveis.has(m.id))
    .map(m => ({ ...m, perfil: m.por_temperatura[grupo] }));

  if (!candidatos.length) return { temperatura, situacao: "sem_corretor_disponivel" };

  const comHistorico = candidatos.filter(c => c.perfil.confiavel);
  if (comHistorico.length < 2) {
    /* Sem 5 atendimentos concluídos por temperatura, a comparação por conversão
       não se sustenta — e ESPERAR por ela travava a sugestão por semanas, que
       foi a reclamação do Ali: na prática a atendente nunca via recomendação
       nenhuma, só o aviso de "histórico insuficiente".

       O critério passa a ser o desempenho da SEMANA entre os 5 melhores.
       Semana porque é o que descreve a equipe agora — quem está atendendo
       rápido nesta semana, e não quem converteu bem há três meses. Cinco
       porque comparar o time inteiro traz para a conta quem mal recebeu lead
       no período e só faz barulho.

       Não é a mesma pergunta que "quem converte mais leads mornos", e a tela
       diz isso: é sugestão por desempenho recente, não por conversão. */
    const daSemana = (contas.semana ??= rankingGuardado(orgId, 7)).filter(m => !m.sem_dados);
    const top5 = daSemana.slice(0, 5);
    const disponivelNoTop = top5.filter(m => disponiveis.has(m.id));
    const escolhido = disponivelNoTop[0]
      || candidatos.slice().sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0];
    const media = top5.length
      ? Math.round(top5.reduce((soma, m) => soma + (m.score || 0), 0) / top5.length)
      : null;

    return {
      temperatura,
      situacao: "por_desempenho_da_semana",
      sugerido: { id: escolhido.id, nome: escolhido.nome, score: escolhido.score },
      base: { dias: 7, considerados: top5.length, media_score: media },
      explicacao: top5.length
        ? `Pelo desempenho da última semana: ${escolhido.nome} está entre os ${top5.length} melhores` +
          (media != null ? ` (média do grupo: ${media} de 100` + (escolhido.score != null ? `, ele está em ${escolhido.score}` : "") + ")" : "") + "."
        : `Ainda não houve movimento na última semana para comparar. Sugestão pelo desempenho geral.`,
    };
  }

  /* Como o grupo aparece na frase. Sem isso, lead sem temperatura viraria
     "converte 20% dos leads nulls" — ou quebraria no toLowerCase(). */
  const rotulo = temperatura ? `leads ${temperatura.toLowerCase()}s` : "leads sem temperatura";
  const ordenados = [...comHistorico].sort((a, b) => b.perfil.conversao - a.perfil.conversao);
  const melhor = ordenados[0], pior = ordenados[ordenados.length - 1];

  // Já está com o melhor da temperatura: confirmar é mais útil que sugerir troca.
  if (lead.assigned_to === melhor.id)
    return {
      temperatura, situacao: "ja_com_o_melhor",
      sugerido: { id: melhor.id, nome: melhor.nome, conversao: melhor.perfil.conversao, score: melhor.score },
      explicacao: `${melhor.nome} é quem mais converte ${rotulo} (${melhor.perfil.conversao}%). O lead já está com a pessoa certa.`,
    };

  // Lead já direcionado a outro corretor: compara com quem está, não com o pior
  // da equipe — é essa a diferença que interessa ao gestor.
  const atual = lead.assigned_to ? comHistorico.find(c => c.id === lead.assigned_to) : null;
  if (atual) {
    const ganho = Math.round((melhor.perfil.conversao - atual.perfil.conversao) * 10) / 10;
    return {
      temperatura, situacao: "trocar",
      sugerido: { id: melhor.id, nome: melhor.nome, conversao: melhor.perfil.conversao, amostra: melhor.perfil.resolvidos, score: melhor.score },
      comparado: { id: atual.id, nome: atual.nome, conversao: atual.perfil.conversao, amostra: atual.perfil.resolvidos },
      ganho,
      explicacao: `${melhor.nome} converte ${melhor.perfil.conversao}% dos ${rotulo} (${melhor.perfil.vendas} de ${melhor.perfil.resolvidos}). ${atual.nome} converte ${atual.perfil.conversao}%. Passar para ${melhor.nome.split(" ")[0]} aumenta a chance estimada em ${ganho} pontos.`,
    };
  }
  return {
    temperatura,
    situacao: "ok",
    sugerido: { id: melhor.id, nome: melhor.nome, conversao: melhor.perfil.conversao, amostra: melhor.perfil.resolvidos, score: melhor.score },
    comparado: { id: pior.id, nome: pior.nome, conversao: pior.perfil.conversao, amostra: pior.perfil.resolvidos },
    ganho: Math.round((melhor.perfil.conversao - pior.perfil.conversao) * 10) / 10,
    explicacao: `${melhor.nome} converte ${melhor.perfil.conversao}% dos ${rotulo} (${melhor.perfil.vendas} de ${melhor.perfil.resolvidos}). ${pior.nome} converte ${pior.perfil.conversao}%. Direcionar para ${melhor.nome.split(" ")[0]} aumenta a chance estimada em ${Math.round((melhor.perfil.conversao - pior.perfil.conversao) * 10) / 10} pontos.`,
  };
}

/* Painel de recomendações — o "gerente operacional" da tela inicial.

   Em vez de esperar o gestor abrir lead por lead, junta o que merece decisão
   agora: quem está sem corretor, quem está com alguém que converte bem menos
   naquela temperatura, e quem está esperando resposta há tempo demais.

   GANHO_MINIMO existe para a lista não virar barulho: trocar um lead de mãos
   por 2 pontos de diferença é ruído estatístico, não recomendação. */
export const GANHO_MINIMO = 10;   // pontos de conversão
const ESPERA_ALERTA = 60;         // minutos sem primeira resposta

/* `alcance` (services/acesso.js): o gerente só recebe recomendação de lead da
   gerência dele, e nunca a sugestão de um corretor de fora dela. */
export function recomendacoes(orgId, limite = 8, alcance = null) {
  const ve = (id) => !alcance || !alcance.ids || alcance.ids.has(id);
  const abertos = db.prepare(
    `SELECT * FROM leads WHERE org_id=? AND closed_at IS NULL
       AND stage NOT IN ('Venda','Perdido') ORDER BY created_at DESC LIMIT 200`
  ).all(orgId);

  const nomes = {};
  for (const u of db.prepare("SELECT id,name FROM users WHERE org_id=?").all(orgId)) nomes[u.id] = u.name;

  const itens = [];
  const contas = {};   // o ranking é calculado uma vez para os 200 (ver `recomendar`)
  for (const lead of abertos) {
    if (alcance && alcance.ids && (lead.assigned_to ? !ve(lead.assigned_to) : !alcance.fila)) continue;
    const agora = Date.now();

    // 1) Esperando primeira resposta há tempo demais. É o mais urgente: lead
    //    parado esfria, e nenhuma recomendação de corretor adianta se ninguém falou.
    if (!lead.first_resp_at) {
      const espera = Math.round((agora - lead.created_at) / 60000);
      if (espera >= ESPERA_ALERTA)
        itens.push({
          tipo: "sem_resposta", urgencia: 3, lead_id: lead.id, lead: lead.name,
          temperatura: lead.priority || null,
          texto: `${lead.name} está há ${espera >= 120 ? Math.round(espera / 60) + "h" : espera + " min"} sem primeira resposta${lead.assigned_to ? ` (com ${nomes[lead.assigned_to] || "alguém"})` : " e sem dono"}.`,
        });
    }

    const r = recomendar(orgId, lead, contas);
    const sug = r.sugerido && (r.sugerido.id || r.sugerido.user_id || r.sugerido);
    if (sug && typeof sug === "string" && !ve(sug)) continue;
    // 2) Sem corretor: quem deve pegar.
    if (r.situacao === "ok" && r.ganho >= GANHO_MINIMO)
      itens.push({ tipo: "direcionar", urgencia: 2, lead_id: lead.id, lead: lead.name,
        temperatura: r.temperatura, sugerido: r.sugerido, texto: r.explicacao });
    // 3) Já direcionado, mas há quem converta bem mais naquela temperatura.
    else if (r.situacao === "trocar" && r.ganho >= GANHO_MINIMO)
      itens.push({ tipo: "trocar", urgencia: 1, lead_id: lead.id, lead: lead.name,
        temperatura: r.temperatura, sugerido: r.sugerido, texto: r.explicacao });
  }

  itens.sort((a, b) => b.urgencia - a.urgencia);
  return { total: itens.length, itens: itens.slice(0, limite) };
}
