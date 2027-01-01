/* O CHECKLIST DE MÁQUINAS (01/01/2027, services/maquinas.js), com o servidor
   de pé e um WhatsApp de mentira.   Rodar:  npm run teste:maquinas */
import assert from "node:assert"; import os from "node:os"; import path from "node:path"; import fs from "node:fs"; import http from "node:http"; import sharp from "sharp"; import { randomUUID } from "node:crypto";
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "concrm-maq-"));
Object.assign(process.env, { DB_PATH: path.join(DIR, "t.db"), UPLOADS_DIR: DIR, JWT_SECRET: "teste", PORT: "4863", APP_URL: "http://127.0.0.1:4863", MARKETING_AGENDADOR: "0", MAQUINAS_AGENDADOR: "0", AGENTE_AGENDADOR: "0", UAZAPI_AUTOCONFIGURAR: "0" });
const envios = []; let fora = false;
const mock = http.createServer((q, s) => { let c = ""; q.on("data", x => c += x); q.on("end", () => { const env = q.url.startsWith("/send/"); s.writeHead(env && fora ? 500 : 200, { "Content-Type": "application/json" }); if (env && !fora) envios.push(JSON.parse(c)); s.end(JSON.stringify(env && fora ? { message: "desconectado" } : { messageid: "M" + envios.length, instance: { status: "connected" } })); }); });
await new Promise(r => mock.listen(4864, r));
const { default: db } = await import("../src/db.js"); await import("../src/server.js");
const M = await import("../src/services/maquinas.js"), { diaDe } = await import("../src/services/agente-caderno.js");
await new Promise(r => setTimeout(r, 700));
const B = "http://127.0.0.1:4863", bcrypt = (await import("bcryptjs")).default;
for (const o of ["A", "B", "C"]) { db.prepare("INSERT INTO orgs (id,name,adm_code,created_at,uazapi_host,uazapi_token) VALUES (?,?,?,?,?,?)").run(o, "Jazida " + o, o, Date.now(), "http://127.0.0.1:4864", "tk" + o);
  db.prepare("INSERT INTO canais (id,org_id,tipo,host,token,ativo,created_at) VALUES (?,?,'imobiliaria',?,?,1,?)").run("c" + o, o, "http://127.0.0.1:4864", "tk" + o, Date.now());
  for (const p of ["adm", "corretor"]) db.prepare("INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')").run(o + p, o, p, `${p}@${o}.com`.toLowerCase(), bcrypt.hashSync("123456", 4), p, Date.now()); }
const entra = async e => (await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const ped = (t) => async (m, u, b) => { const r = await fetch(B + u, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b && JSON.stringify(b) }); const tp = r.headers.get("content-type") || ""; return { s: r.status, d: tp.includes("json") ? await r.json() : tp.includes("pdf") ? Buffer.from(await r.arrayBuffer()) : await r.text() }; };
const a = ped(await entra("adm@a.com")), b = ped(await entra("adm@b.com")), corr = ped(await entra("corretor@a.com")), livre = ped(null);
let n = 0; const caso = async (t, f) => { await f(); console.log(`✓ ${++n}. ${t}`); };
const foto = "data:image/jpeg;base64," + (await sharp({ create: { width: 900, height: 600, channels: 3, background: "#375" } }).jpeg().withMetadata({ exif: { IFD0: { Copyright: "SEGREDO" } } }).toBuffer()).toString("base64");

await caso("nasce desligado, e só a gestão da conta liberada entra", async () => {
  assert.equal((await a("GET", "/maquinas")).s, 404);
  M.liberarMaquinas("A", true); M.liberarMaquinas("B", true);
  assert.equal((await a("GET", "/maquinas")).d.modelos.length, Object.keys(M.MODELOS_PRONTOS).length);
  assert.equal((await corr("GET", "/maquinas")).s, 403); assert.equal((await livre("GET", "/maquinas")).s, 401);
  M.liberarMaquinas("A", true); assert.equal(M.modelosDe("A").length, 8, "liberar de novo não duplica");
});
const mod = M.modelosDe("A")[0]; let pa, ca;
await caso("cadastra máquina, operador e contato; dado de outra conta é recusado", async () => {
  let r = await a("POST", "/maquinas/lista", { nome: "Pá 01", modelo_id: mod.id, medidor: "nao" }); assert.equal(r.s, 200, JSON.stringify(r.d)); pa = r.d.maquinas[0];
  ca = (await a("POST", "/maquinas/lista", { nome: "Caçamba 01", placa: "abc1d23", modelo_id: M.modelosDe("A")[3].id, medidor: "km" })).d.maquinas.find(m => m.nome === "Caçamba 01");
  assert.equal((await a("POST", "/maquinas/lista", { nome: "pá 01", modelo_id: mod.id })).s, 409);
  assert.equal((await b("POST", "/maquinas/lista", { nome: "X", modelo_id: mod.id })).s, 400);
  assert.equal((await b("PUT", "/maquinas/lista/" + pa.id, { nome: "X", modelo_id: M.modelosDe("B")[0].id })).s, 404);
  assert.equal((await b("GET", "/maquinas/historico/" + pa.id)).s, 404);
  await a("POST", "/maquinas/operadores", { nome: "Operador" });
  assert.equal((await a("PUT", "/maquinas/config", { contatos: [{ nome: "Ali", telefone: "99" }], dias: [1], hora_limite: "08:00" })).s, 400);
  r = await a("PUT", "/maquinas/config", { contatos: [{ nome: "Ali", telefone: "87 99999-0001", grave: true, faltas: true }, { nome: "Adm", telefone: "87 99999-0002", pecas: true }], dias: [0, 1, 2, 3, 4, 5, 6], hora_limite: "08:00" }); assert.equal(r.s, 200, JSON.stringify(r.d));
});
const op = M.operadoresDe("A")[0];
const corpo = (itens, ruins = [], x = {}) => ({ id: randomUUID(), operador_id: op.id, feito_em: Date.now(), segundos: 40, foto, respostas: itens.map(i => ({ id: i.id, texto: i.texto, grave: false, nota: ruins.includes(i.id) ? "problema" : "bom", obs: ruins.includes(i.id) ? "falhando" : "" })), ...x });
await caso("o código abre a página sem login; código errado não abre nada", async () => {
  const d = (await livre("GET", `/m/${pa.token}/dados`)).d; assert.equal(d.maquina, "Pá 01"); assert.equal(d.itens.length, mod.itens.length);
  assert.ok(!JSON.stringify(d).includes("87999") && !JSON.stringify(d).includes(pa.id), "nada além da etiqueta");
  assert.ok((await livre("GET", "/m/" + pa.token)).d.includes("Checklist")); assert.equal((await livre("GET", "/m/codigoerrado123/dados")).s, 404);
});
await caso("sem foto, sem nome ou com item faltando, não entra", async () => {
  for (const x of [{ foto: null }, { foto: "data:image/jpeg;base64,AAAA" }, { operador_id: null }, { respostas: [] }]) assert.equal((await livre("POST", "/m/" + pa.token, corpo(mod.itens, [], x))).s, 400);
  const c = corpo(mod.itens); delete c.respostas[2].nota; assert.equal((await livre("POST", "/m/" + pa.token, c)).s, 400);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM maq_envios").get().n, 0);
});
const leve = mod.itens.find(i => !i.grave), grave = mod.itens.find(i => i.grave);
await caso("problema comum libera a máquina e não avisa ninguém; reenviar não duplica", async () => {
  const c = corpo(mod.itens, [leve.id]); const [x, y] = await Promise.all([livre("POST", "/m/" + pa.token, c), livre("POST", "/m/" + pa.token, c)]);
  assert.equal(x.d.grave, false); assert.equal(y.s, 200); assert.equal((await livre("POST", "/m/" + pa.token, c)).d.repetido, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM maq_envios").get().n, 1); assert.equal(M.problemasDe("A")[0].vezes, 1); assert.equal(envios.length, 0);
  const u = db.prepare("SELECT foto_url u FROM maq_envios").get().u, f = Buffer.from(await (await fetch(u)).arrayBuffer()); assert.ok(!f.includes("SEGREDO"), "foto sai sem os dados do celular");
});
await caso("grave avisa na hora, mesmo que o celular diga que não é grave", async () => {
  const r = await livre("POST", "/m/" + pa.token, corpo(mod.itens, [grave.id, leve.id])); assert.equal(r.d.grave, true); await new Promise(r => setTimeout(r, 300));
  assert.equal(envios.length, 1); assert.equal(envios[0].number, "5587999990001"); assert.ok(envios[0].text.includes("Pá 01") && envios[0].text.includes("Operador"));
  const p = M.problemasDe("A"); assert.equal(p.length, 2, "o mesmo item é um problema só"); assert.equal(p.find(x => x.item_id === leve.id).vezes, 2);
  assert.equal((await livre("GET", `/m/${pa.token}/dados`)).d.trava.estado, "esperando"); assert.ok(!JSON.stringify(r.d).includes(grave.texto), "o operador não recebe o que está quebrado");
});
const linkDe = () => envios.filter(e => e.text?.includes("/m/a/")).at(-1).text.match(/\/m\/a\/[\w-]+/)[0];
await caso("o superior autoriza pelo link: abrir não decide, o botão decide no nome dele", async () => {
  const l = linkDe(), d = (await livre("GET", l + "/dados")).d; assert.equal(d.nome, "Ali"); assert.equal(d.trava.estado, "esperando"); assert.ok((await livre("GET", l)).d.includes("Autorizar"));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM maq_decisoes").get().n, 0);
  const ids = d.trava.itens.map(i => i.id); assert.equal((await livre("POST", l, { decisao: "xx", itens: ids })).s, 400); assert.equal((await livre("POST", "/m/a/" + "x".repeat(24), { decisao: "hoje", itens: ids })).s, 404);
  const r = await livre("POST", l, { decisao: "hoje", obs: "só no pátio", itens: ids }); assert.equal(r.d.trava.estado, "liberada");
  const o = (await livre("GET", `/m/${pa.token}/dados`)).d.trava; assert.deepEqual([o.estado, o.por, o.obs, o.ate], ["liberada", "Ali", "só no pátio", "hoje"]);
  const antes = envios.length, x = await livre("POST", "/m/" + pa.token, corpo(mod.itens, [grave.id])); await new Promise(r => setTimeout(r, 200)); assert.equal(x.d.trava.estado, "liberada"); assert.equal(envios.length, antes, "já autorizado não pede de novo");
});
await caso("a de hoje vence amanhã; até o conserto não; grave novo volta a esperar", async () => {
  db.prepare("UPDATE maq_problemas SET lib_dia = '2020-01-01' WHERE lib = 'hoje'").run(); assert.equal(M.travaDe(pa.id).estado, "esperando");
  const vistos = M.travaDe(pa.id).itens.map(i => i.id); assert.equal((await a("POST", `/maquinas/lista/${pa.id}/decidir`, { decisao: "conserto", itens: vistos })).s, 200); db.prepare("UPDATE maq_problemas SET lib_dia = '2020-01-01'").run(); assert.equal(M.travaDe(pa.id).ate, "conserto");
  const outro = mod.itens.filter(i => i.grave)[1]; await livre("POST", "/m/" + pa.token, corpo(mod.itens, [outro.id])); assert.equal(M.travaDe(pa.id).estado, "esperando");
  await a("POST", `/maquinas/lista/${pa.id}/decidir`, { decisao: "nao", itens: vistos }); assert.equal(M.travaDe(pa.id).estado, "nao"); assert.equal((await b("POST", `/maquinas/lista/${pa.id}/decidir`, { decisao: "hoje", itens: vistos })).s, 404);
  await new Promise(r => setTimeout(r, 200)); assert.ok(envios.at(-1).text.includes("não deve rodar"), "os superiores ficam sabendo da decisão dos outros");
  const novo = M.problemasDe("A").find(p => p.item_id === outro.id); await a("PATCH", "/maquinas/problemas/" + novo.id, { resolvido: true }); await a("POST", `/maquinas/lista/${pa.id}/decidir`, { decisao: "conserto", itens: vistos });
  assert.equal((await a("GET", "/maquinas/historico/" + pa.id)).d.decisoes.length, 4);
});
await caso("OK em item grave: roda, não pede autorização e fica anotado; virou Problema, pede", async () => {
  const dir = mod.itens.filter(i => i.grave)[2], c = corpo(mod.itens); c.respostas.find(r => r.id === dir.id).nota = "ok"; const antes = envios.length, r = await livre("POST", "/m/" + pa.token, c); await new Promise(r => setTimeout(r, 200));
  assert.equal(r.d.grave, false); assert.equal(envios.length, antes); let p = M.problemasDe("A").find(x => x.item_id === dir.id); assert.deepEqual([p.atencao, p.grave], [1, 0]);
  await livre("POST", "/m/" + pa.token, corpo(mod.itens, [dir.id])); p = M.problemasDe("A").find(x => x.item_id === dir.id); assert.deepEqual([p.atencao, p.grave, p.vezes], [0, 1, 2]); assert.equal(M.travaDe(pa.id).estado, "esperando");
  await a("PATCH", "/maquinas/problemas/" + p.id, { resolvido: true }); await new Promise(r => setTimeout(r, 200));
});
await caso("errou: refazer troca o checklist, desfaz só o que ele causou e avisa o superior", async () => {
  const alvo = mod.itens.filter(i => i.grave)[3], antesN = M.problemasDe("A").length, c1 = corpo(mod.itens, [alvo.id, leve.id]), vz = () => M.problemasDe("A").find(p => p.item_id === leve.id).vezes, v0 = vz();
  await livre("POST", "/m/" + pa.token, c1); assert.equal(M.problemasDe("A").length, antesN + 1); assert.equal(vz(), v0 + 1); assert.equal(M.travaDe(pa.id).estado, "esperando");
  await livre("POST", "/m/" + ca.token, corpo(M.modelosDe("A")[3].itens, [], { corrige: c1.id })); assert.equal(M.problemasDe("A").length, antesN + 1, "outra máquina não corrige esta");
  await livre("POST", "/m/" + pa.token, corpo(mod.itens, [], { corrige: c1.id })); assert.equal(M.problemasDe("A").length, antesN); assert.equal(vz(), v0); assert.equal(M.travaDe(pa.id).estado, "liberada", "a autorização do outro defeito continua");
  const c2 = corpo(mod.itens, [alvo.id]); await livre("POST", "/m/" + pa.token, c2); assert.equal((await b("POST", `/maquinas/lista/${pa.id}/desconsiderar`, { envio: c2.id })).s, 404);
  assert.equal((await a("POST", `/maquinas/lista/${pa.id}/desconsiderar`, { envio: c2.id })).s, 200); assert.equal(M.problemasDe("A").length, antesN);
  const h = (await a("GET", "/maquinas/historico/" + pa.id)).d.envios; assert.equal(h.find(e => e.id === c2.id).anulado_por, "adm"); db.prepare("DELETE FROM maq_envios WHERE maquina_id = ?").run(ca.id);
  await new Promise(r => setTimeout(r, 300));
});
await caso("o operador fala em vez de escrever: o áudio fica no problema; áudio ruim não trava o envio", async () => {
  const c = corpo(mod.itens, [leve.id]), q = c.respostas.find(r => r.id === leve.id); q.obs = ""; q.audio = "data:audio/webm;base64," + Buffer.alloc(900, 7).toString("base64"); assert.equal((await livre("POST", "/m/" + pa.token, c)).s, 200);
  assert.ok(M.problemasDe("A").find(p => p.item_id === leve.id).audio_url.endsWith(".webm")); q.audio = "data:text/html;base64,PGI+"; assert.equal((await livre("POST", "/m/" + pa.token, { ...c, id: randomUUID() })).s, 200);
});
await caso("WhatsApp fora: o aviso fica na fila, aparece na tela e sai depois, uma vez", async () => {
  db.prepare("UPDATE maq_problemas SET lib = NULL").run(); const tinha = envios.length; fora = true; await livre("POST", "/m/" + pa.token, corpo(mod.itens, [grave.id])); await new Promise(r => setTimeout(r, 300));
  assert.equal(envios.length, tinha); assert.equal((await a("GET", "/maquinas")).d.falhas.length, 1);
  fora = false; db.prepare("UPDATE maq_avisos SET tentado_em = 0").run(); await M.enviarAvisos(); await M.enviarAvisos(); assert.equal(envios.length, tinha + 1);
});
await caso("sem sinal: vale o dia em que foi feito, nunca o futuro", async () => {
  const ontem = Date.now() - 86400000; await livre("POST", "/m/" + ca.token, corpo(M.modelosDe("A")[3].itens, [], { feito_em: ontem, medida: "1234.5" }));
  const e = db.prepare("SELECT * FROM maq_envios WHERE maquina_id = ?").get(ca.id); assert.equal(e.dia, diaDe(ontem)); assert.equal(e.medida, 1234.5);
  const f = corpo(mod.itens, [], { feito_em: Date.now() + 9e8, medida: 50 }); await livre("POST", "/m/" + pa.token, f); const g = db.prepare("SELECT * FROM maq_envios WHERE id = ?").get(f.id); assert.equal(g.dia, diaDe()); assert.equal(g.medida, null, "sem medidor não guarda");
});
await caso("quem não fez: avisa uma vez no horário, sem cobrar parada nem folga", async () => {
  const dia = (await a("GET", "/maquinas/dia/" + diaDe())).d.maquinas; assert.equal(dia.find(m => m.id === ca.id).estado, "falta"); assert.equal(dia.find(m => m.id === pa.id).estado, "esperando", "marcar tudo Bom não apaga o grave aberto");
  const as = h => Date.parse(`${diaDe()}T${h}:00-03:00`), antes = envios.length;
  M.cobrarFaltas(as("07:59")); await M.enviarAvisos(); assert.equal(envios.length, antes);
  M.cobrarFaltas(as("08:00")); M.cobrarFaltas(as("09:00")); await M.enviarAvisos(); assert.equal(envios.length, antes + 1); const t = envios.at(-1).text; assert.ok(t.includes("falta 1 máquina") && t.includes("Caçamba 01") && t.includes("1 já fez.") && !t.includes("Pá 01"), t);
  await a("POST", `/maquinas/lista/${ca.id}/situacao`, { folga: true }); assert.equal(M.situacaoDoDia("A").find(m => m.id === ca.id).estado, "folga");
  await a("POST", `/maquinas/lista/${ca.id}/situacao`, { folga: false, parada: true }); assert.equal(M.situacaoDoDia("A").find(m => m.id === ca.id).estado, "parada");
});
await caso("PDF das peças e das etiquetas; enviar vai só a quem recebe peças", async () => {
  const p = M.problemasDe("A")[0]; await a("PATCH", "/maquinas/problemas/" + p.id, { peca: "Mangueira 1/2 (2 un.) – ação" }); assert.equal((await b("PATCH", "/maquinas/problemas/" + p.id, { peca: "x" })).s, 404);
  const pdf = await a("GET", "/maquinas/pdf/pecas"); assert.equal(pdf.d.subarray(0, 5).toString(), "%PDF-"); fs.writeFileSync(path.join(DIR, "pecas.pdf"), pdf.d);
  const et = await a("GET", "/maquinas/pdf/etiquetas"); assert.equal(et.s, 200); fs.writeFileSync(path.join(DIR, "etiquetas.pdf"), et.d); assert.equal((await b("GET", "/maquinas/pdf/pecas")).s, 409);
  const antes = envios.length, r = await a("POST", "/maquinas/pdf/pecas/enviar"); assert.deepEqual(r.d.enviados, ["Adm"]); assert.equal(envios.length, antes + 1); assert.equal(envios.at(-1).number, "5587999990002"); assert.ok(envios.at(-1).file.startsWith("data:application/pdf"));
});
await caso("resolver fecha o problema; o mesmo defeito depois abre outro", async () => {
  const p = M.problemasDe("A").find(x => x.grave); await a("PATCH", "/maquinas/problemas/" + p.id, { resolvido: true }); assert.equal(M.problemasDe("A").length, 1);
  await livre("POST", "/m/" + pa.token, corpo(mod.itens, [grave.id])); const q = M.problemasDe("A").find(x => x.grave); assert.notEqual(q.id, p.id); assert.equal(q.vezes, 1);
  const h = (await a("GET", "/maquinas/historico/" + pa.id)).d; assert.equal(h.resolvidos[0].resolvido_por, "adm"); assert.ok(h.envios.length >= 4);
});
await caso("mudar o checklist vale na hora; checklist em uso não se apaga", async () => {
  const novos = [...mod.itens.slice(1), { texto: "Ar da cabine", grave: false }]; await a("PUT", "/maquinas/modelos/" + mod.id, { nome: "Pá", itens: novos });
  const d = (await livre("GET", `/m/${pa.token}/dados`)).d; assert.equal(d.itens.at(-1).texto, "Ar da cabine"); assert.equal((await a("DELETE", "/maquinas/modelos/" + mod.id)).s, 409); assert.equal((await b("PUT", "/maquinas/modelos/" + mod.id, { nome: "x", itens: novos })).s, 404);
});
await caso("empresa de obra: sai tudo de imobiliária, e desligar volta", async () => {
  const { definirObra } = await import("../src/services/kit-negocio.js"), org = id => db.prepare("SELECT obra, negocio, negocio_montado_em FROM orgs WHERE id = ?").get(id);
  await a("GET", "/config/mensagens"); await b("GET", "/config/mensagens"); assert.ok((await a("GET", "/config/mensagens")).d.mensagens.some(m => /casa própria/.test(m.corpo)));
  definirObra("A", true); definirObra("A", true); const ms = (await a("GET", "/config/mensagens")).d.mensagens;
  assert.ok(!ms.some(m => /imobili|imóvel|casa própria|simulação/i.test(m.corpo))); assert.equal(ms.length, 4); assert.ok(ms.some(m => m.titulo === "Dados da entrega"));
  assert.ok(org("A").negocio && org("A").negocio_montado_em, "o assistente não abre para montar a conta"); assert.ok((await b("GET", "/config/mensagens")).d.mensagens.some(m => /casa própria/.test(m.corpo)), "a outra conta não muda");
  const fs2 = (await a("GET", "/pipelines")).d; assert.ok(!JSON.stringify((fs2.pipelines || fs2).filter(p => p.is_active)).includes("Aprovação"));
  definirObra("A", false); assert.deepEqual(org("A"), { obra: null, negocio: null, negocio_montado_em: null });
});
await caso("código trocado, máquina apagada e conta retirada: a página para de abrir", async () => {
  await a("POST", `/maquinas/lista/${pa.id}/codigo`); assert.equal((await livre("GET", `/m/${pa.token}/dados`)).s, 404); const novo = M.maquinaDe("A", pa.id).token; assert.equal((await livre("GET", `/m/${novo}/dados`)).s, 200);
  await a("DELETE", "/maquinas/lista/" + ca.id); assert.equal((await livre("GET", `/m/${ca.token}/dados`)).s, 404); assert.ok(db.prepare("SELECT 1 FROM maq_envios WHERE maquina_id = ?").get(ca.id), "o histórico fica");
  const l = linkDe(); await a("PUT", "/maquinas/config", { contatos: [], dias: [1], hora_limite: "08:00" }); assert.equal((await livre("GET", l + "/dados")).s, 404, "quem saiu da lista não autoriza");
  M.liberarMaquinas("A", false); assert.equal((await livre("GET", `/m/${novo}/dados`)).s, 404); assert.equal((await a("GET", "/maquinas")).s, 404);
});
console.log(`\n${n} casos passaram.  ${DIR}`); process.exit(0);
