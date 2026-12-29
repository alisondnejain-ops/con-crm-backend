/* A CONTA DE DEMONSTRAÇÃO DO CORRESPONDENTE (29/12/2026, services/demo-cca.js).

   1. O start cria a conta (demo + correspondente) com a equipe e já semeia
      leads e cartas, sem esperar a madrugada.
   2. A gestora, as atendentes e as consultoras entram com a senha fixa.
   3. Os leads caem nos funis do correspondente, nas etapas certas, e as
      cartas aparecem no catálogo.
   4. O botão do hub recria tudo do zero (sem duplicar) e é só do master.
   5. A demo de imobiliária continua de pé e não é tocada.

   Rodar:  npm run teste:demo-cca */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-demo-cca.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4841";
process.env.MARKETING_AGENDADOR = "0";
process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const BASE = "http://localhost:4841";
await new Promise(r => setTimeout(r, 900));

const json = (m, corpo, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(BASE + c, json(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const login = async (email, password = "Demo@2026") => (await (await fetch(BASE + "/auth/login", json("POST", { email, password }))).json()).token;

let falhas = 0;
const caso = async (nome, fn) => { try { await fn(); console.log("ok  ", nome); } catch (e) { falhas++; console.log("FALHOU", nome, "\n   ", e.message); } };

await caso("1. o start cria a conta de correspondente e já semeia", async () => {
  const org = db.prepare("SELECT * FROM orgs WHERE id = 'org_demo_cca'").get();
  assert.ok(org, "conta criada");
  assert.equal(org.demo, 1); assert.equal(org.correspondente, 1);
  const n = db.prepare("SELECT COUNT(*) n FROM leads WHERE org_id = 'org_demo_cca'").get().n;
  assert.ok(n >= 15, "leads semeados: " + n);
  const c = db.prepare("SELECT COUNT(*) n FROM cartas_credito WHERE org_id = 'org_demo_cca'").get().n;
  assert.ok(c >= 6, "cartas semeadas: " + c);
});

let tGestora;
await caso("2. a equipe entra com a senha fixa", async () => {
  for (const e of ["gestor", "atendente1", "atendente2", "consultora1", "consultora2"]) {
    const t = await login(`${e}@correspondentedemo.com.br`);
    assert.ok(t, "entrou: " + e);
    if (e === "gestor") tGestora = t;
  }
  const me = await chamar(tGestora, "/auth/me");
  assert.ok(me.d.org?.correspondente, "a sessão diz que é correspondente");
});

await caso("3. leads nos funis do correspondente e cartas no catálogo", async () => {
  const fora = db.prepare(`SELECT l.name FROM leads l LEFT JOIN pipeline_stages s ON s.id = l.stage_id
    WHERE l.org_id = 'org_demo_cca' AND (s.id IS NULL OR s.pipeline_id <> l.pipeline_id)`).all();
  assert.deepEqual(fora, [], "todo lead numa etapa do funil dele");
  const funis = db.prepare(`SELECT DISTINCT p.name FROM leads l JOIN pipelines p ON p.id = l.pipeline_id WHERE l.org_id = 'org_demo_cca'`).all().map(x => x.name).sort();
  for (const f of ["Atendimento inicial", "Consignado", "Consórcio", "Financiamento habitacional", "Serviços"])
    assert.ok(funis.includes(f), "tem lead no funil " + f);
  const venda = db.prepare("SELECT COUNT(*) n FROM leads WHERE org_id = 'org_demo_cca' AND sale_value > 0").get().n;
  assert.ok(venda >= 2, "vendas registradas");
  const r = await chamar(tGestora, "/cartas");
  assert.equal(r.status, 200);
  assert.ok((r.d.cartas || r.d).length >= 6, "catálogo de cartas");
  const l = await chamar(tGestora, "/leads");
  assert.equal(l.status, 200);
  assert.ok((Array.isArray(l.d) ? l.d : l.d.leads || []).length >= 15, "a gestora vê os leads");
});

await caso("4. o botão do hub recria sem duplicar e é só do master", async () => {
  const bcrypt = (await import("bcryptjs")).default;
  db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES ('org_ch','Casa','CH-C',?)").run(Date.now());
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status,master)
    VALUES ('u_m','org_ch','Ali','ali@ch.com',?,'adm',1,?,'ativo',1)`).run(bcrypt.hashSync("123456", 8), Date.now());
  const tm = await login("ali@ch.com", "123456");
  const antes = db.prepare("SELECT COUNT(*) n FROM leads WHERE org_id = 'org_demo_cca'").get().n;
  assert.equal((await chamar(tGestora, "/orgs/demo-cca/atualizar", "POST")).status, 403, "gestora não");
  const r = await chamar(tm, "/orgs/demo-cca/atualizar", "POST");
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM leads WHERE org_id = 'org_demo_cca'").get().n, antes, "mesmo número de leads");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pipelines WHERE org_id = 'org_demo_cca' AND name = 'Consórcio'").get().n, 1, "funil não duplica");
  assert.equal(r.d.credenciais.gestor, "gestor@correspondentedemo.com.br");
});

await caso("6. enviar carta na conversa: prévia só com o público, vendida recusada", async () => {
  db.prepare("UPDATE cartas_credito SET observacoes = 'SEGREDO-INTERNO', cota = 'COTA-999' WHERE id = 'cc_dcca_C-102'").run();
  const r = await chamar(tGestora, "/leads/l_dcca_7/carta", "POST", { carta_id: "cc_dcca_C-102", previa: true });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.match(r.d.texto, /Carta de crédito · Imóvel/);
  assert.match(r.d.texto, /R\$ 180\.000/);
  assert.ok(!/SEGREDO|COTA-999/.test(r.d.texto), "nada interno no texto");
  const v = await chamar(tGestora, "/leads/l_dcca_7/carta", "POST", { carta_id: "cc_dcca_C-104", previa: true });
  assert.equal(v.status, 409, "carta vendida não sai");
  const o = await chamar(tGestora, "/leads/l_dcca_7/carta", "POST", { carta_id: "cc_dcca_nao_existe", previa: true });
  assert.equal(o.status, 404);
});

await caso("5. a demo de imobiliária continua", async () => {
  const org = db.prepare("SELECT * FROM orgs WHERE id = 'org_demo'").get();
  assert.ok(org && !org.correspondente, "demo de imobiliária existe e não virou correspondente");
  assert.ok(await login("gestor@imobiliariademo.com.br"), "login da demo de imobiliária");
});

console.log(falhas ? `\n${falhas} caso(s) falharam` : "\nTodos os casos passaram.");
process.exit(falhas ? 1 : 0);
