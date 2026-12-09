/* IMPORTAR LEADS POR PLANILHA (02/10/2026). A rota `POST /leads/import`
   consultava `pipeline_stages.active` — coluna que nunca existiu (é
   `is_active`) — e derrubava TODA importação com erro 500 desde 01/09/2026.
   Nenhum teste chamava a rota. Este sobe o servidor e importa de verdade,
   e confere a prévia que o popup mostra antes do botão.

   Rodar:  npm run teste:importar-leads */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DB = path.join(os.tmpdir(), "concrm-teste-importar-leads.db");
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
process.env.DB_PATH = DB;

const PORTA = 4793;
const servidor = spawn(process.execPath, [path.join(aqui, "..", "src", "server.js")], {
  env: { ...process.env, DB_PATH: DB, PORT: String(PORTA), JWT_SECRET: "teste", ADM_CODE: "CONECTA-JAZ-2026", APP_URL: "" },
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
  const P = await import("../src/services/pipelines.js");
  const bcrypt = (await import("bcryptjs")).default;
  const senha = bcrypt.hashSync("123456", 8);
  const org = db.prepare("SELECT id FROM orgs LIMIT 1").get().id;
  P.garantirPipelinePadrao ? P.garantirPipelinePadrao(org) : null;
  if (!db.prepare("SELECT 1 FROM pipelines WHERE org_id = ?").get(org)) P.criarDoTemplate(org, "comercial", { is_default: true });
  const usuario = (email, role, nome) => {
    const id = "u_" + randomUUID();
    db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')`)
      .run(id, org, nome || email.split("@")[0], email, senha, role, Date.now());
    return id;
  };
  usuario("gestor@imp.com", "adm");
  const vero = usuario("vero@imp.com", "corretor", "Veronica Gomez");
  db.prepare("INSERT INTO leads (id,org_id,name,phone,stage,created_at,qual_json) VALUES (?,?,?,?,?,?,'{}')")
    .run("l_existe", org, "Já existe", "5587991110001", "Lead", Date.now());
  const login = async (email) => (await (await fetch(url("/auth/login"), { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "123456" }) })).json()).token;
  const tGestor = await login("gestor@imp.com");
  const tVero = await login("vero@imp.com");
  const importar = async (t, corpo) => {
    const r = await fetch(url("/leads/import"), { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` }, body: JSON.stringify(corpo) });
    return { status: r.status, body: await r.json() };
  };
  const linhas = [
    { nome: "Ana", telefone: "(87) 99222-0001", corretor: "Veronica Gomez" },
    { nome: "Bia", telefone: "(87) 99222-0002", corretor: "Veronica Gomez", temperatura: "quente" },
    { nome: "Excel", telefone: "5,58799E+12", corretor: "Veronica Gomez" },
    { nome: "Sem DDD", telefone: "99222-0003" },
    { nome: "Já existe", telefone: "(87) 99111-0001" },
    { nome: "Repetida", telefone: "(87) 99222-0001" },
  ];
  const antes = db.prepare("SELECT COUNT(*) n FROM leads").get().n;

  caso("A prévia confere linha a linha e NÃO grava nada");
  let r = await importar(tGestor, { linhas, previa: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.criados, 2);
  assert.equal(r.body.ignorados, 4);
  assert.deepEqual(r.body.motivos, { "sem telefone válido": 2, "telefone já cadastrado": 1, "telefone repetido na planilha": 1 });
  assert.ok(r.body.exemplos.some((x) => x.telefone === "5,58799E+12"), "o exemplo mostra o valor que veio, para a pessoa entender o motivo");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM leads").get().n, antes, "prévia não pode gravar");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM importacoes").get().n, 0);
  console.log("   2 entram, 4 de fora, nada gravado");

  caso("A importação de verdade grava os mesmos 2 — sem erro 500 (a coluna é is_active)");
  r = await importar(tGestor, { linhas, corretores: { "Veronica Gomez": vero }, rotulo: "Leads Veronica", arquivo: "Leads Veronica.csv" });
  assert.equal(r.status, 200, JSON.stringify(r.body) + "\n" + saida.split("\n").slice(-5).join("\n"));
  assert.equal(r.body.criados, 2);
  const novos = db.prepare("SELECT * FROM leads WHERE import_id = ?").all(r.body.import_id);
  assert.equal(novos.length, 2);
  console.log("   2 leads gravados");

  caso("Entram com a dona escolhida, dentro do funil, e sem temperatura inventada");
  for (const l of novos) {
    assert.equal(l.assigned_to, vero);
    assert.ok(l.pipeline_id && l.stage_id, "lead importado precisa nascer dentro de um funil");
  }
  assert.equal(novos.find((l) => l.name === "Ana").priority, null, "sem coluna de temperatura, sem temperatura");
  assert.equal(novos.find((l) => l.name === "Bia").priority, "QUENTE");
  console.log("   dona Veronica, no funil, Ana sem temperatura e Bia quente");

  caso("A dona vê os leads na caixa dela");
  const caixa = await (await fetch(url("/leads"), { headers: { Authorization: `Bearer ${tVero}` } })).json();
  assert.equal(caixa.filter((l) => ["Ana", "Bia"].includes(l.name)).length, 2);
  console.log("   aparecem para a Veronica");

  caso("Importar de novo a mesma planilha não duplica nada, e não cria lista vazia");
  const listas = db.prepare("SELECT COUNT(*) n FROM importacoes").get().n;
  r = await importar(tGestor, { linhas, corretores: { "Veronica Gomez": vero } });
  assert.equal(r.body.criados, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM importacoes").get().n, listas);
  console.log("   0 novos, nenhuma lista vazia");

  caso("Corretor não importa");
  r = await importar(tVero, { linhas, previa: true });
  assert.equal(r.status, 403);
  console.log("   403");

  caso("A etapa da planilha vai para a etapa escolhida no popup; id de outra conta é ignorado");
  const etapas = db.prepare("SELECT id, name, pipeline_id FROM pipeline_stages WHERE org_id = ? AND is_active = 1").all(org);
  const alvo = etapas.find((e) => /visita/i.test(e.name)) || etapas[2];
  const orgB = "org_b_" + randomUUID().slice(0, 6);
  db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(orgB, "Outra", "OUTRA-IMP", Date.now());
  const deOutra = "st_outra_" + randomUUID().slice(0, 6);
  db.prepare("INSERT INTO pipeline_stages (id,org_id,pipeline_id,name,is_active,created_at) VALUES (?,?,?,?,1,?)").run(deOutra, orgB, "pp_outra", "Etapa de outra conta", Date.now());
  r = await importar(tGestor, { linhas: [
    { nome: "Cris", telefone: "(87) 99333-0001", etapa: "Visita Agendada", corretor: "Veronica Gomez" },
    { nome: "Duda", telefone: "(87) 99333-0002", etapa: "Etapa Estranha", corretor: "Veronica Gomez" },
  ], corretores: { "Veronica Gomez": vero }, etapas: { "Visita Agendada": alvo.id, "Etapa Estranha": deOutra } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const cris = db.prepare("SELECT * FROM leads WHERE phone = ?").get("5587993330001");
  assert.equal(cris.stage_id, alvo.id); assert.equal(cris.stage, alvo.name); assert.equal(cris.pipeline_id, alvo.pipeline_id);
  const duda = db.prepare("SELECT * FROM leads WHERE phone = ?").get("5587993330002");
  assert.notEqual(duda.stage_id, deOutra, "etapa de outra imobiliária não pode ser usada");
  assert.ok(duda.stage_id && etapas.some((e) => e.id === duda.stage_id), "sem escolha válida, entra numa etapa desta conta");
  console.log(`   Visita Agendada → ${alvo.name}; a etapa de outra conta foi ignorada`);

  caso("Valor e data da venda da planilha viram venda registrada; na repetição, fica a linha com a venda");
  r = await importar(tGestor, { linhas: [
    { nome: "Eva", telefone: "(87) 99444-0001", etapa: "Venda Ganha" },
    { nome: "Eva", telefone: "(87) 99444-0001", etapa: "Venda Ganha", valor_venda: "R$ 275.000,00", data_venda: "13/06/2026", imovel_vendido: "Casa 12" },
    { nome: "Fábio", telefone: "(87) 99444-0002", valor_venda: "180000" },
  ] });
  assert.equal(r.body.criados, 2); assert.equal(r.body.vendas, 2);
  assert.deepEqual(r.body.motivos, { "telefone repetido na planilha": 1 });
  const eva = db.prepare("SELECT * FROM leads WHERE phone = ?").get("5587994440001");
  assert.equal(eva.sale_value, 275000);
  assert.equal(new Date(eva.sale_date).getDate(), 13);
  assert.equal(eva.sale_property, "Casa 12");
  assert.equal(db.prepare("SELECT sale_value FROM leads WHERE phone = ?").get("5587994440002").sale_value, 180000);
  console.log("   Eva com R$ 275.000 em 13/06, Fábio com R$ 180.000");

  caso("Planilha em .xls (Excel antigo), em tabela HTML disfarçada de .xls e em texto com tabulação viram linhas");
  const ler = async (t, buf) => {
    const r = await fetch(url("/leads/import/ler"), { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + t }, body: JSON.stringify({ base64: buf.toString("base64") }) });
    return { status: r.status, body: await r.json() };
  };
  let lido = await ler(tGestor, fs.readFileSync(path.join(aqui, "arquivos", "leads-exemplo.xls")));
  assert.equal(lido.status, 200, JSON.stringify(lido.body));
  assert.deepEqual(lido.body.linhas[0], ["Nome do cliente", "Celular", "Etapa", "Data de cadastro"]);
  assert.deepEqual(lido.body.linhas[1], ["João da Conceição", "87991230001", "Em atendimento", "03/11/2026"]);
  assert.equal(lido.body.linhas[3][1], "(87) 99123-0003");
  const pv = await importar(tGestor, { linhas: lido.body.linhas.slice(1).map(l => ({ nome: l[0], telefone: l[1], etapa: l[2] })), previa: true });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  lido = await ler(tGestor, Buffer.from('<html><table><tr><th>Nome</th><th>Telefone</th></tr><tr><td>Jos&eacute; &amp; Ana</td><td>(87) 99111-2222</td></tr></table></html>'));
  assert.deepEqual(lido.body.linhas, [["Nome", "Telefone"], ["José & Ana", "(87) 99111-2222"]]);
  lido = await ler(tGestor, Buffer.from("Nome\tTelefone\r\nMaria\t87991112222\r\n", "latin1"));
  assert.deepEqual(lido.body.linhas, [["Nome", "Telefone"], ["Maria", "87991112222"]]);
  assert.equal((await ler(tVero, Buffer.from("Nome\tTelefone\nA\t1\n"))).status, 403);
  assert.equal((await ler(tGestor, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(600).fill(0)]))).status, 422);
  console.log("   .xls, HTML e texto lidos; corretor 403; .xls corrompido 422 com a frase");

  caso("Lead da planilha vai para um gestor (gerente) também, não só para corretor");
  const gerente = usuario("gerente@imp.com", "adm", "Diego Gerente");
  r = await importar(tGestor, { linhas: [{ nome: "Do gerente", telefone: "(87) 99444-7701", corretor: "Diego" }], corretores: { "Diego": gerente } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.criados, 1, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT assigned_to FROM leads WHERE org_id = ? AND name = ?").get(org, "Do gerente")?.assigned_to, gerente);
  console.log("   lead importado entrou com o gerente");

  caso("Temperatura escrita do jeito de outro CRM (\"Lead Frio\", \"Morno 🔥\") também vale");
  r = await importar(tGestor, { linhas: [{ nome: "Temp frio", telefone: "(87) 99444-7702", temperatura: "Lead Frio" },
    { nome: "Temp morno", telefone: "(87) 99444-7703", temperatura: "Morno 🔥" }, { nome: "Temp nada", telefone: "(87) 99444-7704", temperatura: "talvez" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const prio = (nome) => db.prepare("SELECT priority FROM leads WHERE org_id = ? AND name = ?").get(org, nome)?.priority;
  assert.equal(prio("Temp frio"), "FRIO"); assert.equal(prio("Temp morno"), "MORNO"); assert.equal(prio("Temp nada"), null);
  console.log("   Lead Frio → FRIO, Morno 🔥 → MORNO, talvez → sem temperatura");

  console.log(`\nTodos os ${n} casos passaram.`);
} catch (e) {
  console.error("\nFALHOU:", e.message);
  console.error(saida.split("\n").slice(-25).join("\n"));
  process.exitCode = 1;
} finally {
  servidor.kill();
  for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
}
