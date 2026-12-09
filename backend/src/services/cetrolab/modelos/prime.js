/* MODELO "PRIME" (23/11/2026) — pedido do Ali a partir do site da Chiabai
   Imóveis (chiabaiimoveis.com.br): *"igual a esse, só que, se possível, mais
   responsivo e mais bonito"*.

   A ESTRUTURA é a do site de referência, de cima para baixo: topo com menu
   (Imóveis, Lançamentos, Serviços, Institucional, Contato) e WhatsApp; capa
   com uma frase e a busca (comprar/alugar, tipo, cidade, bairro, valor,
   quartos e o código); atalhos em fotos (Lançamentos, Para a família, Para
   alugar, Todos); Destaques de venda; os três cartões de serviço (Imóvel sob
   encomenda, Financiamento, Cadastre seu imóvel); Imóveis recentes; Sobre nós,
   depoimentos e equipe; e "Imóveis por região" com um link por bairro. A
   página do imóvel tem galeria, ficha, descrição e UM botão de contato
   ("Tenho interesse"), que abre o WhatsApp com o imóvel na mensagem. O site
   deles tinha três (Quero visitar, Fazer uma proposta, Quero mais
   informações) levando ao mesmo lugar; o Ali pediu um só (02/12/2026) —
   três caminhos para a mesma porta faziam a pessoa parar para escolher.

   O QUE MUDOU para ficar melhor:
     - no celular, a busca vira um botão que abre uma folha por cima (em vez de
       empurrar a capa para baixo), o menu é uma gaveta, os carrosséis deslizam
       com o dedo e, na página do imóvel, preço e WhatsApp ficam presos no
       rodapé enquanto a pessoa vê as fotos;
     - no computador, a galeria é um mosaico (uma foto grande e quatro menores)
       com tela cheia, e a coluna do preço acompanha a rolagem;
     - o topo começa transparente sobre a capa e vira sólido ao rolar.

   AS REGRAS SÃO AS DE TODO SITE DO CETRO (services/site.js → `pecas`): só a
   lista branca do imóvel, contato pelo WhatsApp da imobiliária, Pixel, Tag
   Manager e dados para o Google. Os dados vêm de `ctx.fonte` quando existe
   (a prévia de demonstração) e, no site de verdade, de services/cetrolab/fonte.js. */
import { FRASE_PADRAO } from "../../site.js";
import * as fonteReal from "../fonte.js";
import { PADROES, ESTAGIOS_SITE, TIPOS_SITE } from "../../site.js";
import { pecas, comPrevia } from "./comum.js";

const { esc, abs, inicio, hrefImovel, jsonLd, gtmHead, gtmBody, pixel, moeda, numero, telefoneLegivel, wa,
  caracteristicas, ICO, dadosDaImobiliaria, dadosDoImovel, resumoDoImovel, pixelDoImovel, imgFoto, altDaFoto, tituloDoImovel, verificacaoGoogle } = pecas;

const fonte = (ctx) => ctx.fonte || fonteReal;
/* Na demonstração não há WhatsApp de verdade: o link não pode mandar mensagem
   para ninguém. A página mostra um aviso no lugar. */
const zap = (ctx, texto) => (ctx.demo ? "#whatsapp" : wa(ctx.cfg.whatsapp, texto));

const IC = {
  menu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  fone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" fill="currentColor" stroke="none"/></svg>',
  lupa: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/></svg>',
  baixo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
  prop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5V8h4M9.5 13h5M9.5 16.5h5"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.4"/></svg>',
  busca2: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="5.5"/><path d="m19 19-4.2-4.2M8.5 10.5h4M10.5 8.5v4"/></svg>',
  cifra: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="3"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9v6M17.5 9v6"/></svg>',
  chave: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l2 2M14 9l2 2"/></svg>',
  fotos: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4 4 3 3-2 4 3"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 1 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>',
  insta: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".6" fill="currentColor"/></svg>',
  face: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M15 8h-1.5A1.5 1.5 0 0 0 12 9.5V21M9.5 13H15"/></svg>',
  yt: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z"/></svg>',
  coracao: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  grade: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
  linhas: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="5" height="5" rx="1.2"/><rect x="4" y="14" width="5" height="5" rx="1.2"/><path d="M12 7.5h8M12 16.5h8"/></svg>',
  filtro: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  aspas: '<svg viewBox="0 0 24 24" aria-hidden="true" style="stroke:none"><path fill="currentColor" d="M9.5 6C6.5 7 5 9.4 5 13v5h5.5v-5.5H8c0-2 .8-3.3 2.3-4ZM18.5 6c-3 1-4.5 3.4-4.5 7v5h5.5v-5.5H17c0-2 .8-3.3 2.3-4Z"/></svg>',
};

const CSS = `
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:84px;-webkit-text-size-adjust:100%}
body{margin:0;background:#F6F5F2;color:#16181B;font-family:'Plus Jakarta Sans',system-ui,sans-serif;-webkit-font-smoothing:antialiased;font-size:16px}
a{color:inherit}
img{display:block;max-width:100%}
button{font-family:inherit}
svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.serif{font-family:'Fraunces',Georgia,serif;font-weight:500;letter-spacing:-.02em}
.wrap{max-width:1260px;margin:0 auto;padding:0 20px}
.previa{position:relative;z-index:40;background:#16181B;color:#fff;text-align:center;font-size:12.5px;padding:8px 14px;line-height:1.4}
/* Topo */
.topo{position:fixed;left:0;right:0;top:0;z-index:30;transition:background .3s,box-shadow .3s,color .3s;color:#fff}
.tem-previa .topo{top:var(--previa,0px)}
.topo.solido,.topo.claro{background:rgba(255,255,255,.96);color:#16181B;box-shadow:0 1px 0 #E8E6E1;backdrop-filter:saturate(1.5) blur(14px);-webkit-backdrop-filter:saturate(1.5) blur(14px)}
.topo .wrap{display:flex;align-items:center;gap:16px;min-height:76px}
.marca{display:flex;align-items:center;text-decoration:none;font-weight:800;font-size:19px;letter-spacing:-.01em;flex-shrink:0;min-height:44px}
.marca img{height:44px;width:auto;max-width:190px;object-fit:contain}
.marca .clara{display:block}.marca .escura{display:none}
.topo.solido .marca .clara,.topo.claro .marca .clara{display:none}
.topo.solido .marca .escura,.topo.claro .marca .escura{display:block}
.nav{display:flex;gap:2px;margin:0 auto;align-items:center}
.nav>a,.drop>button{display:inline-flex;align-items:center;gap:4px;text-decoration:none;font-size:15px;font-weight:500;padding:10px 14px;border-radius:999px;background:none;border:0;color:inherit;cursor:pointer;min-height:44px}
.nav>a:hover,.drop>button:hover{background:rgba(127,127,127,.14)}
.drop{position:relative}
.drop svg{width:16px;height:16px}
.drop .sub{position:absolute;left:0;top:calc(100% + 6px);min-width:240px;background:#fff;color:#16181B;border-radius:18px;box-shadow:0 22px 50px rgba(0,0,0,.16);padding:8px;display:none;flex-direction:column}
.drop:hover .sub,.drop:focus-within .sub{display:flex}
.sub a{text-decoration:none;padding:12px 14px;border-radius:12px;font-size:14.5px;display:flex;flex-direction:column;gap:2px}
.sub a small{color:#6B6F76;font-size:12.5px}
.sub a:hover{background:#F3F2EE}
.sub-rot{font-size:11.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:#8A8E95;padding:12px 14px 4px;border-top:1px solid #F0EEE9;margin-top:6px}
.sub-tipos{display:grid;grid-template-columns:1fr 1fr}
.sub-tipos a{padding:10px 14px}
.acoes{display:flex;align-items:center;gap:8px;margin-left:auto}
.zap{display:inline-flex;align-items:center;gap:9px;text-decoration:none;background:#1FA855;color:#fff;border-radius:999px;padding:0 18px 0 14px;min-height:46px;font-weight:700;font-size:14.5px;white-space:nowrap}
.zap svg{width:20px;height:20px}
.ico-btn{width:46px;height:46px;border-radius:14px;border:0;background:rgba(127,127,127,.14);color:inherit;display:none;align-items:center;justify-content:center;cursor:pointer}
/* Gaveta (celular) */
.gaveta{position:fixed;inset:0;z-index:50;display:none}
.gaveta.aberta{display:block}
.gaveta .fundo{position:absolute;inset:0;background:rgba(10,12,14,.45)}
.gaveta .folha{position:absolute;right:0;top:0;bottom:0;width:min(360px,88vw);background:#fff;display:flex;flex-direction:column;padding:16px 16px calc(16px + env(safe-area-inset-bottom));overflow-y:auto;animation:entra .25s ease}
@keyframes entra{from{transform:translateX(30px);opacity:.4}to{transform:none;opacity:1}}
.gaveta .linha{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
.gaveta a.g{display:block;text-decoration:none;padding:14px 12px;border-radius:14px;font-weight:600;font-size:16px}
.gaveta a.g:hover{background:#F3F2EE}
.gaveta .grupo{font-size:11.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:#8A8E95;padding:16px 12px 4px}
.fechar{width:44px;height:44px;border-radius:12px;border:0;background:#F3F2EE;display:flex;align-items:center;justify-content:center;cursor:pointer}
/* Capa */
.capa{position:relative;min-height:min(92vh,780px);display:flex;align-items:flex-end;color:#fff;overflow:hidden;background:#1B1E22}
.capa>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.capa::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(9,11,13,.55) 0%,rgba(9,11,13,.15) 34%,rgba(9,11,13,.25) 60%,rgba(9,11,13,.82) 100%)}
.capa .wrap{position:relative;z-index:1;width:100%;padding-top:120px;padding-bottom:42px}
.capa .kick{display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.25);border-radius:999px;padding:8px 14px;backdrop-filter:blur(8px)}
.capa h1{font-size:clamp(36px,6vw,74px);line-height:1.02;margin:18px 0 14px;max-width:860px}
.capa p.sub2{font-size:clamp(16px,1.7vw,19px);opacity:.9;max-width:620px;margin:0 0 28px;line-height:1.55}
/* Busca */
.busca{background:#fff;color:#16181B;border-radius:26px;padding:18px;box-shadow:0 30px 70px rgba(0,0,0,.25);display:grid;grid-template-columns:repeat(5,minmax(0,1fr)) auto;gap:10px;align-items:end}
.busca .topo-busca{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.abas{display:flex;background:#F1F0EC;border-radius:14px;padding:4px}
.abas label{display:flex}
.abas input{position:absolute;opacity:0;width:1px;height:1px}
.abas span{display:flex;align-items:center;min-height:42px;padding:0 20px;border-radius:11px;font-weight:700;font-size:14.5px;color:#5E6269;cursor:pointer}
.abas input:checked+span{background:#16181B;color:#fff}
.abas input:focus-visible+span{outline:2px solid var(--marca);outline-offset:2px}
.porcod{display:flex;align-items:center;gap:6px;background:#F1F0EC;border-radius:14px;padding:4px 4px 4px 12px}
.porcod input{background:transparent;min-height:42px;width:150px;padding:0}
.porcod button{min-height:42px;border-radius:11px;border:0;background:#16181B;color:#fff;font-weight:700;padding:0 14px;cursor:pointer}
.campo{display:flex;flex-direction:column;gap:6px;min-width:0}
.campo label{font-size:12.5px;font-weight:700;color:#5E6269;padding-left:4px}
select,input{font-family:inherit;font-size:15.5px;color:#16181B;background:#F6F5F2;border:1.5px solid transparent;border-radius:14px;min-height:52px;padding:0 14px;width:100%;outline:none;-webkit-appearance:none;appearance:none}
select{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235E6269' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;background-size:18px;padding-right:38px}
select:focus,input:focus{border-color:var(--marca);background-color:#fff}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;text-decoration:none;border-radius:16px;padding:0 24px;min-height:52px;font-weight:700;font-size:15.5px;border:0;cursor:pointer;transition:transform .15s,filter .15s}
.btn:active{transform:scale(.98)}
.btn-marca{background:var(--marca);color:#fff}
.btn-marca:hover{filter:brightness(1.08)}
.btn-escuro{background:#16181B;color:#fff}
.btn-claro{background:#fff;color:#16181B}
.btn-linha{background:transparent;color:#16181B;box-shadow:inset 0 0 0 1.5px #D9D6CF}
.btn-zap{background:#1FA855;color:#fff}
.abrir-busca{display:none}
.linha-cod{display:flex;justify-content:flex-end;margin-top:10px}
.linha-cod .porcod{background:rgba(255,255,255,.92)}
/* Atalhos */
.atalhos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-top:-1px;padding-top:34px}
.atalho{position:relative;display:flex;align-items:flex-end;min-height:190px;border-radius:24px;overflow:hidden;text-decoration:none;color:#fff;background:#2A2E33}
.atalho img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .6s}
.atalho:hover img{transform:scale(1.05)}
.atalho::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 35%,rgba(0,0,0,.72) 100%)}
.atalho div{position:relative;z-index:1;padding:18px}
.atalho b{display:block;font-size:19px;font-weight:700}
.atalho span{font-size:13.5px;opacity:.88}
/* Seções */
.secao{padding:72px 0 0}
.secao-topo{display:flex;justify-content:space-between;align-items:flex-end;gap:14px;margin-bottom:24px;flex-wrap:wrap}
.secao-topo .rot{font-size:12.5px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--marca)}
.secao-topo h2{font-size:clamp(28px,3.2vw,42px);margin:6px 0 0;line-height:1.08}
.vertodos{display:inline-flex;align-items:center;gap:6px;text-decoration:none;font-weight:700;font-size:14.5px;min-height:44px;padding:0 16px;border-radius:999px;background:#fff;box-shadow:inset 0 0 0 1px #E8E6E1}
.vertodos svg{width:16px;height:16px}
.carrossel{position:relative}
.trilho{display:flex;gap:18px;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;padding:4px 4px 18px;margin:0 -4px;overscroll-behavior-x:contain}
.trilho::-webkit-scrollbar{display:none}
.trilho>*{flex:0 0 calc((100% - 54px)/4);scroll-snap-align:start}
.mover{position:absolute;top:34%;width:48px;height:48px;border-radius:50%;border:0;background:#fff;box-shadow:0 10px 26px rgba(0,0,0,.14);display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:2;transition:opacity .2s}
.mover.ant{left:-16px}.mover.prox{right:-16px}
.mover[disabled]{opacity:0;pointer-events:none}
/* Cartão */
.card{text-decoration:none;display:flex;flex-direction:column;background:#fff;border-radius:24px;overflow:hidden;box-shadow:0 1px 0 #ECEAE5,0 8px 24px rgba(20,22,25,.04);transition:transform .25s,box-shadow .25s}
.card:hover{transform:translateY(-4px);box-shadow:0 1px 0 #ECEAE5,0 22px 40px rgba(20,22,25,.11)}
.card .foto{position:relative;aspect-ratio:4/3;overflow:hidden;background:#E7E5DF}
.card .foto img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .6s}
.card:hover .foto img{transform:scale(1.045)}
.card .selo{position:absolute;left:12px;top:12px;background:rgba(255,255,255,.95);color:#16181B;font-size:11px;font-weight:800;letter-spacing:.5px;padding:7px 11px;border-radius:999px}
.card .cnt{position:absolute;right:12px;bottom:12px;display:flex;align-items:center;gap:5px;background:rgba(10,12,14,.6);color:#fff;font-size:12px;font-weight:600;padding:6px 10px;border-radius:999px}
.card .cnt svg{width:15px;height:15px}
.card .txt{padding:16px 18px 18px;display:flex;flex-direction:column;gap:6px;flex:1}
.card .lugar{display:flex;align-items:center;gap:5px;font-size:13px;color:#6B6F76}
.card .lugar svg{width:15px;height:15px}
.card h3{font-size:17.5px;line-height:1.3;margin:0;font-weight:700}
.feat{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13.5px;color:#44484E;margin-top:4px}
.feat span{display:inline-flex;align-items:center;gap:6px}
.feat svg{width:17px;height:17px;color:#8A8E95}
.card .rodape-card{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:auto;padding-top:12px;border-top:1px solid #F0EEE9}
.card .preco{font-size:19px;font-weight:800;letter-spacing:-.01em}
.card .preco small{font-size:.66em;color:#6B6F76;font-weight:600}
.card .cod{font-size:12px;color:#8A8E95;font-weight:600}
.sem-foto{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#A7AAB0}
.sem-foto svg{width:40px;height:40px}
/* Serviços */
.servicos{margin-top:72px;background:#16181B;color:#fff;border-radius:32px;padding:clamp(28px,4vw,56px);position:relative;overflow:hidden}
.servicos::before{content:"";position:absolute;right:-120px;top:-120px;width:360px;height:360px;border-radius:50%;background:var(--marca);opacity:.35;filter:blur(60px)}
.servicos h2{position:relative;font-size:clamp(28px,3.2vw,40px);margin:0 0 8px;line-height:1.1}
.servicos>p{position:relative;margin:0 0 28px;color:rgba(255,255,255,.72);max-width:620px;line-height:1.6}
.serv-grade{position:relative;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.serv{display:flex;flex-direction:column;gap:10px;text-decoration:none;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:22px;padding:22px;transition:background .2s}
.serv:hover{background:rgba(255,255,255,.1)}
.serv .ic{width:48px;height:48px;border-radius:14px;background:var(--marca);display:flex;align-items:center;justify-content:center}
.serv .ic svg{width:24px;height:24px}
.serv b{font-size:18.5px}
.serv span{color:rgba(255,255,255,.72);font-size:14.5px;line-height:1.55}
.serv i{font-style:normal;margin-top:auto;font-weight:700;font-size:14.5px;display:inline-flex;align-items:center;gap:6px}
.serv i svg{width:16px;height:16px}
/* Grade */
.grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:18px}
/* Sobre */
.sobre{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:20px}
.sobre .texto{background:#fff;border-radius:26px;padding:clamp(24px,3vw,38px);font-size:16.5px;line-height:1.8;color:#3E4248;white-space:pre-line}
.numeros{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.numeros div{background:#fff;border-radius:22px;padding:22px;display:flex;flex-direction:column;justify-content:flex-end;min-height:130px}
.numeros b{font-size:clamp(26px,3vw,38px);color:var(--marca);letter-spacing:-.02em}
.numeros span{font-size:13.5px;color:#6B6F76}
.depo{background:#fff;border-radius:24px;padding:26px;margin:0;display:flex;flex-direction:column;gap:14px;height:100%}
.depo svg{width:30px;height:30px;color:var(--marca)}
.depo p{margin:0;font-size:16px;line-height:1.7;color:#3E4248}
.trilho.depos>*{flex-basis:calc((100% - 36px)/3)}
.pessoa{background:#fff;border-radius:24px;padding:22px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:6px}
.pessoa .rosto{width:104px;height:104px;border-radius:50%;overflow:hidden;background:var(--marca);color:#fff;display:flex;align-items:center;justify-content:center;font-size:36px;font-weight:800}
.pessoa .rosto img{width:100%;height:100%;object-fit:cover}
.pessoa b{font-size:17px;margin-top:8px}
.pessoa span{font-size:13.5px;color:#6B6F76}
/* Regiões */
.regioes{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.regiao{background:#fff;border-radius:22px;padding:20px}
.regiao b{display:block;font-size:16px;margin-bottom:8px}
.regiao a{display:flex;justify-content:space-between;gap:8px;text-decoration:none;font-size:14.5px;color:#44484E;padding:8px 0;border-top:1px solid #F0EEE9}
.regiao a span{color:#8A8E95;font-size:13px}
.regiao a:hover{color:var(--marca)}
/* Rodapé */
.rodape{margin-top:80px;background:#101214;color:#C9CCD1;padding:54px 0 calc(28px + env(safe-area-inset-bottom))}
.rodape .cols{display:grid;grid-template-columns:1.4fr repeat(3,minmax(0,1fr));gap:28px}
.rodape h4{color:#fff;margin:0 0 12px;font-size:14px;letter-spacing:.6px;text-transform:uppercase}
.rodape a{display:block;text-decoration:none;padding:6px 0;color:#C9CCD1;font-size:14.5px}
.rodape a:hover{color:#fff}
.rodape .endereco{white-space:pre-line;font-size:14px;line-height:1.6;margin:10px 0 4px}
.rodape .creci{font-size:13px;font-weight:700;color:#fff;margin:6px 0}
.texto-pagina{background:#fff;border-radius:26px;padding:clamp(22px,3vw,40px);white-space:pre-line;line-height:1.8;color:#3E4248;font-size:16px}
.rodape .marca{color:#fff;margin-bottom:12px}
.rodape .redes{display:flex;gap:8px;margin-top:14px}
.rodape .redes a{width:44px;height:44px;border-radius:12px;background:rgba(255,255,255,.08);display:flex;align-items:center;justify-content:center;padding:0}
.rodape .fina{margin-top:36px;padding-top:20px;border-top:1px solid rgba(255,255,255,.1);display:flex;flex-wrap:wrap;gap:8px 20px;justify-content:space-between;font-size:12.5px;color:#8A8E95}
.flutua{position:fixed;right:20px;bottom:20px;z-index:25;width:60px;height:60px;border-radius:50%;background:#1FA855;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 28px rgba(31,168,85,.42)}
.flutua svg{width:30px;height:30px}
/* Folha de busca (celular) */
dialog.folha-busca{border:0;padding:0;margin:auto 0 0;width:100%;max-width:100%;max-height:92dvh;border-radius:26px 26px 0 0;background:#fff;color:#16181B}
dialog.folha-busca::backdrop{background:rgba(10,12,14,.5)}
dialog.folha-busca .cab{display:flex;justify-content:space-between;align-items:center;padding:16px 16px 0}
dialog.folha-busca .cab b{font-size:18px}
dialog.folha-busca .busca{box-shadow:none;border-radius:0;padding:14px 16px 10px}
dialog.folha-busca .linha-cod .porcod{background:#F1F0EC}
/* Lista */
.lista-capa{padding:110px 0 0}
.lista-capa .busca{box-shadow:0 10px 30px rgba(20,22,25,.08)}
.lista-topo{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;margin:34px 0 18px}
.lista-topo h1{margin:0;font-size:clamp(28px,3vw,40px)}
.lista-topo span{color:#6B6F76}
.lista-topo h1+span{display:block;margin-top:4px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.paginas{display:flex;gap:8px;justify-content:center;margin:32px 0 0;flex-wrap:wrap}
.vazio{background:#fff;border-radius:26px;padding:40px;text-align:center}
/* Página do imóvel */
.imovel-pg{padding-top:96px}
.volta{display:inline-flex;align-items:center;gap:6px;text-decoration:none;font-weight:600;font-size:14.5px;color:#44484E;min-height:44px;margin-bottom:8px}
.volta svg{width:18px;height:18px}
.mosaico{display:grid;grid-template-columns:2fr 1fr 1fr;grid-template-rows:1fr 1fr;gap:10px;height:min(62vh,520px);border-radius:26px;overflow:hidden;position:relative}
.mosaico button{border:0;padding:0;cursor:zoom-in;background:#E7E5DF;position:relative;overflow:hidden}
.mosaico button img{width:100%;height:100%;object-fit:cover;transition:transform .5s}
.mosaico button:hover img{transform:scale(1.03)}
.mosaico button:first-child{grid-row:1/3}
.mosaico.um{grid-template-columns:1fr;grid-template-rows:1fr}
.mosaico.dois{grid-template-columns:1fr 1fr;grid-template-rows:1fr}
.mosaico.dois button:first-child,.mosaico.um button:first-child{grid-row:auto}
.todas{position:absolute;right:16px;bottom:16px;z-index:2;display:inline-flex;align-items:center;gap:8px;background:#fff;color:#16181B;border:0;border-radius:14px;padding:0 16px;min-height:46px;font-weight:700;font-size:14.5px;cursor:pointer;box-shadow:0 8px 20px rgba(0,0,0,.18)}
.galeria-cel{display:none;position:relative;margin:0 -20px}
.galeria-cel .trilho{gap:0;padding:0;margin:0}
.galeria-cel .trilho>*{flex:0 0 100%;height:min(68vw,420px)}
.galeria-cel img{width:100%;height:100%;object-fit:cover}
.galeria-cel .cnt{position:absolute;right:16px;bottom:14px;background:rgba(10,12,14,.62);color:#fff;font-size:12.5px;font-weight:700;padding:7px 11px;border-radius:999px}
.corpo{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:32px;align-items:start;margin-top:28px}
.etiq{display:flex;flex-wrap:wrap;gap:8px}
.etiq span{font-size:12px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;background:#fff;border-radius:999px;padding:7px 12px;box-shadow:inset 0 0 0 1px #E8E6E1}
.corpo h1{font-size:clamp(30px,3.6vw,46px);line-height:1.08;margin:14px 0 10px}
.corpo .onde{display:flex;align-items:center;gap:6px;color:#6B6F76;font-size:16px}
.specs{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin:26px 0}
.specs div{background:#fff;border-radius:18px;padding:16px;display:flex;align-items:center;gap:12px}
.specs svg{width:26px;height:26px;color:var(--marca)}
.specs b{display:block;font-size:18px}
.specs span{font-size:12.5px;color:#6B6F76}
.bloco{background:#fff;border-radius:26px;padding:clamp(22px,3vw,32px);margin-bottom:18px}
.bloco h2{font-size:22px;margin:0 0 14px}
.bloco .texto{white-space:pre-line;line-height:1.8;color:#3E4248;font-size:16px;margin:0}
.bloco .texto.curto{max-height:16.2em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 70%,transparent);mask-image:linear-gradient(#000 70%,transparent)}
.ler-mais{margin-top:10px;border:0;background:none;color:var(--marca);font-weight:700;font-size:15px;cursor:pointer;padding:8px 0;min-height:44px}
video{width:100%;border-radius:18px;background:#000}
.lateral{position:sticky;top:96px;background:#fff;border-radius:26px;padding:26px;display:flex;flex-direction:column;gap:12px;box-shadow:0 1px 0 #ECEAE5,0 18px 40px rgba(20,22,25,.07)}
.lateral .rot{font-size:12.5px;font-weight:700;color:#6B6F76;text-transform:uppercase;letter-spacing:.6px}
.lateral .preco{font-size:34px;font-weight:800;letter-spacing:-.02em;line-height:1.1}
.lateral .preco small{font-size:.48em;color:#6B6F76;font-weight:600}
.custos{display:flex;flex-direction:column;gap:6px;font-size:14px;color:#44484E;padding-bottom:6px}
.pedidos{display:flex;flex-direction:column;gap:10px}
.pedidos .btn{justify-content:flex-start}
.lateral .cod{font-size:13px;color:#8A8E95;text-align:center}
.barra-cel{display:none}
/* Tela cheia das fotos */
.luz{position:fixed;inset:0;z-index:60;background:#0A0B0D;display:none;flex-direction:column;height:100vh;height:100dvh}
.luz.aberta{display:flex}
.luz .cab{display:flex;justify-content:space-between;align-items:center;color:#fff;padding:calc(10px + env(safe-area-inset-top)) 14px 10px}
.luz .cab span{font-size:14px;font-weight:600}
.luz .fechar{background:rgba(255,255,255,.12);color:#fff}
.luz .trilho{flex:1;gap:0;padding:0;margin:0;align-items:center}
.luz .trilho>*{flex:0 0 100%;height:100%;display:flex;align-items:center;justify-content:center;padding:0 10px}
.luz img{max-width:100%;max-height:100%;object-fit:contain}
.luz .mover{top:50%;transform:translateY(-50%);background:rgba(255,255,255,.14);color:#fff}
.luz .mover.ant{left:14px}.luz .mover.prox{right:14px}
.aviso-demo{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:70;background:#16181B;color:#fff;border-radius:16px;padding:14px 18px;font-size:14px;max-width:calc(100vw - 32px);box-shadow:0 18px 40px rgba(0,0,0,.25);display:none}
@media (max-width:1180px){
  .nav{display:none}
  .ico-btn{display:inline-flex}
  .busca{grid-template-columns:repeat(3,minmax(0,1fr))}
  .busca .btn-buscar{grid-column:span 3}
  .trilho>*{flex-basis:calc((100% - 36px)/3)}
  .atalhos{grid-template-columns:repeat(2,minmax(0,1fr))}
  .corpo{grid-template-columns:1fr}
  .lateral{position:static}
  .sobre{grid-template-columns:1fr}
  .rodape .cols{grid-template-columns:1fr 1fr}
}
@media (max-width:760px){
  body{font-size:15.5px}
  .wrap{padding:0 16px}
  .topo .wrap{min-height:64px;gap:8px}
  .marca img{height:36px;max-width:150px}
  .zap span{display:none}
  .zap{padding:0;width:46px;justify-content:center}
  .capa{min-height:86vh;min-height:86svh}
  .capa .wrap{padding-bottom:22px}
  .capa .busca-desk{display:none}
  .abrir-busca{display:flex;align-items:center;gap:12px;width:100%;background:#fff;color:#16181B;border:0;border-radius:18px;padding:0 8px 0 16px;min-height:60px;font-size:16px;font-weight:600;text-align:left;cursor:pointer;box-shadow:0 18px 40px rgba(0,0,0,.28)}
  .abrir-busca span{flex:1;color:#6B6F76;font-weight:500}
  .abrir-busca i{display:flex;width:44px;height:44px;border-radius:13px;background:var(--marca);color:#fff;align-items:center;justify-content:center}
  .busca{grid-template-columns:1fr 1fr}
  .busca .btn-buscar{grid-column:1/-1}
  .busca .campo-largo{grid-column:1/-1}
  .porcod{width:100%}
  .porcod input{flex:1;width:auto}
  .atalhos{gap:10px;padding-top:22px}
  .atalho{min-height:140px;border-radius:20px}
  .atalho div{padding:14px}
  .atalho b{font-size:16.5px}
  .secao{padding-top:52px}
  .trilho>*{flex-basis:82%}
  .trilho.depos>*{flex-basis:88%}
  .mover{display:none}
  .serv-grade{grid-template-columns:1fr}
  .servicos{border-radius:26px;margin-top:52px}
  .rodape .cols{grid-template-columns:1fr}
  .lista-capa{padding-top:84px}
  .imovel-pg{padding-top:64px}
  .mosaico{display:none}
  .galeria-cel{display:block}
  .corpo{margin-top:18px;gap:18px}
  .lateral{display:none}
  .barra-cel{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:26;gap:8px;align-items:center;background:#fff;box-shadow:0 -10px 30px rgba(0,0,0,.1);padding:10px 12px calc(10px + env(safe-area-inset-bottom))}
  .barra-cel .preco{flex:1;min-width:0;font-size:17px;font-weight:800;line-height:1.15}
  .barra-cel .preco small{display:block;font-size:11.5px;color:#6B6F76;font-weight:600}
  .barra-cel .btn{min-height:48px;padding:0 16px;border-radius:14px;font-size:14.5px}
  body.tem-barra{padding-bottom:78px}
  body.tem-barra .flutua{display:none}
  .pedidos-cel{display:grid!important;grid-template-columns:1fr;gap:10px}
  .flutua{right:14px;bottom:14px;width:56px;height:56px}
}
.pedidos-cel{display:none}
/* Mais filtros (recolhidos na capa e na lista do computador) */
.busca .extras{display:contents}
.busca .mais{display:none}
@media (min-width:761px){
  .busca.recolhe{grid-template-columns:repeat(3,minmax(0,1fr)) auto auto}
  .busca.recolhe .mais{display:inline-flex;min-height:52px;border-radius:16px;padding:0 18px;gap:8px;align-items:center;font-weight:700;font-size:14.5px;background:#F1F0EC;color:#16181B;border:0;cursor:pointer}
  .busca.recolhe .extras{display:none;order:5}
  .busca.recolhe .btn-buscar{grid-column:auto}
  .busca.recolhe.aberta .extras{display:grid;grid-column:1/-1;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
}
/* Atalhos com sub-opções (Na planta: lançamento/em construção; Alto padrão: alto/super) */
.atalho-box{position:relative;display:flex;flex-direction:column;gap:8px}
.atalho-box .atalho{flex:1}
.atalho-box .opcoes{display:flex;flex-wrap:wrap;gap:6px}
.atalho-box .opcoes a{text-decoration:none;font-size:13px;font-weight:700;background:#fff;color:#16181B;border-radius:999px;padding:8px 12px;box-shadow:inset 0 0 0 1px #E8E6E1;min-height:36px;display:inline-flex;align-items:center;gap:6px}
.atalho-box .opcoes a span{color:#8A8E95;font-weight:600}
.atalho-box .opcoes a:hover{box-shadow:inset 0 0 0 1.5px var(--marca);color:var(--marca)}
@media (hover:hover) and (min-width:761px){
  .atalho-box .opcoes{position:absolute;left:12px;right:12px;top:calc(100% - 4px);z-index:5;flex-direction:column;background:#fff;border-radius:16px;padding:6px;box-shadow:0 18px 40px rgba(0,0,0,.16);display:none}
  .atalho-box .opcoes a{box-shadow:none;border-radius:10px;justify-content:space-between}
  .atalho-box .opcoes a:hover{background:#F3F2EE;box-shadow:none}
  .atalho-box:hover .opcoes,.atalho-box:focus-within .opcoes{display:flex}
}
/* Cartão: fotos que passam, tipo do imóvel e favorito */
.card .fotos-card{position:absolute;inset:0;display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none}
.card .fotos-card::-webkit-scrollbar{display:none}
.card .fotos-card>*{flex:0 0 100%;position:relative;scroll-snap-align:start}
.card .fotos-card img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.card .passa{position:absolute;top:50%;transform:translateY(-50%);width:36px;height:36px;border-radius:50%;border:0;background:rgba(255,255,255,.92);color:#16181B;display:none;align-items:center;justify-content:center;cursor:pointer;z-index:2}
.card .passa svg{width:16px;height:16px}
.card .passa.ant{left:10px}.card .passa.prox{right:10px}
@media (hover:hover){.card:hover .passa{display:flex}}
.card .fav{position:absolute;right:10px;top:10px;z-index:3;width:40px;height:40px;border-radius:50%;border:0;background:rgba(255,255,255,.95);color:#16181B;display:flex;align-items:center;justify-content:center;cursor:pointer}
.card .fav.ativo{color:#E1553A}
.card .fav.ativo svg{fill:currentColor}
.card .tipo-card{font-size:12px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;color:#8A8E95}
/* Barra da lista: ordenar e grade/lista */
.lista-barra{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.lista-barra select{min-height:44px;width:auto;background-color:#fff;box-shadow:inset 0 0 0 1px #E8E6E1}
.vista-btn{display:flex;background:#fff;border-radius:12px;box-shadow:inset 0 0 0 1px #E8E6E1;padding:3px}
.vista-btn button{width:40px;height:38px;border:0;border-radius:9px;background:transparent;color:#6B6F76;display:flex;align-items:center;justify-content:center;cursor:pointer}
.vista-btn button[aria-pressed="true"]{background:#16181B;color:#fff}
.grade.em-lista{grid-template-columns:1fr}
.grade.em-lista .card{flex-direction:row}
.grade.em-lista .card .foto{flex:0 0 min(340px,42%);aspect-ratio:auto;min-height:210px}
.nav>a.fav-link,.gaveta a.g.fav-link{display:none}
.nav>a.fav-link.tem{display:inline-flex}
.gaveta a.g.fav-link.tem{display:block}
@media (max-width:760px){.grade.em-lista .card{flex-direction:column}.grade.em-lista .card .foto{flex-basis:auto;aspect-ratio:4/3;min-height:0}}

/* ===== Visual do site da Chiabai (09/12/2026): fundo escuro, título em caixa
   alta centralizado, busca escura com o botão na cor da marca, menu lateral,
   atalhos com letra cursiva e títulos de seção centralizados. ===== */
body{background:#262626;color:#F2F2F2;font-family:'Lato',system-ui,sans-serif}
.serif{font-family:'Lato',system-ui,sans-serif;font-weight:700;letter-spacing:0}
.topo,.topo.solido,.topo.claro{color:#fff}
.topo.solido,.topo.claro{background:rgba(24,24,24,.94);box-shadow:none}
.topo.solido .marca .clara,.topo.claro .marca .clara{display:block}
.topo.solido .marca .escura,.topo.claro .marca .escura{display:none}
.marca img{height:52px;max-width:200px}
.nav{display:none}
.ico-btn{display:inline-flex;background:transparent;width:48px}
.ico-btn svg{width:28px;height:28px}
.zap{background:transparent;padding:0 6px;font-weight:700;font-size:14.5px;gap:10px}
.zap svg{width:18px;height:18px}
.gaveta .fundo{background:rgba(0,0,0,.35)}
.gaveta .folha{background:rgba(28,28,28,.97);color:#fff;width:min(300px,86vw);padding-top:calc(16px + var(--previa,0px))}
.gaveta .fechar{background:transparent;color:#fff}
.gaveta a.g,.gaveta summary.g{display:block;text-decoration:none;padding:12px 14px;border-radius:8px;font-weight:700;font-size:14px;letter-spacing:.6px;text-transform:uppercase;cursor:pointer;list-style:none;color:#fff}
.gaveta summary.g::-webkit-details-marker{display:none}
.gaveta a.g:hover,.gaveta summary.g:hover{background:rgba(255,255,255,.08)}
.gaveta .gd[open]>summary{box-shadow:inset 0 0 0 1px rgba(255,255,255,.2)}
.gaveta a.gs{display:block;text-decoration:none;padding:8px 14px 8px 26px;font-size:13px;letter-spacing:.4px;text-transform:uppercase;color:#C9C9C9}
.gaveta a.gs:hover{color:#fff}
.gaveta a.gs.fav-link{display:none}.gaveta a.gs.fav-link.tem{display:block}
.gaveta .grupo{color:#fff;font-size:11.5px;padding:10px 14px 2px 20px}
.capa{min-height:min(78vh,640px);align-items:center;background:#1B1B1B}
.capa::after{background:linear-gradient(180deg,rgba(0,0,0,.45) 0%,rgba(0,0,0,.25) 50%,rgba(0,0,0,.5) 100%)}
.capa .wrap{text-align:center;padding-top:110px;padding-bottom:40px;max-width:980px}
.capa h1{font-family:'Lato',sans-serif;font-weight:900;text-transform:uppercase;font-size:clamp(24px,3.4vw,40px);line-height:1.15;margin:0 auto 6px;max-width:none;text-shadow:0 2px 14px rgba(0,0,0,.45)}
.capa p.sub2{font-size:clamp(13px,1.2vw,15px);margin:0 auto 22px;max-width:none;text-shadow:0 1px 8px rgba(0,0,0,.5)}
.busca{background:rgba(22,22,22,.86);color:#fff;border-radius:6px;padding:12px;box-shadow:0 18px 40px rgba(0,0,0,.35);gap:8px;align-items:stretch;text-align:left}
select,input{background-color:transparent;color:#fff;border:1px solid rgba(255,255,255,.55);border-radius:6px;min-height:40px;font-size:14px;padding:0 12px}
select{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23ffffff'%3E%3Cpath d='M7 10l5 5 5-5z'/%3E%3C/svg%3E");background-size:18px;padding-right:32px}
select option{color:#16181B;background:#fff}
input::placeholder{color:#D6D6D6}
select:focus,input:focus{border-color:#fff;background-color:rgba(255,255,255,.06)}
.campo{gap:0}
.btn{border-radius:6px;min-height:46px;font-size:15px}
.btn-buscar{min-height:auto;padding:0 22px;font-weight:700}
.porcod{background:rgba(255,255,255,.18);border-radius:999px;padding:3px 3px 3px 14px;backdrop-filter:blur(6px)}
.porcod input{border:0;min-height:34px;width:130px;font-size:13px}
.porcod button{min-height:34px;border-radius:999px;background:rgba(255,255,255,.9);color:#16181B;padding:0 12px;font-size:13px}
.linha-cod{justify-content:center;margin-top:18px}
.linha-cod .porcod{background:rgba(255,255,255,.18)}
@media (min-width:761px){
  .busca.recolhe{grid-template-columns:repeat(3,minmax(0,1fr)) auto auto}
  .busca.recolhe .btn-buscar{grid-row:span 2;grid-column:5}
  .busca.recolhe .mais{min-height:40px;border-radius:999px;background:transparent;color:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.55);font-size:13px;padding:0 14px;grid-column:4;grid-row:1}
  .busca.recolhe.aberta .extras{grid-column:1/5;grid-row:2;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
}
.atalhos{gap:18px;padding-top:42px}
.atalho{min-height:170px;border-radius:2px;align-items:center;justify-content:center;text-align:center}
.atalho::after{background:rgba(0,0,0,.18)}
.atalho div{padding:12px}
.atalho b{font-family:'Allura',cursive;font-weight:400;font-size:clamp(30px,2.8vw,40px);line-height:1;text-shadow:0 2px 10px rgba(0,0,0,.55)}
.atalho span{display:block;font-family:'Allura',cursive;font-size:20px;opacity:1;text-shadow:0 2px 8px rgba(0,0,0,.6)}
.atalho-box .opcoes a{background:#1E1E1E;color:#fff;box-shadow:none;border-radius:4px}
.atalho-box .opcoes a span{color:#9A9A9A}
@media (hover:hover) and (min-width:761px){
  .atalho-box .opcoes{left:0;right:auto;top:100%;background:#1E1E1E;border-radius:4px;padding:6px;min-width:190px}
  .atalho-box .opcoes a:hover{background:rgba(255,255,255,.08);color:#fff}
}
.secao-topo{flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;margin-bottom:26px}
.secao-topo h2{font-family:'Lato',sans-serif;font-weight:700;font-size:clamp(20px,2vw,26px);margin:0}
.pilulas{display:flex;gap:6px}
.pilulas span,.pilulas a{font-size:13px;text-decoration:none;padding:6px 14px;border-radius:999px;color:#fff}
.pilulas .on{box-shadow:inset 0 0 0 1px #fff}
.pilulas a:hover{box-shadow:inset 0 0 0 1px rgba(255,255,255,.5)}
.mover{background:#1E1E1E;color:#fff;box-shadow:none}
.card{background:#333;color:#fff;border-radius:6px;box-shadow:none}
.card:hover{box-shadow:0 18px 36px rgba(0,0,0,.4)}
.card .foto{background:#3F3F3F}
.card .selo{background:rgba(30,30,30,.82);color:#fff;font-weight:700;border-radius:999px}
.card .fav{background:transparent;color:#fff}
.card .lugar,.card .tipo-card,.card .cod{color:#BDBDBD}
.feat{color:#DADADA}.feat svg{color:#9A9A9A}
.card .rodape-card{border-top-color:rgba(255,255,255,.1)}
.card .preco small{color:#BDBDBD}
.servicos{background:#1E1E1E;border-radius:6px}
.servicos::before{display:none}
.serv{border-radius:6px}
.sobre .texto,.numeros div,.depo,.pessoa,.regiao,.vazio,.texto-pagina,.bloco,.specs div,.lateral{background:#333;color:#EDEDED;box-shadow:none;border-radius:6px}
.depo p,.sobre .texto,.texto-pagina,.bloco .texto{color:#DADADA}
.numeros span,.pessoa span,.regiao a span,.specs span,.lateral .rot,.lateral .cod,.lateral .preco small,.custos{color:#BDBDBD}
.regiao a{color:#E5E5E5;border-top-color:rgba(255,255,255,.1)}
.etiq span{background:#333;box-shadow:none}
.corpo .onde,.volta,.lista-topo span{color:#C9C9C9}
.btn-claro{background:#333;color:#fff}.btn-linha{color:#fff;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.4)}
.lista-capa{padding-top:100px}
.lista-capa .busca{box-shadow:none}
.lista-barra select{background-color:#333;box-shadow:none}
.vista-btn{background:#333;box-shadow:none}
.vista-btn button{color:#BDBDBD}.vista-btn button[aria-pressed="true"]{background:#fff;color:#16181B}
.mosaico .todas{position:absolute;right:16px;bottom:16px;background:#1E1E1E;color:#fff}
.rodape{background:#1A1A1A;margin-top:70px}
dialog.folha-busca{background:#222;color:#fff}
dialog.folha-busca .busca{background:transparent}
dialog.folha-busca .fechar{background:#333;color:#fff}
@media (max-width:760px){
  .zap span{display:inline}
  .zap{width:auto;padding:0 4px;font-size:13px}
  .marca img{height:40px}
  .capa{min-height:72vh;min-height:72svh}
  .abrir-busca{background:rgba(22,22,22,.86);color:#fff;border-radius:6px;min-height:54px;box-shadow:none;border:1px solid rgba(255,255,255,.3)}
  .abrir-busca span{color:#D6D6D6}
  .abrir-busca i{width:auto;padding:0 12px;border-radius:4px;font-style:normal;font-weight:700;font-size:13px}
  .atalho{min-height:120px}
  .atalho b{font-size:28px}.atalho span{font-size:17px}
  .barra-cel{background:#1E1E1E}
  .barra-cel .preco small{color:#BDBDBD}
}
/* Busca maior e fotos mais visíveis (09/12/2026, pedido do Ali: no site de
   referência a caixa de busca e as fotos são maiores). */
@media (min-width:761px){
  .capa .wrap{max-width:1180px}
  .busca{padding:18px;gap:12px}
  .busca select,.busca input{min-height:54px;font-size:15.5px;padding-left:16px}
  .busca.recolhe .mais{min-height:54px;font-size:14px;padding:0 20px}
  .busca .btn-buscar{font-size:16px;padding:0 34px}
  .linha-cod .porcod input{min-height:40px;width:170px;font-size:14px}
  .linha-cod .porcod button{min-height:40px;font-size:14px;padding:0 16px}
  .atalhos{gap:16px;padding-top:48px}
  .atalho{min-height:280px}
  .atalho b{font-size:clamp(36px,3.2vw,48px)}
  .atalho span{font-size:24px}
}
/* Menos respiro nas laterais e 4 imóveis por linha, como no site da Chiabai
   (09/12/2026). */
@media (min-width:1181px){
  .wrap{max-width:1560px;padding:0 32px}
  .trilho>*{flex:0 0 calc((100% - 54px)/4)}
}
@media (min-width:761px) and (max-width:1180px){
  .atalho{min-height:240px}
}
@media (max-width:760px){
  .atalhos{grid-template-columns:1fr}
  .atalho{min-height:190px}
  .trilho>*{flex-basis:90%}
}
/* Atalho com a arte da imobiliária: a imagem inteira, sem corte nem texto
   por cima (o texto já vem desenhado nela). */
.atalhos{align-items:start}
.atalho,.atalho-box .atalho{min-height:0;aspect-ratio:323/213;flex:none}
.atalho.com-arte{border-radius:4px;background:#1E1E1E}
.atalho.com-arte::after{display:none}
.atalho.com-arte img{object-fit:cover}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important;animation:none!important}}
`;

/* Comportamento da página, sem biblioteca: topo que fica sólido ao rolar,
   gaveta do menu, folha de busca, carrosséis, tela cheia das fotos, "ler mais"
   e, na demonstração, o aviso no lugar do WhatsApp. */
const SCRIPT = `<script>(function(){
var pv=document.querySelector('.previa');if(pv){document.body.classList.add('tem-previa');document.documentElement.style.setProperty('--previa',pv.offsetHeight+'px')}
var topo=document.querySelector('.topo');function rolar(){if(!topo.classList.contains('claro'))topo.classList.toggle('solido',window.scrollY>40)}window.addEventListener('scroll',rolar,{passive:true});rolar();
var g=document.querySelector('.gaveta');document.querySelectorAll('[data-abre-menu]').forEach(function(b){b.onclick=function(){g.classList.add('aberta')}});
if(g)g.querySelectorAll('[data-fecha],a').forEach(function(b){b.addEventListener('click',function(){g.classList.remove('aberta')})});
var fb=document.querySelector('dialog.folha-busca');document.querySelectorAll('[data-abre-busca]').forEach(function(b){b.onclick=function(){if(fb&&fb.showModal)fb.showModal()}});
if(fb){fb.querySelector('[data-fecha-busca]').onclick=function(){fb.close()};fb.addEventListener('click',function(e){if(e.target===fb)fb.close()})}
document.querySelectorAll('[data-contato]').forEach(function(a){a.addEventListener('click',function(){try{if(window.fbq)fbq('track','Lead',{content_name:a.getAttribute('data-nome')||'Site'})}catch(e){}})});
function liga(c){var t=c.querySelector('.trilho'),a=c.querySelector('.mover.ant'),p=c.querySelector('.mover.prox'),n=c.querySelector('[data-cnt]');if(!t)return;
function passo(){var f=t.firstElementChild;return f?f.getBoundingClientRect().width+parseFloat(getComputedStyle(t).columnGap||0):t.clientWidth}
function marca(){if(a)a.disabled=t.scrollLeft<8;if(p)p.disabled=t.scrollLeft+t.clientWidth>=t.scrollWidth-8;if(n){var i=Math.round(t.scrollLeft/(passo()||1));n.textContent=(i+1)+' / '+t.children.length}}
if(a)a.onclick=function(){t.scrollBy({left:-passo(),behavior:'smooth'})};if(p)p.onclick=function(){t.scrollBy({left:passo(),behavior:'smooth'})};
t.addEventListener('scroll',marca,{passive:true});marca();c._ir=function(i){t.scrollTo({left:i*t.clientWidth})}}
document.querySelectorAll('.carrossel').forEach(liga);
var luz=document.querySelector('.luz');function abreLuz(i){if(!luz)return;luz.classList.add('aberta');document.body.style.overflow='hidden';setTimeout(function(){var c=luz.querySelector('.carrossel');if(c&&c._ir)c._ir(i||0)},0)}
function fechaLuz(){luz.classList.remove('aberta');document.body.style.overflow=''}
document.querySelectorAll('[data-foto]').forEach(function(b){b.onclick=function(){abreLuz(+b.getAttribute('data-foto'))}});
if(luz){luz.querySelector('.fechar').onclick=fechaLuz;document.addEventListener('keydown',function(e){if(!luz.classList.contains('aberta'))return;var c=luz.querySelector('.carrossel');if(e.key==='Escape')fechaLuz();if(e.key==='ArrowRight')c.querySelector('.mover.prox').click();if(e.key==='ArrowLeft')c.querySelector('.mover.ant').click()})}
document.querySelectorAll('.ler-mais').forEach(function(b){var t=document.getElementById(b.getAttribute('data-alvo'));if(!t)return;if(t.scrollHeight<=t.clientHeight+4){t.classList.remove('curto');b.remove();return}b.onclick=function(){t.classList.remove('curto');b.remove()}});
document.querySelectorAll('[data-mais]').forEach(function(b){b.onclick=function(){var f=b.closest('.busca');var a=f.classList.toggle('aberta');b.setAttribute('aria-expanded',a);b.lastChild.textContent=a?'Menos filtros':'Mais filtros'}});
document.querySelectorAll('.card .foto').forEach(function(fo){var t=fo.querySelector('.fotos-card');if(!t)return;fo.querySelectorAll('.passa').forEach(function(b){b.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();t.scrollBy({left:(b.classList.contains('ant')?-1:1)*t.clientWidth,behavior:'smooth'})})})});
var CH='cetrolab-fav:'+(document.body.getAttribute('data-conta')||'');function lerFav(){try{return JSON.parse(localStorage.getItem(CH)||'[]')}catch(e){return []}}
function gravaFav(l){try{localStorage.setItem(CH,JSON.stringify(l.slice(-60)))}catch(e){}}
function mostraFav(){var l=lerFav();document.querySelectorAll('.card .fav').forEach(function(b){var on=l.indexOf(b.getAttribute('data-id'))>=0;b.classList.toggle('ativo',on);b.setAttribute('aria-pressed',on)});
document.querySelectorAll('.fav-link').forEach(function(a){a.classList.toggle('tem',l.length>0);a.href=a.getAttribute('data-base')+'&favoritos='+encodeURIComponent(l.join(','));var n=a.querySelector('[data-n]');if(n)n.textContent=l.length})}
document.querySelectorAll('.card .fav').forEach(function(b){b.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();var l=lerFav(),id=b.getAttribute('data-id'),k=l.indexOf(id);if(k>=0)l.splice(k,1);else l.push(id);gravaFav(l);mostraFav()})});mostraFav();
var gr=document.querySelector('.grade[data-vista]'),VK='cetrolab-vista';if(gr){var vb=document.querySelectorAll('[data-vista-btn]');function poe(v){gr.classList.toggle('em-lista',v==='lista');vb.forEach(function(b){b.setAttribute('aria-pressed',b.getAttribute('data-vista-btn')===v)});try{localStorage.setItem(VK,v)}catch(e){}}
var v0='grade';try{v0=localStorage.getItem(VK)||'grade'}catch(e){}poe(v0);vb.forEach(function(b){b.onclick=function(){poe(b.getAttribute('data-vista-btn'))}})}
document.querySelectorAll('[data-auto-envia]').forEach(function(x){x.onchange=function(){x.form.submit()}});
var av=document.querySelector('.aviso-demo');if(av)document.querySelectorAll('a[href="#whatsapp"]').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();av.style.display='block';clearTimeout(av._t);av._t=setTimeout(function(){av.style.display='none'},4200)})});
})();</script>`;

const precoDe = (i) => (i.valor ? moeda(i.valor, i.moeda) + (i.finalidade === "aluguel" ? "<small>/mês</small>" : "") : "Consulte");
const CATEGORIA = { empreendimento: "Lançamento", loteamento: "Loteamento", terreno: "Terreno", pronto: "Imóvel pronto", casa: "Casa", apartamento: "Apartamento", comercial: "Comercial", rural: "Rural",
  casa_condominio: "Casa em condomínio", cobertura: "Cobertura", studio: "Studio", sala: "Sala", loja: "Loja" };
/* O filtro de tipo do Prime é a lista FIXA que a Chiabai pediu (09/12/2026),
   tenha ou não imóvel de cada tipo no catálogo. */
const TIPOS_PRIME = Object.entries(pecas.TIPOS_SITE).filter(([v]) => v !== "pronto").map(([v, t]) => ({ v, t }));
const tipoTexto = (i) => CATEGORIA[i.categoria] || (i.tipo === "terreno" ? "Terreno" : i.empreendimento ? "Lançamento" : "Imóvel");

/* As fotos do cartão passam ali mesmo, sem abrir o imóvel (até 5 — o resto
   fica na página do imóvel). Só a primeira carrega com a página; as outras,
   quando a pessoa passa. */
const FOTOS_CARTAO = 5;
function fotosDoCartao(i) {
  if (!i.fotos[0]) return `<div class="sem-foto">${ICO.casa}</div>`;
  const sizes = "(max-width: 760px) 82vw, (max-width: 1180px) 33vw, 300px";
  const fotos = i.fotos.slice(0, FOTOS_CARTAO);
  if (fotos.length === 1) return imgFoto(fotos[0], { alt: altDaFoto(i), sizes });
  return `<div class="fotos-card">${fotos.map((u, n) => `<div>${imgFoto(u, { alt: altDaFoto(i, n, i.fotos.length), sizes })}</div>`).join("")}</div>
    <button class="passa ant" type="button" aria-label="Foto anterior">${ICO.voltar}</button><button class="passa prox" type="button" aria-label="Próxima foto">${ICO.seta}</button>`;
}

function cartao(ctx, i) {
  const feat = caracteristicas(i, true).map(([ic, v, r]) => `<span>${ICO[ic]}${esc(v)}${r ? " " + esc(r) : ""}</span>`).join("");
  return `<a class="card" href="${esc(comPrevia(ctx, hrefImovel(ctx, i)))}">
  <div class="foto">${fotosDoCartao(i)}
    <span class="selo">CÓD ${esc(i.codigo)}</span>
    <button class="fav" type="button" data-id="${esc(i.id)}" aria-pressed="false" aria-label="Guardar nos favoritos">${IC.coracao}</button>
    ${i.fotos.length > 1 ? `<span class="cnt">${IC.fotos}${i.fotos.length}</span>` : ""}</div>
  <div class="txt">
    <span class="tipo-card">${esc(tipoTexto(i))}</span>
    ${i.local.curta ? `<div class="lugar">${IC.pin}${esc(i.local.curta)}</div>` : ""}
    <h3>${esc(i.titulo)}</h3>
    ${feat ? `<div class="feat">${feat}</div>` : ""}
    <div class="rodape-card"><div class="preco">${precoDe(i)}</div><span class="cod">Cód. ${esc(i.codigo)}</span></div>
  </div></a>`;
}

function carrossel(itens, html, extra = "") {
  return `<div class="carrossel"><div class="trilho ${extra}">${itens.map(html).join("")}</div>
    ${itens.length > 1 ? `<button class="mover ant" type="button" aria-label="Anterior">${ICO.voltar}</button><button class="mover prox" type="button" aria-label="Próximo">${ICO.seta}</button>` : ""}</div>`;
}
const secaoTopo = (rot, titulo, href, id) => `<div class="secao-topo"${id ? ` id="${id}"` : ""}><h2>${esc(titulo)}</h2>${href ? `<div class="pilulas"><span class="on">Destaques</span><a href="${esc(href)}">Veja mais</a></div>` : ""}</div>`;

/* A casca de toda página: topo, gaveta, rodapé, WhatsApp flutuante. */
function moldura(ctx, { titulo, descricao, url, imagem, corpo, pixelExtra = "", indexar = true, classeBody = "", dados = null, conteudo, topoClaro = false, extraFim = "", tipos = [] }) {
  const { org, marca, cfg, base } = ctx;
  const logo = marca.logo ? abs(base, marca.logo) : null;
  const logoClaro = marca.logo_claro ? abs(base, marca.logo_claro) : logo;
  const home = comPrevia(ctx, inicio(ctx));
  const busca = (q) => comPrevia(ctx, inicio(ctx) + "?" + new URLSearchParams(q).toString());
  const ancora = (h) => `${home}#${h}`;
  const c = conteudo;
  const msg = (t) => `Olá! Vim pelo site da ${org.name} e ${t}`;
  const L = {
    venda: busca({ busca: "1", finalidade: "venda" }), aluguel: busca({ busca: "1", finalidade: "aluguel" }),
    lanc: busca({ lancamentos: "1" }), todos: busca({ busca: "1" }),
    encomenda: zap(ctx, msg("quero encomendar um imóvel. Procuro: ")),
    financiar: zap(ctx, msg("quero simular um financiamento.")),
    anunciar: zap(ctx, msg("quero anunciar meu imóvel.")),
    falar: zap(ctx, msg("gostaria de ajuda para encontrar um imóvel.")),
    trabalhe: zap(ctx, msg("gostaria de trabalhar com vocês. Meu nome é ")),
    privacidade: comPrevia(ctx, inicio(ctx) + "?pagina=privacidade"),
  };
  const marcaHtml = (claro) => logo
    ? `<img class="clara" src="${esc(claro ? logoClaro : logo)}" alt="${esc(org.name)}"><img class="escura" src="${esc(logo)}" alt="" aria-hidden="true">`
    : `<span>${esc(org.name)}</span>`;
  const redes = Object.entries(c.redes || {}).filter(([, u]) => u).map(([k, u]) =>
    `<a href="${esc(u)}" target="_blank" rel="noopener" aria-label="${k === "youtube" ? "YouTube" : k[0].toUpperCase() + k.slice(1)}">${k === "instagram" ? IC.insta : k === "facebook" ? IC.face : IC.yt}</a>`).join("");
  const sobre = c.sobre || c.equipe.length;
  // Os tipos do menu são a lista fixa do Prime (a mesma do filtro de busca).
  const tiposMenu = TIPOS_PRIME;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
${gtmHead(cfg)}${verificacaoGoogle(cfg)}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}">
${indexar && !ctx.previa && !ctx.demo ? "" : '<meta name="robots" content="noindex">'}
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(org.name)}">
<meta property="og:title" content="${esc(titulo)}"><meta property="og:description" content="${esc(descricao)}">
<meta property="og:url" content="${esc(url)}">${imagem ? `<meta property="og:image" content="${esc(imagem)}"><meta name="twitter:card" content="summary_large_image">` : ""}
<meta name="theme-color" content="#262626">
${logo ? `<link rel="icon" href="${esc(logo)}">` : ""}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&family=Allura&display=swap" rel="stylesheet">
<style>:root{--marca:${esc(marca.cor)}}${CSS}</style>
${pixel(cfg, pixelExtra)}${jsonLd(dados)}
</head><body class="${classeBody}" data-conta="${esc(org.id)}">${gtmBody(cfg)}
${ctx.demo ? `<div class="previa">${esc(ctx.demo)}</div>` : ctx.previa ? `<div class="previa">PRÉVIA DO MODELO — o site no ar continua com o modelo escolhido</div>` : ""}
<header class="topo${topoClaro ? " claro" : ""}"><div class="wrap">
  <a class="marca" href="${esc(home)}" aria-label="${esc(org.name)} — início">${marcaHtml(true)}</a>
  <nav class="nav" aria-label="Menu">
    <div class="drop"><button type="button" aria-haspopup="true">Imóveis${IC.baixo}</button><div class="sub">
      <a href="${esc(L.venda)}">Comprar<small>Imóveis à venda</small></a>
      <a href="${esc(L.aluguel)}">Alugar<small>Imóveis para alugar</small></a>
      <a href="${esc(L.todos)}">Todos os imóveis<small>Busca completa</small></a>
      ${tiposMenu.length ? `<div class="sub-rot">Tipos</div><div class="sub-tipos">${tiposMenu.map(t => `<a href="${esc(busca({ busca: "1", tipo: t.v }))}">${esc(t.t)}</a>`).join("")}</div>` : ""}</div></div>
    <a href="${esc(L.lanc)}">Lançamentos</a>
    <div class="drop"><button type="button" aria-haspopup="true">Serviços${IC.baixo}</button><div class="sub">
      <a href="${esc(L.encomenda)}" data-contato data-nome="Encomenda" target="_blank" rel="noopener">Imóvel sob encomenda<small>A gente procura por você</small></a>
      <a href="${esc(L.financiar)}" data-contato data-nome="Financiamento" target="_blank" rel="noopener">Financiamento<small>Simule com a nossa equipe</small></a>
      <a href="${esc(L.anunciar)}" data-contato data-nome="Anunciar" target="_blank" rel="noopener">Cadastre seu imóvel<small>Venda ou alugue com a gente</small></a></div></div>
    <div class="drop"><button type="button" aria-haspopup="true">Institucional${IC.baixo}</button><div class="sub">
      ${sobre ? `<a href="${esc(ancora("sobre"))}">Sobre nós</a>` : ""}
      <a href="${esc(L.trabalhe)}" data-contato data-nome="Trabalhe conosco" target="_blank" rel="noopener">Trabalhe conosco<small>Mande seu contato pelo WhatsApp</small></a>
      ${c.privacidade ? `<a href="${esc(L.privacidade)}">Política de privacidade</a>` : ""}</div></div>
    <a href="${esc(ancora("contato"))}">Contato</a>
    <a class="fav-link" data-base="${esc(L.todos)}" href="${esc(L.todos)}">${IC.coracao}<span>Favoritos (<span data-n>0</span>)</span></a>
  </nav>
  <div class="acoes">
    <a class="zap" data-contato href="${esc(L.falar)}" target="_blank" rel="noopener" aria-label="Falar no WhatsApp">${IC.fone}<span>${cfg.whatsapp ? esc(telefoneLegivel(cfg.whatsapp)) : "WhatsApp"}</span></a>
    <button class="ico-btn" type="button" data-abre-menu aria-label="Abrir o menu">${IC.menu}</button>
  </div>
</div></header>
<div class="gaveta" role="dialog" aria-label="Menu"><div class="fundo" data-fecha></div><div class="folha">
  <div class="linha"><span></span><button class="fechar" type="button" data-fecha aria-label="Fechar">${ICO.fechar}</button></div>
  <a class="g" href="${esc(home)}">Home</a>
  <details class="gd"><summary class="g">Imóveis</summary>
    <a class="gs" href="${esc(L.lanc)}">Lançamentos</a>
    <div class="grupo">Finalidades</div><a class="gs" href="${esc(L.venda)}">Comprar</a><a class="gs" href="${esc(L.aluguel)}">Alugar</a>
    ${tiposMenu.length ? `<div class="grupo">Tipos</div>${tiposMenu.map(t => `<a class="gs" href="${esc(busca({ busca: "1", tipo: t.v }))}">${esc(t.t)}</a>`).join("")}` : ""}
    <a class="gs fav-link" data-base="${esc(L.todos)}" href="${esc(L.todos)}">Meus favoritos (<span data-n>0</span>)</a></details>
  <details class="gd"><summary class="g">Serviços</summary>
    <a class="gs" href="${esc(L.encomenda)}" data-contato target="_blank" rel="noopener">Imóvel sob encomenda</a>
    <a class="gs" href="${esc(L.financiar)}" data-contato target="_blank" rel="noopener">Financiamento</a>
    <a class="gs" href="${esc(L.anunciar)}" data-contato target="_blank" rel="noopener">Cadastre seu imóvel</a></details>
  <details class="gd"><summary class="g">Institucional</summary>
    ${sobre ? `<a class="gs" href="${esc(ancora("sobre"))}">Sobre nós</a>` : ""}<a class="gs" href="${esc(L.trabalhe)}" data-contato target="_blank" rel="noopener">Trabalhe conosco</a>
    ${c.privacidade ? `<a class="gs" href="${esc(L.privacidade)}">Política de privacidade</a>` : ""}</details>
  <a class="g" href="${esc(ancora("contato"))}">Contato</a>
</div></div>
${corpo}
<footer class="rodape" id="contato"><div class="wrap">
  <div class="cols">
    <div><a class="marca" href="${esc(home)}">${logo ? `<img src="${esc(logoClaro)}" alt="${esc(org.name)}">` : esc(org.name)}</a>
      <div style="font-size:14.5px;line-height:1.6;max-width:320px">${esc(cfg.frase || FRASE_PADRAO)}</div>
      ${redes ? `<div class="redes">${redes}</div>` : ""}</div>
    <div><h4>Imóveis</h4><a href="${esc(L.venda)}">Comprar</a><a href="${esc(L.aluguel)}">Alugar</a><a href="${esc(L.lanc)}">Lançamentos</a></div>
    <div><h4>Serviços</h4><a href="${esc(L.encomenda)}" target="_blank" rel="noopener">Imóvel sob encomenda</a><a href="${esc(L.financiar)}" target="_blank" rel="noopener">Financiamento</a><a href="${esc(L.anunciar)}" target="_blank" rel="noopener">Cadastre seu imóvel</a></div>
    <div><h4>Contato</h4><a href="${esc(L.falar)}" data-contato target="_blank" rel="noopener">WhatsApp${cfg.whatsapp ? " · " + esc(telefoneLegivel(cfg.whatsapp)) : ""}</a>
      ${(c.telefones || []).map(t => `<a href="tel:+${t.length <= 11 ? "55" + t : t}">${esc(telefoneLegivel(t))}</a>`).join("")}
      ${c.endereco ? `<p class="endereco">${esc(c.endereco)}</p>` : ""}
      ${c.creci ? `<p class="creci">CRECI ${esc(c.creci.replace(/^creci[:\s]*/i, ""))}</p>` : ""}
      <a href="${esc(L.trabalhe)}" data-contato target="_blank" rel="noopener">Trabalhe conosco</a>
      ${c.privacidade ? `<a href="${esc(L.privacidade)}">Política de privacidade</a>` : ""}</div>
  </div>
  <div class="fina"><span>© ${new Date().getFullYear()} ${esc(org.name)}</span><span>${cfg.pixel_id || cfg.gtm_id ? "Este site usa cookies para medir anúncios e visitas. · " : ""}Site por Cetrolab</span></div>
</div></footer>
<a class="flutua" data-contato href="${esc(L.falar)}" target="_blank" rel="noopener" aria-label="Conversar no WhatsApp">${ICO.wpp}</a>
${extraFim}
${ctx.demo ? `<div class="aviso-demo" role="status">Na prévia o WhatsApp não abre. No site no ar, este botão abre a conversa com a imobiliária, com a mensagem já escrita.</div>` : ""}
${SCRIPT}
</body></html>`;
}

/* A busca: o mesmo formulário na capa, na folha do celular e na lista. */
/* No computador a capa e a lista mostram só tipo, cidade e bairro; quartos e
   valor ficam em "Mais filtros" (como no site da Chiabai), e já abrem quando
   um deles está escolhido. Na folha do celular aparece tudo. */
function formBusca(ctx, f, cidades, bairros, sufixo = "", tipos = []) {
  const recolhe = sufixo !== "f";
  const aberta = !!(f.quartos || f.ate || f.cidade);
  const opc = (lista, sel, vazio) => `<option value="">${vazio}</option>` + lista.map(v => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
  const fin = f.finalidade || "venda";
  const id = (n) => `b${sufixo}-${n}`;
  return `<form class="busca${recolhe ? " recolhe" : ""}${aberta ? " aberta" : ""}" method="get" action="${esc(inicio(ctx))}" role="search">
    <input type="hidden" name="busca" value="1">${ctx.previa ? `<input type="hidden" name="previa" value="${esc(ctx.previa)}">` : ""}${f.ordem ? `<input type="hidden" name="ordem" value="${esc(f.ordem)}">` : ""}
    <div class="campo"><label class="sr" for="${id("fin")}">Quero</label><select id="${id("fin")}" name="finalidade"><option value="venda"${fin === "venda" ? " selected" : ""}>Comprar</option><option value="aluguel"${fin === "aluguel" ? " selected" : ""}>Alugar</option></select></div>
    <div class="campo"><label class="sr" for="${id("tipo")}">Tipo</label><select id="${id("tipo")}" name="tipo">${pecas.opcoesDeTipo(TIPOS_PRIME, f.tipo, "Tipo")}</select></div>
    <div class="campo"><label class="sr" for="${id("bairro")}">Bairro</label><select id="${id("bairro")}" name="bairro">${opc(bairros, f.bairro, "Bairro")}</select></div>
    <div class="extras"><div class="campo"><label class="sr" for="${id("cidade")}">Cidade</label><select id="${id("cidade")}" name="cidade">${opc(cidades, f.cidade, "Cidade")}</select></div>
    <div class="campo"><label class="sr" for="${id("ate")}">Valor até (R$)</label><input id="${id("ate")}" name="ate" inputmode="numeric" placeholder="Valor até R$" value="${f.ate || ""}"></div>
    <div class="campo"><label class="sr" for="${id("quartos")}">Dormitórios</label><select id="${id("quartos")}" name="quartos">
      <option value="">Dormitórios</option>${[1, 2, 3, 4].map(q => `<option value="${q}"${f.quartos === q ? " selected" : ""}>${q} ou mais</option>`).join("")}</select></div></div>
    ${recolhe ? `<button class="mais" type="button" data-mais aria-expanded="${aberta}">${IC.filtro}<span>${aberta ? "Menos filtros" : "Mais filtros"}</span></button>` : ""}
    <button class="btn btn-marca btn-buscar" type="submit">Encontrar imóvel</button>
  </form>`;
}
const formCodigo = (ctx) => `<form class="porcod" method="get" action="${esc(inicio(ctx))}" role="search">${ctx.previa ? `<input type="hidden" name="previa" value="${esc(ctx.previa)}">` : ""}
  <input name="codigo" placeholder="Busca por código" maxlength="6" aria-label="Código do imóvel" autocomplete="off"><button type="submit">Ir</button></form>`;

const buscando = (q, f) => q.busca === "1" || q.todos === "1" || !!(f.finalidade || f.tipo || f.cidade || f.bairro || f.quartos || f.ate || f.codigo || f.lancamentos || f.estagio || f.planta || f.vista || f.padrao || f.favoritos || f.ordem) || f.p > 1;

export function paginaPortal(ctx, query) {
  const F = fonte(ctx);
  const { org, cfg, base } = ctx;
  const conteudo = F.conteudoPublico(org.id);
  const f = F.filtrosDe(query);
  const regioes = F.bairrosDoCatalogo(org.id);
  const bairros = regioes.map(b => b.bairro).sort((a, b) => a.localeCompare(b, "pt-BR"));
  if (query.pagina === "privacidade" && conteudo.privacidade) return paginaPrivacidade(ctx, conteudo, F.catalogo(org.id, F.filtrosDe({})).tipos);
  if (buscando(query, f)) return paginaLista(ctx, query, f, conteudo, bairros);

  const todos = F.catalogo(org.id, F.filtrosDe({}));
  const r = F.resumoDoCatalogo(org.id);
  const capaImovel = todos.itens.find(i => i.fotos[0]);
  const venda = F.catalogo(org.id, F.filtrosDe({ finalidade: "venda" })).itens.filter(i => !i.empreendimento);
  const lanc = F.catalogo(org.id, F.filtrosDe({ lancamentos: "1" })).itens;
  const aluguel = F.catalogo(org.id, F.filtrosDe({ finalidade: "aluguel" })).itens;
  const familia = F.catalogo(org.id, F.filtrosDe({ quartos: "3" }));
  const link = (q) => comPrevia(ctx, inicio(ctx) + "?" + new URLSearchParams(q).toString());
  const fotoDe = (lista, n = 0) => (lista[n] && lista[n].fotos[0]) || (lista[0] && lista[0].fotos[0]) || null;

  /* Os atalhos só aparecem quando há o que mostrar atrás deles: um atalho que
     abre lista vazia é o primeiro clique da pessoa caindo em "nada encontrado".
     A ordem segue o site da Chiabai (09/12/2026): família, na planta, vista
     para o mar e alto padrão — os dois do meio com sub-opções (estágio da
     obra; faixa de preço), cada uma só quando tem imóvel. Faltando algum, os
     de sempre completam os quatro. */
  const conta = (q) => F.catalogo(org.id, F.filtrosDe(q));
  const planta = conta({ planta: "1" });
  const mar = conta({ vista: "mar" });
  const alto = conta({ padrao: "alto" }), superAlto = conta({ padrao: "super" });
  const opcoesDe = (lista) => lista.filter(o => o.n).map(o => ({ ...o, href: link(o.q) }));
  const plantaOpc = opcoesDe([
    { t: "Lançamento", n: conta({ estagio: "lancamento" }).total, q: { busca: "1", estagio: "lancamento" } },
    { t: "Em construção", n: conta({ estagio: "construcao" }).total, q: { busca: "1", estagio: "construcao" } },
  ]);
  const altoOpc = opcoesDe([
    { t: "Alto padrão", n: alto.total, q: { busca: "1", padrao: "alto" } },
    { t: "Super alto padrão", n: superAlto.total, q: { busca: "1", padrao: "super" } },
  ]);
  const altoItens = superAlto.itens.length ? superAlto.itens : alto.itens;
  /* Com a ARTE enviada (Conteúdo do site → Imagens dos atalhos), o atalho usa
     a imagem pronta, sem texto por cima, e aparece mesmo sem imóvel atrás —
     a imobiliária escolheu mostrar aquela vitrine. */
  const arte = conteudo.atalhos || {};
  const atalhos = [
    familia.total || arte.familia ? { k: "familia", t: "A família cresceu?", s: `${familia.total} com 3 quartos ou mais`, href: link({ busca: "1", quartos: "3" }), foto: fotoDe(familia.itens, 1) } : null,
    planta.total || arte.planta ? { k: "planta", t: "Imóveis na planta?", s: `${planta.total} ${planta.total === 1 ? "imóvel" : "imóveis"} na planta`, href: link({ busca: "1", planta: "1" }), foto: fotoDe(planta.itens), opcoes: plantaOpc.length > 1 ? plantaOpc : [] } : null,
    mar.total || arte.mar ? { k: "mar", t: "Vista para o mar?", s: `${mar.total} ${mar.total === 1 ? "imóvel" : "imóveis"} com vista para o mar`, href: link({ busca: "1", vista: "mar" }), foto: fotoDe(mar.itens) } : null,
    alto.total + superAlto.total || arte.alto ? { k: "alto", t: "Alto padrão?", s: `${alto.total + superAlto.total} a partir de ${moeda(PADROES.alto.de)}`, href: link({ busca: "1", padrao: alto.total ? "alto" : "super" }), foto: fotoDe(altoItens), opcoes: altoOpc } : null,
    aluguel.length ? { t: "Para alugar", s: `${aluguel.length} ${aluguel.length === 1 ? "imóvel" : "imóveis"} disponíveis`, href: link({ busca: "1", finalidade: "aluguel" }), foto: fotoDe(aluguel) } : null,
    regioes[0] ? { t: regioes[0].bairro, s: `${regioes[0].total} ${regioes[0].total === 1 ? "imóvel" : "imóveis"} no bairro`, href: link({ busca: "1", bairro: regioes[0].bairro }), foto: fotoDe(F.catalogo(org.id, F.filtrosDe({ bairro: regioes[0].bairro })).itens, 2) } : null,
    { t: "Todos os imóveis", s: `${r.total} disponíveis`, href: link({ busca: "1" }), foto: fotoDe(todos.itens, 3) },
  ].filter(Boolean).slice(0, 4);

  const porCidade = new Map();
  for (const b of regioes) { const k = b.cidade || "Outras"; if (!porCidade.has(k)) porCidade.set(k, []); porCidade.get(k).push(b); }

  const msg = (t) => `Olá! Vim pelo site da ${org.name} e ${t}`;
  const corpo = `
<section class="capa" aria-label="Busque seu imóvel">
  ${capaImovel ? imgFoto(capaImovel.fotos[0], { alt: altDaFoto(capaImovel), sizes: "100vw", lazy: false }) : ""}
  <div class="wrap">
    <h1>${esc(cfg.frase || "Encontre o imóvel perfeito dos seus sonhos")}</h1>
    <p class="sub2">Invista em imóveis com confiança, segurança e a orientação da nossa equipe de corretores especializada</p>
    <div class="busca-desk" id="buscar">${formBusca(ctx, f, todos.cidades, bairros, "c", todos.tipos)}<div class="linha-cod">${formCodigo(ctx)}</div></div>
    <button class="abrir-busca" type="button" data-abre-busca>${IC.lupa}<span>Tipo, cidade, bairro…</span><i>Encontrar imóvel</i></button>
  </div>
</section>
<main class="wrap">
  ${atalhos.length ? `<div class="atalhos">${atalhos.map(a => {
    const card = a.k && arte[a.k]
      ? `<a class="atalho com-arte" href="${esc(a.href)}"><img src="${esc(arte[a.k])}" alt="${esc(a.t)} nós temos a solução." loading="lazy" decoding="async"></a>`
      : `<a class="atalho" href="${esc(a.href)}">${a.foto ? imgFoto(a.foto, { alt: a.t, sizes: "(max-width: 760px) 50vw, 300px" }) : ""}<div><b>${esc(a.t)}</b><span>nós temos a solução.</span></div></a>`;
    return a.opcoes?.length ? `<div class="atalho-box">${card}<div class="opcoes">${a.opcoes.map(o => `<a href="${esc(o.href)}">${esc(o.t)} <span>${o.n}</span></a>`).join("")}</div></div>` : card;
  }).join("")}</div>` : ""}
  ${venda.length ? `<section class="secao">${secaoTopo("Selecionados", "Destaques de venda", link({ busca: "1", finalidade: "venda" }))}${carrossel(venda.slice(0, 10), i => cartao(ctx, i))}</section>` : ""}
  ${lanc.length ? `<section class="secao">${secaoTopo("Na planta", "Lançamentos", link({ lancamentos: "1" }))}${carrossel(lanc.slice(0, 10), i => cartao(ctx, i))}</section>` : ""}
  <section class="servicos" aria-label="Serviços">
    <h2 class="serif">A gente cuida do caminho até as chaves</h2>
    <p>Do primeiro contato à assinatura: procura, financiamento e anúncio do seu imóvel, com quem conhece a região.</p>
    <div class="serv-grade">
      <a class="serv" data-contato data-nome="Encomenda" href="${esc(zap(ctx, msg("quero encomendar um imóvel. Procuro: ")))}" target="_blank" rel="noopener"><span class="ic">${IC.busca2}</span><b>Imóvel sob encomenda</b><span>Descreva o imóvel que você procura e nós avisamos quando encontrarmos.</span><i>Encomendar ${ICO.seta}</i></a>
      <a class="serv" data-contato data-nome="Financiamento" href="${esc(zap(ctx, msg("quero simular um financiamento.")))}" target="_blank" rel="noopener"><span class="ic">${IC.cifra}</span><b>Financiamento</b><span>As melhores ofertas de crédito para você financiar o seu imóvel.</span><i>Fazer uma simulação ${ICO.seta}</i></a>
      <a class="serv" data-contato data-nome="Anunciar" href="${esc(zap(ctx, msg("quero anunciar meu imóvel.")))}" target="_blank" rel="noopener"><span class="ic">${IC.chave}</span><b>Cadastre seu imóvel</b><span>Anuncie com a gente: encontramos o melhor negócio para você.</span><i>Cadastrar ${ICO.seta}</i></a>
    </div>
  </section>
  ${todos.itens.length ? `<section class="secao">${secaoTopo("Novidades", "Imóveis recentes", link({ busca: "1" }))}<div class="grade">${todos.itens.slice(0, 8).map(i => cartao(ctx, i)).join("")}</div></section>` : ""}
  ${aluguel.length ? `<section class="secao">${secaoTopo("Locação", "Para alugar", link({ busca: "1", finalidade: "aluguel" }))}${carrossel(aluguel.slice(0, 10), i => cartao(ctx, i))}</section>` : ""}
  ${conteudo.sobre ? `<section class="secao">${secaoTopo("Quem somos", "Sobre nós", null, "sobre")}
    <div class="sobre"><div class="texto">${esc(conteudo.sobre)}</div>
      <div class="numeros"><div><b class="serif">${r.total}</b><span>${r.total === 1 ? "imóvel disponível" : "imóveis disponíveis"}</span></div>
        ${r.bairros ? `<div><b class="serif">${r.bairros}</b><span>${r.bairros === 1 ? "bairro" : "bairros"} com imóveis</span></div>` : ""}
        ${r.venda_desde ? `<div><b class="serif" style="font-size:clamp(20px,2.2vw,26px)">${moeda(r.venda_desde)}</b><span>para comprar, a partir de</span></div>` : ""}
        ${r.aluguel_desde ? `<div><b class="serif" style="font-size:clamp(20px,2.2vw,26px)">${moeda(r.aluguel_desde)}</b><span>para alugar, a partir de (mês)</span></div>` : ""}</div></div></section>` : ""}
  ${conteudo.depoimentos.length ? `<section class="secao">${secaoTopo("Depoimentos", "O que falam de nós")}${carrossel(conteudo.depoimentos,
    d => `<figure class="depo">${IC.aspas}<p>${esc(d.texto)}</p><b>${esc(d.nome)}</b></figure>`, "depos")}</section>` : ""}
  ${conteudo.equipe.length ? `<section class="secao">${secaoTopo("Nosso time", "Nossa equipe", null, conteudo.sobre ? "equipe" : "sobre")}${carrossel(conteudo.equipe,
    p => `<div class="pessoa"><div class="rosto">${p.foto ? `<img src="${esc(abs(base, p.foto))}" alt="${esc(p.nome)}" loading="lazy">` : esc(String(p.nome).trim()[0] || "?")}</div>
      <b>${esc(p.nome)}</b><span>${esc(p.cargo)}</span>
      <a class="btn btn-linha" style="margin-top:10px;min-height:44px" data-contato data-nome="${esc(p.nome)}" href="${esc(zap(ctx, msg(`gostaria de falar com ${String(p.nome).split(" ")[0]}.`)))}" target="_blank" rel="noopener">${ICO.wpp}Conversar</a></div>`)}</section>` : ""}
  ${porCidade.size ? `<section class="secao">${secaoTopo("Onde estamos", "Imóveis por região")}
    <div class="regioes">${[...porCidade.entries()].map(([cid, lista]) => `<div class="regiao"><b>${esc(cid)}</b>${lista.slice(0, 8).map(b =>
      `<a href="${esc(link({ busca: "1", bairro: b.bairro }))}">${esc(b.bairro)}<span>${b.total}</span></a>`).join("")}</div>`).join("")}</div></section>` : ""}
</main>`;
  const folhaBusca = `<dialog class="folha-busca" aria-label="Buscar imóveis"><div class="cab"><b>Buscar imóveis</b><button class="fechar" type="button" data-fecha-busca aria-label="Fechar">${ICO.fechar}</button></div>
    ${formBusca(ctx, f, todos.cidades, bairros, "f", todos.tipos)}<div class="linha-cod" style="padding:0 16px calc(18px + env(safe-area-inset-bottom))">${formCodigo(ctx)}</div></dialog>`;
  return moldura(ctx, {
    titulo: cfg.seo_titulo || `${org.name} — Imóveis à venda e para alugar`,
    descricao: cfg.seo_descricao || `${r.total} imóveis à venda e para alugar. Fale com a ${org.name} pelo WhatsApp.`,
    url: base + inicio(ctx), corpo, conteudo, dados: ctx.demo ? null : dadosDaImobiliaria(ctx), extraFim: folhaBusca, tipos: todos.tipos,
    imagem: capaImovel ? abs(base, capaImovel.fotos[0]) : (ctx.marca.logo ? abs(base, ctx.marca.logo) : null),
  });
}

function paginaLista(ctx, query, f, conteudo, bairros) {
  const F = fonte(ctx);
  const { org, cfg, base } = ctx;
  const c = F.catalogo(org.id, f);
  // A busca atual, para a paginação e para o "Ordenar" (o que não for trocado continua).
  const params = (troca = {}) => {
    const s = new URLSearchParams();
    for (const k of ["finalidade", "tipo", "cidade", "bairro", "estagio", "vista", "padrao", "ordem"]) if (f[k]) s.set(k, f[k]);
    if (f.quartos) s.set("quartos", f.quartos); if (f.ate) s.set("ate", f.ate); if (f.codigo) s.set("codigo", f.codigo);
    if (f.lancamentos) s.set("lancamentos", "1"); if (f.planta) s.set("planta", "1"); if (f.favoritos) s.set("favoritos", f.ids.join(","));
    s.set("busca", "1");
    for (const [k, v] of Object.entries(troca)) { if (v) s.set(k, v); else s.delete(k); }
    if (ctx.previa) s.set("previa", ctx.previa);
    return s;
  };
  const pagina = (p) => inicio(ctx) + "?" + params({ p: p > 1 ? p : "" }).toString();
  const titulo = f.favoritos ? "Meus favoritos" : f.codigo ? `Código ${f.codigo}` : f.lancamentos ? "Lançamentos"
    : f.padrao ? PADROES[f.padrao].t : f.estagio ? `Na planta · ${ESTAGIOS_SITE[f.estagio]}` : f.planta ? "Imóveis na planta"
    : f.vista ? "Vista para o mar" : f.bairro ? `Imóveis em ${f.bairro}` : f.tipo && TIPOS_SITE[f.tipo] ? TIPOS_SITE[f.tipo]
    : f.finalidade === "aluguel" ? "Imóveis para alugar" : f.finalidade === "venda" ? "Imóveis à venda" : "Imóveis";
  // O "Ordenar" é um formulário à parte que repete a busca atual nos campos escondidos.
  const ocultos = [...params({ ordem: "" }).entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  const barra = c.itens.length ? `<div class="lista-barra"><form method="get" action="${esc(inicio(ctx))}">${ocultos}
      <label class="sr" for="ordem">Ordenar</label><select id="ordem" name="ordem" data-auto-envia aria-label="Ordenar">
        <option value=""${!f.ordem ? " selected" : ""}>Mais recentes</option><option value="menor"${f.ordem === "menor" ? " selected" : ""}>Menor preço</option><option value="maior"${f.ordem === "maior" ? " selected" : ""}>Maior preço</option></select>
      <noscript><button class="btn btn-claro" type="submit">Ordenar</button></noscript></form>
    <div class="vista-btn" role="group" aria-label="Ver em"><button type="button" data-vista-btn="grade" aria-pressed="true" aria-label="Ver em grade">${IC.grade}</button><button type="button" data-vista-btn="lista" aria-pressed="false" aria-label="Ver em lista">${IC.linhas}</button></div></div>` : "";
  const corpo = `<div class="wrap lista-capa" id="buscar">${formBusca(ctx, f, c.cidades, bairros, "l", c.tipos)}</div>
<main class="wrap">
  <div class="lista-topo"><div><h1 class="serif">${esc(titulo)}</h1><span>${c.total} ${c.total === 1 ? "imóvel encontrado" : "imóveis encontrados"}</span></div>${barra}</div>
  ${c.itens.length ? `<div class="grade" data-vista>${c.itens.map(i => cartao(ctx, i)).join("")}</div>`
    : f.favoritos ? `<div class="vazio"><h2 class="serif" style="margin-top:0">Nenhum favorito ainda</h2><p>Toque no coração de um imóvel para guardá-lo aqui. Os favoritos ficam neste aparelho.</p></div>`
    : `<div class="vazio"><h2 class="serif" style="margin-top:0">Nada com esses filtros agora</h2><p>Muitas vezes o imóvel certo ainda não foi anunciado. Conta pra gente o que você procura.</p>
       <a class="btn btn-zap" data-contato href="${esc(zap(ctx, `Olá! Vim pelo site da ${org.name} e não encontrei o que procuro. Pode me ajudar?`))}" target="_blank" rel="noopener">${ICO.wpp}Falar no WhatsApp</a></div>`}
  ${c.paginas > 1 ? `<nav class="paginas">${f.p > 1 ? `<a class="btn btn-claro" href="${esc(pagina(f.p - 1))}">Anterior</a>` : ""}<span class="btn btn-claro" aria-current="page">${f.p} de ${c.paginas}</span>${f.p < c.paginas ? `<a class="btn btn-claro" href="${esc(pagina(f.p + 1))}">Próxima</a>` : ""}</nav>` : ""}
</main>`;
  return moldura(ctx, {
    titulo: `${titulo} — ${org.name}`, descricao: `${c.total} imóveis. Fale com a ${org.name} pelo WhatsApp.`,
    url: base + inicio(ctx), corpo, conteudo, indexar: false, topoClaro: true, tipos: c.tipos,
  });
}

/* A política de privacidade é o texto que a imobiliária escreveu em Conteúdo
   do site; "{imobiliaria}" vira o nome dela. Sem texto, o link nem aparece. */
function paginaPrivacidade(ctx, conteudo, tipos) {
  const { org, base } = ctx;
  const texto = conteudo.privacidade.replace(/\{imobiliaria\}/g, org.name);
  const corpo = `<main class="wrap imovel-pg"><a class="volta" href="${esc(comPrevia(ctx, inicio(ctx)))}">${ICO.voltar}Início</a>
    <h1 class="serif" style="font-size:clamp(30px,3.6vw,44px);margin:6px 0 18px">Política de privacidade</h1>
    <div class="texto-pagina">${esc(texto)}</div></main>`;
  return moldura(ctx, { titulo: `Política de privacidade — ${org.name}`, descricao: `Como a ${org.name} trata os seus dados.`,
    url: base + inicio(ctx) + "?pagina=privacidade", corpo, conteudo, topoClaro: true, tipos });
}

export function paginaImovel(ctx, i) {
  const F = fonte(ctx);
  const { org, cfg, base } = ctx;
  const conteudo = F.conteudoPublico(org.id);
  const url = base + hrefImovel(ctx, i);
  const sobre = `"${i.titulo}" (cód. ${i.codigo})`;
  const contato = zap(ctx, `Olá! Tenho interesse no imóvel ${sobre} que vi no site: ${url}`);
  const specs = caracteristicas(i, false).map(([ic, v, r]) => `<div>${ICO[ic]}<span><b>${esc(v)}</b><span>${esc(r || "área")}</span></span></div>`).join("");
  const custos = [i.valor_aluguel ? `Aluguel: <b>${moeda(i.valor_aluguel)}/mês</b>` : "", i.condominio ? `Condomínio: <b>${moeda(i.condominio)}/mês</b>` : "", i.iptu ? `IPTU: <b>${moeda(i.iptu)}/ano</b>` : ""].filter(Boolean);
  const fotos = i.fotos;
  const doCatalogo = F.catalogo(org.id, F.filtrosDe({ finalidade: i.finalidade }));
  const outros = doCatalogo.itens.filter(x => x.id !== i.id).slice(0, 8);
  const mosaico = fotos.slice(0, 5);
  const pedidos = (cls = "") => `<div class="pedidos ${cls}">
      <a class="btn btn-marca" data-contato data-nome="${esc(i.titulo)}" href="${esc(contato)}" target="_blank" rel="noopener">${ICO.wpp}Tenho interesse neste imóvel</a></div>`;
  const corpo = `<main class="wrap imovel-pg">
  <a class="volta" href="${esc(comPrevia(ctx, inicio(ctx)))}">${ICO.voltar}Todos os imóveis</a>
  ${mosaico.length ? `<div class="mosaico${mosaico.length === 1 ? " um" : mosaico.length === 2 ? " dois" : ""}">${mosaico.map((u, n) =>
    `<button type="button" data-foto="${n}" aria-label="Ver a foto ${n + 1} em tela cheia">${imgFoto(u, { alt: altDaFoto(i, n, fotos.length), sizes: n ? "25vw" : "50vw", lazy: n > 0 })}</button>`).join("")}
    ${fotos.length > 1 ? `<button class="todas" type="button" data-foto="0">${IC.fotos}Ver as ${fotos.length} fotos</button>` : ""}</div>
  <div class="galeria-cel carrossel"><div class="trilho">${fotos.map((u, n) => `<button type="button" data-foto="${n}" style="border:0;padding:0;background:#E7E5DF">${imgFoto(u, { alt: altDaFoto(i, n, fotos.length), sizes: "100vw", lazy: n > 0 })}</button>`).join("")}</div>
    ${fotos.length > 1 ? `<span class="cnt" data-cnt>1 / ${fotos.length}</span>` : ""}</div>` : ""}
  <div class="corpo">
    <article>
      <div class="etiq"><span>${i.finalidade === "aluguel" ? "Aluguel" : "Venda"}</span><span>${esc(tipoTexto(i))}</span><span>Cód. ${esc(i.codigo)}</span></div>
      <h1 class="serif">${esc(i.titulo)}</h1>
      ${i.local.linha ? `<div class="onde">${IC.pin}${esc(i.local.linha)}</div>` : ""}
      ${specs ? `<div class="specs">${specs}</div>` : ""}
      ${pedidos("pedidos-cel")}
      ${i.descricao ? `<section class="bloco" style="margin-top:18px"><h2 class="serif">Sobre o imóvel</h2><p class="texto curto" id="desc">${esc(i.descricao)}</p><button class="ler-mais" type="button" data-alvo="desc">Ler a descrição inteira</button></section>` : ""}
      ${pecas.caracteristicasHtml(i, { secao: "bloco" })}
      ${pecas.secaoUnidades(i).replace('class="secao unidades"', 'class="bloco unidades"')}
      ${i.video ? `<section class="bloco"><h2 class="serif">Vídeo</h2><video src="${esc(i.video)}" controls preload="metadata" playsinline></video></section>` : ""}
    </article>
    <aside class="lateral">
      <span class="rot">${i.finalidade === "aluguel" ? "Aluguel" : "Valor de venda"}</span>
      <div class="preco">${precoDe(i)}</div>
      ${custos.length ? `<div class="custos">${custos.map(t => `<span>${t}</span>`).join("")}</div>` : ""}
      ${pedidos()}
      <span class="cod">Código do imóvel: ${esc(i.codigo)}</span>
    </aside>
  </div>
  ${outros.length ? `<section class="secao">${secaoTopo("Você também pode gostar", i.finalidade === "aluguel" ? "Outros para alugar" : "Outros imóveis à venda", comPrevia(ctx, inicio(ctx) + `?busca=1&finalidade=${i.finalidade}`))}${carrossel(outros, x => cartao(ctx, x))}</section>` : ""}
</main>
<div class="barra-cel"><div class="preco"><small>${i.finalidade === "aluguel" ? "Aluguel" : "Valor"}</small>${precoDe(i)}</div>
  <a class="btn btn-marca" data-contato data-nome="${esc(i.titulo)}" href="${esc(contato)}" target="_blank" rel="noopener">${ICO.wpp}Tenho interesse</a></div>`;
  const luz = fotos.length ? `<div class="luz" role="dialog" aria-label="Fotos do imóvel"><div class="cab"><span>${esc(i.titulo)}</span><button class="fechar" type="button" aria-label="Fechar">${ICO.fechar}</button></div>
    ${carrossel(fotos, (u, n) => `<div>${imgFoto(u, { alt: altDaFoto(i, n, fotos.length), sizes: "100vw", lazy: true })}</div>`)}</div>` : "";
  return moldura(ctx, {
    titulo: tituloDoImovel(ctx, i), descricao: resumoDoImovel(i), url, corpo, conteudo, topoClaro: true, extraFim: luz,
    classeBody: "tem-barra", tipos: doCatalogo.tipos, pixelExtra: pixelDoImovel(i), dados: ctx.demo ? null : dadosDoImovel(ctx, i, url),
    imagem: fotos[0] ? abs(base, fotos[0]) : (ctx.marca.logo ? abs(base, ctx.marca.logo) : null),
  });
}
