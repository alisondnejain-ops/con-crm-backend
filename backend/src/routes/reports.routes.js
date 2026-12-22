import { KPIS_PAINEL } from "./auth.routes.js";
import { Router } from "express";
import db, { emLotes } from "../db.js";
import { authRequired, roles, supervisiona, semMaster, veRelatoriosDaEquipe } from "../auth.js";
import { STAGES } from "../services/stages.js";
import { INDICADORES, extrasDaEquipe, configDePontos, salvarPontos, pontosDe } from "../services/indicadores-equipe.js";
import { alcanceDe } from "../services/acesso.js";
import { ranking, equipeDeAtendimento, recomendar, recomendacoes, temposDeResposta, primeirasRespostas, desdeDe, mediana, pct, taxaConversao, COMPONENTES_DO_SCORE, temposDoCorretor, marcosDaPessoa, perdidosPorConsequencia } from "../services/score.js";
import { ponto, aplicarCorte } from "../services/expediente.js";
import { escala as escalaPlantao, resumoPresenca, meiaNoite as meiaNoitePlantao } from "../services/plantao.js";
import { eventosDeAtribuicao, noPeriodo, recebidosEm, passagensEm } from "../services/movimento.js";
import { resolverPeriodo } from "../services/painel.js";
import { indicadoresDoSdr } from "../services/sdr.js";
import { filaPorEtapaLigada, sdrConsolidado } from "../services/fila-etapa.js";

const r = Router();
r.use(authRequired);

/* Ponto das atendentes — diário, semanal e mensal.

   Fica em Relatórios porque é material de gestão, não de operação: quem lê é
   quem cobra presença. A atendente vê o próprio; a equipe inteira, só o gestor.

   ?periodo=dia|semana|mes  (ou ?de= &ate= para um intervalo à mão) */
r.get("/ponto", (req, res) => {
  // O corte das 18:00 fecha o dia de quem esqueceu de sair. Aplicado antes de
  // somar, senão o relatório mostraria o dia de ontem ainda aberto.
  try { aplicarCorte(req.user.org_id); } catch (e) {}

  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const janelas = {
    dia: [hoje.getTime(), Date.now()],
    semana: [hoje.getTime() - 6 * 86400000, Date.now()],
    mes: [hoje.getTime() - 29 * 86400000, Date.now()],
  };
  const escolhida = janelas[req.query.periodo] || janelas.semana;
  const de = req.query.de ? inicioDoDia(req.query.de) : escolhida[0];
  const ate = req.query.ate ? fimDoDia(req.query.ate) : escolhida[1];
  if (!isFinite(de) || !isFinite(ate)) return res.status(400).json({ error: "Período inválido." });

  // Gestor vê a equipe; qualquer outro vê só a própria linha.
  const soMinha = req.user.role !== "adm";
  const linhas = ponto(req.user.org_id, {
    de, ate, roles: ["sdr"], userId: soMinha ? req.user.id : null,
  });
  res.json({ de, ate, periodo: req.query.periodo || "semana", pessoas: noAlcance(req.user, linhas) });
});

// Produtividade por atendente num período.
//   ?de=2026-07-01&ate=2026-07-31   (sem parâmetros: últimos 30 dias)
// A ADM vê a equipe inteira; corretor e SDR veem só a própria linha.
r.get("/", (req, res) => {
  const { de, ate } = intervaloDaQuery(req.query);
  if (!isFinite(de) || !isFinite(ate)) return res.status(400).json({ error: "Período inválido." });

  /* CORRETORES na tabela do funil. A atendente saía aqui junto, com colunas de
     visitas agendadas, vendas e conversão — e nada disso é função dela: ela faz
     o primeiro atendimento e repassa. Pior: como o lead deixa de ser dela no
     repasse, o trabalho que ela fez sumia da conta. Ela tem um bloco próprio,
     logo abaixo, medido pelo que ela de fato faz. */
  const eventos = eventosDeAtribuicao(req.user.org_id);
  const equipe = veEquipe(req.user)
    ? noAlcance(req.user, equipeDeAtendimento(req.user.org_id, de, ate, eventos))
    : db.prepare("SELECT id,name,role FROM users WHERE id=? AND role='corretor'").all(req.user.id);

  const leads = db.prepare("SELECT * FROM leads WHERE org_id=? AND created_at BETWEEN ? AND ?")
    .all(req.user.org_id, de, ate);

  /* VENDA é medida pela DATA DA VENDA, não pela data em que o lead entrou.

     Era o furo que fazia o relatório parecer desatualizado: a venda fechada
     hoje, de um lead que chegou em junho, não aparecia em "esta semana" —
     porque a busca acima pega só quem ENTROU no período. O gestor registrava
     a venda e o número não mexia.

     Lead que entrou no período continua sendo "recebidos": as duas perguntas
     são diferentes e agora cada uma é medida pelo que lhe cabe. */
  const vendasDoPeriodo = db.prepare(
    "SELECT * FROM leads WHERE org_id=? AND sale_value IS NOT NULL AND sale_date BETWEEN ? AND ?")
    .all(req.user.org_id, de, ate);

  /* Escala do período, para cruzar com a produção. "Recebeu 8 leads" diz uma
     coisa; "recebeu 8, sendo 5 em dias de plantão dele" diz outra. */
  const plantoes = escalaPlantao(req.user.org_id, { de, ate });
  // Em que dias cada pessoa esteve escalada — dias, não turnos: o lead entra
  // no dia, não no turno.
  const diasDePlantao = new Map();
  for (const p of plantoes) {
    if (!diasDePlantao.has(p.user_id)) diasDePlantao.set(p.user_id, new Set());
    diasDePlantao.get(p.user_id).add(p.dia);
  }
  // Marcações de disponibilidade feitas em dia de plantão, no período.
  const prontidaoEmPlantao = db.prepare(`
    SELECT user_id, COUNT(DISTINCT date(created_at/1000,'unixepoch','localtime')) AS dias
    FROM disponibilidade_log
    WHERE org_id = ? AND ativo = 1 AND plantao IS NOT NULL AND created_at BETWEEN ? AND ?
    GROUP BY user_id`).all(req.user.org_id, de, ate);
  const cumpriu = new Map(prontidaoEmPlantao.map(x => [x.user_id, x.dias]));
  /* PRESENÇA NO PLANTÃO, conferida pela atendente.

     É a única coisa do relatório que não sai do que o sistema observou sozinho
     — alguém teve que olhar e marcar. Por isso ela vem com `nao_conferidos` ao
     lado: sem esse número, "1 falta" num mês em que a atendente conferiu dois
     turnos parece um mês quase perfeito. É a mesma régua da visita confirmada
     e do lead sem temperatura — o que ninguém marcou não vira presença nem
     falta, vira o terceiro número. */
  const presencas = resumoPresenca(req.user.org_id, { de, ate });

  /* HISTÓRICO DE ATRIBUIÇÃO, não o estado atual. (19/09/2026, ver o
     cabeçalho de `eventosDeAtribuicao` em services/movimento.js — este é o
     conserto que o Ali pediu depois do de 18/09: "se eu transferir um lead
     de um corretor para o outro, ele não pode sair do relatório do antigo,
     porque ele teve um atendimento feito por aquele antigo".)

     Calculado UMA VEZ para a imobiliária inteira (não um SELECT por pessoa
     dentro do map abaixo) pela mesma razão de `leads`/`vendasDoPeriodo`
     already serem calculados fora do loop: evitar N consultas onde uma
     resolve para todo mundo. `eventos` é lido lá em cima, junto da equipe. */

  const ctxTempos = { eventos }, ctxMarcos = {};
  const linhas = equipe.map(u => {
    const meus = leads.filter(l => l.assigned_to === u.id);
    /* "RECEBIDOS" É O EVENTO — o instante em que o lead ficou com ele —, não
       o estado de agora. (18-19/09/2026, relatado pelo Ali em duas partes:
       primeiro "quando ele recebe 4 leads no dia, aparece que recebeu 2 ou
       7"; depois "se eu transferir um lead, ele não pode sair do relatório
       do antigo".)

       `meus` acima continua certo para o resto desta função (conversão,
       visitas, temperatura, por_etapa — tudo de COORTE, de propósito, ver
       KPIs no CLAUDE.md). "recebidos" é outra pergunta, e agora ela é
       respondida pelo REGISTRO do evento (`eventosDeAtribuicao`), não por
       filtrar `leads.assigned_to` — que é o dono de AGORA e muda sozinho
       quando o lead é repassado de novo, apagando do relatório de um dia já
       fechado um atendimento que de fato aconteceu naquele dia. */
    /* RECEBIDOS DO RELATÓRIO INDIVIDUAL = TODAS AS OPORTUNIDADES DA PESSOA NO
       PERÍODO (25/11/2026, pedido do Ali com a Blanca: "eu não posso ter 301
       perdas e 177 leads recebidos — isso deveria ser um funil"). Os leads
       que ESTÃO com ela (o número do Kanban, que é o cartão da Visão geral)
       MAIS os que passaram por ela e já saíram, cada lead uma vez. Assim
       Recebidos ≥ Contatados e Recebidos − Contatados = Perdidos por
       consequência. */
    const recebidosEventos = (() => {
      const comEla = recebidosEm(eventos, u.id, de, ate);
      const vistos = new Set(comEla.map(e => e.lead_id));
      return [...comEla, ...passagensEm(eventos, u.id, de, ate).filter(e => !vistos.has(e.lead_id))];
    })();
    /* "PERDIDOS PARA OUTRO CORRETOR" — pedido novo do Ali (19/09/2026):
       "acrescentar a quantidade de leads que foram perdidos pelo corretor
       anterior... isso gera uma penalidade, uma diminuição no score dele".

       Só conta `motivo === "mao"` — decisão de gente tirando o lead da mão
       dele — não `automatica` (a etapa redistribuiu sozinha, configuração do
       gestor, não desempenho do corretor) nem `saida_equipe` (a pessoa saiu
       da imobiliária; os leads dela foram redistribuídos porque alguém
       tinha que ficar com eles, não porque ela perdeu nada). Penalizar por
       um número que não descreve a pessoa seria inventar uma culpa. */
    const perdidosEventos = noPeriodo(eventos.perdidos, u.id, de, ate).filter(e => e.motivo === "mao" || e.motivo === "ao_gerente");
    /* Leads recebidos DIA A DIA. É a pergunta direta do gestor: "no dia 4,
       quantos exatamente ele recebeu?". Com o total do período só dá para
       responder puxando um relatório por dia, um de cada vez. */
    const porDiaMapa = new Map();
    for (const e of recebidosEventos) {
      const k = meiaNoitePlantao(e.quando);
      porDiaMapa.set(k, (porDiaMapa.get(k) || 0) + 1);
    }
    const por_dia = [...porDiaMapa.entries()].sort((a, b) => a[0] - b[0])
      .map(([dia, recebidos]) => ({ dia, recebidos }));

    const escalados = diasDePlantao.get(u.id) || new Set();
    const emPlantao = recebidosEventos.filter(e => escalados.has(meiaNoitePlantao(e.quando)));
    /* ATENDIDOS e 1ª RESPOSTA são DELE, não do lead.

       Antes usavam `leads.first_resp_at`, que guarda a primeira resposta de
       QUALQUER pessoa. Na Conecta quem fala primeiro é a atendente, e ela
       repassa: o corretor aparecia com o tempo dela, e a própria agilidade não
       entrava em lugar nenhum. Agora conta da hora em que o lead ficou com ele
       até a primeira mensagem que ELE escreveu. */
    const tempos = temposDoCorretor(req.user.org_id, u.id, recebidosEventos, de, ate, ctxTempos);
    ctxTempos.etapas = ctxTempos.etapas || tempos.etapas;
    const temposResposta = tempos.primeiras;
    const atendidos = { length: tempos.atendidos };
    /* AGENDADOS e VISITAS SEPARADOS (07/11/2026, pedido do Fernando: "em
       agendamento ou visita não faz sentido"). São os marcos que ELE fez o lead
       alcançar no período, com a etapa pulada contando (services/marcos.js) —
       a mesma conta do Painel e do score. PERDIDOS: leads que ele moveu para
       uma etapa de perda no período. */
    const mk = marcosDaPessoa(req.user.org_id, u.id, de, ate, ctxMarcos);
    const perdeu = db.prepare(`SELECT COUNT(DISTINCT le.lead_id) n FROM lead_etapas le JOIN pipeline_stages ps ON ps.id = le.para_stage_id
      WHERE le.org_id = ? AND le.user_id = ? AND ps.status_type = 'perdido' AND le.created_at BETWEEN ? AND ?`).get(req.user.org_id, u.id, de, ate).n;
    // Tempo de ATENDIMENTO: quanto o cliente espera a cada pergunta ao longo da
    // conversa, não só na primeira. É o que ele sente do começo ao fim — o
    // primeiro contato pode ser rápido e o resto do atendimento arrastado.
    // Fechadas por ele DENTRO do período, venham de quando vierem.
    const vendas = vendasDoPeriodo.filter(l => l.assigned_to === u.id);
    const porEtapa = STAGES.reduce((o, s) => (o[s] = meus.filter(l => l.stage === s).length, o), {});

    return {
      id: u.id, nome: u.name, papel: u.role, cargo: u.cargo || null,
      recebidos: recebidosEventos.length,
      /* Visível direto na tabela, não só no detalhe do score — pedido do
         Ali: "acrescentar a quantidade de leads que foram perdidos pelo
         corretor anterior em relação àquele mês". Só transferência manual
         (ver o filtro `motivo === "mao"` acima); a régua completa está no
         score. Nome com "_para_outro" de propósito: "leads perdidos" já
         significa outra coisa neste CRM (negócio que caiu na etapa
         "Perdido") — este é sobre DONO, não sobre negócio. */
      leads_perdidos_para_outro: perdidosEventos.length,
      atendidos: atendidos.length,
      /* Recebidos − Atendidos (ver perdidosPorConsequencia em score.js).
         Ao lado de "Perdidos", que continua sendo o lead movido para perda. */
      ...(() => { const pc = perdidosPorConsequencia(req.user.org_id, u.id, tempos.naoAtendidos);
        return { perdidos_consequencia: pc.total, perdidos_consequencia_saiu: pc.saiu }; })(),
      taxa_atendimento: pct(atendidos.length, recebidosEventos.length),
      // Mediana em vez de média: um único lead esquecido no fim de semana
      // distorce a média e faz o corretor parecer pior do que é.
      primeira_resposta_mediana_min: mediana(temposResposta) ?? 0,
      atendimento_mediana_min: mediana(tempos.atendimento),
      qualificados: mk.qualificados,
      agendados: mk.agendados,
      visitas: mk.visitas,
      propostas: mk.propostas,
      pulados: mk.pulados,
      perdidos: perdeu,
      vendas: vendas.length,
      // Vendas do período ÷ recebidos do período, com uma casa (regra do Ali,
      // 18/11/2026; ver taxaConversao em services/score.js). Os dois números
      // são as colunas Vendas e Recebidos da mesma linha.
      conversao: taxaConversao(vendas.length, recebidosEventos.length),
      vendas_da_coorte: meus.filter(l => l.stage === "Venda").length,
      valor_vendido: vendas.reduce((s, l) => s + (l.sale_moeda === "USD" ? 0 : (l.sale_value || 0)), 0),
      por_etapa: porEtapa,
      por_dia,
      plantao: {
        dias_escalado: escalados.size,
        dias_que_se_prontificou: cumpriu.get(u.id) || 0,
        leads_em_dia_de_plantao: emPlantao.length,
        /* Em TURNOS, não em dias: dá para vir de manhã e faltar à tarde, e
           somar os dois no mesmo dia esconderia a metade que faltou. */
        ...(presencas.get(u.id) ||
          { turnos_escalado: 0, turnos_passados: 0, presencas: 0, faltas: 0, nao_conferidos: 0 }),
        // As datas em si, para a tela marcar "estava de plantão" no dia que o
        // gestor abrir — o número sozinho não responde "e no dia 4?".
        dias_plantao: [...escalados].sort((a, b) => a - b),
      },
    };
  });

  // O total é da imobiliária inteira — quantos leads entraram, quanto foi
  // vendido. Isso é informação de gestão: o corretor via o faturamento da casa
  // dentro da própria tela de produtividade. Só supervisão recebe.
  const total = veRelatoriosDaEquipe(req.user) ? {
    leads: leads.length,
    na_fila: leads.filter(l => !l.assigned_to).length,
    vendas: vendasDoPeriodo.length,
    valor_vendido: vendasDoPeriodo.reduce((s, l) => s + (l.sale_moeda === "USD" ? 0 : (l.sale_value || 0)), 0),
  } : null;

  /* ===== ATENDIMENTO (a atendente) =====

     Medido pelo PRIMEIRO CONTATO, não por quem está com o lead agora. É a
     única forma correta: o lead que ela atendeu e repassou não está mais na
     conta dela, então contar por `assigned_to` apagaria quase todo o trabalho
     dela do relatório.

     A primeira mensagem enviada de cada conversa diz quem fez esse contato e a
     que horas — que é exatamente o indicador dela. */
  const sdrs = veEquipe(req.user)
    ? noAlcance(req.user, db.prepare(`SELECT u.id,u.name FROM users u WHERE u.org_id=? AND u.role='sdr' AND u.status='ativo'${semMaster("u")} ORDER BY u.name`).all(req.user.org_id))
    : db.prepare("SELECT id,name FROM users WHERE id=? AND role='sdr'").all(req.user.id);

  /* Por LEAD, filtrado por imobiliária — a busca varria TODAS as contas
     antes de cruzar com `leads` (que aí já é só desta imobiliária); o
     resultado final não vazava dado de outra casa, mas lia mensagem alheia
     à toa. Ganhou também `lead_criado`, para a espera poder ser calculada
     sem uma segunda consulta. */
  /* Só os leads que esta leitura precisa (28/09/2026, teste de carga): os do
     período (para `sem_contato`) e os que tiveram mensagem da equipe no
     período — o primeiro contato de um lead só cai no período se ele teve
     mensagem no período. Varrer todas as mensagens enviadas da casa custava
     meio segundo por relatório numa imobiliária com 500 mil mensagens. O
     resultado é o mesmo: para cada lead escolhido, o MIN continua sendo de
     todas as mensagens dele. */
  const candidatos = new Set(leads.map(l => l.id));
  for (const r of db.prepare(`SELECT DISTINCT m.lead_id FROM messages m JOIN users u ON u.id = m.from_user_id
      WHERE u.org_id = ? AND m.direction = 'out' AND m.created_at BETWEEN ? AND ?`).all(req.user.org_id, de, ate))
    candidatos.add(r.lead_id);
  const primeiroContato = emLotes([...candidatos], (marcas, lote) => db.prepare(`
    SELECT m.lead_id, m.from_user_id, MIN(m.created_at) AS quando, l.created_at AS lead_criado
    FROM messages m JOIN leads l ON l.id = m.lead_id
    WHERE m.lead_id IN (${marcas}) AND l.org_id = ? AND m.direction='out' AND m.from_user_id IS NOT NULL
    GROUP BY m.lead_id`).all(...lote, req.user.org_id));
  const porLead = new Map(primeiroContato.map(x => [x.lead_id, x]));

  const atendimento = sdrs.map(u => {
    /* "PRIMEIRO CONTATO" e "1ª RESPOSTA" pela data do CONTATO, não pela data
       em que o lead nasceu — mesma família de bug do bloco de cima: filtrar
       pela coorte do lead (`leads`, criado no período) fazia a atendente que
       falou HOJE com um lead criado há 3 dias sumir do "hoje" dela. */
    const contatosDela = primeiroContato.filter(x => x.from_user_id === u.id && x.quando >= de && x.quando <= ate);
    const esperas = contatosDela.map(x => (x.quando - x.lead_criado) / 60000).filter(n => n >= 0);
    /* "RECEBIDOS" e "REPASSADOS" pelo mesmo histórico de eventos do bloco de
       cima — não pelo estado atual do lead. É a correção direta do relato
       do Ali: "se é transferido cinco leads para o corretor, identifica que
       só foi transferido um". O número antigo só contava um lead como
       "repassado" se ele AINDA estivesse com outra pessoa no instante em
       que o relatório foi aberto — um lead devolvido à fila (sem dono agora)
       ou repassado de novo por engano desaparecia da conta, mesmo o repasse
       original tendo acontecido dentro do período pedido. */
    // A atendente: quem PASSOU pela mão dela (o trabalho dela é passar adiante).
    const recebidosEventos = passagensEm(eventos, u.id, de, ate);
    const repassadosEventos = noPeriodo(eventos.perdidos, u.id, de, ate);
    const naFila = leads.filter(l => !l.assigned_to);
    return {
      id: u.id, nome: u.name, papel: "sdr",
      recebidos: recebidosEventos.length,
      primeiro_contato: contatosDela.length,
      primeira_resposta_mediana_min: mediana(esperas) ?? 0,
      // Sem resposta: entrou no período, ninguém falou, e ainda está na fila
      // ou com ela. Continua de COORTE de propósito — mesma pergunta de
      // `por_etapa`/`agendamentos`: "dos que chegaram agora, quantos ainda
      // não tiveram um primeiro toque". `porLead` aqui só confere SE alguém
      // já falou, não quando, então não é afetado pela mesma armadilha.
      sem_contato: leads.filter(l => !porLead.get(l.id) && (!l.assigned_to || l.assigned_to === u.id)).length,
      repassados: repassadosEventos.length,
      com_ela: leads.filter(l => l.assigned_to === u.id).length,
      na_fila: naFila.length,
    };
  });

  res.json({ periodo: { de, ate }, total, atendentes: linhas, atendimento });
});

const inicioDoDia = (s) => new Date(`${s}T00:00:00`).getTime();
const fimDoDia = (s) => new Date(`${s}T23:59:59.999`).getTime();

/* O PERÍODO DAS TRÊS TELAS É UM SÓ (25/09/2026). Painel e Operação mandam um
   atalho (?periodo=mes) resolvido no servidor por `resolverPeriodo`; Relatórios
   mandava datas próprias e abria em "últimos 30 dias" enquanto as outras
   abriam em "este mês" — a mesma palavra "Vendas" dava dois números. Agora
   Relatórios manda o mesmo atalho e cai na MESMA função. ?de=&ate= continua
   valendo (o "Escolher datas" e quem já chamava assim). */
/* Indicadores do SDR (31/10/2026, services/sdr.js). A mesma régua do Score:
   quem supervisiona (gestão e atendente) vê a equipe; o corretor não. */
r.get("/sdr", (req, res) => {
  if (!veRelatoriosDaEquipe(req.user)) return res.status(403).json({ error: "Este relatório é da supervisão." });
  const { de, ate } = intervaloDaQuery(req.query);
  const base = indicadoresDoSdr(req.user.org_id, de, ate);
  /* Com a fila pela primeira etapa ligada (só nas contas que o master liga),
     vai também o resultado CONSOLIDADO — um bloco só, com a lista de leads
     por trás de cada número (services/fila-etapa.js). */
  /* O gerente não vê o pré-atendimento da casa (fila, IA, atendentes de fora
     da gerência): só as atendentes que estão na gerência dele, se houver. */
  if (alcanceDe(req.user).gerente) {
    const pp = noAlcance(req.user, base.por_pessoa || []);
    const soma = (k) => pp.reduce((n, p) => n + (p[k] || 0), 0);
    return res.json({ ...base, por_pessoa: pp, por_origem: [], tem_atendente: pp.length > 0,
      total: Object.fromEntries(Object.keys(base.total || {}).map(k => [k, soma(k)])) });
  }
  if (filaPorEtapaLigada(req.user.org_id)) base.consolidado = sdrConsolidado(req.user.org_id, de, ate);
  res.json(base);
});

/* ALCANCE (28/11/2026, services/acesso.js): quem tem regra de escopo vê nos
   relatórios só as pessoas do alcance dele. Sem regra, nada muda. */
const veEquipe = (u) => veRelatoriosDaEquipe(u) || alcanceDe(u).tipo !== "proprio";
function noAlcance(u, lista) {
  const a = alcanceDe(u);
  if (!a.ids || (!a.explicito && veRelatoriosDaEquipe(u))) return lista;
  return lista.filter(p => a.ids.has(p.id));
}

function intervaloDaQuery(q) {
  if (q.periodo && q.periodo !== "custom") {
    const p = resolverPeriodo({ periodo: q.periodo });
    return { de: p.de, ate: p.ate };
  }
  const ate = q.ate ? fimDoDia(q.ate) : Date.now();
  const de = q.de ? inicioDoDia(q.de) : ate - 30 * 86400000;
  return { de, ate };
}
// `pct` vem do score.js: uma conta só, para os dois não divergirem de novo.
// Score de performance da equipe. Só gestão: é material de decisão sobre
// pessoas, não painel de auto-avaliação do corretor.
r.get("/score", (req, res) => {
  if (!veEquipe(req.user)) return res.status(403).json({ error: "Sem permissão" });

  /* Aceita o MESMO intervalo da tela de Relatórios (?de=&ate=). É o que faz o
     score bater com a tabela logo acima dele: antes o score olhava "últimos 90
     dias" enquanto a tela olhava o mês escolhido, e os dois números certos
     descreviam pedaços diferentes do tempo.

     ?dias= continua valendo para quem já chamava assim. */
  const atalho = req.query.periodo && req.query.periodo !== "custom";
  const temIntervalo = atalho || req.query.de || req.query.ate;
  const ate = atalho ? intervaloDaQuery(req.query).ate : req.query.ate ? fimDoDia(req.query.ate) : Date.now();
  const de = atalho ? intervaloDaQuery(req.query).de : req.query.de ? inicioDoDia(req.query.de) : null;
  if (temIntervalo && (!isFinite(de) || !isFinite(ate)))
    return res.status(400).json({ error: "Período inválido." });

  const dias = Math.min(365, Math.max(7, Number(req.query.dias) || 90));
  const periodo = temIntervalo ? { de: de ?? (ate - dias * 86400000), ate } : dias;
  // A posição no ranking continua sendo a da equipe inteira; a lista mostra só quem está no alcance.
  const equipe = noAlcance(req.user, ranking(req.user.org_id, periodo));
  /* Os indicadores que faltavam para os 19 (CETRO 17.2) e a pontuação livre. */
  const per = typeof periodo === "object" ? periodo : { de: Date.now() - dias * 86400000, ate: Date.now() };
  const extras = extrasDaEquipe(req.user.org_id, equipe.map(m => m.id), per.de, Math.min(per.ate, Date.now()));
  const pontos = configDePontos(req.user.org_id);
  for (const m of equipe) {
    Object.assign(m, extras[m.id] || {});
    m.participa = !pontos.participantes || pontos.participantes.includes(m.id);
    m.pontos = pontos.ligada && m.participa ? pontosDe(m, pontos.pesos) : null;
  }

  res.json({
    indicadores: INDICADORES.map(([chave, nome, unidade, pontuavel]) => ({ chave, nome, unidade, pontuavel })),
    pontuacao: pontos,
    dias,
    periodo: typeof periodo === "object" ? periodo : { de: Date.now() - dias * 86400000, ate: Date.now() },
    // A régua vai junto: relatório de reunião sem a definição de cada número
    // não se sustenta na primeira pergunta.
    componentes: COMPONENTES_DO_SCORE,
    equipe,
  });
});

/* A pontuação livre (CETRO 17.3): lê quem vê o score; grava o gestor. */
r.get("/score/pontos", (req, res) => {
  if (!veRelatoriosDaEquipe(req.user)) return res.status(403).json({ error: "Sem permissão" });
  res.json({ ...configDePontos(req.user.org_id), indicadores: INDICADORES.map(([chave, nome, unidade, pontuavel]) => ({ chave, nome, unidade, pontuavel })) });
});
r.put("/score/pontos", roles("adm"), (req, res) => {
  const r2 = salvarPontos(req.user.org_id, req.user.id, req.body || {});
  if (r2.erro) return res.status(400).json({ error: r2.erro });
  res.json(r2);
});

/* A ORDEM DOS CARTÕES (25/11/2026): uma por operação. Lê toda a equipe (o
   corretor também vê os cartões do próprio relatório); grava o gestor. A
   lista guardada é a ordem; chave desconhecida é descartada, e lista vazia
   volta ao padrão. */
export const CARTOES = {
  // "Perdidos por consequência" é só do relatório individual (25/11/2026, Ali).
  visao: ["recebidos", "etapa_inicial", "atendidos", "resposta", "responderam", "qualificados"],
  pessoa: ["recebidos", "atendidos", "perdidos_consequencia", "qualificados", "agendados", "visitas", "vendas", "perdidos", "perdidos_outro"],
};
function cartoesDa(orgId) {
  let v = {};
  try { v = JSON.parse(db.prepare("SELECT cartoes_json FROM orgs WHERE id=?").get(orgId)?.cartoes_json || "{}") || {}; } catch {}
  const out = {};
  for (const [grupo, todos] of Object.entries(CARTOES)) {
    const lista = Array.isArray(v[grupo]) ? v[grupo].filter(k => todos.includes(k)) : [];
    out[grupo] = { ordem: lista.length ? lista : todos, personalizado: lista.length > 0, todos };
  }
  return out;
}
/* O PADRÃO DO PAINEL DA CONTA (22/12/2026): os indicadores que a conta toda vê
   quando a pessoa não escolheu os dela. Quem monta é o gestor (ou o assistente,
   na montagem de uma conta de outro ramo). Lista vazia volta ao padrão do CETRO. */
r.put("/painel-padrao", roles("adm"), (req, res) => {
  const veio = req.body?.kpis;
  if (veio !== null && !Array.isArray(veio)) return res.status(400).json({ error: "Envie a lista de indicadores." });
  const lista = Array.isArray(veio) ? [...new Set(veio.filter(k => KPIS_PAINEL.includes(k)))] : [];
  db.prepare("UPDATE orgs SET painel_kpis = ? WHERE id = ?").run(lista.length ? JSON.stringify(lista) : null, req.user.org_id);
  res.json({ painel_kpis: lista.length ? lista : null, todos: KPIS_PAINEL });
});
r.get("/cartoes", (req, res) => res.json(cartoesDa(req.user.org_id)));
r.put("/cartoes", roles("adm"), (req, res) => {
  const b = req.body || {};
  const atual = cartoesDa(req.user.org_id);
  const novo = {};
  for (const [grupo, todos] of Object.entries(CARTOES)) {
    const veio = b[grupo];
    if (veio === null) continue; // volta ao padrão
    if (veio === undefined) { if (atual[grupo].personalizado) novo[grupo] = atual[grupo].ordem; continue; }
    if (!Array.isArray(veio)) return res.status(400).json({ error: "Envie a lista de cartões na ordem." });
    const limpa = [...new Set(veio)].filter(k => todos.includes(k));
    if (!limpa.length) return res.status(400).json({ error: "Deixe pelo menos um cartão à mostra." });
    novo[grupo] = limpa;
  }
  db.prepare("UPDATE orgs SET cartoes_json=? WHERE id=?").run(Object.keys(novo).length ? JSON.stringify(novo) : null, req.user.org_id);
  res.json(cartoesDa(req.user.org_id));
});

// Para quem mandar este lead. Vale só enquanto ele não está com um corretor —
// depois de direcionado, recomendar de novo seria convidar ao troca-troca.
r.get("/recomendacao/:leadId", (req, res) => {
  if (!supervisiona(req.user)) return res.status(403).json({ error: "Sem permissão" });
  const lead = db.prepare("SELECT * FROM leads WHERE id=? AND org_id=?").get(req.params.leadId, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  const dono = lead.assigned_to
    ? db.prepare("SELECT role FROM users WHERE id=?").get(lead.assigned_to) : null;
  if (dono && dono.role === "corretor") return res.json({ situacao: "ja_direcionado" });
  res.json(recomendar(req.user.org_id, lead));
});

// Painel de recomendações: o que merece decisão do gestor agora.
r.get("/recomendacoes", (req, res) => {
  if (!supervisiona(req.user)) return res.status(403).json({ error: "Sem permissão" });
  res.json(recomendacoes(req.user.org_id, Number(req.query.limite) || 8, alcanceDe(req.user)));
});

export default r;
