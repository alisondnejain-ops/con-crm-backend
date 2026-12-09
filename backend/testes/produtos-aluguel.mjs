/* CAPTAÇÃO DE IMÓVEIS PARA ALUGUEL. (21/09/2026, relatado pelo Ali: "a
   captação de imóveis só tinha casa pra vender".)

   `produtos.finalidade` (venda|aluguel, default 'venda' — toda linha antiga
   já era venda de verdade) separa as duas operações sem duplicar o
   catálogo. O que muda:

   1. Cadastrar com `finalidade:"aluguel"` grava e devolve certo.
   2. O filtro `?finalidade=aluguel` separa um catálogo do outro.
   3. "Vendido" não existe para aluguel — a situação terminal certa é
      "alugado", e as duas contam como FECHADO para quem pode editar.
   4. Isolamento entre imobiliárias, como todo o resto do sistema.

   Rodar:  npm run teste:produtos-aluguel
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-produtos-aluguel.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4647";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4647";
await new Promise(r => setTimeout(r, 700));

const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Conecta", "PA-1", Date.now());
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const gestor = "u_" + randomUUID();
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
  VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(gestor, org, "Fernanda", "fernanda@pa1.com", senha, "adm", Date.now());

const login = async (email) => {
  const r = await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "123456" }) });
  const { token } = await r.json();
  assert.ok(token, "login falhou para " + email);
  return token;
};
const token = await login("fernanda@pa1.com");
const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
const api = (path, opts = {}) => fetch(`${BASE}/produtos${path}`, { ...opts, headers: auth }).then(async r => ({ status: r.status, body: await r.json() }));

console.log("1. Cadastra uma casa para VENDA — como sempre, sem dizer finalidade");
let r = await api("/", { method: "POST", body: JSON.stringify({ tipo: "casa", formato: "solta", titulo: "Casa no Centro", cidade: "Petrolina", valor: 300000 }) });
assert.equal(r.status, 200);
assert.equal(r.body.finalidade, "venda", "sem dizer, a finalidade é venda — o que o catálogo sempre foi");
const idVenda = r.body.id;

console.log("2. Cadastra uma casa para ALUGUEL");
r = await api("/", { method: "POST", body: JSON.stringify({ tipo: "casa", formato: "solta", titulo: "Casa para alugar no São José", cidade: "Petrolina", valor: 1800, finalidade: "aluguel" }) });
assert.equal(r.status, 200);
assert.equal(r.body.finalidade, "aluguel");
const idAluguel = r.body.id;

console.log("3. Finalidade inválida é recusada, não vira venda por acaso");
r = await api("/", { method: "POST", body: JSON.stringify({ tipo: "casa", formato: "solta", titulo: "Casa qualquer", cidade: "Petrolina", finalidade: "arrendamento" }) });
console.log(`   ${r.status} · ${r.body.error}`);
assert.equal(r.status, 400);

console.log("4. O filtro ?finalidade= separa os dois catálogos");
r = await api("/?finalidade=aluguel");
assert.equal(r.status, 200);
console.log(`   ${r.body.length} produto(s) de aluguel`);
assert.equal(r.body.length, 1);
assert.equal(r.body[0].id, idAluguel);

r = await api("/?finalidade=venda");
assert.equal(r.body.length, 1);
assert.equal(r.body[0].id, idVenda);

r = await api("/");
console.log(`   sem filtro: ${r.body.length} produto(s) — os dois juntos`);
assert.equal(r.body.length, 2);

console.log("5. \"Alugado\" é uma situação de verdade — a rota aceita, e some de \"ativo\"");
r = await api(`/${idAluguel}/status`, { method: "POST", body: JSON.stringify({ status: "alugado" }) });
assert.equal(r.status, 200);
r = await api(`/${idAluguel}`);
assert.equal(r.body.status, "alugado");

console.log("6. Imóvel alugado (ou vendido) não pode mais ser editado por quem só captou");
const corretor = "u_" + randomUUID();
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
  VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(corretor, org, "Bruno", "bruno@pa1.com", senha, "corretor", Date.now());
const tokenCorretor = await login("bruno@pa1.com");
const authCorretor = { authorization: "Bearer " + tokenCorretor, "content-type": "application/json" };
r = await fetch(`${BASE}/produtos/${idAluguel}`, { method: "PATCH", headers: authCorretor,
  body: JSON.stringify({ titulo: "Tentando editar depois de alugado" }) });
console.log(`   ${r.status}`);
assert.equal(r.status, 403);

console.log("7. Isolamento: outra imobiliária não enxerga nem edita este produto");
const org2 = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org2, "Outra Imob", "PA-2", Date.now());
const gestor2 = "u_" + randomUUID();
db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
  VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(gestor2, org2, "Outro", "outro@pa2.com", senha, "adm", Date.now());
const tokenOutro = await login("outro@pa2.com");
r = await fetch(`${BASE}/produtos/${idAluguel}`, { headers: { authorization: "Bearer " + tokenOutro } });
console.log(`   ${r.status}`);
assert.equal(r.status, 404);

console.log("8. O corretor fecha o imóvel que ELE captou: vendido na venda, alugado no aluguel (12/10/2026)");
const apiC = (path, body) => fetch(`${BASE}/produtos${path}`, { method: "POST", headers: authCorretor, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, body: await r.json() }));
const cria = (dados) => api("/", { method: "POST", body: JSON.stringify({ tipo: "casa", formato: "solta", cidade: "Petrolina", ...dados }) }).then(r => r.body.id);
// A gestora cadastra a captação do Bruno (o captador é ele) — vale a captação, não quem digitou.
const vendaBruno = await cria({ titulo: "Casa que o Bruno captou", captador_id: corretor });
const aluguelBruno = await cria({ titulo: "Aluguel que o Bruno captou", finalidade: "aluguel", captador_id: corretor });
const vendaGestora = await cria({ titulo: "Casa que a gestora captou" });

r = await apiC(`/${vendaBruno}/status`, { status: "alugado" });
console.log(`   alugado num imóvel de venda: ${r.status} · ${r.body.error}`);
assert.equal(r.status, 403);
r = await apiC(`/${vendaBruno}/status`, { status: "inativo" });
assert.equal(r.status, 403, "o corretor só fecha o negócio; outras situações são da gestão");
r = await apiC(`/${vendaBruno}/status`, { status: "vendido" });
assert.equal(r.status, 200);
r = await apiC(`/${aluguelBruno}/status`, { status: "vendido" });
assert.equal(r.status, 403);
r = await apiC(`/${aluguelBruno}/status`, { status: "alugado" });
assert.equal(r.status, 200);
assert.equal(db.prepare("SELECT status FROM produtos WHERE id=?").get(vendaBruno).status, "vendido");
assert.equal(db.prepare("SELECT status FROM produtos WHERE id=?").get(aluguelBruno).status, "alugado");

console.log("9. Desfazer e mexer no imóvel de outra pessoa continuam sendo da gestão");
r = await apiC(`/${vendaBruno}/status`, { status: "ativo" });
assert.equal(r.status, 403, "reabrir é da gestão");
r = await apiC(`/${vendaGestora}/status`, { status: "vendido" });
console.log(`   imóvel que outra pessoa captou: ${r.status} · ${r.body.error}`);
assert.equal(r.status, 403);
assert.equal(db.prepare("SELECT status FROM produtos WHERE id=?").get(vendaGestora).status, "ativo");
// O corretor que CADASTRA o próprio imóvel: nasce aguardando aprovação e não fecha antes de publicado.
const r0 = await fetch(`${BASE}/produtos`, { method: "POST", headers: authCorretor,
  body: JSON.stringify({ tipo: "casa", formato: "solta", cidade: "Petrolina", titulo: "Ainda não aprovado" }) }).then(x => x.json());
assert.equal(r0.status, "aguardando_aprovacao");
r = await apiC(`/${r0.id}/status`, { status: "vendido" });
assert.equal(r.status, 403);
r = await api(`/${vendaBruno}/status`, { method: "POST", body: JSON.stringify({ status: "ativo" }) });
assert.equal(r.status, 200, "a gestão continua mudando qualquer situação");

console.log("10. Venda e aluguel no mesmo imóvel (27/11/2026)");
const ambos = await cria({ titulo: "Casa que vende e aluga", valor: 400000, valor_aluguel: 2500, captador_id: corretor });
let p10 = (await api(`/${ambos}`)).body;
assert.equal(p10.finalidade, "venda");
assert.equal(p10.valor_aluguel, 2500);
r = await api("/?finalidade=aluguel");
const ids = (r.body.produtos || r.body).map(x => x.id);
assert.ok(ids.includes(ambos), "o filtro Aluguel também traz o imóvel que vende e aluga");
assert.ok(!ids.includes(vendaGestora), "e não traz o que só vende");
r = await api(`/${ambos}`, { method: "PATCH", body: JSON.stringify({ titulo: "Casa que vende e aluga" }) });
assert.equal(r.body.valor_aluguel, 2500, "editar outra coisa não apaga o aluguel");
r = await apiC(`/${ambos}/status`, { status: "alugado" });
assert.equal(r.status, 200, "o captador pode marcar como alugado");
r = await api(`/${ambos}`, { method: "PATCH", body: JSON.stringify({ finalidade: "aluguel" }) });
assert.equal(r.body.valor_aluguel, null, "virando só aluguel, o segundo valor sai");

console.log("11. Quem CAPTOU edita e apaga as fotos, mesmo com o cadastro lançado por outra pessoa (09/12/2026)");
const captadoBruno = await cria({ titulo: "Casa que a gestora lançou e o Bruno captou", captador_id: corretor });
const foto = (pid) => { const id = "m_" + randomUUID(); db.prepare("INSERT INTO produto_midias (id,produto_id,tipo,url,ordem,created_at) VALUES (?,?,'foto',?,0,?)").run(id, pid, "https://exemplo.invalid/f.jpg", Date.now()); return id; };
const del = (pid, mid) => fetch(`${BASE}/produtos/${pid}/midias/${mid}`, { method: "DELETE", headers: authCorretor }).then(async x => ({ status: x.status, body: await x.json() }));
let m11 = foto(captadoBruno);
r = await fetch(`${BASE}/produtos/${captadoBruno}/midias/${m11}`, { method: "PATCH", headers: authCorretor, body: JSON.stringify({ legenda: "Sala" }) });
assert.equal(r.status, 200, "o captador põe legenda");
r = await del(captadoBruno, m11);
assert.equal(r.status, 200, "o captador apaga a foto: " + JSON.stringify(r.body));
assert.ok(!db.prepare("SELECT 1 FROM produto_midias WHERE id=?").get(m11));
const mOutro = foto(vendaGestora);
r = await del(vendaGestora, mOutro);
assert.equal(r.status, 403, "foto de imóvel que outra pessoa captou continua fechada");
assert.ok(db.prepare("SELECT 1 FROM produto_midias WHERE id=?").get(mOutro));
const { ferramentaDaRota } = await import("../src/services/acesso.js");
const f = ferramentaDaRota("DELETE", `/produtos/${captadoBruno}/midias/${mOutro}`);
assert.equal(f.acaoParte, "editar", "tirar foto é editar o cadastro, não excluir o imóvel");
assert.equal(f.acao, "editar");

console.log("12. Imóvel com mais de 10 fotos (vindas do Tokko) aceita foto nova do captador (09/12/2026)");
for (let i = 0; i < 16; i++) foto(captadoBruno);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
r = await fetch(`${BASE}/produtos/${captadoBruno}/midias`, { method: "POST", headers: authCorretor, body: JSON.stringify({ mime: "image/png", base64: png }) });
assert.notEqual(r.status, 409, "não pode bater no limite antigo de 10: " + JSON.stringify(await r.clone().json()));
assert.equal(r.status, 200, "a foto sobe: " + JSON.stringify(await r.json()));

console.log("\nTudo certo ✅");
process.exit(0);
