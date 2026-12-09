/* CETROLAB — a ferramenta de sites (12/10/2026).

   O que este teste prova, com o servidor inteiro de pé e o HTML lido como o
   visitante lê:
     1. o Clássico é de todo mundo; o modelo Bairros pede a ferramenta;
     2. sem plano cadastrado pelo master, a ferramenta não se vende;
     3. o master cadastra o preço (um só ativo para clientes) e libera a conta;
     4. o site no modelo Bairros: os bairros do catálogo com o menor preço,
        e a mesma lista branca do imóvel (nada interno vaza);
     5. a prévia mostra outro modelo sem trocar o site no ar, e não entra no Google;
     6. sem a ferramenta, o site não cai: volta ao Clássico sozinho;
     7. os planos de quem não é cliente saem em /publico/cetrolab/planos.

   Rodar:  npm run teste:cetrolab
*/
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DB = path.join(os.tmpdir(), "concrm-teste-cetrolab.db");
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
process.env.DB_PATH = DB;

const PORTA = 4761;
const servidor = spawn(process.execPath, [path.join(aqui, "..", "src", "server.js")], {
  env: { ...process.env, DB_PATH: DB, PORT: String(PORTA), JWT_SECRET: "teste", ADM_CODE: "CETRO-1", APP_URL: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let saida = "";
servidor.stdout.on("data", (d) => (saida += d));
servidor.stderr.on("data", (d) => (saida += d));
const url = (p) => `http://127.0.0.1:${PORTA}${p}`;
let n = 0;
const caso = (t) => console.log(`\n${++n}. ${t}`);

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(url("/health"))).ok) break; } catch (e) {}
    await new Promise((x) => setTimeout(x, 250));
  }
  const { default: db } = await import("../src/db.js");
  const { randomUUID } = await import("crypto");
  const bcrypt = (await import("bcryptjs")).default;
  const senha = bcrypt.hashSync("123456", 8);
  const org = db.prepare("SELECT id FROM orgs LIMIT 1").get().id;
  db.prepare("UPDATE orgs SET name = ? WHERE id = ?").run("Rota Imóveis", org);
  const usuario = (email, role, master = 0) => {
    const id = "u_" + randomUUID();
    db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status,master) VALUES (?,?,?,?,?,?,1,?,'ativo',?)`)
      .run(id, org, email.split("@")[0], email, senha, role, Date.now(), master);
    return id;
  };
  usuario("gestor@cetro.com", "adm");
  usuario("master@cetro.com", "adm", 1);
  const como = async (email) => {
    const t = (await (await fetch(url("/auth/login"), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "123456" }) })).json()).token;
    const h = { Authorization: `Bearer ${t}`, "Content-Type": "application/json" };
    return {
      get: async (p) => { const r = await fetch(url(p), { headers: h }); return { status: r.status, body: await r.json().catch(() => ({})) }; },
      send: async (m, p, b) => { const r = await fetch(url(p), { method: m, headers: h, body: JSON.stringify(b || {}) }); return { status: r.status, body: await r.json().catch(() => ({})) }; },
    };
  };
  const gestor = await como("gestor@cetro.com");
  const master = await como("master@cetro.com");
  const pagina = async (p) => { const r = await fetch(url(p)); return { status: r.status, html: await r.text() }; };
  const imovel = (dados) => {
    const id = "p_" + randomUUID();
    db.prepare(`INSERT INTO produtos (id,org_id,tipo,finalidade,titulo,cidade,bairro,valor,quartos,construtor,comissao_pct,observacoes,status,created_by,created_at)
      VALUES (@id,@org,'casa',@finalidade,@titulo,'Petrolina',@bairro,@valor,2,'Construtora Segredo',6,'dono aceita 10% abaixo','ativo','x',@agora)`)
      .run({ id, org, agora: Date.now(), finalidade: "venda", ...dados });
    return id;
  };
  imovel({ titulo: "Apartamento na Orla", bairro: "Orla", valor: 320000 });
  imovel({ titulo: "Cobertura na Orla", bairro: "Orla", valor: 590000 });
  imovel({ titulo: "Studio na Orla", bairro: "Orla", valor: 1800, finalidade: "aluguel" });
  const casaCentro = imovel({ titulo: "Casa no Centro", bairro: "Centro", valor: 410000 });
  await gestor.send("PATCH", "/site", { ligado: true, whatsapp: "(87) 99999-0000" });

  caso("Os dois modelos aparecem; o Clássico está no ar e o Bairros pede o Cetrolab");
  let s = (await gestor.get("/site")).body;
  assert.equal(s.modelo_no_ar, "classico");
  // Bairros primeiro (pedido do Ali), os premium juntos, o Clássico por último.
  assert.deepEqual(s.modelos.map(m => [m.id, m.disponivel]),
    [["classico", true], ["prime", false], ["bairros", false], ["institucional", false], ["editorial", false], ["lancamento", false]]);
  assert.equal(s.cetrolab.ativo, false);
  assert.equal(s.cetrolab_plano, null);

  caso("Escolher o Bairros sem a ferramenta é recusado, com o motivo");
  let r = await gestor.send("POST", "/site/modelo", { modelo: "bairros" });
  console.log(`   ${r.status} · ${r.body.error}`);
  assert.equal(r.status, 402);
  assert.match(r.body.error, /Cetrolab/);

  caso("Sem plano cadastrado, a ferramenta não se vende");
  r = await gestor.send("POST", "/assinatura/recursos/cetrolab", {});
  console.log(`   ${r.status} · ${r.body.error}`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /não está à venda/);

  caso("Planos: só o master cadastra, e o preço para clientes é um só ativo");
  assert.equal((await gestor.send("POST", "/orgs/cetrolab/planos", { nome: "X", valor_mensal: 10, para: "conhub" })).status, 403);
  r = await master.send("POST", "/orgs/cetrolab/planos", { nome: "Cetrolab", valor_mensal: "79,90", para: "conhub" });
  assert.equal(r.status, 200);
  assert.equal(r.body.valor_mensal, 79.9);
  r = await master.send("POST", "/orgs/cetrolab/planos", { nome: "Outro", valor_mensal: 99, para: "conhub" });
  assert.equal(r.status, 409, "dois preços ativos para clientes seriam uma escolha que ninguém faz");
  r = await master.send("POST", "/orgs/cetrolab/planos", { nome: "Só o site", valor_mensal: 129, para: "fora", resumo: "Site com domínio" });
  assert.equal(r.status, 200);
  assert.equal((await master.send("POST", "/orgs/cetrolab/planos", { nome: "Sem valor", para: "fora" })).status, 400);
  s = (await gestor.get("/site")).body;
  assert.equal(s.cetrolab_plano.valor_mensal, 79.9);
  assert.equal(s.cetrolab.preco_avulso, 79.9);

  caso("Os planos de quem não é cliente saem na rota pública (sem os de clientes)");
  r = await fetch(url("/publico/cetrolab/planos")).then(x => x.json());
  assert.deepEqual(r.planos.map(p => [p.nome, p.valor_mensal]), [["Só o site", 129]]);

  caso("Prévia: o Bairros aparece sem trocar o site, com a faixa e sem entrar no Google");
  let p = await pagina("/imoveis/rota-imoveis?previa=bairros");
  assert.equal(p.status, 200);
  assert.match(p.html, /PRÉVIA DO MODELO/);
  assert.match(p.html, /noindex/);
  assert.match(p.html, /EXPLORE POR BAIRRO/);
  p = await pagina("/imoveis/rota-imoveis");
  assert.doesNotMatch(p.html, /EXPLORE POR BAIRRO/, "o site no ar continua no Clássico");

  caso("O master libera o Cetrolab; o gestor escolhe o Bairros e ele vai ao ar");
  assert.equal((await master.send("POST", `/orgs/${org}/recursos/cetrolab`, { estado: "liberado" })).status, 200);
  r = await gestor.send("POST", "/site/modelo", { modelo: "bairros" });
  assert.equal(r.status, 200);
  assert.equal(r.body.modelo_no_ar, "bairros");
  p = await pagina("/imoveis/rota-imoveis");
  assert.match(p.html, /EXPLORE POR BAIRRO/);
  assert.doesNotMatch(p.html, /PRÉVIA DO MODELO/);
  assert.match(p.html, /Site por Cetrolab/);

  caso("Os bairros vêm do catálogo, com quantos e o menor preço de cada um");
  assert.match(p.html, /Orla<b>3<\/b>/);
  assert.match(p.html, /Centro<b>1<\/b>/);
  p = await pagina("/imoveis/rota-imoveis?bairro=Orla");
  assert.match(p.html, /R\$\s?320\.000/, "compra desde: o menor preço de venda da Orla");
  assert.match(p.html, /R\$\s?1\.800/, "aluguel desde");
  assert.doesNotMatch(p.html, /Casa no Centro/, "o bairro escolhido filtra a lista");

  caso("A página do imóvel no Bairros não vaza nada interno");
  p = await pagina(`/imoveis/rota-imoveis/${casaCentro}/casa-no-centro`);
  assert.equal(p.status, 200);
  assert.match(p.html, /Casa no Centro/);
  assert.match(p.html, /wa\.me\/5587999990000/);
  for (const proibido of ["Construtora Segredo", "dono aceita", "comissao", "captador"])
    assert.ok(!p.html.includes(proibido), `"${proibido}" não pode aparecer no site`);

  caso("Título com HTML sai escapado no modelo Bairros");
  imovel({ titulo: "<script>alert(1)</script>", bairro: "Orla", valor: 100000 });
  p = await pagina("/imoveis/rota-imoveis?bairro=Orla");
  assert.ok(!p.html.includes("<script>alert(1)"), "título não pode virar código na página");

  caso("Sem a ferramenta, o site NÃO cai: volta ao Clássico, e a escolha fica guardada");
  assert.equal((await master.send("POST", `/orgs/${org}/recursos/cetrolab`, { estado: "retirado" })).status, 200);
  p = await pagina("/imoveis/rota-imoveis");
  assert.equal(p.status, 200);
  assert.doesNotMatch(p.html, /EXPLORE POR BAIRRO/);
  s = (await gestor.get("/site")).body;
  assert.equal(s.modelo, "bairros");
  assert.equal(s.modelo_no_ar, "classico");
  await master.send("POST", `/orgs/${org}/recursos/cetrolab`, { estado: null });

  caso("Editorial e Lançamento: a prévia usa os imóveis da própria conta, e nada interno vaza");
  for (const [id, marca] of [["editorial", "Índice"], ["lancamento", "Escolha o seu."]]) {
    p = await pagina(`/imoveis/rota-imoveis?previa=${id}`);
    assert.equal(p.status, 200, id);
    assert.match(p.html, /PRÉVIA DO MODELO/);
    assert.ok(p.html.includes(marca), `${id}: a capa do modelo`);
    assert.match(p.html, /Apartamento na Orla|Cobertura na Orla|Casa no Centro/, `${id}: os imóveis da própria conta`);
    for (const proibido of ["Construtora Segredo", "dono aceita"]) assert.ok(!p.html.includes(proibido), `${id}: "${proibido}" vazou`);
    const im = await pagina(`/imoveis/rota-imoveis/${casaCentro}/casa-no-centro?previa=${id}`);
    assert.equal(im.status, 200);
    assert.match(im.html, /PRÉVIA DO MODELO/);
    assert.match(im.html, /--fundo:#0A0B0D/, `${id}: a página do imóvel no tema escuro`);
  }
  // Um plano libera os três: com a ferramenta, qualquer premium vai ao ar.
  await master.send("POST", `/orgs/${org}/recursos/cetrolab`, { estado: "liberado" });
  for (const id of ["editorial", "lancamento", "bairros"]) {
    r = await gestor.send("POST", "/site/modelo", { modelo: id });
    assert.equal(r.status, 200, id); assert.equal(r.body.modelo_no_ar, id);
  }
  await master.send("POST", `/orgs/${org}/recursos/cetrolab`, { estado: null });

  caso("Voltar ao Clássico é sempre permitido");
  r = await gestor.send("POST", "/site/modelo", { modelo: "classico" });
  assert.equal(r.status, 200);
  assert.equal(r.body.modelo, "classico");
  assert.equal((await gestor.send("POST", "/site/modelo", { modelo: "inexistente" })).status, 400);

  caso("Prévia com imóveis de exemplo: abre sem login, noindex, sem WhatsApp de verdade");
  let pv = await pagina("/cetrolab/previa/chiabai");
  assert.equal(pv.status, 200);
  assert.ok(pv.html.includes('name="robots" content="noindex"'), "prévia nunca vai ao Google");
  assert.ok(pv.html.includes("PRÉVIA DO MODELO PRIME"), "a faixa diz que é prévia");
  assert.ok(!pv.html.includes("wa.me/"), "nenhum link manda mensagem de verdade");
  const idPv = (pv.html.match(/\/cetrolab\/previa\/chiabai\/(demo\d+)\//) || [])[1];
  assert.ok(idPv, "os cartões levam à página do imóvel da prévia");
  pv = await pagina(`/cetrolab/previa/chiabai/${idPv}/x`);
  assert.equal(pv.status, 200);
  // Um botão de contato só (02/12/2026): os três pedidos levavam ao mesmo WhatsApp.
  assert.ok(pv.html.includes("Tenho interesse neste imóvel"));
  assert.ok(!pv.html.includes("Quero visitar") && !pv.html.includes("Fazer uma proposta"));
  assert.equal((await pagina("/cetrolab/previa/chiabai?busca=1&bairro=Santa%20Paula%20I")).status, 200);
  assert.equal((await pagina("/cetrolab/previa/nao-existe")).status, 404);

  caso("Prime (site da Chiabai): atalhos com sub-opções, filtros novos, ordenar, favoritos e tipos no menu");
  const pl = imovel({ titulo: "Residencial Em Obras", bairro: "Centro", valor: 450000 });
  db.prepare("UPDATE produtos SET estagio = 'construcao', categoria = 'apartamento' WHERE id = ?").run(pl);
  const mar = imovel({ titulo: "Frente Mar Azul", bairro: "Orla", valor: 1700000 });
  db.prepare(`UPDATE produtos SET caracteristicas = '["vista_mar"]' WHERE id = ?`).run(mar);
  const sup = imovel({ titulo: "Mansão do Lago", bairro: "Lago", valor: 3500000 });
  let pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.equal(pr.status, 200);
  assert.ok(pr.html.includes("Imóveis na planta?") && pr.html.includes("Vista para o mar?") && pr.html.includes("Alto padrão?"), "os atalhos do site da Chiabai");
  assert.ok(pr.html.includes("padrao=alto") && pr.html.includes("padrao=super"), "alto padrão com as duas faixas");
  assert.ok(pr.html.includes("Mais filtros"), "quartos e valor ficam em Mais filtros");
  assert.ok(pr.html.includes("tipo=apartamento"), "o menu lista os tipos do catálogo");
  { const sel = pr.html.match(/name="tipo">([\s\S]*?)<\/select>/)[1];
    const nomes = [...sel.matchAll(/>([^<]+)<\/option>/g)].map(m => m[1]).slice(1);
    assert.deepEqual(nomes, ["Apartamento", "Casa", "Casa em condomínio", "Cobertura", "Loja", "Sala", "Studio", "Empreendimentos", "Loteamento", "Terreno", "Comercial", "Rural"], "o filtro de tipo é a lista fixa pedida"); }
  db.prepare("UPDATE produtos SET categoria = 'cobertura' WHERE id = ?").run(mar);
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&tipo=cobertura");
  assert.ok(pr.html.includes("Frente Mar Azul") && !pr.html.includes("Mansão do Lago"), "filtrar por Cobertura");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(pr.html.includes('data-id="') && pr.html.includes("fav-link"), "coração nos cartões e o link dos favoritos");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&padrao=alto");
  assert.ok(pr.html.includes("Frente Mar Azul") && !pr.html.includes("Mansão do Lago") && !pr.html.includes("Apartamento na Orla"), "alto padrão: de 1,5 mi a 3 mi");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&padrao=super");
  assert.ok(pr.html.includes("Mansão do Lago") && !pr.html.includes("Frente Mar Azul"), "super alto padrão: a partir de 3 mi");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&vista=mar");
  assert.ok(pr.html.includes("Frente Mar Azul") && !pr.html.includes("Mansão do Lago"));
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&planta=1");
  assert.ok(pr.html.includes("Residencial Em Obras") && !pr.html.includes("Mansão do Lago"));
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&busca=1&finalidade=venda&ordem=menor");
  assert.ok(pr.html.indexOf("Apartamento na Orla") < pr.html.indexOf("Mansão do Lago"), "menor preço primeiro");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&busca=1&finalidade=venda&ordem=maior");
  assert.ok(pr.html.indexOf("Mansão do Lago") < pr.html.indexOf("Apartamento na Orla"), "maior preço primeiro");
  pr = await pagina(`/imoveis/rota-imoveis?previa=prime&favoritos=${sup}`);
  assert.ok(pr.html.includes("Meus favoritos") && pr.html.includes("Mansão do Lago") && !pr.html.includes("Frente Mar Azul"), "favoritos: só os ids marcados");
  pr = await pagina(`/imoveis/rota-imoveis?previa=prime&favoritos=x' OR 1=1--`);
  assert.equal(pr.status, 200);
  assert.ok(pr.html.includes("Nenhum favorito ainda"), "id fora do formato é ignorado");

  caso("Prime: CRECI, endereço e telefones no rodapé; Trabalhe conosco e a política de privacidade");
  r = await gestor.send("PATCH", "/site/conteudo", { creci: "9269-J", endereco: "Av. João Mendes, 1528\nVila Velha/ES", telefones: ["(27) 99788-1687"], privacidade: "A {imobiliaria} cuida dos seus dados." });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.telefones, ["27997881687"]);
  assert.equal((await gestor.send("PATCH", "/site/conteudo", { telefones: ["123"] })).status, 400, "telefone sem DDD é recusado");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(pr.html.includes("CRECI 9269-J") && pr.html.includes("Av. João Mendes, 1528") && pr.html.includes("(27) 99788-1687"), "rodapé com os dados da empresa");
  assert.ok(pr.html.includes("Trabalhe conosco") && pr.html.includes("pagina=privacidade"), "Institucional com Trabalhe conosco e a política");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime&pagina=privacidade");
  assert.ok(pr.html.includes("A Rota Imóveis cuida dos seus dados."), "a política com o nome da imobiliária");
  await gestor.send("PATCH", "/site/conteudo", { privacidade: "" });
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(!pr.html.includes("pagina=privacidade"), "sem texto, sem link da política");

  caso("Tamanho da logo no site: vale em todo modelo, recusa tamanho fora da lista");
  assert.ok(!pr.html.includes(".marca img{zoom"), "padrão não mexe em nada");
  assert.equal((await gestor.send("PATCH", "/site", { logo_tamanho: 333 })).status, 400);
  r = await gestor.send("PATCH", "/site", { logo_tamanho: 200 });
  assert.equal(r.status, 200); assert.equal(r.body.logo_tamanho, 200);
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(pr.html.includes(".marca img{zoom:2}") && pr.html.includes("height:65px"), "logo maior no Prime, limitada no celular");
  pr = await pagina("/imoveis/rota-imoveis");
  assert.ok(pr.html.includes(".marca img{zoom:2}"), "e no modelo no ar");
  await gestor.send("PATCH", "/site", { logo_tamanho: 100 });
  pr = await pagina("/imoveis/rota-imoveis");
  assert.ok(!pr.html.includes(".marca img{zoom"), "voltar ao padrão tira o ajuste");

  caso("Foto de fundo da capa do Prime: entra no lugar da foto do imóvel e sai");
  { const { default: sharp } = await import("sharp");
    const jpg = (await sharp({ create: { width: 3000, height: 1600, channels: 3, background: "#3a6" } }).jpeg().toBuffer()).toString("base64");
    assert.equal((await gestor.send("POST", "/site/capa", { mime: "application/pdf", base64: jpg })).status, 400);
    r = await gestor.send("POST", "/site/capa", { mime: "image/jpeg", base64: jpg });
    assert.equal(r.status, 200); assert.ok(r.body.capa_url, "a foto fica guardada");
    pr = await pagina("/imoveis/rota-imoveis?previa=prime");
    assert.ok(pr.html.includes(`<img src="${r.body.capa_url}" alt="" fetchpriority="high"`), "a capa usa a foto escolhida");
    r = await gestor.send("DELETE", "/site/capa");
    assert.equal(r.body.capa_url, null); }
  caso("Imagens dos atalhos do Prime: a arte entra no lugar da foto, sem texto por cima, e sai");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  assert.equal((await gestor.send("POST", "/site/conteudo/atalho/xyz", { mime: "image/png", base64: png })).status, 404);
  assert.equal((await gestor.send("POST", "/site/conteudo/atalho/mar", { mime: "text/html", base64: png })).status, 400);
  r = await gestor.send("POST", "/site/conteudo/atalho/mar", { mime: "image/png", base64: png });
  assert.equal(r.status, 200); assert.ok(r.body.atalhos.mar, "a arte fica guardada");
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(pr.html.includes('class="atalho com-arte"') && pr.html.includes(r.body.atalhos.mar), "o atalho usa a arte");
  r = await gestor.send("DELETE", "/site/conteudo/atalho/mar");
  assert.ok(!r.body.atalhos.mar);
  pr = await pagina("/imoveis/rota-imoveis?previa=prime");
  assert.ok(!pr.html.includes('class="atalho com-arte"'), "tirar volta para a foto do catálogo");

  console.log("\nTudo certo ✅");
} catch (e) {
  console.error("\nFALHOU:", e.message);
  console.error(saida.split("\n").slice(-25).join("\n"));
  process.exitCode = 1;
} finally {
  servidor.kill();
}
