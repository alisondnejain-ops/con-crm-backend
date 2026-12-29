/* Catálogo de cartas de crédito do correspondente bancário (services/cartas.js).
   Toda a equipe vê e cadastra (29/12/2026, pedido do Ali: a atendente também
   capta carta, como o corretor capta imóvel). Editar e apagar: a gestão, ou
   quem cadastrou aquela carta. A observação interna só vai a quem pode editar. */
import { Router } from "express";
import db from "../db.js";
import { authRequired, supervisiona } from "../auth.js";
import { listarCartas, salvarCarta, apagarCarta, TIPOS_CARTA, SITUACOES_CARTA } from "../services/cartas.js";

const r = Router();
r.use(authRequired);
const podeMexer = (user, carta) => supervisiona(user) || (carta && carta.criado_por === user.id);
const soQuemPode = (req, res, next) => {
  const c = db.prepare("SELECT id, criado_por FROM cartas_credito WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!c) return res.status(404).json({ error: "Carta não encontrada." });
  return podeMexer(req.user, c) ? next() : res.status(403).json({ error: "Só a gestão ou quem cadastrou esta carta pode mudar ela." });
};
const enviarErro = (res, e) => res.status(e.status || 400).json({ error: e.message || "Não deu para salvar." });

r.get("/", (req, res) => {
  const cartas = listarCartas(req.user.org_id).map(c => {
    const pode = podeMexer(req.user, c);
    if (pode) return { ...c, pode_editar: true };
    const { observacoes, ...resto } = c;
    return { ...resto, pode_editar: false };
  });
  res.json({ cartas, tipos: TIPOS_CARTA, situacoes: SITUACOES_CARTA, pode_cadastrar: true, pode_editar: supervisiona(req.user) });
});
r.post("/", (req, res) => {
  try { res.status(201).json({ carta: salvarCarta(req.user.org_id, req.user.id, req.body || {}) }); } catch (e) { enviarErro(res, e); }
});
r.patch("/:id", soQuemPode, (req, res) => {
  try { res.json({ carta: salvarCarta(req.user.org_id, req.user.id, req.body || {}, req.params.id) }); } catch (e) { enviarErro(res, e); }
});
r.delete("/:id", soQuemPode, (req, res) => {
  apagarCarta(req.user.org_id, req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: "Carta não encontrada." });
});
export default r;
