/* DESTACAR NO SITE (09/12/2026, pedido do Ali).

   A diretoria (e o master) destaca sempre. Os outros só com a liberação da
   diretoria em Permissões → Imóveis → "Destacar imóvel no site": o corretor
   liberado destaca o que ELE captou; o gerente liberado, o que ele e a equipe
   dele captaram. O gerente não consegue repassar essa liberação. O imóvel
   destacado vai para os destaques da página inicial do site.

   Rodar:  npm run teste:destaque-site
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-destaque-site.db");
process.env.JWT_SECRET = "teste";
process.env.PORT = "4671";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
const { salvarRegra, padraoFerramentas, padraoDoGerente } = await import("../src/services/acesso.js");
await import("../src/server.js");
const BASE = "http://localhost:4671";
await new Promise(r => setTimeout(r, 700));

const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob D", "DS-1", Date.now());
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const pessoa = (nome, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`)
    .run(id, org, nome, `${nome.toLowerCase()}@ds.com`, senha, role, cargo, Date.now()); return id; };
const diretora = pessoa("Diretora", "adm", "diretor");
const gerente = pessoa("Gerente", "adm");
const ana = pessoa("Ana", "corretor"), bia = pessoa("Bia", "corretor"), caio = pessoa("Caio", "corretor");
const nivel = "niv_" + randomUUID();
db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,tipo,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?,?)").run(nivel, org, "Gerência", "gerencia", 0, Date.now(), gerente);
db.prepare("UPDATE users SET nivel_id=? WHERE id IN (?,?)").run(nivel, gerente, ana);

const login = async (email) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "123456" }) })).json()).token;
const T = {}; for (const n of ["diretora", "gerente", "ana", "bia"]) T[n] = await login(`${n}@ds.com`);
const api = (t, p, m = "GET", b) => fetch(BASE + p, { method: m, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }).then(async r => ({ status: r.status, body: await r.json() }));
const imovel = (titulo, captador) => { const id = "p_" + randomUUID();
  db.prepare(`INSERT INTO produtos (id,org_id,tipo,finalidade,titulo,formato,valor,cidade,bairro,captador_id,status,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,'ativo',?,?)`).run(id, org, "casa", "venda", titulo, "solta", 500000, "Vila Velha", "Centro", captador, diretora, Date.now()); return id; };
const doAna = imovel("Casa da Ana", ana), daBia = imovel("Casa da Bia", bia), doCaio = imovel("Casa do Caio", caio), doGerente = imovel("Casa do Gerente", gerente);
// Salva o imóvel inteiro, como a tela faz (o PATCH regrava o cadastro todo).
const salvar = async (t, id, extra) => { const atual = (await api(T.diretora, `/produtos/${id}`)).body; return api(t, `/produtos/${id}`, "PATCH", { ...atual, ...extra }); };
const destaque = (id) => !!db.prepare("SELECT destaque_site FROM produtos WHERE id=?").get(id).destaque_site;
let falhas = 0;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };

await caso("1. A diretoria destaca qualquer imóvel", async () => {
  const r = await salvar(T.diretora, daBia, { destaque_site: true });
  assert.equal(r.status, 200); assert.equal(r.body.destaque_site, true); assert.equal(r.body.pode_destacar, true);
  assert.ok(destaque(daBia));
});
await caso("2. Sem liberação, nem corretor nem gerente destacam (o pedido é ignorado)", async () => {
  let r = await api(T.ana, `/produtos/${doAna}`, "GET");
  assert.equal(r.body.pode_destacar, false);
  await salvar(T.ana, doAna, { destaque_site: true });
  assert.ok(!destaque(doAna));
  await salvar(T.gerente, doAna, { destaque_site: true });
  assert.ok(!destaque(doAna));
  r = await api(T.ana, "/produtos/opcoes"); assert.equal(r.body.pode_destacar, false);
});
await caso("3. Corretor liberado destaca só o que ele captou", async () => {
  const f = padraoFerramentas("corretor"); f["imoveis.destacar"] = { editar: true };
  salvarRegra(org, { alvo_tipo: "pessoa", alvo_id: ana, ferramentas: f }, diretora);
  let r = await api(T.ana, "/produtos/opcoes"); assert.equal(r.body.pode_destacar, true);
  r = await salvar(T.ana, doAna, { destaque_site: true });
  assert.equal(r.body.destaque_site, true); assert.ok(destaque(doAna));
  await salvar(T.ana, doCaio, { destaque_site: true }).catch(() => {});
  assert.ok(!destaque(doCaio), "imóvel de outro captador não");
});
await caso("4. Gerente liberado destaca o dele e o da equipe, não o de fora", async () => {
  const f = padraoDoGerente(); f["imoveis.destacar"] = { editar: true };
  salvarRegra(org, { alvo_tipo: "pessoa", alvo_id: gerente, ferramentas: f }, diretora);
  await salvar(T.gerente, doGerente, { destaque_site: true });
  assert.ok(destaque(doGerente), "o dele");
  await salvar(T.gerente, doAna, { destaque_site: false });
  assert.ok(!destaque(doAna), "o da equipe (Ana) — tirou o destaque");
  await salvar(T.gerente, doCaio, { destaque_site: true });
  assert.ok(!destaque(doCaio), "o de fora da equipe não");
});
await caso("5. Gestão e atendente não ganham o destaque por padrão, e tabela antiga não herda pelo Editar", async () => {
  assert.equal(padraoFerramentas("adm")["imoveis.destacar"].editar, false);
  assert.equal(padraoDoGerente()["imoveis.destacar"].editar, false);
  const antiga = { imoveis: { consultar: true, criar: true, editar: true, excluir: true } };
  salvarRegra(org, { alvo_tipo: "pessoa", alvo_id: bia, ferramentas: antiga }, diretora);
  await salvar(T.bia, daBia, { destaque_site: false });
  assert.ok(destaque(daBia), "a Bia não tirou o destaque que a diretoria pôs");
});
await caso("6. O site mostra só os destacados em Destaques de venda", async () => {
  await api(T.diretora, "/site", "PATCH", { ligado: true, whatsapp: "(27) 99999-0000", slug: "imob-ds" });
  const html = await (await fetch(`${BASE}/imoveis/imob-ds?previa=prime`)).text();
  const sec = html.split("Destaques de venda")[1].split("</section>")[0];
  assert.ok(sec.includes("Casa da Bia") && sec.includes("Casa da Gerente".replace("da Gerente", "do Gerente")), "os destacados");
  assert.ok(!sec.includes("Casa do Caio"), "o não destacado fica fora da seção");
});
console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — destacar no site.");
process.exit(falhas ? 1 : 0);
