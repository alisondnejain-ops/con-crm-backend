/* CHECKLIST DE MÁQUINAS (01/01/2027) — regras em services/maquinas.js.
   Duas portas: a da gestão (`/maquinas`, com login, só gestor, só na conta
   liberada) e a do operador (`/m/<código>`, pública), que só sabe o que está
   na etiqueta: o nome da máquina, a lista e os nomes de quem opera. */
import { Router } from "express";
import db from "../db.js";
import { authRequired, roles } from "../auth.js";
import { ipDe, podeTentar } from "../seguranca.js";
import { dataValida, diaDe } from "../services/agente-caderno.js";
import { linhaDaMeta, sendMedia, uazapiConfigured } from "../services/uazapi.js";
import * as M from "../services/maquinas.js";
import { pdfDasEtiquetas, pdfDasPecas } from "../services/maquinas-pdf.js";

const responder = (fn) => async (req, res) => {
  try { const d = await fn(req, res); if (!res.headersSent) res.json(d ?? { ok: true }); }
  catch (e) {
    if (e instanceof M.ErroMaquina) return res.status(e.status).json({ error: e.message });
    console.error("[maquinas]", e);
    res.status(500).json({ error: "Não consegui concluir. Tente de novo." });
  }
};

/* ===== o operador ===== */
export function paginaDoOperador(servir, servirSuperior) {
  const p = Router();
  p.use((_req, res, next) => { res.set({ "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" }); next(); });
  const daMaquina = (req) => { const m = M.maquinaDoCodigo(req.params.token); if (!m) throw new M.ErroMaquina(404, "Este código não vale mais. Peça outra etiqueta ao responsável."); return m; };
  /* O superior decide pelo link que recebeu no WhatsApp. Abrir não decide nada
     (o WhatsApp abre o link sozinho para montar a prévia): só o botão decide. */
  p.get("/a/:link/dados", responder(req => M.paraSuperior(M.doLink(req.params.link))));
  p.post("/a/:link", responder(req => { const x = M.doLink(req.params.link);
    return { trava: M.decidir(x.l.org_id, x.m.id, req.body || {}, { nome: x.l.nome, telefone: x.l.telefone, via: "link" }) }; }));
  p.get("/a/:link", servirSuperior);
  p.get("/:token/dados", responder(req => M.paraOperador(daMaquina(req))));
  p.post("/:token", responder(req => {
    const m = daMaquina(req);
    // O pátio inteiro sai pela mesma internet: o teto por endereço é folgado, o da máquina é o que segura abuso.
    if (!podeTentar("maq-ip:" + ipDe(req), 200, 3600000) || !podeTentar("maq:" + m.id, 30, 3600000)) throw new M.ErroMaquina(429, "Muitos envios seguidos. Espere alguns minutos.");
    return M.receber(m, req.body || {});
  }));
  p.get("/:token", servir);
  return p;
}

/* ===== a gestão ===== */
const r = Router();
r.use(authRequired);
r.use((req, res, next) => M.contaTemMaquinas(req.user.org_id) ? next() : res.status(404).json({ error: "Esta conta não tem o checklist de máquinas." }));
r.use(roles("adm"));
const org = (req) => req.user.org_id;
const nomeDaConta = (req) => db.prepare("SELECT name FROM orgs WHERE id = ?").get(org(req)).name;
const base = (req) => (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const publica = (m) => ({ id: m.id, nome: m.nome, placa: m.placa, medidor: m.medidor, modelo_id: m.modelo_id, token: m.token, parada: !!m.parada });
const estado = (req) => ({
  hoje: diaDe(), base: base(req), config: M.configDe(org(req)), operadores: M.operadoresDe(org(req)), modelos: M.modelosDe(org(req)),
  maquinas: M.maquinasDe(org(req)).map(publica), problemas: M.problemasDe(org(req)), falhas: M.avisosComFalha(org(req)), whatsapp: !!uazapiConfigured(org(req)),
});
const eFica = (fn) => responder(async req => { await fn(req); return estado(req); });

r.get("/", responder(estado));
r.get("/dia/:dia", responder(req => {
  if (!dataValida(req.params.dia)) throw new M.ErroMaquina(400, "Data inválida.");
  return { dia: req.params.dia, maquinas: M.situacaoDoDia(org(req), req.params.dia) };
}));
r.get("/historico/:id", responder(req => M.historicoDe(org(req), req.params.id)));
r.put("/config", eFica(req => M.salvarConfig(org(req), req.body || {})));
r.post("/operadores", eFica(req => M.criarOperador(org(req), req.body?.nome)));
r.delete("/operadores/:id", eFica(req => { M.tirarOperador(org(req), req.params.id); }));
r.post("/modelos", eFica(req => { M.salvarModelo(org(req), null, req.body || {}); }));
r.put("/modelos/:id", eFica(req => { M.salvarModelo(org(req), req.params.id, req.body || {}); }));
r.delete("/modelos/:id", eFica(req => M.apagarModelo(org(req), req.params.id)));
r.post("/lista", eFica(req => { M.salvarMaquina(org(req), null, req.body || {}); }));
r.put("/lista/:id", eFica(req => { M.salvarMaquina(org(req), req.params.id, req.body || {}); }));
r.post("/lista/:id/situacao", eFica(req => M.mudarSituacao(org(req), req.params.id, req.body || {})));
r.post("/lista/:id/decidir", eFica(req => { M.decidir(org(req), req.params.id, req.body || {}, { nome: req.user.name, via: "cetro" }); }));
r.post("/lista/:id/desconsiderar", eFica(req => M.desconsiderar(org(req), req.params.id, req.body?.envio, req.user.name)));
r.post("/lista/:id/codigo", eFica(req => { M.trocarCodigo(org(req), req.params.id); }));
r.delete("/lista/:id", eFica(req => { M.arquivarMaquina(org(req), req.params.id); }));
r.patch("/problemas/:id", eFica(req => M.mexerNoProblema(org(req), req.params.id, req.body || {}, req.user.name)));

const mandarPdf = (res, bytes, nome) => res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${nome}"`, "Cache-Control": "no-store" }).end(bytes);
async function pecas(req) {
  const problemas = M.problemasDe(org(req), req.query.maquina || null);
  if (!problemas.length) throw new M.ErroMaquina(409, "Não há problema aberto para pôr no pedido.");
  return { bytes: await pdfDasPecas({ empresa: nomeDaConta(req), problemas, quem: req.user.name }), nome: `pecas-${diaDe()}.pdf`, n: problemas.length };
}
r.get("/pdf/pecas", responder(async (req, res) => { const p = await pecas(req); mandarPdf(res, p.bytes, p.nome); }));
r.get("/pdf/etiquetas", responder((req, res) => {
  const ids = String(req.query.ids || "").split(",").filter(Boolean), maquinas = M.maquinasDe(org(req)).filter(m => !ids.length || ids.includes(m.id));
  if (!maquinas.length) throw new M.ErroMaquina(409, "Cadastre uma máquina primeiro.");
  mandarPdf(res, pdfDasEtiquetas({ empresa: nomeDaConta(req), maquinas, base: base(req) }), "etiquetas.pdf");
}));
r.post("/pdf/pecas/enviar", responder(async req => {
  const para = M.configDe(org(req)).contatos.filter(c => c.pecas);
  if (!para.length) throw new M.ErroMaquina(409, "Marque em Ajustes quem recebe o pedido de peças.");
  if (!uazapiConfigured(org(req)) && !linhaDaMeta(org(req))) throw new M.ErroMaquina(409, "O WhatsApp desta conta não está conectado. Baixe o PDF e mande por fora.");
  const p = await pecas(req), ok = [], erros = [];
  for (const c of para) {
    try {
      // `bytes` só na linha da Meta: na outra, ele serviria para tentar de novo e poderia mandar duas vezes.
      await sendMedia({ orgId: org(req), toPhone: c.telefone, type: "document", file: `data:application/pdf;base64,${p.bytes.toString("base64")}`, docName: p.nome,
        caption: `Pedido de peças e reparos: ${p.n === 1 ? "1 problema aberto" : p.n + " problemas abertos"}.`, mime: "application/pdf", ...(linhaDaMeta(org(req)) ? { bytes: p.bytes } : {}) });
      ok.push(c.nome);
    } catch (e) { erros.push(`${c.nome}: ${e.message}`); }
  }
  if (!ok.length) throw new M.ErroMaquina(502, `O PDF não saiu. ${erros.join(" ")}`);
  return { enviados: ok, erros };
}));
export default r;
