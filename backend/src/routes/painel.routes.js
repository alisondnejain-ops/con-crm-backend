/* API DO PAINEL DE GESTAO (28/08/2026).

   Quatro leituras, todas com os mesmos filtros: o painel, o funil de um
   pipeline, as campanhas e as opções que a tela oferece.

   SO QUEM SUPERVISIONA, com UMA exceção. O painel mostra a equipe inteira,
   quem está atrasado e quanto cada um produziu: isso é leitura de gestão, e
   abrir para todos transformaria o CRM num ranking público entre colegas —
   que é outra decisão, e não foi tomada.

   A exceção é `/funil/:pipelineId`, e o porquê está escrito lá embaixo. */

import { Router } from "express";
import { authRequired, roles, supervisiona, veRelatoriosDaEquipe } from "../auth.js";
import { alcanceDe, limitarResponsavel, pessoasNoAlcance, veFunilInteiro, donosDoFunilInteiro } from "../services/acesso.js";
import { metasDoFunil, salvarMetas } from "../services/metas-conversao.js";
import { painel, funil, campanhas, opcoesDeFiltro, atividades, resolverPeriodo, listaDeDonos, pessoasDoFiltro } from "../services/painel.js";
import { conferenciaDoFunil, funilDeConversao } from "../services/conversao.js";
import { funilComercial } from "../services/pipelines.js";
import { proximosPassos } from "../services/proximos-passos.js";
import { visaoGeral, metasDoPeriodo, metasConfig, salvarMeta, mesAtual, escopoDasMetas, metaNoEscopo } from "../services/painel-geral.js";

const r = Router();
r.use(authRequired);

const soGestao = (req, res, next) => supervisiona(req.user)
  ? next()
  : res.status(403).json({ error: "O painel de gestão é da supervisão." });

/* Os filtros chegam pela query e vão inteiros para o serviço. Cada rota é uma
   leitura diferente da MESMA peneira — foi o descasamento corrigido em
   13/08/2026 no score, quando duas telas usavam períodos diferentes e
   ninguém conseguia dizer qual número estava certo. */
const filtrosDe = (q) => ({
  periodo: q.periodo, de: q.de, ate: q.ate,
  pipeline_id: q.pipeline_id, stage_id: q.stage_id,
  // Uma pessoa continua indo como texto; várias viram lista (CETRO 04.1).
  responsavel: (() => { const l = listaDeDonos(q.responsavel); return l.length > 1 ? l : (l[0] || undefined); })(),
  origem: q.origem, source: q.source,
  campanha: q.campanha, campaign_id: q.campaign_id, produto_id: q.produto_id,
  // Só o funil de conversão lê: "criacao" = só leads criados no período.
  modo_funil: q.modo_funil === "criacao" ? "criacao" : undefined,
});

/* O filtro de pessoas limitado ao alcance de quem pergunta (28/11/2026). Sem
   regra de escopo, o alcance da supervisão é a operação e nada muda. */
const filtros = (req) => {
  const f = filtrosDe(req.query);
  // Funil visto inteiro (08/12/2026): com ele no filtro, os números são do funil todo — os mesmos do Kanban.
  if (supervisiona(req.user)) f.responsavel = veFunilInteiro(req.user, f.pipeline_id) ? doFunilInteiro(req.user, f.responsavel) : limitarResponsavel(req.user, f.responsavel);
  return f;
};
/* Funil visto inteiro: a gerência, as atendentes e a fila — nunca a equipe de outro gerente. */
const doFunilInteiro = (user, atual) => {
  const pode = new Set(donosDoFunilInteiro(user));
  const pedido = (Array.isArray(atual) ? atual : String(atual || "").split(",")).map(x => String(x).trim()).filter(Boolean);
  let l = pedido.filter(x => pode.has(x));
  if (!l.length) l = [...pode];
  return l.length === 1 ? l[0] : l;
};
const veEquipe = (u) => veRelatoriosDaEquipe(u) || alcanceDe(u).tipo !== "proprio";

/* "Chegaram a <primeira etapa comercial>" na Visão geral (25/11/2026, pedido
   do Ali: o cartão "Leads atendidos" se confundia com os "atendidos" de baixo,
   e o que a gestão lê depois dos recebidos é quantos chegaram à etapa Lead).
   É o primeiro degrau do funil de conversão — a mesma conta, do mesmo funil
   (o do filtro, ou o comercial da casa), então os dois números são iguais. */
r.get("/", soGestao, (req, res) => {
  const f = filtros(req);
  const d = painel(req.user.org_id, f);
  try {
    const pid = f.pipeline_id || funilComercial(req.user.org_id)?.id;
    const c = pid ? funilDeConversao(req.user.org_id, pid, f) : null;
    if (c && !c.erro && c.entrada && c.topo)
      d.atendimento.etapa_inicial = { etapa: c.entrada.name, funil: c.pipeline, chegaram: c.base, recebidos: c.topo.chegaram };
  } catch (e) { console.error("[painel] etapa inicial:", e.message); }
  res.json(d);
});

r.get("/opcoes", soGestao, (req, res) => { const o = opcoesDeFiltro(req.user.org_id); res.json({ ...o, pessoas: pessoasNoAlcance(req.user, o.pessoas) }); });

r.get("/equipe", soGestao, (req, res) => {
  const f = filtros(req);
  res.json({ periodo: resolverPeriodo(f), equipe: pessoasNoAlcance(req.user, atividades(req.user.org_id, resolverPeriodo(f), f)) });
});

/* O FUNIL É A EXCEÇÃO DESTA PÁGINA — o corretor vê o DELE (08/09/2026).

   O resto do painel continua sendo da supervisão: ele descreve a equipe, quem
   está atrasado e quanto cada um produziu. Este aqui é o único que responde
   uma pergunta que também é do corretor: "onde estão os meus leads, e há
   quanto tempo estão parados aí".

   A trava não é esconder a rota, é FORÇAR o filtro: quem não supervisiona sai
   daqui com `responsavel` sobrescrito pelo próprio id, e o que ele mandar na
   query é descartado. Confiar no filtro que chega do navegador seria dar a
   qualquer corretor o funil do colega trocando um parâmetro no endereço.

   Sem isso, a mesma tela teria duas versões: a do gestor, com tempo por etapa,
   e a do corretor, sem — e tela que muda de conteúdo conforme quem abre é
   exatamente o defeito que custou esta semana inteira de conserto. */
/* `comercial` no lugar do id é o funil comercial da casa (o padrão, a menos
   que o padrão seja o de SDR): é o que o relatório individual mostra, e a
   escolha fica no servidor, num lugar só. */
const pipelineDe = (req) => req.params.pipelineId === "comercial"
  ? funilComercial(req.user.org_id)?.id || null
  : req.params.pipelineId;

r.get("/funil/:pipelineId", (req, res) => {
  const f = filtros(req);
  // O corretor com "ver os relatórios da equipe" lê o funil de um colega (só leitura).
  const pid = pipelineDe(req);
  if (!pid) return res.status(404).json({ error: "Nenhum funil ativo." });
  if (!veEquipe(req.user)) f.responsavel = req.user.id;
  else if (veFunilInteiro(req.user, pid)) f.responsavel = doFunilInteiro(req.user, filtrosDe(req.query).responsavel); // o funil como o Kanban dele
  else f.responsavel = limitarResponsavel(req.user, f.responsavel, { leituraEquipe: veRelatoriosDaEquipe(req.user) });
  const d = funil(req.user.org_id, pid, f);
  if (d.erro) return res.status(404).json({ error: d.erro });
  // Metas do cone: de uma pessoa quando o filtro é UMA pessoa (herda a da operação), senão a da operação.
  if (d.conversao && d.conversao.linhas) {
    const metas = metasDoFunil(req.user.org_id, pid, typeof f.responsavel === "string" && f.responsavel !== "sem" ? f.responsavel : "");
    for (const l of d.conversao.linhas) l.meta = metas[l.id] || null;
  }
  res.json(d);
});

/* As metas de conversão do cone (CETRO 16.4): lê quem supervisiona; grava o gestor. */
r.get("/metas-conversao/:pipelineId", soGestao, (req, res) => {
  const pid = pipelineDe(req); if (!pid) return res.status(404).json({ error: "Nenhum funil ativo." });
  res.json({ pipeline_id: pid, operacao: metasDoFunil(req.user.org_id, pid, ""),
    pessoa: req.query.user_id ? metasDoFunil(req.user.org_id, pid, String(req.query.user_id)) : null });
});
r.put("/metas-conversao/:pipelineId", roles("adm"), (req, res) => {
  const pid = pipelineDe(req); if (!pid) return res.status(404).json({ error: "Nenhum funil ativo." });
  const r2 = salvarMetas(req.user.org_id, pid, (req.body || {}).user_id || "", (req.body || {}).metas);
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json(r2);
});

/* CONFERÊNCIA DE UM NÚMERO DO FUNIL DE CONVERSÃO (01/10/2026): quem está por
   trás de "6 de 8". Mesma trava do funil: o corretor só confere a própria
   coorte, e o filtro que ele mandar é descartado. Paginada. */
r.get("/funil/:pipelineId/conferencia", (req, res) => {
  const f = filtros(req);
  const sup = supervisiona(req.user);
  // `supervisor` continua sendo só a supervisão: é ele que deixa abrir a conversa.
  const pid = pipelineDe(req);
  if (!pid) return res.status(404).json({ error: "Nenhum funil ativo." });
  if (!veEquipe(req.user)) f.responsavel = req.user.id;
  else if (veFunilInteiro(req.user, pid)) f.responsavel = doFunilInteiro(req.user, filtrosDe(req.query).responsavel); // o funil como o Kanban dele
  else f.responsavel = limitarResponsavel(req.user, f.responsavel, { leituraEquipe: veRelatoriosDaEquipe(req.user) });
  const d = conferenciaDoFunil(req.user.org_id, pid, f, {
    etapa: req.query.etapa || null, conjunto: req.query.conjunto || "base",
    pagina: req.query.pagina, porPagina: req.query.por_pagina,
    quem: req.user.id, supervisor: sup,
  });
  if (d.erro) return res.status(d.erro === "Funil não encontrado." ? 404 : 400).json({ error: d.erro });
  res.json(d);
});

r.get("/campanhas", soGestao, (req, res) => res.json(campanhas(req.user.org_id, filtros(req))));

/* A TELA DE ENTRADA — mesma exceção do /funil acima, e pelo mesmo motivo:
   isto não é "como está a equipe", é "como estão OS MEUS números" quando
   quem pergunta é o corretor. A trava é a mesma — sobrescreve o filtro que
   chegou, nunca confia nele. */
r.get("/geral", (req, res) => {
  const f = filtros(req);
  f.responsavel = supervisiona(req.user) || alcanceDe(req.user).tipo !== "proprio" ? limitarResponsavel(req.user, f.responsavel) : req.user.id;
  const dados = visaoGeral(req.user.org_id, f);
  const pessoas = pessoasDoFiltro(f);
  const alvo = !pessoas ? null : pessoas.length === 1 ? pessoas[0] : pessoas;
  dados.metas = metasDoPeriodo(req.user.org_id, alvo, dados.periodo.de, dados.periodo.ate);
  res.json(dados);
});

/* PRÓXIMOS PASSOS (CETRO 06.3): a mesma trava do /geral — quem não
   supervisiona vê só os próprios leads, o que vier na query é descartado. */
r.get("/proximos", (req, res) => {
  const f = filtros(req);
  f.responsavel = supervisiona(req.user) || alcanceDe(req.user).tipo !== "proprio" ? limitarResponsavel(req.user, f.responsavel) : req.user.id;
  res.json(proximosPassos(req.user.org_id, f));
});

/* METAS: LER e ESCREVER são só da gestão — é ela quem combina o número do
   mês, para a casa inteira ou para um corretor. O corretor vê a PRÓPRIA meta
   já dentro de `/geral`, sem rota separada: ele não configura, só acompanha. */
r.get("/metas", soGestao, (req, res) => res.json(metasConfig(req.user.org_id, req.query.mes, req.user)));

r.post("/metas", soGestao, (req, res) => {
  const { user_id, mes, ...dados } = req.body || {};
  if (!metaNoEscopo(escopoDasMetas(req.user), user_id))
    return res.status(403).json({ error: "Você só define as metas da sua gerência e dos corretores dela." });
  const r1 = salvarMeta(req.user.org_id, user_id || null, mes || mesAtual(), dados);
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

export default r;
