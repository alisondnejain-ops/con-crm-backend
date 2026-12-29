/* O CARTÃO DO CORRESPONDENTE NO CADASTRO (29/12/2026), com um Asaas de mentira.
   1. Sem CPF/CNPJ é recusado e nada nasce.
   2. Com o Asaas: cliente e assinatura de R$ 297 com 1ª cobrança em 90 dias;
      a resposta traz a fatura; a conta nasce pedindo o cartão.
   3. Criar a senha não começa o teste; a tela de bloqueio tem a fatura.
   4. Cartão anexado: os 90 dias começam e a conta abre.
   5. Asaas recusa: nada nasce e o e-mail não fica preso.
   Rodar:  npm run teste:correspondente-cartao */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-cca-cartao.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4835"; process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
process.env.ASAAS_API_KEY = "$aact_test_chave";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
let assinaturas = [], comCartao = false, recusar = false;
const mock = http.createServer((req, res) => {
  let corpo = ""; req.on("data", c => corpo += c); req.on("end", () => {
    const j = (s, o) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (recusar) return j(400, { errors: [{ description: "CPF inválido" }] });
    if (req.method === "POST" && req.url === "/customers") return j(200, { id: "cus_1" });
    if (req.method === "POST" && req.url === "/subscriptions") { const b = JSON.parse(corpo); assinaturas.push(b); return j(200, { id: "sub_1" }); }
    if (req.method === "GET" && req.url.startsWith("/subscriptions/sub_1/payments"))
      return j(200, { data: [{ id: "pay_1", invoiceUrl: "https://asaas.test/i/pay_1", ...(comCartao ? { creditCard: { creditCardBrand: "VISA" } } : {}) }] });
    j(404, {});
  });
}).listen(0);
await new Promise(r => mock.once("listening", r));
process.env.ASAAS_API_URL = `http://127.0.0.1:${mock.address().port}`;
const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const B = "http://localhost:4835";
await new Promise(r => setTimeout(r, 700));
const j = (m, c, t) => ({ method: m, headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: c ? JSON.stringify(c) : undefined });
const chamar = async (t, c, m = "GET", corpo) => { const r = await fetch(B + c, j(m, corpo, t)); return { status: r.status, d: await r.json().catch(() => ({})) }; };
const base = { vertical: "cca", tipo: "imobiliaria", marca: "ML", nome: "Maíra Teste", email: "maira@ml.com", telefone: "87991112222", pais: "BR" };
let ok = 0; const caso = async (n, f) => { await f(); ok++; console.log("✓", n); };
let r1, token;
await caso("1. Sem CPF/CNPJ é recusado e nada nasce", async () => {
  const r = await chamar(null, "/publico/comecar", "POST", base);
  assert.equal(r.status, 400); assert.ok(!db.prepare("SELECT 1 FROM users WHERE email='maira@ml.com'").get());
});
await caso("5. Asaas recusa: nada nasce", async () => {
  recusar = true;
  const r = await chamar(null, "/publico/comecar", "POST", { ...base, cpfCnpj: "11144477735" });
  recusar = false;
  assert.equal(r.status, 502, JSON.stringify(r.d)); assert.ok(!db.prepare("SELECT 1 FROM users WHERE email='maira@ml.com'").get());
});
await caso("2. Com o Asaas: assinatura de R$ 297 com cobrança em 90 dias e a fatura", async () => {
  r1 = await chamar(null, "/publico/comecar", "POST", { ...base, cpfCnpj: "111.444.777-35" });
  assert.equal(r1.status, 201, JSON.stringify(r1.d));
  assert.equal(r1.d.cartao.valor, 297); assert.equal(r1.d.cartao.fatura, "https://asaas.test/i/pay_1");
  const a = assinaturas.at(-1); assert.equal(a.value, 297); assert.equal(a.billingType, "CREDIT_CARD"); assert.equal(a.cycle, "MONTHLY");
  const dias = Math.round((new Date(a.nextDueDate + "T12:00:00Z") - Date.now()) / 86400000);
  assert.ok(dias >= 89 && dias <= 90, "vencimento em " + dias + " dias");
  const o = db.prepare("SELECT o.* FROM orgs o JOIN users u ON u.org_id=o.id WHERE u.email='maira@ml.com'").get();
  assert.equal(o.exige_cartao, 1); assert.equal(o.cobranca, "asaas"); assert.equal(o.asaas_subscription_id, "sub_1"); assert.equal(o.valor_mensal, 297);
  assert.equal(o.correspondente, 1);
});
await caso("3. Criar a senha não começa o teste; a conta pede o cartão com a fatura", async () => {
  const s = await chamar(null, "/auth/set-password", "POST", { token: new URL(r1.d.link).searchParams.get("token"), password: "segredo1" });
  assert.equal(s.status, 200);
  token = (await chamar(null, "/auth/login", "POST", { email: "maira@ml.com", password: "segredo1" })).d.token;
  const a = await chamar(token, "/assinatura");
  assert.equal(a.d.status, "aguardando_cartao", JSON.stringify(a.d)); assert.equal(a.d.link, "https://asaas.test/i/pay_1");
  assert.ok(/90 dias/.test(a.d.motivo));
  assert.equal((await chamar(token, "/leads")).status, 402);
});
await caso("4. Cartão anexado: começam os 90 dias e a conta abre", async () => {
  comCartao = true;
  const a = await chamar(token, "/assinatura");
  assert.notEqual(a.d.status, "aguardando_cartao", JSON.stringify(a.d));
  const o = db.prepare("SELECT o.* FROM orgs o JOIN users u ON u.org_id=o.id WHERE u.email='maira@ml.com'").get();
  const dias = Math.round((o.trial_ate - Date.now()) / 86400000); assert.ok(dias >= 89 && dias <= 90, "teste de " + dias);
  assert.equal((await chamar(token, "/leads")).status, 200);
});
console.log(`\n${ok} casos ok`);
mock.close(); process.exit(0);
