import db from "../db.js";
import { randomUUID } from "crypto";
import { mesesPagos, planoPorId } from "./planos.js";
import { provedorDe } from "./cobranca.js";

/* Assinatura mensal e bloqueio por atraso.

   O estado é CALCULADO a partir da data de vencimento, não guardado como um
   "bloqueado: sim". Guardar o bloqueio exigiria alguém rodando todo dia para
   virar a chave — e no dia em que esse alguém falhasse, ou o cliente ficaria
   preso depois de pagar, ou usaria de graça por meses. Calculando, a resposta
   está sempre certa mesmo que nada rode.

   Regras combinadas com o Ali:
   - sem vence_em, não há cobrança: usa livre. Sistema que se tranca por falta
     de configuração é armadilha, não trava de segurança
   - aviso a partir de 3 dias antes do vencimento
   - vencido, ainda funciona durante a carência (5 dias por padrão): boleto
     compensa em dois dias úteis e Pix cai no fim de semana
   - passada a carência, bloqueia a TELA — nunca a entrada de leads */

const DIA = 86400000;
export const AVISO_ANTES = 3;

/* QUANTOS DIAS DURA O TESTE GRÁTIS (04/10/2026, pedido do Ali: "preciso que
   seja 7 dias de teste e não 14"). Um número só, para o cadastro do site, o
   hub, o cartão confirmado e as frases da tela — eram quatro cópias de 14.
   Mudar aqui vale para as contas NOVAS; quem já está no teste mantém a data
   que recebeu. O site de vendas e as páginas públicas escrevem o número no
   texto: mudou aqui, mudam lá também. */
export const TRIAL_DIAS = 7;

// Meia-noite do dia, para a conta ser em dias inteiros e não em horas.
const meiaNoite = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/* Dono da conta — quem enxerga a mensalidade.

   O CRM pode ter mais de um gestor (papel 'adm'), e faz sentido: quem cuida da
   equipe não é necessariamente quem paga o sistema. Valor, histórico de
   pagamentos e dados de cobrança são do dono, e só dele.

   Sem dono definido (banco anterior a esta coluna), assume o gestor mais
   antigo. Deixar sem dono faria a tela sumir para todo mundo. */
export function donoDa(orgId) {
  const org = db.prepare("SELECT dono_user_id FROM orgs WHERE id = ?").get(orgId);
  if (org && org.dono_user_id) return org.dono_user_id;
  const primeiro = db.prepare(
    "SELECT id FROM users WHERE org_id = ? AND role = 'adm' ORDER BY created_at LIMIT 1").get(orgId);
  return primeiro ? primeiro.id : null;
}
export function ehDono(orgId, userId) {
  if (!userId) return false;
  /* O master é quem cobra a mensalidade de todas as imobiliárias, então é
     titular em qualquer uma — inclusive nas que ele nem pertence. Sem isto,
     trocar de imobiliária no hub deixava a tela de cobrança fora do alcance
     de quem emite a cobrança. */
  const u = db.prepare("SELECT master FROM users WHERE id = ?").get(userId);
  if (u && u.master) return true;
  return donoDa(orgId) === userId;
}

export const somaMeses = (ms, n) => { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); };

/* Recalcula o vencimento a partir da base e dos MESES pagos.

   Era a quantidade de pagamentos: cada linha valia um mês. Funcionava enquanto
   todo plano fosse mensal, e quebrou no semestral do corretor autônomo — uma
   cobrança de seis meses empurrava a data trinta dias, e quem pagou meio ano
   era bloqueado no mês seguinte. Agora cada linha diz quantos meses comprou
   (`pagamentos.meses`), e a soma é que manda; linha antiga, sem o campo, vale
   1, que é o que ela sempre valeu.

   O que não mudou é o mais importante: continua sendo uma conta feita do zero
   a cada chamada, então apagar um pagamento traz a data de volta sozinho e
   mexer em qualquer ordem dá no mesmo. */
export function recalcularVencimento(orgId) {
  const org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  if (!org) return null;
  const base = org.vence_base || org.vence_em;
  if (!base) return null;
  const { n } = db.prepare(
    "SELECT COALESCE(SUM(COALESCE(meses,1)),0) n FROM pagamentos WHERE org_id = ?").get(orgId);
  const ultimo = db.prepare("SELECT MAX(pago_em) m FROM pagamentos WHERE org_id = ?").get(orgId).m;
  const vence = somaMeses(base, n);
  db.prepare("UPDATE orgs SET vence_em = ?, vence_base = ?, ultimo_pagamento_em = ? WHERE id = ?")
    .run(vence, base, ultimo || null, orgId);
  return vence;
}

/* Data que veio de um <input type="date"> ("2026-08-10"). O meio-dia evita o
   clássico: interpretada como UTC, ela vira o dia ANTERIOR em Recife. */
export const dataDoFormulario = (v) => {
  if (!v) return null;
  const s = String(v).trim();
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T12:00:00" : s).getTime();
};

/* A BASE QUE FAZ O VENCIMENTO FICAR NA DATA ESCOLHIDA. O vencimento é a base
   mais os meses pagos (`recalcularVencimento`), então dizer "vence dia X" é
   recuar a base pelos MESES pagos — somados, não contados: uma cobrança
   semestral vale seis. Contar linhas deixaria a data seis meses errada no
   próximo recálculo. */
export function baseParaVencimento(orgId, vence) {
  const { n } = db.prepare("SELECT COALESCE(SUM(COALESCE(meses,1)),0) n FROM pagamentos WHERE org_id = ?").get(orgId);
  const d = new Date(vence); d.setMonth(d.getMonth() - n);
  return d.getTime();
}

/* VENCIMENTO E TOLERÂNCIA DEFINIDOS PELO CONHUB (05/10/2026, pedido do Ali:
   "a Conecta só deve ser cobrada a partir do dia 10 de novembro… se até essa
   data não tiver cadastro do cartão… pode bloquear o acesso até o
   pagamento"). Só o master chama (hub). `vence_em` nulo apaga a data — a
   conta deixa de ter vencimento e não trava por mensalidade. A tolerância
   (`dias_carencia`) é quantos dias depois do vencimento a conta ainda abre;
   0 trava no dia seguinte. Não mexe em nada no provedor: a assinatura já
   ligada no cartão continua cobrando na data dela. */
export function definirVencimento(orgId, { vence_em, dias_carencia, valor_mensal } = {}) {
  const org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  if (!org) return null;
  const sets = [], vals = [];
  if (vence_em !== undefined) {
    sets.push("vence_em = ?", "vence_base = ?");
    vals.push(vence_em || null, vence_em ? baseParaVencimento(orgId, vence_em) : null);
    /* UMA DATA DADA PELO CONHUB PASSA A MANDAR (05/10/2026, a Conecta travou:
       alguém cancelou a assinatura do Asaas com o pago vencido em 01/10, e
       salvar 10/11 aqui não mudava nada). Três coisas mandavam mais que o
       vencimento e são desfeitas aqui, porque o master está dizendo de novo
       como esta conta é cobrada: o cancelamento (`cancelado_em`, que limita o
       acesso ao que já foi pago), o aviso de cancelado do provedor
       (`assinatura_status`) e um teste antigo (`trial_ate`, que sem pagamento
       registrado vale antes do vencimento). Nenhuma cobrança é recriada. */
    if (vence_em) {
      /* A assinatura que o cancelamento derrubou no provedor está morta; o id
         dela fica de fora. Sem isto, a mensalidade combinada diria "já está
         ligada" e o cliente não teria como ligar a nova — e um aviso atrasado
         de "cancelada" daquela assinatura travaria a conta de novo. */
      if (org.cancelado_em) {
        if (provedorDe(org) === "pagarme") sets.push("pagarme_subscription_id = NULL");
        else sets.push("asaas_subscription_id = NULL");
      }
      sets.push("cancelado_em = NULL", "trial_ate = NULL",
        "assinatura_status = CASE WHEN assinatura_status = 'cancelado' THEN NULL ELSE assinatura_status END");
    }
  }
  if (dias_carencia !== undefined) { sets.push("dias_carencia = ?"); vals.push(dias_carencia); }
  // O valor combinado com o cliente (05/10/2026, pedido do Ali: "definir o
  // valor da mensalidade para clientes especiais"). Só o master chega aqui.
  if (valor_mensal !== undefined) { sets.push("valor_mensal = ?"); vals.push(valor_mensal); }
  if (sets.length) db.prepare(`UPDATE orgs SET ${sets.join(", ")} WHERE id = ?`).run(...vals, orgId);
  return db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
}

export const listarPagamentos = (orgId) =>
  db.prepare("SELECT * FROM pagamentos WHERE org_id = ? ORDER BY pago_em DESC").all(orgId);

/* LIBERADO PELO MASTER (27/09/2026, pedido do Ali: "liberar quanto tempo eu
   quisesse, sem anular nada no sistema").

   Antes, liberar só empurrava `trial_ate` — e isso só vale para quem nunca
   pagou E já tem cartão. Em conta que já pagou alguma vez, ou que veio do site
   e ainda não cadastrou cartão, o botão respondia "ok" e a conta continuava
   travada: botão que não faz nada.

   `liberado_ate` fica POR CIMA do cálculo: só entra quando a régua normal
   travaria (ou avisaria de atraso). Conta em dia ou em teste continua dizendo
   o que diz — liberar um cliente que paga em dia não pode esconder dele o
   próprio vencimento. Nada de pagamento, plano ou Asaas é tocado; vencida a
   data, a conta volta à régua de sempre sozinha. */
const TRAVARIA = new Set(["bloqueado", "aguardando_cartao", "atrasado"]);

export function situacao(orgId, opcoes = {}) {
  const s = situacaoDaCobranca(orgId, opcoes);
  if (!TRAVARIA.has(s.status)) return s;
  const org = db.prepare("SELECT liberado_ate FROM orgs WHERE id = ?").get(orgId);
  if (!org || !org.liberado_ate) return s;
  const faltam = Math.round((meiaNoite(org.liberado_ate) - meiaNoite(Date.now())) / DIA);
  if (faltam < 0) return s;
  return { ...s, status: "liberado", cobranca: false, liberado_ate: org.liberado_ate, dias: faltam,
    motivo: undefined, atraso: undefined, restam: undefined };
}

function situacaoDaCobranca(orgId, { dono = true } = {}) {
  const org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  if (!org) return { status: "ativo", cobranca: false, dono };
  /* O ambiente interno do CETRO não é cliente: sem mensalidade, sem teste,
     sem trava. Se esta conta travasse, o suporte e o comercial parariam
     junto — e não há ninguém de fora para liberar. */
  if (org.tipo === "interna") return { status: "ativo", cobranca: false, dono, interna: true };
  /* CONTA PARCEIRA (11/11/2026, pedido do Ali para a Reserva Real do Rio:
     uma conta só para a gestão do atendimento dos corretores parceiros).
     O master marca no hub; não tem mensalidade, cartão nem teste, e não trava. */
  if (org.parceira) return { status: "ativo", cobranca: false, dono, parceira: true };

  /* Para quem não é o dono, sai só o que a tela de bloqueio precisa: em que
     estado está e desde quando. Valor, plano e link de pagamento não são
     assunto do outro gestor nem do corretor. */
  /* Qual plano de prateleira está valendo. Só do autônomo, e só para o dono:
     é o que a tela de gerenciar assinatura marca como "seu plano atual". */
  const escolhido = planoPorId(org.plano_id);
  /* Cancelada pelo cliente: o acesso vai até o que já foi pago — o fim do
     teste (se nada foi pago) ou o vencimento. Passada a data, trava sem a
     carência de atraso: não há cobrança pendente a esperar. */
  const pagosAqui = db.prepare("SELECT COUNT(*) n FROM pagamentos WHERE org_id = ?").get(orgId).n;
  const acessoAte = org.cancelado_em ? ((!pagosAqui && org.trial_ate) || org.vence_em || null) : null;
  const conforme = (s) => dono
    ? { ...s, dono, plano_id: org.plano_id || null,
        cancelada_em: org.cancelado_em || null, acesso_ate: acessoAte,
        plano_nome: escolhido ? escolhido.nome : null,
        plano_renova: escolhido ? escolhido.forma === "assinatura" : null }
    : {
    status: s.status, cobranca: s.cobranca, dono, motivo: s.motivo, teste: s.teste,
    dias: s.dias, atraso: s.atraso, restam: s.restam, carencia: s.carencia,
  };

  if (org.cancelado_em && (!acessoAte || meiaNoite(acessoAte) < meiaNoite(Date.now())))
    return conforme({ status: "bloqueado", cobranca: true, motivo: "Assinatura cancelada. Para voltar, escolha um plano.",
      plano: org.plano, valor: org.valor_mensal });

  if (org.assinatura_status === "cancelado")
    return conforme({ status: "bloqueado", cobranca: true, motivo: "Assinatura cancelada.", plano: org.plano, valor: org.valor_mensal, link: org.link_pagamento });

  /* CARTÃO OBRIGATÓRIO ANTES DE O TESTE COMEÇAR (22/09/2026, pedido do Ali:
     "sim temos um teste de 14 dias mas precisa SIM cadastrar o cartão de
     crédito"). Só vale para quem entrou pela porta PÚBLICA (`exige_cartao`)
     — conta que o Ali cria na mão no hub continua exatamente como sempre foi,
     sem essa trava no meio de uma venda já conversada.

     Fica ANTES do bloco de teste de propósito: aqui o teste ainda nem
     começou de verdade. `trial_ate` só é gravado quando o Asaas confirma que
     um cartão foi anexado (ver GET /assinatura em assinatura.routes.js, que
     é quem escreve `cartao_confirmado_em`) — nunca no cadastro nem no
     set-password. Enquanto isso não acontece, a tela é a MESMA de quem está
     com a mensalidade atrasada (`Bloqueado`, no frontend); só o motivo muda,
     e é dali mesmo que a pessoa escolhe o plano e vai para a fatura da
     Asaas — o mesmo caminho de sempre para contratar.

     `pagos` como rede de segurança: se por algum motivo já existe pagamento
     registrado (o webhook de "pago" chegou antes do de "cartão anexado",
     por exemplo), o cartão obviamente existe — pagamento nenhum acontece
     sem um — e não faz sentido continuar pedindo o que já está resolvido. */
  if (org.exige_cartao && !org.cartao_confirmado_em) {
    const pagos = db.prepare("SELECT COUNT(*) n FROM pagamentos WHERE org_id = ?").get(orgId).n;
    if (!pagos)
      return conforme({ status: "aguardando_cartao", cobranca: true,
        plano: org.plano, valor: org.valor_mensal, link: org.link_pagamento,
        motivo: `Cadastre um cartão de crédito para começar o seu teste de ${org.correspondente ? 90 : TRIAL_DIAS} dias grátis.` });
  }

  /* O TESTE GRÁTIS, que é um estado só do corretor autônomo.

     Ele reaproveita a máquina de vencimento em vez de inventar outra: o fim do
     teste É o primeiro vencimento. A diferença está no que a tela diz — "faltam
     9 dias de teste" não é a mesma frase que "sua mensalidade vence em 9 dias",
     e quem está experimentando precisa da primeira.

     Assim que entra o primeiro pagamento o teste acaba de ser assunto: a conta
     passa a ser uma assinatura comum, com a mesma régua de todas as outras. */
  if (org.trial_ate) {
    const pagos = db.prepare("SELECT COUNT(*) n FROM pagamentos WHERE org_id = ?").get(orgId).n;
    if (!pagos) {
      const faltam = Math.ceil((meiaNoite(org.trial_ate) - meiaNoite(Date.now())) / DIA);
      if (faltam >= 0)
        return conforme({ status: "teste", cobranca: true, teste: true, dias: faltam,
          vence_em: org.trial_ate, plano: org.plano, valor: org.valor_mensal, link: org.link_pagamento });
      return conforme({ status: "bloqueado", cobranca: true, teste: true, atraso: -faltam,
        vence_em: org.trial_ate, plano: org.plano, valor: org.valor_mensal, link: org.link_pagamento,
        motivo: "O teste grátis terminou." });
    }
  }

  if (!org.vence_em) return conforme({ status: "ativo", cobranca: false });

  const dias = Math.round((meiaNoite(org.vence_em) - meiaNoite(Date.now())) / DIA);
  const carencia = org.dias_carencia == null ? 5 : org.dias_carencia;
  const base = {
    cobranca: true, plano: org.plano, valor: org.valor_mensal,
    vence_em: org.vence_em, dias, carencia, link: org.link_pagamento,
    ultimo_pagamento_em: org.ultimo_pagamento_em,
  };

  if (dias >= 0) return conforme({ ...base, status: dias <= AVISO_ANTES ? "vence_em_breve" : "ativo" });
  const atraso = -dias;
  if (atraso <= carencia)
    return conforme({ ...base, status: "atrasado", atraso, restam: carencia - atraso });
  return conforme({ ...base, status: "bloqueado", atraso, motivo: `Mensalidade em atraso há ${atraso} dias.` });
}

export const bloqueada = (orgId) => situacao(orgId).status === "bloqueado";

/* Registra o pagamento: grava a linha no histórico e recalcula o vencimento.

   Usar a data do vencimento como base (e não "hoje") mantém o dia fixo: quem
   vence dia 10 continua vencendo dia 10, mesmo pagando com atraso.

   Pagamento do Asaas traz o id da cobrança. Ele evita a linha repetida quando
   o Asaas manda PAYMENT_CONFIRMED e PAYMENT_RECEIVED da mesma fatura — que
   antes empurrava o vencimento dois meses de uma vez. */
export function registrarPagamento(orgId, { quando = Date.now(), link = null, valor = null, origem = "manual", asaasId = null, obs = null, meses = null } = {}) {
  const org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  if (!org) return null;

  if (asaasId) {
    const jaTem = db.prepare("SELECT 1 FROM pagamentos WHERE org_id = ? AND asaas_payment_id = ?").get(orgId, asaasId);
    if (jaTem) return org.vence_em;
  }

  // Primeira baixa num plano que ainda não tinha base: a base é o vencimento
  // atual, ou hoje se nem isso foi configurado.
  if (!org.vence_base)
    db.prepare("UPDATE orgs SET vence_base = ? WHERE id = ?").run(org.vence_em || quando, orgId);

  const quanto = valor != null ? Number(valor) : (org.valor_mensal ?? null);
  /* Quantos meses este pagamento comprou. Quem chama pode dizer; quando não
     diz, o plano da conta responde a partir do valor (services/planos.js), e
     sem plano vale 1 — a regra de sempre. */
  const compra = meses != null ? Math.max(1, Math.round(Number(meses)))
    : mesesPagos(org.plano_id, quanto);

  db.prepare(`INSERT INTO pagamentos (id,org_id,valor,pago_em,origem,asaas_payment_id,obs,meses,created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`).run("pg_" + randomUUID(), orgId,
    quanto, quando, origem, asaasId, obs, compra, Date.now());

  db.prepare("UPDATE orgs SET assinatura_status = 'pago', link_pagamento = ? WHERE id = ?").run(link, orgId);
  return recalcularVencimento(orgId);
}

/* Apaga um pagamento lançado por engano. O vencimento volta um mês sozinho —
   é o recálculo que cuida disso, não uma subtração feita aqui. */
export function apagarPagamento(orgId, pagamentoId) {
  const alvo = db.prepare("SELECT * FROM pagamentos WHERE id = ? AND org_id = ?").get(pagamentoId, orgId);
  if (!alvo) return { ok: false, error: "Pagamento não encontrado." };
  db.prepare("DELETE FROM pagamentos WHERE id = ?").run(pagamentoId);
  // Sem pagamento nenhum sobrando, o estado 'pago' deixa de fazer sentido.
  const { n } = db.prepare("SELECT COUNT(*) n FROM pagamentos WHERE org_id = ?").get(orgId);
  if (!n) db.prepare("UPDATE orgs SET assinatura_status = NULL WHERE id = ?").run(orgId);
  return { ok: true, vence_em: recalcularVencimento(orgId) };
}

// Corrige data ou valor de um pagamento já lançado.
export function editarPagamento(orgId, pagamentoId, { pago_em, valor, obs }) {
  const alvo = db.prepare("SELECT * FROM pagamentos WHERE id = ? AND org_id = ?").get(pagamentoId, orgId);
  if (!alvo) return { ok: false, error: "Pagamento não encontrado." };
  const novoValor = valor != null && valor !== "" ? Number(valor) : alvo.valor;
  /* Corrigir o valor tem que corrigir os meses junto. Sem isto, trocar uma
     cobrança semestral lançada errado por uma mensal deixava o vencimento seis
     meses à frente do que foi pago — e a conta ficaria liberada de graça. */
  const org = db.prepare("SELECT plano_id FROM orgs WHERE id = ?").get(orgId);
  const meses = novoValor !== alvo.valor ? mesesPagos(org?.plano_id, novoValor) : (alvo.meses ?? 1);
  db.prepare("UPDATE pagamentos SET pago_em = ?, valor = ?, obs = ?, meses = ? WHERE id = ?").run(
    pago_em != null && isFinite(pago_em) ? Number(pago_em) : alvo.pago_em,
    novoValor, obs !== undefined ? obs : alvo.obs, meses, pagamentoId);
  return { ok: true, vence_em: recalcularVencimento(orgId) };
}

export function marcarAtraso(orgId, link) {
  db.prepare("UPDATE orgs SET assinatura_status = 'atrasado', link_pagamento = COALESCE(?, link_pagamento) WHERE id = ?")
    .run(link || null, orgId);
}

/* Porteiro. Responde 402 (pagamento necessário) quando a conta está bloqueada.

   O que NUNCA passa por aqui, e é de propósito:
   - os webhooks da Meta e da Orkesio, que continuam gravando lead. Lead que
     chega com o sistema bloqueado e não é gravado está perdido para sempre, e
     a imobiliária pagaria a conta de um erro nosso
   - a exportação da base: bloquear o acesso de alguém aos próprios dados de
     clientes é problema jurídico, não só comercial
   - a própria rota da assinatura, senão a tela de bloqueio não carregaria */
export function porteiro(req, res, next) {
  if (!req.user || !req.user.org_id) return next();
  /* O master passa. É ele quem trava e quem libera a conta, e a única razão de
     entrar numa conta travada é justamente olhar o que há dentro dela — o
     cliente ligou dizendo que parou, ou pagou e quer conferir. Barrado aqui,
     ele veria as mesmas telas vazias que o cliente vê e não teria como ajudar.

     Confere no BANCO, e não no crachá: o token dura 30 dias, então um master
     despromovido hoje continuaria entrando em conta bloqueada por um mês. */
  const eu = db.prepare("SELECT master FROM users WHERE id = ?").get(req.user.id);
  if (eu && eu.master) return next();
  const s = situacao(req.user.org_id);
  // "aguardando_cartao" trava igual a "bloqueado" — é a mesma tela do
  // frontend, só o motivo muda (ver `situacao`, o bloco do cartão obrigatório).
  if (s.status !== "bloqueado" && s.status !== "aguardando_cartao") return next();
  res.status(402).json({
    error: s.motivo || "Assinatura em atraso.",
    bloqueado: true,
    link: s.link || null,
  });
}
