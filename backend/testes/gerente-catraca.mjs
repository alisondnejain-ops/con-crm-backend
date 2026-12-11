/* GESTORES NA CATRACA E A CATRACA DO GERENTE (11/12/2026, pedido do Ali).
   1) A diretoria põe cada diretor/gestor/gerente na catraca, um por um.
   2) O gerente monta a catraca da gerência dele sem precisar ver todos os leads.
   Rodar:  npm run teste:gerente-catraca */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-gerente-catraca.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4692";
process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4692";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob C", "C-" + org, Date.now());
let t0 = Date.now();
const novo = (nome, email, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, email, senha, role, cargo, t0++); return id; };
const dir = novo("Diretora", "d@c.com", "adm", "diretor");
const gerA = novo("Gerente A", "ga@c.com", "adm");
const ana = novo("Ana", "a@c.com", "corretor"), bia = novo("Bia", "b@c.com", "corretor"), caio = novo("Caio", "c@c.com", "corretor");
const nivel = (nome, resp, pai = null) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,pai_id,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?,?)").run(id, org, nome, pai, 0, Date.now(), resp); return id; };
const nDir = nivel("Diretoria", dir), nA = nivel("Gerência A", gerA, nDir), nB = nivel("Gerência B", null, nDir);
for (const [u, n] of [[gerA, nA], [ana, nA], [bia, nA], [caio, nB]]) db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(n, u);
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const cli = (t) => (p, o = {}) => fetch(BASE + p, { ...o, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const D = cli(await login("d@c.com")), GA = cli(await login("ga@c.com"));
const { limparCache, padraoDoGerente } = await import("../src/services/acesso.js");
let falhas = 0, r;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };
const naPrincipal = async (c) => (await c("/distribution/rodizio")).body.fila.map(x => x.id);

const chave = (c, id, ligado) => c(`/distribution/na-catraca/${id}`, { method: "PATCH", body: { ligado } });
await caso("1. Sem a chave (o padrão): gestor e diretor fora da catraca principal, como sempre", async () => {
  const ids = await naPrincipal(D);
  assert.ok(!ids.includes(gerA) && !ids.includes(dir));
  assert.deepEqual(ids.sort(), [ana, bia, caio].sort());
  const l = (await D("/distribution/na-catraca")).body;
  assert.equal(l.pode_editar, true);
  assert.ok(l.pessoas.every(p => !p.na_catraca));
});
await caso("2. Só a diretoria liga a chave de uma pessoa; o gerente recebe 403", async () => {
  assert.equal((await chave(GA, gerA, true)).status, 403);
  assert.equal((await chave(D, ana, true)).status, 404, "corretor não tem chave: já está na catraca");
  r = await chave(D, gerA, true);
  assert.equal(r.status, 200); assert.equal(r.body.na_catraca, true);
});
await caso("3. Ligado: o gerente entra na catraca e na disponibilidade; o diretor só se tiver a chave", async () => {
  let ids = await naPrincipal(D);
  assert.ok(ids.includes(gerA), "o gerente está na roda");
  assert.ok(!ids.includes(dir), "o diretor sem chave fica fora");
  const att = (await D("/distribution/attendants")).body.map(x => x.id);
  assert.ok(att.includes(gerA) && !att.includes(dir));
  assert.equal((await chave(D, dir, true)).status, 200);
  assert.ok((await naPrincipal(D)).includes(dir), "com a chave, o diretor entra");
  await chave(D, dir, false);
  assert.ok(!(await naPrincipal(D)).includes(dir));
  // A sessão do gerente diz que ele está na catraca (é o que mostra o botão Disponibilidade).
  assert.equal((await GA("/auth/me")).body.user?.na_catraca ?? (await GA("/auth/me")).body.na_catraca, true);
  db.prepare("UPDATE users SET available=1, available_desde=? WHERE id=?").run(Date.now(), gerA);
  db.prepare("UPDATE users SET available=0 WHERE id IN (?,?,?)").run(ana, bia, caio);
  const f = (await D("/distribution/rodizio")).body;
  assert.equal(f.proximo && f.proximo.id, gerA, "único disponível é o gerente");
  db.prepare("UPDATE users SET available=0 WHERE id=?").run(gerA);
  assert.equal((await D("/distribution/rodizio")).body.proximo, null, "indisponível não recebe");
  db.prepare("UPDATE users SET available=1, available_desde=? WHERE id IN (?,?,?,?)").run(Date.now(), ana, bia, caio, gerA);
});
await caso("4. Com a chave, o gerente pode ser posto numa catraca de produto; sem ela, não", async () => {
  r = await D("/distribution/catracas", { method: "POST", body: { nome: "Com gerente", entrega: "corretor", membros: [gerA, ana] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await chave(D, gerA, false);
  r = await D("/distribution/catracas", { method: "POST", body: { nome: "Sem gerente", entrega: "corretor", membros: [gerA] } });
  assert.equal(r.status, 400);
  assert.ok(!(await naPrincipal(D)).includes(gerA), "desligou, saiu da principal");
  await chave(D, gerA, true);
});
await caso("5. Sem a liberação da diretoria, o gerente só vê a catraca da gerência dele", async () => {
  r = await GA("/distribution/catracas"); assert.equal(r.status, 200);
  assert.equal(r.body.so_leitura, true);
  assert.ok(r.body.principal.fila.every(x => [gerA, ana, bia].includes(x.id)), "não vê o Caio");
  assert.equal((await GA("/distribution/catracas", { method: "POST", body: { nome: "Time A", entrega: "corretor", membros: [ana] } })).status, 403);
});

// A diretoria libera "Catracas → criar e configurar" para o gerente — SEM dar a visão da operação.
const tab = padraoDoGerente();
for (const a of Object.keys(tab["catracas.config"])) tab["catracas.config"][a] = true;
let minha, mista;
await caso("6. Liberado, o gerente cria a catraca do time dele sem ver todos os leads", async () => {
  r = await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, escopo: "equipe", ferramentas: tab } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  limparCache();
  r = await GA("/distribution/catracas", { method: "POST", body: { nome: "Time A", entrega: "corretor", membros: [ana, bia] } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); minha = r.body.id;
  r = await GA("/distribution/catracas", { method: "POST", body: { nome: "Com o Caio", entrega: "corretor", membros: [ana, caio] } });
  assert.equal(r.status, 403, "não põe gente de outra gerência");
});
await caso("7. Na catraca só da gerência dele, edita tudo", async () => {
  r = await GA(`/distribution/catracas/${minha}`, { method: "PATCH", body: { nome: "Time A2", membros: [ana], tempo_resposta_min: 10 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = db.prepare("SELECT nome, tempo_resposta_min FROM catracas WHERE id=?").get(minha);
  assert.equal(c.nome, "Time A2"); assert.equal(c.tempo_resposta_min, 10);
});
await caso("8. Na catraca com gente de outra equipe, só muda quem é dele; o resto fica", async () => {
  r = await D("/distribution/catracas", { method: "POST", body: { nome: "Mista", entrega: "corretor", membros: [ana, caio] } });
  mista = r.body.id;
  r = await GA("/distribution/catracas"); const vista = r.body.catracas.find(c => c.id === mista);
  assert.deepEqual(vista.membros, [ana], "vê só a Ana"); assert.equal(vista.so_membros, true);
  r = await GA(`/distribution/catracas/${mista}`, { method: "PATCH", body: { nome: "Trocado", membros: [bia] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ms = db.prepare("SELECT user_id FROM catraca_membros WHERE catraca_id=?").all(mista).map(x => x.user_id).sort();
  assert.deepEqual(ms, [bia, caio].sort(), "Caio continua, Ana saiu, Bia entrou");
  assert.equal(db.prepare("SELECT nome FROM catracas WHERE id=?").get(mista).nome, "Mista", "o nome não muda");
  assert.equal((await GA(`/distribution/catracas/${mista}`, { method: "PATCH", body: { nome: "X" } })).status, 403);
});
await caso("9. Apagar catraca continua só da diretoria", async () => {
  assert.equal((await GA(`/distribution/catracas/${minha}`, { method: "DELETE" })).status, 403);
});

console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — gestores na catraca e a catraca do gerente.");
process.exit(falhas ? 1 : 0);
