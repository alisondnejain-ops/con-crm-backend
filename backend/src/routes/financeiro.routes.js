/* FINANCEIRO, OBRAS E DOCUMENTOS (02/01/2027) — regras em services/financeiro.js
   e services/documentos.js. Só na conta liberada, para a diretoria e para quem
   ela escolheu. Valores saem em centavos e entram em reais. */
import { Router } from "express";
import { authRequired, ehDiretoria } from "../auth.js";
import * as F from "../services/financeiro.js";
import * as D from "../services/documentos.js";
import { diaDe } from "../services/agente-caderno.js";
import { lerPlanilha } from "../services/xlsx.js";

const r = Router();
r.use(authRequired);
r.use((req, res, next) => !F.contaTemFinanceiro(req.user.org_id) ? res.status(404).json({ error: "Esta conta não tem o financeiro." })
  : F.podeVer(req.user) ? next() : res.status(403).json({ error: "Peça à diretoria para liberar o seu acesso ao financeiro." }));
const responder = (fn) => async (req, res) => {
  try { const d = await fn(req, res); if (!res.headersSent) res.json(d ?? { ok: true }); }
  catch (e) {
    if (e instanceof F.ErroFin) return res.status(e.status).json({ error: e.message });
    console.error("[financeiro]", e);
    res.status(500).json({ error: "Não consegui concluir. Tente de novo." });
  }
};
const org = (q) => q.user.org_id, quem = (q) => q.user.name;
const soDiretoria = (q) => { if (!ehDiretoria(q.user)) throw new F.ErroFin(403, "Só a diretoria muda isso."); };
/* O que toda tela precisa para montar os campos. */
const base = (q) => { const c = F.configDe(org(q)); return { hoje: diaDe(), diretoria: ehDiretoria(q.user), obras: F.obrasDe(org(q)), pessoas: F.pessoasDe(org(q)), categorias: F.categoriasDe(org(q)), caixas: F.caixasDe(org(q)), tipos_doc: D.TIPOS_DOC,
  config: { caixa_dinheiro: c.caixa_dinheiro, caixa_pix: c.caixa_pix, caixa_cartao: c.caixa_cartao }, ...(ehDiretoria(q.user) ? { acesso: c.acesso, equipe: F.equipeDe(org(q)) } : {}) }; };
const eBase = (fn) => responder(async q => { const x = await fn(q); return { ...base(q), feito: x?.id || null }; });

r.get("/", responder(base));
r.get("/resumo", responder(q => ({ ...F.resumo(org(q)), docs: D.listar(org(q), { situacao: "atencao" }).slice(0, 10) })));
r.get("/contas", responder(q => { const l = F.linhas(org(q), q.query), s = (k) => l.reduce((t, x) => t + (x.parte || x)[k], 0); return { n: l.length, valor: s("valor"), quitado: s("quitado"), falta: s("falta"), somas: Object.fromEntries(["pagar", "receber"].map(k => [k, l.filter(x => x.sentido === k).reduce((t, x) => t + (x.parte || x)[q.query.situacao === "abertas" || q.query.situacao === "atrasadas" ? "falta" : "valor"], 0)])), linhas: l.slice(0, q.query.tudo ? 20000 : 300) }; }));
r.get("/contas/:id", responder(q => ({ ...F.detalheDaConta(org(q), q.params.id), docs: D.listar(org(q), { conta: q.params.id }) })));
r.post("/contas", responder(q => ({ id: F.criarConta(org(q), q.body || {}, quem(q)) })));
r.put("/contas/:id", responder(q => F.editarConta(org(q), q.params.id, q.body || {}, quem(q))));
r.delete("/contas/:id", responder(q => ({ excluidas: F.excluirConta(org(q), q.params.id, { serie: q.query.serie === "1" }, quem(q)) })));
r.post("/baixas", responder(q => ({ n: F.baixaEmLote(org(q), q.body || {}, quem(q)) })));
r.post("/parcelas/:id/baixa", responder(q => F.darBaixa(org(q), q.params.id, q.body || {}, quem(q))));
r.delete("/movimentos/:id", responder(q => F.desfazer(org(q), q.params.id, quem(q))));
r.post("/transferencias", eBase(q => F.transferir(org(q), q.body || {}, quem(q))));
r.get("/caixas/:id/extrato", responder(q => F.extrato(org(q), q.params.id, q.query.de, q.query.ate)));
r.get("/fluxo", responder(q => F.fluxo(org(q), q.query.dias)));
r.get("/resultado", responder(q => F.resultado(org(q), { de: q.query.de, ate: q.query.ate, base: q.query.base, obra: q.query.obra || null, cliente: q.query.cliente || null })));
r.get("/obras", responder(q => F.obrasComNumeros(org(q))));
for (const [caminho, fn] of [["obras", F.salvarObra], ["pessoas", F.salvarPessoa], ["categorias", F.salvarCategoria], ["caixas", (o, id, b, n) => F.salvarCaixa(o, id, { ...b, quem: n })]]) {
  r.post("/" + caminho, eBase(q => fn(org(q), null, q.body || {}, quem(q))));
  r.put(`/${caminho}/:id`, eBase(q => fn(org(q), q.params.id, q.body || {}, quem(q))));
}
r.delete("/obras/:id", eBase(q => F.apagarObra(org(q), q.params.id)));
r.delete("/pessoas/:id", eBase(q => F.apagarPessoa(org(q), q.params.id)));
r.put("/acesso", eBase(q => { soDiretoria(q); F.salvarAcesso(org(q), q.body?.ids); }));
r.put("/caixas-da-agente", eBase(q => { soDiretoria(q); F.salvarCaixasDaAgente(org(q), q.body || {}); }));
r.post("/importar", responder(q => {
  const buf = Buffer.from(String(q.body?.base64 || ""), "base64"); let l;
  if (buf.length > 10 * 1048576) throw new F.ErroFin(413, "A planilha passa de 10 MB.");
  try { l = lerPlanilha(buf); } catch (e) { throw new F.ErroFin(400, e.message); }
  return F.importar(org(q), l, { sentido: q.body.sentido, caixa_id: q.body.caixa_id, previa: q.body.previa !== false }, quem(q));
}));
r.get("/documentos", responder(q => D.listar(org(q), q.query)));
r.post("/documentos", responder(async q => ({ id: await D.criar(org(q), q.body || {}, quem(q)) })));
r.put("/documentos/:id", responder(q => D.editar(org(q), q.params.id, q.body || {})));
r.delete("/documentos/:id", responder(q => D.excluir(org(q), q.params.id)));
r.get("/documentos/:id/arquivo", responder(async (q, res) => {
  const a = await D.baixar(org(q), q.params.id);
  res.set({ "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Type": a.mime || "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(a.nome)}` });
  res.send(a.buffer);
}));
export default r;
