/* CARTAS DE CRÉDITO E SITE DO CORRESPONDENTE (29/12/2026).
   1. Gestora cadastra, edita e apaga carta; valor inválido é recusado.
   2. Corretor/atendente vê sem as observações das cartas dos outros, cadastra a
      dela e edita só a dela (29/12/2026).
   3. Outra conta não enxerga nem edita a carta.
   4. O site da CCA mostra produtos e cartas disponíveis, sem as observações
      internas e sem a reservada; o site de imobiliária continua o de imóveis.
   Rodar:  npm run teste:cartas-credito */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-cartas.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4834"; process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const B = "http://localhost:4834";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const h = bcrypt.hashSync("123456", 8), agora = Date.now();
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,tipo,correspondente) VALUES ('o_cca','Crédito Teste','CC-1',?,'imobiliaria',1)").run(agora);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,tipo) VALUES ('o_im','Imob Teste','IM-9',?,'imobiliaria')").run(agora);
for (const [id, org, email, role] of [["u_g", "o_cca", "g@cca.com", "adm"], ["u_c", "o_cca", "c@cca.com", "corretor"], ["u_i", "o_im", "i@im.com", "adm"]])
  db.prepare("INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')").run(id, org, email.split("@")[0], email, h, role, agora);
const j = (m, c, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: c ? JSON.stringify(c) : undefined });
const login = async (e) => (await (await fetch(B + "/auth/login", j("POST", { email: e, password: "123456" }))).json()).token;
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(B + c, j(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const [tg, tc, ti] = [await login("g@cca.com"), await login("c@cca.com"), await login("i@im.com")];
let ok = 0; const caso = async (n, f) => { await f(); ok++; console.log("✓", n); };
let id1, id2;
await caso("1. Gestora cadastra, edita e apaga; valor inválido recusado", async () => {
  let r = await chamar(tg, "/cartas", "POST", { tipo: "imovel", credito: "300.000", parcela: "1.450,50", prazo: 200, taxa_adm: "15", observacoes: "SEGREDO-INTERNO" });
  assert.equal(r.status, 201, JSON.stringify(r.d)); id1 = r.d.carta.id;
  assert.equal(r.d.carta.credito, 300000); assert.equal(r.d.carta.parcela, 1450.5);
  r = await chamar(tg, "/cartas", "POST", { tipo: "veiculo", credito: 80000, contemplada: true, situacao: "reservada" }); id2 = r.d.carta.id;
  assert.equal((await chamar(tg, "/cartas", "POST", { tipo: "imovel" })).status, 400);
  assert.equal((await chamar(tg, "/cartas", "POST", { tipo: "barco", credito: 1 })).status, 400);
  assert.equal((await chamar(tg, "/cartas", "POST", { credito: 1000, prazo: 10, pagas: 20 })).status, 400);
  r = await chamar(tg, "/cartas/" + id1, "PATCH", { destaque: true });
  assert.equal(r.status, 200); assert.equal(r.d.carta.destaque, 1); assert.equal(r.d.carta.credito, 300000);
});
await caso("2. Corretor vê sem observações dos outros, cadastra e edita só a dele", async () => {
  const r = await chamar(tc, "/cartas");
  assert.equal(r.status, 200); assert.equal(r.d.pode_cadastrar, true);
  assert.ok(!JSON.stringify(r.d).includes("SEGREDO-INTERNO"), "observação da carta de outra pessoa não vem");
  assert.equal(r.d.cartas.find(c => c.id === id1).pode_editar, false);
  assert.equal((await chamar(tc, "/cartas/" + id1, "DELETE")).status, 403, "não apaga a dos outros");
  assert.equal((await chamar(tc, "/cartas/" + id1, "PATCH", { credito: 1 })).status, 403, "não edita a dos outros");
  const nova = await chamar(tc, "/cartas", "POST", { credito: 50000, tipo: "veiculo", observacoes: "minha nota" });
  assert.equal(nova.status, 201, JSON.stringify(nova.d));
  const minha = nova.d.carta.id;
  assert.equal((await chamar(tc, "/cartas/" + minha, "PATCH", { parcela: 900 })).status, 200, "edita a dela");
  const l2 = await chamar(tc, "/cartas");
  assert.equal(l2.d.cartas.find(c => c.id === minha).observacoes, "minha nota", "vê a própria observação");
  assert.equal((await chamar(tc, "/cartas/" + minha, "DELETE")).status, 200, "apaga a dela");
});
await caso("3. Outra conta não enxerga nem edita", async () => {
  assert.equal((await chamar(ti, "/cartas")).d.cartas.length, 0);
  assert.equal((await chamar(ti, "/cartas/" + id1, "PATCH", { credito: 1 })).status, 404);
  assert.equal((await chamar(ti, "/cartas/" + id1, "DELETE")).status, 404);
});
await caso("4. Site da CCA: produtos e cartas disponíveis, sem o interno; imobiliária igual", async () => {
  for (const t of [tg, ti]) assert.equal((await chamar(t, "/site", "PATCH", { whatsapp: "87991112222", ligado: true })).status, 200);
  const slugC = db.prepare("SELECT slug FROM sites WHERE org_id='o_cca'").get().slug;
  const slugI = db.prepare("SELECT slug FROM sites WHERE org_id='o_im'").get().slug;
  const html = await (await fetch(B + "/imoveis/" + slugC)).text();
  assert.ok(html.includes("Consórcio de imóvel") && html.includes("Cartas de crédito disponíveis"));
  assert.ok(/R\$\s300\.000/.test(html) && !/R\$\s80\.000/.test(html), "reservada fora do site");
  assert.ok(!html.includes("SEGREDO-INTERNO"));
  assert.ok(html.includes("Resolução CMN"));
  assert.ok(html.includes("Vim pelo site"));
  const outro = await (await fetch(B + "/imoveis/" + slugI)).text();
  assert.ok(!outro.includes("Cartas de crédito disponíveis"));
  const r = await chamar(tg, "/cartas/" + id1, "DELETE"); assert.equal(r.status, 200);
  assert.ok(!/R\$\s300\.000/.test(await (await fetch(B + "/imoveis/" + slugC)).text()));
});
console.log(`\n${ok} casos ok`);
process.exit(0);
