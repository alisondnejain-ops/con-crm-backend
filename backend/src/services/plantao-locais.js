/* OS PLANTÕES DA IMOBILIÁRIA (05/12/2026, pedido do Ali).

   Uma imobiliária não tem um plantão só: tem estandes (Showa, Taj…), cada um
   com o próprio time. Cada plantão aqui tem nome e um time da Estrutura da
   Equipe; a escala de um plantão só aceita as pessoas desse time (e dos times
   abaixo dele). `''` é o plantão geral, o de sempre: sem time, aceita a equipe
   inteira, e é nele que fica toda escala anterior a esta mudança.

   QUEM MEXE: a supervisão (gestão e atendente) em qualquer plantão, e o
   GERENTE — o responsável de um nível da Estrutura — nos plantões do time dele
   e dos times abaixo (decisão do Ali: os gerentes também criam). O plantão
   geral continua só da supervisão. */
import { randomUUID } from "node:crypto";
import db from "../db.js";
import { supervisiona as supervisionaPapel, semMaster } from "../auth.js";
import { alcanceDe } from "./acesso.js";

/* O gerente (gestor responsável de um nível, numa conta com diretor) não é
   supervisão aqui: ele só mexe nos plantões do time dele. */
const supervisiona = (user) => supervisionaPapel(user) && !alcanceDe(user).gerente;

export class ErroPlantao extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

const niveisDa = (orgId) => db.prepare("SELECT id, nome, pai_id, responsavel_id FROM estrutura_niveis WHERE org_id=?").all(orgId);

// O nível e todos os de baixo.
function comDescendentes(niveis, id) {
  const out = new Set([id]); const fila = [id];
  while (fila.length) { const x = fila.shift(); for (const n of niveis) if (n.pai_id === x && !out.has(n.id)) { out.add(n.id); fila.push(n.id); } }
  return out;
}

// Os níveis que a pessoa gerencia: os de que ela é responsável e os de baixo.
export function niveisGeridos(orgId, userId) {
  const niveis = niveisDa(orgId), out = new Set();
  for (const n of niveis) if (n.responsavel_id === userId) for (const x of comDescendentes(niveis, n.id)) out.add(x);
  return out;
}

export const ehGerente = (user) => !!user && niveisGeridos(user.org_id, user.id).size > 0;

export function localDe(orgId, id) {
  if (!id) return { id: "", nome: "Plantão geral", nivel_id: null, ativo: 1 };
  return db.prepare("SELECT * FROM plantao_locais WHERE id=? AND org_id=?").get(String(id), orgId) || null;
}

// Quem pode montar a escala (e conferir presença) deste plantão.
export function podeEscalar(user, local) {
  if (!user || !local) return false;
  if (supervisiona(user)) return true;
  return !!local.nivel_id && niveisGeridos(user.org_id, user.id).has(local.nivel_id);
}

/* As pessoas que podem entrar na escala deste plantão: corretores e
   atendentes ativos do time (e dos de baixo), mais os responsáveis desses
   níveis. Plantão geral: a equipe inteira, como sempre. */
export function pessoasDoLocal(orgId, local) {
  const base = db.prepare(`SELECT u.id, u.name, u.role, u.nivel_id FROM users u WHERE u.org_id = ? AND u.status = 'ativo'
    AND u.role IN ('corretor','sdr')${semMaster("u")} ORDER BY u.name`).all(orgId);
  if (!local || !local.nivel_id) return base;
  const niveis = niveisDa(orgId), ids = comDescendentes(niveis, local.nivel_id);
  const resp = new Set(niveis.filter(n => ids.has(n.id) && n.responsavel_id).map(n => n.responsavel_id));
  return base.filter(u => ids.has(u.nivel_id) || resp.has(u.id));
}

export function listarLocais(orgId, user) {
  const niveis = niveisDa(orgId), nomeNivel = new Map(niveis.map(n => [n.id, n.nome]));
  const geridos = user ? niveisGeridos(orgId, user.id) : new Set();
  const sup = user && supervisiona(user);
  // O gerente só vê os plantões do time dele (e dos de baixo).
  const gerente = user && alcanceDe(user).gerente;
  const locais = db.prepare("SELECT id, nome, nivel_id, ativo FROM plantao_locais WHERE org_id=? ORDER BY ativo DESC, nome").all(orgId)
    .filter(l => !gerente || (l.nivel_id && geridos.has(l.nivel_id)));
  return {
    locais: locais.map(l => ({ ...l, ativo: !!l.ativo, time: l.nivel_id ? nomeNivel.get(l.nivel_id) || null : null,
      pode_editar: !!(sup || (l.nivel_id && geridos.has(l.nivel_id))),
      pessoas: pessoasDoLocal(orgId, l).map(p => ({ id: p.id, name: p.name })) })),
    geral: { pode_editar: !!sup },
    // Para o formulário de criar: em quais times esta pessoa pode criar um plantão.
    times: niveis.filter(n => sup || geridos.has(n.id)).map(n => ({ id: n.id, nome: n.nome })),
    pode_criar: !!(sup || geridos.size),
  };
}

function conferir(orgId, user, b) {
  const nome = String(b.nome || "").trim().slice(0, 60);
  if (!nome) throw new ErroPlantao("Dê um nome ao plantão (ex.: Showa).");
  const nivel = b.nivel_id ? String(b.nivel_id) : null;
  if (!nivel) throw new ErroPlantao("Escolha o time deste plantão.");
  if (!db.prepare("SELECT 1 FROM estrutura_niveis WHERE id=? AND org_id=?").get(nivel, orgId)) throw new ErroPlantao("Time não encontrado.", 404);
  if (!supervisiona(user) && !niveisGeridos(orgId, user.id).has(nivel))
    throw new ErroPlantao("Você só cria plantão para o seu time.", 403);
  return { nome, nivel };
}

export function criarLocal(orgId, user, b) {
  const c = conferir(orgId, user, b || {});
  if (db.prepare("SELECT 1 FROM plantao_locais WHERE org_id=? AND lower(nome)=lower(?) AND ativo=1").get(orgId, c.nome))
    throw new ErroPlantao(`Já existe um plantão chamado ${c.nome}.`, 409);
  const id = "plc_" + randomUUID();
  db.prepare("INSERT INTO plantao_locais (id,org_id,nome,nivel_id,ativo,criado_por,created_at) VALUES (?,?,?,?,1,?,?)")
    .run(id, orgId, c.nome, c.nivel, user.id, Date.now());
  return localDe(orgId, id);
}

export function editarLocal(orgId, user, id, b) {
  const l = localDe(orgId, id);
  if (!l || !l.id) throw new ErroPlantao("Plantão não encontrado.", 404);
  if (!podeEscalar(user, l)) throw new ErroPlantao("Este plantão é de outro time.", 403);
  const c = conferir(orgId, user, { nome: b.nome ?? l.nome, nivel_id: b.nivel_id ?? l.nivel_id });
  const ativo = b.ativo === undefined ? l.ativo : (b.ativo ? 1 : 0);
  db.prepare("UPDATE plantao_locais SET nome=?, nivel_id=?, ativo=? WHERE id=?").run(c.nome, c.nivel, ativo, l.id);
  return localDe(orgId, l.id);
}

/* Apagar de vez só o plantão sem escala nenhuma; com escala ele se desativa —
   senão o relatório do mês passado perderia o nome de onde cada um estava. */
export function apagarLocal(orgId, user, id) {
  const l = localDe(orgId, id);
  if (!l || !l.id) throw new ErroPlantao("Plantão não encontrado.", 404);
  if (!podeEscalar(user, l)) throw new ErroPlantao("Este plantão é de outro time.", 403);
  const usado = db.prepare("SELECT 1 FROM plantoes WHERE org_id=? AND local_id=? LIMIT 1").get(orgId, l.id);
  if (usado) { db.prepare("UPDATE plantao_locais SET ativo=0 WHERE id=?").run(l.id); return { ok: true, desativado: true }; }
  db.prepare("DELETE FROM plantao_locais WHERE id=?").run(l.id);
  return { ok: true, apagado: true };
}
