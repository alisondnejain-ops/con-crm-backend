/* O FINANCEIRO, AS OBRAS E OS DOCUMENTOS (02/01/2027), com o servidor de pé.
   Rodar:  npm run teste:financeiro */
import assert from "node:assert"; import os from "node:os"; import path from "node:path"; import fs from "node:fs"; import { randomUUID } from "node:crypto";
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "concrm-fin-"));
Object.assign(process.env, { DB_PATH: path.join(DIR, "t.db"), UPLOADS_DIR: DIR, JWT_SECRET: "teste", CRYPTO_KEY: "a1".repeat(32), PORT: "4861", APP_URL: "http://127.0.0.1:4861", MARKETING_AGENDADOR: "0", MAQUINAS_AGENDADOR: "0", AGENTE_AGENDADOR: "0", FINANCEIRO_AGENDADOR: "0", UAZAPI_AUTOCONFIGURAR: "0", PUSH_REGISTRAR: "1" });
const { default: db } = await import("../src/db.js"); await import("../src/server.js");
const F = await import("../src/services/financeiro.js"), A = await import("../src/services/agente-caderno.js"), bcrypt = (await import("bcryptjs")).default;
await new Promise(r => setTimeout(r, 700));
const B = "http://127.0.0.1:4861", hoje = A.diaDe(), D = (n) => A.somarDias(hoje, n);
for (const o of ["A", "B"]) { db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(o, "Obra " + o, o, Date.now());
  for (const p of ["adm", "corretor"]) db.prepare("INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')").run(o + p, o, p, `${p}@${o}.com`.toLowerCase(), bcrypt.hashSync("123456", 4), p, Date.now()); }
const entra = async e => (await (await fetch(B + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json());
const ped = (t) => async (m, u, b) => { const r = await fetch(B + "/financeiro" + u, { method: m, headers: { ...(t ? { authorization: "Bearer " + t } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b && JSON.stringify(b) }); const j = (r.headers.get("content-type") || "").includes("json"); return { s: r.status, d: j ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
const a = ped((await entra("adm@a.com")).token), b = ped((await entra("adm@b.com")).token), eq = ped((await entra("corretor@a.com")).token), livre = ped(null);
const bom = async (p) => { const r = await p; assert.equal(r.s, 200, JSON.stringify(r.d)); return r.d; }, nao = async (p, s, re) => { const r = await p; assert.equal(r.s, s, JSON.stringify(r.d)); if (re) assert.match(r.d.error, re); };
let n = 0; const caso = async (t, f) => { await f(); console.log(`✓ ${++n}. ${t}`); };
const caixa = async (nome) => (await bom(a("GET", "/"))).caixas.find(c => c.nome === nome), conta = (id) => bom(a("GET", "/contas/" + id));
let base, banco, dinheiro, obra1, obra2, forn, cli;

await caso("nasce desligado; entra a diretoria e quem ela escolheu, e a escolha vale na hora", async () => {
  await nao(a("GET", "/"), 404); F.liberarFinanceiro("A", true); F.liberarFinanceiro("B", true);
  assert.equal((await entra("adm@a.com")).org.financeiro, true); assert.equal((await entra("corretor@a.com")).org.financeiro, false);
  base = await bom(a("GET", "/")); await nao(eq("GET", "/"), 403); await nao(livre("GET", "/"), 401);
  await bom(a("PUT", "/acesso", { ids: ["Acorretor"] })); const d = await bom(eq("GET", "/")); assert.equal(d.acesso, undefined, "quem não é diretoria não vê a lista"); await nao(eq("PUT", "/acesso", { ids: [] }), 403);
  await nao(a("PUT", "/acesso", { ids: ["Badm"] }), 400); await bom(a("PUT", "/acesso", { ids: [] })); await nao(eq("GET", "/resumo"), 403);
  const antes = base.categorias.length; F.liberarFinanceiro("A", false); F.liberarFinanceiro("A", true); assert.equal((await bom(a("GET", "/"))).categorias.length, antes, "liberar de novo não duplica");
});
await caso("cadastros: nome repetido, CPF errado e saldo inicial", async () => {
  banco = base.caixas.find(c => c.tipo === "banco"); dinheiro = base.caixas.find(c => c.tipo === "dinheiro");
  await bom(a("PUT", "/caixas/" + banco.id, { nome: "Banco", saldo: 10000, saldo_dia: D(-30) })); await bom(a("PUT", "/caixas/" + dinheiro.id, { nome: "Gaveta", saldo: 500, saldo_dia: D(-30) }));
  cli = (await bom(a("POST", "/pessoas", { nome: "Cliente Um", cliente: true }))).feito; await nao(a("POST", "/obras", { nome: "Obra Um" }), 400, /qual cliente/); obra1 = (await bom(a("POST", "/obras", { nome: "Obra Um", cliente_id: cli, orcado: 50000 }))).feito; obra2 = (await bom(a("POST", "/obras", { nome: "Obra Dois", propria: true }))).feito; await nao(a("POST", "/obras", { nome: "obra um", cliente_id: cli }), 409);
  forn = (await bom(a("POST", "/pessoas", { nome: "Depósito São José", fornecedor: true, documento: "12.345.678/0001-90" }))).feito;
  await nao(a("POST", "/pessoas", { nome: "deposito sao jose", cliente: true }), 409); await nao(a("POST", "/pessoas", { nome: "X", fornecedor: true, documento: "123" }), 400); await nao(a("POST", "/pessoas", { nome: "X" }), 400);
});
const nova = (x) => ({ sentido: "pagar", descricao: "Cimento", pessoa_id: forn, emissao: hoje, rateio: [{ obra_id: obra1 }], parcelas: [{ vencimento: D(5), valor: 300 }], ...x });
let c1;
await caso("paga em partes: o resto fica na mesma parcela, juros não abatem, desconto abate", async () => {
  c1 = (await bom(a("POST", "/contas", nova({})))).id; let c = await conta(c1); const p = c.parcelas[0].id;
  await nao(a("POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 400 }), 400, /Falta só R\$ 300,00/); await nao(a("POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: D(1), valor: 10 }), 400, /futuro/);
  await bom(a("POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 110, juros: 10, resto_vencimento: D(9) })); c = await conta(c1); assert.equal(c.parcelas[0].falta, 20000); assert.equal(c.parcelas[0].vencimento, D(9));
  await bom(a("POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 180, desconto: 20 })); c = await conta(c1); assert.equal(c.parcelas[0].falta, 0); assert.equal((await caixa("Banco")).saldo, 1000000 - 29000);
  await nao(a("POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 1 }), 409);
});
await caso("desfazer devolve o dinheiro e reabre a parcela", async () => {
  const c = await conta(c1); await bom(a("DELETE", "/movimentos/" + c.pagamentos[1].id)); assert.equal((await conta(c1)).parcelas[0].falta, 20000); assert.equal((await caixa("Banco")).saldo, 1000000 - 11000);
});
await caso("parcelas pagas seguram a edição; excluir desfaz tudo de uma vez e fica no histórico", async () => {
  const c = await conta(c1), p = c.parcelas[0]; await nao(a("PUT", "/contas/" + c1, { ...nova({}), parcelas: [{ id: p.id, vencimento: hoje, valor: 50 }] }), 409); await nao(a("PUT", "/contas/" + c1, { ...nova({}), parcelas: [{ vencimento: hoje, valor: 500 }] }), 409);
  await bom(a("PUT", "/contas/" + c1, { ...nova({ descricao: "Cimento CP2" }), parcelas: [{ id: p.id, vencimento: D(3), valor: 200 }, { vencimento: D(33), valor: 100 }] })); assert.equal((await conta(c1)).valor, 30000);
  await bom(a("DELETE", "/contas/" + c1)); assert.equal((await caixa("Banco")).saldo, 1000000); assert.equal((await bom(a("GET", "/contas?sentido=pagar"))).n, 0); assert.match((await conta(c1)).historico[0].texto, /Excluída, com 1 pagamento/); await nao(a("DELETE", "/contas/" + c1), 409);
});
await caso("dividir entre obras precisa fechar, e não perde centavo", async () => {
  await nao(a("POST", "/contas", nova({ rateio: [{ obra_id: obra1, valor: 100 }, { obra_id: obra2, valor: 100 }] })), 400, /somar R\$ 300,00/);
  const id = (await bom(a("POST", "/contas", nova({ parcelas: [{ vencimento: hoje, valor: 100 }], rateio: [{ obra_id: obra1, valor: 33.33 }, { obra_id: obra2, valor: 66.67 }], pago: null })))).id, p = (await conta(id)).parcelas[0].id;
  for (const v of [33.33, 33.33, 33.34]) await bom(a("POST", `/parcelas/${p}/baixa`, { caixa_id: dinheiro.id, dia: hoje, valor: v }));
  const r = await bom(a("GET", `/resultado?de=${hoje}&ate=${hoje}&base=pago`)); assert.equal(r.saiu, 10000); assert.equal(r.obras.reduce((s, o) => s + o.saiu, 0), 10000); assert.equal(r.categorias[0].nome, "Sem tipo");
  const so = await bom(a("GET", `/resultado?de=${hoje}&ate=${hoje}&base=comprado&obra=${obra1}`)); assert.equal(so.saiu, 3333);
  assert.deepEqual(F.dividir(10, [1, 1, 1]), [3, 3, 4]); await bom(a("DELETE", "/contas/" + id));
});
await caso("conta de todo mês: cria uma por mês, o dia 31 não escorrega, e excluir leva as próximas", async () => {
  assert.equal(F.somarMeses("2027-01-31", 1), "2027-02-28"); assert.equal(F.somarMeses("2027-01-31", 2), "2027-03-31"); assert.equal(F.somarMeses("2027-12-15", 1), "2028-01-15");
  const id = (await bom(a("POST", "/contas", nova({ descricao: "Energia", estimada: true, repetir: 4, rateio: [{ obra_id: obra1, valor: 100 }, { obra_id: obra2, valor: 200 }] })))).id; let l = (await bom(a("GET", "/contas?busca=energia"))).linhas; assert.equal(l.length, 4);
  await bom(a("POST", `/parcelas/${l[0].id}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 330 })); const c = await conta(id); assert.equal(c.valor, 33000, "o valor certo entra no pagamento"); assert.equal(c.estimada, false); assert.deepEqual(c.rateio.map(r => r.valor).sort(), [11000, 22000]);
  await nao(a("POST", "/baixas", { parcelas: [l[1].id], caixa_id: banco.id, dia: hoje }), 400, /estimado/);
  assert.equal((await bom(a("DELETE", `/contas/${l[1].conta_id}?serie=1`))).excluidas, 3); await bom(a("DELETE", "/contas/" + id)); assert.equal((await caixa("Banco")).saldo, 1000000);
});
await caso("cartão: a compra em 3 vezes cai nas 3 faturas, e a fatura paga abate a mais antiga", async () => {
  const d = Number(hoje.slice(8)), fecha = 10, cart = (await bom(a("POST", "/caixas", { nome: "Cartão", tipo: "cartao", saldo: 0, saldo_dia: hoje, fecha_dia: fecha, vence_dia: 17 }))).feito;
  await bom(a("POST", "/contas", nova({ descricao: "Betoneira", parcelas: [0, 1, 2].map(i => ({ vencimento: F.somarMeses(hoje, i), valor: 100 })), pago: { caixa_id: cart, dia: hoje } })));
  let x = await caixa("Cartão"); assert.equal(x.saldo, -10000, "só a de hoje já pesa"); assert.equal(x.faturas.length, 3); assert.equal(x.faturas[0].vence.slice(8), "17"); assert.equal(x.faturas[0].vence.slice(0, 7), F.somarMeses(hoje, d > fecha ? 1 : 0).slice(0, 7));
  assert.equal((await bom(a("GET", "/fluxo?dias=120"))).sai, 30000, "no fluxo entra a fatura, não a compra");
  await bom(a("POST", "/transferencias", { de: banco.id, para: cart, valor: 150, dia: hoje })); x = await caixa("Cartão"); assert.deepEqual(x.faturas.map(f => f.falta), [5000, 10000]); assert.equal((await caixa("Banco")).saldo, 985000);
  await nao(a("POST", "/contas", nova({ parcelas: [{ vencimento: hoje, valor: 1 }, { vencimento: D(30), valor: 1 }], pago: { caixa_id: banco.id, dia: hoje } })), 400, /só nasce paga no cartão/);
  const ex = await bom(a("GET", `/caixas/${banco.id}/extrato?de=${hoje}&ate=${hoje}`)), t = ex.movimentos.find(m => m.tipo === "transferencia"); assert.equal(ex.inicio, 1000000); assert.equal(ex.fim, 985000);
  await bom(a("DELETE", "/movimentos/" + t.id)); assert.equal((await caixa("Cartão")).saldo, -10000); assert.equal((await caixa("Banco")).saldo, 1000000, "desfazer a transferência mexe nos dois lados");
  const b2 = (await bom(a("GET", "/contas?busca=betoneira"))).linhas[0]; await bom(a("DELETE", "/contas/" + b2.conta_id));
});
await caso("adiantamento abate a conta do mesmo fornecedor, não passa do saldo e trava o que já foi usado", async () => {
  const ad = (await bom(a("POST", "/contas", nova({ descricao: "Sinal", adiantamento: true, parcelas: [{ vencimento: hoje, valor: 200 }], pago: { caixa_id: banco.id, dia: hoje } })))).id, id = (await bom(a("POST", "/contas", nova({})))).id, c = await conta(id); assert.equal(c.creditos[0].saldo, 20000);
  await nao(a("POST", `/parcelas/${c.parcelas[0].id}/baixa`, { credito_conta_id: ad, dia: hoje, valor: 250 }), 400); await bom(a("POST", `/parcelas/${c.parcelas[0].id}/baixa`, { credito_conta_id: ad, dia: hoje, valor: 200 }));
  assert.equal((await conta(id)).parcelas[0].falta, 10000); assert.equal((await caixa("Banco")).saldo, 980000, "o dinheiro saiu uma vez só"); await nao(a("DELETE", "/contas/" + ad), 409); await nao(a("DELETE", "/movimentos/" + (await conta(ad)).pagamentos[0].id), 409);
  const o = (await bom(a("GET", "/obras"))).obras.find(x => x.id === obra1); assert.deepEqual([o.comprado, o.pago, o.a_pagar], [30000, 20000, 10000]);
  await bom(a("DELETE", "/contas/" + id)); await bom(a("DELETE", "/contas/" + ad));
});
await caso("fluxo: atrasado conta como hoje e diz o dia em que o dinheiro acaba", async () => {
  await bom(a("POST", "/contas", nova({ descricao: "Atrasada", parcelas: [{ vencimento: D(-3), valor: 2000 }] }))); await bom(a("POST", "/contas", nova({ descricao: "Folha", parcelas: [{ vencimento: D(10), valor: 9000 }] }))); await bom(a("POST", "/contas", nova({ sentido: "receber", pessoa_id: cli, descricao: "Medição", parcelas: [{ vencimento: D(12), valor: 5000 }] })));
  const f = await bom(a("GET", "/fluxo?dias=30")); assert.equal(f.inicial, 1050000); assert.equal(f.dias[0].dia, hoje); assert.equal(f.falta_em, D(10)); assert.equal(f.menor.saldo, -50000); assert.equal(f.final, 450000);
  const r = await bom(a("GET", "/resumo")); assert.equal(r.atrasadas.n, 1); assert.equal(r.fluxo.falta_em, D(10));
  const ids = (await bom(a("GET", "/contas?sentido=pagar&situacao=abertas"))).linhas.map(l => l.id); await bom(a("POST", "/baixas", { parcelas: ids, caixa_id: banco.id, no_vencimento: true })); const e = await bom(a("GET", `/caixas/${banco.id}/extrato?de=${D(-5)}&ate=${hoje}`)); assert.deepEqual(e.movimentos.map(m => m.dia), [D(-3), hoje]);
  await nao(a("POST", "/baixas", { parcelas: ids, caixa_id: banco.id, dia: hoje }), 409);
});
await caso("documento sai só com login, guardado fechado; validade avisa; o anexo da conta aparece na obra", async () => {
  const pdf = Buffer.from("%PDF-1.4 contrato secreto"), arquivo = { nome: "contrato.pdf", mime: "application/pdf", base64: pdf.toString("base64") }, id = (await bom(a("POST", "/documentos", { nome: "Contrato", tipo: "contrato", obra_id: obra1, validade: D(10), arquivo }))).id;
  const guardado = db.prepare("SELECT url FROM fin_docs WHERE id = ?").get(id).url; assert.ok(!Buffer.from(await (await fetch(guardado)).arrayBuffer()).includes("secreto"), "no armazenamento está fechado");
  assert.deepEqual((await bom(a("GET", `/documentos/${id}/arquivo`))), pdf); await nao(b("GET", `/documentos/${id}/arquivo`), 404); await nao(livre("GET", `/documentos/${id}/arquivo`), 401); await nao(eq("GET", `/documentos/${id}/arquivo`), 403);
  const l = await bom(a("GET", "/documentos?situacao=atencao")); assert.equal(l[0].situacao, "vencendo"); assert.equal(l[0].url, undefined);
  await nao(a("POST", "/documentos", { nome: "x", tipo: "outro", arquivo: { nome: "x.html", mime: "text/html", base64: "PGI+" } }), 400);
  const c = (await bom(a("GET", "/contas?busca=folha"))).linhas[0].conta_id; await bom(a("POST", "/documentos", { nome: "Recibo", tipo: "comprovante", conta_id: c, arquivo })); assert.equal((await bom(a("GET", "/documentos?obra=" + obra1))).length, 2); assert.equal((await conta(c)).docs.length, 1);
  await nao(a("DELETE", "/obras/" + obra1), 409, /concluída/); await bom(a("DELETE", "/documentos/" + id)); assert.equal((await fetch(guardado)).status, 404);
});
await caso("planilha: a prévia não grava, mostra o que fica de fora, e importar de novo não duplica", async () => {
  const csv = `Relatório;;;;;\nVencimento;Fornecedor;Descrição;Valor;Obra;Pagamento\n${A.diaBR(D(20))};Casa do Ferro;Vergalhão;R$ 1.234,56;Obra Um;\n${A.diaBR(D(-20))};Casa do Ferro;Arame;100,00;Obra Três;${A.diaBR(D(-20))}\n31/02/2027;X;Y;10;;\n${A.diaBR(D(20))};Casa do Ferro;Vergalhão;1234,56;Obra Um;`, base64 = Buffer.from(csv).toString("base64");
  const p = await bom(a("POST", "/importar", { base64, sentido: "pagar" })); assert.deepEqual([p.entram, p.fora, p.pagas, p.total], [2, 2, 1, 133456]); assert.deepEqual(p.novas_obras, ["Obra Três"]); assert.equal((await bom(a("GET", "/contas?busca=vergalhao"))).n, 0);
  await nao(a("POST", "/importar", { base64, sentido: "pagar", previa: false }), 400, /qual caixa/); await bom(a("POST", "/importar", { base64, sentido: "pagar", previa: false, caixa_id: dinheiro.id })); assert.equal((await bom(a("GET", "/contas?busca=casa do ferro"))).n, 2);
  assert.equal((await bom(a("POST", "/importar", { base64, sentido: "pagar" }))).entram, 0);
});
await caso("a agente lança no mesmo lugar: gasto, venda a prazo, correção e cancelamento, com um saldo só", async () => {
  A.liberarAgente("A", true); A.salvarConfig("A", { autorizados: [{ nome: "Ali", telefone: "87999990001", relatorio: true }], ligada: true }); const ph = "5587999990001", quem = { nome: "Ali", telefone: ph };
  const lanca = (x) => A.confirmar("A", A.anotar("A", ph, x).id, quem).lancamento, g0 = (await caixa("Gaveta")).saldo;
  const g = lanca({ tipo: "gasto", descricao: "Almoço", valor: 80, forma: "dinheiro" }); assert.equal((await caixa("Gaveta")).saldo, g0 - 8000); assert.equal(A.dinheiroNoCaixa("A", hoje), g0 - 8000, "o relatório dela diz o mesmo saldo");
  const v = lanca({ tipo: "venda", cliente: "José", itens: [{ material: "Brita 19", quantidade: 10, preco_unitario: 60 }], forma: "prazo", prazo_dias: 15 }); const l = (await bom(a("GET", "/contas?sentido=receber&busca=brita"))).linhas[0]; assert.equal(l.valor, 60000); assert.equal(l.obra, "Material da jazida", "cliente sem obra ganha uma, de material"); assert.equal(l.origem, "agente");
  lanca({ tipo: "recebimento", venda_numero: v.numero, valor: 200, forma: "pix" }); await bom(a("POST", `/parcelas/${l.id}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 100 })); assert.equal(A.aReceber("A")[0].saldo, 30000, "o que o escritório recebeu também vale para ela");
  await nao(a("DELETE", "/contas/" + l.conta_id), 409, /agente/); const cat = (await bom(a("GET", "/"))).categorias.find(c => c.sentido === "receber" && c.nome === "Loteamentos").id; await bom(a("PUT", "/contas/" + l.conta_id, { categoria_id: cat, rateio: [{ obra_id: obra2 }] }));
  lanca({ lancamento: v.numero, itens: [{ material: "Brita 19", quantidade: 12, preco_unitario: 60 }] }); let c = await conta(l.conta_id); assert.equal(c.valor, 72000); assert.equal(c.quitado, 30000); assert.equal(c.categoria_id, cat, "a correção não desfaz o que o escritório classificou"); assert.equal(c.rateio[0].nome, "Obra Dois");
  A.confirmar("A", A.pedirCancelamento("A", ph, g.numero, "errado").id, quem); assert.equal((await caixa("Gaveta")).saldo, g0); assert.equal((await bom(a("GET", "/contas?busca=almoco"))).n, 0);
  const s = (await caixa("Banco")).saldo; F.liberarFinanceiro("A", true); assert.equal((await caixa("Banco")).saldo, s, "liberar de novo não lança duas vezes");
});
await caso("uma conta não enxerga nem usa nada da outra", async () => {
  const c = (await bom(a("GET", "/contas"))).linhas[0], p = c.id; for (const [m, u, x] of [["GET", "/contas/" + c.conta_id], ["DELETE", "/contas/" + c.conta_id], ["PUT", "/obras/" + obra1, { nome: "x" }], ["GET", `/caixas/${banco.id}/extrato?de=${hoje}&ate=${hoje}`], ["POST", `/parcelas/${p}/baixa`, { caixa_id: banco.id, dia: hoje, valor: 1 }], ["POST", "/contas", nova({})]]) await nao(b(m, u, x), 404);
  assert.equal((await bom(b("GET", "/contas"))).n, 0);
});
await caso("toda entrada tem cliente e obra dele, e o filtro do cliente traz o que entrou e o que saiu", async () => {
  const c2 = (await bom(a("POST", "/pessoas", { nome: "Cliente Dois", cliente: true }))).feito, casa = (await bom(a("POST", "/obras", { nome: "Casa", cliente_id: c2 }))).feito, ent = (x) => ({ sentido: "receber", descricao: "Sinal da obra", pessoa_id: c2, rateio: [{ obra_id: casa }], parcelas: [{ vencimento: hoje, valor: 1000 }], ...x });
  await nao(a("POST", "/contas", ent({ pessoa_id: null })), 400, /qual cliente/); await nao(a("POST", "/contas", ent({ rateio: [] })), 400, /qual obra/); await nao(a("POST", "/contas", ent({ rateio: [{ obra_id: obra1 }] })), 400, /outro cliente/); await nao(a("POST", "/contas", nova({ rateio: [] })), 400, /obra ou setor/);
  await bom(a("POST", "/contas", ent({ pago: { caixa_id: banco.id, dia: hoje } }))); await bom(a("POST", "/contas", ent({ descricao: "Lote 5", rateio: [{ obra_id: obra2 }], parcelas: [{ vencimento: D(5), valor: 400 }] })));
  await bom(a("POST", "/contas", nova({ descricao: "Ferro dividido", rateio: [{ obra_id: casa, valor: 100 }, { obra_id: obra1, valor: 200 }], pago: { caixa_id: banco.id, dia: hoje } })));
  const r = await bom(a("GET", "/contas?cliente=" + c2)); assert.deepEqual(r.linhas.map(l => [l.descricao, l.sentido, (l.parte || l).valor]), [["Sinal da obra", "receber", 100000], ["Ferro dividido", "pagar", 10000], ["Lote 5", "receber", 40000]].sort((x, y) => r.linhas.findIndex(l => l.descricao === x[0]) - r.linhas.findIndex(l => l.descricao === y[0])));
  const n = (await bom(a("GET", "/obras"))).clientes.find(x => x.id === c2); assert.deepEqual([n.recebido, n.a_receber, n.pago, n.obras], [100000, 40000, 10000, 1]);
  const res = await bom(a("GET", `/resultado?de=${hoje}&ate=${hoje}&base=pago&cliente=${c2}`)); assert.deepEqual([res.entrou, res.saiu], [100000, 10000], "o resultado do cliente é o mesmo número");
  await nao(a("PUT", "/obras/" + casa, { nome: "Casa", cliente_id: cli }), 409, /outro cliente/); await nao(a("DELETE", "/pessoas/" + c2), 409);
  await bom(a("POST", "/documentos", { nome: "Planta da casa", tipo: "projeto", obra_id: casa, arquivo: { nome: "p.pdf", mime: "application/pdf", base64: "JVBERg==" } })); assert.equal((await bom(a("GET", "/documentos?cliente=" + c2))).length, 1);
  await bom(a("POST", "/obras", { nome: "Galpão", cliente_id: c2 })); const ph = "5587999990001", x = A.anotar("A", ph, { tipo: "venda", cliente: "cliente dois", itens: [{ material: "Aterro", quantidade: 1, preco_unitario: 50 }], forma: "pix" });
  assert.match(A.cartao("A", x).texto, /qual obra de Cliente Dois: Casa, Galpão/); A.anotar("A", ph, { rascunho: x.numero, obra: "galpao" }); A.confirmar("A", x.id, { nome: "Ali" }); assert.equal((await bom(a("GET", "/contas?busca=aterro"))).linhas[0].obra, "Galpão");
  const csv = `Vencimento;Cliente;Valor;Obra\n${A.diaBR(D(2))};Cliente Novo;50;Obra Três\n${A.diaBR(D(2))};;60;Obra Três`, im = await bom(a("POST", "/importar", { base64: Buffer.from(csv).toString("base64"), sentido: "receber", previa: false })); assert.deepEqual([im.entram, im.motivos[0].porque], [1, "sem o nome do cliente"]);
  assert.equal((await bom(a("GET", "/"))).obras.filter(o => o.nome === "Obra Três").map(o => o.cliente).join(), "Cliente Novo", "a obra que veio dos gastos ganha o dono, sem duplicar");
});
await caso("o aviso da manhã sai uma vez, só para quem tem acesso", async () => {
  await bom(a("POST", "/contas", nova({ descricao: "Hoje", parcelas: [{ vencimento: hoje, valor: 10 }] }))); const saidas = [], log = console.log; console.log = (...x) => saidas.push(x.join(" "));
  try { const t = Date.parse(hoje + "T12:00:00-03:00"); F.avisoDaManha(Date.parse(hoje + "T06:00:00-03:00")); F.avisoDaManha(t); F.avisoDaManha(t); } finally { console.log = log; }
  const s = saidas.filter(x => x.includes("[push-aviso]")); assert.equal(s.length, 1, s.join("\n")); assert.match(s[0], /Aadm .*1 conta\(s\) vence/);
});
console.log("\nTudo certo"); process.exit(0);
