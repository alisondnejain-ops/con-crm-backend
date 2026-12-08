/* FUNIS COM VISÃO COMPLETA (08/12/2026): o gerente vê inteiro o funil que a
   diretoria marcou, e os números por pessoa não mudam. Rodar:  npm run teste:funis-inteiros */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-funis-inteiros.db");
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
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob F", "F-" + org, Date.now());
const novo = (nome, email, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, email, senha, role, cargo, Date.now()); return id; };
novo("Diretora", "d@f.com", "adm", "diretor");
const gerA = novo("Gerente A", "ga@f.com", "adm");
const ana = novo("Ana", "a@f.com", "corretor"), caio = novo("Caio", "c@f.com", "corretor"), sdr = novo("Atendente", "s@f.com", "sdr");
const nivel = (nome, resp) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?)").run(id, org, nome, 0, Date.now(), resp); return id; };
const nA = nivel("Gerência A", gerA), nB = nivel("Gerência B", null);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nA, ana);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nB, caio);
const { criarDoTemplate, garantirPipelinePadrao } = await import("../src/services/pipelines.js");
garantirPipelinePadrao(org);
const comercial = db.prepare("SELECT id FROM pipelines WHERE org_id=? AND is_default=1").get(org).id;
const sdrPipe = criarDoTemplate(org, "sdr", { name: "SDR" }).id || db.prepare("SELECT id FROM pipelines WHERE org_id=? AND name='SDR'").get(org).id;
const etapa = (pid) => db.prepare("SELECT id, name FROM pipeline_stages WHERE pipeline_id=? ORDER BY ordem LIMIT 1").get(pid);
const lead = (nome, dono, pid) => { const id = "l_" + randomUUID(), e = etapa(pid);
  db.prepare("INSERT INTO leads (id,org_id,name,phone,assigned_to,stage,stage_id,pipeline_id,created_at,assigned_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(id, org, nome, "55879" + Math.floor(Math.random() * 1e8), dono, e.name, e.id, pid, Date.now(), Date.now()); return id; };
const lAna = lead("Cliente da Ana", ana, comercial), lCaio = lead("Cliente do Caio", caio, comercial);
const lSdr = lead("No SDR com a atendente", sdr, sdrPipe), lFilaSdr = lead("No SDR sem dono", null, sdrPipe);
const lCaioSdr = lead("No SDR com o Caio (outra gerência)", caio, sdrPipe);
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const cli = (t) => (p, o = {}) => fetch(BASE + p, { ...o, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const D = cli(await login("d@f.com")), GA = cli(await login("ga@f.com"));
const { limparCache } = await import("../src/services/acesso.js");
let falhas = 0, r;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };
const agora = (d) => d.operacional.reduce((s, e) => s + e.leads_agora, 0);
let painelAntes, scoreAntes, relAntes;

await caso("1. Sem a liberação, o gerente não vê o funil de SDR", async () => {
  r = await GA("/leads"); const ids = r.body.map(l => l.id);
  assert.ok(ids.includes(lAna)); assert.ok(!ids.includes(lSdr)); assert.ok(!ids.includes(lFilaSdr)); assert.ok(!ids.includes(lCaio));
  assert.equal((await GA(`/leads/${lSdr}`)).status, 403);
  assert.equal(agora((await GA(`/painel/funil/${sdrPipe}`)).body), 0);
  painelAntes = (await GA("/painel/geral?periodo=mes")).body;
  scoreAntes = (await GA("/reports/score?periodo=mes")).body;
  relAntes = (await GA("/reports?periodo=mes")).body;
});
await caso("2. A diretoria libera o funil de SDR inteiro para o gerente", async () => {
  r = await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, funis: [sdrPipe] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.regras.find(x => x.alvo_id === gerA).funis, [sdrPipe]);
  limparCache();
});
await caso("3. Agora ele vê os leads do SDR (de qualquer dono) e abre a ficha; o comercial de outra gerência continua fora", async () => {
  r = await GA("/leads"); const ids = r.body.map(l => l.id);
  assert.ok(ids.includes(lSdr)); assert.ok(ids.includes(lFilaSdr)); assert.ok(ids.includes(lAna)); assert.ok(!ids.includes(lCaio));
  assert.equal((await GA(`/leads/${lSdr}`)).status, 200);
  assert.equal((await GA(`/leads/${lCaio}`)).status, 403);
});
await caso("3b. O funil inteiro NÃO mostra lead de corretor de outra gerência (09/12/2026)", async () => {
  r = await GA("/leads"); assert.ok(!r.body.some(l => l.id === lCaioSdr));
  assert.equal((await GA(`/leads/${lCaioSdr}`)).status, 403);
  const c = (await GA(`/painel/funil/${sdrPipe}/conferencia?conjunto=base`)).body;
  assert.ok(!JSON.stringify(c).includes("Caio"), "a lista do funil não traz o lead do Caio");
});
await caso("4. O funil de SDR na Visão geral é o mesmo da diretoria (e do Kanban); o comercial continua o da gerência", async () => {
  const g = (await GA(`/painel/funil/${sdrPipe}`)).body, d = (await D(`/painel/funil/${sdrPipe}`)).body;
  assert.equal(agora(g), 2, "fila e atendente, sem o lead do Caio"); assert.equal(agora(d), 3);
  assert.equal(agora((await GA(`/painel/funil/${comercial}`)).body), 1, "comercial: só o da Ana");
  assert.equal(agora((await D(`/painel/funil/${comercial}`)).body), 2);
  const vg = (await GA(`/painel?periodo=mes&pipeline_id=${sdrPipe}`)).body;
  assert.ok(!JSON.stringify(vg).includes("Caio"), "Visão geral com o funil de SDR sem a outra gerência");
});
await caso("5. Os números por pessoa (Painel, Score, Relatórios) não mudaram", async () => {
  const semHora = (x) => JSON.stringify(x, (k, v) => ["agora", "gerado_em", "atualizado_em", "corte"].includes(k) ? undefined : v);
  assert.equal(semHora((await GA("/painel/geral?periodo=mes")).body.kpis || (await GA("/painel/geral?periodo=mes")).body), semHora(painelAntes.kpis || painelAntes));
  assert.equal(semHora((await GA("/reports/score?periodo=mes")).body), semHora(scoreAntes));
  assert.equal(semHora((await GA("/reports?periodo=mes")).body), semHora(relAntes));
});
await caso("6. O gerente com Permissões liberadas não repassa um funil que ele não vê inteiro", async () => {
  const { padraoDoGerente } = await import("../src/services/acesso.js");
  const tab = padraoDoGerente(); for (const a of Object.keys(tab["equipe.permissoes"])) tab["equipe.permissoes"][a] = true;
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, funis: [sdrPipe], ferramentas: tab } })).status, 200);
  limparCache();
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, funis: [comercial] } })).status, 403);
  assert.equal((await GA("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: ana, funis: [sdrPipe] } })).status, 200);
});
await caso("7. Tirar o funil da regra fecha de novo", async () => {
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, funis: [] } })).status, 200);
  limparCache();
  assert.ok(!(await GA("/leads")).body.some(l => l.id === lSdr));
  assert.equal((await GA(`/leads/${lSdr}`)).status, 403);
});

await caso("8. Gerente que é MEMBRO do nível de cima, com 'Leads da equipe' sem escolher equipe, vê só a gerência dele", async () => {
  const topo = nivel("Diretoria", null);
  db.prepare("UPDATE estrutura_niveis SET pai_id=? WHERE id IN (?,?)").run(topo, nA, nB);
  db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(topo, gerA);
  assert.equal((await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, escopo: "equipe", equipes: [] } })).status, 200);
  limparCache();
  r = await GA("/leads"); const ids = r.body.map(l => l.id);
  assert.ok(ids.includes(lAna)); assert.ok(!ids.includes(lCaio)); assert.ok(!ids.includes(lCaioSdr));
  assert.equal((await GA(`/leads/${lCaio}`)).status, 403);
});

console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — funis com visão completa.");
process.exit(falhas ? 1 : 0);
