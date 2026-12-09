/* O GERENTE VÊ SÓ A GERÊNCIA DELE (05/12/2026): metas, leads, números e
   pessoas. A diretoria vê tudo. Rodar:  npm run teste:metas-escopo */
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
const lead = (nome, dono) => { const id = "l_" + randomUUID();
  db.prepare("INSERT INTO leads (id,org_id,name,phone,assigned_to,stage,created_at,assigned_at) VALUES (?,?,?,?,?,?,?,?)").run(id, org, nome, "55879" + Math.floor(Math.random() * 1e8), dono, "Lead", Date.now(), Date.now()); return id; };
const lAna = lead("Cliente da Ana", ana), lCaio = lead("Cliente do Caio", caio), lFila = lead("Na fila", null);
const { limparCache } = await import("../src/services/acesso.js");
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
await caso("4. Leads: o gerente vê só os da gerência dele, e não abre o de fora", async () => {
  r = await GA("/leads"); const ids = r.body.map(l => l.id);
  assert.ok(ids.includes(lAna)); assert.ok(!ids.includes(lCaio)); assert.ok(!ids.includes(lFila), "a fila da casa não é dele");
  assert.equal((await GA(`/leads/${lCaio}`)).status, 403);
  r = await D("/leads"); assert.ok(r.body.some(l => l.id === lCaio));
});
await caso("5. Pessoas: Equipe, filtros e estrutura só com a gerência dele", async () => {
  r = await GA("/auth/users"); assert.ok(!r.body.some(u => u.id === caio)); assert.ok(r.body.some(u => u.id === ana));
  r = await GA("/painel/opcoes"); assert.ok(!r.body.pessoas.some(u => u.id === caio));
  r = await GA("/estrutura"); assert.deepEqual(r.body.niveis.map(n => n.nome), ["Gerência A"]);
  assert.ok(!r.body.pessoas.some(p => p.id === caio));
});
await caso("6. Números: pedir o corretor de outra gerência devolve só os da dele", async () => {
  r = await GA(`/painel/geral?responsavel=${caio}`); assert.equal(r.status, 200);
  r = await GA("/reports/score"); assert.ok(!(r.body.equipe || r.body.ranking || []).some(x => x.id === caio));
});
await caso("7. Plantão: o relatório e a escala da casa ficam com a gerência dele", async () => {
  const ontem = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  assert.equal((await D("/plantoes", { method: "PUT", body: { dia: ontem, turno: "manha", user_ids: [ana, caio] } })).status, 200);
  r = await GA(`/plantoes/relatorio?de=${ontem}&ate=${ontem}`); assert.equal(r.status, 200);
  assert.deepEqual(r.body.pessoas.map(p => p.user_id), [ana]);
  assert.equal((await GA("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [ana] } })).status, 403, "plantão geral é da diretoria");
});
await caso("8. Catraca: o gerente vê só o time dele e não monta catraca", async () => {
  r = await GA("/distribution/catracas"); assert.equal(r.status, 200);
  assert.ok(!r.body.principal.fila.some(u => u.id === caio));
  assert.equal((await GA("/distribution/catracas", { method: "POST", body: { nome: "X", membros: [ana] } })).status, 403);
  r = await GA("/distribution/catracas/principal/relatorio?periodo=tudo");
  assert.ok(!r.body.por_corretor.some(x => x.chave === caio || x.chave === ""));
  r = await D("/distribution/catracas/principal/relatorio?periodo=tudo");
  assert.ok(r.body.por_corretor.some(x => x.chave === caio));
});
await caso("9. Rodízio: o próximo da vez do gerente é sempre da gerência dele", async () => {
  // Na roda da casa, depois da Ana vem o Caio (outra gerência).
  db.prepare("UPDATE orgs SET rodizio_ultimo=? WHERE id=?").run(ana, org);
  const dispo = () => db.prepare("UPDATE users SET available=1 WHERE id IN (?,?)").run(ana, caio);
  dispo();
  r = await D("/distribution/rodizio"); assert.equal(r.body.proximo.id, caio, "para a diretoria, a vez da casa");
  r = await GA("/distribution/rodizio"); assert.equal(r.body.proximo.id, ana);
  assert.ok(!r.body.fila.some(u => u.id === caio));
  const meu = lead("Do gerente", gerA);
  r = await GA("/distribution/handoff", { method: "POST", body: { lead_id: meu } });
  assert.equal(r.status, 200); assert.equal(r.body.assigned_to, ana);
  const outro = lead("Outro do gerente", gerA);
  assert.equal((await GA("/distribution/handoff", { method: "POST", body: { lead_id: outro, user_id: caio } })).status, 403);
  assert.equal((await GA("/distribution/transfer", { method: "POST", body: { lead_id: outro, user_id: caio } })).status, 403);
  db.prepare("UPDATE users SET available=0 WHERE id=?").run(ana);
  r = await GA("/distribution/next", { method: "POST", body: { lead_id: outro } });
  assert.equal(r.status, 409); assert.match(r.body.error, /sua gerência/);
  db.prepare("UPDATE users SET available=1 WHERE id=?").run(ana);
  r = await GA("/leads/queue"); assert.ok(!r.body.some(l => l.id === lFila), "a fila da casa não aparece para o gerente");
  r = await D("/leads/queue"); assert.ok(r.body.some(l => l.id === lFila));
});
await caso("10. Anúncios da Meta: ficam com a diretoria", async () => {
  for (const rota of ["/anuncios-meta", "/anuncios-meta/desempenho", "/anuncios-meta/formularios", "/anuncios-meta/contas-anuncio"])
    assert.equal((await GA(rota)).status, 403, rota);
  assert.notEqual((await D("/anuncios-meta")).status, 403);
  r = await GA("/painel/campanhas?periodo=mes"); assert.equal(r.status, 200, "os leads das campanhas da gerência continuam");
});
await caso("11. Marketing, Configurações e catraca: fechados, até a diretoria liberar", async () => {
  // Fechado por padrão.
  assert.equal((await GA("/config/mensagens", { method: "POST", body: { titulo: "x", texto: "y" } })).status, 403);
  assert.equal((await GA("/marketing/fluxos", { method: "POST", body: { nome: "x" } })).status, 403);
  r = await GA("/estrutura/meu-alcance");
  assert.equal(r.body.ferramentas["marketing"].consultar, false); assert.equal(r.body.ferramentas["configuracoes"].consultar, false);
  assert.equal(r.body.ferramentas["painel"].consultar, true);
  // A diretoria libera Anúncios do Meta e Mensagens prontas para ele.
  const cfg = (await D("/estrutura/permissoes")).body;
  assert.ok(cfg.gerentes.includes(gerA)); assert.equal(cfg.padroes.gerente["configuracoes.anuncios"].consultar, false);
  const tab = JSON.parse(JSON.stringify(cfg.padroes.gerente));
  tab["configuracoes.anuncios"] = { consultar: true, editar: false };
  tab["configuracoes.mensagens"] = { consultar: true, editar: true };
  r = await D("/estrutura/permissoes", { method: "PUT", body: { alvo_tipo: "pessoa", alvo_id: gerA, ferramentas: tab } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual((await GA("/anuncios-meta")).status, 403, "liberado pela diretoria");
  assert.notEqual((await GA("/config/mensagens", { method: "POST", body: { titulo: "x", texto: "y" } })).status, 403);
  assert.equal((await GA("/marketing/fluxos", { method: "POST", body: { nome: "x" } })).status, 403, "o resto continua fechado");
  r = await GA("/leads"); assert.ok(!r.body.some(l => l.id === lCaio), "liberar ferramenta não abre os leads de fora");
  // A escala do plantão vem desmarcada: personalizar não abre o plantão geral.
  assert.equal(tab["plantao.escala"].editar, false);
  const ontem = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  assert.equal((await GA("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [ana] } })).status, 403, "plantão geral continua fechado");
  // A do time dele ele continua montando.
  const nivelA = db.prepare("SELECT id FROM estrutura_niveis WHERE nome='Gerência A' AND org_id=?").get(org).id;
  r = await GA("/plantoes/locais", { method: "POST", body: { nome: "Estande A", nivel_id: nivelA } }); assert.equal(r.status, 201);
  assert.equal((await GA("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [ana], local: r.body.local.id } })).status, 200);
});
await caso("11b. Gestor que está DENTRO de uma gerência, sem ser o responsável, vê só ela (09/12/2026)", async () => {
  const gB = novo("Gestor B", "gb@m.com", "adm");
  db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nB, gB); limparCache();
  const GB = cli(await login("gb@m.com"));
  r = await GB("/leads"); const ids = r.body.map(l => l.id);
  assert.ok(ids.includes(lCaio), "vê a equipe dele"); assert.ok(!ids.includes(lAna), "não vê a outra gerência"); assert.ok(!ids.includes(lFila));
  assert.equal((await GB(`/leads/${lAna}`)).status, 403);
  // Gestor fora da Estrutura continua como antes: vê a operação.
  novo("Gestor solto", "gs@m.com", "adm"); limparCache();
  r = await cli(await login("gs@m.com"))("/leads"); assert.ok(r.body.some(l => l.id === lAna) && r.body.some(l => l.id === lCaio));
});
await caso("12. Sem diretor na conta, o gestor volta a ver tudo", async () => {
  db.prepare("UPDATE users SET cargo=NULL WHERE email='d@m.com'").run(); limparCache();
  r = await GA("/painel/metas"); assert.ok(r.body.operacao); assert.equal(r.body.corretores.length, 2);
  r = await GA("/leads"); assert.ok(r.body.some(l => l.id === lCaio));
});
console.log(falhas ? `\n${falhas} falha(s)` : "\nTudo certo.");
process.exit(falhas ? 1 : 0);
