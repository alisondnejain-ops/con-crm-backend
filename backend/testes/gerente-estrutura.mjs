/* O GERENTE NA ESTRUTURA DA PRÓPRIA GERÊNCIA (08/12/2026): só com a liberação
   da diretoria, só dentro da gerência dele, e sem dar mais do que tem.
   Rodar:  npm run teste:gerente-estrutura */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-gerente-estrutura.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4691";
process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4691";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob G", "G-" + org, Date.now());
const novo = (nome, email, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, email, senha, role, cargo, Date.now()); return id; };
const dir = novo("Diretora", "d@g.com", "adm", "diretor");
const gerA = novo("Gerente A", "ga@g.com", "adm");
const ana = novo("Ana", "a@g.com", "corretor"), caio = novo("Caio", "c@g.com", "corretor"), novato = novo("Novato", "n@g.com", "corretor");
const nivel = (nome, resp, pai = null) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,pai_id,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?,?)").run(id, org, nome, pai, 0, Date.now(), resp); return id; };
const nDir = nivel("Diretoria", dir), nA = nivel("Gerência A", gerA, nDir), nB = nivel("Gerência B", null, nDir);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nA, ana);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nB, caio);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nA, gerA);
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const cli = (t) => (p, o = {}) => fetch(BASE + p, { ...o, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const D = cli(await login("d@g.com")), GA = cli(await login("ga@g.com"));
const { limparCache } = await import("../src/services/acesso.js");
let falhas = 0, r;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };

await caso("1. Sem a liberação da diretoria, o gerente só vê a estrutura", async () => {
  r = await GA("/estrutura"); assert.equal(r.status, 200);
  assert.ok(!r.body.pessoas.some(p => p.id === novato), "sem liberação, não vê quem está sem nível");
  assert.equal((await GA("/estrutura/niveis", { method: "POST", body: { nome: "Time 1", pai_id: nA } })).status, 403);
  assert.equal((await GA(`/estrutura/pessoas/${ana}`, { method: "PATCH", body: { participa_indicadores: true } })).status, 403);
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, escopo: "proprio" } })).status, 403);
});

// A diretoria libera Estrutura e Permissões para o gerente (a partir do padrão dele).
const { padraoDoGerente } = await import("../src/services/acesso.js");
const tab = padraoDoGerente();
for (const k of ["equipe.estrutura", "equipe.permissoes"]) for (const a of Object.keys(tab[k])) tab[k][a] = true;
await caso("2. A diretoria libera; o gerente põe um corretor sem nível na gerência e cria um time dentro dela", async () => {
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, ferramentas: tab } })).status, 200);
  limparCache();
  r = await GA("/estrutura"); assert.ok(r.body.pessoas.some(p => p.id === novato), "agora vê quem está sem nível");
  assert.ok(!r.body.pessoas.some(p => p.id === caio), "e não vê a outra gerência");
  r = await GA(`/estrutura/niveis/${nA}`, { method: "PATCH", body: { nome: "Gerência A", pai_id: null, integrantes: [gerA, ana, novato] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = db.prepare("SELECT pai_id, responsavel_id FROM estrutura_niveis WHERE id=?").get(nA);
  assert.equal(g.pai_id, nDir, "o nível da gerência não muda de lugar"); assert.equal(g.responsavel_id, gerA);
  assert.equal(db.prepare("SELECT nivel_id FROM users WHERE id=?").get(novato).nivel_id, nA);
  r = await GA("/estrutura/niveis", { method: "POST", body: { nome: "Time 1", pai_id: nA, integrantes: [novato] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});
await caso("3. O gerente não sai da gerência: nada no topo, nada na outra gerência, nem pessoa de fora", async () => {
  assert.equal((await GA("/estrutura/niveis", { method: "POST", body: { nome: "Topo", pai_id: null } })).status, 403);
  assert.equal((await GA("/estrutura/niveis", { method: "POST", body: { nome: "X", pai_id: nB } })).status, 403);
  assert.equal((await GA(`/estrutura/niveis/${nB}`, { method: "PATCH", body: { nome: "B", integrantes: [] } })).status, 403);
  assert.equal((await GA(`/estrutura/niveis/${nA}`, { method: "PATCH", body: { nome: "A", integrantes: [gerA, ana, caio] } })).status, 403, "puxar corretor de outra gerência");
  assert.equal((await GA(`/estrutura/niveis/${nA}`, { method: "DELETE" })).status, 403, "não apaga a própria gerência");
  assert.equal((await GA(`/estrutura/pessoas/${caio}`, { method: "PATCH", body: { nivel_id: nA } })).status, 403);
  assert.equal((await GA(`/estrutura/pessoas/${dir}`, { method: "PATCH", body: { participa_indicadores: true } })).status, 403);
  assert.equal(db.prepare("SELECT nivel_id FROM users WHERE id=?").get(caio).nivel_id, nB);
});
await caso("4. Permissões: só da gerência, nunca as próprias, e sem dar mais do que tem", async () => {
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, escopo: "proprio" } })).status, 200);
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: caio, escopo: "proprio" } })).status, 403, "outra gerência");
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, escopo: "operacao" } })).status, 403, "ele mesmo");
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "nivel", alvo_id: nA, quem: "todos", escopo: "operacao" } })).status, 403, "o nível dele o incluiria");
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, escopo: "operacao" } })).status, 403, "visão da operação");
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, escopo: "equipe", equipes: [nB] } })).status, 403, "equipe de fora");
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, ferramentas: { "marketing.disparos": { consultar: true } } } })).status, 403, "ferramenta que ele não tem");
  r = await GA("/estrutura/permissoes"); assert.ok(r.body.regras.every(x => x.alvo_id !== caio));
  const regraCaio = db.prepare("INSERT INTO acesso_regras (id,org_id,alvo_tipo,alvo_id,quem,escopo,equipes_json,atualizado_em) VALUES (?,?,?,?,?,?,?,?)");
  regraCaio.run("acr_x", org, "pessoa", caio, "todos", "proprio", "[]", Date.now());
  assert.equal((await GA("/estrutura/permissoes/acr_x", { method: "DELETE" })).status, 403);
});
await caso("5. Disponibilidade: só de quem é da gerência dele", async () => {
  assert.equal((await GA("/distribution/availability", { method: "POST", body: { user_id: ana, available: false } })).status, 200);
  assert.equal((await GA("/distribution/availability", { method: "POST", body: { user_id: caio, available: false } })).status, 403);
  assert.equal((await D("/distribution/availability", { method: "POST", body: { user_id: caio, available: false } })).status, 200, "a diretoria muda de todos");
});
await caso("6. A diretoria continua mexendo em tudo", async () => {
  assert.equal((await D("/estrutura/niveis", { method: "POST", body: { nome: "Gerência C", pai_id: nDir } })).status, 200);
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: caio, escopo: "equipe", equipes: [nB] } })).status, 200);
});

await caso("7. Com a permissão PERSONALIZADA (escopo salvo), o gerente continua mexendo na estrutura da gerência", async () => {
  // A tela da aba Permissões grava também "quais leads vê"; antes, isso o fazia deixar de ser gerente.
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, escopo: "equipe", equipes: [nA], ferramentas: tab } })).status, 200);
  limparCache();
  r = await GA("/auth/me"); assert.equal(r.body.user ? r.body.user.chefia : r.body.chefia, true, "a sessão diz que ele chefia um nível");
  r = await GA(`/estrutura/niveis/${nA}`, { method: "PATCH", body: { nome: "Gerência A (editada)" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await GA(`/estrutura/niveis/${nB}`, { method: "PATCH", body: { nome: "Outra" } })).status, 403, "a outra gerência continua fechada");
});
console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — gerente na estrutura da gerência.");
process.exit(falhas ? 1 : 0);
