/* O PLANO ANUAL PAGO PELO ASAAS ENTRA (16/12/2026, o Eleandro pagou o anual e
   a conta continuou em atraso).

   O anual é um parcelamento (`/payments`), sem assinatura: o aviso de pago
   chega sem `subscription`, e com mais de uma conta no servidor ele era
   ignorado. O que se prova:
    1. O aviso de pago de uma parcela do anual credita a conta certa, achada
       pelo cliente do Asaas — e não a outra conta.
    2. O mesmo aviso repetido não credita duas vezes.
    3. O aviso que já se perdeu: abrir a tela da assinatura pergunta ao Asaas
       e credita as parcelas pagas do plano que faltam; a cobrança que não é
       do plano (sem "Plano" na descrição) fica de fora.

   Rodar:  npm run teste:anual-asaas
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";

process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-anual-asaas.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4721";
process.env.ASAAS_API_KEY = "$aact_test_chave_de_teste";
process.env.ASAAS_SANDBOX = "true";
process.env.ASAAS_WEBHOOK_TOKEN = "webhook-anual";
process.env.MARKETING_AGENDADOR = "0";
process.env.SITE_DOMINIO_AGENDADOR = "0";
process.env.UAZAPI_AUTOCONFIGURAR = "0";
process.env.FOTOS_AGENDADOR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

// ===== O ASAAS DE MENTIRA: só a lista de cobranças de um cliente =====
const cobrancas = [];
const asaas = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  const m = req.url.match(/^\/payments\?customer=([^&]+)/);
  if (req.method === "GET" && m) {
    res.end(JSON.stringify({ data: cobrancas.filter(c => c.customer === decodeURIComponent(m[1])) }));
    return;
  }
  res.statusCode = 404; res.end(JSON.stringify({ errors: [{ description: "rota não simulada " + req.url }] }));
});
await new Promise(r => asaas.listen(0, "127.0.0.1", r));
process.env.ASAAS_API_URL = `http://127.0.0.1:${asaas.address().port}`;

const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
const bcrypt = (await import("bcryptjs")).default;
const { situacao } = await import("../src/services/assinatura.js");
const { planoPorId } = await import("../src/services/planos.js");
await import("../src/server.js");
const BASE = "http://localhost:4721";
await new Promise(r => setTimeout(r, 700));

const senha = bcrypt.hashSync("123456", 8);
const mensal = planoPorId("anual").mensal;
const umDia = 86400000;
function conta(nome, email, cliente) {
  const org = "org_" + randomUUID().slice(0, 8), dono = "u_" + randomUUID();
  const venc = Date.now() - 3 * umDia; // venceu há 3 dias: em atraso
  db.prepare(`INSERT INTO orgs (id,name,adm_code,created_at,tipo,plano_id,dono_user_id,cobranca,asaas_customer_id,vence_em,vence_base,valor_mensal)
              VALUES (?,?,?,?,'autonomo','anual',?,'asaas',?,?,?,?)`)
    .run(org, nome, "C-" + org.slice(-4), Date.now(), dono, cliente, venc, venc, mensal);
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
              VALUES (?,?,?,?,?,'corretor',1,?,'ativo')`).run(dono, org, nome, email, senha, Date.now());
  return org;
}
const eleandro = conta("Eleandro", "eleandro@an.com", "cus_ele");
const outra = conta("Outra conta", "outra@an.com", "cus_outra");
const pagos = (org) => db.prepare("SELECT COUNT(*) n FROM pagamentos WHERE org_id = ?").get(org).n;

const webhook = (corpo) => fetch(`${BASE}/webhooks/asaas`, { method: "POST",
  headers: { "content-type": "application/json", "asaas-access-token": "webhook-anual" }, body: JSON.stringify(corpo) });
const espera = (ms) => new Promise(r => setTimeout(r, ms));
let caso = 0;
const titulo = (t) => console.log(`\n${++caso}. ${t}`);

assert.notEqual(situacao(eleandro).status, "ativo", "começa vencido");

titulo("A parcela do anual paga credita a conta certa, achada pelo cliente");
const parcela = { id: "pay_1", customer: "cus_ele", installment: "ins_1", value: mensal, status: "CONFIRMED",
  description: `CETRO — Plano Anual (12 meses · R$ ${mensal}/mês)` };
await webhook({ event: "PAYMENT_CONFIRMED", payment: parcela });
await espera(300);
assert.equal(pagos(eleandro), 1, "a parcela entrou na conta do Eleandro");
assert.equal(pagos(outra), 0, "e não na outra conta");
assert.equal(situacao(eleandro).status, "ativo", JSON.stringify(situacao(eleandro)));
console.log("   ok, a conta saiu do atraso");

titulo("O mesmo aviso repetido não credita de novo");
await webhook({ event: "PAYMENT_RECEIVED", payment: parcela });
await espera(300);
assert.equal(pagos(eleandro), 1);
console.log("   ok");

titulo("Aviso perdido: abrir a assinatura confere no Asaas e credita");
cobrancas.push(
  { id: "pay_10", customer: "cus_outra", installment: "ins_9", value: mensal, status: "CONFIRMED",
    description: "CETRO — Plano Anual (12 meses)", paymentDate: "2026-12-10" },
  { id: "pay_11", customer: "cus_outra", installment: "ins_9", value: mensal, status: "CONFIRMED",
    description: "CETRO — Plano Anual (12 meses)" },
  { id: "pay_12", customer: "cus_outra", installment: "ins_9", value: mensal, status: "PENDING",
    description: "CETRO — Plano Anual (12 meses)" },
  { id: "pay_13", customer: "cus_outra", value: 97, status: "RECEIVED", description: "Crédito de IA" });
const login = await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "outra@an.com", password: "123456" }) })).json();
assert.ok(login.token, JSON.stringify(login));
const r = await fetch(`${BASE}/assinatura`, { headers: { authorization: "Bearer " + login.token } });
const b = await r.json();
assert.equal(r.status, 200);
assert.equal(pagos(outra), 2, "as duas parcelas pagas do plano entraram; a pendente e a de outra coisa, não");
assert.equal(b.status, "ativo", JSON.stringify(b));
const ids = db.prepare("SELECT asaas_payment_id FROM pagamentos WHERE org_id = ? ORDER BY asaas_payment_id").all(outra).map(x => x.asaas_payment_id);
assert.deepEqual(ids, ["pay_10", "pay_11"]);
console.log("   ok, 2 parcelas creditadas, a conta saiu do atraso");

console.log("\nTodos os casos passaram.");
asaas.close();
process.exit(0);
