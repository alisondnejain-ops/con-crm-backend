/* CRIAR CAMPANHA PELO CETRO (services/anuncios-criar.js) — com o servidor de
   pé e uma Meta de mentira (META_GRAPH_URL).

   1. Conta de demonstração: o passo a passo inteiro sem falar com a Meta.
   2. Sem a ads_management: recusa dizendo que aguarda a aprovação.
   3. Com a permissão: cria imagem, campanha (pausada), conjunto, criativo e anúncio.
   4. Ativar e pausar mexem só na campanha.
   5. Falha no meio: a campanha criada pela metade é apagada na Meta.
   6. Conferência: verba abaixo do mínimo, formulário de outra página, corretor.

   Rodar:  npm run teste:criar-anuncio
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DB = path.join(os.tmpdir(), "concrm-teste-criar-anuncio.db");
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
process.env.DB_PATH = DB;
process.env.CRYPTO_KEY = "a".repeat(64);
const PORTA = 4795, PORTA_META = 4796;

/* ===== A Meta de mentira ===== */
let chamadas = [], comAdsManagement = false, falharConjunto = false;
const meta = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  let corpo = "";
  req.on("data", (d) => (corpo += d));
  req.on("end", () => {
    const form = Object.fromEntries(new URLSearchParams(corpo));
    const ok = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    const erro = (m, code = 100) => { res.statusCode = 400; ok({ error: { message: m, code } }); };
    const p = u.pathname.replace(/^\/v[\d.]+\//, "");
    chamadas.push({ metodo: req.method, p, form });
    if (p === "oauth/access_token") return ok(u.searchParams.get("fb_exchange_token") ? { access_token: "usuario-longo", expires_in: 5184000 } : { access_token: "curto" });
    if (p === "me/accounts") return ok({ data: [{ id: "P1", name: "Página Um", access_token: "tokpage-P1" }] });
    if (p === "me/permissions") return ok({ data: ["pages_show_list", "leads_retrieval", "ads_read", "pages_manage_ads", ...(comAdsManagement ? ["ads_management"] : [])]
      .map(permission => ({ permission, status: "granted" })) });
    if (/^\w+\/subscribed_apps$/.test(p)) return ok({ success: true });
    if (p === "P1") return ok({ id: "P1" });
    if (p === "P1/leadgen_forms") return ok({ data: [{ id: "F1", name: "Quero saber mais", status: "ACTIVE" }, { id: "F9", name: "Antigo", status: "ARCHIVED" }] });
    if (p === "me/adaccounts") return ok({ data: [{ id: "act_1", account_id: "1", name: "Conta Um", account_status: 1, currency: "BRL" }] });
    if (p === "search") return ok({ data: [{ key: "268775", name: "Petrolina", region: "Pernambuco" }] });
    if (p === "act_1/adimages") return ok({ images: { bytes: { hash: "HASH1", url: "http://x/i.jpg" } } });
    if (p === "act_1/campaigns") return ok({ id: "CAMP1" });
    if (p === "act_1/adsets") return falharConjunto ? erro("Invalid parameter", 100) : ok({ id: "SET1" });
    if (p === "act_1/adcreatives") return ok({ id: "CRI1" });
    if (p === "act_1/ads") return ok({ id: "AD1" });
    if (p === "CAMP1") return ok({ success: true });
    erro("não existe: " + p);
  });
});
await new Promise((r) => meta.listen(PORTA_META, "127.0.0.1", r));

const servidor = spawn(process.execPath, [path.join(aqui, "..", "src", "server.js")], {
  env: { ...process.env, DB_PATH: DB, PORT: String(PORTA), JWT_SECRET: "teste", ADM_CODE: "CONECTA-JAZ-2026", APP_URL: "",
    META_APP_ID: "app1", META_APP_SECRET: "s", META_GRAPH_URL: `http://127.0.0.1:${PORTA_META}`, META_CRIAR_CAMPANHAS: "1",
    DEMO_AGENDADOR: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let saida = "";
servidor.stdout.on("data", (d) => (saida += d));
servidor.stderr.on("data", (d) => (saida += d));
const url = (p) => `http://127.0.0.1:${PORTA}${p}`;
let n = 0;
const caso = (t) => console.log(`\n${++n}. ${t}`);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url("/health"))).ok) break; } catch (e) {} await espera(250); }
  const { default: db } = await import("../src/db.js");
  const { randomUUID } = await import("crypto");
  const bcrypt = (await import("bcryptjs")).default;
  const senha = bcrypt.hashSync("123456", 8);
  const orgA = db.prepare("SELECT id FROM orgs ORDER BY created_at LIMIT 1").get().id;
  const orgD = "org_demo_t";
  db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,demo) VALUES (?,?,?,?,1)").run(orgD, "Demo", "DEMO-T", Date.now() + 1000);
  const usuario = (o, email, role) => {
    db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')`)
      .run("u_" + randomUUID(), o, email.split("@")[0], email, senha, role, Date.now());
  };
  usuario(orgA, "gestora@ads.com", "adm"); usuario(orgA, "corretor@ads.com", "corretor"); usuario(orgD, "demo@ads.com", "adm");
  const como = async (email) => {
    const t = (await (await fetch(url("/auth/login"), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "123456" }) })).json()).token;
    const h = { Authorization: `Bearer ${t}`, "Content-Type": "application/json" };
    const ir = async (m, p, b) => { const r = await fetch(url(p), { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
      return { status: r.status, body: await r.json().catch(() => ({})) }; };
    return { get: (p) => ir("GET", p), post: (p, b) => ir("POST", p, b || {}) };
  };
  const A = await como("gestora@ads.com"), D = await como("demo@ads.com"), cor = await como("corretor@ads.com");
  const foto = Buffer.from("ffd8ffe000104a464946", "hex").toString("base64");
  const campanha = (extra = {}) => ({ nome: "Lançamento Teste", page_id: "P1", form_id: "F1", cidades: [{ key: "268775", nome: "Petrolina" }],
    raio_km: 15, idade_min: 25, idade_max: 55, verba_dia: "30", dias: 10, texto: "Casas com 3 quartos perto do centro.",
    titulo: "Condições de lançamento", cta: "SIGN_UP", imagem: { mime: "image/jpeg", base64: foto }, ...extra });

  caso("Conta de demonstração: passo a passo e publicação simulada, sem falar com a Meta");
  let r = await D.get("/anuncios-meta/criar");
  assert.equal(r.status, 200); assert.equal(r.body.demo, true); assert.ok(r.body.paginas.length && r.body.ctas.SIGN_UP);
  r = await D.get("/anuncios-meta/criar/formularios?page_id=demo_pagina"); assert.ok(r.body.formularios.length >= 1);
  const formDemo = r.body.formularios[0].id;
  r = await D.get("/anuncios-meta/criar/cidades?q=petro"); assert.equal(r.body.cidades[0].nome, "Petrolina");
  const antes = chamadas.length;
  r = await D.post("/anuncios-meta/criar", campanha({ page_id: "demo_pagina", form_id: formDemo, cidades: r.body.cidades }));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.campanha.status, "simulada");
  r = await D.post(`/anuncios-meta/criar/${r.body.campanha.id}/status`, { ativa: true }); assert.equal(r.body.campanha.status, "simulada_ativa");
  assert.equal(chamadas.length, antes, "a demonstração não chama a Meta");
  console.log("   ok");

  // Conecta a conta real (sem ads_management ainda) e escolhe a conta de anúncios.
  const conectar = async () => {
    const ini = await A.post("/anuncios-meta/iniciar");
    const state = new URL(ini.body.url).searchParams.get("state");
    const rr = await fetch(url("/conectar-facebook/retorno?" + new URLSearchParams({ code: "bom", state })), { redirect: "manual" });
    const k = new URL(rr.headers.get("location")).searchParams.get("k");
    await A.post(`/anuncios-meta/escolha/${k}`, { page_ids: ["P1"] });
  };
  await conectar();
  r = await A.post("/anuncios-meta/conta-anuncio", { conta_id: "act_1" }); assert.equal(r.status, 200, JSON.stringify(r.body));

  caso("Sem a ads_management concedida: recusa dizendo o que falta, sem criar nada");
  r = await A.get("/anuncios-meta/criar"); assert.equal(r.body.concedida, false); assert.equal(r.body.pedida, true);
  r = await A.get("/anuncios-meta/criar/formularios?page_id=P1");
  assert.deepEqual(r.body.formularios.map(f => f.id), ["F1"], "só os formulários ativos");
  chamadas = [];
  r = await A.post("/anuncios-meta/criar", campanha());
  assert.equal(r.status, 403); assert.match(r.body.error, /autorizar|aprovação/);
  assert.ok(!chamadas.some(c => /campaigns|adsets/.test(c.p)));
  console.log("   ok");

  caso("Com a permissão: cria a estrutura completa, campanha pausada");
  comAdsManagement = true; await conectar();
  r = await A.get("/anuncios-meta/criar"); assert.equal(r.body.concedida, true);
  chamadas = [];
  r = await A.post("/anuncios-meta/criar", campanha());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = r.body.campanha;
  assert.equal(c.status, "pausada"); assert.equal(c.campaign_id, "CAMP1"); assert.equal(c.ad_id, "AD1");
  const camp = chamadas.find(x => x.p === "act_1/campaigns").form;
  assert.equal(camp.objective, "OUTCOME_LEADS"); assert.equal(camp.status, "PAUSED"); assert.equal(camp.special_ad_categories, "[]");
  const conj = chamadas.find(x => x.p === "act_1/adsets").form;
  assert.equal(conj.daily_budget, "3000", "R$ 30 em centavos"); assert.equal(conj.optimization_goal, "LEAD_GENERATION");
  const alvo = JSON.parse(conj.targeting);
  assert.equal(alvo.geo_locations.cities[0].key, "268775"); assert.equal(alvo.geo_locations.cities[0].radius, 15);
  assert.equal(alvo.age_min, 25); assert.ok(conj.end_time, "com data para acabar");
  const cri = JSON.parse(chamadas.find(x => x.p === "act_1/adcreatives").form.object_story_spec);
  assert.equal(cri.link_data.call_to_action.value.lead_gen_form_id, "F1"); assert.equal(cri.link_data.image_hash, "HASH1");
  console.log("   ok");

  caso("Ativar e pausar mexem só na campanha");
  chamadas = [];
  r = await A.post(`/anuncios-meta/criar/${c.id}/status`, { ativa: true });
  assert.equal(r.body.campanha.status, "ativa");
  assert.deepEqual(chamadas.map(x => [x.p, x.form.status]), [["CAMP1", "ACTIVE"]]);
  r = await A.post(`/anuncios-meta/criar/${c.id}/status`, { ativa: false }); assert.equal(r.body.campanha.status, "pausada");
  console.log("   ok");

  caso("Falha no meio: a campanha criada pela metade é apagada na Meta");
  falharConjunto = true; chamadas = [];
  r = await A.post("/anuncios-meta/criar", campanha({ nome: "Vai falhar", categoria: "HOUSING", idade_min: 30 }));
  assert.equal(r.status, 502); assert.ok(chamadas.some(x => x.metodo === "DELETE" && x.p === "CAMP1"));
  const camp2 = chamadas.find(x => x.p === "act_1/campaigns").form;
  assert.equal(camp2.special_ad_categories, '["HOUSING"]'); assert.equal(camp2.special_ad_category_country, '["BR"]');
  const alvo2 = JSON.parse(chamadas.find(x => x.p === "act_1/adsets").form.targeting);
  assert.equal(alvo2.age_min, 18, "categoria especial: sem idade"); assert.equal(alvo2.geo_locations.cities[0].radius, 25, "raio mínimo 25 km");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meta_campanhas WHERE nome='Vai falhar'").get().n, 0);
  falharConjunto = false;
  console.log("   ok");

  caso("Conferência: verba abaixo do mínimo, formulário que não é da página e corretor");
  r = await A.post("/anuncios-meta/criar", campanha({ verba_dia: "3" })); assert.equal(r.status, 400);
  r = await A.post("/anuncios-meta/criar", campanha({ form_id: "F9" })); assert.equal(r.status, 404);
  r = await cor.post("/anuncios-meta/criar", campanha()); assert.equal(r.status, 403);
  r = await cor.get("/anuncios-meta/criar"); assert.equal(r.status, 403);
  console.log("   ok");

  console.log("\nTodos os casos passaram.");
} catch (e) {
  console.error("\nFALHOU:", e.message, "\n--- servidor ---\n" + saida.slice(-3000));
  process.exitCode = 1;
} finally {
  servidor.kill(); meta.close();
}
