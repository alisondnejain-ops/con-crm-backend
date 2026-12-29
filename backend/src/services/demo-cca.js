/* ===== A CONTA DE DEMONSTRAÇÃO DO CORRESPONDENTE BANCÁRIO (29/12/2026) =====

   Pedido do Ali para treinar as atendentes da ML (Maíra) antes de usarem a
   conta de verdade. É a mesma ideia de `services/demo.js` (a demo de
   imobiliária), numa conta de correspondente: `orgs.demo = 1` e
   `orgs.correspondente = 1`, com o pacote do correspondente aplicado
   (funis, campos, etiquetas, mensagens prontas, orientações da IA).

   Os LEADS e as CARTAS são apagados e recriados todo dia de madrugada (e no
   botão do hub), com todo horário calculado a partir de agora — senão o lead
   "aguardando há 20 minutos" vira um lead esquecido em uma semana. A org, a
   equipe (login fixo, senha fixa) e os funis ficam.

   Tudo aqui é inventado: nomes, telefones (5581 9000-0xxx) e valores. */
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import db from "../db.js";
import { aplicarKitCca } from "./kit-cca.js";
import { moverEtapa } from "./etapas.js";
import { ASSINATURA_ROBO } from "./robo.js";

export const ORG_ID_CCA = "org_demo_cca";
const SENHA = "Demo@2026";

const EQUIPE = [
  { id: "u_dcca_gestora", name: "Paula Mendes", email: "gestor@correspondentedemo.com.br", role: "adm", available: 0 },
  { id: "u_dcca_juliana", name: "Juliana Lopes", email: "atendente1@correspondentedemo.com.br", role: "corretor", available: 1 },
  { id: "u_dcca_beatriz", name: "Beatriz Souza", email: "atendente2@correspondentedemo.com.br", role: "corretor", available: 1 },
  { id: "u_dcca_carla", name: "Carla Ribeiro", email: "consultora1@correspondentedemo.com.br", role: "corretor", available: 1 },
  { id: "u_dcca_renata", name: "Renata Lima", email: "consultora2@correspondentedemo.com.br", role: "corretor", available: 1 },
];
const DONO = { gestora: EQUIPE[0].id, juliana: EQUIPE[1].id, beatriz: EQUIPE[2].id, carla: EQUIPE[3].id, renata: EQUIPE[4].id };

export const CREDENCIAIS_CCA = {
  senha: SENHA,
  gestor: EQUIPE[0].email,
  atendentes: [EQUIPE[1].email, EQUIPE[2].email],
  consultoras: [EQUIPE[3].email, EQUIPE[4].email],
};

/* Cria a conta e a equipe se não existirem, sem mexer no que já está lá. */
export function garantirContaDemoCca() {
  let org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(ORG_ID_CCA);
  if (!org) {
    db.prepare(`INSERT INTO orgs (id,name,adm_code,demo,created_at) VALUES (?,?,?,1,?)`)
      .run(ORG_ID_CCA, "Correspondente Demo", "CORRESPONDENTE-DEMO", Date.now());
    const hash = bcrypt.hashSync(SENHA, 10);
    for (const p of EQUIPE) {
      if (db.prepare("SELECT 1 FROM users WHERE id = ?").get(p.id)) continue;
      db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,status)
        VALUES (?,?,?,?,?,?,?,?,'ativo')`)
        .run(p.id, ORG_ID_CCA, p.name, p.email, hash, p.role, p.available, Date.now());
    }
    aplicarKitCca(ORG_ID_CCA, { id: EQUIPE[0].id });
    console.log("[demo] conta de demonstração do correspondente criada");
    org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(ORG_ID_CCA);
  }
  return org;
}

const h = (horas) => Date.now() - Math.round(horas * 3600000);
const fone = (i) => "5581" + String(90000100 + i);

/* `funil`/`etapa` pelo nome do pacote do correspondente (services/kit-cca.js).
   `c` são minutos atrás; q = cliente | equipe | robo. */
const LEADS = [
  { nome: "Antônio Carvalho", funil: "Atendimento inicial", etapa: "Novo lead", dono: null, criadoH: 0.3,
    conversas: [{ q: "cliente", m: 18, t: "Boa tarde! Vi o anúncio do consórcio de imóvel. Como funciona?" }] },
  { nome: "Luciana Ferraz", funil: "Atendimento inicial", etapa: "Novo lead", dono: "juliana", criadoH: 0.6,
    conversas: [{ q: "cliente", m: 35, t: "Oi, queria saber do consignado para aposentado" }] },
  { nome: "Marcos Vieira", funil: "Atendimento inicial", etapa: "Primeiro contato", dono: "beatriz", criadoH: 5, temp: "MORNO",
    conversas: [
      { q: "cliente", m: 290, t: "Olá, quero informações sobre carta de crédito para carro" },
      { q: "equipe", m: 280, t: "Oi, Marcos! Tudo bem? Aqui é a Beatriz. Você pensa em um carro de qual valor, mais ou menos?" },
      { q: "cliente", m: 270, t: "Uns 80 mil" },
    ], campos: { produto_de_interesse: "Consórcio de veículo", valor_desejado: 80000 } },
  { nome: "Rosângela Pires", funil: "Atendimento inicial", etapa: "Produto identificado", dono: "juliana", criadoH: 26, temp: "QUENTE",
    conversas: [
      { q: "cliente", m: 1550, t: "Bom dia, sou aposentada do INSS. Vocês fazem portabilidade?" },
      { q: "equipe", m: 1540, t: "Bom dia, Rosângela! Fazemos sim. Em qual banco está o seu contrato hoje?" },
      { q: "cliente", m: 1530, t: "No banco do meu cartão, pago 480 por mês" },
    ], campos: { produto_de_interesse: "Consignado", convenio_do_consignado: "INSS (aposentado ou pensionista)", tipo_de_operacao: "Portabilidade" },
    observacao: "Prefere ser chamada de manhã. Quer reduzir a parcela." },
  { nome: "Ricardo Souza", funil: "Atendimento inicial", etapa: "Primeiro contato", dono: null, criadoH: 9,
    roboEncerrado: true, conversas: [
      { q: "cliente", m: 540, t: "Boa noite, quanto fica uma carta de 300 mil para casa?" },
      { q: "robo", m: 539, t: "Boa noite! Que bom que você chamou 😊 Para eu te ajudar com o consórcio de imóvel: a carta seria para comprar, construir ou reformar?" },
      { q: "cliente", m: 535, t: "Para comprar um apartamento" },
      { q: "robo", m: 534, t: "Ótimo! E qual parcela por mês cabe hoje no seu orçamento, mais ou menos?" },
      { q: "cliente", m: 530, t: "Até 1.500" },
      { q: "robo", m: 529, t: "Anotado! Amanhã cedo uma consultora te chama com a simulação certinha para esse perfil. Boa noite!" },
    ], campos: { produto_de_interesse: "Consórcio de imóvel", valor_desejado: 300000, parcela_que_cabe_no_bolso: 1500 } },

  { nome: "Fernanda Duarte", funil: "Consórcio", etapa: "Qualificado", dono: "carla", criadoH: 30, temp: "QUENTE",
    conversas: [
      { q: "cliente", m: 1790, t: "Quero um consórcio de imóvel de 250 mil" },
      { q: "equipe", m: 1780, t: "Perfeito, Fernanda! Você pretende dar lance ou prefere esperar a contemplação por sorteio?" },
      { q: "cliente", m: 1770, t: "Tenho 40 mil para lance" },
    ], campos: { produto_de_interesse: "Consórcio de imóvel", valor_desejado: 250000, pretende_dar_lance: "Sim" },
    tarefa: { titulo: "Mandar a simulação com lance de 40 mil", horas: 3 } },
  { nome: "José Almeida", funil: "Consórcio", etapa: "Atendimento agendado", dono: "renata", criadoH: 52, temp: "MORNO",
    conversas: [
      { q: "cliente", m: 3100, t: "Pode ser amanhã às 10h na agência?" },
      { q: "equipe", m: 3090, t: "Pode sim, José! Fica agendado amanhã às 10h. Traga documento com foto e comprovante de renda." },
    ], campos: { produto_de_interesse: "Consórcio de veículo", valor_desejado: 120000 },
    tarefa: { titulo: "Atendimento presencial com o José", horas: 20 } },
  { nome: "Patrícia Gomes", funil: "Consórcio", etapa: "Simulação apresentada", dono: "carla", criadoH: 96, temp: "QUENTE",
    conversas: [
      { q: "equipe", m: 2900, t: "Patrícia, segue a simulação: carta de R$ 180.000, 200 meses, parcela de R$ 1.150. Ficou alguma dúvida?" },
      { q: "cliente", m: 2880, t: "Vou conversar com meu marido e te falo" },
    ], campos: { produto_de_interesse: "Consórcio de imóvel", valor_desejado: 180000, prazo_em_meses: 200 },
    tarefa: { titulo: "Retornar a Patrícia sobre a simulação", horas: -4 } },
  { nome: "Cláudio Moreira", funil: "Consórcio", etapa: "Documentação", dono: "renata", criadoH: 150,
    conversas: [
      { q: "cliente", m: 600, t: "Mandei os documentos por e-mail" },
      { q: "equipe", m: 590, t: "Recebi, Cláudio! Falta só o comprovante de residência." },
    ], campos: { produto_de_interesse: "Consórcio de serviços", administradora: "Caixa Consórcio" } },
  { nome: "Sônia Martins", funil: "Consórcio", etapa: "Cota contratada", dono: "carla", criadoH: 300,
    conversas: [{ q: "equipe", m: 4000, t: "Parabéns, Sônia! Sua cota foi contratada. Grupo 1520, cota 088." }],
    campos: { produto_de_interesse: "Consórcio de imóvel", grupo_e_cota: "1520 / 088" },
    venda: { valor: 220000, diasAtras: 3 } },

  { nome: "Edvaldo Santos", funil: "Consignado", etapa: "Margem consultada", dono: "renata", criadoH: 20, temp: "QUENTE",
    conversas: [
      { q: "equipe", m: 1100, t: "Edvaldo, consultei sua margem: você tem R$ 420 livres por mês." },
      { q: "cliente", m: 1090, t: "E quanto consigo pegar com isso?" },
    ], campos: { produto_de_interesse: "Consignado", convenio_do_consignado: "INSS (aposentado ou pensionista)", margem_livre: 420 } },
  { nome: "Maria do Carmo", funil: "Consignado", etapa: "Simulação enviada", dono: "carla", criadoH: 48,
    conversas: [{ q: "equipe", m: 2500, t: "Maria, a simulação ficou em R$ 15.000 em 84 parcelas de R$ 352. Posso seguir?" }],
    campos: { produto_de_interesse: "Consignado", valor_liberado: 15000 } },
  { nome: "Gilberto Ramos", funil: "Consignado", etapa: "Averbação", dono: "renata", criadoH: 120,
    conversas: [{ q: "equipe", m: 3000, t: "Gilberto, o contrato está em averbação. Assim que o banco liberar eu te aviso." }],
    campos: { produto_de_interesse: "Consignado", tipo_de_operacao: "Contrato novo" } },
  { nome: "Teresa Batista", funil: "Consignado", etapa: "Contrato pago", dono: "carla", criadoH: 260,
    conversas: [{ q: "equipe", m: 5000, t: "Teresa, o valor já caiu na sua conta. Qualquer coisa é só chamar!" }],
    campos: { produto_de_interesse: "Consignado", valor_liberado: 12000 },
    venda: { valor: 12000, diasAtras: 5 } },

  { nome: "Daniel e Larissa", funil: "Financiamento habitacional", etapa: "Documentação", dono: "renata", criadoH: 80, temp: "MORNO",
    conversas: [{ q: "cliente", m: 900, t: "Quais documentos precisamos para o Minha Casa Minha Vida?" }],
    campos: { produto_de_interesse: "Financiamento habitacional" },
    observacao: "Renda familiar de R$ 4.800. Têm FGTS." },
  { nome: "Otávio Nunes", funil: "Financiamento habitacional", etapa: "Análise de crédito", dono: "carla", criadoH: 200,
    conversas: [{ q: "equipe", m: 1500, t: "Otávio, sua proposta está em análise na Caixa. O prazo é de até 5 dias úteis." }],
    campos: { produto_de_interesse: "Financiamento habitacional" } },

  { nome: "Helena Costa", funil: "Serviços", etapa: "Em atendimento", dono: "beatriz", criadoH: 6,
    conversas: [{ q: "cliente", m: 330, t: "Queria abrir uma conta poupança" }] },
  { nome: "Vanderlei Prado", funil: "Consórcio", etapa: "Perdido", dono: "renata", criadoH: 400,
    conversas: [{ q: "cliente", m: 9000, t: "Desisti, vou deixar para o ano que vem" }] },
];

const CARTAS = [
  { codigo: "C-101", tipo: "imovel", administradora: "Caixa Consórcio", grupo: "1520", cota: "112", credito: 250000, parcela: 1380, prazo: 200, taxa_adm: 18, contemplada: 0, destaque: 1, descricao: "Carta para compra de imóvel residencial." },
  { codigo: "C-102", tipo: "imovel", administradora: "Caixa Consórcio", grupo: "1488", cota: "045", credito: 180000, parcela: 1120, prazo: 180, pagas: 36, taxa_adm: 17, entrada: 42000, contemplada: 1, destaque: 1, descricao: "Carta contemplada, pronta para usar." },
  { codigo: "C-103", tipo: "imovel", administradora: "Caixa Consórcio", grupo: "1533", cota: "009", credito: 400000, parcela: 2150, prazo: 220, taxa_adm: 18, contemplada: 0 },
  { codigo: "C-201", tipo: "veiculo", administradora: "Caixa Consórcio", grupo: "0870", cota: "031", credito: 80000, parcela: 1290, prazo: 72, taxa_adm: 15, contemplada: 0, destaque: 1, descricao: "Carro novo ou seminovo." },
  { codigo: "C-202", tipo: "veiculo", administradora: "Caixa Consórcio", grupo: "0861", cota: "077", credito: 60000, parcela: 1050, prazo: 70, pagas: 20, taxa_adm: 15, entrada: 15000, contemplada: 1 },
  { codigo: "C-301", tipo: "pesado", administradora: "Caixa Consórcio", grupo: "0412", cota: "018", credito: 300000, parcela: 3900, prazo: 100, taxa_adm: 14, contemplada: 0, descricao: "Caminhões e máquinas." },
  { codigo: "C-401", tipo: "servico", administradora: "Caixa Consórcio", grupo: "0215", cota: "054", credito: 20000, parcela: 610, prazo: 40, taxa_adm: 20, contemplada: 0, descricao: "Reforma, viagem, festa ou estudos." },
  { codigo: "C-104", tipo: "imovel", administradora: "Caixa Consórcio", grupo: "1477", cota: "101", credito: 220000, parcela: 1250, prazo: 200, taxa_adm: 18, contemplada: 0, situacao: "vendida" },
];

function limpar() {
  db.transaction(() => {
    const leads = "(SELECT id FROM leads WHERE org_id = ?)";
    for (const t of ["messages", "ligacoes", "lead_tags"])
      try { db.prepare(`DELETE FROM ${t} WHERE lead_id IN ${leads}`).run(ORG_ID_CCA); } catch (e) { /* tabela pode não existir */ }
    for (const t of ["tarefas", "observacoes", "lead_etapas", "leads", "cartas_credito"])
      db.prepare(`DELETE FROM ${t} WHERE org_id = ?`).run(ORG_ID_CCA);
  })();
}

const funilPorNome = (nome) => db.prepare("SELECT id FROM pipelines WHERE org_id = ? AND name = ?").get(ORG_ID_CCA, nome);
const etapaDo = (pipelineId, nome) => db.prepare(
  "SELECT id, name FROM pipeline_stages WHERE org_id = ? AND pipeline_id = ? AND name = ? AND is_active = 1").get(ORG_ID_CCA, pipelineId, nome);

function semearLead(spec, i, entrada) {
  const id = "l_dcca_" + i;
  const dono = spec.dono ? DONO[spec.dono] : null;
  const criado = h(spec.criadoH);
  db.prepare(`INSERT INTO leads (id,org_id,name,phone,origem,priority,priority_por,priority_em,qual_json,custom_fields,
      stage,assigned_to,created_at,pipeline_id,stage_id,stage_entered_at,last_interaction_at,source,assigned_at)
    VALUES (?,?,?,?,'WhatsApp',?,?,?,'{}',?, ?,?,?, ?,?,?,?, 'whatsapp',?)`)
    .run(id, ORG_ID_CCA, spec.nome, fone(i), spec.temp || null, spec.temp ? "mao" : null, spec.temp ? criado : null,
      JSON.stringify(spec.campos || {}), entrada.etapa.name, dono, criado,
      entrada.funil.id, entrada.etapa.id, criado, criado, dono ? criado : null);

  const funil = funilPorNome(spec.funil);
  const alvo = funil && etapaDo(funil.id, spec.etapa);
  if (alvo && alvo.id !== entrada.etapa.id)
    moverEtapa({ leadId: id, para: alvo.name, paraEtapaId: alvo.id, motivo: "mao", userId: dono, gatilhos: false });
  const entrouEtapa = h(spec.criadoH * 0.6);
  db.prepare("UPDATE leads SET stage_entered_at = ? WHERE id = ?").run(entrouEtapa, id);
  db.prepare(`UPDATE lead_etapas SET created_at = ?
    WHERE id = (SELECT id FROM lead_etapas WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1)`).run(entrouEtapa, id);

  const nomeDono = dono ? EQUIPE.find(p => p.id === dono).name.split(" ")[0] : "";
  let roboMsgs = 0, primeira = null;
  for (const c of spec.conversas || []) {
    const quando = Date.now() - Math.round(c.m * 60000);
    if (c.q === "cliente")
      db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at)
        VALUES (?,?,'in',NULL,NULL,?,?)`).run("m_dcca_" + randomUUID(), id, c.t, quando);
    else if (c.q === "robo") {
      db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at)
        VALUES (?,?,'out',NULL,?,?,?)`).run("m_dcca_" + randomUUID(), id, ASSINATURA_ROBO, c.t, quando);
      roboMsgs++;
    } else {
      db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at)
        VALUES (?,?,'out',?,?,?,?)`).run("m_dcca_" + randomUUID(), id, dono, nomeDono, c.t, quando);
      if (!primeira || quando < primeira) primeira = quando;
    }
  }
  if (roboMsgs) db.prepare("UPDATE leads SET robo_msgs = ?, robo_parado = ? WHERE id = ?").run(roboMsgs, spec.roboEncerrado ? 1 : 0, id);
  if (primeira) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(primeira, id);
  if (spec.tarefa)
    db.prepare(`INSERT INTO tarefas (id,org_id,lead_id,user_id,criado_por,titulo,quando,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run("t_dcca_" + randomUUID(), ORG_ID_CCA, id, dono, EQUIPE[0].id,
      spec.tarefa.titulo, Date.now() + Math.round(spec.tarefa.horas * 3600000), criado);
  if (spec.observacao)
    db.prepare(`INSERT INTO observacoes (id,org_id,lead_id,texto,autor_id,created_at) VALUES (?,?,?,?,?,?)`)
      .run("o_dcca_" + randomUUID(), ORG_ID_CCA, id, spec.observacao, EQUIPE[1].id, criado);
  if (spec.venda)
    db.prepare("UPDATE leads SET sale_value = ?, sale_date = ? WHERE id = ?").run(spec.venda.valor, h(spec.venda.diasAtras * 24), id);
}

function semearCartas() {
  const agora = Date.now();
  for (const c of CARTAS)
    db.prepare(`INSERT INTO cartas_credito (id,org_id,codigo,tipo,administradora,grupo,cota,credito,parcela,prazo,pagas,
        taxa_adm,entrada,contemplada,situacao,publicar_site,destaque,descricao,observacoes,criado_por,criado_em,atualizado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,NULL,?,?,?)`)
      .run("cc_dcca_" + c.codigo, ORG_ID_CCA, c.codigo, c.tipo, c.administradora, c.grupo, c.cota, c.credito, c.parcela,
        c.prazo, c.pagas ?? null, c.taxa_adm ?? null, c.entrada ?? null, c.contemplada, c.situacao || "disponivel",
        c.destaque ? 1 : 0, c.descricao || null, EQUIPE[0].id, agora, agora);
}

/* Apaga e recria leads e cartas. Roda de madrugada e no botão do hub. */
export function reseedDemoCca() {
  garantirContaDemoCca();
  const funil = funilPorNome("Atendimento inicial");
  const etapa = funil && etapaDo(funil.id, "Novo lead");
  if (!etapa) return { ok: false, erro: "A conta de demonstração do correspondente está sem o funil Atendimento inicial." };
  limpar();
  LEADS.forEach((spec, i) => semearLead(spec, i, { funil, etapa }));
  semearCartas();
  console.log(`[demo] correspondente recriado: ${LEADS.length} leads e ${CARTAS.length} cartas`);
  return { ok: true, leads: LEADS.length, cartas: CARTAS.length };
}

const CHAVE_ESTADO = "demo_cca_estado";
const HORA = Number(process.env.DEMO_RESEED_HORA ?? 4);
const diaDe = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

export function reseedDemoCcaSePassouDaHora(agora = Date.now()) {
  try {
    const l = db.prepare("SELECT valor FROM config_plataforma WHERE chave = ?").get(CHAVE_ESTADO);
    let estado = {}; try { estado = l ? JSON.parse(l.valor) : {}; } catch (e) { estado = {}; }
    const hoje = diaDe(agora);
    // Conta nova (sem lead nenhum) é semeada na hora, sem esperar a madrugada.
    const vazia = !db.prepare("SELECT 1 FROM leads WHERE org_id = ? LIMIT 1").get(ORG_ID_CCA);
    if (!vazia && (estado.ultimo_dia === hoje || new Date(agora).getHours() < HORA)) return;
    if (reseedDemoCca().ok)
      db.prepare(`INSERT INTO config_plataforma (chave,valor,atualizado_em) VALUES (?,?,?)
        ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em`)
        .run(CHAVE_ESTADO, JSON.stringify({ ultimo_dia: hoje }), Date.now());
  } catch (e) { console.error("[demo] correspondente:", e.message); }
}
