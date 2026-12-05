/* UM NÚMERO, UMA CONTA (20/11/2026, pedido do Ali com o print da Veronica:
   cartões 20/11/6 e funil 22/13/8 na mesma tela).

   Monta os casos que faziam as contas divergirem — lead que NASCE numa etapa
   adiantada, lead que já tinha agendado em OUTRO funil e agenda de novo neste,
   funil sem etapa marcada como conversão, etapa pulada, venda — e confere que
   cartão do relatório, Score, Painel (indicadores e funil de atividades),
   Visão geral e funil de conversão dizem o MESMO número, para a pessoa e
   para a imobiliária.

   Rodar:  npm run teste:numeros-unicos  */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.TZ = "America/Recife";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-numeros-unicos.db");
process.env.JWT_SECRET = "teste";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }

const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
const P = await import("../src/services/pipelines.js");
const C = await import("../src/services/conversao.js");
const PA = await import("../src/services/painel.js");
const PG = await import("../src/services/painel-geral.js");
const S = await import("../src/services/score.js");

const org = "org_nu";
db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(org, "Casa", "NU-1", Date.now());
const user = (nome, role) => { const id = "u_" + nome.toLowerCase();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
    VALUES (?,?,?,?,'x',?,1,?,'ativo')`).run(id, org, nome, nome.toLowerCase() + "@nu.com", role, Date.now());
  return id; };
const vero = user("Veronica", "corretor"), joao = user("Joao", "corretor");

const DIA = 86400000;
const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
const iso = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const ini = hoje.getTime() - 10 * DIA, fim = hoje.getTime() - DIA;
const PERIODO = { de: iso(ini), ate: iso(fim) };
const DE = ini, ATE = new Date(fim).setHours(23, 59, 59, 999);
const NO = (d, h = 10) => ini + d * DIA + h * 3600000;      // dentro do período
const ANTES = ini - 20 * DIA;                               // antes do período

function funil(nome, etapas) {
  const pl = P.criarPipeline(org, { name: nome });
  const e = {};
  for (const [n, conv, tipo, entrada] of etapas)
    e[n] = P.criarEtapa(org, pl.pipeline.id, { name: n, counts_as_conversion: !!conv, status_type: tipo || "aberto",
      entrada_comercial: !!entrada }).etapa.id;
  return { id: pl.pipeline.id, e };
}
const BRACO = funil("Braço Externo", [["Lead", 1, null, 1], ["Atendimento Qualificado", 1], ["Agendamento", 1],
  ["Visita", 1], ["Proposta", 1], ["Venda", 1, "ganho"], ["Perdido", 0, "perdido"]]);
const COMERCIAL = funil("Comercial", [["Novo", 1, null, 1], ["Qualificado", 1], ["Agendamento", 1], ["Visita", 1],
  ["Venda", 1, "ganho"]]);
const SEMFLAG = funil("Locação", [["Novo"], ["Qualificado"], ["Agendado"], ["Visita realizada"], ["Locado", 0, "ganho"]]);

let seq = 0;
function lead(F, etapa, criado, dono) {
  const id = "l_" + (++seq);
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,stage,stage_id,pipeline_id,assigned_to,assigned_at,created_at,stage_entered_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, org, "Lead " + seq, "558799" + String(seq).padStart(6, "0"), etapa,
    F.e[etapa], F.id, dono, criado, criado, criado);
  return id;
}
function mover(F, id, etapa, t, venda = false) {
  const l = db.prepare("SELECT stage, stage_id, pipeline_id FROM leads WHERE id = ?").get(id);
  db.prepare(`INSERT INTO lead_etapas (id,org_id,lead_id,de,para,motivo,created_at,de_stage_id,para_stage_id,etapa_fonte)
    VALUES (?,?,?,?,?,'mao',?,?,?,'gravado')`).run("le_" + randomUUID(), org, id, l.stage, etapa, t, l.stage_id, F.e[etapa]);
  db.prepare("UPDATE leads SET stage = ?, stage_id = ?, pipeline_id = ?, stage_entered_at = ? WHERE id = ?").run(etapa, F.e[etapa], F.id, t, id);
  if (venda) db.prepare("UPDATE leads SET sale_value = 300000, sale_date = ? WHERE id = ?").run(t, id);
}

// 1. Nasce direto em "Atendimento Qualificado" (catraca/roleta/cadastro na mão).
lead(BRACO, "Atendimento Qualificado", NO(1), vero);
// 2. Agendou no Comercial antes do período; agenda de novo no Braço no período.
const l2 = lead(COMERCIAL, "Novo", ANTES, vero);
mover(COMERCIAL, l2, "Agendamento", ANTES + DIA);
mover(BRACO, l2, "Agendamento", NO(2));
// 3. Pula de Lead direto para Agendamento.
const l3 = lead(BRACO, "Lead", NO(1), vero); mover(BRACO, l3, "Agendamento", NO(3));
// 4. Qualificado antes do período, visita no período.
const l4 = lead(BRACO, "Lead", ANTES, vero); mover(BRACO, l4, "Atendimento Qualificado", ANTES + DIA);
mover(BRACO, l4, "Visita", NO(4));
// 5. Venda no período.
const l5 = lead(BRACO, "Lead", NO(1), vero); mover(BRACO, l5, "Proposta", NO(2)); mover(BRACO, l5, "Venda", NO(5), true);
// 6. João, num funil sem etapa marcada como conversão.
const l6 = lead(SEMFLAG, "Novo", NO(1), joao); mover(SEMFLAG, l6, "Agendado", NO(2));
// 7. João no Braço também, qualificado no período.
const l7 = lead(BRACO, "Lead", NO(1), joao); mover(BRACO, l7, "Atendimento Qualificado", NO(3));

const linha = (r, nome) => (r.linhas.find(l => l.name === nome) || { chegaram: 0 }).chegaram;
const atv = (f) => Object.fromEntries(PG.visaoGeral(org, { ...PERIODO, ...f }).funil_atividade.map(p => [p.id, p.valor]));

console.log("1. Veronica (só no Braço Externo): cartão = Score = Painel = funil");
const fv = C.funilDeConversao(org, BRACO.id, { ...PERIODO, responsavel: vero });
const mk = S.marcosDaPessoa(org, vero, DE, ATE);
const pv = atv({ responsavel: vero });
const kv = PG.visaoGeral(org, { ...PERIODO, responsavel: vero }).kpis;
const funilV = { q: linha(fv, "Atendimento Qualificado"), a: linha(fv, "Agendamento"), v: linha(fv, "Visita"), p: linha(fv, "Proposta") };
console.log(`   funil ${JSON.stringify(funilV)} · cartões ${mk.qualificados}/${mk.agendados}/${mk.visitas}/${mk.propostas}`);
assert.deepEqual([mk.qualificados, mk.agendados, mk.visitas, mk.propostas], [funilV.q, funilV.a, funilV.v, funilV.p], "cartões = funil");
assert.deepEqual([pv.qualificadas, pv.visita_agendada, pv.visita_realizada, pv.proposta], [funilV.q, funilV.a, funilV.v, funilV.p], "Painel = funil");
assert.equal(kv.qualificados.atual, funilV.q); assert.equal(kv.agendamentos.atual, funilV.a);
assert.equal(kv.visitas.atual, funilV.v); assert.equal(kv.propostas.atual, funilV.p);
assert.equal(PA.painel(org, { ...PERIODO, responsavel: vero }).atendimento.qualificados, funilV.q, "Visão geral = funil");
// O nascimento qualificado conta; o agendamento no Braço conta mesmo tendo agendado no Comercial antes.
assert.equal(funilV.q, 5, "nasceu qualificado, entrou no funil agendado, pulou, visitou, vendeu — sem buraco, todos qualificados no período");
assert.equal(funilV.a, 4, "inclusive quem já tinha agendado em outro funil");

console.log("2. João, num funil sem degrau marcado: conta pelo nome da etapa, e o funil mostra o mesmo");
const fl = C.funilDeConversao(org, SEMFLAG.id, { ...PERIODO, responsavel: joao });
assert.ok(fl.avisos.some(a => /pelo nome/.test(a)), "o funil avisa que está usando o nome das etapas");
const mkJ = S.marcosDaPessoa(org, joao, DE, ATE);
assert.equal(linha(fl, "Agendado"), 1);
assert.equal(mkJ.agendados, 1);
assert.equal(mkJ.qualificados, 2, "um no funil de locação (pulado) + um no Braço");

console.log("3. A imobiliária inteira: Painel = Visão geral = soma dos funis sem repetir o lead");
const casa = atv({});
const somaJV = (k) => S.marcosDaPessoa(org, vero, DE, ATE)[k] + S.marcosDaPessoa(org, joao, DE, ATE)[k];
assert.equal(casa.qualificadas, somaJV("qualificados"));
assert.equal(casa.visita_agendada, somaJV("agendados"));
assert.equal(casa.visita_realizada, somaJV("visitas"));
assert.equal(PA.painel(org, PERIODO).atendimento.qualificados, casa.qualificadas);
const kc = PG.visaoGeral(org, PERIODO).kpis;
assert.equal(kc.qualificados.atual, casa.qualificadas);
console.log(`   casa: ${casa.qualificadas} qualificados · ${casa.visita_agendada} agendados · ${casa.visita_realizada} visitas · ${casa.proposta} propostas · ${casa.venda} venda`);

console.log("4. Sem buraco: nenhum degrau tem menos que o de baixo");
for (const x of [pv, casa]) {
  assert.ok(x.qualificadas >= x.visita_agendada && x.visita_agendada >= x.visita_realizada
    && x.visita_realizada >= x.proposta && x.proposta >= x.venda, JSON.stringify(x));
}

console.log("5. Etapa marcada \"Conta como Qualificado\" (Chiabai: qualificado é quem entra em Atendimento)");
const CHIABAI = funil("Chiabai", [["Novo", 1, null, 1], ["Atendimento", 1], ["Visita", 1], ["Vendido", 1, "ganho"]]);
const l8 = lead(CHIABAI, "Novo", NO(1), joao); mover(CHIABAI, l8, "Atendimento", NO(4));
const antes = S.marcosDaPessoa(org, joao, DE, ATE).qualificados;
assert.ok(!P.editarEtapa(org, CHIABAI.e["Atendimento"], { marco: "qualificado" }).erro);
assert.equal(P.etapaPorId(org, CHIABAI.e["Atendimento"]).marco, "qualificado");
const depois = S.marcosDaPessoa(org, joao, DE, ATE).qualificados;
assert.equal(depois, antes + 1, "entrar em Atendimento passou a contar como qualificado");
assert.equal(linha(C.funilDeConversao(org, CHIABAI.id, { ...PERIODO, responsavel: joao }), "Atendimento"), 1);
assert.equal(atv({ responsavel: joao }).qualificadas, depois, "Painel = cartão");
assert.ok(P.editarEtapa(org, CHIABAI.e["Atendimento"], { marco: "outra coisa" }).erro, "valor fora da lista é recusado");
P.editarEtapa(org, CHIABAI.e["Atendimento"], { marco: null });
assert.equal(S.marcosDaPessoa(org, joao, DE, ATE).qualificados, antes, "vazio volta à regra do nome");

console.log("6. Atendimento marcada como Qualificado ANTES do início comercial marcado ainda conta");
const CHI2 = funil("Chiabai 2", [["Lead"], ["Atendimento"], ["Visita", 1, null, 1], ["Vendido", 1, "ganho"]]);
const l9 = lead(CHI2, "Lead", NO(1), joao); mover(CHI2, l9, "Atendimento", NO(4));
const antes2 = S.marcosDaPessoa(org, joao, DE, ATE).qualificados;
P.editarEtapa(org, CHI2.e["Atendimento"], { marco: "qualificado" });
assert.equal(S.marcosDaPessoa(org, joao, DE, ATE).qualificados, antes2 + 1, "a etapa com marco escolhido não some do funil");

console.log("7. Atendimento marcada como Qualificado num funil de SDR também conta (e só ela)");
const SDR = funil("SDR Chiabai", [["Inbox"], ["Atendimento"], ["Lead qualificado", 1, "ganho"]]);
db.prepare("UPDATE pipelines SET type = 'sdr' WHERE id = ?").run(SDR.id);
const l10 = lead(SDR, "Inbox", NO(1), joao); mover(SDR, l10, "Atendimento", NO(4));
const antes3 = S.marcosDaPessoa(org, joao, DE, ATE).qualificados;
P.editarEtapa(org, SDR.e["Atendimento"], { marco: "qualificado" });
assert.equal(S.marcosDaPessoa(org, joao, DE, ATE).qualificados, antes3 + 1, "SDR com marco escolhido entra na conta");

console.log("8. Qualificado que volta para antes de Atendimento deixa de contar — em todas as telas");
const CHI3 = funil("Chiabai 3", [["Lead", 0, null, 1], ["Atendimento"], ["Visita", 1], ["Vendido", 1, "ganho"]]);
P.editarEtapa(org, CHI3.e["Atendimento"], { marco: "qualificado" });
const ana = "u_ana8";
db.prepare("INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status) VALUES (?,?,?,?,'x','corretor',1,?,'ativo')").run(ana, org, "Ana", "ana8@x", Date.now());
const qs = [1, 2, 3].map(() => { const id = lead(CHI3, "Lead", NO(1), ana); mover(CHI3, id, "Atendimento", NO(2)); return id; });
mover(CHI3, qs[1], "Visita", NO(3));                       // seguiu em frente: continua qualificado
const conta = () => ({
  cartao: S.marcosDaPessoa(org, ana, DE, ATE).qualificados,
  painel: atv({ responsavel: ana }).qualificadas,
  funil: linha(C.funilDeConversao(org, CHI3.id, { ...PERIODO, responsavel: ana }), "Atendimento"),
  kpi: PG.visaoGeral(org, { ...PERIODO, responsavel: ana }).kpis.qualificados.atual,
  meta: PG.metasDoPeriodo(org, ana, DE, ATE).itens.find(i => i.campo === "qualificados").realizado,
});
let c8 = conta();
assert.deepEqual(c8, { cartao: 3, painel: 3, funil: 3, kpi: 3, meta: 3 }, JSON.stringify(c8));
mover(CHI3, qs[0], "Lead", NO(4));                         // voltou para antes
c8 = conta();
assert.deepEqual(c8, { cartao: 2, painel: 2, funil: 2, kpi: 2, meta: 2 }, "voltou para Lead: 3 → 2 em todas as telas " + JSON.stringify(c8));
mover(CHI3, qs[0], "Atendimento", NO(5));                  // voltou a ser qualificado
assert.equal(conta().cartao, 3, "entrou de novo em Atendimento: conta de novo");

console.log("\nTudo certo ✅ — um número, uma conta.");
process.exit(0);
