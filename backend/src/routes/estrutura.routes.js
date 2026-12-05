/* A estrutura da equipe (CETRO 23): lê quem supervisiona; grava a diretoria. */
import { Router } from "express";
import db from "../db.js";
import { authRequired, roles, supervisiona, supervisionaOuLiberado, soDiretoria } from "../auth.js";
import { listar, criar, editar, apagar, ajustarPessoa } from "../services/estrutura.js";
import { listarRegras, salvarRegra, apagarRegra, FERRAMENTAS, ESCOPOS, QUEM, alcanceDe, ferramentasDe, padraoFerramentas, padraoDoGerente } from "../services/acesso.js";

const r = Router();
r.use(authRequired);
const resp = (res, x) => x.erro ? res.status(x.status || 400).json({ error: x.erro }) : res.json(x);
r.get("/", (req, res) => {
  if (!supervisionaOuLiberado(req)) return res.status(403).json({ error: "A estrutura da equipe é da supervisão." });
  const e = listar(req.user.org_id), a = alcanceDe(req.user);
  // O gerente vê só a gerência dele (e os níveis de baixo) e as pessoas dela.
  if (!a.gerente) return res.json(e);
  res.json({ ...e, niveis: e.niveis.filter(n => a.niveis && a.niveis.has(n.id)).map(n => ({ ...n, pai_id: a.niveis.has(n.pai_id) ? n.pai_id : null })),
    pessoas: e.pessoas.filter(p => a.ids.has(p.id)) });
});
r.post("/niveis", roles("adm"), soDiretoria, (req, res) => resp(res, criar(req.user.org_id, req.body || {})));
r.patch("/niveis/:id", roles("adm"), soDiretoria, (req, res) => resp(res, editar(req.user.org_id, req.params.id, req.body || {})));
r.delete("/niveis/:id", roles("adm"), soDiretoria, (req, res) => resp(res, apagar(req.user.org_id, req.params.id)));
r.patch("/pessoas/:id", roles("adm"), soDiretoria, (req, res) => resp(res, ajustarPessoa(req.user.org_id, req.params.id, req.body || {})));
/* PERMISSÕES (28/11/2026): regras por pessoa ou por grupo da estrutura. Lê quem supervisiona, grava o gestor. */
r.get("/permissoes", (req, res) => supervisionaOuLiberado(req)
  ? res.json({ regras: listarRegras(req.user.org_id), ferramentas: FERRAMENTAS, escopos: ESCOPOS, quem: QUEM,
      padroes: { adm: padraoFerramentas("adm"), sdr: padraoFerramentas("sdr"), corretor: padraoFerramentas("corretor"), gerente: padraoDoGerente() },
      // Quem é gerente hoje (gestor responsável de nível numa conta com diretor): a tabela dele nasce do padrão de gerente.
      gerentes: db.prepare("SELECT id FROM users WHERE org_id=? AND role='adm' AND status='ativo'").all(req.user.org_id)
        .map(u => u.id).filter(id => alcanceDe({ id, org_id: req.user.org_id }).gerente) })
  : res.status(403).json({ error: "As permissões são da supervisão." }));
r.put("/permissoes", roles("adm"), soDiretoria, (req, res) => resp(res, salvarRegra(req.user.org_id, req.body || {}, req.user.id)));
r.delete("/permissoes/:id", roles("adm"), soDiretoria, (req, res) => resp(res, apagarRegra(req.user.org_id, req.params.id)));
/* O alcance de quem pergunta: a tela usa para mostrar o dono nos cards e o filtro de pessoas. */
r.get("/meu-alcance", (req, res) => { const a = alcanceDe(req.user); res.json({ tipo: a.tipo, ids: a.ids ? [...a.ids] : null, fila: a.fila, ferramentas: ferramentasDe(req.user) }); });
export default r;
