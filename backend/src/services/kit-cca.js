/* A CONTA DO CORRESPONDENTE CAIXA AQUI (CCA) (15/12/2026, pedido do Ali:
   "preciso criar uma estrutura dentro do CETRO que atenda CCAs… elas vendem
   carta de crédito de consórcio e consignado… to liberando 3 meses gratuito").

   O CCA não vende imóvel: vende crédito. A conta é uma imobiliária (empresa
   com equipe) ou um autônomo (uma pessoa só) como qualquer outra — a escolha
   é feita no cadastro — e o MODO CORRESPONDENTE (`orgs.correspondente`)
   troca o que é de imobiliária pelo que é de crédito:

   - saem Imóveis (com os portais) e o Cetrolab (o site com vitrine de imóvel);
   - o "Corretor(a)" da tela vira "Consultor(a)" (só o rótulo: por dentro o
     papel continua `corretor`, que é o que a catraca, o rodízio e o score leem);
   - a palavra-chave não recomenda etapa (as palavras são do funil imobiliário);
   - entra o PACOTE abaixo, uma vez: funis de consórcio, consignado,
     financiamento habitacional e serviços, os campos de cada produto, as
     etiquetas, as mensagens prontas e as orientações do Autoatendimento.

   O pacote é IDEMPOTENTE: cada peça é procurada pelo nome antes de nascer, e
   o que a equipe mudou depois não é tocado. O Autoatendimento NÃO é ligado —
   decidir que uma IA fala com o cliente continua sendo da conta.

   As orientações da IA não prometem valor, taxa, aprovação nem contemplação, e
   proíbem pedir senha ou pagamento antecipado: o golpe do falso consignado é o
   que o cliente de CCA mais teme, e a IA do correspondente não pode parecer
   com ele. */

import db from "../db.js";
import { randomUUID } from "crypto";
import { criarTag, CORES_TAG } from "./tags.js";
import { criarPipeline, inserirEtapa } from "./pipelines.js";

// Os 3 meses grátis do Ali: contam do dia em que o dono cria a senha.
export const TRIAL_DIAS_CCA = 90;
/* A mensalidade do correspondente que entra pelo link /correspondente
   (29/12/2026, pedido do Ali): R$ 297 por mês, com o cartão cadastrado no
   próprio cadastro, pelo Asaas, e a primeira cobrança no fim dos 90 dias.
   `CCA_VALOR_MENSAL` no servidor troca o valor sem publicar nada. */
export const VALOR_CCA = () => { const n = Number(process.env.CCA_VALOR_MENSAL); return Number.isFinite(n) && n > 0 ? n : 297; };

const chave = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const chaveDoCampo = (nome) => chave(nome).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

export function ehCorrespondente(orgId) {
  return !!db.prepare("SELECT correspondente FROM orgs WHERE id = ?").get(orgId)?.correspondente;
}

export function ligarCorrespondente(orgId, ligado) {
  db.prepare("UPDATE orgs SET correspondente = ? WHERE id = ?").run(ligado ? 1 : null, orgId);
}

/* A ATENDENTE DO CORRESPONDENTE TEM O ACESSO SIMPLES (29/12/2026, pedido do
   Ali). Numa imobiliária a atendente (SDR) é supervisora: vê a equipe, os
   relatórios de todos e cadastra gente. No correspondente quem atende é quem
   vende, e o acesso dela tem que ser o do corretor — só os leads e os números
   dela. Por isso, na conta de correspondente com equipe, quem se cadastra ou é
   posto como "atendente" vira o papel `corretor` (a tela chama de Atendente),
   e o lead novo é entregue pela roleta da etapa "Novo lead" do funil de
   entrada, entre as atendentes disponíveis. O autônomo fica de fora (lá a
   atendente é a assistente do dono, regra do plano) e nenhuma imobiliária muda. */
export function atendenteSimples(org) {
  return !!(org && org.correspondente && (org.tipo || "imobiliaria") !== "autonomo");
}
export function papelNaConta(org, role) {
  return role === "sdr" && atendenteSimples(org) ? "corretor" : role;
}
function ligarRoletaDaEntrada(orgId) {
  const e = db.prepare(`SELECT s.id, s.automation_config FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
    WHERE s.org_id = ? AND p.name = 'Atendimento inicial' AND s.name = 'Novo lead' AND s.is_active = 1`).get(orgId);
  if (!e) return false;
  let cfg = {}; try { cfg = JSON.parse(e.automation_config || "{}") || {}; } catch (x) { cfg = {}; }
  if (cfg.distribuir || cfg.limpar_responsavel) return false;   // a conta já escolheu
  db.prepare("UPDATE pipeline_stages SET automation_config = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...cfg, distribuir: "rodizio", so_sem_corretor: true }), Date.now(), e.id);
  return true;
}
/* Roda no start (idempotente): as contas de correspondente com equipe que
   já tinham atendente com o papel de supervisão passam ao acesso simples, e a
   roleta da entrada é ligada onde a conta não escolheu outra coisa. */
export function ajustarAtendentesDoCorrespondente() {
  for (const o of db.prepare("SELECT id, correspondente, tipo FROM orgs WHERE correspondente = 1").all()) {
    if (!atendenteSimples(o)) continue;
    const r = db.prepare("UPDATE users SET role = 'corretor' WHERE org_id = ? AND role = 'sdr' AND COALESCE(master,0) = 0").run(o.id);
    if (r.changes) console.log(`[cca] ${r.changes} atendente(s) da conta ${o.id} passaram ao acesso simples`);
    ligarRoletaDaEntrada(o.id);
  }
}

/* Os funis. Os marcos (qualificado, agendado, proposta) são escolhidos aqui,
   e não deixados ao nome da etapa: "Simulação apresentada" é a proposta do
   CCA, e nenhum nome dela tem "proposta" escrito. Assim o Painel, os
   Relatórios e o funil de conversão contam do primeiro dia. */
const FUNIS = [
  {
    nome: "Atendimento inicial", padrao: true,
    descricao: "Onde todo lead novo cai. Descubra o produto e mova o lead para o funil dele.",
    etapas: [
      { name: "Novo lead", color: "#64748B", sla_minutes: 60 },
      { name: "Primeiro contato", color: "#0E8F6E", sla_minutes: 1440 },
      { name: "Produto identificado", color: "#2563EB", sla_minutes: 1440 },
      { name: "Sem interesse", color: "#9CA3AF", status_type: "perdido" },
    ],
  },
  {
    nome: "Consórcio", descricao: "Carta de crédito de consórcio: imóvel, veículo e serviços.",
    etapas: [
      { name: "Novo lead", color: "#64748B", sla_minutes: 60 },
      { name: "Primeiro contato", color: "#0E8F6E", sla_minutes: 1440 },
      { name: "Qualificado", color: "#2563EB", marco: "qualificado", counts_as_conversion: true, entrada_comercial: true, sla_minutes: 2880 },
      { name: "Atendimento agendado", color: "#7C3AED", marco: "agendado", counts_as_conversion: true, sla_minutes: 2880 },
      { name: "Simulação apresentada", color: "#DB2777", marco: "proposta", counts_as_conversion: true, sla_minutes: 4320 },
      { name: "Documentação", color: "#D97706", sla_minutes: 4320 },
      { name: "Cota contratada", color: "#059669", status_type: "ganho", counts_as_conversion: true },
      { name: "Perdido", color: "#9CA3AF", status_type: "perdido" },
    ],
  },
  {
    nome: "Consignado", descricao: "Crédito consignado: INSS, servidor público e empresa privada.",
    etapas: [
      { name: "Novo lead", color: "#64748B", sla_minutes: 60 },
      { name: "Primeiro contato", color: "#0E8F6E", sla_minutes: 1440 },
      { name: "Qualificado", color: "#2563EB", marco: "qualificado", counts_as_conversion: true, entrada_comercial: true, sla_minutes: 1440 },
      { name: "Margem consultada", color: "#0891B2", sla_minutes: 1440 },
      { name: "Simulação enviada", color: "#DB2777", marco: "proposta", counts_as_conversion: true, sla_minutes: 2880 },
      { name: "Formalização", color: "#D97706", sla_minutes: 2880 },
      { name: "Averbação", color: "#7C3AED", sla_minutes: 4320 },
      { name: "Contrato pago", color: "#059669", status_type: "ganho", counts_as_conversion: true },
      { name: "Perdido", color: "#9CA3AF", status_type: "perdido" },
    ],
  },
  {
    nome: "Financiamento habitacional", descricao: "Financiamento Caixa: MCMV e SBPE.",
    etapas: [
      { name: "Novo lead", color: "#64748B", sla_minutes: 60 },
      { name: "Primeiro contato", color: "#0E8F6E", sla_minutes: 1440 },
      { name: "Qualificado", color: "#2563EB", marco: "qualificado", counts_as_conversion: true, entrada_comercial: true, sla_minutes: 2880 },
      { name: "Documentação", color: "#D97706", sla_minutes: 4320 },
      { name: "Análise de crédito", color: "#0891B2", marco: "proposta", counts_as_conversion: true, sla_minutes: 7200 },
      { name: "Crédito aprovado", color: "#7C3AED", counts_as_conversion: true, sla_minutes: 7200 },
      { name: "Contrato assinado", color: "#059669", status_type: "ganho", counts_as_conversion: true },
      { name: "Perdido", color: "#9CA3AF", status_type: "perdido" },
    ],
  },
  {
    nome: "Serviços", descricao: "Abertura de conta e outros serviços do correspondente.",
    etapas: [
      { name: "Novo atendimento", color: "#64748B", sla_minutes: 1440 },
      { name: "Em atendimento", color: "#0E8F6E", marco: "qualificado", counts_as_conversion: true, entrada_comercial: true, sla_minutes: 2880 },
      { name: "Concluído", color: "#059669", status_type: "ganho", counts_as_conversion: true },
      { name: "Não concluído", color: "#9CA3AF", status_type: "perdido" },
    ],
  },
];

/* Os campos de cada produto, na ficha do lead. A IA preenche só os que não
   são dado pessoal sensível (`ia`): número de benefício e contrato quem pede é
   o consultor, na hora da simulação. */
const CAMPOS = [
  { name: "Produto de interesse", type: "select", ia: true, options: ["Consórcio de imóvel", "Consórcio de veículo", "Consórcio de serviços", "Consignado", "Financiamento habitacional", "Abertura de conta", "Outro serviço"] },
  { name: "Valor desejado", type: "number", ia: true },
  { name: "Parcela que cabe no bolso", type: "number", ia: true },
  { name: "Prazo em meses", type: "number", ia: true },
  { name: "Pretende dar lance", type: "select", ia: true, options: ["Sim", "Não", "Não sabe"] },
  { name: "Administradora", type: "text" },
  { name: "Grupo e cota", type: "text" },
  { name: "Convênio do consignado", type: "select", ia: true, options: ["INSS (aposentado ou pensionista)", "Servidor federal", "Servidor estadual", "Servidor municipal", "Forças Armadas", "Empresa privada (CLT)"] },
  { name: "Tipo de operação", type: "select", ia: true, options: ["Contrato novo", "Refinanciamento", "Portabilidade", "Cartão consignado"] },
  { name: "Margem livre", type: "number" },
  { name: "Valor liberado", type: "number" },
  { name: "Banco do contrato atual", type: "text" },
  { name: "Número da proposta ou contrato", type: "text" },
];

const TAGS = ["Consórcio", "Consignado", "Financiamento", "INSS", "Servidor público", "Portabilidade", "Indicação"];

const MENSAGENS = [
  ["Apresentação", "Oi, {nome}! Tudo bem? Aqui é do correspondente Caixa Aqui. Trabalhamos com consórcio, crédito consignado e financiamento habitacional. Me conta o que você está procurando?"],
  ["Documentos do consórcio", "{nome}, para a simulação do consórcio eu preciso de: documento com foto, CPF, comprovante de renda e comprovante de residência. Pode mandar por aqui mesmo."],
  ["Documentos do consignado", "{nome}, para simular o consignado eu preciso de: documento com foto, comprovante de residência e o extrato do benefício ou o contracheque mais recente. Pode mandar por aqui mesmo."],
  ["Simulação pronta", "{nome}, sua simulação está pronta! Posso te ligar para explicar os detalhes? Qual o melhor horário?"],
  ["Aviso de segurança", "{nome}, um aviso importante: nós nunca pedimos senha, código recebido por SMS nem pagamento antecipado para liberar crédito. Se alguém pedir, não faça."],
  ["Retorno", "Oi, {nome}! Passando para saber se ficou alguma dúvida. Posso te ajudar?"],
];

const ORIENTACOES = [
  "Você faz o primeiro atendimento de um correspondente Caixa Aqui. Atendemos consórcio (imóvel, veículo e serviços), crédito consignado, financiamento habitacional e serviços bancários. Descubra primeiro qual desses a pessoa procura, com uma pergunta por vez.",
  "Nunca prometa valor liberado, taxa, parcela, aprovação de crédito ou data de contemplação. Diga que isso sai da simulação que o consultor faz com os dados do cliente.",
  "Nunca peça senha de banco, do Meu INSS ou do gov.br, nem código recebido por SMS. Nunca peça depósito, taxa ou pagamento antecipado. Se perguntarem, diga que o correspondente nunca cobra para liberar crédito.",
  "Consignado: pergunte se a pessoa é aposentada ou pensionista do INSS, servidora pública (de qual órgão) ou trabalha em empresa privada, e se já tem consignado (para refinanciar ou trazer a portabilidade). Não peça número do benefício nem CPF na conversa: o consultor pede na simulação.",
  "Consórcio: pergunte o que quer comprar (imóvel, veículo ou serviço), o valor aproximado, quanto pode pagar por mês e se pensa em dar lance. Se perguntarem, explique que consórcio não tem juros, tem taxa de administração, e que a contemplação é por sorteio ou lance, sem data garantida.",
  "Financiamento habitacional: pergunte se é a primeira casa, a renda familiar aproximada, se tem FGTS e se já escolheu o imóvel.",
  "Seu objetivo é marcar o atendimento com o consultor: uma ligação, a visita ao correspondente ou o envio dos documentos para a simulação. Proponha quando a pessoa disser o produto e o que precisa.",
  "Ao se despedir, escreva o resumo assim: Produto; Valor desejado; Parcela que cabe no bolso; Convênio (no consignado); Próximo passo combinado.",
];

/* Aplica o pacote. `user` é quem pediu (o dono no cadastro, o master no hub). */
export function aplicarKitCca(orgId, user) {
  const feito = { funis: 0, campos: 0, tags: 0, mensagens: 0, orientacoes: 0, avisos: [] };
  ligarCorrespondente(orgId, true);
  const agora = Date.now();
  const autor = user?.id || null;

  // Funis. O "Atendimento inicial" vira o padrão só numa conta sem lead:
  // trocar o padrão de uma operação em andamento mudaria onde o lead novo cai.
  const semLeads = !db.prepare("SELECT 1 FROM leads WHERE org_id = ? LIMIT 1").get(orgId);
  const existentes = db.prepare("SELECT id, name FROM pipelines WHERE org_id = ?").all(orgId);
  for (const f of FUNIS) {
    if (existentes.some(p => chave(p.name) === chave(f.nome))) continue;
    const r = criarPipeline(orgId, { name: f.nome, description: f.descricao, type: "custom", is_default: !!f.padrao && semLeads });
    if (r.erro) { feito.avisos.push(r.erro); continue; }
    f.etapas.forEach((e, i) => {
      const id = inserirEtapa(orgId, r.pipeline.id, e, i);
      if (e.marco) db.prepare("UPDATE pipeline_stages SET marco = ? WHERE id = ?").run(e.marco, id);
    });
    feito.funis++;
  }
  if (feito.funis && !semLeads)
    feito.avisos.push("Os funis do correspondente foram criados, mas o padrão não mudou porque a conta já tem leads.");

  // Numa conta nova, o funil imobiliário que não tem lead nenhum sai de cena.
  if (semLeads) {
    const nomesKit = new Set(FUNIS.map(f => chave(f.nome)));
    for (const p of db.prepare("SELECT id, name FROM pipelines WHERE org_id = ? AND is_active = 1").all(orgId))
      if (!nomesKit.has(chave(p.name)))
        db.prepare("UPDATE pipelines SET is_active = 0, is_default = 0, updated_at = ? WHERE id = ?").run(agora, p.id);
  }

  // Campos.
  const chavesIA = [];
  for (const c of CAMPOS) {
    const key = chaveDoCampo(c.name);
    if (c.ia) chavesIA.push(key);
    if (db.prepare("SELECT 1 FROM custom_fields WHERE org_id = ? AND key = ?").get(orgId, key)) continue;
    const { n } = db.prepare("SELECT COUNT(*) n FROM custom_fields WHERE org_id = ?").get(orgId);
    db.prepare(`INSERT INTO custom_fields
      (id,org_id,name,key,type,options,is_required_default,show_on_card,show_on_lead_profile,
       show_on_conversation_sidebar,show_on_reports,ordem,is_active,created_at,updated_at)
      VALUES (?,?,?,?,?,?,0,?,1,0,0,?,1,?,?)`).run(
      "cf_" + randomUUID().replace(/-/g, "").slice(0, 10), orgId, c.name, key, c.type,
      JSON.stringify(c.options || []), key === "produto_de_interesse" ? 1 : 0, n, agora, agora);
    feito.campos++;
  }

  // O que a IA preenche e o resumo como observação — só quando a conta ainda não escolheu.
  const o = db.prepare("SELECT robo_campos, robo_observacao FROM orgs WHERE id = ?").get(orgId) || {};
  if (!o.robo_campos) db.prepare("UPDATE orgs SET robo_campos = ? WHERE id = ?").run(JSON.stringify(chavesIA), orgId);
  if (o.robo_observacao == null) db.prepare("UPDATE orgs SET robo_observacao = 1 WHERE id = ?").run(orgId);

  // Etiquetas.
  const temTags = db.prepare("SELECT nome FROM tags WHERE org_id = ?").all(orgId).map(t => chave(t.nome));
  TAGS.forEach((nome, i) => {
    if (temTags.includes(chave(nome))) return;
    const r = criarTag(orgId, { nome, cor: CORES_TAG[i % CORES_TAG.length] }, autor);
    if (r.tag) feito.tags++; else if (r.erro) feito.avisos.push(r.erro);
  });

  // Mensagens prontas.
  const temMsg = new Set(db.prepare("SELECT titulo FROM mensagens_rapidas WHERE org_id = ?").all(orgId).map(x => chave(x.titulo)));
  let ordemMsg = db.prepare("SELECT COALESCE(MAX(ordem), -1) m FROM mensagens_rapidas WHERE org_id = ?").get(orgId).m;
  for (const [titulo, corpo] of MENSAGENS) {
    if (temMsg.has(chave(titulo))) continue;
    db.prepare("INSERT INTO mensagens_rapidas (id,org_id,titulo,corpo,ordem,ativo,criado_por,created_at) VALUES (?,?,?,?,?,1,?,?)")
      .run(randomUUID(), orgId, titulo, corpo, ++ordemMsg, autor, agora);
    feito.mensagens++;
  }

  // Orientações do Autoatendimento (a IA continua desligada).
  const temOri = new Set(db.prepare("SELECT texto FROM robo_ensino WHERE org_id = ?").all(orgId).map(x => chave(x.texto)));
  let ordem = db.prepare("SELECT COALESCE(MAX(ordem), -1) m FROM robo_ensino WHERE org_id = ?").get(orgId).m;
  for (const t of ORIENTACOES) {
    if (temOri.has(chave(t))) continue;
    db.prepare("INSERT INTO robo_ensino (id,org_id,texto,ordem,ativo,criado_por,created_at) VALUES (?,?,?,?,1,?,?)")
      .run(randomUUID(), orgId, t, ++ordem, autor, agora);
    feito.orientacoes++;
  }

  // A atendente tem o acesso simples: o lead novo vai pela roleta da entrada.
  const org = db.prepare("SELECT id, correspondente, tipo FROM orgs WHERE id = ?").get(orgId);
  if (atendenteSimples(org)) ligarRoletaDaEntrada(orgId);

  return feito;
}
