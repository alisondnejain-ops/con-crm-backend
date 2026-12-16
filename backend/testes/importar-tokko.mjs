/* IMPORTAR DO TOKKO (01/12/2026, services/importar-tokko.js).
   Rodar:  npm run teste:importar-tokko   — dados fictícios, nada de cliente real. */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-tokko.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4683";
process.env.MARKETING_AGENDADOR = "0"; process.env.UAZAPI_AUTOCONFIGURAR = "0"; process.env.FOTOS_AGENDADOR = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const BASE = "http://localhost:4683";
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default;
const senha = bcrypt.hashSync("123456", 8);
const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Imob T", "T-" + org, Date.now());
const novo = (nome, email, role) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, email, senha, role, Date.now()); return id; };
novo("Gestora", "g@t.com", "adm"); const marina = novo("Marina Sá", "m@t.com", "corretor");
const login = async (e) => (await (await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const G = await login("g@t.com"), M = await login("m@t.com");
const enviar = (t, xml, previa) => fetch(`${BASE}/produtos/importar/tokko${previa ? "?previa=1" : ""}`, { method: "POST", headers: { authorization: "Bearer " + t, "content-type": "text/xml" }, body: xml })
  .then(async r => ({ status: r.status, body: await r.json() }));
const get = (t, p) => fetch(BASE + p, { headers: { authorization: "Bearer " + t } }).then(async r => ({ status: r.status, body: await r.json() }));

const imovel = ({ id, status, tipo = "Apartment", op = "Sale", preco = 500000, foto = "https://static.tokkobroker.com/original_pictures/x.jpg", produtor = "MARINA SA" }) => `
  <property><address>Rua Um, 10</address><bathroom_amount>2</bathroom_amount><created_at>2024-01-01T00:00:00</created_at>
  <custom_tags><custom_tag><group_name>Empreendimento</group_name><name>Ed. Teste</name></custom_tag></custom_tags>
  <description>Apartamento ventilado &amp; perto da praia, com varanda e lazer completo.</description>
  <development><construction_status>1</construction_status><location><full_location>Brasil | Outro | Lugar</full_location></location></development>
  <expenses>650</expenses><geo_lat>-20.3</geo_lat><geo_long>-40.3</geo_long><id>${id}</id>
  <internal_data><commission>5</commission><internal_comments>Chave na portaria</internal_comments>
    <property_owners><property_owner><cellphone>(27) 90000-0000</cellphone><name>Dono Fictício</name></property_owner></property_owners></internal_data>
  <iptu>1200</iptu><iptu_type>Annual</iptu_type><livable_area>80.5</livable_area>
  <location><full_location>Brasil | Espírito Santo | Vila Velha | Praia da Costa</full_location><name>Praia da Costa</name></location>
  <operations><operation><operation_id>${op === "Sale" ? 1 : 2}</operation_id><operation_type>${op}</operation_type><prices><price><currency>BRL</currency><price>${preco}</price></price></prices></operation></operations>
  <parking_lot_amount>2</parking_lot_amount>
  <photos><photo><description>Foto 3</description><image>${foto}</image><is_blueprint>false</is_blueprint><is_front_cover>false</is_front_cover><order>1</order><original>${foto}</original></photo>
    <photo><description>Sala</description><image>https://static.tokkobroker.com/original_pictures/capa.jpg</image><is_blueprint>false</is_blueprint><is_front_cover>true</is_front_cover><order>0</order><original>https://static.tokkobroker.com/original_pictures/capa.jpg</original></photo></photos>
  <producer><name>${produtor}</name></producer><publication_title>Apto ${id} na Praia da Costa</publication_title>
  <reference_code>AP${id}</reference_code><status>${status}</status><suite_amount>3</suite_amount>
  <tags><tag><name>Pool</name></tag><tag><name>Gym</name></tag><tag><name>Morning sun</name></tag></tags>
  <total_suites>1</total_suites><total_surface>95</total_surface><type><name>${tipo}</name></type><zip_code>29101000</zip_code></property>`;
const xml = `<?xml version="1.0" encoding="UTF-8"?><properties><meta><total_count>4</total_count></meta>
  ${imovel({ id: "1", status: "2" })}${imovel({ id: "2", status: "4" })}${imovel({ id: "3", status: "1" })}
  ${imovel({ id: "4", status: "2", tipo: "Land", op: "Rent", preco: 3000, foto: "https://exemplo-malicioso.com/x.jpg", produtor: "Fulano Fora" })}</properties>`;

let falhas = 0, r;
const caso = async (n, f) => { try { await f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + (e.stack || e.message).split("\n").slice(0, 2).join("\n    ")); } };

await caso("1. Só o gestor importa; arquivo errado é recusado", async () => {
  r = await enviar(M, xml, true); assert.equal(r.status, 403);
  r = await enviar(G, "<contacts></contacts>", true); assert.equal(r.status, 400);
});
await caso("2. A prévia conta e não grava", async () => {
  r = await enviar(G, xml, true); assert.equal(r.status, 200);
  assert.equal(r.body.entram, 2); assert.equal(r.body.fora.indisponivel, 1); assert.equal(r.body.fora.em_avaliacao, 1);
  assert.equal(r.body.fotos, 3); // a foto de fora do Tokko não entra
  assert.equal(r.body.captadores.find(c => c.nome === "MARINA SA").na_equipe, "Marina Sá");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM produtos").get().n, 0);
});
await caso("3. Importar grava a ficha com os campos certos", async () => {
  r = await enviar(G, xml, false); assert.equal(r.status, 200); assert.equal(r.body.criados, 2);
  const p = db.prepare("SELECT * FROM produtos WHERE importado_de='tokko:1'").get();
  assert.equal(p.status, "ativo"); assert.equal(p.categoria, "apartamento"); assert.equal(p.finalidade, "venda");
  assert.equal(p.valor, 500000); assert.equal(p.quartos, 3); assert.equal(p.suites, 1); assert.equal(p.vagas, 2);
  assert.equal(p.cidade, "Vila Velha"); assert.equal(p.bairro, "Praia da Costa"); assert.equal(p.uf, "ES"); assert.equal(p.cep, "29101000");
  assert.equal(p.captador_id, marina); assert.equal(p.comissao_pct, 5); assert.equal(p.condominio, 650);
  assert.ok(p.descricao.includes("& perto")); assert.equal(p.publicar_portais, 0);
  assert.deepEqual(JSON.parse(p.caracteristicas).sort(), ["academia", "piscina"]); assert.equal(JSON.parse(p.detalhes).sol, "manha");
  const fotos = db.prepare("SELECT url,ordem,legenda,tratada_em FROM produto_midias WHERE produto_id=? ORDER BY ordem").all(p.id);
  assert.equal(fotos.length, 2); assert.ok(fotos[0].url.endsWith("capa.jpg")); assert.equal(fotos[0].legenda, "Sala");
  assert.equal(fotos[1].legenda, null); assert.equal(fotos[0].tratada_em, null); // vai para o tratamento
  const t = db.prepare("SELECT * FROM produtos WHERE importado_de='tokko:4'").get();
  assert.equal(t.categoria, "terreno"); assert.equal(t.tipo, "terreno"); assert.equal(t.finalidade, "aluguel");
  assert.equal(t.captador_id, null); assert.equal(t.captador_nome, "Fulano Fora");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM produto_midias WHERE produto_id=?").get(t.id).n, 1);
});
await caso("4. Proprietário fica escondido de quem não captou nem é gestão", async () => {
  const p = db.prepare("SELECT id FROM produtos WHERE importado_de='tokko:4'").get();
  r = await get(M, `/produtos/${p.id}`); assert.equal(r.status, 200); assert.equal(r.body.proprietario, null); assert.equal(r.body.proprietario_tel, null);
  r = await get(G, `/produtos/${p.id}`); assert.equal(r.body.proprietario, "Dono Fictício");
});
await caso("5. Subir de novo não duplica", async () => {
  r = await enviar(G, xml, true); assert.equal(r.body.entram, 0); assert.equal(r.body.ja_importados, 2);
  r = await enviar(G, xml, false); assert.equal(r.body.criados, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM produtos").get().n, 2);
});
await caso("6. Com 'todos', os indisponíveis e em avaliação entram como inativos", async () => {
  const todos = (t, x, previa) => fetch(`${BASE}/produtos/importar/tokko?${previa ? "previa=1&" : ""}todos=1`, { method: "POST", headers: { authorization: "Bearer " + t, "content-type": "text/xml" }, body: x }).then(async r => ({ status: r.status, body: await r.json() }));
  r = await todos(G, xml, true); assert.equal(r.body.entram, 2); assert.equal(r.body.inativos, 2); assert.equal(r.body.ja_importados, 2);
  r = await todos(G, xml, false); assert.equal(r.body.criados, 2);
  const i = db.prepare("SELECT status,observacoes FROM produtos WHERE importado_de='tokko:2'").get();
  assert.equal(i.status, "inativo"); assert.ok(i.observacoes.includes("Situação no Tokko: indisponível"));
  assert.equal(db.prepare("SELECT status FROM produtos WHERE importado_de='tokko:3'").get().status, "inativo");
  r = await get(M, `/produtos`); assert.ok(!(r.body.produtos || r.body).some(p => p.status === "inativo")); // o corretor não vê
  assert.equal(db.prepare("SELECT COUNT(*) n FROM produtos").get().n, 4);
});
await caso("7. Subir de novo corrige o tipo antigo (Condo → casa em condomínio), sem tocar no que foi trocado na mão", async () => {
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "20", status: "2", tipo: "Condo" })}${imovel({ id: "21", status: "2", tipo: "Office" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 2);
  assert.equal(db.prepare("SELECT categoria FROM produtos WHERE importado_de='tokko:20'").get().categoria, "casa_condominio");
  // Como ficaram os importados antes de 09/12/2026: tipo reduzido; e um trocado na mão.
  db.prepare("UPDATE produtos SET categoria='casa' WHERE importado_de='tokko:20'").run();
  db.prepare("UPDATE produtos SET categoria='apartamento' WHERE importado_de='tokko:21'").run();
  r = await enviar(G, x, true); assert.equal(r.body.entram, 0); assert.equal(r.body.reclassificar, 1);
  r = await enviar(G, x, false); assert.equal(r.body.reclassificados, 1);
  assert.equal(db.prepare("SELECT categoria FROM produtos WHERE importado_de='tokko:20'").get().categoria, "casa_condominio");
  assert.equal(db.prepare("SELECT categoria FROM produtos WHERE importado_de='tokko:21'").get().categoria, "apartamento");
});
await caso("8. Captador com nome diferente: liga por primeiro e último nome; o resto a gestão liga na mão, e o corretor passa a editar", async () => {
  const paula = novo("Paula Souza", "p@t.com", "corretor");
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "30", status: "2", produtor: "PAULA CRISTINA SOUZA" })}${imovel({ id: "31", status: "2", produtor: "Zé do Tokko" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 2);
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:30'").get().captador_id, paula, "Paula Cristina Souza = Paula Souza");
  const semConta = await get(G, "/produtos/captadores/sem-conta");
  assert.ok(semConta.body.captadores.some(c => c.nome === "Zé do Tokko"));
  assert.equal((await get(M, "/produtos/captadores/sem-conta")).status, 403, "o corretor não liga captador");
  const lig = await fetch(`${BASE}/produtos/captadores/ligar`, { method: "POST", headers: { authorization: "Bearer " + G, "content-type": "application/json" }, body: JSON.stringify({ nome: "Zé do Tokko", user_id: marina }) }).then(r => r.json());
  assert.equal(lig.ligados, 1);
  const id = db.prepare("SELECT id FROM produtos WHERE importado_de='tokko:31'").get().id;
  const atual = (await get(M, `/produtos/${id}`)).body;
  const ed = await fetch(`${BASE}/produtos/${id}`, { method: "PATCH", headers: { authorization: "Bearer " + M, "content-type": "application/json" }, body: JSON.stringify({ ...atual, titulo: "Editado pela Marina" }) });
  assert.equal(ed.status, 200, "a captadora edita o imóvel importado");
});
await caso("8b. Nome curto na equipe (Augusto) liga com o nome completo do arquivo (Augusto Cabral); dois Brunos não viram um só", async () => {
  const augusto = novo("Augusto", "aug@t.com", "corretor");
  novo("Bruno", "bru@t.com", "corretor");
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "40", status: "2", produtor: "AUGUSTO CABRAL" })}${imovel({ id: "41", status: "2", produtor: "Bruno Lima" })}${imovel({ id: "42", status: "2", produtor: "Bruno Alves" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 3);
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:40'").get().captador_id, augusto, "Augusto = Augusto Cabral");
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:41'").get().captador_id, null, "dois nomes do arquivo para o mesmo Bruno: fica para a gestão");
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:42'").get().captador_id, null);
});
await caso("8c. Imóvel preso a uma conta removida passa para a conta nova da mesma pessoa e ela edita", async () => {
  const velho = novo("Carlos Mota", "carlos-velho@t.com", "corretor");
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "50", status: "2", produtor: "CARLOS MOTA" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 1);
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:50'").get().captador_id, velho);
  db.prepare("UPDATE users SET status='removido' WHERE id=?").run(velho);
  const nova = novo("Carlos Mota", "carlos@t.com", "corretor");
  await get(G, "/produtos/captadores/sem-conta");
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:50'").get().captador_id, nova, "saiu da conta removida e ligou na conta ativa");
});
await caso("8d. Duas contas com o mesmo nome: remover a duplicada pela Equipe passa os imóveis para a que ficou, e ela edita", async () => {
  const a1 = novo("Augusto Cabral", "aug1@t.com", "corretor"), a2 = novo("Augusto Cabral", "aug2@t.com", "corretor");
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "60", status: "2", produtor: "Augusto Cabral" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 1);
  { const c = db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:60'").get().captador_id; assert.equal(c, null, "dois iguais: na dúvida, não liga (ligou em " + db.prepare("SELECT name,email FROM users WHERE id=?").get(c)?.email + ")"); }
  const rm = await fetch(`${BASE}/auth/users/${a1}/remover`, { method: "POST", headers: { authorization: "Bearer " + G, "content-type": "application/json" }, body: JSON.stringify({ destino_leads: a2 }) });
  assert.equal(rm.status, 200);
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:60'").get().captador_id, a2, "ficou com a conta que sobrou");
});
await caso("8e. Só o primeiro nome bate (Augusto Caliari na equipe, Augusto Cabral no arquivo): liga quando é a única pessoa dos dois lados", async () => {
  db.prepare("UPDATE users SET status='removido' WHERE name LIKE 'Augusto%'").run();
  const caliari = novo("Augusto Caliari", "caliari@t.com", "corretor");
  novo("Rafael Souza", "raf@t.com", "corretor"); novo("Rafael Lima", "raf2@t.com", "corretor");
  const x = `<?xml version="1.0" encoding="UTF-8"?><properties>${imovel({ id: "70", status: "2", produtor: "Augusto Cabral" })}${imovel({ id: "71", status: "2", produtor: "Rafael Dias" })}</properties>`;
  r = await enviar(G, x, false); assert.equal(r.body.criados, 2);
  await get(G, "/produtos/captadores/sem-conta");
  const id = db.prepare("SELECT id, captador_id FROM produtos WHERE importado_de='tokko:70'").get();
  assert.equal(id.captador_id, caliari, "Augusto Cabral -> Augusto Caliari");
  assert.equal(db.prepare("SELECT captador_id FROM produtos WHERE importado_de='tokko:71'").get().captador_id, null, "dois Rafaéis na equipe: não liga");
});
await caso("9. O código do imóvel é o que veio no arquivo (reference_code), no site e na busca por código", async () => {
  await fetch(`${BASE}/site`, { method: "PATCH", headers: { authorization: "Bearer " + G, "content-type": "application/json" }, body: JSON.stringify({ ligado: true, whatsapp: "(27) 99999-0000", slug: "imob-t" }) });
  const html = await (await fetch(`${BASE}/imoveis/imob-t?busca=1&codigo=ap30`)).text();
  assert.ok(html.includes("Apto 30") && !html.includes("Apto 1 "), "a busca pelo código do arquivo acha só esse imóvel");
  const id = db.prepare("SELECT id FROM produtos WHERE importado_de='tokko:30'").get().id;
  const pg = await (await fetch(`${BASE}/imoveis/imob-t/${id}/x`, { redirect: "follow" })).text();
  assert.ok(pg.includes("AP30"), "a página do imóvel mostra o código do arquivo");
});
console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — importar do Tokko.");
process.exit(falhas ? 1 : 0);
