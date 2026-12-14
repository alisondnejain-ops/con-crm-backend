/* Pedidos de mudança de etapa esperando a gestão (14/12/2026).
   Ver services/etapa-aprovacao.js. */
import { Router } from "express";
import { pendentes, decidir, ligada, ligar } from "../services/etapa-aprovacao.js";
import { roles } from "../auth.js";

const r = Router();
r.get("/", (req, res) => res.json({ ligada: ligada(req.user.org_id), pedidos: pendentes(req.user) }));
r.patch("/config", roles("adm"), (req, res) => {
  if (typeof req.body?.ligada !== "boolean") return res.status(400).json({ error: "Diga se fica ligada." });
  ligar(req.user.org_id, req.body.ligada);
  res.json({ ligada: ligada(req.user.org_id) });
});
r.post("/:id/:acao", (req, res) => {
  if (!["aprovar", "recusar"].includes(req.params.acao)) return res.status(404).json({ error: "Ação desconhecida." });
  const out = decidir(req.user, req.params.id, req.params.acao === "aprovar");
  if (out.status) { const { status, ...resto } = out; return res.status(status).json(resto); }
  res.json(out);
});
export default r;
