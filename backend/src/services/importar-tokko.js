/* IMPORTAR O CATÁLOGO DO TOKKO BROKER (01/12/2026, pedido do Ali: a Chiabai
   chegou com o backup do sistema antigo — `NNNN_properties.xml`, do Tokko
   / Univen — e o catálogo precisa estar no CRM e no site deles).

   O que entra: por padrão, só os imóveis DISPONÍVEIS (status 2) e os
   RESERVADOS (3). Com `todos` (02/12/2026, pedido do Ali: "eu quero que entre
   todos"), os indisponíveis (4) e os "em avaliação" (1) também entram, como
   INATIVOS — ficam no catálogo da gestão (fora do site, dos portais e da
   lista do corretor), com a situação do Tokko escrita nas observações. O
   backup também traz contatos — esta importação não lê esse arquivo.

   As regras:
   - Uma vez só: cada imóvel guarda de onde veio (`importado_de = tokko:<id>`).
     Subir o mesmo arquivo de novo pula o que já entrou (não sobrescreve o que
     a equipe já corrigiu aqui).
   - As fotos entram pelo ENDEREÇO do Tokko (a versão `original`, sem marca
     d'água) e o tratamento automático de sempre (`fotos-imovel.js`) baixa,
     limpa e guarda cada uma no nosso armazenamento, aos poucos. Só endereço
     do próprio Tokko é aceito: o arquivo vem de fora, e o servidor não pode
     sair buscando qualquer endereço que alguém escreva nele.
   - Proprietário (nome e telefone), comissão e observações internas entram
     nos campos INTERNOS de sempre — nunca vão ao site, ao portal nem à IA.
   - `publicar_portais` nasce desligado, como em todo cadastro; o site segue a
     regra de sempre (imóvel ativo aparece, se o site estiver ligado).

   Este arquivo não tem dependência nova: o XML do Tokko é regular, e o leitor
   abaixo cobre o que ele usa (elementos, atributos, texto, CDATA). */
import { randomUUID } from "crypto";
import db from "../db.js";

/* ===== Leitor de XML, mínimo ===== */
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodificar = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
  return ENT[e] ?? m;
});
const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATRIB = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
export function lerXml(texto) {
  const raiz = { tag: "#raiz", attrs: {}, filhos: [], texto: "" };
  const pilha = [raiz];
  let m; TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(texto))) {
    const topo = pilha[pilha.length - 1];
    if (m[1] != null) topo.texto += m[1];
    else if (m[2]) { if (pilha.length > 1 && topo.tag === m[2]) pilha.pop(); }
    else if (m[3]) {
      const no = { tag: m[3], attrs: {}, filhos: [], texto: "" };
      let a; ATRIB.lastIndex = 0;
      while ((a = ATRIB.exec(m[4] || ""))) no.attrs[a[1]] = decodificar(a[2] ?? a[3] ?? "");
      topo.filhos.push(no);
      if (!m[5]) pilha.push(no);
    } else if (m[6] != null) topo.texto += decodificar(m[6]);
  }
  return raiz;
}
const filho = (no, tag) => no?.filhos.find(f => f.tag === tag) || null;
const filhos = (no, tag) => no ? no.filhos.filter(f => f.tag === tag) : [];
const em = (no, caminho) => caminho.split("/").reduce((n, t) => filho(n, t), no);
const txt = (no, caminho) => { const n = caminho ? em(no, caminho) : no; if (!n || n.attrs.nil === "true") return ""; return n.texto.trim(); };
const num = (no, caminho) => { const v = Number(txt(no, caminho)); return isFinite(v) && v > 0 ? v : null; };

/* Cada <property> do arquivo, sem ler o arquivo inteiro de uma vez: ler 60 MB
   numa árvore só travaria o servidor (o Node atende a equipe e os webhooks na
   mesma linha). Os blocos que não são disponíveis nem reservados nem chegam a
   ser lidos. */
export function blocosDeImoveis(texto) {
  const lista = [];
  let i = 0;
  for (;;) {
    const a = texto.indexOf("<property>", i);
    if (a < 0) break;
    const b = texto.indexOf("</property>", a);
    if (b < 0) break;
    lista.push(texto.slice(a, b + 11));
    i = b + 11;
  }
  return lista;
}

/* ===== De Tokko para a ficha do CETRO ===== */
const UF = { "Acre": "AC", "Alagoas": "AL", "Amapá": "AP", "Amazonas": "AM", "Bahia": "BA", "Ceará": "CE", "Distrito Federal": "DF",
  "Espírito Santo": "ES", "Goiás": "GO", "Maranhão": "MA", "Mato Grosso": "MT", "Mato Grosso do Sul": "MS", "Minas Gerais": "MG",
  "Pará": "PA", "Paraíba": "PB", "Paraná": "PR", "Pernambuco": "PE", "Piauí": "PI", "Rio de Janeiro": "RJ", "Rio Grande do Norte": "RN",
  "Rio Grande do Sul": "RS", "Rondônia": "RO", "Roraima": "RR", "Santa Catarina": "SC", "São Paulo": "SP", "Sergipe": "SE", "Tocantins": "TO" };

// O `type > name` do Tokko (em inglês, como vem no backup).
const CATEGORIA = { "Apartment": "apartamento", "Terrace": "cobertura", "Studio or Kitchenette": "studio", "Garden Apartment": "apartamento",
  "Penthouse": "cobertura", "Duplex": "apartamento", "Flat": "apartamento", "Loft": "apartamento",
  "House": "casa", "Condo": "casa_condominio", "Country House": "rural", "Farm": "rural", "Ranch": "rural",
  "Land": "terreno", "Bussiness Premises": "loja", "Business Premises": "loja", "Office": "sala",
  "Warehouse": "comercial", "Building": "comercial", "Hotel": "comercial", "Garage": "comercial" };
/* Até 09/12/2026 cobertura, studio, casa em condomínio, loja e sala não
   existiam e entravam como apartamento/casa/comercial. Subir o backup de novo
   corrige o tipo desses — só quando o imóvel ainda está com o tipo antigo
   (o que alguém trocou na mão não é tocado). */
const CATEGORIA_ANTES = { "Terrace": "apartamento", "Studio or Kitchenette": "apartamento", "Penthouse": "apartamento",
  "Condo": "casa", "Bussiness Premises": "comercial", "Business Premises": "comercial", "Office": "comercial" };

// As características do Tokko que têm par exato na ficha. As outras ficam de fora.
const CARACTERISTICA = {
  "Pool": "piscina", "Heated Pool": "piscina", "Kids pool": "piscina", "Gym": "academia", "Party room": "salao_festas",
  "Gourmet room": "espaco_gourmet", "Communal BBQ Area": "churrasqueira", "Playground": "playground", "Play Room": "brinquedoteca",
  "Sports court": "quadra", "Sauna": "sauna", "24 Hour Security": "seguranca_24h", "CCTV": "cameras", "Alarm": "alarme",
  "Electric gate": "portao_eletronico", "Individual water meter": "medidor_agua", "Service Lift": "elevador", "Elevator": "elevador",
  "Balcony": "varanda", "Barbecue balcony": "varanda_gourmet", "Laundry": "area_servico", "Porcelain tile flooring": "porcelanato",
  "Seaview": "vista_mar", "Unobstructed view": "vista_livre", "Bicycle parking": "bicicletario", "Water": "agua", "Sewage": "esgoto",
  "Air conditioning": "ar_condicionado", "Garden": "jardim", "Backyard": "quintal", "Closet": "closet", "Office": "escritorio",
  "Pantry": "despensa", "Intercom": "interfone", "Gated community": "condominio_fechado", "Generator": "gerador",
  "Coworking": "coworking", "Pet area": "espaco_pet", "Green area": "area_verde",
};

const fotoDoTokko = (u) => { try { const h = new URL(u); return h.protocol === "https:" && /(^|\.)tokkobroker\.com$/i.test(h.hostname); } catch { return false; } };
const semAcento = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/* Um <property> já lido vira o objeto do cadastro. Devolve null quando o
   imóvel não entra (situação, ou sem preço nenhum). */
const SITUACAO_TOKKO = { "1": "em avaliação", "4": "indisponível" };
export function converterImovel(no, { todos = false } = {}) {
  const status = txt(no, "status");
  if (status !== "2" && status !== "3" && !(todos && SITUACAO_TOKKO[status])) return null;
  const id = txt(no, "id");
  if (!id) return null;
  const ops = filhos(em(no, "operations"), "operation").map(o => ({
    tipo: txt(o, "operation_type"), id: txt(o, "operation_id"),
    preco: Number(txt(filho(em(o, "prices"), "price"), "price") || 0) || null,
    moeda: txt(filho(em(o, "prices"), "price"), "currency") || "BRL",
  }));
  const venda = ops.find(o => o.id === "1" || o.tipo === "Sale");
  const aluguel = ops.find(o => o.id === "2" || o.tipo === "Rent");
  const finalidade = venda ? "venda" : aluguel ? "aluguel" : "venda";
  const valor = venda ? venda.preco : aluguel ? aluguel.preco : null;
  const moeda = (venda || aluguel)?.moeda === "USD" ? "USD" : "BRL";

  const tipoTokko = txt(no, "type/name");
  const categoria = CATEGORIA[tipoTokko] || "apartamento";
  const categoria_antes = CATEGORIA_ANTES[tipoTokko] || null;
  const local = txt(no, "location/full_location").split("|").map(s => s.trim());
  const [, estado = "", cidade = "", ...resto] = local;
  const bairro = resto.join(" - ") || txt(no, "location/name");

  const caracteristicas = new Set();
  for (const t of filhos(em(no, "tags"), "tag")) { const k = CARACTERISTICA[txt(t, "name")]; if (k) caracteristicas.add(k); }
  const detalhes = {};
  for (const t of filhos(em(no, "tags"), "tag")) {
    const n = txt(t, "name");
    if (n === "Morning sun") detalhes.sol = detalhes.sol === "tarde" ? "ambos" : "manha";
    if (n === "Afternoon sun") detalhes.sol = detalhes.sol === "manha" ? "ambos" : "tarde";
  }

  const fotos = filhos(em(no, "photos"), "photo")
    .map(f => ({ url: txt(f, "original") || txt(f, "image"), capa: txt(f, "is_front_cover") === "true",
      planta: txt(f, "is_blueprint") === "true", ordem: Number(txt(f, "order") || 0), legenda: txt(f, "description") }))
    .filter(f => fotoDoTokko(f.url))
    // A capa primeiro, depois a ordem do Tokko; planta no fim, como no resto do CRM.
    .sort((a, b) => (b.capa - a.capa) || (a.planta - b.planta) || (a.ordem - b.ordem))
    .slice(0, 60)
    .map((f, i) => ({ url: f.url, planta: f.planta, ordem: i,
      // "Foto 24" não é legenda de ninguém: o Tokko escreve isso quando ninguém escreveu nada.
      legenda: /^foto\s*\d*$/i.test(f.legenda) ? null : f.legenda.slice(0, 120) || null }));

  const video = filhos(em(no, "videos"), "video").map(v => txt(v, "url") || txt(v, "player_url")).find(u => /^https:\/\//i.test(u)) || null;
  const dono = filho(em(no, "internal_data/property_owners"), "property_owner");
  const telDono = dono ? (txt(dono, "cellphone") || txt(dono, "phone")).replace(/[^\d+]/g, "").slice(0, 16) : "";
  const comissao = Number(String(txt(no, "internal_data/commission")).replace("%", "").replace(",", "."));
  const iptuTipo = txt(no, "iptu_type");
  const empreendimento = filhos(em(no, "custom_tags"), "custom_tag").find(t => txt(t, "group_name") === "Empreendimento");
  const obs = [
    `Importado do Tokko (código ${txt(no, "reference_code") || id}).`,
    SITUACAO_TOKKO[status] ? `Situação no Tokko: ${SITUACAO_TOKKO[status]}.` : "",
    empreendimento ? `Empreendimento: ${txt(empreendimento, "name")}.` : "",
    txt(no, "internal_data/internal_comments") ? `Observação do sistema antigo: ${txt(no, "internal_data/internal_comments")}` : "",
  ].filter(Boolean).join("\n");
  const descricao = txt(no, "description");
  const titulo = (txt(no, "publication_title") || `${tipoTokko} em ${bairro || cidade}`).slice(0, 150);
  const area = num(no, "livable_area") || num(no, "roofed_surface") || num(no, "private_area");

  return {
    tokko_id: id,
    status: status === "3" ? "reservado" : status === "2" ? "ativo" : "inativo",
    categoria, categoria_antes, finalidade, titulo, moeda,
    valor, valor_aluguel: venda && aluguel ? aluguel.preco : null,
    quartos: num(no, "suite_amount"), suites: num(no, "total_suites"), banheiros: num(no, "bathroom_amount"),
    lavabos: num(no, "toilet_amount"), vagas: num(no, "parking_lot_amount"),
    area_util: area, area_total: num(no, "total_surface"),
    metragem: categoria === "terreno" ? (num(no, "surface") || num(no, "total_surface") || area) : null,
    andar: Number(txt(no, "floor")) || null,
    cidade: cidade || null, bairro: bairro || null, uf: UF[estado] || null,
    endereco: txt(no, "real_address") || txt(no, "address") || null,
    cep: /^\d{8}$/.test(txt(no, "zip_code").replace(/\D/g, "")) ? txt(no, "zip_code").replace(/\D/g, "") : null,
    latitude: Number(txt(no, "geo_lat")) || null, longitude: Number(txt(no, "geo_long")) || null,
    condominio: num(no, "expenses"), iptu: num(no, "iptu"), iptu_periodo: iptuTipo === "Monthly" ? "mensal" : "anual",
    descricao: descricao ? (descricao.length > 3000 ? descricao.slice(0, 2997) + "…" : descricao) : null,
    referencia: (txt(no, "reference_code") || "").slice(0, 30) || null,
    comissao_pct: comissao > 0 && comissao <= 100 ? comissao : null,
    proprietario: dono ? txt(dono, "name").slice(0, 120) || null : null,
    proprietario_tel: telDono || null,
    captador_nome: txt(no, "producer/name") || null,
    video_url: video,
    caracteristicas: [...caracteristicas], detalhes,
    observacoes: obs, fotos,
  };
}

/* Lê o arquivo inteiro, em partes, cedendo a vez ao servidor entre uma parte
   e outra. Devolve os imóveis convertidos e o que ficou de fora. */
export async function lerBackup(texto, { todos = false } = {}) {
  const blocos = blocosDeImoveis(texto);
  const imoveis = [], fora = { indisponivel: 0, em_avaliacao: 0, sem_cidade: 0 };
  for (let i = 0; i < blocos.length; i++) {
    const bloco = blocos[i];
    if (i % 25 === 0) await new Promise(r => setImmediate(r));
    // Status é filho direto: o de dentro do empreendimento é "construction_status".
    const st = (bloco.match(/<status>(\d)<\/status>/) || [])[1];
    if (!todos && st === "4") { fora.indisponivel++; continue; }
    if (!todos && st === "1") { fora.em_avaliacao++; continue; }
    const no = filho(lerXml(bloco), "property");
    const p = no && converterImovel(no, { todos });
    if (!p) { fora.indisponivel++; continue; }
    if (!p.cidade) { fora.sem_cidade++; continue; }
    imoveis.push(p);
  }
  return { total: blocos.length, imoveis, fora };
}

/* O corretor do Tokko vira o captador daqui quando o nome bate com alguém da
   equipe (sem olhar maiúscula nem acento). Sem par, o nome fica guardado como
   texto — o histórico de quem captou não se perde. */
function captadoresDaConta(orgId) {
  const mapa = new Map();
  // Duas contas com o mesmo nome: não escolhe uma ao acaso (ligava na última, 16/12/2026).
  for (const u of db.prepare("SELECT id,name FROM users WHERE org_id=? AND status='ativo' AND COALESCE(master,0)=0").all(orgId)) {
    const k = semAcento(u.name); mapa.set(k, mapa.has(k) ? null : u);
  }
  return mapa;
}

export function previa(orgId, lidos) {
  const ja = new Set(db.prepare("SELECT importado_de FROM produtos WHERE org_id=? AND importado_de LIKE 'tokko:%'").all(orgId).map(r => r.importado_de));
  const equipe = captadoresDaConta(orgId);
  const novos = lidos.imoveis.filter(p => !ja.has("tokko:" + p.tokko_id));
  const cont = (f) => { const c = {}; for (const p of novos) { const k = f(p) || "—"; c[k] = (c[k] || 0) + 1; } return Object.entries(c).sort((a, b) => b[1] - a[1]); };
  const captadores = cont(p => p.captador_nome).map(([nome, n]) => ({ nome, imoveis: n, na_equipe: equipe.get(semAcento(nome))?.name || null }));
  return {
    no_arquivo: lidos.total,
    entram: novos.length,
    disponiveis: novos.filter(p => p.status === "ativo").length,
    reservados: novos.filter(p => p.status === "reservado").length,
    inativos: novos.filter(p => p.status === "inativo").length,
    ja_importados: lidos.imoveis.length - novos.length,
    reclassificar: paraReclassificar(orgId, lidos).length,
    fora: lidos.fora,
    fotos: novos.reduce((s, p) => s + p.fotos.length, 0),
    sem_foto: novos.filter(p => !p.fotos.length).length,
    por_tipo: cont(p => p.categoria), por_cidade: cont(p => p.cidade).slice(0, 12),
    captadores,
    exemplos: novos.slice(0, 6).map(p => ({ titulo: p.titulo, cidade: p.cidade, bairro: p.bairro, valor: p.valor, finalidade: p.finalidade, fotos: p.fotos.length })),
  };
}

// Os já importados que ainda estão com o tipo antigo e ganham o tipo novo.
function paraReclassificar(orgId, lidos) {
  const atual = new Map(db.prepare("SELECT id, importado_de, categoria FROM produtos WHERE org_id=? AND importado_de LIKE 'tokko:%'").all(orgId)
    .map(r => [r.importado_de, r]));
  return lidos.imoveis.map(p => ({ p, r: atual.get("tokko:" + p.tokko_id) }))
    .filter(({ p, r }) => r && p.categoria_antes && r.categoria === p.categoria_antes && p.categoria !== r.categoria)
    .map(({ p, r }) => ({ id: r.id, categoria: p.categoria }));
}

export function importar(orgId, user, lidos) {
  const ja = new Set(db.prepare("SELECT importado_de FROM produtos WHERE org_id=? AND importado_de LIKE 'tokko:%'").all(orgId).map(r => r.importado_de));
  const reclassificar = paraReclassificar(orgId, lidos);
  const equipe = captadoresDaConta(orgId);
  const comissaoCorretor = db.prepare("SELECT comissao_corretor_pct c FROM orgs WHERE id=?").get(orgId)?.c ?? null;
  const insProd = db.prepare(`INSERT INTO produtos (id,org_id,tipo,finalidade,titulo,formato,quartos,banheiros,valor,metragem,cidade,bairro,endereco,
    morar_bem,comissao_pct,captador_id,captador_nome,observacoes,status,created_by,created_at,
    publicar_portais,descricao,uf,cep,latitude,longitude,vagas,suites,area_util,condominio,iptu,exibir_endereco,atualizado_em,
    categoria,moeda,proprietario,pagamentos,garantias,caracteristicas,detalhes,referencia,andar,lavabos,area_total,iptu_periodo,
    video_url,proprietario_tel,comissao_corretor_pct,valor_aluguel,importado_de)
    VALUES (@id,@org_id,@tipo,@finalidade,@titulo,@formato,@quartos,@banheiros,@valor,@metragem,@cidade,@bairro,@endereco,
    0,@comissao_pct,@captador_id,@captador_nome,@observacoes,@status,@created_by,@created_at,
    0,@descricao,@uf,@cep,@latitude,@longitude,@vagas,@suites,@area_util,@condominio,@iptu,'bairro',@created_at,
    @categoria,@moeda,@proprietario,'[]','[]',@caracteristicas,@detalhes,@referencia,@andar,@lavabos,@area_total,@iptu_periodo,
    @video_url,@proprietario_tel,@comissao_corretor_pct,@valor_aluguel,@importado_de)`);
  const insFoto = db.prepare(`INSERT INTO produto_midias (id,produto_id,tipo,url,chave,ordem,created_at,legenda,planta)
    VALUES (?,?,'foto',?,NULL,?,?,?,?)`);
  let criados = 0, fotos = 0;
  const agora = Date.now();
  db.transaction(() => {
    for (const p of lidos.imoveis) {
      if (ja.has("tokko:" + p.tokko_id)) continue;
      const cap = p.captador_nome ? equipe.get(semAcento(p.captador_nome)) : null;
      const id = "p_" + randomUUID();
      const terreno = p.categoria === "terreno";
      insProd.run({
        id, org_id: orgId, tipo: terreno ? "terreno" : "casa", finalidade: p.finalidade, titulo: p.titulo,
        formato: terreno ? null : "solta", quartos: p.quartos, banheiros: p.banheiros, valor: p.valor, metragem: p.metragem,
        cidade: p.cidade, bairro: p.bairro, endereco: p.endereco, comissao_pct: p.comissao_pct,
        captador_id: cap?.id || null, captador_nome: cap?.name || p.captador_nome, observacoes: p.observacoes,
        status: p.status, created_by: user.id, created_at: agora + criados,
        descricao: p.descricao, uf: p.uf, cep: p.cep, latitude: p.latitude, longitude: p.longitude, vagas: p.vagas,
        suites: p.suites, area_util: p.area_util, condominio: p.condominio, iptu: p.iptu,
        categoria: p.categoria, moeda: p.moeda, proprietario: p.proprietario,
        caracteristicas: JSON.stringify(p.caracteristicas), detalhes: JSON.stringify(p.detalhes),
        referencia: p.referencia, andar: p.andar, lavabos: p.lavabos, area_total: p.area_total, iptu_periodo: p.iptu_periodo,
        video_url: p.video_url, proprietario_tel: p.proprietario_tel, comissao_corretor_pct: comissaoCorretor,
        valor_aluguel: p.valor_aluguel, importado_de: "tokko:" + p.tokko_id,
      });
      for (const f of p.fotos) { insFoto.run("m_" + randomUUID(), id, f.url, f.ordem, agora + criados, f.legenda, f.planta ? 1 : null); fotos++; }
      criados++;
    }
    const upd = db.prepare("UPDATE produtos SET categoria=?, atualizado_em=? WHERE id=? AND org_id=?");
    for (const x of reclassificar) upd.run(x.categoria, agora, x.id, orgId);
  })();
  ligarCaptadores(orgId);
  return { criados, fotos, ja_importados: lidos.imoveis.length - criados, reclassificados: reclassificar.length };
}

/* LIGAR O CAPTADOR À CONTA DELE (09/12/2026, pedido do Ali: o corretor que
   captou um imóvel importado não conseguia editar). Na importação o imóvel
   só ficava ligado a quem tinha o nome IDÊNTICO ao do Tokko; o resto ficou só
   com o nome escrito, sem conta — e sem conta, ninguém é "o captador".
   Aqui: o nome inteiro igual (sem acento/maiúscula) ou, se não, o mesmo
   primeiro e último nome — e só quando UMA pessoa da equipe bate. Na dúvida,
   não liga: a gestão escolhe em "Ligar captadores". */
const chaveCurta = (n) => { const p = semAcento(n).split(" ").filter(Boolean); return p.length >= 2 ? `${p[0]} ${p[p.length - 1]}` : null; };
/* Captador ligado a uma conta que não está mais ativa (removida, recusada,
   apagada, ou conta refeita): o imóvel ficava preso a ela e ninguém além da
   gestão editava. Passa para a conta ativa da mesma pessoa nesta imobiliária
   (mesmo e-mail); sem ela, solta o imóvel com o nome escrito, para as
   tentativas por nome abaixo e o "Ligar captadores" acharem. */
function soltarCaptadoresInativos(orgId) {
  const presos = db.prepare(`SELECT DISTINCT p.captador_id id FROM produtos p
    LEFT JOIN users u ON u.id = p.captador_id AND u.org_id = p.org_id
    WHERE p.org_id=? AND p.captador_id IS NOT NULL AND (u.id IS NULL OR u.status <> 'ativo' OR COALESCE(u.master,0)=1)`).all(orgId);
  for (const { id } of presos) {
    const velho = db.prepare("SELECT name, email FROM users WHERE id=?").get(id);
    const novo = velho?.email ? db.prepare("SELECT id, name FROM users WHERE org_id=? AND status='ativo' AND COALESCE(master,0)=0 AND lower(email)=lower(?)").get(orgId, velho.email) : null;
    if (novo) db.prepare("UPDATE produtos SET captador_id=?, captador_nome=? WHERE org_id=? AND captador_id=?").run(novo.id, novo.name, orgId, id);
    else db.prepare("UPDATE produtos SET captador_id=NULL, captador_nome=COALESCE(NULLIF(captador_nome,''), ?) WHERE org_id=? AND captador_id=?").run(velho?.name || null, orgId, id);
  }
}
export function ligarCaptadores(orgId) {
  soltarCaptadoresInativos(orgId);
  const equipe = db.prepare("SELECT id, name FROM users WHERE org_id=? AND status='ativo' AND COALESCE(master,0)=0").all(orgId);
  const porInteiro = new Map(), porCurto = new Map();
  for (const u of equipe) {
    const k = semAcento(u.name); porInteiro.set(k, porInteiro.has(k) ? null : u);
    const c = chaveCurta(u.name); if (c) porCurto.set(c, porCurto.has(c) ? null : u);
  }
  const nomes = db.prepare("SELECT DISTINCT captador_nome n FROM produtos WHERE org_id=? AND captador_id IS NULL AND captador_nome IS NOT NULL AND captador_nome <> ''").all(orgId).map(r => r.n);
  let ligados = 0;
  const upd = db.prepare("UPDATE produtos SET captador_id=? WHERE org_id=? AND captador_id IS NULL AND captador_nome=?");
  const sobra = [];
  for (const nome of nomes) {
    const u = porInteiro.get(semAcento(nome)) || (chaveCurta(nome) && porCurto.get(chaveCurta(nome))) || null;
    if (u) ligados += upd.run(u.id, orgId, nome).changes; else sobra.push(nome);
  }
  /* Terceira tentativa: um nome contido no outro, com o mesmo primeiro nome
     ("Augusto" na equipe e "Augusto Cabral" no Tokko). Só liga quando há UMA
     pessoa possível para o nome e esse nome é o ÚNICO que cairia nessa pessoa:
     dois captadores do arquivo nunca viram a mesma conta por palpite. */
  const palavras = (n) => semAcento(n).split(" ").filter(Boolean);
  const contido = (a, b) => a.every(w => b.includes(w));
  const escolha = new Map();
  for (const nome of sobra) {
    const pn = palavras(nome); if (!pn.length) continue;
    const cand = equipe.filter(u => { const pu = palavras(u.name); return pu.length && pu[0] === pn[0] && (contido(pu, pn) || contido(pn, pu)); });
    if (cand.length === 1) escolha.set(nome, cand[0]);
  }
  const vezes = new Map();
  for (const u of escolha.values()) vezes.set(u.id, (vezes.get(u.id) || 0) + 1);
  for (const [nome, u] of escolha) if (vezes.get(u.id) === 1) ligados += upd.run(u.id, orgId, nome).changes;
  /* Quarta tentativa: só o primeiro nome (16/12/2026, "Augusto Cabral" no
     Tokko e "Augusto Caliari" na equipe, que são a mesma pessoa). Liga só
     quando o primeiro nome é de UMA pessoa da equipe, de UM nome que sobrou
     do arquivo, e essa pessoa ainda não é captadora de imóvel com outro
     nome do arquivo (aí seria outra pessoa com o mesmo primeiro nome). */
  const resto = sobra.filter(n => !(escolha.has(n) && vezes.get(escolha.get(n).id) === 1));
  const primeiro = (n) => palavras(n)[0] || "";
  for (const nome of resto) {
    const fw = primeiro(nome); if (!fw) continue;
    if (new Set(resto.filter(n => primeiro(n) === fw).map(semAcento)).size !== 1) continue;
    const cand = equipe.filter(u => primeiro(u.name) === fw);
    if (cand.length !== 1) continue;
    const outro = db.prepare("SELECT 1 FROM produtos WHERE org_id=? AND captador_id=? AND importado_de LIKE 'tokko:%' AND captador_nome IS NOT NULL AND lower(captador_nome) <> lower(?) LIMIT 1").get(orgId, cand[0].id, nome);
    if (outro) continue;
    ligados += upd.run(cand[0].id, orgId, nome).changes;
  }
  return ligados;
}
/* Os nomes de captador que ainda não têm conta ligada, com quantos imóveis. */
export function captadoresSemConta(orgId) {
  return db.prepare(`SELECT captador_nome AS nome, COUNT(*) AS imoveis FROM produtos WHERE org_id=? AND captador_id IS NULL
    AND captador_nome IS NOT NULL AND captador_nome <> '' GROUP BY captador_nome ORDER BY imoveis DESC, nome`).all(orgId);
}
/* A gestão liga um nome a uma pessoa: vale para todos os imóveis com esse nome sem conta. */
export function ligarCaptador(orgId, nome, userId) {
  const u = db.prepare("SELECT id, name FROM users WHERE id=? AND org_id=? AND status='ativo' AND COALESCE(master,0)=0").get(userId, orgId);
  if (!u) return { erro: "Pessoa não encontrada na equipe.", status: 404 };
  const n = db.prepare("UPDATE produtos SET captador_id=? WHERE org_id=? AND captador_id IS NULL AND captador_nome=?").run(u.id, orgId, String(nome || "")).changes;
  return { ligados: n };
}

