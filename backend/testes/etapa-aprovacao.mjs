/* AVANÇO DE ETAPA SEM CONVERSA PEDE APROVAÇÃO (14/12/2026, pedido do Ali).

   1. Desligada (o padrão), nada muda: o corretor avança como sempre.
   2. Ligada: corretor avança sem conversa → o lead fica, nasce um pedido (202).
   3. Com conversa (cliente escreveu), o corretor avança direto.
   4. Voltar etapa e ir para perda não pedem nada; a gestão avança direto.
   5. O gestor vê o pedido, aprova e o lead vai; recusar deixa onde está.
   6. Corretor não decide pedido; o lead que mudou de etapa vence o pedido.

   Rodar:  npm run teste:etapa-aprovacao */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-etapa-aprovacao.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4667";
for (const k of ["PRAZO_AGENDADOR", "CATRACA_TEMPO_AGENDADOR", "MARKETING_AGENDADOR", "AGENDADAS_AGENDADOR", "FOTOS_AGENDADOR", "REDES_AGENDADOR"]) process.env[k] = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const { garantirPipelinePadrao, pipelinePadrao } = await import("../src/services/pipelines.js");
const BASE = "http://localhost:4667";
await new Promise(r => setTimeout(r, 700));

const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Casa", "EA-1", Date.now());
garantirPipelinePadrao(org);
const funil = pipelinePadrao(org).id;
const et = (nome) => db.prepare("SELECT id FROM pipeline_stages WHERE pipeline_id=? AND name=?").get(funil, nome).id;
const LEAD = et("Lead"), ATEND = et("Atendimento"), PASTA = et("Pasta"), PERDIDO = et("Perdido");

const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
let ordem = 0;
const user = (nome, role) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
    VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, nome.toLowerCase() + "@ea.com", senha, role, Date.now() + (ordem++));
  return id; };
user("Gestor", "adm");
const marina = user("Marina", "corretor");
const entrar = async (email) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password: "123456" }) })).json()).token;
const req = async (t, metodo, caminho, body) => { const r = await fetch(BASE + caminho, { method: metodo,
  headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) }; };
const tG = await entrar("gestor@ea.com"), tM = await entrar("marina@ea.com");
const lead = (stage = LEAD) => { const id = "l_" + randomUUID(); const t = Date.now() - 60000;
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,qual_json,stage,pipeline_id,stage_id,assigned_to,assigned_at,created_at)
    VALUES (?,?,?,?,'{}',?,?,?,?,?,?)`).run(id, org, "Cliente " + id.slice(2, 6), "5587" + String(990000000 + ordem++), "x", funil, stage, marina, t, t);
  return id; };
const etapaDe = (id) => db.prepare("SELECT stage_id FROM leads WHERE id=?").get(id).stage_id;

let falhas = 0;
async function caso(nome, fn) { try { await fn(); console.log("  ✓", nome); } catch (e) { falhas++; console.log("  ✗", nome, "\n   ", e.message); } }

await caso("1. Desligada: o corretor avança como sempre", async () => {
  const L = lead();
  const r = await req(tM, "PATCH", `/leads/${L}/stage`, { stage_id: ATEND });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(etapaDe(L), ATEND);
});

await caso("2. Ligada: sem conversa, o lead fica e nasce um pedido", async () => {
  assert.equal((await req(tM, "PATCH", "/etapa-pedidos/config", { ligada: true })).status, 403, "corretor não liga");
  assert.equal((await req(tG, "PATCH", "/etapa-pedidos/config", { ligada: true })).status, 200);
  const L = lead();
  const r = await req(tM, "PATCH", `/leads/${L}/stage`, { stage_id: ATEND });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.ok(r.body.pendente);
  assert.equal(etapaDe(L), LEAD);
  const p = await req(tM, "GET", `/leads/${L}/etapa-pedido`);
  assert.equal(p.body.pedido.para, "Atendimento");
});

await caso("3. Com conversa, o corretor avança direto", async () => {
  const L = lead();
  db.prepare("INSERT INTO messages (id,lead_id,direction,body,created_at) VALUES (?,?,?,?,?)").run("m_" + randomUUID(), L, "in", "Oi", Date.now());
  const r = await req(tM, "PATCH", `/leads/${L}/stage`, { stage_id: ATEND });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(etapaDe(L), ATEND);
});

await caso("4. Voltar, ir para perda e a gestão avançar não pedem nada", async () => {
  const L = lead(ATEND);
  assert.equal((await req(tM, "PATCH", `/leads/${L}/stage`, { stage_id: LEAD })).status, 200);
  assert.equal(etapaDe(L), LEAD);
  const L2 = lead();
  assert.equal((await req(tM, "PATCH", `/leads/${L2}/stage`, { stage_id: PERDIDO })).status, 200);
  const L3 = lead();
  assert.equal((await req(tG, "PATCH", `/leads/${L3}/stage`, { stage_id: PASTA })).status, 200);
  assert.equal(etapaDe(L3), PASTA);
});

await caso("5. O gestor vê o pedido, aprova e o lead vai; recusar deixa onde está", async () => {
  const A = lead(), B = lead();
  await req(tM, "PATCH", `/leads/${A}/stage`, { stage_id: PASTA });
  await req(tM, "PATCH", `/leads/${B}/stage`, { stage_id: ATEND });
  const lista = await req(tG, "GET", "/etapa-pedidos");
  const pa = lista.body.pedidos.find(p => p.lead_id === A), pb = lista.body.pedidos.find(p => p.lead_id === B);
  assert.ok(pa && pb, "os dois pedidos aparecem para o gestor");
  assert.equal((await req(tM, "GET", "/etapa-pedidos")).body.pedidos.length, 0, "corretor não vê a fila de pedidos");
  const ok = await req(tG, "POST", `/etapa-pedidos/${pa.id}/aprovar`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(etapaDe(A), PASTA);
  const e = db.prepare("SELECT motivo, user_id FROM lead_etapas WHERE lead_id=? ORDER BY created_at DESC LIMIT 1").get(A);
  assert.equal(e.user_id, marina, "a mudança fica no nome de quem pediu");
  assert.equal((await req(tG, "POST", `/etapa-pedidos/${pb.id}/recusar`)).status, 200);
  assert.equal(etapaDe(B), LEAD);
  assert.equal((await req(tG, "POST", `/etapa-pedidos/${pb.id}/aprovar`)).status, 409, "decidido não se decide de novo");
});

await caso("6. Corretor não decide; lead que mudou de etapa vence o pedido", async () => {
  const L = lead();
  await req(tM, "PATCH", `/leads/${L}/stage`, { stage_id: ATEND });
  const p = (await req(tG, "GET", "/etapa-pedidos")).body.pedidos.find(x => x.lead_id === L);
  assert.equal((await req(tM, "POST", `/etapa-pedidos/${p.id}/aprovar`)).status, 403);
  db.prepare("UPDATE leads SET stage_id=? WHERE id=?").run(PASTA, L);
  assert.equal((await req(tG, "POST", `/etapa-pedidos/${p.id}/aprovar`)).status, 409);
  assert.equal(etapaDe(L), PASTA);
});

console.log(falhas ? `\n${falhas} falha(s).` : "\nTudo certo.");
process.exit(falhas ? 1 : 0);
