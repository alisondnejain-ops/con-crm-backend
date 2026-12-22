/* A CONTA DE OUTRO RAMO (22/12/2026, services/kit-negocio.js).

   1. A página /negocio cria a conta (empresa, sem cartão) com o ramo, o funil
      "Atendimento" com os marcos e as mensagens genéricas; o funil imobiliário sai.
   2. Ramo vazio é recusado.
   3. Criar a senha liga o teste; a sessão traz o ramo e "não montada".
   4. O assistente do gestor recebe o bloco de montagem com o ramo.
   5. organizar_painel grava os indicadores da conta (a sessão devolve) e
      concluir_montagem marca a conta como montada; corretor não conclui.
   6. A palavra-chave não recomenda etapa na conta de outro ramo.
   7. O cadastro de imobiliária do site não muda.

   Rodar:  npm run teste:negocio */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-negocio.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4847";
process.env.MARKETING_AGENDADOR = "0";
process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const BASE = "http://localhost:4847";
await new Promise(r => setTimeout(r, 700));

const json = (m, corpo, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(BASE + c, json(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const login = async (email, password) => (await (await fetch(BASE + "/auth/login", json("POST", { email, password }))).json()).token;
const tokenDoLink = (link) => new URL(link).searchParams.get("token");
const dias = (ms) => Math.round((ms - Date.now()) / 86400000);

let ok = 0; const caso = async (nome, fn) => { await fn(); ok++; console.log("✓", nome); };
let orgId, link, token;

await caso("1. Cadastro /negocio: empresa sem cartão, com o ramo e o funil de partida", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { vertical: "negocio", ramo: "Clínica de estética", tipo: "autonomo",
    marca: "Clínica Bella", nome: "Paula Teste", email: "paula@bella.com", telefone: "87991113333", pais: "BR", plano: "plus_mensal" });
  assert.equal(r.status, 201, JSON.stringify(r.d));
  assert.equal(r.d.negocio, "Clínica de estética"); assert.equal(r.d.plano, null); assert.equal(r.d.tipo, "imobiliaria");
  link = r.d.link;
  orgId = db.prepare("SELECT org_id FROM users WHERE email = 'paula@bella.com'").get().org_id;
  const o = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  assert.equal(o.negocio, "Clínica de estética"); assert.equal(o.exige_cartao, 0); assert.ok(!o.correspondente);
  assert.ok(!o.negocio_montado_em);
  const funis = db.prepare("SELECT name, is_default FROM pipelines WHERE org_id = ? AND is_active = 1").all(orgId);
  assert.deepEqual(funis.map(f => f.name), ["Atendimento"]);
  assert.equal(funis[0].is_default, 1);
  const marcos = db.prepare(`SELECT s.name, s.marco, s.status_type FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
    WHERE p.org_id = ? AND p.name = 'Atendimento' ORDER BY s.ordem`).all(orgId);
  assert.equal(marcos.find(m => m.name === "Atendido").marco, "visita");
  assert.equal(marcos.find(m => m.name === "Fechado").status_type, "ganho");
  const msgs = db.prepare("SELECT titulo, corpo FROM mensagens_rapidas WHERE org_id = ?").all(orgId);
  assert.equal(msgs.length, 4);
  assert.ok(!msgs.some(m => /imobili|im[oó]vel/i.test(m.corpo)), "mensagem pronta fala de imóvel");
});

await caso("2. Ramo vazio é recusado", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { vertical: "negocio", ramo: " ", marca: "X", nome: "Fulano Teste",
    email: "x@x.com", telefone: "87991114444", pais: "BR" });
  assert.equal(r.status, 400);
  assert.ok(!db.prepare("SELECT 1 FROM users WHERE email = 'x@x.com'").get());
});

await caso("3. Criar a senha liga o teste; a sessão traz o ramo", async () => {
  const s = await chamar(null, "/auth/set-password", "POST", { token: tokenDoLink(link), password: "segredo1" });
  assert.equal(s.status, 200, JSON.stringify(s.d));
  const { TRIAL_DIAS } = await import("../src/services/assinatura.js");
  const o = db.prepare("SELECT trial_ate FROM orgs WHERE id = ?").get(orgId);
  assert.ok([TRIAL_DIAS - 1, TRIAL_DIAS].includes(dias(o.trial_ate)), "trial: " + dias(o.trial_ate));
  token = await login("paula@bella.com", "segredo1");
  const me = await chamar(token, "/auth/me");
  assert.equal(me.d.org.negocio, "Clínica de estética");
  assert.equal(me.d.org.negocio_montado, false);
  assert.equal(me.d.org.correspondente, false);
});

await caso("4. O assistente do gestor recebe o bloco de montagem", async () => {
  const { sistemaDeConfig } = await import("../src/services/assistente.js");
  const u = db.prepare("SELECT * FROM users WHERE email = 'paula@bella.com'").get();
  const org = db.prepare("SELECT id, name, tipo, negocio, negocio_montado_em FROM orgs WHERE id = ?").get(orgId);
  const txt = sistemaDeConfig(u, org).map(b => b.text).join("\n");
  assert.ok(txt.includes("ESTA CONTA NÃO É DE IMOBILIÁRIA") && txt.includes("Clínica de estética"));
  assert.ok(txt.includes("MONTAGEM DA CONTA"));
  const imob = db.prepare("SELECT id, name, tipo FROM orgs WHERE id <> ? LIMIT 1").get(orgId) || { name: "Outra", tipo: "imobiliaria" };
  assert.ok(!sistemaDeConfig(u, imob).map(b => b.text).join("\n").includes("MONTAGEM DA CONTA"));
});

await caso("5. Painel da conta e conclusão da montagem", async () => {
  const p = await chamar(token, "/reports/painel-padrao", "PUT", { kpis: ["leads", "vendas", "inexistente", "visitas"] });
  assert.equal(p.status, 200, JSON.stringify(p.d));
  assert.deepEqual(p.d.painel_kpis, ["leads", "vendas", "visitas"]);
  const me = await chamar(token, "/auth/me");
  assert.deepEqual(me.d.org.painel_kpis, ["leads", "vendas", "visitas"]);
  // Um corretor da conta não conclui a montagem.
  const bcrypt = (await import("bcryptjs")).default;
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
    VALUES ('u_cons',?,'Consultora','cons@bella.com',?,'corretor',1,?,'ativo')`).run(orgId, bcrypt.hashSync("123456", 8), Date.now());
  const tc = await login("cons@bella.com", "123456");
  const negado = await chamar(tc, "/assistente/montagem/concluir", "POST", {});
  assert.equal(negado.status, 403);
  const c = await chamar(token, "/assistente/montagem/concluir", "POST", {});
  assert.equal(c.status, 200, JSON.stringify(c.d));
  assert.ok(db.prepare("SELECT negocio_montado_em FROM orgs WHERE id = ?").get(orgId).negocio_montado_em);
  assert.equal((await chamar(token, "/auth/me")).d.org.negocio_montado, true);
});

await caso("6. A palavra-chave não recomenda etapa na conta de outro ramo", async () => {
  const etapa = db.prepare(`SELECT s.id, s.name, p.id pid FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
    WHERE p.org_id = ? AND s.name = 'Em conversa'`).get(orgId);
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,stage,pipeline_id,stage_id,assigned_to,created_at)
    VALUES ('l_neg',?,'Cliente Teste','5587991115555',?,?,?,'u_cons',?)`).run(orgId, etapa.name, etapa.pid, etapa.id, Date.now());
  db.prepare(`INSERT INTO messages (id,lead_id,direction,body,created_at) VALUES ('m_neg','l_neg','in','pode mandar o contrato e a documentação para a visita?',?)`).run(Date.now());
  const tc = await login("cons@bella.com", "123456");
  const r = await chamar(tc, "/leads/l_neg/messages", "POST", { body: "Claro, já te mando." });
  assert.ok(r.status < 500, JSON.stringify(r.d));
  const l = db.prepare("SELECT sugestao_etapa FROM leads WHERE id = 'l_neg'").get();
  assert.ok(!l.sugestao_etapa, "não devia recomendar etapa: " + l.sugestao_etapa);
});

await caso("7. O cadastro de imobiliária do site não muda", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { tipo: "imobiliaria", marca: "Imob Nova", nome: "Rui Teste",
    email: "rui@imob.com", telefone: "87991116666", pais: "BR" });
  assert.equal(r.status, 201, JSON.stringify(r.d));
  const o = db.prepare("SELECT o.* FROM orgs o JOIN users u ON u.org_id = o.id WHERE u.email = 'rui@imob.com'").get();
  assert.ok(!o.negocio); assert.equal(o.exige_cartao, 1);
  assert.ok(!db.prepare("SELECT 1 FROM pipelines WHERE org_id = ? AND name = 'Atendimento'").get(o.id));
});

console.log(`\n${ok} casos passaram.`);
process.exit(0);
