/* METAS POR GERÊNCIA (05/12/2026): a diretoria vê e define todas; o gerente só
   a gerência dele e os corretores dela. Rodar:  npm run teste:metas-escopo */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-metas-escopo.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4673";
process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4673";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob M", "M-" + org, Date.now());
const novo = (nome, email, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, email, senha, role, cargo, Date.now()); return id; };
novo("Diretora", "d@m.com", "adm", "diretor");
const gerA = novo("Gerente A", "ga@m.com", "adm");
const ana = novo("Ana", "a@m.com", "corretor"), caio = novo("Caio", "c@m.com", "corretor");
const nivel = (nome, resp) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?)").run(id, org, nome, 0, Date.now(), resp); return id; };
const nA = nivel("Gerência A", gerA), nB = nivel("Gerência B", null);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nA, ana);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nB, caio);
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const cli = (t) => (p, o = {}) => fetch(BASE + p, { ...o, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const D = cli(await login("d@m.com")), GA = cli(await login("ga@m.com"));
let falhas = 0, r;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };

await caso("1. A diretora vê a operação, as duas gerências e todos os corretores", async () => {
  r = await D("/painel/metas"); assert.equal(r.status, 200);
  assert.ok(r.body.operacao);
  assert.equal(r.body.niveis.length, 2);
  assert.deepEqual(r.body.corretores.map(c => c.id).sort(), [ana, caio].sort());
});
await caso("2. O gerente vê só a gerência dele e os corretores dela", async () => {
  r = await GA("/painel/metas"); assert.equal(r.status, 200);
  assert.equal(r.body.operacao, null);
  assert.deepEqual(r.body.niveis.map(n => n.nome), ["Gerência A"]);
  assert.deepEqual(r.body.corretores.map(c => c.id), [ana]);
});
await caso("3. O gerente salva a meta dele e não a dos outros", async () => {
  assert.equal((await GA("/painel/metas", { method: "POST", body: { user_id: ana, ligacoes: 10 } })).status, 200);
  assert.equal((await GA("/painel/metas", { method: "POST", body: { user_id: "nivel:" + nA, ligacoes: 30 } })).status, 200);
  assert.equal((await GA("/painel/metas", { method: "POST", body: { user_id: caio, ligacoes: 10 } })).status, 403);
  assert.equal((await GA("/painel/metas", { method: "POST", body: { user_id: "nivel:" + nB, ligacoes: 10 } })).status, 403);
  assert.equal((await GA("/painel/metas", { method: "POST", body: { ligacoes: 10 } })).status, 403, "operação inteira");
});
await caso("4. Sem diretor na conta, o gestor volta a ver tudo", async () => {
  db.prepare("UPDATE users SET cargo=NULL WHERE email='d@m.com'").run();
  r = await GA("/painel/metas"); assert.ok(r.body.operacao); assert.equal(r.body.corretores.length, 2);
});
console.log(falhas ? `\n${falhas} falha(s)` : "\nTudo certo.");
process.exit(falhas ? 1 : 0);
