/* A estrutura da equipe (CETRO 23): lê quem supervisiona; grava a diretoria. */
import { Router } from "express";
import db from "../db.js";
import { authRequired, roles, supervisiona, supervisionaOuLiberado, soDiretoria, ehDiretoria } from "../auth.js";
import { listar, criar, editar, apagar, ajustarPessoa } from "../services/estrutura.js";
import { gerenciaDe, listarRegras, salvarRegra, apagarRegra, FERRAMENTAS, ESCOPOS, QUEM, alcanceDe, ferramentasDe, padraoFerramentas, padraoDoGerente, tabelaLibera } from "../services/acesso.js";

const r = Router();
r.use(authRequired);
// A gerência que limita o que a pessoa VÊ em Estrutura/Permissões: só de quem chefia um nível e não tem a visão da operação.
const gerenciaVisivel = (user) => ehDiretoria(user) || alcanceDe(user).tipo === "operacao" ? null : gerenciaDe(user);
const resp = (res, x) => x.erro ? res.status(x.status || 400).json({ error: x.erro }) : res.json(x);
r.get("/", (req, res) => {
  if (!supervisionaOuLiberado(req)) return res.status(403).json({ error: "A estrutura da equipe é da supervisão." });
  const e = listar(req.user.org_id), a = gerenciaVisivel(req.user);
  // O gerente vê só a gerência dele (e os níveis de baixo) e as pessoas dela.
  if (!a) return res.json(e);
  // Com a estrutura liberada, também quem ainda está sem nível (corretor/atendente): é como ele põe alguém novo no time.
  const poeGente = tabelaLibera(req.user, "equipe.estrutura", "editar") || tabelaLibera(req.user, "equipe.estrutura", "criar");
  res.json({ ...e, niveis: e.niveis.filter(n => a.niveis && a.niveis.has(n.id)).map(n => ({ ...n, pai_id: a.niveis.has(n.pai_id) ? n.pai_id : null })),
    pessoas: e.pessoas.filter(p => a.ids.has(p.id) || (poeGente && !p.nivel_id && (p.role === "corretor" || p.role === "sdr"))) });
});
/* O GERENTE NA PRÓPRIA GERÊNCIA (08/12/2026, pedido do Fernando: "os gestores
   não conseguem mais editar a estrutura das equipes, mesmo com as permissões
   habilitadas"). Estrutura e Permissões são da diretoria; o gerente (gestor
   responsável de um nível, numa conta com diretor) mexe só na gerência dele,
   e só com a liberação da diretoria na aba Permissões (Equipe → Estrutura /
   Permissões → Criar/Editar/Excluir). As travas:
   - não sobe nem sai da gerência: nível novo só DENTRO dela; o nível de que
     ele é responsável não muda de lugar nem de responsável, nem se apaga;
   - pessoas: só as da gerência e as que ainda estão sem nível (corretor e
     atendente — é assim que ele põe um corretor novo no time); nunca um
     diretor, nunca ele mesmo nas permissões;
   - permissões: não dá a ninguém mais do que ele tem (escopo da operação,
     equipe de fora ou ferramenta que ele não tem são recusados). */
const ACAO = { POST: "criar", PATCH: "editar", PUT: "editar", DELETE: "excluir" };
const daGerencia = (parte) => (req, res, next) => {
  if (ehDiretoria(req.user)) return next();
  const g = gerenciaDe(req.user);
  if (g && tabelaLibera(req.user, parte, ACAO[req.method] || "editar")) { req.gerencia = g; return next(); }
  res.status(403).json({ error: g
    ? "Para mexer na estrutura da sua gerência, peça à diretoria a liberação em Equipe → Permissões."
    : "Só a diretoria pode fazer isso." });
};
const ehDiretor = (orgId, id) => !!db.prepare("SELECT 1 FROM users WHERE id=? AND org_id=? AND role='adm' AND cargo='diretor'").get(id, orgId);
// Quem o gerente pode pôr num nível: os da gerência e quem ainda está sem nível (corretor/atendente).
function livreOuMeu(req, id) {
  const g = req.gerencia;
  if (ehDiretor(req.user.org_id, id)) return false;
  if (g.ids.has(id)) return true;
  return !!db.prepare("SELECT 1 FROM users WHERE id=? AND org_id=? AND status='ativo' AND nivel_id IS NULL AND role IN ('corretor','sdr') AND COALESCE(master,0)=0").get(id, req.user.org_id);
}
const meusTopos = (req) => new Set(db.prepare("SELECT id FROM estrutura_niveis WHERE org_id=? AND responsavel_id=?").all(req.user.org_id, req.user.id).map(n => n.id));
function conferirNivel(req, b, id) {
  const g = req.gerencia; if (!g) return null;
  const topos = meusTopos(req);
  if (id && !g.niveis.has(id)) return "Este nível não é da sua gerência.";
  if (id && topos.has(id)) {
    // O nível da gerência dele não muda de lugar nem de responsável (isso é da diretoria): fica como está.
    const atual = db.prepare("SELECT pai_id, responsavel_id FROM estrutura_niveis WHERE id=?").get(id);
    b.pai_id = atual.pai_id; b.responsavel_id = atual.responsavel_id;
  } else if (!b.pai_id || !g.niveis.has(String(b.pai_id))) return "Crie o nível dentro da sua gerência.";
  if (b.responsavel_id && !livreOuMeu(req, String(b.responsavel_id))) return "O responsável precisa ser da sua gerência.";
  if (Array.isArray(b.integrantes)) {
    // Quem já está no nível e não é visto pelo gerente não pode sair por engano: a lista mantém.
    for (const u of b.integrantes) if (!livreOuMeu(req, String(u))) return "Só dá para pôr no nível pessoas da sua gerência ou que ainda estão sem nível.";
  }
  return null;
}
const recusa = (res, erro) => res.status(403).json({ error: erro });
r.post("/niveis", roles("adm"), daGerencia("equipe.estrutura"), (req, res) => {
  const e = conferirNivel(req, req.body || {}, null); if (e) return recusa(res, e);
  resp(res, criar(req.user.org_id, req.body || {}));
});
r.patch("/niveis/:id", roles("adm"), daGerencia("equipe.estrutura"), (req, res) => {
  const e = conferirNivel(req, req.body || {}, req.params.id); if (e) return recusa(res, e);
  resp(res, editar(req.user.org_id, req.params.id, req.body || {}));
});
r.delete("/niveis/:id", roles("adm"), daGerencia("equipe.estrutura"), (req, res) => {
  if (req.gerencia && (!req.gerencia.niveis.has(req.params.id) || meusTopos(req).has(req.params.id)))
    return recusa(res, "Só dá para apagar níveis abaixo da sua gerência.");
  resp(res, apagar(req.user.org_id, req.params.id));
});
r.patch("/pessoas/:id", roles("adm"), daGerencia("equipe.estrutura"), (req, res) => {
  const b = req.body || {};
  if (req.gerencia) {
    if (!livreOuMeu(req, req.params.id)) return recusa(res, "Esta pessoa não é da sua gerência.");
    if ("nivel_id" in b && b.nivel_id && !req.gerencia.niveis.has(String(b.nivel_id))) return recusa(res, "Escolha um nível da sua gerência.");
  }
  resp(res, ajustarPessoa(req.user.org_id, req.params.id, b));
});
/* PERMISSÕES (28/11/2026): regras por pessoa ou por grupo da estrutura. Lê quem supervisiona, grava o gestor. */
r.get("/permissoes", (req, res) => supervisionaOuLiberado(req)
  ? res.json({ regras: (() => { const a = gerenciaVisivel(req.user), l = listarRegras(req.user.org_id);
      return a ? l.filter(x => x.alvo_tipo === "pessoa" ? a.ids.has(x.alvo_id) : a.niveis && a.niveis.has(x.alvo_id)) : l; })(), ferramentas: FERRAMENTAS, escopos: ESCOPOS, quem: QUEM,
      padroes: { adm: padraoFerramentas("adm"), sdr: padraoFerramentas("sdr"), corretor: padraoFerramentas("corretor"), gerente: padraoDoGerente() },
      // Quem é gerente hoje (gestor responsável de nível numa conta com diretor): a tabela dele nasce do padrão de gerente.
      gerentes: db.prepare("SELECT id FROM users WHERE org_id=? AND role='adm' AND status='ativo'").all(req.user.org_id)
        .map(u => u.id).filter(id => !!gerenciaDe({ id, org_id: req.user.org_id })) })
  : res.status(403).json({ error: "As permissões são da supervisão." }));
/* A regra que o gerente pode tocar: de uma pessoa da gerência (nunca ele
   mesmo nem um diretor) ou de um nível abaixo da gerência que não o inclua. */
function regraDaGerencia(req, alvo_tipo, alvo_id) {
  const g = req.gerencia, eu = db.prepare("SELECT nivel_id FROM users WHERE id=?").get(req.user.id) || {};
  if (alvo_tipo === "pessoa") return alvo_id !== req.user.id && g.ids.has(alvo_id) && !ehDiretor(req.user.org_id, alvo_id);
  if (alvo_tipo !== "nivel" || !g.niveis.has(alvo_id) || meusTopos(req).has(alvo_id)) return false;
  // O nível dele (ou um acima do dele) incluiria o próprio gerente.
  for (let x = eu.nivel_id, i = 0; x && i < 30; i++) { if (x === alvo_id) return false; x = (db.prepare("SELECT pai_id FROM estrutura_niveis WHERE id=?").get(x) || {}).pai_id; }
  return true;
}
function naoDaMaisDoQueTem(req, b) {
  if (b.escopo === "operacao") return "Você não pode dar a visão da operação inteira.";
  if (b.escopo === "equipe" && (b.equipes || []).some(id => !req.gerencia.niveis.has(String(id)))) return "Só dá para autorizar equipes da sua gerência.";
  if ((b.funis || []).some(id => !(req.gerencia.funis && req.gerencia.funis.has(String(id))))) return "Você só pode liberar os funis que você mesmo vê inteiros.";
  // Destacar no site só se libera pela diretoria e pelos masters (09/12/2026).
  if (b.ferramentas && b.ferramentas["imoveis.destacar"] && b.ferramentas["imoveis.destacar"].editar === true)
    return "Só a diretoria libera \"Destacar imóvel no site\".";
  if (b.ferramentas && typeof b.ferramentas === "object") {
    const minha = ferramentasDe(req.user) || {};
    for (const [k, acoes] of Object.entries(b.ferramentas)) for (const [ac, v] of Object.entries(acoes || {}))
      if (v === true && !(minha[k] && minha[k][ac] === true)) return "Você não pode liberar uma ferramenta que você mesmo não tem.";
  }
  return null;
}
r.put("/permissoes", roles("adm"), daGerencia("equipe.permissoes"), (req, res) => {
  const b = req.body || {};
  if (req.gerencia) {
    if (!regraDaGerencia(req, b.alvo_tipo, String(b.alvo_id || ""))) return recusa(res, "Você só ajusta as permissões das pessoas e dos times da sua gerência (não as suas).");
    const e = naoDaMaisDoQueTem(req, b); if (e) return recusa(res, e);
  }
  resp(res, salvarRegra(req.user.org_id, b, req.user.id));
});
r.delete("/permissoes/:id", roles("adm"), daGerencia("equipe.permissoes"), (req, res) => {
  if (req.gerencia) {
    const x = db.prepare("SELECT alvo_tipo, alvo_id FROM acesso_regras WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
    if (!x || !regraDaGerencia(req, x.alvo_tipo, x.alvo_id)) return recusa(res, "Esta permissão não é da sua gerência.");
  }
  resp(res, apagarRegra(req.user.org_id, req.params.id));
});
/* O alcance de quem pergunta: a tela usa para mostrar o dono nos cards e o filtro de pessoas. */
r.get("/meu-alcance", (req, res) => { const a = alcanceDe(req.user); res.json({ tipo: a.tipo, ids: a.ids ? [...a.ids] : null, fila: a.fila, ferramentas: ferramentasDe(req.user) }); });
export default r;
