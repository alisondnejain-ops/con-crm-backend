/* O SITE DO CORRESPONDENTE BANCÁRIO (29/12/2026, pedido do Ali para a ML).

   A conta com o modo correspondente não vende imóvel: vende consórcio,
   consignado e financiamento. O site é uma página só, em laranja e branco:
   capa com o pedido de simulação, os produtos, as cartas de crédito
   disponíveis (services/cartas.js), sobre, equipe, depoimentos, perguntas
   frequentes e o rodapé com o aviso de correspondente no país.

   O pedido de simulação NÃO grava nada aqui: ele monta a mensagem e abre o
   WhatsApp da conta. É a mensagem que vira lead no CRM, pela catraca de
   sempre, e o texto começa com "Vim pelo site", que é o que marca a origem
   Site. Nenhuma rota nova aberta na internet.

   As regras de todo site do CETRO valem aqui (services/site.js → `pecas`):
   texto escapado, WhatsApp da conta, Pixel, Tag Manager, verificação do
   Google e os caminhos do domínio próprio. Das cartas sai só `publica()`. */
import { pecas } from "../../site.js";
import { conteudoPublico } from "../conteudo.js";
import { cartasDoSite, TIPOS_CARTA } from "../../cartas.js";

const { esc, abs, inicio, jsonLd, gtmHead, gtmBody, pixel, moeda, telefoneLegivel, wa, ICO, verificacaoGoogle } = pecas;

const LARANJA = "#EC7000";
const corDe = (ctx) => (ctx.org.cor_barra && /^#[0-9a-f]{6}$/i.test(ctx.org.cor_barra) ? ctx.org.cor_barra : LARANJA);

const PRODUTOS = [
  { k: "consorcio_imovel", t: "Consórcio de imóvel", d: "Casa, apartamento, terreno ou construção, sem juros. Você paga a taxa de administração e usa a carta quando for contemplado." },
  { k: "consorcio_veiculo", t: "Consórcio de veículo", d: "Carro, moto ou pesados. Parcelas planejadas e a carta de crédito para comprar à vista." },
  { k: "consorcio_servico", t: "Consórcio de serviços", d: "Reforma, estudos, viagem e outros serviços pagos com a carta de crédito." },
  { k: "consignado", t: "Crédito consignado", d: "Para aposentados e pensionistas do INSS, servidores públicos e trabalhadores com carteira assinada. A parcela sai direto do benefício ou do salário." },
  { k: "habitacional", t: "Financiamento habitacional", d: "Minha Casa Minha Vida e financiamento com uso do FGTS. A gente acompanha a análise até a assinatura." },
];
const NOME_PRODUTO = Object.fromEntries(PRODUTOS.map(p => [p.k, p.t]));
const svg = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONE = {
  consorcio_imovel: svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'),
  consorcio_veiculo: svg('<path d="M5 16l1.5-5h11L19 16"/><rect x="3" y="16" width="18" height="3" rx="1"/><circle cx="7.5" cy="19.5" r="1.5"/><circle cx="16.5" cy="19.5" r="1.5"/>'),
  consorcio_servico: svg('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z"/>'),
  consignado: svg('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 9v6M17 9v6"/>'),
  habitacional: svg('<path d="M4 21V9l8-5 8 5v12"/><path d="M9 21v-7h6v7"/><path d="M12 7v2"/>'),
};

const FAQ = [
  ["O que é uma carta de crédito?", "É o valor que você recebe no consórcio para comprar o bem ou o serviço. Ela é liberada quando a cota é contemplada, por sorteio ou por lance."],
  ["O que é uma carta contemplada?", "É uma cota que já foi contemplada. O crédito já pode ser usado, sujeito à análise da administradora."],
  ["Quanto tempo demora para ser contemplado?", "Depende do grupo, dos sorteios e dos lances. A gente mostra as opções de lance para você decidir o melhor caminho."],
  ["Quem pode fazer o consignado?", "Aposentados e pensionistas do INSS, servidores públicos e trabalhadores com carteira assinada, de acordo com a margem disponível."],
  ["Preciso pagar alguma coisa para simular?", "Não. A simulação é gratuita e ninguém da nossa equipe pede depósito, senha ou código para liberar crédito."],
];

const CSS = `
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:#fff;color:#1F1A17;font-family:'Inter',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}img{display:block;max-width:100%}
.wrap{max-width:1180px;margin:0 auto;padding:0 20px}
.topo{position:sticky;top:0;z-index:20;background:#fff;border-bottom:1px solid #F1E6DC}
.topo .wrap{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:68px}
.marca{display:flex;align-items:center;gap:10px;text-decoration:none;font-weight:800;font-size:19px;color:var(--marca)}
.marca img{height:42px;width:auto}
nav.menu{display:flex;gap:22px;font-size:14px;font-weight:600}
nav.menu a{text-decoration:none;color:#4A3F37}
nav.menu a:hover{color:var(--marca)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;border-radius:999px;padding:0 22px;min-height:48px;font-weight:700;font-size:15px;border:0;cursor:pointer;font-family:inherit}
.btn svg{width:18px;height:18px}
.btn-marca{background:var(--marca);color:#fff}
.btn-marca:hover{filter:brightness(1.06)}
.btn-claro{background:#fff;color:var(--marca);border:1.5px solid var(--marca)}
.capa{background:linear-gradient(135deg,var(--marca) 0%,var(--escura) 100%);color:#fff;padding:56px 0 64px}
.capa .wrap{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:40px;align-items:center}
.capa h1{font-size:clamp(32px,4.6vw,54px);line-height:1.05;letter-spacing:-.02em;margin:0 0 16px;font-weight:800}
.capa p.sub{font-size:18px;line-height:1.55;margin:0 0 24px;opacity:.95;max-width:560px}
.selos{display:flex;flex-wrap:wrap;gap:10px}
.selos span{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.28);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600}
.simular{background:#fff;color:#1F1A17;border-radius:22px;padding:26px;box-shadow:0 24px 60px rgba(60,25,0,.25)}
.simular h2{margin:0 0 4px;font-size:22px}
.simular .fina{color:#7A6E66;font-size:13px;margin:0 0 16px}
.simular label{display:block;font-size:12px;font-weight:700;color:#5A4E46;margin:12px 0 6px}
.simular input,.simular select{width:100%;height:48px;border:1px solid #E8DCD2;border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit;background:#FFFAF6;color:#1F1A17}
.simular input:focus,.simular select:focus{outline:2px solid var(--marca);outline-offset:1px}
.simular .btn{width:100%;margin-top:18px}
.simular .lgpd{font-size:11.5px;color:#8A7E76;margin:12px 0 0;line-height:1.45}
section{padding:64px 0;scroll-margin-top:68px}
section.cinza{background:#FFF7F0}
.titulo{font-size:clamp(26px,3vw,36px);font-weight:800;letter-spacing:-.02em;margin:0 0 8px}
.lead{color:#6A5E56;font-size:16px;margin:0 0 28px;max-width:640px}
.grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:18px}
.grade.prod{grid-template-columns:repeat(auto-fill,minmax(200px,1fr))}
.produto{background:#fff;border:1px solid #F1E6DC;border-radius:18px;padding:22px;display:flex;flex-direction:column;gap:10px}
.produto .ic{width:44px;height:44px;border-radius:12px;background:var(--suave);color:var(--marca);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:18px}
.produto h3{margin:0;font-size:18px}
.produto p{margin:0;color:#6A5E56;font-size:14.5px;line-height:1.55;flex:1}
.produto a{color:var(--marca);font-weight:700;text-decoration:none;font-size:14px}
.filtros{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 22px}
.filtros a{text-decoration:none;border:1px solid #E8DCD2;border-radius:999px;padding:9px 16px;font-size:14px;font-weight:600;color:#4A3F37;background:#fff}
.filtros a.on{background:var(--marca);border-color:var(--marca);color:#fff}
.carta{background:#fff;border:1px solid #F1E6DC;border-radius:18px;padding:20px;display:flex;flex-direction:column;gap:12px;position:relative}
.carta.dest{border:2px solid var(--marca)}
.carta .topo-c{display:flex;justify-content:space-between;align-items:center;gap:8px}
.tag{font-size:11.5px;font-weight:700;border-radius:999px;padding:5px 10px;background:var(--suave);color:var(--escura)}
.tag.ok{background:#E7F6EC;color:#166534}
.carta .cod{font-size:12px;color:#8A7E76}
.carta .valor span{display:block;font-size:12px;color:#7A6E66;font-weight:600}
.carta .valor b{font-size:28px;letter-spacing:-.02em}
.carta dl{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin:0}
.carta dt{font-size:11.5px;color:#8A7E76}
.carta dd{margin:2px 0 0;font-weight:700;font-size:15px}
.carta p.desc{margin:0;color:#6A5E56;font-size:13.5px;line-height:1.5}
.carta .btn{min-height:44px;font-size:14px}
.vazio{background:#fff;border:1px dashed #E8DCD2;border-radius:18px;padding:28px;text-align:center;color:#6A5E56}
.sobre{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:32px;align-items:start}
.sobre p{color:#4A3F37;font-size:16px;line-height:1.7;white-space:pre-line;margin:0}
.pessoas{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}
.pessoa{text-align:center}
.pessoa img,.pessoa .ini{width:96px;height:96px;border-radius:50%;object-fit:cover;margin:0 auto 10px;background:var(--suave);color:var(--marca);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:28px}
.pessoa b{display:block;font-size:15px}.pessoa span{font-size:13px;color:#7A6E66}
.depo{background:#fff;border:1px solid #F1E6DC;border-radius:18px;padding:20px}
.depo p{margin:0 0 12px;line-height:1.6;color:#4A3F37}.depo b{font-size:14px}
details{background:#fff;border:1px solid #F1E6DC;border-radius:14px;padding:16px 18px;margin-bottom:10px}
details summary{cursor:pointer;font-weight:700;font-size:15.5px;list-style:none}
details summary::-webkit-details-marker{display:none}
details summary:after{content:"+";float:right;color:var(--marca);font-size:20px;line-height:1}
details[open] summary:after{content:"–"}
details p{margin:12px 0 0;color:#6A5E56;line-height:1.6}
.rodape{background:#1F1A17;color:#E9DFD7;padding:40px 0 28px;font-size:14px}
.rodape .wrap{display:grid;gap:18px}
.rodape .colunas{display:flex;flex-wrap:wrap;justify-content:space-between;gap:20px}
.rodape a{color:#fff}
.aviso-legal{border-top:1px solid #3A322C;padding-top:16px;font-size:12px;line-height:1.6;color:#B8ADA5}
.flutuante{position:fixed;right:18px;bottom:18px;width:58px;height:58px;border-radius:50%;background:#25D366;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 26px rgba(0,0,0,.25);z-index:30}
.flutuante svg{width:28px;height:28px}
@media (max-width:860px){
  nav.menu{display:none}
  .capa{padding:34px 0 40px}
  .capa .wrap{grid-template-columns:1fr;gap:26px}
  .sobre{grid-template-columns:1fr}
  section{padding:44px 0}
  .topo .btn span{display:none}
  .topo .btn{padding:0 14px}
}
`;

function escura(hex) {
  const n = parseInt(hex.slice(1), 16), f = 0.72;
  const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
  return "#" + [r, g, b].map(x => x.toString(16).padStart(2, "0")).join("");
}
function suave(hex) {
  const n = parseInt(hex.slice(1), 16), m = (c) => Math.round(c + (255 - c) * 0.88);
  return "#" + [m((n >> 16) & 255), m((n >> 8) & 255), m(n & 255)].map(x => x.toString(16).padStart(2, "0")).join("");
}
const iniciais = (n) => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join("");

function cartaHtml(c, ctx) {
  const msg = `Olá! Vim pelo site da ${ctx.org.name} e tenho interesse na carta de crédito ${c.codigo} (${c.tipo_nome}, ${moeda(c.credito)}).`;
  const linhas = [
    c.parcela ? ["Parcela", moeda(c.parcela)] : null,
    c.prazo ? [c.contemplada && c.restantes != null ? "Parcelas restantes" : "Prazo", `${c.contemplada && c.restantes != null ? c.restantes : c.prazo} meses`] : null,
    c.contemplada && c.entrada ? ["Entrada", moeda(c.entrada)] : null,
    c.taxa_adm != null ? ["Taxa de administração", `${String(c.taxa_adm).replace(".", ",")}%`] : null,
    c.administradora ? ["Administradora", c.administradora] : null,
    c.grupo ? ["Grupo", c.grupo] : null,
  ].filter(Boolean);
  return `<article class="carta${c.destaque ? " dest" : ""}">
  <div class="topo-c"><span class="tag">${esc(c.tipo_nome)}</span>${c.contemplada ? '<span class="tag ok">Contemplada</span>' : ""}</div>
  <div class="valor"><span>Crédito</span><b>${esc(moeda(c.credito))}</b></div>
  ${linhas.length ? `<dl>${linhas.map(([t, v]) => `<div><dt>${esc(t)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
  ${c.descricao ? `<p class="desc">${esc(c.descricao)}</p>` : ""}
  <div class="cod">Código ${esc(c.codigo)}</div>
  <a class="btn btn-marca" data-contato data-nome="${esc(c.codigo)}" href="${esc(wa(ctx.cfg.whatsapp, msg))}" target="_blank" rel="noopener">${ICO.wpp}Tenho interesse</a>
</article>`;
}

export function paginaPortal(ctx, query = {}) {
  const { org, cfg, base, marca } = ctx;
  const cor = corDe(ctx);
  const logo = marca.logo ? abs(base, marca.logo) : null;
  const url = base + inicio(ctx);
  const conteudo = conteudoPublico(org.id);
  const todas = cartasDoSite(org.id);
  const tipo = TIPOS_CARTA[query.tipo] ? query.tipo : "";
  const soContempladas = query.contemplada === "1";
  const cartas = todas.filter(c => (!tipo || c.tipo === tipo) && (!soContempladas || c.contemplada));
  const tiposComCarta = Object.keys(TIPOS_CARTA).filter(k => todas.some(c => c.tipo === k));
  const temContemplada = todas.some(c => c.contemplada);
  const filtrado = !!(tipo || soContempladas);
  const titulo = cfg.seo_titulo || `${org.name} | Consórcio, consignado e financiamento`;
  const descricao = cfg.seo_descricao || `Simule consórcio, consignado e financiamento com a ${org.name}. Cartas de crédito disponíveis e atendimento pelo WhatsApp.`;
  const frase = cfg.frase && cfg.frase !== "Encontre o imóvel certo para você" ? cfg.frase : "O crédito certo para o seu próximo passo";
  const msgGeral = `Olá! Vim pelo site da ${org.name} e gostaria de ajuda.`;
  const hrefFiltro = (q) => { const p = new URLSearchParams(q).toString(); return (inicio(ctx) + (p ? "?" + p : "")) + "#cartas"; };
  const tel = (conteudo.telefones || []).map(t => telefoneLegivel(t));
  const dados = { "@context": "https://schema.org", "@type": "FinancialService", name: org.name, url,
    ...(logo ? { logo, image: logo } : {}), ...(cfg.whatsapp ? { telephone: "+" + cfg.whatsapp } : {}),
    ...(conteudo.endereco ? { address: conteudo.endereco } : {}), description: descricao };

  const corpo = `
<section class="capa" id="inicio"><div class="wrap">
  <div>
    <h1>${esc(frase)}</h1>
    <p class="sub">Consórcio, consignado e financiamento habitacional com atendimento de perto, do primeiro contato à liberação do crédito.</p>
    <div class="selos"><span>Simulação gratuita</span><span>Sem juros no consórcio</span><span>Atendimento pelo WhatsApp</span></div>
  </div>
  <form class="simular" id="simular" onsubmit="return enviarSimulacao(event)">
    <h2>Simule agora</h2>
    <p class="fina">Preencha e continue a conversa no WhatsApp.</p>
    <label for="s-produto">O que você procura</label>
    <select id="s-produto" required>${PRODUTOS.map(p => `<option value="${p.k}">${esc(p.t)}</option>`).join("")}</select>
    <label for="s-valor">Valor que você precisa</label>
    <input id="s-valor" inputmode="numeric" placeholder="Ex.: R$ 200.000" maxlength="20">
    <label for="s-nome">Seu nome</label>
    <input id="s-nome" required maxlength="60" autocomplete="name">
    <button class="btn btn-marca" type="submit">${ICO.wpp}Simular pelo WhatsApp</button>
    <p class="lgpd">Seus dados são usados só para o atendimento da sua simulação. Nunca pedimos senha, código ou depósito para liberar crédito.</p>
  </form>
</div></section>

<section id="produtos"><div class="wrap">
  <h2 class="titulo">O que fazemos por você</h2>
  <p class="lead">Escolha o produto e a gente monta a simulação do seu jeito.</p>
  <div class="grade prod">${PRODUTOS.map(p => `<div class="produto"><div class="ic">${ICONE[p.k]}</div><h3>${esc(p.t)}</h3><p>${esc(p.d)}</p>
    <a href="#simular" data-produto="${p.k}">Simular ${esc(p.t.toLowerCase())} →</a></div>`).join("")}</div>
</div></section>

${todas.length ? `<section class="cinza" id="cartas"><div class="wrap">
  <h2 class="titulo">Cartas de crédito disponíveis</h2>
  <p class="lead">Cotas prontas para você. Contemplada é a que já pode usar o crédito, sujeita à análise da administradora.</p>
  ${tiposComCarta.length > 1 || temContemplada ? `<div class="filtros">
    <a href="${hrefFiltro({})}" class="${!filtrado ? "on" : ""}">Todas</a>
    ${tiposComCarta.length > 1 ? tiposComCarta.map(k => `<a href="${hrefFiltro({ tipo: k, ...(soContempladas ? { contemplada: 1 } : {}) })}" class="${tipo === k ? "on" : ""}">${esc(TIPOS_CARTA[k])}</a>`).join("") : ""}
    ${temContemplada ? `<a href="${hrefFiltro({ ...(tipo ? { tipo } : {}), contemplada: 1 })}" class="${soContempladas ? "on" : ""}">Só contempladas</a>` : ""}
  </div>` : ""}
  ${cartas.length ? `<div class="grade">${cartas.map(c => cartaHtml(c, ctx)).join("")}</div>`
    : `<div class="vazio">Nenhuma carta com esse filtro agora. <a href="${hrefFiltro({})}">Ver todas</a></div>`}
</div></section>` : ""}

${conteudo.sobre ? `<section id="sobre"><div class="wrap sobre">
  <div><h2 class="titulo">Sobre a ${esc(org.name)}</h2></div>
  <p>${esc(conteudo.sobre)}</p>
</div></section>` : ""}

${conteudo.equipe.length ? `<section class="cinza" id="equipe"><div class="wrap">
  <h2 class="titulo">Nossa equipe</h2><p class="lead">Quem vai cuidar do seu atendimento.</p>
  <div class="pessoas">${conteudo.equipe.map(p => `<div class="pessoa">${p.foto ? `<img src="${esc(abs(base, p.foto))}" alt="${esc(p.nome)}" loading="lazy">` : `<div class="ini">${esc(iniciais(p.nome))}</div>`}
    <b>${esc(p.nome)}</b><span>${esc(p.cargo || "")}</span></div>`).join("")}</div>
</div></section>` : ""}

${conteudo.depoimentos.length ? `<section id="depoimentos"><div class="wrap">
  <h2 class="titulo">Quem já conquistou com a gente</h2>
  <div class="grade">${conteudo.depoimentos.map(d => `<div class="depo"><p>“${esc(d.texto)}”</p><b>${esc(d.nome)}</b></div>`).join("")}</div>
</div></section>` : ""}

<section class="${conteudo.depoimentos.length ? "cinza" : ""}" id="duvidas"><div class="wrap">
  <h2 class="titulo">Dúvidas frequentes</h2><p class="lead">Se ficar alguma pergunta, chama a gente no WhatsApp.</p>
  ${FAQ.map(([p, r]) => `<details><summary>${esc(p)}</summary><p>${esc(r)}</p></details>`).join("")}
</div></section>
<a class="flutuante" data-contato href="${esc(wa(cfg.whatsapp, msgGeral))}" target="_blank" rel="noopener" aria-label="Falar no WhatsApp">${ICO.wpp}</a>`;

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
${gtmHead(cfg)}${verificacaoGoogle(cfg)}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}">
${filtrado || ctx.previa ? '<meta name="robots" content="noindex">' : ""}
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(org.name)}">
<meta property="og:title" content="${esc(titulo)}"><meta property="og:description" content="${esc(descricao)}">
<meta property="og:url" content="${esc(url)}">${logo ? `<meta property="og:image" content="${esc(logo)}">` : ""}
<meta name="theme-color" content="${esc(cor)}">
${logo ? `<link rel="icon" href="${esc(logo)}">` : ""}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>:root{--marca:${cor};--escura:${escura(cor)};--suave:${suave(cor)}}${CSS}</style>
${pixel(cfg)}${jsonLd(dados)}
</head><body>${gtmBody(cfg)}
<header class="topo"><div class="wrap">
  <a class="marca" href="${inicio(ctx)}" aria-label="${esc(org.name)} — início">${logo ? `<img src="${esc(logo)}" alt="${esc(org.name)}">` : `<span>${esc(org.name)}</span>`}</a>
  <nav class="menu"><a href="#produtos">Produtos</a>${todas.length ? '<a href="#cartas">Cartas de crédito</a>' : ""}${conteudo.sobre ? '<a href="#sobre">Sobre</a>' : ""}<a href="#duvidas">Dúvidas</a></nav>
  <a class="btn btn-marca" data-contato href="${esc(wa(cfg.whatsapp, msgGeral))}" target="_blank" rel="noopener">${ICO.wpp}<span>Fale conosco</span></a>
</div></header>
${corpo}
<footer class="rodape"><div class="wrap">
  <div class="colunas">
    <div><b>${esc(org.name)}</b>${conteudo.cnpj ? `<br>CNPJ ${esc(conteudo.cnpj)}` : ""}${conteudo.endereco ? `<br>${esc(conteudo.endereco)}` : ""}</div>
    <div>WhatsApp ${esc(telefoneLegivel(cfg.whatsapp))}${tel.length ? `<br>${tel.map(esc).join(" · ")}` : ""}</div>
  </div>
  <div class="aviso-legal">${esc(org.name)} atua como correspondente no país, nos termos da Resolução CMN nº 4.935/2021. Crédito e contemplação sujeitos à análise e às regras da instituição financeira e da administradora. Não cobramos nenhum valor antecipado para liberar crédito.${cfg.pixel_id || cfg.gtm_id ? " Este site usa cookies para medir anúncios e visitas." : ""}<br>© ${new Date().getFullYear()} ${esc(org.name)} · Site por CETRO</div>
</div></footer>
<script>
var WA=${JSON.stringify(String(cfg.whatsapp || ""))}, MARCA=${JSON.stringify(org.name)}, NOMES=${JSON.stringify(NOME_PRODUTO)};
function enviarSimulacao(e){e.preventDefault();
  var p=document.getElementById('s-produto').value, v=document.getElementById('s-valor').value.trim(), n=document.getElementById('s-nome').value.trim();
  var t='Olá! Vim pelo site da '+MARCA+' e quero simular: '+NOMES[p]+(v?', valor de '+v:'')+'. Meu nome é '+n+'.';
  try{if(window.fbq)fbq('track','Lead',{content_name:NOMES[p]})}catch(x){}
  window.open('https://wa.me/'+WA+'?text='+encodeURIComponent(t),'_blank','noopener');return false;}
document.querySelectorAll('[data-produto]').forEach(function(a){a.addEventListener('click',function(){var s=document.getElementById('s-produto');if(s)s.value=a.getAttribute('data-produto');})});
document.querySelectorAll('[data-contato]').forEach(function(a){a.addEventListener('click',function(){try{if(window.fbq)fbq('track','Lead',{content_name:a.getAttribute('data-nome')||'Site'})}catch(x){}})});
</script>
</body></html>`;
}
