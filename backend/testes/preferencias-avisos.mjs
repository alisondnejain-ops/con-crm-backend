/* QUAIS AVISOS CADA PESSOA QUER RECEBER (09/12/2026, pedido do Ali).

   Cada um escolhe, em Minha conta → Notificações, os tipos de aviso; o
   servidor confere antes de mandar (services/push.js → querAviso).
   Nulo = todos. Cada pessoa só mexe nas próprias escolhas.

   Rodar:  npm run teste:preferencias-avisos
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DB = path.join(os.tmpdir(), "concrm-teste-preferencias-avisos.db");
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
process.env.DB_PATH = DB;
process.env.JWT_SECRET = "teste";

const PORTA = 4871;
const servidor = spawn(process.execPath, [path.join(aqui, "..", "src", "server.js")], {
  env: { ...process.env, DB_PATH: DB, PORT: String(PORTA), JWT_SECRET: "teste", ADM_CODE: "T-1",
         ADM_EMAIL: "ali@teste.com", ADM_PASSWORD: "123456", UAZAPI_AUTOCONFIGURAR: "0", PUSH_REGISTRAR: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let saida = "";
servidor.stdout.on("data", d => { saida += d; });
servidor.stderr.on("data", d => { saida += d; });
const url = p => `http://127.0.0.1:${PORTA}${p}`;
const fim = (c) => { servidor.kill("SIGTERM"); process.exit(c); };
process.on("uncaughtException", e => { console.error("\n" + e.message); console.error(saida.slice(-1500)); fim(1); });
process.on("unhandledRejection", e => { console.error("\n" + (e && e.message)); console.error(saida.slice(-1500)); fim(1); });

for (let i = 0; i < 60; i++) {
  try { const r = await fetch(url("/health")); if (r.ok) break; } catch (e) {}
  await new Promise(x => setTimeout(x, 250));
}

const { default: db } = await import("../src/db.js");
const C = await import("../src/services/canais.js");
const org = db.prepare("SELECT id FROM orgs LIMIT 1").get().id;
db.prepare("UPDATE orgs SET uazapi_host='https://casa.uazapi.com', uazapi_token='token-da-casa' WHERE id=?").run(org);
C.garantirCasa(org);
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
  VALUES ('u_marina',?,'Marina','marina@t.com','x','corretor',1,?,'ativo')`).run(org, Date.now());

let lidos = 0;
const chamados = () => { const l = saida.split("\n").filter(x => x.includes("[push-teste]")); const n = l.slice(lidos); lidos = l.length; return n; };
const chega = async (texto, id) => {
  await fetch(url("/webhooks/uazapi"), { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "token-da-casa", event: "messages",
      message: { chatid: "5587991113333@s.whatsapp.net", text: texto, senderName: "Cliente", messageid: id, fromMe: false } }) });
  await new Promise(r => setTimeout(r, 500));
};

const login = await (await fetch(url("/auth/login"), { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "ali@teste.com", password: "123456" }) })).json();
const H = { "Content-Type": "application/json", Authorization: `Bearer ${login.token}` };

console.log("1. Sem escolha, todos os tipos vêm ligados");
let r = await (await fetch(url("/push/preferencias"), { headers: H })).json();
assert.ok(r.tipos.length >= 8);
assert.ok(Object.values(r.escolhas).every(v => v === true));

console.log("2. Desligar um tipo grava só para quem pediu");
r = await (await fetch(url("/push/preferencias"), { method: "PUT", headers: H, body: JSON.stringify({ escolhas: { mensagem: false } }) })).json();
assert.equal(r.escolhas.mensagem, false);
assert.equal(r.escolhas.lead_novo, true);
assert.equal(db.prepare("SELECT notificacoes_json FROM users WHERE id='u_marina'").get().notificacoes_json, null);
assert.equal((await fetch(url("/push/preferencias"), { headers: { Authorization: "Bearer x" } })).status, 401);

console.log("3. A corretora que desligou 'mensagem' não é avisada da resposta, mas é do lead novo");
await chega("Oi", "p1");
const lead = db.prepare("SELECT id FROM leads WHERE phone='5587991113333'").get();
db.prepare("UPDATE leads SET assigned_to='u_marina' WHERE id=?").run(lead.id);
const { salvarPreferencias } = await import("../src/services/push.js");
salvarPreferencias("u_marina", { mensagem: false });
chamados();
await chega("Tudo bem?", "p2");
assert.deepEqual(chamados(), [], "mensagem desligada não pode avisar");
salvarPreferencias("u_marina", { mensagem: true });
await chega("Alô?", "p3");
assert.ok(chamados().some(x => x.includes("u_marina")), "religada, volta a avisar");

console.log("\nOK — cada pessoa escolhe os próprios avisos.");
fim(0);
