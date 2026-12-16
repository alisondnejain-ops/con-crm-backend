/* LINK DE ACESSO QUE NÃO VALE MAIS (10/12/2026)

   Corretor autônomo recém-assinado recebia "Link inválido" ao criar a senha:
   o link dele tinha sido substituído por outro (conta criada de novo). Este
   teste prova as duas saídas: o master gera um link novo pelo hub, e a própria
   pessoa pede outro em "Esqueci minha senha" mesmo sem nunca ter tido senha.

   Rodar:  npm run teste:link-acesso
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DB = path.join(os.tmpdir(), "concrm-teste-link-acesso.db");
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
process.env.DB_PATH = DB;
const PORTA = 4791;
const servidor = spawn(process.execPath, [path.join(aqui, "..", "src", "server.js")], {
  env: { ...process.env, DB_PATH: DB, PORT: String(PORTA), JWT_SECRET: "teste", ADM_CODE: "T-1",
         ADM_EMAIL: "ali@teste.com", ADM_PASSWORD: "123456", MASTER_EMAIL: "ali@teste.com",
         RESEND_API_KEY: "", MAIL_FROM: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let saida = "";
servidor.stdout.on("data", d => { saida += d; });
servidor.stderr.on("data", d => { saida += d; });
const url = p => `http://127.0.0.1:${PORTA}${p}`;
const fim = (c) => { servidor.kill("SIGTERM"); process.exit(c); };
process.on("uncaughtException", e => { console.error("\n" + e.message); console.error(saida.slice(-1500)); fim(1); });
for (let i = 0; i < 60; i++) { try { if ((await fetch(url("/health"))).ok) break; } catch (e) {} await new Promise(x => setTimeout(x, 250)); }

const pedir = async (p, corpo, token, metodo = "POST") => {
  const r = await fetch(url(p), { method: metodo, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: metodo === "GET" ? undefined : JSON.stringify(corpo || {}) });
  let d = {}; try { d = await r.json(); } catch (e) {}
  return { status: r.status, d };
};
const tokenDe = link => new URL(link).searchParams.get("token");

const login = await pedir("/auth/login", { email: "ali@teste.com", password: "123456" });
assert.equal(login.status, 200, "login do master");
const M = login.d.token;

// 1. A conta é criada duas vezes: o primeiro link deixa de valer.
const a = await pedir("/orgs/autonomos", { nome: "Corretor Teste", email: "corretor@teste.com", valor: 197 }, M);
assert.equal(a.status, 200, JSON.stringify(a.d));
const b = await pedir("/orgs/autonomos", { nome: "Corretor Teste", email: "corretor@teste.com", valor: 197 }, M);
assert.equal(b.status, 200, JSON.stringify(b.d));
const velho = await pedir("/auth/invite/" + tokenDe(a.d.link), null, null, "GET");
assert.equal(velho.status, 404);
assert.match(velho.d.error, /Peça um novo por e-mail/);
console.log("✓ 1. O link antigo diz que não vale mais e manda pedir outro");

// 2. O master gera um link novo pelo hub, e ele funciona.
const orgId = b.d.org.id;
const novo = await pedir(`/orgs/${orgId}/link-acesso`, {}, M);
assert.equal(novo.status, 200, JSON.stringify(novo.d));
assert.equal(novo.d.tipo, "convite");
assert.equal((await pedir("/auth/invite/" + tokenDe(b.d.link), null, null, "GET")).status, 404, "o link anterior caiu");
const conv = await pedir("/auth/invite/" + tokenDe(novo.d.link), null, null, "GET");
assert.equal(conv.status, 200); assert.equal(conv.d.fundador, true);
console.log("✓ 2. O hub gera um link novo de convite, e o anterior cai");

// 3. Só master gera.
assert.equal((await pedir(`/orgs/${orgId}/link-acesso`, {}, null)).status, 401);
console.log("✓ 3. Sem login, recusado");

// 4. "Esqueci minha senha" reenvia o convite para quem nunca teve senha.
const antes = saida.length;
const esq = await pedir("/auth/esqueci-senha", { email: "corretor@teste.com" });
assert.equal(esq.status, 200);
await new Promise(x => setTimeout(x, 300));
const m = saida.slice(antes).match(/convite para \S+: (\S+definir-senha\?token=\w+)/);
assert.ok(m, "o convite saiu no log (sem e-mail ligado)");
assert.equal((await pedir("/auth/invite/" + tokenDe(novo.d.link), null, null, "GET")).status, 404, "o do hub caiu");
const fim2 = await pedir("/auth/set-password", { token: tokenDe(m[1]), password: "senha123" });
assert.equal(fim2.status, 200, JSON.stringify(fim2.d));
assert.ok(fim2.d.token, "entrou logado");
console.log("✓ 4. Esqueci minha senha reenvia o convite e a pessoa entra");

// 5. Conta ativa: o hub gera o link de nova senha (24h).
const ns = await pedir(`/orgs/${orgId}/link-acesso`, {}, M);
assert.equal(ns.status, 200); assert.equal(ns.d.tipo, "nova_senha"); assert.equal(ns.d.horas, 24);
const troca = await pedir("/auth/set-password", { token: tokenDe(ns.d.link), password: "outra123" });
assert.equal(troca.status, 200, JSON.stringify(troca.d));
assert.equal((await pedir("/auth/login", { email: "corretor@teste.com", password: "outra123" })).status, 200);
console.log("✓ 5. Conta ativa: o hub gera o link de nova senha, e ele troca a senha");

// 6. O titular da conta nunca cai na fila de aprovação, mesmo com convite comum e papel de gestor.
const { default: db } = await import("../src/db.js");
const c = await pedir("/orgs/autonomos", { nome: "Dono Gestor", email: "dono@teste.com" }, M);
const uid = db.prepare("SELECT id FROM users WHERE email = ?").get("dono@teste.com").id;
db.prepare("UPDATE users SET role='adm', invite_tipo='convite' WHERE id=?").run(uid);
const inv = await pedir("/auth/invite/" + tokenDe(c.d.link), null, null, "GET");
assert.equal(inv.d.precisaAprovacao, false, "a tela não promete aprovação ao dono");
const sp = await pedir("/auth/set-password", { token: tokenDe(c.d.link), password: "senha123" });
assert.equal(sp.status, 200); assert.ok(sp.d.token, "o dono entra direto: " + JSON.stringify(sp.d));
console.log("✓ 6. O titular entra direto, sem esperar aprovação");

// 7. Corretora da equipe que nunca confirmou: o "Nova senha" do gestor gera o
//    convite (não a redefinição) e ela entra ativa ao criar a senha.
const reg = await pedir("/auth/register", { name: "Janaina Teste", email: "janaina@teste.com", phone: "87991112222", adm_code: "T-1" });
assert.equal(reg.status, 200, JSON.stringify(reg.d));
const jid = db.prepare("SELECT id FROM users WHERE email = ?").get("janaina@teste.com").id;
db.prepare("UPDATE users SET invite_tipo='redefinicao' WHERE id=?").run(jid); // o estado deixado pelo botão antigo
const nsj = await pedir(`/auth/users/${jid}/redefinir-senha`, {}, M);
assert.equal(nsj.status, 200, JSON.stringify(nsj.d));
assert.equal(nsj.d.horas, 7 * 24, "convite vale 7 dias");
assert.equal(db.prepare("SELECT invite_tipo FROM users WHERE id=?").get(jid).invite_tipo, "convite");
const spj = await pedir("/auth/set-password", { token: tokenDe(nsj.d.link), password: "senha123" });
assert.equal(spj.status, 200, JSON.stringify(spj.d));
// Igual ao convite de sempre: sai de "pendente" e vai para a aprovação da gestão.
assert.equal(db.prepare("SELECT status FROM users WHERE id=?").get(jid).status, "aguardando_aprovacao");
console.log("✓ 7. Nova senha do gestor para quem nunca confirmou vira convite e confirma o cadastro");

console.log("\nTudo certo ✅");
fim(0);
