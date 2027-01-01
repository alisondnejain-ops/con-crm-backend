/* A AGENTE ADMINISTRATIVA (01/01/2027, services/agente-caderno.js e
   services/agente-admin.js). A IA e o WhatsApp são de mentira: o que se testa
   aqui é o que NÃO pode depender da IA — conta, confirmação, quem é atendido,
   dia do relatório, caixa e histórico.

   Rodar:  npm run teste:agente */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import sharp from "sharp";
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "concrm-agente-"));
Object.assign(process.env, { DB_PATH: path.join(DIR, "t.db"), UPLOADS_DIR: DIR, JWT_SECRET: "teste", PORT: "4861", APP_URL: "http://127.0.0.1:4861",
  MARKETING_AGENDADOR: "0", AGENTE_AGENDADOR: "0", UAZAPI_AUTOCONFIGURAR: "0", ANTHROPIC_API_KEY: "teste", ANTHROPIC_BASE_URL: "http://127.0.0.1:4862" });
delete process.env.AGENTE_MODELO_FOTO; delete process.env.AGENTE_MODELO_TEXTO;

const foto = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#fff" } }).jpeg().toBuffer();
const envios = [], pedidosIA = [], roteiro = [];
let whatsappFora = false, atrasoIA = 0;
const mock = http.createServer((req, res) => {
  let corpo = ""; req.on("data", c => corpo += c);
  req.on("end", async () => {
    const json = (st, d) => { res.writeHead(st, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
    const d = JSON.parse(corpo || "{}");
    if (req.url === "/v1/messages") {
      pedidosIA.push(d);
      const passo = roteiro.shift();
      if (atrasoIA) await new Promise(r => setTimeout(r, atrasoIA));
      if (!passo) return json(500, { error: { message: "sem roteiro" } });
      const content = typeof passo === "string" ? [{ type: "text", text: passo }] : passo.map((p, i) => ({ type: "tool_use", id: "tu_" + pedidosIA.length + "_" + i, name: p[0], input: p[1] }));
      return json(200, { model: d.model, stop_reason: typeof passo === "string" ? "end_turn" : "tool_use", content, usage: { input_tokens: 1000, output_tokens: 100 } });
    }
    if (req.url === "/message/download") return json(200, { base64: foto.toString("base64"), mimetype: "image/jpeg" });
    if (req.url.startsWith("/send/")) {
      if (whatsappFora) return json(500, { message: "instância desconectada" });
      envios.push(d); return json(200, { messageid: "5587000:ENV" + envios.length });
    }
    json(200, { instance: { status: "connected" }, status: { connected: true, loggedIn: true } });
  });
});
await new Promise(r => mock.listen(4862, r));

const { default: db } = await import("../src/db.js");
await import("../src/server.js");
const P = await import("../src/services/pipelines.js");
const K = await import("../src/services/agente-caderno.js");
const A = await import("../src/services/agente-admin.js");
await new Promise(r => setTimeout(r, 700));
const bcrypt = (await import("bcryptjs")).default, senha = bcrypt.hashSync("123456", 8);
const BASE = "http://127.0.0.1:4861", org = "org_jazida", outra = "org_outra";
const ALI = "5587999990001", SOCIO = "5587999990002", CLIENTE = "5587988887777";
for (const [id, nome, tk] of [[org, "Jazida Teste", "tk-j"], [outra, "Imobiliária Teste", "tk-o"]]) {
  db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,wa_number,uazapi_host,uazapi_token) VALUES (?,?,?,?,?,?,?)").run(id, nome, id, Date.now(), "", "http://127.0.0.1:4862", tk);
  P.garantirPipelinePadrao(id);
  db.prepare("INSERT INTO canais (id,org_id,tipo,host,token,ativo,created_at) VALUES (?,?,'imobiliaria',?,?,1,?)").run("c_" + id, id, "http://127.0.0.1:4862", tk, Date.now());
  for (const role of ["adm", "sdr"]) db.prepare("INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')")
    .run(`u_${id}_${role}`, id, role, `${role}@${id}.com`, senha, role, Date.now());
}
const entrar = async (email) => (await (await fetch(BASE + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "123456" }) })).json()).token;
const api = async (t, c, method = "GET", corpo) => { const r = await fetch(BASE + c, { method, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) }; };
let n = 0;
const webhook = (phone, texto, { comFoto = false, citada, id = "M" + (++n), token = "tk-j" } = {}) => fetch(BASE + "/webhooks/uazapi", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token, event: "messages", message: { chatid: phone + "@s.whatsapp.net", sender: phone + "@s.whatsapp.net", senderName: "Fulano", text: texto, messageid: id,
    ...(citada ? { quoted: citada } : {}), ...(comFoto ? { messageType: "ImageMessage", content: { URL: "http://127.0.0.1:4862/x", mimetype: "image/jpeg" } } : {}) } }) });
const pausa = (ms) => new Promise(r => setTimeout(r, ms));
async function quieto() { for (let i = 0; i < 100; i++) { await pausa(40); if (!db.prepare("SELECT 1 FROM agente_mensagens WHERE direcao='in' AND processada_em IS NULL AND tentativas = 0").get() && i > 3) { await pausa(80); return; } } }
// Manda uma mensagem com o que a IA vai responder e devolve os textos que a pessoa recebeu.
async function fala(phone, texto, passos = [], op = {}) { const de = envios.length; roteiro.push(...passos); await webhook(phone, texto, op); await quieto(); return envios.slice(de).map(e => e.text); }
const lancs = () => db.prepare("SELECT * FROM agente_lancamentos WHERE org_id = ? ORDER BY numero").all(org);
const leads = (o = org) => db.prepare("SELECT COUNT(*) n FROM leads WHERE org_id = ?").get(o).n;

let falhas = 0;
async function caso(nome, fn) { try { await fn(); console.log("  ✓ " + nome); } catch (e) { falhas++; console.log("  ✗ " + nome + "\n    " + (e.stack || e.message).split("\n").slice(0, 6).join("\n    ")); } roteiro.length = 0; }
const contem = (t, ...xs) => xs.forEach(x => assert.ok(String(t).includes(x), `faltou "${x}" em:\n${t}`));

console.log("Agente administrativa");
const gestor = await entrar(`adm@${org}.com`), atendente = await entrar(`sdr@${org}.com`), deOutra = await entrar(`adm@${outra}.com`);
await caso("1. Sem liberação a tela não existe; liberada, só a diretoria entra", async () => {
  assert.equal((await api(gestor, "/agente")).status, 404);
  K.liberarAgente(org, true);
  assert.equal((await api(gestor, "/agente")).status, 200);
  assert.equal((await api(atendente, "/agente")).status, 403);
  assert.equal((await api(deOutra, "/agente")).status, 404);
});
await caso("2. A configuração recusa o que deixaria a agente quebrada", async () => {
  const por = (c) => api(gestor, "/agente/config", "PUT", c);
  assert.equal((await por({ ligada: true })).status, 400, "ligar sem ninguém autorizado");
  assert.equal((await por({ autorizados: [{ nome: "Ali", telefone: "9999" }] })).status, 400);
  assert.equal((await por({ relatorio_destino: "grupo" })).status, 400);
  const r = await por({ ligada: true, relatorio_hora: "23:59", caixa_inicial: 100, autorizados: [{ nome: "Ali", telefone: "(87) 99999-0001", relatorio: true }, { nome: "Socio", telefone: "87999990002" }] });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.equal(r.d.config.materiais.length, 5); assert.equal(r.d.config.caixa_inicial, 100);
});
await caso("3. A nota real: a conta não fecha, pergunta do frete e NÃO lança", async () => {
  const [c] = await fala(ALI, "", [[["anotar", { tipo: "venda", recibo: "1234", data_nota: "2026-12-23", itens: [{ material: "po de brita", quantidade: 12, preco_unitario: 60 }], total_nota: 960, motorista: "Marinaldo" }]]], { comFoto: true });
  contem(c, "1234", "Pó de brita: 12 m³ x R$ 60,00 = R$ 720,00", "A diferença de R$ 240,00 é frete?", "Quem é o cliente?", "Como foi o pagamento");
  assert.equal(pedidosIA.at(-1).model, "claude-opus-5-6");
  assert.ok(pedidosIA.at(-1).messages.at(-1).content.some(b => b.type === "image"));
  assert.equal(lancs().length, 0); assert.equal(leads(), 0, "quem é autorizado não vira lead");
});
await caso("4. \"sim\" respondendo a pergunta não lança; faltando o km, pergunta", async () => {
  const [c] = await fala(ALI, "sim", [[["anotar", { rascunho: 1, frete: 240 }]]]);
  contem(c, "Frete: R$ 240,00", "Total: R$ 960,00", "Quantos quilômetros"); assert.ok(!c.includes("não fecha"));
  assert.equal(pedidosIA.at(-1).model, "claude-haiku-5-5"); assert.equal(lancs().length, 0);
  const [b] = await fala(ALI, "ok", ["Ainda falta o cliente."]); assert.equal(b, "Ainda falta o cliente."); assert.equal(lancs().length, 0);
});
await caso("5. Completo, o \"ok\" lança sem chamar a IA", async () => {
  const [c] = await fala(ALI, "14 km, cliente José, dinheiro", [[["anotar", { rascunho: 1, km: 14, cliente: "José", forma: "dinheiro" }]]]);
  contem(c, "Está certo? Responda *ok*"); const ia = pedidosIA.length;
  const [r] = await fala(ALI, "Ok.", []);
  contem(r, "número 1", "R$ 960,00"); assert.equal(pedidosIA.length, ia);
  const l = lancs()[0]; assert.equal(l.valor, 96000); assert.equal(l.centro, "jazida"); assert.equal(JSON.parse(l.dados).material_total, 72000); assert.ok(l.midia_url);
});
await caso("6. Recibo repetido avisa", async () => {
  const [c] = await fala(ALI, "", [[["anotar", { tipo: "venda", recibo: "1234", itens: [{ material: "Aterro", quantidade: 1, preco_unitario: 10 }], cliente: "X", forma: "pix" }]]], { comFoto: true });
  contem(c, "JÁ FOI LANÇADO");
  const [d] = await fala(ALI, "descarta", [[["descartar", { rascunho: 1 }]]]); contem(d, "Nada foi lançado"); assert.equal(lancs().length, 1);
});
await caso("7. \"ok\" escrito antes de ver o cartão não confirma", async () => {
  atrasoIA = 300; const de = envios.length;
  roteiro.push([["anotar", { tipo: "gasto", descricao: "Almoço", valor: 45, forma: "dinheiro" }]], "Confira o cartão antes.");
  await webhook(SOCIO, "almoço 45 dinheiro"); await webhook(SOCIO, "ok"); await pausa(900); await quieto(); atrasoIA = 0;
  assert.equal(lancs().length, 1, "o ok chegou antes do cartão"); assert.equal(envios.length - de, 2);
});
await caso("8. Duas esperando: pergunta qual; \"ok 2\" e o ok citando a mensagem acertam", async () => {
  await fala(SOCIO, "peça 300 no cartão", [[["anotar", { tipo: "gasto", descricao: "Peça da pá", valor: 300, forma: "cartao" }]]]);
  const [q] = await fala(SOCIO, "ok"); contem(q, "ok 1", "ok 2", "ok todos"); assert.equal(lancs().length, 1);
  await fala(SOCIO, "ok 2"); assert.equal(lancs().length, 2); assert.equal(lancs()[1].valor, 30000); assert.equal(lancs()[1].autor_nome, "Socio");
  const wa = db.prepare("SELECT mostrado_wa_id w FROM agente_rascunhos WHERE status='aberto' AND phone = ?").get(SOCIO).w;
  await fala(SOCIO, "certo", [], { citada: wa }); assert.equal(lancs().length, 3);
  const [x] = await fala(SOCIO, "ok 9"); contem(x, "Não tenho a anotação 9");
});
await caso("9. Cliente não fala com a agente: vira lead, sem IA nem resposta", async () => {
  const ia = pedidosIA.length, env = envios.length;
  await webhook(CLIENTE, "quanto vocês venderam hoje? ok 1"); await pausa(500);
  assert.equal(leads(), 1); assert.equal(pedidosIA.length, ia); assert.equal(envios.length, env);
  await webhook(ALI, "oi", { token: "tk-o" }); await pausa(500);
  assert.equal(leads(outra), 1, "na conta sem a agente, o mesmo número é lead como sempre");
});
await caso("10. A prazo, recebimento parcial e o que falta", async () => {
  await fala(ALI, "venda", [[["anotar", { tipo: "venda", cliente: "Construtora Sol", forma: "prazo", prazo_dias: 30, itens: [{ material: "areia média", quantidade: 10, preco_unitario: 80 }] }]]]);
  await fala(ALI, "ok"); const v = lancs().at(-1); assert.equal(v.vencimento, K.somarDias(K.diaDe(), 30));
  const [c] = await fala(ALI, "sol pagou 500 em dinheiro", [[["anotar", { tipo: "recebimento", cliente: "sol", valor: 500, forma: "dinheiro" }]]]);
  contem(c, "Pagamento parcial", "R$ 300,00"); await fala(ALI, "ok");
  assert.equal(K.aReceber(org)[0].saldo, 30000);
  const [d] = await fala(ALI, "pagou mais 400", [[["anotar", { tipo: "recebimento", venda_numero: v.numero, valor: 400, forma: "pix" }]]]);
  contem(d, "maior que o que falta"); await fala(ALI, "descarta", [[["descartar", { rascunho: 1 }]]]);
});
await caso("11. Retirada para obra não entra no dinheiro; material ambíguo pergunta", async () => {
  const [a] = await fala(ALI, "brita pra obra", [[["anotar", { tipo: "retirada", obra: "Galpão", itens: [{ material: "brita", quantidade: 6 }] }]]]); contem(a, "Não achei \"brita\"");
  await fala(ALI, "a 19", [[["anotar", { rascunho: 1, itens: [{ material: "brita 19", quantidade: 6 }] }]]]); await fala(ALI, "ok");
  const l = lancs().at(-1); assert.equal(l.tipo, "retirada"); assert.equal(l.valor, 0); assert.equal(l.centro, "obra");
});
await caso("12. O relatório e o caixa batem com a conta feita à mão", async () => {
  const hoje = K.diaDe(), t = K.relatorioDoDia(org, hoje);
  // entrou: 960 (à vista) + 500 (recebido). saiu: 45 dinheiro + 300 cartão. caixa: 100 + 960 + 500 - 45 = 1515
  contem(t, "VENDAS À VISTA* · R$ 960,00", "VENDAS A PRAZO* · R$ 800,00", "ENTROU DE VERDADE: R$ 1.460,00", "SAÍDAS* · R$ 345,00", "Galpão · 6 m³ de Brita 19", "DEVE HAVER NO CAIXA: R$ 1.515,00");
  const r = await api(gestor, "/agente/dia/" + hoje); assert.equal(r.d.relatorio, t); assert.equal(r.d.totais.saiu, 34500);
  assert.equal((await api(atendente, "/agente/dia/" + hoje)).status, 403);
});
await caso("12b. Contar o caixa de novo recomeça a conta, mesmo com o mesmo valor", async () => {
  const ver = async () => (await api(gestor, "/agente/dia/" + K.diaDe())).d.caixa_agora;
  assert.equal(await ver(), 151500);
  const antes = K.configDe(org).caixa_desde; await api(gestor, "/agente/config", "PUT", { caixa_inicial: 100 }); assert.equal(await ver(), 151500, "salvar sem mudar não recomeça");
  await api(gestor, "/agente/config", "PUT", { caixa_inicial: 100, recontar: true }); assert.equal(await ver(), 10000);
  db.prepare("UPDATE agente_config SET caixa_desde = ? WHERE org_id = ?").run(antes, org);
});
await caso("13. Corrigir e cancelar pedem ok e guardam o histórico", async () => {
  const [c] = await fala(ALI, "o lançamento 1 eram 10 metros", [[["anotar", { lancamento: 1, itens: [{ material: "pó de brita", quantidade: 10, preco_unitario: 60 }] }]]]);
  contem(c, "CORREÇÃO do lançamento 1", "Total: R$ 840,00"); assert.equal(lancs()[0].valor, 96000);
  await fala(ALI, "ok"); assert.equal(lancs()[0].valor, 84000);
  const venda = lancs().find(l => l.forma === "prazo");
  await fala(ALI, "cancela a do sol", [[["cancelar_lancamento", { lancamento: venda.numero }]]]);
  const [x] = await fala(ALI, "ok"); contem(x, "Não lancei", "recebidos"); await fala(ALI, "deixa", [[["descartar", { rascunho: 1 }]]]);
  await fala(ALI, "cancela o 2", [[["cancelar_lancamento", { lancamento: 2, motivo: "repetido" }]]]); await fala(ALI, "ok");
  assert.equal(lancs()[1].status, "cancelado"); assert.equal(lancs().length, 6, "nada é apagado");
  const h = db.prepare("SELECT antes FROM agente_historico ORDER BY created_at").all(); assert.equal(h.length, 2); assert.equal(JSON.parse(h[0].antes).valor, 96000);
});
await caso("14. Consulta: a IA recebe o total já somado", async () => {
  const hoje = K.diaDe();
  const [r] = await fala(ALI, "quanto entrou?", [[["consultar", { de: hoje, ate: hoje }]], "Entrou R$ 1.340,00."]);
  assert.equal(r, "Entrou R$ 1.340,00.");
  const tr = pedidosIA.at(-1).messages.at(-1).content[0]; assert.equal(JSON.parse(tr.content).totais.entrou, "R$ 1.340,00");
});
await caso("15. IA fora do ar: avisa, tenta de novo e não perde a nota", async () => {
  const [a] = await fala(ALI, "café 12 reais dinheiro"); contem(a, "Vou tentar de novo");
  const m = db.prepare("SELECT * FROM agente_mensagens WHERE texto LIKE 'café 12%'").get(); assert.equal(m.processada_em, null);
  roteiro.push([["anotar", { tipo: "gasto", descricao: "Café", valor: 12, forma: "dinheiro" }]]);
  await A.retomarPendentes(Date.now() + 200000); assert.ok(db.prepare("SELECT processada_em p FROM agente_mensagens WHERE id = ?").get(m.id).p);
  contem(envios.at(-1).text, "Café", "R$ 12,00"); await fala(ALI, "ok"); assert.equal(lancs().at(-1).valor, 1200);
});
await caso("16. A mesma mensagem entregue duas vezes é tratada uma vez", async () => {
  roteiro.push("Oi!", "Oi de novo"); const de = envios.length;
  await webhook(ALI, "oi", { id: "5587000:DUP" }); await webhook(ALI, "oi", { id: "DUP" }); await quieto(); await pausa(200);
  assert.equal(envios.length - de, 1);
});
const as = (dia, hora) => Date.parse(`${dia}T${hora}:00-03:00`);
await caso("17. Depois das 17h entra no dia seguinte, e o relatório sai uma vez só", async () => {
  const c = K.salvarConfig(org, { relatorio_hora: "17:00" });
  const d1 = K.somarDias(K.diaDe(), 10), d2 = K.somarDias(d1, 1);
  db.prepare("UPDATE agente_config SET ultimo_relatorio_dia = ? WHERE org_id = ?").run(K.somarDias(d1, -1), org);
  assert.equal(K.diaDoLancamento(K.configDe(org), as(d1, "16:59")), d1); assert.equal(K.diaDoLancamento(c, as(d1, "17:00")), d2);
  const de = envios.length;
  await A.rodarRelatorios(as(d1, "16:59")); assert.equal(envios.length, de);
  await A.rodarRelatorios(as(d1, "17:00")); await A.rodarRelatorios(as(d1, "17:01"));
  assert.equal(envios.length, de + 1); assert.equal(envios.at(-1).number, ALI, "só quem está marcado recebe"); contem(envios.at(-1).text, "RELATÓRIO DO DIA " + K.diaBR(d1));
});
await caso("18. WhatsApp fora do ar: o erro aparece, tenta de novo e recupera o dia", async () => {
  const d2 = K.somarDias(K.diaDe(), 11), d3 = K.somarDias(d2, 1), de = envios.length;
  whatsappFora = true; await A.rodarRelatorios(as(d2, "17:00"));
  assert.ok((await api(gestor, "/agente")).d.relatorios[0].erro);
  whatsappFora = false; await A.rodarRelatorios(as(d2, "17:02")); assert.equal(envios.length, de, "espera 5 minutos");
  await A.rodarRelatorios(as(d3, "17:00")); assert.equal(envios.length, de + 2, "sai o atrasado e o do dia");
});
await caso("19. Relatório no grupo do financeiro", async () => {
  db.prepare("INSERT INTO wa_grupos (id,org_id,canal_id,jid,nome,ultima_em,created_at) VALUES ('g1',?,?,?,'Financeiro',1,1)").run(org, "c_" + org, "120363@g.us");
  const r = await api(gestor, "/agente/config", "PUT", { relatorio_destino: "grupo", grupo_id: "g1" }); assert.equal(r.status, 200, JSON.stringify(r.d));
  await A.rodarRelatorios(as(K.somarDias(K.diaDe(), 13), "17:00")); assert.equal(envios.at(-1).number, "120363@g.us");
});
await caso("20. lerOk: o que confirma e o que não confirma", () => {
  for (const t of ["ok", "OK!", "👍", "pode lançar", "confirmo", "ok 1 e 3", "ok todos"]) assert.ok(A.lerOk(t)?.forte, t);
  for (const t of ["sim", "certo", "isso mesmo"]) assert.equal(A.lerOk(t)?.forte, false, t);
  for (const t of ["ok mas muda o cliente", "não", "ok, foi 50", "sim é frete", "não lança", "12"]) { const r = A.lerOk(t); assert.ok(!r || r.numeros, t); }
  assert.equal(A.lerOk("ok mas muda o cliente"), null); assert.equal(A.lerOk("ok, foi 50"), null); assert.deepEqual(A.lerOk("ok 1 e 3").numeros, [1, 3]);
});
await caso("21. Retirar a agente da conta: o número volta a ser lead", async () => {
  K.liberarAgente(org, false); const antes = leads(); await webhook(ALI, "oi"); await pausa(500); assert.equal(leads(), antes + 1);
});
console.log(falhas ? `\n${falhas} falha(s)` : "\nTudo certo");
process.exit(falhas ? 1 : 0);
