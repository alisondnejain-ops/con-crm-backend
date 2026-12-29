/* A ATENDENTE DO CORRESPONDENTE TEM O ACESSO SIMPLES (29/12/2026, services/kit-cca.js).

   1. Na conta de correspondente com equipe, quem se cadastra como atendente
      vira o papel de corretor (só os leads e os números dela).
   2. Ela não vê a Equipe, nem os relatórios das outras, nem os leads das outras.
   3. O lead novo pelo WhatsApp vai para uma atendente disponível pela roleta.
   4. A atendente que já existia (papel de supervisão) passa ao acesso simples no start.
   5. Imobiliária não muda: a atendente continua supervisora.

   Rodar:  npm run teste:atendente-cca */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-atendente-cca.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4843";
process.env.MARKETING_AGENDADOR = "0";
process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const agora = Date.now();
// Conta de correspondente com uma atendente antiga (papel de supervisão) e uma imobiliária.
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,tipo) VALUES ('org_cca','ML','ML-1',?,'imobiliaria')").run(agora);
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES
  ('u_g','org_cca','Maíra','maira@ml.com',?,'adm',0,?,'ativo'),
  ('u_velha','org_cca','Ana','ana@ml.com',?,'sdr',1,?,'ativo')`).run(senha, agora, senha, agora);
const { aplicarKitCca } = await import("../src/services/kit-cca.js");
aplicarKitCca("org_cca", { id: "u_g" });
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES ('org_im','Imob','IM-1',?)").run(agora);
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES
  ('u_gi','org_im','Gi','gi@im.com',?,'adm',0,?,'ativo'),
  ('u_sdr','org_im','Vanessa','vanessa@im.com',?,'sdr',1,?,'ativo')`).run(senha, agora, senha, agora);

await import("../src/server.js");
const BASE = "http://localhost:4843";
await new Promise(r => setTimeout(r, 900));
const json = (m, corpo, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(BASE + c, json(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const login = async (email, password = "123456") => (await (await fetch(BASE + "/auth/login", json("POST", { email, password }))).json()).token;

let falhas = 0;
const caso = async (nome, fn) => { try { await fn(); console.log("ok  ", nome); } catch (e) { falhas++; console.log("FALHOU", nome, "\n   ", e.message); } };

await caso("4. a atendente que já existia passou ao acesso simples no start", async () => {
  assert.equal(db.prepare("SELECT role FROM users WHERE id = 'u_velha'").get().role, "corretor");
});

await caso("5. imobiliária não muda: a atendente continua supervisora", async () => {
  assert.equal(db.prepare("SELECT role FROM users WHERE id = 'u_sdr'").get().role, "sdr");
  const t = await login("vanessa@im.com");
  assert.equal((await chamar(t, "/auth/users")).status, 200, "atendente da imobiliária vê a equipe");
});

let tNova;
await caso("1. cadastro como atendente vira o acesso simples", async () => {
  const r = await chamar(null, "/auth/register", "POST", { name: "Bia", email: "bia@ml.com", phone: "87991112222", adm_code: "ML-1", funcao: "atendente" });
  assert.ok(r.status < 300, JSON.stringify(r.d));
  const u = db.prepare("SELECT * FROM users WHERE email = 'bia@ml.com'").get();
  assert.equal(u.role, "corretor");
  db.prepare("UPDATE users SET status='ativo', pass_hash=?, available=1 WHERE id = ?").run(senha, u.id);
  tNova = await login("bia@ml.com");
  assert.ok(tNova);
});

await caso("2. ela não vê a Equipe, nem os relatórios nem os leads das outras", async () => {
  assert.equal((await chamar(tNova, "/auth/users")).status, 403, "Equipe fechada");
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,stage,assigned_to,created_at) VALUES ('l_ana','org_cca','Cliente da Ana','5587990000001','Novo lead','u_velha',?)`).run(agora);
  const l = await chamar(tNova, "/leads");
  const lista = Array.isArray(l.d) ? l.d : (l.d.leads || []);
  assert.ok(!lista.some(x => x.id === "l_ana"), "não vê o lead da outra");
  assert.equal((await chamar(tNova, "/leads/l_ana")).status, 403);
  const rel = await chamar(tNova, "/reports?periodo=mes");
  const nomes = JSON.stringify(rel.d);
  assert.ok(!/Ana/.test(nomes), "relatório sem os números da outra");
});

await caso("3. lead novo pelo WhatsApp vai para uma atendente disponível pela roleta", async () => {
  db.prepare("UPDATE users SET available = 0 WHERE id = 'u_velha'").run();
  const casa = db.prepare("SELECT * FROM canais WHERE org_id = 'org_cca' AND tipo = 'imobiliaria'").get();
  const tok = "tok-cca-" + Date.now();
  if (casa) db.prepare("UPDATE canais SET token = ?, token_hash = NULL, host = 'http://127.0.0.1:1' WHERE id = ?").run(tok, casa.id);
  else db.prepare("INSERT INTO canais (id,org_id,tipo,host,token,created_at) VALUES ('c_cca','org_cca','imobiliaria','http://127.0.0.1:1',?,?)").run(tok, agora);
  db.prepare("UPDATE orgs SET uazapi_host = 'http://127.0.0.1:1', uazapi_token = ? WHERE id = 'org_cca'").run(tok);
  const r = await fetch(BASE + "/webhooks/uazapi", json("POST", { token: tok, EventType: "messages",
    message: { chatid: "5587993334444@s.whatsapp.net", sender: "5587993334444@s.whatsapp.net", fromMe: false, text: "Oi, quero consórcio", messageid: "MSG-CCA-1", senderName: "Carlos", messageType: "conversation" } }));
  assert.ok(r.status < 300);
  await new Promise(r2 => setTimeout(r2, 600));
  const lead = db.prepare("SELECT * FROM leads WHERE org_id = 'org_cca' AND phone LIKE '%93334444'").get();
  assert.ok(lead, "lead criado");
  assert.equal(lead.assigned_to, db.prepare("SELECT id FROM users WHERE email = 'bia@ml.com'").get().id, "a atendente disponível recebeu");
});

console.log(falhas ? `\n${falhas} caso(s) falharam` : "\nTodos os casos passaram.");
process.exit(falhas ? 1 : 0);
