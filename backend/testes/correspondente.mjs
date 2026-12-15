/* O CORRESPONDENTE CAIXA AQUI (15/12/2026, services/kit-cca.js).

   1. A página /correspondente cria a conta com o pacote: funis de consórcio,
      consignado, financiamento e serviços (com os marcos), campos, etiquetas,
      mensagens e orientações — sem cartão, e a IA continua desligada.
   2. Criar a senha liga os 90 dias de teste (empresa).
   3. O autônomo também entra como CCA, com 90 dias.
   4. O cadastro normal do site não muda (exige cartão, sem pacote).
   5. No hub, só o master liga; numa conta com leads o padrão não muda; ligar de
      novo não duplica; desligar só tira o modo.
   6. A palavra-chave não recomenda etapa no correspondente.

   Rodar:  npm run teste:correspondente */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-correspondente.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4833";
process.env.MARKETING_AGENDADOR = "0";
process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const BASE = "http://localhost:4833";
await new Promise(r => setTimeout(r, 700));

const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const agora = Date.now();
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES ('org_ch','Casa do CETRO','CH-C',?)").run(agora);
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status,master)
  VALUES ('u_master','org_ch','Ali','ali@ch.com',?,'adm',1,?,'ativo',1)`).run(senha, agora);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,tipo,dono_user_id) VALUES ('org_im','Imob Antiga','IM-1',?,'imobiliaria','u_gi')").run(agora);
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
  VALUES ('u_gi','org_im','Gi','gi@im.com',?,'adm',1,?,'ativo')`).run(senha, agora);
db.prepare(`INSERT INTO leads (id,org_id,name,phone,stage,created_at) VALUES ('l_im','org_im','Cliente','5587991110000','Lead',?)`).run(agora);
// Como toda conta que já existe: o funil padrão que o start cria.
(await import("../src/services/pipelines.js")).garantirPipelinePadrao("org_im");

const json = (m, corpo, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(BASE + c, json(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const login = async (email, password = "123456") => (await (await fetch(BASE + "/auth/login", json("POST", { email, password }))).json()).token;
const tokenDoLink = (link) => new URL(link).searchParams.get("token");
const dias = (ms) => Math.round((ms - Date.now()) / 86400000);

let ok = 0; const caso = async (nome, fn) => { await fn(); ok++; console.log("✓", nome); };
let orgCca;

await caso("1. Cadastro /correspondente: conta com o pacote, sem cartão", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { vertical: "cca", tipo: "imobiliaria", marca: "Crédito Fácil CCA",
    nome: "Bruna Teste", email: "bruna@cca.com", telefone: "87991112222", pais: "BR", plano: "plus_mensal" });
  assert.equal(r.status, 201, JSON.stringify(r.d));
  assert.equal(r.d.dias, 90); assert.equal(r.d.correspondente, true); assert.equal(r.d.plano, null);
  const u = db.prepare("SELECT org_id FROM users WHERE email = 'bruna@cca.com'").get();
  orgCca = u.org_id;
  const o = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgCca);
  assert.equal(o.correspondente, 1); assert.equal(o.exige_cartao, 0); assert.equal(o.tipo, "imobiliaria");
  assert.ok(!o.robo_ativo, "a IA não pode nascer ligada");
  const funis = db.prepare("SELECT name, is_default FROM pipelines WHERE org_id = ? AND is_active = 1").all(orgCca);
  assert.deepEqual(funis.map(f => f.name).sort(), ["Atendimento inicial", "Consignado", "Consórcio", "Financiamento habitacional", "Serviços"]);
  assert.equal(funis.find(f => f.is_default).name, "Atendimento inicial");
  const sim = db.prepare(`SELECT s.marco FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
    WHERE p.org_id = ? AND p.name = 'Consórcio' AND s.name = 'Simulação apresentada'`).get(orgCca);
  assert.equal(sim.marco, "proposta");
  const n = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE org_id = ?`).get(orgCca).n;
  assert.equal(n("custom_fields"), 13); assert.equal(n("tags"), 7); assert.equal(n("mensagens_rapidas"), 6); assert.equal(n("robo_ensino"), 8);
  const campos = JSON.parse(db.prepare("SELECT robo_campos FROM orgs WHERE id = ?").get(orgCca).robo_campos);
  assert.ok(campos.includes("produto_de_interesse") && !campos.includes("numero_da_proposta_ou_contrato"));
  globalThis.linkBruna = r.d.link;
});

await caso("2. Criar a senha liga os 90 dias; a sessão diz que é correspondente", async () => {
  const s = await chamar(null, "/auth/set-password", "POST", { token: tokenDoLink(globalThis.linkBruna), password: "segredo1" });
  assert.equal(s.status, 200, JSON.stringify(s.d));
  const o = db.prepare("SELECT trial_ate FROM orgs WHERE id = ?").get(orgCca);
  assert.ok([89, 90].includes(dias(o.trial_ate)), "trial: " + dias(o.trial_ate));
  const t = await login("bruna@cca.com", "segredo1");
  const a = await chamar(t, "/assinatura");
  assert.equal(a.d.status, "teste"); assert.ok(a.d.dias >= 89, "dias: " + a.d.dias);
  const me = await chamar(t, "/auth/me");
  assert.equal(me.d.org.correspondente, true);
  const l = await chamar(t, "/leads");
  assert.equal(l.status, 200);
});

await caso("3. O autônomo também entra como CCA", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { vertical: "cca", tipo: "autonomo", marca: "Carla Crédito",
    nome: "Carla Teste", email: "carla@cca.com", telefone: "87991113333", pais: "BR" });
  assert.equal(r.status, 201, JSON.stringify(r.d));
  const u = db.prepare("SELECT org_id, role FROM users WHERE email = 'carla@cca.com'").get();
  assert.equal(u.role, "corretor");
  await chamar(null, "/auth/set-password", "POST", { token: tokenDoLink(r.d.link), password: "segredo1" });
  const o = db.prepare("SELECT tipo, correspondente, trial_ate FROM orgs WHERE id = ?").get(u.org_id);
  assert.equal(o.tipo, "autonomo"); assert.equal(o.correspondente, 1);
  assert.ok(dias(o.trial_ate) >= 89, "trial: " + dias(o.trial_ate));
});

await caso("4. O cadastro normal do site não muda", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", { tipo: "autonomo", nome: "Rui Teste", email: "rui@x.com", telefone: "87991114444", pais: "BR" });
  assert.equal(r.status, 201, JSON.stringify(r.d));
  assert.equal(r.d.correspondente, false); assert.equal(r.d.dias, 7);
  const o = db.prepare("SELECT o.* FROM orgs o JOIN users u ON u.org_id = o.id WHERE u.email = 'rui@x.com'").get();
  assert.equal(o.exige_cartao, 1); assert.ok(!o.correspondente);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pipelines WHERE org_id = ?").get(o.id).n, 0);
});

await caso("5. Hub: só o master liga; conta com leads mantém o padrão; não duplica", async () => {
  const tGi = await login("gi@im.com"), tM = await login("ali@ch.com");
  const g = await chamar(tGi, "/orgs/org_im/correspondente", "POST", { ligado: true });
  assert.ok(g.status === 403 || g.status === 401, "gestor: " + g.status);
  const funilAntes = db.prepare("SELECT id FROM pipelines WHERE org_id='org_im' AND is_default=1").get();
  const m = await chamar(tM, "/orgs/org_im/correspondente", "POST", { ligado: true });
  assert.equal(m.status, 200, JSON.stringify(m.d));
  assert.equal(m.d.org.correspondente, true); assert.equal(m.d.feito.funis, 5);
  assert.ok(m.d.feito.avisos.length, "avisa que o padrão não mudou");
  assert.equal(db.prepare("SELECT id FROM pipelines WHERE org_id='org_im' AND is_default=1").get()?.id, funilAntes?.id);
  const de_novo = await chamar(tM, "/orgs/org_im/correspondente", "POST", { ligado: true });
  assert.equal(de_novo.d.feito.funis, 0); assert.equal(de_novo.d.feito.campos, 0); assert.equal(de_novo.d.feito.mensagens, 0);
  const off = await chamar(tM, "/orgs/org_im/correspondente", "POST", { ligado: false });
  assert.equal(off.d.org.correspondente, false);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pipelines WHERE org_id='org_im' AND name='Consignado'").get().n, 1);
  const emp = await chamar(tM, "/orgs/org_im/empreendimento", "POST", { ligado: true });
  assert.equal(emp.status, 200);
  const conflito = await chamar(tM, "/orgs/org_im/correspondente", "POST", { ligado: true });
  assert.equal(conflito.status, 409);
});

await caso("6. A palavra-chave não recomenda etapa no correspondente", async () => {
  const t = await login("bruna@cca.com", "segredo1");
  const novo = await chamar(t, "/leads", "POST", { nome: "Dona Maria", telefone: "87991115555" });
  assert.ok(novo.status === 201 || novo.status === 200, JSON.stringify(novo.d));
  const id = novo.d.id || novo.d.lead?.id;
  await chamar(t, `/leads/${id}/messages`, "POST", { body: "Pode me mandar a documentação e agendar a visita?" });
  const l = db.prepare("SELECT sugestao_etapa FROM leads WHERE id = ?").get(id);
  assert.ok(!l.sugestao_etapa, "não pode recomendar etapa: " + l.sugestao_etapa);
});

console.log(`\n${ok} casos passaram.`);
process.exit(0);
