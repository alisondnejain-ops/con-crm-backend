/* A TELA DA AGENTE ADMINISTRATIVA (01/01/2027) — regras em
   services/agente-caderno.js. Só existe na conta que o master liberou, e só
   para a diretoria: é o dinheiro da empresa, não atendimento. */
import { Router } from "express";
import db from "../db.js";
import { authRequired, soDiretoria } from "../auth.js";
import { claudeConfigurado } from "../services/claude.js";
import { transcricaoConfigurada } from "../services/leitura-midia.js";
import { uazapiConfigured } from "../services/uazapi.js";
import { ErroAgente, aReceber, configDe, contaTemAgente, dataValida, detalhes, diaDe, diaDoLancamento, dinheiroNoCaixa, gruposDaCasa, lancamentosEntre,
  relatorioDoDia, salvarConfig, totais } from "../services/agente-caderno.js";

const r = Router();
r.use(authRequired);
r.use((req, res, next) => contaTemAgente(req.user.org_id) ? next() : res.status(404).json({ error: "Esta conta não tem a agente administrativa." }));
r.use(soDiretoria);
const responder = (fn) => (req, res) => {
  try { res.json(fn(req)); }
  catch (e) {
    if (e instanceof ErroAgente) return res.status(e.status).json({ error: e.message });
    console.error("[agente]", e);
    res.status(500).json({ error: "Não consegui concluir. Tente de novo." });
  }
};
const emReais = (c) => c === null || c === undefined ? null : c / 100;

function estado(orgId) {
  const c = configDe(orgId);
  return {
    config: { ligada: c.ligada, autorizados: c.autorizados, materiais: c.materiais.map(m => ({ nome: m.nome, preco: emReais(m.preco) })), frete_km: emReais(c.frete_km),
      frete_ida_volta: c.frete_ida_volta, relatorio_hora: c.relatorio_hora, relatorio_destino: c.relatorio_destino, grupo_id: c.grupo_id,
      caixa_inicial: emReais(c.caixa_inicial), caixa_desde: c.caixa_desde },
    hoje: diaDe(),
    grupos: gruposDaCasa(orgId).map(g => ({ id: g.id, nome: g.nome || "Grupo sem nome" })),
    pronto: { ia: claudeConfigurado(), audio: transcricaoConfigurada(), whatsapp: !!uazapiConfigured(orgId) },
    relatorios: db.prepare("SELECT dia, enviado_em, tentativas, erro FROM agente_relatorios WHERE org_id = ? ORDER BY dia DESC LIMIT 7").all(orgId),
    // Só o que falhou e não foi resolvido: resposta que não saiu e mensagem que não deu para ler.
    falhas: db.prepare("SELECT direcao, erro, created_at FROM agente_mensagens WHERE org_id = ? AND erro IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 5").all(orgId, Date.now() - 2 * 86400000),
  };
}
r.get("/", responder(req => estado(req.user.org_id)));
r.put("/config", responder(req => { salvarConfig(req.user.org_id, req.body || {}); return estado(req.user.org_id); }));
r.get("/dia/:dia", responder(req => {
  const { dia } = req.params, org = req.user.org_id;
  if (!dataValida(dia)) throw new ErroAgente(400, "Data inválida.");
  const ls = lancamentosEntre(org, dia, dia);
  return { dia, caixa_agora: dinheiroNoCaixa(org, diaDoLancamento(configDe(org))), a_receber: aReceber(org).reduce((s, v) => s + v.saldo, 0), relatorio: relatorioDoDia(org, dia), totais: totais(ls), lancamentos: ls.map(l => ({ id: l.id, numero: l.numero, tipo: l.tipo, valor: l.valor, enviado_em: l.enviado_em,
    autor: l.autor_nome, midia_url: l.midia_url, linhas: detalhes(l.dados, 0) })) };
}));
export default r;
