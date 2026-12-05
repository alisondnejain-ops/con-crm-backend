/* AVISOS DE VENCIMENTO (05/12/2026). O que protege:
   1. Etapa sem "avisar": nenhum aviso de prazo.
   2. Etapa com "avisar": UM aviso ao dono quando o prazo vence, e não repete.
   3. Conversa nova zera: vencendo de novo, avisa de novo.
   4. Tarefa marcada para o futuro segura o aviso.
   5. Tarefa vencida: um aviso ao dono, uma vez; tarefa vencida há dias não
      dispara (subir a versão não inunda o celular); tarefa feita não avisa.
   6. Corretor não liga a opção na etapa (só a gestão configura).
   Rodar: npm run teste:avisos-vencimento */
import assert from "node:assert";
import os from "node:os"; import path from "node:path"; import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-avisos-venc.db");
process.env.JWT_SECRET = "teste"; process.env.PORT = "4662";
process.env.PRAZO_AGENDADOR = "0"; process.env.AVISOS_VENCIMENTO = "0";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
await import("../src/server.js");
const A = await import("../src/services/avisos-vencimento.js");
const { garantirPipelinePadrao, pipelinePadrao } = await import("../src/services/pipelines.js");
const BASE = "http://localhost:4662";
await new Promise(r => setTimeout(r, 700));

const org = "org_" + randomUUID().slice(0, 8);
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Casa", "AV-1", Date.now());
garantirPipelinePadrao(org);
const funil = pipelinePadrao(org).id;
const etapa = db.prepare("SELECT id FROM pipeline_stages WHERE pipeline_id=? AND name='Atendimento'").get(funil).id;
db.prepare("UPDATE pipeline_stages SET sla_minutes = 60 WHERE id = ?").run(etapa);
const bcrypt = (await import("bcryptjs")).default; const senha = bcrypt.hashSync("123456", 8);
let ordem = 0;
const user = (nome, role) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,?,?,1,?,'ativo')`)
    .run(id, org, nome, nome.toLowerCase() + "@av.com", senha, role, Date.now() + (ordem++)); return id; };
user("Gestor", "adm"); const marina = user("Marina", "corretor");
const H = 3600000, agora = Date.now();
const lead = (nome, interacao) => { const id = "l_" + randomUUID();
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,qual_json,stage,pipeline_id,stage_id,assigned_to,assigned_at,last_interaction_at,stage_entered_at,created_at)
    VALUES (?,?,?,?,'{}','Atendimento',?,?,?,?,?,?,?)`).run(id, org, nome, "5587" + String(990000000 + ordem++), funil, etapa, marina, interacao, interacao, interacao, interacao);
  return id; };
const entrar = async (e) => (await (await fetch(BASE + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: "123456" }) })).json()).token;
const req = (t, m, c, b) => fetch(BASE + c, { method: m, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
const tG = await entrar("gestor@av.com"), tM = await entrar("marina@av.com");

const venc = lead("Vencido", agora - 2 * H);
const comTarefa = lead("Com tarefa", agora - 2 * H);
db.prepare("INSERT INTO tarefas (id,org_id,lead_id,user_id,titulo,quando,created_at) VALUES (?,?,?,?,?,?,?)").run("tf", org, comTarefa, marina, "Ligar amanhã", agora + 20 * H, agora);

console.log("1. Etapa sem 'avisar': nada");
assert.equal(A.prazosParaAvisar(org, agora).length, 0);

console.log("6. Corretor não liga; gestor liga");
assert.equal((await req(tM, "PATCH", "/pipelines/etapas/" + etapa, { avisar_vencido: true })).status, 403);
let r = await req(tG, "PATCH", "/pipelines/etapas/" + etapa, { avisar_vencido: true });
assert.equal(r.status, 200); assert.equal((await r.json()).etapa.avisar_vencido, true);

console.log("2. Avisa UM vez o dono, e não repete; 4. tarefa futura segura");
let f = A.avisarVencimentos(org, agora);
assert.equal(f.prazos, 1, "só o vencido sem tarefa futura");
assert.ok(db.prepare("SELECT prazo_avisado_em FROM leads WHERE id=?").get(venc).prazo_avisado_em);
assert.equal(A.avisarVencimentos(org, agora + 10 * 60000).prazos, 0, "não repete");

console.log("3. Conversa nova zera: vencendo de novo, avisa de novo");
db.prepare("UPDATE leads SET last_interaction_at = ? WHERE id = ?").run(agora + 20 * 60000, venc);
assert.equal(A.avisarVencimentos(org, agora + 30 * 60000).prazos, 0, "prazo correndo de novo");
assert.equal(A.avisarVencimentos(org, agora + 90 * 60000).prazos, 1, "venceu de novo: avisa de novo");

console.log("5. Tarefa vencida: uma vez; antiga não; feita não");
const ins = (id, quando, feito = null) => db.prepare("INSERT INTO tarefas (id,org_id,lead_id,user_id,titulo,quando,feito_em,created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, org, venc, marina, "Mandar a pasta", quando, feito, agora);
ins("t_agora", agora - 5 * 60000); ins("t_velha", agora - 5 * 86400000); ins("t_feita", agora - 10 * 60000, agora);
f = A.avisarVencimentos(org, agora);
assert.equal(f.tarefas, 1, "só a que acabou de vencer");
assert.equal(A.avisarVencimentos(org, agora + 60000).tarefas, 0, "uma vez só");

console.log("7. Lembrete: visita nasce com 1 h; etapa com padrão vale; escolha da tarefa vale mais; 'sem lembrete' não avisa");
const nova = async (corpo) => { const rr = await req(tM, "POST", `/leads/${venc}/tarefas`, corpo); assert.equal(rr.status, 200, await rr.clone().text());
  return (await rr.json()).tarefas.find(t => t.titulo === corpo.titulo); };
const daqui = (min) => new Date(Date.now() + min * 60000).toISOString();
const vis = await nova({ titulo: "Visita A", quando: daqui(90), tipo: "visita" });
assert.equal(vis.lembrar_min, 60, "visita: 1 h por padrão");
const comum = await nova({ titulo: "Ligar B", quando: daqui(90) });
assert.equal(comum.lembrar_min, null, "tarefa comum sem padrão: sem lembrete");
assert.equal((await req(tG, "PATCH", "/pipelines/etapas/" + etapa, { lembrete_min: 30 })).status, 200);
const daEtapa = await nova({ titulo: "Ligar C", quando: daqui(90) });
assert.equal(daEtapa.lembrar_min, 30, "padrão da etapa");
const escolhida = await nova({ titulo: "Visita D", quando: daqui(90), tipo: "visita", lembrar_min: 0 });
assert.equal(escolhida.lembrar_min, null, "escolheu sem lembrete");
assert.equal((await req(tM, "POST", `/leads/${venc}/tarefas`, { titulo: "X", quando: daqui(90), lembrar_min: 7 })).status, 400);
const t0 = Date.now();
assert.equal(A.avisarVencimentos(org, t0).lembretes, 0, "faltam 90 min: nada ainda");
assert.equal(A.avisarVencimentos(org, t0 + 31 * 60000).lembretes, 1, "aos 59 min: a visita (1 h)");
assert.equal(A.avisarVencimentos(org, t0 + 61 * 60000).lembretes, 1, "aos 29 min: a da etapa (30 min)");
assert.equal(A.avisarVencimentos(org, t0 + 62 * 60000).lembretes, 0, "uma vez só");
// Mudar a hora rearma.
const rr = await req(tM, "PATCH", "/tarefas/" + vis.id, { quando: daqui(200) });
{ assert.equal(rr.status, 200);
  assert.equal(A.avisarVencimentos(org, t0 + 145 * 60000).lembretes, 1, "hora nova: avisa de novo"); }

console.log("\nTudo certo ✅"); process.exit(0);
