/* Catálogo de cartas de crédito do correspondente bancário (services/cartas.js).
   Toda a equipe vê; quem supervisiona (gestão e atendente) cadastra, edita e apaga. */
import { Router } from "express";
import { authRequired, supervisiona } from "../auth.js";
import { listarCartas, salvarCarta, apagarCarta, TIPOS_CARTA, SITUACOES_CARTA } from "../services/cartas.js";

const r = Router();
r.use(authRequired);
const soSupervisao = (req, res, next) => supervisiona(req.user) ? next()
  : res.status(403).json({ error: "Só a gestão e a atendente mexem no catálogo de cartas." });
const enviarErro = (res, e) => res.status(e.status || 400).json({ error: e.message || "Não deu para salvar." });

r.get("/", (req, res) => {
  const cartas = listarCartas(req.user.org_id);
  const interno = supervisiona(req.user);
  res.json({ cartas: interno ? cartas : cartas.map(({ observacoes, ...c }) => c), tipos: TIPOS_CARTA, situacoes: SITUACOES_CARTA, pode_editar: interno });
});
r.post("/", soSupervisao, (req, res) => {
  try { res.status(201).json({ carta: salvarCarta(req.user.org_id, req.user.id, req.body || {}) }); } catch (e) { enviarErro(res, e); }
});
r.patch("/:id", soSupervisao, (req, res) => {
  try { res.json({ carta: salvarCarta(req.user.org_id, req.user.id, req.body || {}, req.params.id) }); } catch (e) { enviarErro(res, e); }
});
r.delete("/:id", soSupervisao, (req, res) => {
  apagarCarta(req.user.org_id, req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: "Carta não encontrada." });
});
export default r;
