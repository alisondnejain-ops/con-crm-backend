/* VÁRIOS PLANTÕES NA MESMA IMOBILIÁRIA (05/12/2026, services/plantao-locais.js).
   Rodar:  npm run teste:plantao-locais */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-plantao-locais.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4672";
process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4672";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const novaOrg = (n) => { const id = "org_" + randomUUID().slice(0, 8); db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(id, n, "P-" + id, Date.now()); return id; };
const org = novaOrg("Imob P"), outra = novaOrg("Outra P");
const novo = (o, nome, email, role) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(id, o, nome, email, senha, role, Date.now()); return id; };
const ges = novo(org, "Dona", "g@p.com", "adm");
const gShowa = novo(org, "Gerente Showa", "gs@p.com", "corretor");
const ana = novo(org, "Ana", "a@p.com", "corretor");
const bia = novo(org, "Bia", "b@p.com", "corretor");
const caio = novo(org, "Caio", "c@p.com", "corretor");
novo(outra, "X", "x@p.com", "adm");
const nivel = (nome, resp) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?)").run(id, org, nome, 0, Date.now(), resp); return id; };
const tShowa = nivel("Time Showa", gShowa), tTaj = nivel("Time Taj", null);
db.prepare("UPDATE users SET nivel_id=? WHERE id IN (?,?)").run(tShowa, ana, bia);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(tTaj, caio);
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const cli = (t) => (p, o = {}) => fetch(BASE + p, { ...o, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const G = cli(await login("g@p.com")), GS = cli(await login("gs@p.com")), C = cli(await login("c@p.com")), X = cli(await login("x@p.com"));
let falhas = 0, r, showa, taj;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };
const ontem = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

await caso("1. Sem plantão criado, tudo como antes (plantão geral)", async () => {
  r = await G("/plantoes", { method: "PUT", body: { dia: ontem, turno: "manha", user_ids: [ana, caio] } });
  assert.equal(r.status, 200); assert.equal(r.body.quantos, 2);
  r = await G("/plantoes/locais"); assert.equal(r.body.locais.length, 0); assert.ok(r.body.pode_criar);
});
await caso("2. O gerente cria o plantão do time dele, e não o de outro time", async () => {
  r = await GS("/plantoes/locais", { method: "POST", body: { nome: "Showa", nivel_id: tShowa } }); assert.equal(r.status, 201); showa = r.body.local.id;
  r = await GS("/plantoes/locais", { method: "POST", body: { nome: "Taj", nivel_id: tTaj } }); assert.equal(r.status, 403);
  r = await G("/plantoes/locais", { method: "POST", body: { nome: "Taj", nivel_id: tTaj } }); assert.equal(r.status, 201); taj = r.body.local.id;
  r = await C("/plantoes/locais", { method: "POST", body: { nome: "Outro", nivel_id: tTaj } }); assert.equal(r.status, 403, "corretor que não é gerente não cria");
  r = await G("/plantoes/locais", { method: "POST", body: { nome: "showa", nivel_id: tShowa } }); assert.equal(r.status, 409);
});
await caso("3. A escala do Showa só aceita o time do Showa", async () => {
  r = await GS("/plantoes", { method: "PUT", body: { dia: ontem, turno: "manha", user_ids: [ana, bia, caio], local: showa } });
  assert.equal(r.status, 200); assert.equal(r.body.quantos, 2);
  assert.match(r.body.recusados[0].motivo, /time deste plantão/);
  r = await GS("/plantoes/locais"); const l = r.body.locais.find(x => x.id === showa);
  assert.deepEqual(l.pessoas.map(p => p.id).sort(), [ana, bia, gShowa].sort(), "o gerente do time também pode entrar");
});
await caso("4. O gerente do Showa não mexe no Taj nem no plantão geral", async () => {
  assert.equal((await GS("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [caio], local: taj } })).status, 403);
  assert.equal((await GS("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [ana] } })).status, 403);
  assert.equal((await C("/plantoes", { method: "PUT", body: { dia: ontem, turno: "tarde", user_ids: [caio], local: taj } })).status, 403);
});
await caso("5. A mesma pessoa pode estar em dois plantões no mesmo turno", async () => {
  r = await G("/plantoes", { method: "PUT", body: { dia: ontem, turno: "manha", user_ids: [caio], local: taj } }); assert.equal(r.body.quantos, 1);
  // Caio já estava no geral de manhã (caso 1).
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}`);
  const manha = r.body.dias[0].manha;
  assert.equal(manha.filter(x => x.id === caio).length, 2);
  assert.ok(manha.some(x => x.id === caio && x.local_nome === "Taj"));
});
await caso("6. Filtrar por plantão mostra só a escala dele", async () => {
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}&local=${showa}`);
  assert.deepEqual(r.body.dias[0].manha.map(x => x.id).sort(), [ana, bia].sort());
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}&local=`);
  assert.deepEqual(r.body.dias[0].manha.map(x => x.id).sort(), [ana, caio].sort(), "plantão geral");
});
await caso("7. Presença é de cada plantão; o gerente confere a do time dele", async () => {
  r = await GS("/plantoes/presenca", { method: "PUT", body: { dia: ontem, turno: "manha", user_id: ana, presente: true, local: showa } }); assert.equal(r.status, 200);
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}`);
  const anas = r.body.dias[0].manha.filter(x => x.id === ana);
  assert.equal(anas.find(x => x.local_id === showa).presente, true);
  assert.equal(anas.find(x => x.local_id === "").presente, null, "a presença do Showa não marca o plantão geral");
  r = await G("/plantoes/presenca", { method: "PUT", body: { dia: ontem, turno: "manha", user_id: caio, presente: false, local: taj } }); assert.equal(r.status, 200);
});
await caso("8. Relatório por plantão; o geral inteiro é da supervisão", async () => {
  r = await GS(`/plantoes/relatorio?de=${ontem}&ate=${ontem}&local=${showa}`); assert.equal(r.status, 200);
  assert.equal(r.body.totais.turnos_escalado, 2); assert.equal(r.body.totais.presencas, 1);
  assert.equal((await GS(`/plantoes/relatorio?de=${ontem}&ate=${ontem}`)).status, 403);
  r = await G(`/plantoes/relatorio?de=${ontem}&ate=${ontem}`); assert.equal(r.body.totais.turnos_escalado, 5);
});
await caso("9. Apagar o mês de um plantão não toca nos outros; tirar plantão com escala só desativa", async () => {
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}&local=${taj}`, { method: "DELETE" }); assert.equal(r.body.apagados, 1);
  r = await G(`/plantoes?de=${ontem}&ate=${ontem}`); assert.equal(r.body.dias[0].manha.length, 4);
  r = await G(`/plantoes/locais/${showa}`, { method: "DELETE" }); assert.equal(r.body.desativado, true);
  r = await G(`/plantoes/locais/${taj}`, { method: "DELETE" }); assert.equal(r.body.apagado, true);
});
await caso("10. Outra imobiliária não vê nem mexe", async () => {
  r = await X("/plantoes/locais"); assert.equal(r.body.locais.length, 0);
  assert.equal((await X(`/plantoes/locais/${showa}`, { method: "PATCH", body: { nome: "Hack" } })).status, 404);
  assert.equal((await X("/plantoes", { method: "PUT", body: { dia: ontem, turno: "manha", user_ids: [], local: showa } })).status, 404);
});
/* Um PDF pequeno feito à mão: cada texto numa posição, como o Excel exporta
   (título centralizado no cabeçalho, nome encostado à esquerda da célula). */
const pdfDe = (textos) => {
  const fluxo = textos.map(([x, y, t]) => `BT /F1 10 Tf ${x} ${y} Td (${t}) Tj ET`).join("\n");
  const obj = [`<< /Type /Catalog /Pages 2 0 R >>`, `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${fluxo.length} >>\nstream\n${fluxo}\nendstream`, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`];
  let out = "%PDF-1.4\n"; const pos = [];
  obj.forEach((o, i) => { pos.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n` + pos.map(p => String(p).padStart(10, "0") + " 00000 n \n").join("")
    + `trailer\n<< /Size ${obj.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1").toString("base64");
};
await caso("11. Importar: PDF com tabela é lido; PDF sem texto e .xls antigo recusados", async () => {
  const ok = pdfDe([[200, 360, "ESCALA DE DEZEMBRO"], [60, 320, "Data"], [180, 320, "Manha"], [300, 320, "Tarde"],
    [40, 300, "01/12/2026"], [150, 300, "Ana"], [270, 300, "Bia"],
    [40, 285, "02/12/2026"], [150, 285, "Bia"], [270, 285, "Ana"]]);
  r = await G("/plantoes/importar-arquivo", { method: "POST", body: { base64: ok, nome: "escala.pdf", previa: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.dias, 2); assert.equal(r.body.escalados, 4);
  assert.deepEqual(r.body.amostra[0].manha, ["Ana"]); assert.deepEqual(r.body.amostra[0].tarde, ["Bia"]);
  r = await G("/plantoes/importar-arquivo", { method: "POST", body: { base64: pdfDe([]), nome: "foto.pdf", previa: true } });
  assert.equal(r.status, 400); assert.match(r.body.error, /não tem texto/);
  r = await G("/plantoes/importar-arquivo", { method: "POST", body: { base64: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]).toString("base64"), nome: "e.xls", previa: true } });
  assert.equal(r.status, 415); assert.match(r.body.error, /\.xls/);
  r = await G("/plantoes/importar-arquivo", { method: "POST", body: { base64: Buffer.from("Data;Manhã;Tarde\n01/12/2026;Ana;Bia\n").toString("base64"), nome: "e.csv", previa: true } });
  assert.equal(r.status, 200); assert.equal(r.body.dias, 1);
});
console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — vários plantões.");
process.exit(falhas ? 1 : 0);
