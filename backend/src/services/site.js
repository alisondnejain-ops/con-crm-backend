/* O SITE DA IMOBILIÁRIA (24/09/2026, pedido do Ali).

   Cada imobiliária cliente ganha um portal próprio — /imoveis/<slug> — com o
   catálogo e uma página por imóvel, na marca DELA (logo e cor que o gestor já
   escolhe em Configurações → Identidade). O botão de contato vai SEMPRE para
   o WhatsApp da imobiliária, e quem clica entra no CRM pelo caminho de sempre:
   a mensagem chega na Orkesio, a catraca entrega à atendente da vez.

   AS PÁGINAS SÃO MONTADAS NO SERVIDOR, e não no navegador. É o que faz o link
   colado no WhatsApp mostrar a prévia com foto e título: o WhatsApp lê o HTML
   que chega e não roda JavaScript nenhum. Uma página montada no navegador
   chegaria vazia para ele, e o link iria sem foto — justamente no lugar em
   que o corretor mais vai usá-lo.

   O QUE O VISITANTE VÊ É UMA LISTA BRANCA (`publico()`), nunca a linha do
   banco. O cadastro do imóvel guarda coisa que é só da casa — construtora,
   comissão, captador, observações ("dono aceita 10% abaixo"). Montar a página
   a partir da linha inteira seria confiar que ninguém nunca vai escrever
   `p.observacoes` num template; montar a partir de um objeto que não TEM esse
   campo é a garantia. */
import { createHash } from "node:crypto";
import { promises as dnsP } from "node:dns";
import db from "../db.js";
import { normalizePhone } from "./stages.js";
import { marcaDaOrg } from "./marca.js";
import { situacao } from "./assinatura.js";
import { railwayPronto, cadastrarDominio, estadoDoDominio } from "./railway.js";
import { CARACTERISTICAS, DETALHES, ROTULO_GARANTIA } from "./ficha-imovel.js";

const unidadesPublicas = (produtoId) => db.prepare(`SELECT identificacao, tipologia, bloco, area, moeda, preco FROM produto_unidades
  WHERE produto_id = ? AND status = 'disponivel' ORDER BY ordem, created_at LIMIT 200`).all(produtoId)
  .map(u => ({ identificacao: u.identificacao, tipologia: u.tipologia, bloco: u.bloco, area: u.area > 0 ? u.area : null,
    moeda: u.moeda === "USD" ? "USD" : "BRL", preco: u.preco > 0 ? u.preco : null }));

/* ===== CONFIGURAÇÃO ===== */

export const FRASE_PADRAO = "Encontre o imóvel certo para você";
const POR_PAGINA = 24;

export function slugify(s) {
  return String(s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 60).replace(/-+$/g, "");
}

const SLUG_VALIDO = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

function slugLivre(base) {
  const raiz = (slugify(base) || "imobiliaria").slice(0, 36).replace(/-+$/g, "") || "imobiliaria";
  let s = raiz.length >= 3 ? raiz : `${raiz}-imoveis`;
  for (let i = 2; db.prepare("SELECT 1 FROM sites WHERE slug = ?").get(s); i++) s = `${raiz}-${i}`;
  return s;
}

/* O número que o gestor provavelmente quer: o que já está pareado na linha da
   casa, ou o contato que ele pôs nos portais. É só o PONTO DE PARTIDA —
   aparece preenchido na tela, e quem liga o site confere. */
function whatsappSugerido(orgId) {
  const casa = db.prepare("SELECT wa_number FROM canais WHERE org_id = ? AND tipo = 'imobiliaria' AND ativo = 1").get(orgId);
  const portal = db.prepare("SELECT telefone FROM portais_config WHERE org_id = ?").get(orgId);
  for (const bruto of [casa && casa.wa_number, portal && portal.telefone]) {
    const n = normalizePhone(bruto);
    if (/^55\d{10,11}$/.test(n)) return n;
  }
  return null;
}

/* Cria a linha na primeira vez que alguém olha — desligada. */
export function configDoSite(orgId) {
  let cfg = db.prepare("SELECT * FROM sites WHERE org_id = ?").get(orgId);
  if (cfg) return cfg;
  const org = db.prepare("SELECT name FROM orgs WHERE id = ?").get(orgId);
  db.prepare("INSERT INTO sites (org_id, slug, ligado, whatsapp, created_at) VALUES (?,?,0,?,?)")
    .run(orgId, slugLivre(org && org.name), whatsappSugerido(orgId), Date.now());
  return db.prepare("SELECT * FROM sites WHERE org_id = ?").get(orgId);
}

/* O código de verificação do Google Search Console (16/10/2026). A tela do
   Google mostra a etiqueta inteira — <meta name="google-site-verification"
   content="abc…" /> — e quem copia cola a etiqueta, não só o código. Aceita os
   dois e guarda só o código, conferido por formato: é ele que entra na página,
   e um campo que aceitasse HTML colado seria uma porta para pôr código no site. */
export function codigoDoGoogle(bruto) {
  let t = String(bruto || "").trim();
  if (!t) return null;
  const m = t.match(/content\s*=\s*["']([^"']*)["']/i);
  if (m) t = m[1].trim();
  else if (/[<>]/.test(t)) return { erro: "Não achei o código na etiqueta colada. Copie a etiqueta inteira que o Google mostra em \"Tag HTML\", ou só o código entre as aspas de content=\"…\"." };
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(t))
    return { erro: "O código de verificação do Google tem só letras, números, - e _ (em geral 43 caracteres). Copie a etiqueta que aparece em \"Tag HTML\" no Search Console." };
  return t;
}
export const verificacaoGoogle = (cfg) =>
  cfg && cfg.google_verificacao && /^[A-Za-z0-9_-]{20,100}$/.test(cfg.google_verificacao)
    ? `<meta name="google-site-verification" content="${cfg.google_verificacao}">` : "";

/* Devolve `{cfg}` ou `{erro}`. O erro é uma frase para o gestor ler. */
export function salvarSite(orgId, b = {}) {
  const atual = configDoSite(orgId);
  const novo = { ...atual };

  if (b.slug !== undefined) {
    const s = String(b.slug || "").trim().toLowerCase();
    if (!SLUG_VALIDO.test(s))
      return { erro: "O endereço usa só letras sem acento, números e hífen, com 3 a 40 caracteres (ex.: conecta-imoveis)." };
    const dono = db.prepare("SELECT org_id FROM sites WHERE slug = ?").get(s);
    if (dono && dono.org_id !== orgId) return { erro: "Esse endereço já está em uso por outra imobiliária. Escolha outro." };
    novo.slug = s;
  }
  if (b.whatsapp !== undefined) {
    const bruto = String(b.whatsapp || "").trim();
    if (!bruto) novo.whatsapp = null;
    else {
      const n = normalizePhone(bruto);
      if (!/^55\d{10,11}$/.test(n)) return { erro: "WhatsApp inválido. Use DDD + número, ex.: (87) 99999-0000." };
      novo.whatsapp = n;
    }
  }
  if (b.pixel_id !== undefined) {
    const p = String(b.pixel_id || "").replace(/\s/g, "");
    if (p && !/^\d{10,20}$/.test(p))
      return { erro: "O ID do Pixel tem só números (em geral 15 ou 16), e fica no Gerenciador de Eventos do Facebook." };
    novo.pixel_id = p || null;
  }
  if (b.frase !== undefined) {
    const f = String(b.frase || "").replace(/\s+/g, " ").trim();
    if (f.length > 90) return { erro: "A frase de apresentação passa de 90 caracteres — no celular ela ocuparia a tela inteira." };
    novo.frase = f || null;
  }
  if (b.dominio !== undefined) {
    const d = normalizarDominio(b.dominio);
    if (d && d.erro) return { erro: d.erro };
    if (d) {
      const dono = db.prepare("SELECT org_id FROM sites WHERE dominio = ?").get(d);
      if (dono && dono.org_id !== orgId) return { erro: "Esse domínio já está ligado ao site de outra imobiliária no CETRO." };
    }
    if ((d || null) !== (atual.dominio || null)) {
      novo.dominio = d || null;
      /* Domínio novo recomeça a conferência. Com o Railway ligado pela API, a
         rota cadastra o domínio lá logo depois de salvar (`ativarDominio`);
         com destino fixo no servidor (SITE_DNS_DESTINO) a imobiliária já pode
         apontar o DNS; sem nenhum dos dois, o master ativa no hub. O cadastro
         antigo no Railway sai (`remover`) — senão ficaria sobrando lá. */
      const padrao = destinoPadrao();
      novo.dominio_destino = d ? padrao : null;
      novo.dominio_estado = d ? (padrao ? "aguardando_dns" : "aguardando_conhub") : null;
      novo.dominio_detalhe = null;
      novo.dominio_conferido_em = null;
      novo.dominio_registros = null;
      novo.dominio_railway_id = null;
      novo._remover = atual.dominio_railway_id || null;
      novo._mudouDominio = true;
    }
  }
  if (b.gtm_id !== undefined) {
    const g = String(b.gtm_id || "").replace(/\s/g, "").toUpperCase();
    if (g && !/^GTM-[A-Z0-9]{4,12}$/.test(g))
      return { erro: "O ID do Google Tag Manager começa com GTM- e fica no topo do painel do Tag Manager (ex.: GTM-ABC1234)." };
    novo.gtm_id = g || null;
  }
  if (b.seo_titulo !== undefined) {
    const t = String(b.seo_titulo || "").replace(/\s+/g, " ").trim();
    if (t.length > 70) return { erro: "O título para o Google passa de 70 caracteres — o Google corta o resto." };
    novo.seo_titulo = t || null;
  }
  if (b.seo_descricao !== undefined) {
    const t = String(b.seo_descricao || "").replace(/\s+/g, " ").trim();
    if (t.length > 160) return { erro: "A descrição para o Google passa de 160 caracteres — o Google corta o resto." };
    novo.seo_descricao = t || null;
  }
  if (b.nome_site !== undefined) {
    const t = String(b.nome_site || "").replace(/\s+/g, " ").trim();
    if (t.length > 60) return { erro: "O nome da marca no site passa de 60 caracteres." };
    novo.nome_site = t || null;
  }
  if (b.google_verificacao !== undefined) {
    const v = codigoDoGoogle(b.google_verificacao);
    if (v && v.erro) return { erro: v.erro };
    novo.google_verificacao = v || null;
  }
  if (b.capa_foco !== undefined) {
    if (!FOCOS_CAPA[b.capa_foco]) return { erro: "Escolha em cima, no meio ou embaixo." };
    novo.capa_foco = b.capa_foco === "cima" ? null : b.capa_foco;
  }
  if (b.logo_tamanho !== undefined) {
    const n = b.logo_tamanho === null || b.logo_tamanho === "" ? 100 : Number(b.logo_tamanho);
    if (!TAMANHOS_LOGO.includes(n)) return { erro: "Escolha um dos tamanhos da logo." };
    novo.logo_tamanho = n === 100 ? null : n;
  }
  if (b.ligado !== undefined) novo.ligado = b.ligado ? 1 : 0;
  // Site no ar sem WhatsApp seria uma vitrine sem porta: o visitante gosta do
  // imóvel e não tem como falar com ninguém.
  if (novo.ligado && !novo.whatsapp) return { erro: "Informe o WhatsApp da imobiliária antes de ligar o site — é para ele que o botão de contato leva." };

  db.prepare(`UPDATE sites SET slug=?, ligado=?, whatsapp=?, pixel_id=?, frase=?, dominio=?, dominio_destino=?, dominio_estado=?,
      dominio_detalhe=?, dominio_conferido_em=?, dominio_railway_id=?, dominio_registros=?, gtm_id=?, seo_titulo=?, seo_descricao=?,
      nome_site=?, google_verificacao=?, logo_tamanho=?, capa_foco=?, atualizado_em=? WHERE org_id=?`)
    .run(novo.slug, novo.ligado, novo.whatsapp, novo.pixel_id, novo.frase, novo.dominio || null, novo.dominio_destino || null,
      novo.dominio_estado || null, novo.dominio_detalhe || null, novo.dominio_conferido_em || null,
      novo.dominio_railway_id || null, novo.dominio_registros || null,
      novo.gtm_id || null, novo.seo_titulo || null, novo.seo_descricao || null,
      novo.nome_site || null, novo.google_verificacao || null, novo.logo_tamanho || null, novo.capa_foco || null, Date.now(), orgId);
  esquecerDominios();
  return { cfg: configDoSite(orgId), remover: novo._remover || null, mudouDominio: !!novo._mudouDominio };
}

/* O TAMANHO DA LOGO NO SITE (09/12/2026, pedido do Ali): em % do tamanho que
   cada modelo usa, então vale igual nos cinco modelos e nas telas de cada um.
   No celular o aumento para em 170% e a logo não passa de 55% da tela,
   senão empurra o telefone e o menu para fora. */
/* Para onde a capa recorta a foto de fundo (09/12/2026): a foto é deitada e a
   capa, mais estreita (sobretudo no celular), mostra só uma faixa dela. */
export const FOCOS_CAPA = { cima: "50% 22%", meio: "50% 50%", baixo: "50% 80%" };
export const TAMANHOS_LOGO = [80, 100, 130, 160, 200, 250, 300, 350];
export function comTamanhoDaLogo(ctx, html) {
  const n = Number(ctx?.cfg?.logo_tamanho);
  if (!n || n === 100 || !TAMANHOS_LOGO.includes(n) || typeof html !== "string") return html;
  const z = n / 100, zCel = Math.min(z, 1.7);
  const css = `<style>.marca img{zoom:${z}}.topo .marca{padding:6px 0}@media (max-width:760px){.marca{flex-shrink:0}${zCel > 1.3 ? ".zap span{display:none}" : ""}.marca img{zoom:1;height:${Math.round(38 * zCel)}px;width:auto;max-width:52vw;object-fit:contain;object-position:left center}}</style>`;
  return html.includes("</head>") ? html.replace("</head>", css + "</head>") : html;
}

/* ===== O SITE NO DOMÍNIO DA IMOBILIÁRIA (04/10/2026, pedido do Ali) =====

   A imobiliária cadastra o domínio dela (ex.: www.imobiliaria.com.br) e o
   site abre nele, na raiz — /, /<id>/<titulo>, /sitemap.xml, /robots.txt.

   QUEM FAZ TUDO É A IMOBILIÁRIA (pedido do Ali, no mesmo dia): ela escreve o
   domínio, o servidor cadastra na hospedagem pela API do Railway
   (`services/railway.js`) e a tela mostra os registros de DNS que ela cria no
   Registro.br — a rota (CNAME) e a verificação (TXT). A conferência
   (`verificarDominio`) diz em que passo está, em português, roda sozinha a
   cada 15 minutos enquanto o domínio não está no ar, e o domínio só fica
   "ativo" quando o site responde DE VERDADE por ele, com https.

   Sem o token do Railway no servidor, volta o caminho manual: o master ativa
   no Railway e anota no hub o destino (`definirDestino`). `SITE_DNS_DESTINO`
   serve a uma hospedagem que aceite qualquer domínio sozinha.

   Endereços do próprio CETRO e da hospedagem são recusados: registrar o
   domínio da plataforma como "site da imobiliária" sequestraria a porta de
   entrada de todo mundo. */
const DOMINIO_VALIDO = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
function hostsDaPlataforma() {
  const h = new Set(["localhost"]);
  for (const v of [process.env.APP_URL, process.env.SITE_URL]) {
    try { if (v) h.add(new URL(v).hostname.toLowerCase().replace(/^www\./, "")); } catch {}
  }
  h.add("conhubcrm.com.br");
  return h;
}
export function normalizarDominio(bruto) {
  const t = String(bruto || "").trim();
  if (!t) return null;
  let host;
  try { host = new URL("https://" + t.replace(/^[a-z]+:\/\//i, "")).hostname.toLowerCase().replace(/\.$/, ""); }
  catch { return { erro: "Domínio inválido. Escreva só o endereço, ex.: www.suaimobiliaria.com.br" }; }
  if (!DOMINIO_VALIDO.test(host)) return { erro: "Domínio inválido. Escreva só o endereço, ex.: www.suaimobiliaria.com.br" };
  const raiz = host.replace(/^www\./, "");
  const plataforma = hostsDaPlataforma();
  if ([...plataforma].some(p => raiz === p || raiz.endsWith("." + p)) || /(^|\.)(railway\.app|up\.railway\.app|onrender\.com)$/.test(raiz))
    return { erro: "Esse é um endereço do CETRO ou da hospedagem — use o domínio da imobiliária." };
  return host;
}
const destinoPadrao = () => {
  const d = String(process.env.SITE_DNS_DESTINO || "").trim().toLowerCase().replace(/\.$/, "");
  return DOMINIO_VALIDO.test(d) ? d : null;
};

/* Qual site atende um endereço. Lido a cada pedido que chega ao servidor, por
   isso numa tabela em memória (refeita a cada minuto e a cada salvamento): o
   pedido do CRM, que é a imensa maioria, não pode pagar uma consulta ao banco
   por causa do site. O domínio vale com e sem o "www". */
let mapaDominios = null, mapaEm = 0;
export function esquecerDominios() { mapaDominios = null; }
export function orgDoDominio(host) {
  const h = String(host || "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!h || h === "localhost" || /^[\d.]+$/.test(h)) return null;
  if (!mapaDominios || Date.now() - mapaEm > 60000) {
    mapaDominios = new Map();
    for (const r of db.prepare("SELECT org_id, dominio FROM sites WHERE dominio IS NOT NULL").all()) {
      mapaDominios.set(r.dominio, r);
      mapaDominios.set(r.dominio.startsWith("www.") ? r.dominio.slice(4) : "www." + r.dominio, r);
    }
    mapaEm = Date.now();
  }
  return mapaDominios.get(h) || null;
}

/* A prova de que o domínio chega AQUI e é desta imobiliária: o site responde
   em /.well-known/conhub-site com uma marca derivada da conta. Não é segredo
   (ninguém ganha nada imitando), só um "sim, sou eu". */
export const marcaDoSite = (orgId) => createHash("sha256").update("conhub-site:" + orgId).digest("hex").slice(0, 24);

/* Cadastra o domínio no Railway (se ainda não está) e atualiza os registros
   de DNS que a imobiliária precisa criar. Nunca lança: a falha vira a frase
   do quadro, com o erro do Railway escrito. */
export async function ativarDominio(orgId) {
  if (!railwayPronto().ok) return;
  const cfg = configDoSite(orgId);
  if (!cfg.dominio) return;
  try {
    const r = cfg.dominio_railway_id
      ? { id: cfg.dominio_railway_id, ...(await estadoDoDominio(cfg.dominio_railway_id, cfg.dominio)) }
      : await cadastrarDominio(cfg.dominio);
    // O domínio pode ter sido trocado enquanto o Railway respondia.
    const agora = db.prepare("SELECT dominio FROM sites WHERE org_id = ?").get(orgId);
    if (!agora || agora.dominio !== cfg.dominio) return;
    const cname = r.registros.find(x => x.tipo === "CNAME");
    db.prepare(`UPDATE sites SET dominio_railway_id = ?, dominio_registros = ?, dominio_destino = COALESCE(?, dominio_destino),
        dominio_estado = CASE WHEN dominio_estado = 'ativo' THEN 'ativo' ELSE 'aguardando_dns' END WHERE org_id = ?`)
      .run(r.id, JSON.stringify(r.registros), cname ? cname.valor : null, orgId);
  } catch (e) {
    console.warn("[site] cadastro do domínio no Railway:", e.message);
    if (cfg.dominio_estado !== "ativo")
      db.prepare("UPDATE sites SET dominio_estado = 'aguardando_conhub', dominio_detalhe = ?, dominio_conferido_em = ? WHERE org_id = ?")
        .run(`Não deu para preparar o domínio na hospedagem (${String(e.message).slice(0, 200)}). Tente “Conferir agora” em alguns minutos; se continuar, fale com o CETRO.`,
          Date.now(), orgId);
  }
}

export const registrosDoSite = (cfg) => { try { return JSON.parse(cfg.dominio_registros || "[]") || []; } catch { return []; } };

export async function verificarDominio(orgId) {
  await ativarDominio(orgId);
  const cfg = configDoSite(orgId);
  if (!cfg.dominio) return { cfg };
  const dominio = cfg.dominio;
  const destino = cfg.dominio_destino || destinoPadrao();
  const grava = (estado, detalhe) => {
    db.prepare("UPDATE sites SET dominio_estado = ?, dominio_detalhe = ?, dominio_conferido_em = ? WHERE org_id = ?")
      .run(estado, detalhe, Date.now(), orgId);
    return { cfg: configDoSite(orgId) };
  };
  // 1. O site responde pelo domínio, com https? Então está tudo certo.
  let erroHttp = null;
  try {
    const r = await fetch(`https://${dominio}/.well-known/conhub-site`, { signal: AbortSignal.timeout(8000), redirect: "manual" });
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (j && j.site === marcaDoSite(orgId)) return grava("ativo", "O site está abrindo pelo domínio, com https.");
    erroHttp = r.ok ? "respondeu, mas não é o site desta imobiliária no CETRO" : `respondeu ${r.status}`;
  } catch (e) {
    erroHttp = /certificate|cert|SSL|TLS/i.test(String(e.cause && e.cause.code || e.cause || e.message)) ? "certificado" : "sem_resposta";
  }
  // 2. Ainda não: em que passo está.
  if (cfg.dominio_estado === "aguardando_conhub" && cfg.dominio_detalhe && cfg.dominio_railway_id == null && railwayPronto().ok)
    return { cfg };   // o cadastro no Railway falhou agora: a frase do erro fica
  if (!destino) return grava("aguardando_conhub",
    "Falta o CETRO ativar este domínio na hospedagem. Depois disso aparece aqui para onde apontar o DNS.");
  const registros = registrosDoSite(cfg);
  const faltando = registros.filter(x => !x.ok);
  if (faltando.length) return grava("aguardando_dns",
    `A hospedagem ainda não enxerga ${faltando.map(x => `o ${x.tipo} ${x.nome}`).join(" e ")}. Depois de criar, pode levar algumas horas para valer.`);
  // A hospedagem já enxerga todos os registros: o DNS está feito, e o que
  // falta é dela (o certificado) — perguntar ao nosso DNS de novo só poderia
  // contradizer quem de fato decide.
  if (registros.length) return grava("aguardando_dns",
    "Os registros estão certos. Falta a hospedagem emitir o certificado (o cadeado do https) — costuma levar alguns minutos.");
  let cnames = [];
  try { cnames = (await dnsP.resolveCname(dominio)).map(x => x.toLowerCase().replace(/\.$/, "")); } catch {}
  if (!cnames.includes(destino)) return grava("aguardando_dns", cnames.length
    ? `O DNS de ${dominio} aponta para ${cnames[0]}, e precisa apontar para ${destino}.`
    : `Ainda não há o registro CNAME de ${dominio} apontando para ${destino}. Depois de criar, pode levar algumas horas para valer.`);
  return grava("aguardando_dns", erroHttp === "certificado"
    ? "O DNS está certo; o certificado (o cadeado do https) ainda está sendo emitido. Confira de novo em alguns minutos."
    : `O DNS está certo, mas o site ainda não respondeu pelo domínio (${erroHttp === "sem_resposta" ? "sem resposta" : erroHttp}). Confira de novo em alguns minutos.`);
}

/* Destino do DNS anotado pelo master no hub, depois de ativar o domínio na
   hospedagem. Vazio volta ao "aguardando o CETRO". */
export function definirDestino(orgId, destino) {
  const cfg = db.prepare("SELECT dominio, dominio_estado FROM sites WHERE org_id = ?").get(orgId);
  if (!cfg || !cfg.dominio) return { erro: "Esta imobiliária não tem domínio cadastrado no site." };
  const d = String(destino || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/.]+$/, "");
  if (d && !DOMINIO_VALIDO.test(d)) return { erro: "Destino inválido: é um endereço como abc123.up.railway.app." };
  db.prepare("UPDATE sites SET dominio_destino = ?, dominio_estado = ?, dominio_detalhe = NULL WHERE org_id = ?")
    .run(d || null, cfg.dominio_estado === "ativo" ? "ativo" : (d ? "aguardando_dns" : "aguardando_conhub"), orgId);
  return { ok: true };
}

export function dominiosDaPlataforma() {
  return db.prepare(`SELECT s.org_id, o.name AS org_nome, s.dominio, s.dominio_destino, s.dominio_estado, s.dominio_detalhe,
      s.dominio_conferido_em, s.ligado, s.dominio_railway_id IS NOT NULL AS automatico
      FROM sites s JOIN orgs o ON o.id = s.org_id WHERE s.dominio IS NOT NULL ORDER BY o.name`).all();
}

/* Batimento: o domínio que ainda não está no ar é conferido sozinho a cada 15
   minutos — a imobiliária cria o DNS e não precisa voltar à tela para o site
   começar a abrir. O que já está no ar não é reconferido sozinho: uma falha
   passageira de DNS trocaria os links do site de volta para o endereço do
   CETRO sem ninguém ter mexido em nada. Vinte por rodada, os mais antigos
   primeiro. */
export async function conferirDominiosPendentes() {
  const lista = db.prepare(`SELECT org_id FROM sites WHERE dominio IS NOT NULL AND COALESCE(dominio_estado,'') <> 'ativo'
      AND COALESCE(dominio_conferido_em,0) < ? ORDER BY COALESCE(dominio_conferido_em,0) LIMIT 20`).all(Date.now() - 14 * 60000);
  for (const { org_id } of lista) {
    try { await verificarDominio(org_id); } catch (e) { console.warn("[site] conferência automática:", e.message); }
  }
  if (lista.length) esquecerDominios();
}

/* Caminho público de um imóvel, ou null se o site não está no ar. O título vai
   no fim do endereço só para ele ser legível no WhatsApp; quem manda é o id. */
export function caminhoDoImovel(orgId, p) {
  const cfg = db.prepare("SELECT slug, ligado, dominio, dominio_estado FROM sites WHERE org_id = ?").get(orgId);
  if (!cfg || !cfg.ligado) return null;
  const resto = `/${p.id}/${slugify(p.titulo) || "imovel"}`;
  // Domínio próprio no ar: o link que o corretor copia já sai com o endereço da imobiliária.
  if (cfg.dominio && cfg.dominio_estado === "ativo") return `https://${cfg.dominio}${resto}`;
  return `/imoveis/${cfg.slug}${resto}`;
}

/* ===== O QUE PODE SAIR PARA A INTERNET ===== */

/* As fotos continuam saindo como endereços (a lista branca do imóvel é feita
   de texto, e os modelos usam `i.fotos[0]` em todo canto). O que o tratamento
   automático guardou de cada uma — versões menores e o foco do recorte — fica
   num mapa por endereço, e `imgFoto` monta a etiqueta <img> a partir dele. */
const INFO_FOTO = new Map();
function lembrarFoto(f) {
  if (INFO_FOTO.size > 5000) INFO_FOTO.clear();
  let variantes = [];
  try { variantes = JSON.parse(f.variantes || "[]"); } catch { variantes = []; }
  INFO_FOTO.set(f.url, { variantes, largura: f.largura, altura: f.altura, foco_x: f.foco_x, foco_y: f.foco_y,
    legenda: f.legenda || null, planta: !!f.planta });
}
/* As plantas vão para o fim da galeria (27/11/2026): a capa e as primeiras
   fotos continuam sendo as do imóvel, e a planta aparece depois delas. */
const fotosDe = (id) => db.prepare(`SELECT url, variantes, largura, altura, foco_x, foco_y, legenda, planta FROM produto_midias
  WHERE produto_id = ? AND tipo = 'foto' ORDER BY COALESCE(planta,0), ordem, created_at`).all(id).map(f => { lembrarFoto(f); return f.url; });

function infoDaFoto(url) {
  if (!INFO_FOTO.has(url)) {
    const f = db.prepare("SELECT url, variantes, largura, altura, foco_x, foco_y, legenda, planta FROM produto_midias WHERE url = ? LIMIT 1").get(url);
    if (!f) return null;
    lembrarFoto(f);
  }
  return INFO_FOTO.get(url);
}

/* A etiqueta <img> de uma foto do catálogo, com as versões leves e o foco.
   `sizes` diz ao navegador que largura a foto ocupa na tela, e é com isso que
   ele escolhe a versão — sem `sizes`, ele assume a tela inteira e baixa a
   maior. Foto ainda não tratada sai como sempre saiu. */
export function imgFoto(url, { alt = "", sizes = "100vw", lazy = true, cls = "" } = {}) {
  const info = infoDaFoto(url);
  const v = info?.variantes || [];
  // A legenda escrita no cadastro vem primeiro no texto da foto; a planta diz que é planta.
  const rotulo = [info?.planta ? "Planta" : "", info?.legenda || ""].filter(Boolean).join(": ");
  const attrs = [`alt="${esc(rotulo ? `${rotulo} — ${alt}` : alt)}"`];
  if (cls) attrs.push(`class="${esc(cls)}"`);
  if (v.length) {
    const media = v.find(x => x.l >= 960) || v[v.length - 1];
    attrs.unshift(`src="${esc(media.url)}"`);
    attrs.push(`srcset="${v.map(x => `${esc(x.url)} ${x.l}w`).join(", ")}"`, `sizes="${esc(sizes)}"`);
  } else attrs.unshift(`src="${esc(url)}"`);
  if (info?.largura && info?.altura) attrs.push(`width="${info.largura}" height="${info.altura}"`);
  if (info?.foco_x != null && (info.foco_x !== 50 || info.foco_y !== 50))
    attrs.push(`style="object-position:${info.foco_x}% ${info.foco_y}%"`);
  // A foto que aparece primeiro (lazy desligado) vai na frente da fila do navegador (02/12/2026).
  if (lazy) attrs.push('loading="lazy"'); else attrs.push('fetchpriority="high"');
  attrs.push('decoding="async"');
  return `<img ${attrs.join(" ")}>`;
}
const videoDe = (id) => (db.prepare("SELECT url FROM produto_midias WHERE produto_id = ? AND tipo = 'video' ORDER BY ordem, created_at LIMIT 1").get(id) || {}).url || null;

const codigoDe = (id) => String(id).replace(/^p_/, "").replace(/-/g, "").slice(0, 6).toUpperCase();

/* Endereço conforme a escolha do cadastro (`exibir_endereco`). O padrão é só o
   bairro: endereço completo no anúncio leva o cliente direto ao proprietário.

   SEM MAPA, de propósito (24/09/2026, decisão do Ali): a localização exata
   quem manda é o corretor, na conversa, quando achar que é a hora. Mapa na
   página seria entregar ao visitante — e a quem quer pular a imobiliária —
   o que a conversa existe para conduzir. */
function localDe(p) {
  const modo = ["bairro", "rua", "completo"].includes(p.exibir_endereco) ? p.exibir_endereco : "bairro";
  const cidadeUf = [p.cidade, p.uf].filter(Boolean).join(" - ");
  const rua = modo === "completo" ? [p.endereco, p.numero_end].filter(Boolean).join(", ") : modo === "rua" ? (p.endereco || "") : "";
  const linha = [rua, p.bairro, cidadeUf].filter(Boolean).join(" · ");
  return { linha, curta: [p.bairro, p.cidade].filter(Boolean).join(" · ") };
}

const listaDe = (v) => { try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
function gruposPublicos(v) {
  const tem = new Set(listaDe(v));
  return CARACTERISTICAS.map(g => ({ titulo: g.titulo, itens: g.itens.filter(x => tem.has(x.v)).map(x => x.t) })).filter(g => g.itens.length);
}
function detalhesPublicos(v) {
  let d = {}; try { d = JSON.parse(v || "{}") || {}; } catch {}
  return Object.entries(DETALHES).filter(([k, def]) => !def.interno && def.opcoes[d[k]]).map(([k, def]) => ({ t: def.t, v: def.opcoes[d[k]] }));
}
/* As características na página do imóvel, para TODOS os modelos do site: um
   bloco só, com estilo próprio que herda as cores do modelo (currentColor),
   em vez de cinco cópias que divergiriam. */
export function caracteristicasHtml(i, { secao = "secao", titulo = "h2" } = {}) {
  const grupos = i.caracteristicas || [], det = i.detalhes || [];
  if (!grupos.length && !det.length && !(i.garantias || []).length && !i.tour) return "";
  const esc2 = (t) => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lista = (itens) => `<ul class="cx-lista">${itens.map(t => `<li>${esc2(t)}</li>`).join("")}</ul>`;
  return `<div class="${secao} cx">
<style>.cx .cx-grupo{margin-top:14px}.cx .cx-grupo h3{font-size:.82rem;letter-spacing:.04em;text-transform:uppercase;opacity:.7;margin:0 0 8px;font-weight:700}
.cx .cx-lista{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px 14px}
.cx .cx-lista li{position:relative;padding-left:20px;line-height:1.45;font-size:.95rem}.cx .cx-lista li::before{content:"✓";position:absolute;left:0;opacity:.7;font-weight:700}
.cx .cx-det{display:flex;flex-wrap:wrap;gap:8px 18px;margin:6px 0 0;font-size:.95rem}.cx .cx-det b{font-weight:600}.cx a.cx-tour{display:inline-block;margin-top:14px;font-weight:700}</style>
<${titulo}>Características</${titulo}>
${det.length ? `<div class="cx-det">${det.map(d => `<span>${esc2(d.t)}: <b>${esc2(d.v)}</b></span>`).join("")}</div>` : ""}
${grupos.map(g => `<div class="cx-grupo"><h3>${esc2(g.titulo)}</h3>${lista(g.itens)}</div>`).join("")}
${(i.garantias || []).length ? `<div class="cx-grupo"><h3>Garantias aceitas</h3>${lista(i.garantias)}</div>` : ""}
${i.tour ? `<a class="cx-tour" href="${esc2(i.tour)}" target="_blank" rel="noopener">Fazer o tour virtual →</a>` : ""}
</div>`;
}

export function publico(p) {
  const aluguel = p.finalidade === "aluguel";
  return {
    id: p.id,
    /* O código do imóvel é o de REFERÊNCIA quando ele existe — o que veio do
       arquivo importado (Tokko) ou o que a equipe escreveu no cadastro
       (09/12/2026, pedido do Ali: "suba o mesmo código que veio no arquivo").
       Sem referência, o código curto de sempre. */
    codigo: p.referencia && String(p.referencia).trim() ? String(p.referencia).trim() : codigoDe(p.id),
    titulo: p.titulo,
    finalidade: aluguel ? "aluguel" : "venda",
    tipo: p.tipo === "terreno" ? "terreno" : "casa",
    // O tipo do cadastro (casa, apartamento, terreno…) — o rótulo que o modelo Prime escreve no imóvel.
    categoria: p.categoria || null,
    destaque: !!p.destaque_site,
    // Empreendimento é o que o cadastro chama de casa "empreendimento" (x casa
    // solta): é o que o modelo Institucional mostra como lançamento.
    empreendimento: p.tipo === "casa" && p.formato === "empreendimento",
    valor: p.valor > 0 ? p.valor : null,
    // Venda e locação no mesmo imóvel: o aluguel mensal, quando também aluga.
    valor_aluguel: !aluguel && p.valor_aluguel > 0 ? p.valor_aluguel : null,
    condominio: p.condominio > 0 ? p.condominio : null,
    iptu: p.iptu > 0 ? p.iptu : null,
    quartos: p.quartos > 0 ? p.quartos : null,
    suites: p.suites > 0 ? p.suites : null,
    banheiros: p.banheiros > 0 ? p.banheiros : null,
    vagas: p.vagas > 0 ? p.vagas : null,
    area_util: p.area_util > 0 ? p.area_util : null,
    terreno: p.metragem > 0 ? p.metragem : null,
    descricao: (p.descricao || "").trim() || null,   // a PÚBLICA — nunca `observacoes`
    modalidade: !aluguel && p.modalidade ? p.modalidade : null,
    moeda: p.moeda === "USD" ? "USD" : "BRL",
    area_total: p.area_total > 0 ? p.area_total : null,
    // A ficha (25/11/2026): só o que é público. Documentação, proprietário,
    // chaves e comissão nunca entram — nem como dado escondido.
    caracteristicas: gruposPublicos(p.caracteristicas),
    detalhes: detalhesPublicos(p.detalhes),
    garantias: aluguel ? listaDe(p.garantias).map(x => ROTULO_GARANTIA[x]).filter(Boolean) : [],
    tour: /^https:\/\//i.test(p.tour_url || "") ? p.tour_url : null,
    // Unidades disponíveis (empreendimento/loteamento), só os campos públicos — nunca o fluxo.
    unidades: unidadesPublicas(p.id),
    local: localDe(p),
    // Só para os dados do Google (schema.org): bairro, cidade e UF já aparecem
    // na página — nada aqui é mais do que o visitante já vê.
    lugar: { bairro: p.bairro || null, cidade: p.cidade || null, uf: p.uf || null },
    fotos: fotosDe(p.id),
    video: videoDe(p.id),
  };
}

/* ===== LEITURA PÚBLICA ===== */

/* O site só existe ligado, e só enquanto a conta está em dia. Conta travada
   por falta de pagamento não mantém vitrine grátis na internet — mas também
   não some com um 404: o visitante vê "voltamos em breve", porque o link pode
   estar num anúncio pago rodando agora. */
export function siteDoSlug(slug) {
  return montarSite(db.prepare("SELECT * FROM sites WHERE slug = ? AND ligado = 1").get(String(slug || "").toLowerCase()));
}
export function siteDoDominio(host) {
  const achado = orgDoDominio(host);
  return achado ? montarSite(db.prepare("SELECT * FROM sites WHERE org_id = ? AND ligado = 1").get(achado.org_id)) : null;
}
function montarSite(cfg) {
  if (!cfg) return null;
  const org = db.prepare("SELECT id, name, logo_url, cor_barra, correspondente FROM orgs WHERE id = ?").get(cfg.org_id);
  if (!org) return null;
  /* O NOME DA MARCA NO SITE (16/10/2026): a conta pode ter o nome da pessoa
     (o corretor autônomo se cadastra como "Verônica Gomez") e o site precisa
     dizer a marca ("VJ Imóveis") — no título, no cabeçalho, no rodapé, nos
     dados do Google e na mensagem pronta do WhatsApp. Trocar aqui, onde todo
     modelo recebe a imobiliária, vale para os cinco modelos de uma vez. */
  if (cfg.nome_site) org.name = cfg.nome_site;
  let pausado = false;
  try { pausado = ["bloqueado", "aguardando_cartao"].includes(situacao(org.id).status); } catch { pausado = false; }
  return { cfg, org, marca: marcaDaOrg(org), pausado };
}

const FAIXAS = {
  venda: [150000, 200000, 300000, 500000, 800000, 1000000, 1500000, 2000000, 3000000, 5000000, 10000000],
  aluguel: [1000, 1500, 2000, 3000, 5000, 8000, 12000, 20000],
};

/* TIPO DO IMÓVEL NO SITE (02/12/2026, pedido do Ali com o site da Chiabai):
   o filtro só tinha "Casa" e "Terreno" e olhava a coluna antiga `tipo`, em
   que apartamento, sala comercial e área rural também são "casa" — no CETRO
   dava para escolher Comercial, no site não, e escolher Casa trazia tudo
   junto. Agora o filtro é pela CATEGORIA (a mesma do catálogo do CETRO), e o
   site só oferece os tipos que existem no catálogo daquela imobiliária.
   Cadastro antigo sem categoria segue a regra de `categoriaDe`
   (produtos.routes.js): terreno pelo tipo, empreendimento pelo formato, o
   resto é casa. `?tipo=casa` e `?tipo=terreno` dos links antigos continuam valendo. */
/* A ordem é a do filtro do site da Chiabai (09/12/2026, pedido do Ali);
   "Imóvel pronto" fica no fim, fora da lista fixa do modelo Prime. */
export const TIPOS_SITE = { apartamento: "Apartamento", casa: "Casa", casa_condominio: "Casa em condomínio", cobertura: "Cobertura",
  loja: "Loja", sala: "Sala", studio: "Studio", empreendimento: "Empreendimentos", loteamento: "Loteamento", terreno: "Terreno",
  comercial: "Comercial", rural: "Rural", pronto: "Imóvel pronto" };
const CATEGORIA_SQL = "COALESCE(categoria, CASE WHEN tipo = 'terreno' THEN 'terreno' WHEN formato = 'empreendimento' THEN 'empreendimento' ELSE 'casa' END)";
function tiposDoCatalogo(orgId) {
  const n = {};
  for (const r of db.prepare(`SELECT ${CATEGORIA_SQL} AS c, COUNT(*) AS n FROM produtos
      WHERE org_id = ? AND status = 'ativo' AND COALESCE(publicar_site,1) = 1 GROUP BY c`).all(orgId)) n[r.c] = r.n;
  return Object.keys(TIPOS_SITE).filter(k => n[k]).map(k => ({ v: k, t: TIPOS_SITE[k], n: n[k] }));
}
/* As opções do seletor de tipo, para qualquer modelo. O tipo escolhido
   continua na lista mesmo sem imóvel (senão o seletor mostraria "Todos"). */
export function opcoesDeTipo(tipos, atual, vazio = "Todos") {
  const lista = [...(tipos || [])];
  if (atual && !lista.some(x => x.v === atual) && TIPOS_SITE[atual]) lista.push({ v: atual, t: TIPOS_SITE[atual] });
  return `<option value="">${esc(vazio)}</option>` + lista.map(x => `<option value="${esc(x.v)}"${x.v === atual ? " selected" : ""}>${esc(x.t)}</option>`).join("");
}

/* Estágio da obra (o mesmo do cadastro) e as faixas de alto padrão, por
   preço de venda em real (decisão do Ali, 09/12/2026). Mudar a faixa é mudar
   só aqui. */
export const ESTAGIOS_SITE = { lancamento: "Lançamento", construcao: "Em construção", pronto: "Pronto" };
export const PADROES = { alto: { t: "Alto padrão", de: 1500000, ate: 3000000 }, super: { t: "Super alto padrão", de: 3000000, ate: 0 } };

export function filtrosDe(q = {}) {
  const f = {
    finalidade: ["venda", "aluguel"].includes(q.finalidade) ? q.finalidade : "",
    tipo: TIPOS_SITE[q.tipo] ? q.tipo : "",
    cidade: String(q.cidade || "").slice(0, 80),
    bairro: String(q.bairro || "").slice(0, 80),
    quartos: [1, 2, 3, 4].includes(Number(q.quartos)) ? Number(q.quartos) : 0,
    ate: Number(q.ate) > 0 ? Number(q.ate) : 0,
    p: Math.max(1, Math.min(500, parseInt(q.p, 10) || 1)),
    // "Buscar por código" (o código que aparece em cada imóvel) e a lista só
    // de empreendimentos (os "Lançamentos" do modelo Institucional).
    // O código de referência (até 30, letras, números e . _ / -) ou o código curto.
    codigo: /^[0-9a-z][0-9a-z ._\/-]{0,29}$/i.test(String(q.codigo || "").trim()) ? String(q.codigo).trim().toUpperCase() : "",
    lancamentos: q.lancamentos === "1",
    // Só os imóveis marcados "Destacar no site" (09/12/2026).
    destaque: q.destaque === "1",
    /* Os atalhos do modelo Prime (09/12/2026, site da Chiabai): imóveis na
       planta (estágio da obra), vista para o mar, faixa de alto padrão, a
       ordem da lista e os favoritos que o visitante marcou no aparelho dele. */
    estagio: ESTAGIOS_SITE[q.estagio] ? q.estagio : "",
    planta: q.planta === "1",
    vista: q.vista === "mar" ? "mar" : "",
    padrao: PADROES[q.padrao] ? q.padrao : "",
    ordem: ["menor", "maior"].includes(q.ordem) ? q.ordem : "",
    // Favoritos: no máximo 60 ids, só letras, números, _ e - (vão como parâmetro na consulta).
    ids: String(q.favoritos || "").split(",").map(x => x.trim()).filter(x => /^[A-Za-z0-9_-]{4,60}$/.test(x)).slice(0, 60),
    favoritos: q.favoritos != null && String(q.favoritos) !== "",
  };
  // Faixa de preço só vale dentro de uma finalidade: "até R$ 2.000" num
  // catálogo misturado cortaria todas as casas à venda sem ninguém entender.
  if (!f.finalidade) f.ate = 0;
  return f;
}

export function catalogo(orgId, f) {
  const where = ["org_id = ?", "status = 'ativo'", "COALESCE(publicar_site,1) = 1"], args = [orgId];
  if (f.finalidade === "aluguel") where.push("(finalidade = 'aluguel' OR COALESCE(valor_aluguel,0) > 0)");
  else if (f.finalidade) { where.push("COALESCE(finalidade,'venda') = ?"); args.push(f.finalidade); }
  if (f.tipo) { where.push(`${CATEGORIA_SQL} = ?`); args.push(f.tipo); }
  if (f.cidade) { where.push("cidade = ?"); args.push(f.cidade); }
  if (f.bairro) { where.push("bairro = ?"); args.push(f.bairro); }
  if (f.quartos) { where.push("COALESCE(quartos,0) >= ?"); args.push(f.quartos); }
  if (f.ate) { where.push("valor > 0 AND valor <= ?"); args.push(f.ate); }
  // O código é o começo do id (ver `codigoDe`), sem o "p_" e sem os hífens.
  if (f.codigo) { where.push("(UPPER(TRIM(COALESCE(referencia,''))) = ? OR UPPER(SUBSTR(REPLACE(SUBSTR(id,3),'-',''),1,6)) = ?)"); args.push(f.codigo, f.codigo); }
  if (f.lancamentos) where.push("tipo = 'casa' AND formato = 'empreendimento'");
  if (f.destaque) where.push("destaque_site = 1");
  if (f.estagio) { where.push("estagio = ?"); args.push(f.estagio); }
  if (f.planta) where.push("(estagio IN ('lancamento','construcao') OR (tipo = 'casa' AND formato = 'empreendimento'))");
  if (f.vista === "mar") where.push(`caracteristicas LIKE '%"vista_mar"%'`);
  if (f.padrao) {
    const fx = PADROES[f.padrao];
    where.push("COALESCE(finalidade,'venda') = 'venda' AND COALESCE(moeda,'BRL') = 'BRL' AND valor >= ?"); args.push(fx.de);
    if (fx.ate) { where.push("valor < ?"); args.push(fx.ate); }
  }
  if (f.favoritos) {
    if (!f.ids.length) where.push("0");
    else { where.push(`id IN (${f.ids.map(() => "?").join(",")})`); args.push(...f.ids); }
  }
  const w = where.join(" AND ");
  // "Consulte" (sem valor) vai para o fim nas duas ordens de preço.
  const ordem = f.ordem === "menor" ? "CASE WHEN valor > 0 THEN 0 ELSE 1 END, valor ASC, created_at DESC"
    : f.ordem === "maior" ? "CASE WHEN valor > 0 THEN 0 ELSE 1 END, valor DESC, created_at DESC" : "created_at DESC";
  const total = db.prepare(`SELECT COUNT(*) n FROM produtos WHERE ${w}`).get(...args).n;
  const linhas = db.prepare(`SELECT * FROM produtos WHERE ${w} ORDER BY ${ordem} LIMIT ? OFFSET ?`)
    .all(...args, POR_PAGINA, (f.p - 1) * POR_PAGINA);
  const cidades = db.prepare("SELECT DISTINCT cidade FROM produtos WHERE org_id = ? AND status = 'ativo' AND COALESCE(publicar_site,1) = 1 AND cidade IS NOT NULL AND cidade <> '' ORDER BY cidade").all(orgId).map(r => r.cidade);
  const disponiveis = db.prepare("SELECT COUNT(*) n FROM produtos WHERE org_id = ? AND status = 'ativo' AND COALESCE(publicar_site,1) = 1").get(orgId).n;
  return { total, itens: linhas.map(publico), cidades, disponiveis, tipos: tiposDoCatalogo(orgId), paginas: Math.max(1, Math.ceil(total / POR_PAGINA)) };
}

export function imovelDoSite(orgId, id) {
  const p = db.prepare("SELECT * FROM produtos WHERE id = ? AND org_id = ?").get(String(id || ""), orgId);
  if (!p) return { existe: false };
  // Aguardando aprovação e recusado nunca foram públicos: para o visitante,
  // não existem. Vendido, alugado e inativo JÁ foram — o link pode estar num
  // anúncio ou numa conversa, e merece uma resposta melhor que "não achei".
  if (["aguardando_aprovacao", "recusado"].includes(p.status)) return { existe: false };
  // Tirado do site pela gestão ("Publicar no site: não", 27/11/2026).
  if (p.publicar_site === 0) return { existe: false };
  if (p.status !== "ativo") return { existe: true, disponivel: false, titulo: p.titulo, status: p.status };
  return { existe: true, disponivel: true, imovel: publico(p) };
}

/* ===== HTML ===== */

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const abs = (base, u) => (!u ? "" : /^https?:\/\//i.test(u) ? u : base + (u.startsWith("/") ? "" : "/") + u);
/* Onde o site mora: em /imoveis/<slug> no endereço do CETRO, ou na RAIZ do
   domínio da imobiliária (`ctx.raiz` vazio). Todo link interno passa por aqui —
   escrito à mão, um "/imoveis/" esquecido levaria o visitante do domínio
   próprio de volta ao endereço do CETRO. */
const inicio = (ctx) => ctx.raiz || "/";
const caminho = (ctx, resto) => (ctx.raiz || "") + resto;
const hrefImovel = (ctx, i) => caminho(ctx, `/${i.id}/${slugify(i.titulo) || "imovel"}`);
// Dados para o Google (schema.org). O "<" vira \u003c para nenhum texto fechar a tag.
const jsonLd = (x) => x ? `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, "\\u003c")}</script>` : "";

/* Google Tag Manager: o código padrão do Google, só com o ID — conferido no
   salvamento como GTM- e letras/números, então não carrega mais nada. */
function gtmHead(cfg) {
  if (!cfg.gtm_id) return "";
  return `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${esc(cfg.gtm_id)}');</script>`;
}
function gtmBody(cfg) {
  if (!cfg.gtm_id) return "";
  return `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${esc(cfg.gtm_id)}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
}

/* Moeda é metadado do preço (BRL ou USD): nunca há conversão, só a forma de escrever. */
const moeda = (v, cur = "BRL") => {
  if (v == null) return "";
  const inteiro = Math.abs(v - Math.round(v)) < 0.005;
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: cur === "USD" ? "USD" : "BRL", minimumFractionDigits: inteiro ? 0 : 2, maximumFractionDigits: inteiro ? 0 : 2 }).format(v);
};
const numero = (v) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(v);
const precoDe = (i) => (i.valor ? moeda(i.valor, i.moeda) + (i.finalidade === "aluguel" ? "<small>/mês</small>" : "") : "Consulte");
const precoTexto = (i) => (i.valor ? moeda(i.valor, i.moeda) + (i.finalidade === "aluguel" ? "/mês" : "") : "Valor sob consulta");

/* As unidades disponíveis de um empreendimento/loteamento (CETRO 12.4). Só o
   público: identificação, tipologia, bloco, área e preço na moeda da unidade.
   O fluxo de pagamento NÃO vai ao site — condição comercial é conversa. Estilo
   inline e cores herdadas, para servir nos temas claro e escuro dos modelos. */
function secaoUnidades(i) {
  const us = i.unidades || [];
  if (!us.length) return "";
  const linhas = us.map(u => `<tr><td style="padding:10px 8px;border-top:1px solid rgba(127,127,127,.25)"><b>${esc(u.identificacao)}</b>${u.bloco ? `<br><small style="opacity:.7">${esc(u.bloco)}</small>` : ""}</td>
    <td style="padding:10px 8px;border-top:1px solid rgba(127,127,127,.25)">${esc(u.tipologia || "")}</td>
    <td style="padding:10px 8px;border-top:1px solid rgba(127,127,127,.25);white-space:nowrap">${u.area ? numero(u.area) + " m²" : ""}</td>
    <td style="padding:10px 8px;border-top:1px solid rgba(127,127,127,.25);text-align:right;white-space:nowrap"><b>${u.preco ? moeda(u.preco, u.moeda) : "Consulte"}</b></td></tr>`).join("");
  return `<div class="secao unidades"><h2>Unidades disponíveis</h2><div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:15px">
    <thead><tr style="text-align:left;opacity:.7;font-size:13px"><th style="padding:6px 8px">Unidade</th><th style="padding:6px 8px">Tipologia</th><th style="padding:6px 8px">Área</th><th style="padding:6px 8px;text-align:right">Preço</th></tr></thead>
    <tbody>${linhas}</tbody></table></div></div>`;
}

function telefoneLegivel(n) {
  const d = String(n || "").replace(/^55/, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}
const wa = (numeroWa, texto) => `https://wa.me/${numeroWa}?text=${encodeURIComponent(texto)}`;

// Tom suave da cor da marca, para fundos de etiqueta. Misturar com branco
// mantém a família da cor sem inventar uma segunda cor de marca.
function suave(hex, quanto = 0.9) {
  const n = hex.replace("#", "");
  return "#" + [0, 1, 2].map(i => {
    const c = parseInt(n.slice(i * 2, i * 2 + 2), 16);
    return Math.round(c + (255 - c) * quanto).toString(16).padStart(2, "0");
  }).join("");
}

const ICO = {
  /* O ícone do WhatsApp é PREENCHIDO e sem traço. O CSS geral dos ícones põe
     `stroke` em todo svg (os outros são desenhos de linha), e com traço por
     cima o contorno do balão engrossava e os detalhes do fone viravam borrão —
     "qualidade baixa" na tela, sem nada errado no arquivo. Caminho oficial,
     com precisão total. */
  wpp: '<svg viewBox="0 0 24 24" aria-hidden="true" style="stroke:none"><path fill="currentColor" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>',
  cama: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7M3 14h18M3 18v2M21 18v2M7 9V6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3"/></svg>',
  banho: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16v3a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-3ZM6 12V5a2 2 0 0 1 3.5-1.3M7 19l-1 2M17 19l1 2"/></svg>',
  suite: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M2 21h20M12 12h.01M16 7h3a1 1 0 0 1 1 1v13"/></svg>',
  carro: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17h14M5 17v2M19 17v2M4 17v-5l2-5h12l2 5v5M4 12h16M7.5 14.5h.01M16.5 14.5h.01"/></svg>',
  area: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM4 9h3M4 14h3M9 4v3M14 4v3"/></svg>',
  pino: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/></svg>',
  voltar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  seta: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
  fechar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  grade: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>',
  casa: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11 12 4l9 7M5 10v10h14V10"/></svg>',
};

function caracteristicas(i, curto) {
  const itens = [];
  if (i.quartos) itens.push(["cama", i.quartos, i.quartos > 1 ? "quartos" : "quarto"]);
  if (!curto && i.suites) itens.push(["suite", i.suites, i.suites > 1 ? "suítes" : "suíte"]);
  if (i.banheiros) itens.push(["banho", i.banheiros, i.banheiros > 1 ? "banheiros" : "banheiro"]);
  if (i.vagas) itens.push(["carro", i.vagas, i.vagas > 1 ? "vagas" : "vaga"]);
  if (i.tipo === "casa" && i.area_util) itens.push(["area", `${numero(i.area_util)} m²`, curto ? "" : "construídos"]);
  if ((i.tipo === "terreno" || !curto) && i.terreno) itens.push(["area", `${numero(i.terreno)} m²`, curto ? "" : "de terreno"]);
  return itens;
}

/* Pixel do Facebook: o código padrão da Meta, só quando o gestor informou o
   ID — e o ID já foi conferido como só dígitos em `salvarSite`, então não há
   como ele carregar outra coisa para dentro da página. */
function pixel(cfg, extra = "") {
  if (!cfg.pixel_id) return "";
  const id = esc(cfg.pixel_id);
  return `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');${extra}</script><noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1"/></noscript>`;
}

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html{-webkit-text-size-adjust:100%}
body{font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#F6F6F3;color:#16181D;line-height:1.5;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
img{display:block;max-width:100%}
svg{width:1em;height:1em;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.wrap{max-width:1180px;margin:0 auto;padding:0 20px}
.topo{position:sticky;top:0;z-index:20;background:rgba(255,255,255,.94);backdrop-filter:saturate(1.4) blur(10px);-webkit-backdrop-filter:saturate(1.4) blur(10px);border-bottom:1px solid #E7E7E2}
.topo .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;height:68px}
.marca{display:flex;align-items:center;gap:10px;min-width:0}
.marca img{height:48px;width:auto;max-width:210px;object-fit:contain}
.marca span{font-weight:700;font-size:18px;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:0;border-radius:12px;font:inherit;font-weight:600;cursor:pointer;white-space:nowrap;transition:filter .15s,transform .15s}
.btn:hover{filter:brightness(1.12)}
.btn:active{transform:scale(.98)}
.btn-marca{background:var(--marca);color:#fff;padding:11px 18px;font-size:15px}
.btn-marca svg{font-size:19px}
.btn-lg{width:100%;padding:15px 20px;font-size:16px}
.btn-claro{background:#fff;color:#16181D;border:1px solid #DADAD4;padding:10px 16px;font-size:14px}
.heroi{background:var(--marca);color:#fff;padding:40px 0 84px}
.heroi h1{font-size:clamp(26px,3.6vw,38px);line-height:1.12;letter-spacing:-.02em;font-weight:700;max-width:760px}
.heroi p{margin-top:12px;font-size:16px;opacity:.82}
.busca{background:#fff;border-radius:18px;box-shadow:0 12px 40px rgba(16,24,40,.12);padding:18px;margin-top:-62px;position:relative}
.abas{display:flex;gap:4px;background:#F1F1ED;border-radius:12px;padding:4px;width:max-content;max-width:100%;margin-bottom:14px}
.abas a{padding:8px 18px;border-radius:9px;font-size:14px;font-weight:600;color:#5F6670}
.abas a.on{background:#fff;color:#16181D;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.campos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) auto;gap:10px}
.campos.c3{grid-template-columns:repeat(3,minmax(0,1fr)) auto}
.campos select{appearance:none;-webkit-appearance:none;width:100%;font:inherit;font-size:15px;color:#16181D;background:#F8F8F5 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235F6670' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center/16px;border:1px solid #E2E2DC;border-radius:12px;padding:13px 36px 13px 14px;min-height:48px}
.campos .btn{min-height:48px;padding:0 26px}
.resumo{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:34px 0 16px}
.resumo h2{font-size:20px;letter-spacing:-.01em}
.resumo a{font-size:14px;color:#5F6670;text-decoration:underline}
.grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:20px}
.card{background:#fff;border-radius:16px;overflow:hidden;border:1px solid #ECECE7;display:flex;flex-direction:column;transition:box-shadow .2s,transform .2s}
.card:hover{box-shadow:0 14px 34px rgba(16,24,40,.10);transform:translateY(-2px)}
.card .foto{position:relative;aspect-ratio:3/2;background:#EDEDE8;overflow:hidden}
.card .foto img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.sem-foto{width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#B9BDB5;font-size:44px}
.selo{position:absolute;top:12px;left:12px;background:rgba(255,255,255,.95);color:#16181D;font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px}
.card .info{padding:14px 16px 16px;display:flex;flex-direction:column;gap:5px;flex:1}
.preco{font-size:22px;font-weight:700;letter-spacing:-.01em;color:#16181D}
.preco small{font-size:14px;font-weight:500;color:#5F6670;margin-left:2px}
.card h3{font-size:15px;font-weight:600;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.onde{display:flex;align-items:center;gap:5px;font-size:13.5px;color:#5F6670}
.feats{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:auto;padding-top:10px;border-top:1px solid #F0F0EB;font-size:13.5px;color:#3E434B}
.feats span{display:inline-flex;align-items:center;gap:6px}
.feats svg{font-size:17px;color:#7A808A}
.vazio{background:#fff;border:1px solid #ECECE7;border-radius:16px;padding:48px 24px;text-align:center}
.vazio h3{font-size:18px}
.vazio p{color:#5F6670;margin:8px 0 20px}
.paginas{display:flex;justify-content:center;gap:8px;margin:34px 0 0}
.rodape{margin-top:64px;border-top:1px solid #E7E7E2;background:#fff;padding:32px 0;color:#5F6670;font-size:14px}
.rodape .wrap{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;justify-content:space-between}
.rodape b{color:#16181D}
.rodape .fina{font-size:12px;color:#9AA0A8}
/* Página do imóvel */
.volta{display:inline-flex;align-items:center;gap:4px;font-size:14px;color:#5F6670;margin:22px 0 14px}
.volta svg{font-size:18px}
.gal{position:relative;border-radius:18px;overflow:hidden;background:#1a1a1a}
.trilho{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;height:clamp(280px,52vw,600px)}
.trilho::-webkit-scrollbar{display:none}
.trilho button{flex:0 0 100%;scroll-snap-align:center;border:0;padding:0;background:none;cursor:zoom-in}
.trilho img{width:100%;height:100%;object-fit:cover}
.gal .nav{position:absolute;top:50%;transform:translateY(-50%);width:44px;height:44px;border-radius:999px;border:0;background:rgba(255,255,255,.92);color:#16181D;display:flex;align-items:center;justify-content:center;font-size:22px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.18)}
.gal .ant{left:14px}.gal .prox{right:14px}
.gal .cont{position:absolute;right:14px;bottom:14px;background:rgba(0,0,0,.62);color:#fff;font-size:13px;font-weight:600;padding:5px 11px;border-radius:999px}
.miniaturas{display:flex;gap:8px;overflow-x:auto;padding:10px 0 2px;scrollbar-width:thin}
.miniaturas button{flex:0 0 auto;width:92px;height:66px;border-radius:10px;overflow:hidden;border:2px solid transparent;padding:0;cursor:pointer;opacity:.7;background:none}
.miniaturas button.on{border-color:var(--marca);opacity:1}
.miniaturas img{width:100%;height:100%;object-fit:cover}
/* No computador a galeria vira MOSAICO: uma foto grande e até quatro menores
   ao lado, numa altura contida. A foto única de 600px ocupava a tela inteira
   e empurrava preço, ficha e WhatsApp para baixo da dobra (pedido do Ali,
   24/09/2026). No celular continua o carrossel, que é o gesto de lá. */
.mosaico{display:none}
@media (min-width:901px){
  .gal,.miniaturas{display:none}
  .mosaico{display:grid;position:relative;gap:8px;height:clamp(300px,30vw,400px);border-radius:18px;overflow:hidden;
    grid-template-columns:2fr 1fr 1fr;grid-template-rows:1fr 1fr}
  .mosaico button{border:0;padding:0;background:#E9E9E4;cursor:zoom-in;overflow:hidden;min-height:0}
  .mosaico img{width:100%;height:100%;object-fit:cover;transition:transform .35s}
  .mosaico button:hover img{transform:scale(1.03)}
  .mosaico button:first-child{grid-row:1/3;grid-column:1/2}
  /* Uma foto só: inteira, sem corte — foto de celular em pé cortada numa faixa
     larga mostraria só o meio do cômodo. */
  .mosaico.m1{grid-template-columns:1fr;background:#1a1a1a}
  .mosaico.m1 img{object-fit:contain}
  .mosaico.m1 button{background:#1a1a1a}
  .mosaico.m1 button:first-child{grid-column:1/2}
  .mosaico.m2{grid-template-columns:1fr 1fr}
  .mosaico.m2 button:nth-child(2){grid-row:1/3}
  .mosaico.m3 button:nth-child(n+2){grid-column:2/4}
  .mosaico.m4 button:nth-child(2){grid-column:2/4}
  .mosaico .todas{position:absolute;right:14px;bottom:14px;background:#fff;color:#16181D;border:0;border-radius:10px;padding:9px 14px;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.16);display:inline-flex;align-items:center;gap:6px}
}
.corpo{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:40px;margin-top:28px;align-items:start}
.corpo h1{font-size:clamp(24px,3.2vw,32px);line-height:1.2;letter-spacing:-.02em}
.corpo .onde{font-size:15px;margin-top:8px}
.etiquetas{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.etiqueta{background:var(--suave);color:var(--marca);font-size:12.5px;font-weight:600;padding:5px 11px;border-radius:999px}
.ficha{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px;margin:26px 0 8px}
.ficha div{background:#fff;border:1px solid #ECECE7;border-radius:14px;padding:14px 16px}
.ficha svg{font-size:22px;color:var(--marca)}
.ficha b{display:block;font-size:17px;margin-top:8px}
.ficha span{font-size:13px;color:#5F6670}
.secao{margin-top:34px}
.secao h2{font-size:19px;letter-spacing:-.01em;margin-bottom:12px}
.texto{white-space:pre-line;color:#30343B;font-size:15.5px;line-height:1.7}
.video{width:100%;border-radius:16px;background:#000;max-height:520px}
.lateral{position:sticky;top:92px;background:#fff;border:1px solid #ECECE7;border-radius:18px;padding:24px;box-shadow:0 10px 30px rgba(16,24,40,.06)}
.lateral .rot{font-size:13px;color:#5F6670;font-weight:600}
.lateral .preco{font-size:30px;margin:4px 0 14px}
.custos{border-top:1px solid #F0F0EB;padding-top:12px;margin-bottom:18px;font-size:14px;color:#5F6670;display:flex;flex-direction:column;gap:6px}
.custos div{display:flex;justify-content:space-between;gap:6px}
.custos b{color:#16181D;font-weight:600}
.lateral .cod{text-align:center;font-size:12.5px;color:#9AA0A8;margin-top:12px}
.barra-cel{display:none}
/* Tela cheia das fotos. O X e o contador moram numa faixa PRÓPRIA no alto,
   abaixo da área do relógio e da bateria do iPhone (safe-area) — antes o X
   ficava sobre a barra de status, onde o dedo não acerta, e o fundo meio
   transparente deixava o preço e o botão da página aparecerem por baixo
   (pedido do Ali, 24/09/2026). */
.caixa{position:fixed;inset:0;height:100vh;height:100dvh;background:#000;z-index:100;display:none;flex-direction:column;
  padding:calc(64px + env(safe-area-inset-top)) 0 calc(16px + env(safe-area-inset-bottom))}
.caixa.on{display:flex}
.caixa .trilho{flex:1;height:auto;min-height:0}
.caixa .trilho img{object-fit:contain}
.caixa .trilho button{cursor:default}
.caixa .fecha{position:absolute;top:calc(10px + env(safe-area-inset-top));right:12px;z-index:2;width:46px;height:46px;border-radius:999px;border:0;background:rgba(255,255,255,.16);color:#fff;font-size:24px;display:flex;align-items:center;justify-content:center;cursor:pointer}
.caixa .nav{position:absolute;top:50%;transform:translateY(-50%);width:48px;height:48px;border-radius:999px;border:0;background:rgba(255,255,255,.14);color:#fff;font-size:24px;display:flex;align-items:center;justify-content:center;cursor:pointer}
.caixa .ant{left:14px}.caixa .prox{right:14px}
.caixa .cont{position:absolute;left:18px;top:calc(22px + env(safe-area-inset-top));color:#fff;font-size:15px;font-weight:600}
.aviso{max-width:560px;margin:72px auto;background:#fff;border:1px solid #ECECE7;border-radius:18px;padding:40px 28px;text-align:center}
.aviso h1{font-size:24px;letter-spacing:-.01em}
.aviso p{color:#5F6670;margin:10px 0 24px}
.aviso .acoes{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
@media (max-width:900px){
  .corpo{grid-template-columns:1fr;gap:0}
  .lateral{display:none}
  .barra-cel{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:30;background:#fff;border-top:1px solid #E7E7E2;padding:12px 16px calc(12px + env(safe-area-inset-bottom));align-items:center;gap:12px;box-shadow:0 -6px 20px rgba(0,0,0,.06)}
  .barra-cel .preco{font-size:19px}
  .barra-cel .btn{flex-shrink:0;padding:13px 18px}
  body.tem-barra{padding-bottom:84px}
  .preco-cel{display:block!important}
}
@media (max-width:760px){
  .wrap{padding:0 16px}
  .topo .wrap{height:60px}
  .marca img{height:34px}
  .topo .btn-marca span{display:none}
  .topo .btn-marca{padding:10px 12px}
  .marca img{height:40px}
  .heroi{padding:28px 0 80px}
  .heroi p{font-size:15px;margin-top:8px}
  /* Filtros no celular (pedido do Ali, 24/09/2026): as abas ocupam a largura
     inteira em três partes iguais, e os campos formam uma grade 2×2 sem buraco
     — sem o filtro de valor, o Buscar entra no 4º lugar ao lado de Quartos;
     com ele, os quatro campos fecham a grade e o Buscar vai embaixo. Antes o
     Quartos ficava sozinho numa linha com meia linha vazia ao lado. */
  .busca{padding:12px;border-radius:16px}
  .abas{width:100%;display:grid;grid-template-columns:repeat(3,1fr);margin-bottom:10px}
  .abas a{text-align:center;padding:9px 0}
  .campos,.campos.c3{grid-template-columns:1fr 1fr;gap:8px}
  .campos select{min-height:46px;padding:11px 32px 11px 12px;background-position:right 10px center}
  .campos .btn{grid-column:1/-1;min-height:46px}
  .campos.c3 .btn{grid-column:auto;padding:0 12px}
  .gal{border-radius:0;margin:0 -16px}
  .gal .trilho{height:75vw}
  .gal .nav{display:none}
  .miniaturas{display:none}
  .volta{margin:14px 0 10px}
  .ficha{grid-template-columns:repeat(2,1fr)}
  .caixa .nav{display:none}
}
/* No celular o card vira uma LINHA (foto ao lado do texto), como nas listas
   dos portais: empilhado, cada imóvel ocupava a tela inteira e um catálogo de
   40 imóveis virava uma rolagem sem fim (pedido do Ali, 24/09/2026). */
@media (max-width:560px){
  .grade{grid-template-columns:1fr;gap:12px}
  .card{flex-direction:row;border-radius:14px}
  .card:hover{transform:none}
  .card .foto{width:40%;flex-shrink:0;aspect-ratio:auto;min-height:128px}
  .card .info{padding:11px 12px;gap:3px;min-width:0}
  .card .preco{font-size:17px}
  .card .preco small{font-size:12px}
  .card h3{font-size:13.5px}
  .card .onde{font-size:12px}
  .card .feats{font-size:12px;gap:4px 10px;padding-top:7px}
  .card .feats svg{font-size:14px}
  .selo{top:8px;left:8px;font-size:10.5px;padding:3px 8px}
  .resumo{margin:24px 0 12px}
  .resumo h2{font-size:17px}
}
.preco-cel{display:none;margin-top:14px}
.preco-cel .preco{font-size:26px}
.preco-cel .custos{border:0;padding:0;margin:6px 0 0;flex-direction:row;flex-wrap:wrap;gap:4px 16px}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important}}
`;

function moldura({ ctx, titulo, descricao, url, imagem, corpo, extraHead = "", pixelExtra = "", indexar = true, classeBody = "", dados = null }) {
  const { org, marca, cfg, base } = ctx;
  const cor = marca.cor;
  const logo = marca.logo ? abs(base, marca.logo) : null;
  const portal = inicio(ctx);
  const numeroWa = cfg.whatsapp;
  const msgGeral = `Olá! Vim pelo site da ${org.name} e gostaria de ajuda para encontrar um imóvel.`;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
${gtmHead(cfg)}${verificacaoGoogle(cfg)}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}">
${indexar ? "" : '<meta name="robots" content="noindex">'}
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(org.name)}">
<meta property="og:title" content="${esc(titulo)}"><meta property="og:description" content="${esc(descricao)}">
<meta property="og:url" content="${esc(url)}">${imagem ? `<meta property="og:image" content="${esc(imagem)}"><meta name="twitter:card" content="summary_large_image">` : ""}
<meta name="theme-color" content="${esc(cor)}">
${logo ? `<link rel="icon" href="${esc(logo)}">` : ""}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>:root{--marca:${cor};--suave:${suave(cor)}}${CSS}</style>
${extraHead}${pixel(cfg, pixelExtra)}${jsonLd(dados)}
</head><body class="${classeBody}">${gtmBody(cfg)}
<header class="topo"><div class="wrap">
  <a class="marca" href="${portal}" aria-label="${esc(org.name)} — início">${logo ? `<img src="${esc(logo)}" alt="${esc(org.name)}">` : `<span>${esc(org.name)}</span>`}</a>
  <a class="btn btn-marca" data-contato href="${esc(wa(numeroWa, msgGeral))}" target="_blank" rel="noopener">${ICO.wpp}<span>Fale conosco</span></a>
</div></header>
${corpo}
<footer class="rodape"><div class="wrap">
  <div><b>${esc(org.name)}</b><br>WhatsApp ${esc(telefoneLegivel(numeroWa))}</div>
  <div class="fina">${cfg.pixel_id || cfg.gtm_id ? "Este site usa cookies para medir anúncios e visitas. · " : ""}© ${new Date().getFullYear()} ${esc(org.name)} · Site por CETRO</div>
</div></footer>
<script>
document.querySelectorAll('[data-contato]').forEach(function(a){a.addEventListener('click',function(){try{if(window.fbq)fbq('track','Lead',{content_name:a.getAttribute('data-nome')||'Site'})}catch(e){}})});
</script>
</body></html>`;
}

function cartao(i, ctx) {
  const href = hrefImovel(ctx, i);
  const feats = caracteristicas(i, true).map(([ic, v, r]) => `<span>${ICO[ic]}${esc(v)}${r ? " " + esc(r) : ""}</span>`).join("");
  return `<a class="card" href="${href}">
  <div class="foto">${i.fotos[0] ? imgFoto(i.fotos[0], { alt: altDaFoto(i), sizes: "(max-width: 600px) 40vw, (max-width: 1000px) 33vw, 300px" }) : `<div class="sem-foto">${ICO.casa}</div>`}
    <span class="selo">${i.finalidade === "aluguel" ? "Para alugar" : "À venda"}</span></div>
  <div class="info">
    <div class="preco">${precoDe(i)}</div>
    <h3>${esc(i.titulo)}</h3>
    ${i.local.curta ? `<div class="onde">${ICO.pino}${esc(i.local.curta)}</div>` : ""}
    ${feats ? `<div class="feats">${feats}</div>` : ""}
  </div></a>`;
}

/* Os dados para o Google (schema.org) — da imobiliária e de cada imóvel. Um
   lugar só para todos os modelos do site. */
export function dadosDaImobiliaria(ctx) {
  const { org, cfg, base } = ctx;
  return {
    "@context": "https://schema.org", "@type": "RealEstateAgent", name: org.name, url: base + inicio(ctx),
    ...(ctx.marca.logo ? { logo: abs(base, ctx.marca.logo), image: abs(base, ctx.marca.logo) } : {}),
    ...(cfg.whatsapp ? { telephone: "+" + cfg.whatsapp } : {}),
    ...(cfg.seo_descricao ? { description: cfg.seo_descricao } : {}),
  };
}
export function dadosDoImovel(ctx, i, url) {
  const { org, base } = ctx;
  return {
    "@context": "https://schema.org", "@type": "RealEstateListing", name: i.titulo, url,
    ...(i.descricao ? { description: i.descricao.slice(0, 500) } : {}),
    ...(i.fotos.length ? { image: i.fotos.slice(0, 10).map(u => abs(base, u)) } : {}),
    ...(i.local.curta ? { contentLocation: { "@type": "Place", name: i.local.curta,
      ...(i.lugar && (i.lugar.cidade || i.lugar.uf) ? { address: { "@type": "PostalAddress",
        ...(i.lugar.bairro ? { streetAddress: i.lugar.bairro } : {}),
        ...(i.lugar.cidade ? { addressLocality: i.lugar.cidade } : {}),
        ...(i.lugar.uf ? { addressRegion: i.lugar.uf } : {}), addressCountry: "BR" } } : {}) } } : {}),
    offers: { "@type": "Offer", availability: "https://schema.org/InStock", businessFunction: i.finalidade === "aluguel" ? "http://purl.org/goodrelations/v1#LeaseOut" : "http://purl.org/goodrelations/v1#Sell",
      ...(i.valor ? { price: Number(i.valor), priceCurrency: i.moeda === "USD" ? "USD" : "BRL" } : {}),
      seller: { "@type": "RealEstateAgent", name: org.name } },
  };
}
/* O TÍTULO DA PÁGINA DO IMÓVEL e o TEXTO DAS FOTOS (16/10/2026). É o que o
   Google mostra no resultado e o que ele lê numa imagem. O título leva o lugar
   quando o nome do imóvel não o diz ("Studio Pé na Areia | Japaratinga | VJ
   Imóveis"): quem procura no Google procura pelo lugar. Um lugar só para os
   cinco modelos. */
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function lugarQueFalta(i) {
  const l = i.lugar || {};
  const nome = semAcento(i.titulo);
  return [l.bairro, l.cidade].filter(x => x && !nome.includes(semAcento(x))).join(", ");
}
export function tituloDoImovel(ctx, i) {
  const lugar = lugarQueFalta(i);
  return [i.titulo, lugar, ctx.org.name].filter(Boolean).join(" | ");
}
export function altDaFoto(i, n = null, total = 0) {
  const tipo = i.tipo === "terreno" ? "terreno" : i.empreendimento ? "empreendimento" : "imóvel";
  const lugar = lugarQueFalta(i);
  const base = `${i.titulo}${lugar ? ` em ${lugar}` : ""} — ${tipo} ${i.finalidade === "aluguel" ? "para alugar" : "à venda"}`;
  return n == null ? base : `${base}, foto ${n + 1}${total ? ` de ${total}` : ""}`;
}

/* A descrição curta do imóvel (meta description e prévia no WhatsApp). */
export const resumoDoImovel = (i) =>
  [precoTexto(i), caracteristicas(i, true).map(([, v, r]) => `${v}${r ? " " + r : ""}`).join(", "), i.local.curta].filter(Boolean).join(" · ");
/* O evento do Pixel ao abrir um imóvel. */
export const pixelDoImovel = (i) =>
  `fbq('track','ViewContent',{content_ids:['${esc(i.codigo)}'],content_name:${JSON.stringify(i.titulo).replace(/</g, "\\u003c")},content_type:'product'${i.valor ? `,value:${Number(i.valor)},currency:'${i.moeda === "USD" ? "USD" : "BRL"}'` : ""}});`;

export function paginaPortal(ctx, query) {
  const { org, cfg, base } = ctx;
  const f = filtrosDe(query);
  const c = catalogo(org.id, f);
  const portal = inicio(ctx);
  const link = (mudar) => {
    const q = { ...f, ...mudar };
    if (!q.finalidade) delete q.ate;
    const s = new URLSearchParams();
    for (const k of ["finalidade", "tipo", "cidade", "quartos", "ate"]) if (q[k]) s.set(k, q[k]);
    if (q.p > 1) s.set("p", q.p);
    const t = s.toString();
    return portal + (t ? "?" + t : "");
  };
  const aba = (v, t) => `<a href="${esc(link({ finalidade: v, ate: 0, p: 1 }))}" class="${f.finalidade === v ? "on" : ""}">${t}</a>`;
  const opt = (v, t, atual) => `<option value="${esc(v)}"${String(atual) === String(v) ? " selected" : ""}>${esc(t)}</option>`;
  const faixas = f.finalidade ? FAIXAS[f.finalidade] : null;
  const filtrando = f.tipo || f.cidade || f.quartos || f.ate || f.finalidade;
  // SEO (04/10/2026): título e descrição escolhidos pela imobiliária valem na página inicial.
  const titulo = cfg.seo_titulo || `${org.name} — Imóveis à venda e para alugar`;
  const capa = c.itens.find(i => i.fotos[0]);
  const imagem = ctx.marca.logo ? abs(base, ctx.marca.logo) : capa ? abs(base, capa.fotos[0]) : null;
  const nomeLista = f.finalidade === "aluguel" ? "para alugar" : f.finalidade === "venda" ? "à venda" : "disponíveis";

  const corpo = `
<section class="heroi"><div class="wrap">
  <h1>${esc(cfg.frase || FRASE_PADRAO)}</h1>
  <p>${c.disponiveis} ${c.disponiveis === 1 ? "imóvel disponível" : "imóveis disponíveis"} · ${esc(org.name)}</p>
</div></section>
<main class="wrap">
  <form class="busca" method="get" action="${portal}" onsubmit="Array.prototype.forEach.call(this.elements,function(e){if(e.name&&!e.value)e.disabled=true})">
    <nav class="abas" aria-label="Tipo de negócio">${aba("", "Todos")}${aba("venda", "Comprar")}${aba("aluguel", "Alugar")}</nav>
    ${f.finalidade ? `<input type="hidden" name="finalidade" value="${esc(f.finalidade)}">` : ""}
    <div class="campos${faixas ? "" : " c3"}">
      <select name="tipo" aria-label="Tipo de imóvel">${opcoesDeTipo(c.tipos, f.tipo, "Tipo")}</select>
      <select name="cidade" aria-label="Cidade">${opt("", "Cidade", f.cidade)}${c.cidades.map(x => opt(x, x, f.cidade)).join("")}</select>
      <select name="quartos" aria-label="Quartos">${opt("", "Quartos", f.quartos || "")}${[1, 2, 3, 4].map(n => opt(n, `${n}+ quartos`, f.quartos || "")).join("")}</select>
      ${faixas
        ? `<select name="ate" aria-label="Valor máximo">${opt("", "Valor máximo", f.ate || "")}${faixas.map(v => opt(v, "até " + moeda(v), f.ate || "")).join("")}</select>`
        : ""}
      <button class="btn btn-marca" type="submit">Buscar</button>
    </div>
  </form>
  <div class="resumo">
    <h2>${c.total} ${c.total === 1 ? "imóvel" : "imóveis"} ${nomeLista}</h2>
    ${filtrando ? `<a href="${portal}">Limpar filtros</a>` : ""}
  </div>
  ${c.itens.length
    ? `<div class="grade">${c.itens.map(i => cartao(i, ctx)).join("")}</div>`
    : `<div class="vazio"><h3>Nenhum imóvel com esses filtros</h3><p>Conte pra gente o que você procura — muitas vezes o imóvel certo ainda não foi anunciado.</p>
       <a class="btn btn-marca" data-contato href="${esc(wa(cfg.whatsapp, `Olá! Vim pelo site da ${org.name} e não encontrei o que procuro. Pode me ajudar?`))}" target="_blank" rel="noopener">${ICO.wpp}Falar no WhatsApp</a></div>`}
  ${c.paginas > 1 ? `<nav class="paginas">${f.p > 1 ? `<a class="btn btn-claro" href="${esc(link({ p: f.p - 1 }))}">Anterior</a>` : ""}<span class="btn btn-claro" aria-current="page">${f.p} de ${c.paginas}</span>${f.p < c.paginas ? `<a class="btn btn-claro" href="${esc(link({ p: f.p + 1 }))}">Próxima</a>` : ""}</nav>` : ""}
</main>`;
  return moldura({
    ctx, titulo, corpo, imagem,
    descricao: cfg.seo_descricao || `${c.disponiveis} imóveis à venda e para alugar. Fale com a ${org.name} pelo WhatsApp.`,
    url: base + link({}),
    // Página de busca filtrada não entra no Google: seria a mesma vitrine com mil endereços.
    indexar: !filtrando && f.p === 1,
    dados: dadosDaImobiliaria(ctx),
  });
}

export function paginaImovel(ctx, i) {
  const { org, cfg, base } = ctx;
  const portal = inicio(ctx);
  const url = base + hrefImovel(ctx, i);
  const msg = `Olá! Tenho interesse no imóvel "${i.titulo}" (cód. ${i.codigo}) que vi no site: ${url}`;
  const linkWa = wa(cfg.whatsapp, msg);
  const fotos = i.fotos;
  const ficha = caracteristicas(i, false).map(([ic, v, r]) => `<div>${ICO[ic]}<b>${esc(v)}</b><span>${esc(r || "")}</span></div>`).join("");
  const custos = [
    i.valor_aluguel ? `<div><span>Aluguel</span><b>${moeda(i.valor_aluguel, i.moeda)}/mês</b></div>` : "",
    i.condominio ? `<div><span>Condomínio</span><b>${moeda(i.condominio)}/mês</b></div>` : "",
    i.iptu ? `<div><span>IPTU</span><b>${moeda(i.iptu)}/ano</b></div>` : "",
  ].join("");
  const rotulo = i.finalidade === "aluguel" ? "Aluguel" : "Venda";
  const slides = (zoom) => fotos.map((u, n) => `<button type="button" data-i="${n}" aria-label="Foto ${n + 1} de ${fotos.length}">${imgFoto(u, { alt: altDaFoto(i, n, fotos.length), sizes: "100vw", lazy: n > 0 || zoom })}</button>`).join("");

  const galeria = fotos.length
    ? `<div class="gal" id="gal"><div class="trilho">${slides(false)}</div>
        ${fotos.length > 1 ? `<button class="nav ant" type="button" aria-label="Foto anterior">${ICO.voltar}</button><button class="nav prox" type="button" aria-label="Próxima foto">${ICO.seta}</button><span class="cont">1 / ${fotos.length}</span>` : ""}</div>
       <div class="mosaico m${Math.min(fotos.length, 5)}">${fotos.slice(0, 5).map((u, n) => `<button type="button" data-i="${n}" aria-label="Ampliar foto ${n + 1} de ${fotos.length}">${imgFoto(u, { alt: altDaFoto(i, n, fotos.length), sizes: n ? "300px" : "(max-width: 1000px) 100vw, 640px", lazy: !!n })}</button>`).join("")}
         ${fotos.length > 1 ? `<button type="button" class="todas" data-i="0">${ICO.grade}Ver as ${fotos.length} fotos</button>` : ""}</div>
       ${fotos.length > 1 ? `<div class="miniaturas">${fotos.map((u, n) => `<button type="button" data-i="${n}" class="${n ? "" : "on"}" aria-label="Ver foto ${n + 1}">${imgFoto(u, { sizes: "120px" })}</button>`).join("")}</div>` : ""}
       <div class="caixa" id="caixa" role="dialog" aria-modal="true" aria-label="Fotos do imóvel"><button class="fecha" type="button" aria-label="Fechar">${ICO.fechar}</button><div class="trilho">${slides(true)}</div>
        ${fotos.length > 1 ? `<button class="nav ant" type="button" aria-label="Foto anterior">${ICO.voltar}</button><button class="nav prox" type="button" aria-label="Próxima foto">${ICO.seta}</button>` : ""}<span class="cont">1 / ${fotos.length}</span></div>`
    : `<div class="gal"><div class="trilho"><div class="sem-foto" style="flex:1;background:#EDEDE8">${ICO.casa}</div></div></div>`;


  const corpo = `
<main class="wrap">
  <a class="volta" href="${portal}">${ICO.voltar}Todos os imóveis</a>
  ${galeria}
  <div class="corpo">
    <article>
      <div class="etiquetas"><span class="etiqueta">${i.finalidade === "aluguel" ? "Para alugar" : i.valor_aluguel ? "Venda e aluguel" : "À venda"}</span>${i.modalidade ? `<span class="etiqueta">Aceita ${esc(i.modalidade)}</span>` : ""}</div>
      <h1>${esc(i.titulo)}</h1>
      ${i.local.linha ? `<p class="onde">${ICO.pino}${esc(i.local.linha)}</p>` : ""}
      <div class="preco-cel"><div class="preco">${precoDe(i)}</div>${custos ? `<div class="custos">${custos}</div>` : ""}</div>
      ${ficha ? `<div class="ficha">${ficha}</div>` : ""}
      ${i.descricao ? `<div class="secao"><h2>Sobre o imóvel</h2><p class="texto">${esc(i.descricao)}</p></div>` : ""}
      ${caracteristicasHtml(i)}
      ${secaoUnidades(i)}
      ${i.video ? `<div class="secao"><h2>Vídeo</h2><video class="video" src="${esc(i.video)}" controls preload="metadata" playsinline></video></div>` : ""}
    </article>
    <aside class="lateral">
      <div class="rot">${rotulo}</div>
      <div class="preco">${precoDe(i)}</div>
      ${custos ? `<div class="custos">${custos}</div>` : ""}
      <a class="btn btn-marca btn-lg" data-contato data-nome="${esc(i.titulo)}" href="${esc(linkWa)}" target="_blank" rel="noopener">${ICO.wpp}Falar no WhatsApp</a>
      <div class="cod">Código do imóvel: ${esc(i.codigo)}</div>
    </aside>
  </div>
</main>
<div class="barra-cel"><div style="flex:1;min-width:0"><div class="preco">${precoDe(i)}</div></div>
  <a class="btn btn-marca" data-contato data-nome="${esc(i.titulo)}" href="${esc(linkWa)}" target="_blank" rel="noopener">${ICO.wpp}WhatsApp</a></div>
<script>
(function(){
  function montar(raiz,aoMudar){
    if(!raiz)return null;var t=raiz.querySelector('.trilho'),c=raiz.querySelector('.cont'),n=t.children.length;
    function atual(){return Math.round(t.scrollLeft/Math.max(1,t.clientWidth))}
    function ir(k,suave){k=(k+n)%n;t.scrollTo({left:k*t.clientWidth,behavior:suave===false?'auto':'smooth'})}
    t.addEventListener('scroll',function(){var k=atual();if(c)c.textContent=(k+1)+' / '+n;if(aoMudar)aoMudar(k)},{passive:true});
    var a=raiz.querySelector('.ant'),p=raiz.querySelector('.prox');
    if(a)a.onclick=function(e){e.stopPropagation();ir(atual()-1)};if(p)p.onclick=function(e){e.stopPropagation();ir(atual()+1)};
    return{ir:ir,atual:atual,trilho:t};
  }
  var mini=document.querySelectorAll('.miniaturas button');
  var g=montar(document.getElementById('gal'),function(k){mini.forEach(function(b,j){b.classList.toggle('on',j===k)})});
  mini.forEach(function(b){b.onclick=function(){g.ir(+b.dataset.i)}});
  var cx=document.getElementById('caixa'),z=montar(cx);
  function fechar(){cx.classList.remove('on');document.body.style.overflow=''}
  function abrir(k){cx.classList.add('on');document.body.style.overflow='hidden';requestAnimationFrame(function(){z.ir(k,false)})}
  if(g&&cx){g.trilho.querySelectorAll('button').forEach(function(b){b.onclick=function(){abrir(+b.dataset.i)}});
    document.querySelectorAll('.mosaico button').forEach(function(b){b.onclick=function(){abrir(+b.dataset.i)}});
    cx.querySelector('.fecha').onclick=fechar;
    document.addEventListener('keydown',function(e){if(!cx.classList.contains('on'))return;if(e.key==='Escape')fechar();if(e.key==='ArrowRight')z.ir(z.atual()+1);if(e.key==='ArrowLeft')z.ir(z.atual()-1)});}
})();
</script>`;
  const descricao = resumoDoImovel(i);
  const pixelExtra = pixelDoImovel(i);
  return moldura({
    ctx, corpo, url, pixelExtra, classeBody: "tem-barra",
    titulo: tituloDoImovel(ctx, i),
    descricao,
    dados: dadosDoImovel(ctx, i, url),
    imagem: fotos[0] ? abs(base, fotos[0]) : (ctx.marca.logo ? abs(base, ctx.marca.logo) : null),
  });
}

export function paginaAviso(ctx, { titulo, texto, indexar = false }) {
  const { org, cfg } = ctx;
  const corpo = `<main class="wrap"><div class="aviso"><h1>${esc(titulo)}</h1><p>${esc(texto)}</p>
    <div class="acoes"><a class="btn btn-claro" href="${inicio(ctx)}">Ver outros imóveis</a>
    <a class="btn btn-marca" data-contato href="${esc(wa(cfg.whatsapp, `Olá! Vim pelo site da ${org.name} e gostaria de ajuda para encontrar um imóvel.`))}" target="_blank" rel="noopener">${ICO.wpp}Falar no WhatsApp</a></div></div></main>`;
  return moldura({ ctx, titulo: `${titulo} — ${org.name}`, descricao: texto, url: ctx.base + inicio(ctx), corpo, indexar });
}

/* Site que não existe (ou está desligado): página neutra, sem marca de
   ninguém — não há imobiliária a quem atribuir o endereço. */
export function paginaInexistente() {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Página não encontrada</title>
<style>body{font-family:Inter,system-ui,sans-serif;background:#F6F6F3;color:#16181D;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:20px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#5F6670;margin:0}</style></head>
<body><div><h1>Página não encontrada</h1><p>Confira o endereço com quem te enviou o link.</p></div></body></html>`;
}

export function paginaPausada(ctx) {
  const { org } = ctx;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(org.name)}</title>
<style>body{font-family:Inter,system-ui,sans-serif;background:#F6F6F3;color:#16181D;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:20px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#5F6670;margin:0 0 20px}a{display:inline-block;background:${esc(ctx.marca.cor)};color:#fff;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:12px}</style></head>
<body><div><h1>${esc(org.name)}</h1><p>Nosso site está passando por uma atualização. Enquanto isso, fale com a gente pelo WhatsApp.</p>
<a href="${esc(wa(ctx.cfg.whatsapp, `Olá! Tentei acessar o site da ${org.name} e gostaria de ver os imóveis disponíveis.`))}">Falar no WhatsApp</a></div></body></html>`;
}

/* ===== PEÇAS PARA OS MODELOS DO CETROLAB (12/10/2026) =====
   Cada modelo monta o próprio HTML, mas o que é REGRA — a lista branca do
   imóvel, o link do WhatsApp com a mensagem pronta, o Pixel, o Tag Manager, os
   dados para o Google, os endereços que respeitam o domínio próprio — vem
   daqui, um lugar só. Um modelo que reescrevesse o Pixel ou o caminho do
   imóvel divergiria do Clássico no primeiro conserto. */
export const pecas = { caracteristicasHtml, imgFoto, altDaFoto, tituloDoImovel, verificacaoGoogle, dadosDaImobiliaria, dadosDoImovel, resumoDoImovel, pixelDoImovel, esc, abs, inicio, caminho, hrefImovel, jsonLd, gtmHead, gtmBody, pixel, moeda, numero, precoTexto,
  telefoneLegivel, wa, caracteristicas, ICO, FAIXAS, secaoUnidades, opcoesDeTipo, TIPOS_SITE, FOCOS_CAPA };

/* ===== SITEMAP E ROBOTS (04/10/2026) =====
   O mapa que o Google lê para achar cada imóvel: a página inicial e todo
   imóvel disponível. No domínio próprio, /sitemap.xml e /robots.txt moram na
   raiz, que é onde o Google procura; no endereço do CETRO o mapa fica em
   /imoveis/<slug>/sitemap.xml e é informado no Search Console. */
export function sitemap(ctx) {
  const itens = db.prepare("SELECT id, titulo, COALESCE(atualizado_em, created_at) AS em FROM produtos WHERE org_id = ? AND status = 'ativo' AND COALESCE(publicar_site,1) = 1 ORDER BY created_at DESC LIMIT 5000").all(ctx.org.id);
  const dia = (t) => new Date(t || Date.now()).toISOString().slice(0, 10);
  const url = (loc, em) => `<url><loc>${esc(loc)}</loc>${em ? `<lastmod>${dia(em)}</lastmod>` : ""}</url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`
    + url(ctx.base + inicio(ctx), itens[0] && itens[0].em)
    + itens.map(i => url(ctx.base + hrefImovel(ctx, i), i.em)).join("")
    + "</urlset>";
}
export function robots(ctx) {
  return `User-agent: *\nAllow: /\nSitemap: ${ctx.base}/sitemap.xml\n`;
}
