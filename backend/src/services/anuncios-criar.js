/* CRIAR CAMPANHA DE ANÚNCIO PELO CETRO (30/12/2026, pedido do Ali: "subir
   campanhas de anúncio diretamente pela ferramenta… para pessoas que não têm
   vivência com tráfego pago").

   Um passo a passo curto — página e formulário, onde e para quem, quanto por
   dia, foto e texto — que vira, na conta de anúncios do cliente, a estrutura
   completa da Meta: campanha (objetivo Leads), conjunto (verba, região,
   idade), imagem, criativo de formulário e anúncio. O lead que chega já cai
   pelo caminho de sempre (webhook → catraca do formulário → funil).

   PRECISA DA `ads_management`, que a Meta ainda não aprovou para o app. Até
   lá: o passo a passo funciona inteiro (páginas, formulários e cidades vêm da
   Meta com as permissões que já existem) e o botão Publicar diz que falta a
   aprovação. `META_CRIAR_CAMPANHAS=1` no Railway acrescenta a permissão ao
   botão "Continuar com o Facebook" — ligar só DEPOIS de adicionar o caso de
   uso de anúncios no app (sem ele, quem tem função no app recebe "escopos
   inválidos", como em 22/10/2026).

   TUDO NASCE PAUSADO NA CAMPANHA: o conjunto e o anúncio vão ativos, e quem
   liga a entrega é o botão "Ativar" da campanha. Assim nenhum real é gasto
   sem um segundo clique, depois de a pessoa ver o resumo.

   O DINHEIRO DO ANÚNCIO NUNCA PASSA PELO CETRO: é cobrado pela Meta no cartão
   da conta de anúncios do cliente.

   CONTA DE DEMONSTRAÇÃO (orgs.demo): não fala com a Meta. A página, os
   formulários e as cidades são de exemplo e "publicar" grava uma campanha
   marcada como simulada — é o que deixa apresentar a função numa reunião. */
import { randomUUID } from "crypto";
import db from "../db.js";
import { abrir } from "./cofre.js";
import { graph, formulariosDaPagina } from "./meta.js";

db.exec(`CREATE TABLE IF NOT EXISTS meta_campanhas (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  nome TEXT NOT NULL,
  page_id TEXT, page_nome TEXT,
  form_id TEXT, form_nome TEXT,
  conta_id TEXT,
  campaign_id TEXT, adset_id TEXT, creative_id TEXT, ad_id TEXT,
  verba_dia REAL, moeda TEXT,
  inicio INTEGER, fim INTEGER,
  status TEXT NOT NULL,
  resumo_json TEXT,
  criado_por TEXT, criado_em INTEGER NOT NULL,
  atualizado_em INTEGER
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_meta_campanhas_org ON meta_campanhas(org_id, criado_em)");

export class ErroCriar extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export const PERMISSAO = "ads_management";
export const criarNoPedido = () => process.env.META_CRIAR_CAMPANHAS === "1";

export const CTAS = {
  SIGN_UP: "Cadastre-se", LEARN_MORE: "Saiba mais", GET_QUOTE: "Pedir orçamento",
  APPLY_NOW: "Inscreva-se", CONTACT_US: "Fale conosco",
};
/* Categorias especiais da Meta: imóvel e crédito podem ter de ser declarados
   e aí o público fica mais limitado (sem idade, raio de no mínimo 25 km).
   Quem declara é o cliente; a Meta recusa o anúncio que deveria ter
   declarado e não declarou. */
export const CATEGORIAS = { "": "Nenhuma", HOUSING: "Imóveis", FINANCIAL_PRODUCTS_SERVICES: "Crédito e serviços financeiros" };
const SEM_CENTAVOS = new Set(["JPY", "KRW", "CLP", "PYG", "VND", "ISK", "HUF", "TWD", "COP", "IDR"]);
const MAX_IMG = 8 * 1024 * 1024;

const orgDemo = (orgId) => !!db.prepare("SELECT demo FROM orgs WHERE id = ?").get(orgId)?.demo;
const linhaAnuncios = (orgId) => db.prepare("SELECT * FROM meta_anuncios WHERE org_id = ?").get(orgId);

/* ===== O que a tela precisa saber antes de começar ===== */
export function estado(orgId) {
  const demo = orgDemo(orgId);
  const campanhas = db.prepare("SELECT * FROM meta_campanhas WHERE org_id = ? ORDER BY criado_em DESC LIMIT 50").all(orgId)
    .map(c => ({ ...c, resumo: c.resumo_json ? JSON.parse(c.resumo_json) : null, resumo_json: undefined }));
  if (demo) return { demo: true, pedida: true, concedida: true, conectado: true,
    conta: { id: "act_demo", nome: "Conta de anúncios (demonstração)", moeda: "BRL" },
    paginas: [{ page_id: "demo_pagina", nome: "Página da imobiliária (demonstração)" }], campanhas };
  const l = linhaAnuncios(orgId);
  const permissoes = l?.permissoes ? l.permissoes.split(",") : null;
  return {
    demo: false,
    pedida: criarNoPedido(),
    // Nulo = conectado antes de a lista ser guardada: ninguém sabe; a Meta diz ao publicar.
    concedida: permissoes ? permissoes.includes(PERMISSAO) : null,
    conectado: !!l?.user_token,
    vencido: !!(l?.token_expira && l.token_expira < Date.now()),
    conta: l?.conta_id ? { id: l.conta_id, nome: l.conta_nome, moeda: l.moeda } : null,
    paginas: db.prepare("SELECT page_id, nome FROM meta_paginas WHERE org_id = ? ORDER BY conectado_em").all(orgId),
    campanhas,
  };
}

function tokenDoUsuario(orgId) {
  const l = linhaAnuncios(orgId);
  const t = l && abrir(l.user_token);
  if (!t) throw new ErroCriar(409, "Conecte o Facebook em Configurações → Anúncios do Meta antes de criar uma campanha.");
  return { linha: l, token: t };
}
function paginaDaConta(orgId, pageId) {
  const p = db.prepare("SELECT page_id, nome, page_token FROM meta_paginas WHERE org_id = ? AND page_id = ?").get(orgId, String(pageId || ""));
  if (!p) throw new ErroCriar(404, "Esta página não está conectada a esta conta.");
  return p;
}

/* O erro da Meta em português. A Meta costuma mandar a frase pronta para a
   pessoa em error_user_msg; quando manda, ela vai junto. */
function traduzir(e) {
  if (e instanceof ErroCriar) return e;
  const detalhe = e.titulo ? " " + String(e.titulo).slice(0, 220) : "";
  if (e.codigo === 190) return new ErroCriar(409, "A conexão com o Facebook venceu. Conecte de novo em Configurações → Anúncios do Meta.");
  if (e.codigo === 10 || e.codigo === 200 || e.codigo === 294 || /permission|ads_management/i.test(e.message || ""))
    return new ErroCriar(403, "A Meta ainda não liberou a criação de campanhas para o CETRO (permissão ads_management)." + detalhe);
  if (e.codigo === 4 || e.codigo === 17 || e.codigo === 613) return new ErroCriar(429, "A Meta pediu uma pausa. Tente de novo em alguns minutos.");
  return new ErroCriar(502, "A Meta recusou: " + (e.titulo || String(e.message || "").slice(0, 220)));
}

/* ===== Listas para o passo a passo ===== */
const FORMS_DEMO = [{ id: "demo_form_1", nome: "Quero saber mais (demonstração)" }, { id: "demo_form_2", nome: "Simulação de financiamento (demonstração)" }];
export async function formularios(orgId, pageId) {
  if (orgDemo(orgId)) return FORMS_DEMO;
  const p = paginaDaConta(orgId, pageId);
  try {
    const lista = await formulariosDaPagina(p.page_id, abrir(p.page_token));
    return lista.filter(f => !f.status || f.status === "ACTIVE").map(f => ({ id: f.id, nome: f.nome }));
  } catch (e) { throw traduzir(e); }
}

const CIDADES_DEMO = [["Petrolina", "Pernambuco"], ["Juazeiro", "Bahia"], ["Recife", "Pernambuco"], ["Salvador", "Bahia"],
  ["Vila Velha", "Espírito Santo"], ["Vitória", "Espírito Santo"], ["São Paulo", "São Paulo"], ["Maragogi", "Alagoas"]]
  .map(([nome, regiao], i) => ({ key: "demo" + i, nome, regiao }));
export async function cidades(orgId, q) {
  const termo = String(q || "").trim().slice(0, 60);
  if (termo.length < 2) return [];
  if (orgDemo(orgId)) {
    const t = termo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return CIDADES_DEMO.filter(c => c.nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(t));
  }
  const { token } = tokenDoUsuario(orgId);
  try {
    const r = await graph("search", { token, params: { type: "adgeolocation", q: termo, location_types: ["city"], country_code: "BR", limit: 10 } });
    return (r.data || []).filter(c => c.key).map(c => ({ key: String(c.key), nome: c.name, regiao: c.region || null }));
  } catch (e) { throw traduzir(e); }
}

/* ===== Conferir o que veio da tela ===== */
const num = (v) => { const n = Number(String(v ?? "").replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
export function conferir(d = {}) {
  const nome = String(d.nome || "").trim().slice(0, 120);
  if (nome.length < 3) throw new ErroCriar(400, "Dê um nome à campanha.");
  if (!d.page_id) throw new ErroCriar(400, "Escolha a página do Facebook.");
  if (!d.form_id) throw new ErroCriar(400, "Escolha o formulário que o cliente vai preencher.");
  const categoria = Object.prototype.hasOwnProperty.call(CATEGORIAS, d.categoria || "") ? (d.categoria || "") : null;
  if (categoria === null) throw new ErroCriar(400, "Categoria especial inválida.");
  const cid = (Array.isArray(d.cidades) ? d.cidades : []).filter(c => c && c.key).slice(0, 25)
    .map(c => ({ key: String(c.key).slice(0, 40), nome: String(c.nome || "").slice(0, 80), regiao: c.regiao ? String(c.regiao).slice(0, 80) : null }));
  if (!cid.length) throw new ErroCriar(400, "Escolha pelo menos uma cidade.");
  let raio = Math.round(num(d.raio_km ?? 0));
  if (!Number.isFinite(raio) || raio < 0 || raio > 80) throw new ErroCriar(400, "O raio vai de 0 a 80 km.");
  let idadeMin = Math.round(num(d.idade_min ?? 18)), idadeMax = Math.round(num(d.idade_max ?? 65));
  if (!(idadeMin >= 18 && idadeMax <= 65 && idadeMin <= idadeMax)) throw new ErroCriar(400, "A idade vai de 18 a 65 anos.");
  if (categoria) { raio = Math.max(raio, 25); idadeMin = 18; idadeMax = 65; }
  const verba = num(d.verba_dia);
  if (!(verba >= 6 && verba <= 10000)) throw new ErroCriar(400, "A verba por dia vai de R$ 6 a R$ 10.000.");
  const dias = d.dias == null || d.dias === "" ? null : Math.round(num(d.dias));
  if (dias !== null && !(dias >= 1 && dias <= 90)) throw new ErroCriar(400, "A campanha dura de 1 a 90 dias (ou sem data para acabar).");
  const texto = String(d.texto || "").trim();
  if (texto.length < 10) throw new ErroCriar(400, "Escreva o texto do anúncio.");
  if (texto.length > 1500) throw new ErroCriar(400, "O texto passa de 1.500 letras.");
  const titulo = String(d.titulo || "").trim();
  if (titulo.length < 3 || titulo.length > 80) throw new ErroCriar(400, "O título tem de 3 a 80 letras.");
  const cta = CTAS[d.cta] ? d.cta : null;
  if (!cta) throw new ErroCriar(400, "Escolha o botão do anúncio.");
  const img = d.imagem || {};
  const mime = String(img.mime || "");
  if (!/^image\/(jpeg|png)$/.test(mime) || !img.base64) throw new ErroCriar(400, "Envie uma foto em JPG ou PNG.");
  const bytes = Buffer.from(String(img.base64), "base64");
  if (!bytes.length || bytes.length > MAX_IMG) throw new ErroCriar(400, "A foto passa de 8 MB.");
  return { nome, page_id: String(d.page_id), form_id: String(d.form_id), categoria, cidades: cid, raio, idadeMin, idadeMax,
    verba, dias, texto, titulo, cta, imagem: bytes };
}

/* Conjunto: cidades, raio e idade. Advantage+ desligado (o cliente escolheu
   a região de propósito); se a versão da API não conhece o campo, sai. */
function publico(c) {
  return {
    geo_locations: { cities: c.cidades.map(x => ({ key: x.key, ...(c.raio ? { radius: c.raio, distance_unit: "kilometer" } : {}) })) },
    age_min: c.idadeMin, age_max: c.idadeMax,
    targeting_automation: { advantage_audience: 0 },
  };
}

/* Campos novos da Meta que versões antigas recusam (ou o contrário): manda
   com eles e, se a Meta disser que um deles não existe, manda sem. */
async function postarTolerante(caminho, token, params, opcionais) {
  try { return await graph(caminho, { metodo: "POST", token, params }); }
  catch (e) {
    const msg = `${e.message || ""} ${e.titulo || ""}`;
    const sobra = opcionais.filter(k => msg.includes(k));
    if (!sobra.length) throw e;
    const p = { ...params };
    for (const k of sobra) delete p[k];
    if (p.targeting && sobra.includes("targeting_automation")) { p.targeting = { ...p.targeting }; delete p.targeting.targeting_automation; }
    return graph(caminho, { metodo: "POST", token, params: p });
  }
}

function gravar(orgId, userId, c, extra) {
  const id = randomUUID();
  const agora = Date.now();
  const resumo = { cidades: c.cidades, raio: c.raio, idade: [c.idadeMin, c.idadeMax], categoria: c.categoria, dias: c.dias,
    texto: c.texto, titulo: c.titulo, cta: c.cta };
  db.prepare(`INSERT INTO meta_campanhas (id,org_id,nome,page_id,page_nome,form_id,form_nome,conta_id,campaign_id,adset_id,creative_id,ad_id,
      verba_dia,moeda,inicio,fim,status,resumo_json,criado_por,criado_em,atualizado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, orgId, c.nome, c.page_id, extra.page_nome || null, c.form_id, extra.form_nome || null, extra.conta_id || null,
      extra.campaign_id || null, extra.adset_id || null, extra.creative_id || null, extra.ad_id || null,
      c.verba, extra.moeda || "BRL", extra.inicio, extra.fim, extra.status, JSON.stringify(resumo), userId, agora, agora);
  return db.prepare("SELECT * FROM meta_campanhas WHERE id = ?").get(id);
}

/* ===== Publicar ===== */
export async function criar(orgId, userId, dados) {
  const c = conferir(dados);
  const inicio = Date.now();
  const fim = c.dias ? inicio + c.dias * 86400000 : null;

  if (orgDemo(orgId)) {
    const f = FORMS_DEMO.find(x => x.id === c.form_id);
    return gravar(orgId, userId, c, { page_nome: "Página da imobiliária (demonstração)", form_nome: f?.nome || null,
      conta_id: "act_demo", inicio, fim, status: "simulada" });
  }

  const { linha, token } = tokenDoUsuario(orgId);
  if (!linha.conta_id) throw new ErroCriar(409, "Escolha a conta de anúncios em Configurações → Anúncios do Meta.");
  const permissoes = linha.permissoes ? linha.permissoes.split(",") : null;
  if (permissoes && !permissoes.includes(PERMISSAO))
    throw new ErroCriar(403, criarNoPedido()
      ? "Falta autorizar a criação de campanhas: conecte o Facebook de novo em Configurações → Anúncios do Meta e aceite a nova permissão."
      : "A criação de campanhas aguarda a aprovação da Meta (permissão ads_management). O resto do passo a passo já funciona.");
  const pagina = paginaDaConta(orgId, c.page_id);
  const forms = await formularios(orgId, c.page_id);
  const form = forms.find(f => f.id === c.form_id);
  if (!form) throw new ErroCriar(404, "Este formulário não está ativo nesta página.");

  const act = linha.conta_id;
  const moeda = (linha.moeda || "BRL").toUpperCase();
  const verbaMinima = Math.round(c.verba * (SEM_CENTAVOS.has(moeda) ? 1 : 100));
  let campaignId = null;
  try {
    const up = await graph(`${act}/adimages`, { metodo: "POST", token, params: { bytes: c.imagem.toString("base64") } });
    const imagem = Object.values(up.images || {})[0];
    if (!imagem?.hash) throw new ErroCriar(502, "A Meta não devolveu a foto enviada.");

    const camp = await postarTolerante(`${act}/campaigns`, token, {
      name: c.nome, objective: "OUTCOME_LEADS", status: "PAUSED",
      special_ad_categories: c.categoria ? [c.categoria] : [],
      ...(c.categoria ? { special_ad_category_country: ["BR"] } : {}),
      is_adset_budget_sharing_enabled: false,
    }, ["is_adset_budget_sharing_enabled"]);
    campaignId = camp.id;

    const conj = await postarTolerante(`${act}/adsets`, token, {
      name: `${c.nome} · público`, campaign_id: campaignId, daily_budget: verbaMinima,
      billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      destination_type: "ON_AD", promoted_object: { page_id: pagina.page_id }, targeting: publico(c),
      start_time: new Date(inicio).toISOString(), ...(fim ? { end_time: new Date(fim).toISOString() } : {}),
      status: "ACTIVE",
    }, ["targeting_automation"]);

    const criativo = await graph(`${act}/adcreatives`, { metodo: "POST", token, params: {
      name: `${c.nome} · criativo`,
      object_story_spec: { page_id: pagina.page_id, link_data: {
        image_hash: imagem.hash, message: c.texto, name: c.titulo, link: "http://fb.me/",
        call_to_action: { type: c.cta, value: { lead_gen_form_id: form.id } },
      } },
    } });

    const ad = await graph(`${act}/ads`, { metodo: "POST", token, params: {
      name: `${c.nome} · anúncio`, adset_id: conj.id, creative: { creative_id: criativo.id }, status: "ACTIVE",
    } });

    return gravar(orgId, userId, c, { page_nome: pagina.nome, form_nome: form.nome, conta_id: act, campaign_id: campaignId,
      adset_id: conj.id, creative_id: criativo.id, ad_id: ad.id, moeda, inicio, fim, status: "pausada" });
  } catch (e) {
    // Campanha criada pela metade não fica para trás na conta do cliente.
    if (campaignId) await graph(campaignId, { metodo: "DELETE", token }).catch(() => {});
    throw traduzir(e);
  }
}

/* ===== Ativar e pausar (só a campanha: conjunto e anúncio já vão ativos) ===== */
export async function mudarStatus(orgId, id, ativa) {
  const c = db.prepare("SELECT * FROM meta_campanhas WHERE id = ? AND org_id = ?").get(String(id), orgId);
  if (!c) throw new ErroCriar(404, "Campanha não encontrada.");
  if (c.status === "simulada" || c.status === "simulada_ativa") {
    db.prepare("UPDATE meta_campanhas SET status = ?, atualizado_em = ? WHERE id = ?").run(ativa ? "simulada_ativa" : "simulada", Date.now(), c.id);
    return db.prepare("SELECT * FROM meta_campanhas WHERE id = ?").get(c.id);
  }
  const { token } = tokenDoUsuario(orgId);
  try { await graph(c.campaign_id, { metodo: "POST", token, params: { status: ativa ? "ACTIVE" : "PAUSED" } }); }
  catch (e) { throw traduzir(e); }
  db.prepare("UPDATE meta_campanhas SET status = ?, atualizado_em = ? WHERE id = ?").run(ativa ? "ativa" : "pausada", Date.now(), c.id);
  return db.prepare("SELECT * FROM meta_campanhas WHERE id = ?").get(c.id);
}
