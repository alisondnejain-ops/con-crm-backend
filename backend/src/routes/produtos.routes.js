import express, { Router } from "express";
import { randomUUID } from "crypto";
import db from "../db.js";
import { authRequired, roles, supervisiona, ehDiretoria } from "../auth.js";
import { tabelaLibera, alcanceDe } from "../services/acesso.js";
import { salvar, apagar, chaveDaUrl, bytesParaBaixar, ehDocumento, tipoPermitido, ehVideo, limiteBytes, modoArmazenamento, LIMITE_VIDEO_MB, limiteVideoBinario } from "../services/storage.js";
import { garantirH264 } from "../services/video.js";
import { pendencias } from "../services/portais.js";
import { guardarFotoTratada, apagarArquivosDaMidia } from "../services/fotos-imovel.js";
import { sugestaoDeCapa } from "../services/fotos.js";
import { caminhoDoImovel } from "../services/site.js";
import { unidadesDo, salvarUnidades, resumoDasUnidades, MOEDAS } from "../services/unidades.js";
import { lerBackup, previa, importar, captadoresSemConta, ligarCaptador, ligarCaptadores } from "../services/importar-tokko.js";
import { PAGAMENTOS, GARANTIAS, CARACTERISTICAS, DETALHES, IPTU_PERIODOS, ROTULO_PAGAMENTO_CURTO } from "../services/ficha-imovel.js";

/* O TIPO DE CADASTRO (CETRO 12.2, 13/11/2026). `categoria` é o que a tela
   escolhe; `tipo` (casa/terreno, com CHECK no banco) e `formato` continuam
   sendo gravados, DERIVADOS dela, porque o resto do sistema (site, portais,
   limites de mídia, relatórios) os lê. Cadastro antigo, sem categoria, é
   lido pelo tipo/formato de sempre. Estágio da obra é outra dimensão. */
export const CATEGORIAS = { empreendimento: "Empreendimento", loteamento: "Loteamento", terreno: "Terreno", pronto: "Imóvel pronto",
  casa: "Casa", casa_condominio: "Casa em condomínio", apartamento: "Apartamento", cobertura: "Cobertura", studio: "Studio",
  sala: "Sala", loja: "Loja", comercial: "Comercial", rural: "Rural" };
export const ESTAGIOS = { lancamento: "Lançamento", construcao: "Em construção", pronto: "Pronto" };
const COM_UNIDADES = new Set(["empreendimento", "loteamento"]);
export function categoriaDe(p) {
  if (p.categoria && CATEGORIAS[p.categoria]) return p.categoria;
  if (p.tipo === "terreno") return "terreno";
  return p.formato === "empreendimento" ? "empreendimento" : "casa";
}
function derivarTipo(b, anterior) {
  // Cliente antigo que manda só tipo/formato: a categoria segue o tipo.
  const veioCategoria = b.categoria !== undefined && b.categoria !== null && b.categoria !== "";
  if (!veioCategoria) {
    if (anterior && b.tipo === anterior.tipo && (b.formato ?? null) === (anterior.formato ?? null)) b.categoria = categoriaDe(anterior);
    else b.categoria = categoriaDe({ tipo: b.tipo, formato: b.formato });
    return null;
  }
  if (!CATEGORIAS[b.categoria]) return "Escolha o tipo do imóvel.";
  if (["terreno", "loteamento"].includes(b.categoria)) { b.tipo = "terreno"; b.formato = null; }
  else { b.tipo = "casa"; b.formato = b.categoria === "empreendimento" ? "empreendimento" : "solta"; }
  return null;
}

const r = Router();
r.use(authRequired);

/* A divisão da comissão era 45/55 fixa no código — a da Conecta. Agora vale a
   do imóvel (`comissao_corretor_pct`) e, sem ela, o padrão da conta
   (`orgs.comissao_corretor_pct`). Sem nenhum dos dois, não há divisão: a tela
   mostra só o total, em vez de inventar uma regra que não é a da casa. */
function divisaoDe(p) {
  let corretor = p.comissao_corretor_pct;
  if (corretor == null) corretor = db.prepare("SELECT comissao_corretor_pct c FROM orgs WHERE id=?").get(p.org_id)?.c;
  if (corretor == null || !(corretor >= 0 && corretor <= 100)) return null;
  return { corretor, imobiliaria: Math.round((100 - corretor) * 100) / 100 };
}
// Quantidade de mídia por tipo de produto, como combinado com a operação.
const LIMITES = { casa: { foto: 60, video: 1 }, terreno: { foto: 60, video: 1 } };  // 60 = o que a importação do Tokko traz (09/12/2026)

/* As listas da ficha (services/ficha-imovel.js). Chave fora da lista é
   descartada: a tela e o servidor leem a MESMA lista, então o que sobra só
   pode ser um cliente antigo ou uma requisição montada à mão. */
const lerLista = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
const CHAVES = {
  pagamentos: new Set(PAGAMENTOS.map(x => x.v)), garantias: new Set(GARANTIAS.map(x => x.v)),
  caracteristicas: new Set(CARACTERISTICAS.flatMap(g => g.itens.map(x => x.v))),
};
const listaValida = (campo, v) => [...new Set(lerLista(v).filter(x => CHAVES[campo].has(x)))];
const lerDetalhes = (v) => { try { const x = typeof v === "string" ? JSON.parse(v || "{}") : (v || {}); return x && typeof x === "object" && !Array.isArray(x) ? x : {}; } catch { return {}; } };
const detalhesValidos = (v) => Object.fromEntries(Object.entries(lerDetalhes(v)).filter(([k, x]) => DETALHES[k]?.opcoes[x]));
/* `modalidade` continua existindo como TEXTO montado (site, IA e a mensagem
   ao cliente leem dela): as condições de crédito + o programa local. Permuta e
   veículo não entram — são negociação, não financiamento. */
const FINANCIA = ["financiamento", "mcmv", "fgts", "direto", "consorcio"];
function modalidadeTexto(pagamentos, programa) {
  const partes = pagamentos.filter(x => FINANCIA.includes(x)).map(x => ROTULO_PAGAMENTO_CURTO[x]);
  if (programa) partes.push(programa);
  return partes.length ? partes.join(", ").slice(0, 160) : null;
}

/* Cada mídia vai à tela com o que o tratamento automático achou dela: a
   versão pequena para a miniatura (a lista do catálogo deixava de baixar a
   foto inteira), os avisos ("escura", "em pé"…) e a nota que escolhe a capa
   sugerida. Foto ainda não tratada vem sem nada disso, e a tela usa a original. */
const midiasDe = (id) => db.prepare(`SELECT id,tipo,url,ordem,variantes,avisos,nota,tratada_em,tratamento_erro,legenda,planta
  FROM produto_midias WHERE produto_id=? ORDER BY tipo DESC, ordem, created_at`).all(id).map(m => {
  let variantes = [], avisos = [];
  try { variantes = JSON.parse(m.variantes || "[]"); } catch {}
  try { avisos = JSON.parse(m.avisos || "[]"); } catch {}
  return { id: m.id, tipo: m.tipo, url: m.url, ordem: m.ordem, legenda: m.legenda || null, planta: !!m.planta,
    miniatura: variantes[0]?.url || null, avisos, nota: m.nota,
    tratada: !!m.tratada_em && !m.tratamento_erro };
});

/* Nome e telefone do proprietário são da captação: veem a gestão, quem
   cadastrou e quem captou. O resto da equipe vê o imóvel sem eles — antes o
   nome ia na resposta para todos e só a tela escondia. */
/* DESTACAR NO SITE (09/12/2026, pedido do Ali): a diretoria (e o master)
   sempre; os outros só com a liberação da diretoria em Equipe → Permissões →
   Imóveis → "Destacar imóvel no site". Liberado, o gerente destaca o que ele
   e a equipe dele captaram; o corretor, o que ele captou; o resto da gestão
   (sem gerência), qualquer imóvel. */
const liberadoDestacar = (user) => !!user && (ehDiretoria(user) || tabelaLibera(user, "imoveis.destacar", "editar"));
function podeDestacar(user, p) {
  if (!user) return false;
  if (ehDiretoria(user)) return true;
  if (!tabelaLibera(user, "imoveis.destacar", "editar")) return false;
  const a = alcanceDe(user);
  if (a.gerente) return !!p.captador_id && (p.captador_id === user.id || (a.ids && a.ids.has(p.captador_id)));
  if (user.role === "corretor") return p.captador_id === user.id;
  return true;
}
const veDono = (user, p) => !user || supervisiona(user) || p.created_by === user.id || p.captador_id === user.id;
function comValores(p, user) {
  if (!p) return p;
  if (!veDono(user, p)) p = { ...p, proprietario: null, proprietario_tel: null };
  const total = p.valor && p.comissao_pct ? (p.valor * p.comissao_pct) / 100 : null;
  const midias = midiasDe(p.id);
  return {
    ...p,
    morar_bem: !!p.morar_bem,   // mantido para não quebrar cadastro antigo
    pagamentos: listaValida("pagamentos", p.pagamentos), garantias: listaValida("garantias", p.garantias),
    caracteristicas: listaValida("caracteristicas", p.caracteristicas), detalhes: detalhesValidos(p.detalhes),
    iptu_periodo: IPTU_PERIODOS[p.iptu_periodo] ? p.iptu_periodo : "anual",
    categoria: categoriaDe(p),
    moeda: MOEDAS.includes(p.moeda) ? p.moeda : "BRL",
    unidades_resumo: COM_UNIDADES.has(categoriaDe(p)) ? resumoDasUnidades(p.id) : null,
    modalidade: p.modalidade || null,
    publicar_portais: !!p.publicar_portais,
    publicar_site: p.publicar_site !== 0,
    destaque_site: !!p.destaque_site, pode_destacar: podeDestacar(user, p),
    midias,
    // A foto que o tratamento acha claramente melhor que a capa atual — só sugestão.
    capa_sugerida: sugestaoDeCapa(midias.filter(m => m.tipo === "foto")),
    // O formulário mostra o que falta para ir ao portal com a MESMA regra que
    // decide o feed — uma cópia no navegador divergiria na primeira mudança.
    portal: pendencias(p, midias.filter(m => m.tipo === "foto").map(m => m.url)),
    // Endereço da página do imóvel no site da imobiliária — null com o site desligado.
    site_path: caminhoDoImovel(p.org_id, p),
    comissao: total == null ? null : (() => { const d = divisaoDe(p); return d
      ? { total, imobiliaria: (total * d.imobiliaria) / 100, corretor: (total * d.corretor) / 100, split: d }
      : { total, imobiliaria: null, corretor: null, split: null }; })(),
  };
}

// Catálogo. Todo mundo consulta — é o ponto do módulo: parar de depender de
// grupo de WhatsApp para saber o que está disponível.
// Filtros: ?q= ?tipo=casa|terreno ?cidade= ?bairro= ?quartos= ?valor_max= ?status=
r.get("/", (req, res) => {
  const { q, tipo, finalidade, cidade, bairro, quartos, valor_min, valor_max, morar_bem, modalidade, captador, status,
    categoria, estagio, moeda, area_min, area_max, disponivel } = req.query;
  const where = ["p.org_id = ?"], args = [req.user.org_id];

  // Quem não supervisiona só vê o que já foi aprovado — mais o que ele mesmo enviou.
  if (supervisiona(req.user)) { if (status) { where.push("p.status = ?"); args.push(status); } }
  else { where.push("(p.status IN ('ativo','reservado') OR p.created_by = ?)"); args.push(req.user.id); }
  // Só disponível: publicado e não reservado (o catálogo do corretor também vê o reservado, para não oferecer duas vezes).
  if (disponivel === "1") where.push("p.status = 'ativo'");

  if (tipo) { where.push("p.tipo = ?"); args.push(tipo); }
  if (categoria && CATEGORIAS[categoria]) {
    // Cadastro antigo não tem categoria: casa/terreno/empreendimento vêm do tipo e do formato.
    const leg = { terreno: "(p.categoria IS NULL AND p.tipo = 'terreno')", empreendimento: "(p.categoria IS NULL AND p.tipo = 'casa' AND p.formato = 'empreendimento')",
      casa: "(p.categoria IS NULL AND p.tipo = 'casa' AND COALESCE(p.formato,'') <> 'empreendimento')" }[categoria];
    where.push(`(p.categoria = ?${leg ? " OR " + leg : ""})`); args.push(categoria);
  }
  if (estagio && ESTAGIOS[estagio]) { where.push("p.estagio = ?"); args.push(estagio); }
  if (moeda && MOEDAS.includes(moeda)) { where.push("COALESCE(p.moeda,'BRL') = ?"); args.push(moeda); }
  if (area_min) { where.push("COALESCE(p.area_max, p.area_util, p.metragem) >= ?"); args.push(Number(area_min)); }
  if (area_max) { where.push("COALESCE(p.area_min, p.area_util, p.metragem) <= ?"); args.push(Number(area_max)); }
  // "Aluguel" também traz o imóvel de venda que aceita locação.
  if (finalidade === "aluguel") where.push("(p.finalidade = 'aluguel' OR COALESCE(p.valor_aluguel,0) > 0)");
  else if (finalidade) { where.push("p.finalidade = ?"); args.push(finalidade); }
  if (cidade) { where.push("p.cidade LIKE ?"); args.push(`%${cidade}%`); }
  if (bairro) { where.push("p.bairro LIKE ?"); args.push(`%${bairro}%`); }
  if (quartos) { where.push("p.quartos >= ?"); args.push(Number(quartos)); }
  if (valor_min) { where.push("p.valor >= ?"); args.push(Number(valor_min)); }
  if (valor_max) { where.push("p.valor <= ?"); args.push(Number(valor_max)); }
  if (req.query.pagamento && CHAVES.pagamentos.has(req.query.pagamento)) { where.push("p.pagamentos LIKE ?"); args.push(`%"${req.query.pagamento}"%`); }
  if (modalidade) { where.push("p.modalidade = ?"); args.push(modalidade); }
  // Filtro antigo, de quando só existia Morar Bem: continua funcionando para
  // links salvos por alguém antes da mudança.
  else if (morar_bem === "1") where.push("(p.modalidade = 'Morar Bem PE' OR p.morar_bem = 1)");
  // "sem": imóvel que ninguém captou (nem conta da equipe, nem nome importado).
  if (captador === "sem") where.push("p.captador_id IS NULL AND (p.captador_nome IS NULL OR p.captador_nome = '')");
  else if (captador) { where.push("p.captador_id = ?"); args.push(captador); }
  // Captador sem conta na equipe (imóvel importado do Tokko): só o nome.
  else if (req.query.captador_nome) { where.push("p.captador_id IS NULL AND p.captador_nome = ?"); args.push(String(req.query.captador_nome)); }
  // Busca livre: cobre título, bairro, cidade, endereço e construtora de uma vez.
  if (q) {
    where.push("(p.titulo LIKE ? OR p.bairro LIKE ? OR p.cidade LIKE ? OR p.endereco LIKE ? OR p.construtor LIKE ? OR p.referencia LIKE ?)");
    for (let i = 0; i < 6; i++) args.push(`%${q}%`);
  }

  const rows = db.prepare(`SELECT p.* FROM produtos p WHERE ${where.join(" AND ")}
    ORDER BY CASE p.status WHEN 'ativo' THEN 0 WHEN 'reservado' THEN 1 WHEN 'aguardando_aprovacao' THEN 2 ELSE 3 END, p.created_at DESC`).all(...args);
  /* `?leve=1` (02/12/2026, catálogo da Chiabai com 2.335 imóveis): a lista
     levava TODAS as fotos de cada imóvel (17 MB para o gestor). Leve, cada
     item leva só a capa e o primeiro vídeo, mais `fotos_total`, e sem a
     descrição e as observações (o cartão não mostra); quem abre um
     imóvel busca a ficha inteira em `GET /produtos/:id`. Sem `leve`, igual a antes. */
  const leve = req.query.leve === "1";
  res.json(rows.map(p => {
    const x = comValores(p, req.user);
    if (!leve) return x;
    const fotos = x.midias.filter(m => m.tipo === "foto"), video = x.midias.find(m => m.tipo === "video");
    return { ...x, fotos_total: fotos.length, leve: true, midias: [fotos[0], video].filter(Boolean), descricao: undefined, observacoes: undefined };
  }));
});

/* Captadores importados sem conta ligada (09/12/2026): a gestão escolhe quem
   é cada nome, e o corretor passa a editar os imóveis que captou. */
r.get("/captadores/sem-conta", (req, res) => {
  if (!supervisiona(req.user)) return res.status(403).json({ error: "Só a gestão liga os captadores." });
  ligarCaptadores(req.user.org_id);   // quem entrou na equipe depois da importação já sai ligado
  res.json({ captadores: captadoresSemConta(req.user.org_id) });
});
r.post("/captadores/ligar", (req, res) => {
  if (!supervisiona(req.user)) return res.status(403).json({ error: "Só a gestão liga os captadores." });
  const x = ligarCaptador(req.user.org_id, req.body?.nome, req.body?.user_id);
  if (x.erro) return res.status(x.status || 400).json({ error: x.erro });
  res.json({ ...x, captadores: captadoresSemConta(req.user.org_id) });
});
// Uma vez a cada start: liga sozinho os nomes que batem com alguém da equipe (contas já importadas).
setTimeout(() => { try { for (const o of db.prepare("SELECT DISTINCT org_id FROM produtos WHERE captador_id IS NOT NULL OR captador_nome IS NOT NULL").all()) ligarCaptadores(o.org_id); } catch (e) { console.warn("[captadores]", e.message); } }, 5000).unref?.();

r.get("/opcoes", (req, res) => {
  const lista = (campo) => db.prepare(`SELECT DISTINCT ${campo} v FROM produtos WHERE org_id=? AND ${campo} IS NOT NULL AND ${campo} <> '' ORDER BY ${campo}`)
    .all(req.user.org_id).map(x => x.v);
  const padrao = db.prepare("SELECT comissao_corretor_pct c FROM orgs WHERE id=?").get(req.user.org_id)?.c ?? null;
  res.json({ cidades: lista("cidade"), bairros: lista("bairro"), comissao_corretor_padrao: padrao, armazenamento: modoArmazenamento(),
    categorias: CATEGORIAS, estagios: ESTAGIOS, pode_destacar: liberadoDestacar(req.user), moedas: MOEDAS, captadores: captadoresDoCatalogo(req.user), sem_captador: semCaptador(req.user) });
});

/* Quem captou os imóveis do catálogo, para o filtro "Captador". Com conta na
   equipe vai pelo id; importado sem par na equipe, pelo nome. O corretor só
   conta os imóveis que ele enxerga no catálogo. */
function captadoresDoCatalogo(user) {
  const sup = supervisiona(user);
  const rows = db.prepare(`SELECT captador_id id, captador_nome nome, COUNT(*) total FROM produtos
    WHERE org_id=? AND (captador_id IS NOT NULL OR (captador_nome IS NOT NULL AND captador_nome <> ''))
    ${sup ? "" : "AND (status IN ('ativo','reservado') OR created_by = ?)"}
    GROUP BY COALESCE(captador_id, 'nome:' || captador_nome)`).all(...(sup ? [user.org_id] : [user.org_id, user.id]));
  const nomes = new Map(db.prepare("SELECT id,name FROM users WHERE org_id=?").all(user.org_id).map(u => [u.id, u.name]));
  return rows.map(r => ({ id: r.id || null, nome: (r.id && nomes.get(r.id)) || r.nome || "—", total: r.total }))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

/* Quantos imóveis estão sem captador, com a mesma régua de visibilidade acima. */
function semCaptador(user) {
  const sup = supervisiona(user);
  return db.prepare(`SELECT COUNT(*) n FROM produtos WHERE org_id=? AND captador_id IS NULL
    AND (captador_nome IS NULL OR captador_nome = '')
    ${sup ? "" : "AND (status IN ('ativo','reservado') OR created_by = ?)"}`).get(...(sup ? [user.org_id] : [user.org_id, user.id])).n;
}

/* A parte do corretor na comissão, padrão da conta. Só a gestão define: é
   regra de dinheiro da casa. Vazio tira a divisão (a tela mostra só o total). */
r.patch("/config/comissao", (req, res) => {
  if (!supervisiona(req.user) || req.user.role === "sdr") return res.status(403).json({ error: "Só a gestão define a divisão da comissão." });
  const v = (req.body || {}).corretor_pct;
  const n = v == null || v === "" ? null : numero(v);
  if (n != null && !(n >= 0 && n <= 100)) return res.status(400).json({ error: "A parte do corretor vai de 0 a 100%." });
  db.prepare("UPDATE orgs SET comissao_corretor_pct=? WHERE id=?").run(n, req.user.org_id);
  res.json({ ok: true, comissao_corretor_padrao: n });
});

r.get("/:id", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado" });
  res.json(comValores(p, req.user));
});

const limpar = (v) => (v == null || v === "" ? null : String(v).trim());
// Aceita 285000, "285000", "285.000,50" e "285000.5". Sem tratar o formato
// brasileiro, "285.000" viraria 285 — o JavaScript lê o ponto como decimal.
export function numero(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return isFinite(v) ? v : null;
  const s = String(v).trim();
  let normal;
  if (s.includes(",")) {
    // Com vírgula, o ponto só pode ser separador de milhar: "1.250.000,50".
    normal = s.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    // Grupos exatos de 3 dígitos sem vírgula: "285.000" é 285 mil, não 285.
    normal = s.replace(/\./g, "");
  } else {
    normal = s; // "285000" ou "285000.50", já no formato do sistema
  }
  const n = Number(normal);
  return isFinite(n) ? n : null;
}

/* Campos do ANÚNCIO nos portais. Gravados por uma função só, chamada no
   cadastro e na edição — são 14 colunas, e repeti-las nos dois SQL grandes
   de baixo seria o jeito de uma delas ficar esquecida em um dos lados. */
const EXIBIR_ENDERECO = ["bairro", "rua", "completo"];
/* `publicar_portais` só muda por quem supervisiona: pôr um anúncio na internet
   é decisão da gestão. O corretor que capta edita o resto do anúncio. */
function gravarCamposPortal(id, b, user, anterior = 0) {
  const cep = limpar(b.cep) && String(b.cep).replace(/\D/g, "");
  /* "Publicar no site" segue a mesma régua: só a gestão muda. Ausente no
     corpo = não mexe (cliente antigo não tira imóvel do site sem querer). */
  // Só `false`/0 tira do site: nulo é "sim", como sempre foi (a edição chega
  // com a linha antiga misturada, e nulo ali não é escolha de ninguém).
  if (supervisiona(user) && b.publicar_site !== undefined)
    db.prepare("UPDATE produtos SET publicar_site = ? WHERE id = ?").run(b.publicar_site === false || b.publicar_site === 0 ? 0 : null, id);
  if (b.destaque_site !== undefined) {
    const p = db.prepare("SELECT id, captador_id FROM produtos WHERE id = ?").get(id);
    if (p && podeDestacar(user, p)) db.prepare("UPDATE produtos SET destaque_site = ? WHERE id = ?").run(b.destaque_site ? 1 : null, id);
  }
  // Venda e locação: só imóvel de venda tem um "também aluga".
  if (b.valor_aluguel !== undefined || b.finalidade === "aluguel") {
    const va = b.finalidade === "aluguel" ? null : numero(b.valor_aluguel);
    db.prepare("UPDATE produtos SET valor_aluguel = ? WHERE id = ?").run(va > 0 ? va : null, id);
  }
  db.prepare("UPDATE produtos SET titulo_portal = ? WHERE id = ?").run(limpar(b.titulo_portal) ? String(b.titulo_portal).trim().slice(0, 100) : null, id);
  db.prepare(`UPDATE produtos SET publicar_portais=@publicar_portais, descricao=@descricao, uf=@uf, cep=@cep,
    numero_end=@numero_end, complemento=@complemento, latitude=@latitude, longitude=@longitude, vagas=@vagas,
    suites=@suites, area_util=@area_util, condominio=@condominio, iptu=@iptu, exibir_endereco=@exibir_endereco,
    atualizado_em=@atualizado_em WHERE id=@id`).run({
    id, publicar_portais: supervisiona(user) ? (b.publicar_portais ? 1 : 0) : (anterior ? 1 : 0), descricao: limpar(b.descricao),
    uf: limpar(b.uf) ? String(b.uf).trim().toUpperCase() : null, cep: cep || null,
    numero_end: limpar(b.numero_end), complemento: limpar(b.complemento),
    latitude: numero(b.latitude), longitude: numero(b.longitude),
    vagas: numero(b.vagas), suites: numero(b.suites), area_util: numero(b.area_util),
    condominio: numero(b.condominio), iptu: numero(b.iptu),
    exibir_endereco: EXIBIR_ENDERECO.includes(b.exibir_endereco) ? b.exibir_endereco : "bairro",
    atualizado_em: Date.now(),
  });
}

function gravarCamposCetro(id, b) {
  db.prepare(`UPDATE produtos SET categoria=?, estagio=?, moeda=?, area_min=?, area_max=?, proprietario=?, entrega=? WHERE id=?`).run(
    b.categoria, ESTAGIOS[b.estagio] ? b.estagio : null, MOEDAS.includes(b.moeda) ? b.moeda : "BRL",
    numero(b.area_min), numero(b.area_max), limpar(b.proprietario) ? String(b.proprietario).trim().slice(0, 120) : null,
    limpar(b.entrega) ? String(b.entrega).trim().slice(0, 40) : null, id);
}

/* A ficha completa (25/11/2026). Uma função só, chamada no cadastro e na
   edição, como as do portal e do CETRO. */
const texto = (v, max) => (limpar(v) ? String(v).trim().slice(0, max) : null);
const inteiro = (v) => { const n = numero(v); return n == null ? null : Math.round(n); };
function gravarCamposFicha(id, b) {
  const pagamentos = listaValida("pagamentos", b.pagamentos);
  const programa = texto(b.programa_local, 60);
  db.prepare(`UPDATE produtos SET pagamentos=@pagamentos, programa_local=@programa_local, garantias=@garantias,
    caracteristicas=@caracteristicas, detalhes=@detalhes, referencia=@referencia, andar=@andar, unidade_numero=@unidade_numero,
    lavabos=@lavabos, salas=@salas, area_total=@area_total, ano_construcao=@ano_construcao, iptu_periodo=@iptu_periodo,
    video_url=@video_url, tour_url=@tour_url, chaves_local=@chaves_local, proprietario_tel=@proprietario_tel,
    exclusividade_ate=@exclusividade_ate, comissao_corretor_pct=@comissao_corretor_pct, modalidade=@modalidade,
    morar_bem=@morar_bem WHERE id=@id`).run({
    id, pagamentos: JSON.stringify(pagamentos), programa_local: programa,
    garantias: JSON.stringify(listaValida("garantias", b.garantias)),
    caracteristicas: JSON.stringify(listaValida("caracteristicas", b.caracteristicas)),
    detalhes: JSON.stringify(detalhesValidos(b.detalhes)),
    referencia: texto(b.referencia, 30), andar: inteiro(b.andar), unidade_numero: texto(b.unidade_numero, 20),
    lavabos: inteiro(b.lavabos), salas: inteiro(b.salas), area_total: numero(b.area_total), ano_construcao: inteiro(b.ano_construcao),
    iptu_periodo: IPTU_PERIODOS[b.iptu_periodo] ? b.iptu_periodo : "anual",
    video_url: texto(b.video_url, 300), tour_url: texto(b.tour_url, 300), chaves_local: texto(b.chaves_local, 120),
    proprietario_tel: limpar(b.proprietario_tel) ? String(b.proprietario_tel).replace(/[^\d+]/g, "").slice(0, 16) || null : null,
    exclusividade_ate: /^\d{4}-\d{2}-\d{2}$/.test(String(b.exclusividade_ate || "")) ? b.exclusividade_ate : null,
    comissao_corretor_pct: numero(b.comissao_corretor_pct),
    modalidade: modalidadeTexto(pagamentos, programa),
    morar_bem: programa && /morar\s*bem/i.test(programa) ? 1 : 0,
  });
}

function validar(b) {
  if (!["casa", "terreno"].includes(b.tipo)) return "Escolha se é casa ou terreno.";
  if (b.finalidade && !["venda", "aluguel"].includes(b.finalidade)) return "Escolha se é venda ou aluguel.";
  if (!limpar(b.titulo)) return "Dê um nome ao produto (ex.: Casa 3 quartos no Jardim Amazonas).";
  if (b.tipo === "casa" && !["empreendimento", "solta"].includes(b.formato))
    return "Para casa, informe se é empreendimento ou casa solta.";
  if (!limpar(b.cidade)) return "Informe a cidade.";
  if (b.estagio && !ESTAGIOS[b.estagio]) return "Estágio da obra inválido.";
  if (b.moeda && !MOEDAS.includes(b.moeda)) return "Moeda inválida (BRL ou USD).";
  for (const c of ["area_min", "area_max"]) if (b[c] != null && b[c] !== "" && (numero(b[c]) == null || numero(b[c]) < 0)) return "Área inválida.";
  if (numero(b.area_min) != null && numero(b.area_max) != null && numero(b.area_min) > numero(b.area_max)) return "A área mínima é maior que a máxima.";
  if (b.valor != null && b.valor !== "" && numero(b.valor) == null) return "Valor inválido.";
  if (b.valor_aluguel != null && b.valor_aluguel !== "" && (numero(b.valor_aluguel) == null || numero(b.valor_aluguel) < 0)) return "Valor do aluguel inválido.";
  if (b.maps_url && !/^https?:\/\//i.test(b.maps_url)) return "O link de geolocalização precisa começar com https://";
  if (limpar(b.uf) && !/^[A-Za-z]{2}$/.test(String(b.uf).trim())) return "Estado (UF) são duas letras, ex.: PE.";
  if (limpar(b.cep) && String(b.cep).replace(/\D/g, "").length !== 8) return "O CEP tem 8 números.";
  if (limpar(b.descricao) && String(b.descricao).trim().length > 3000) return "A descrição do anúncio passa de 3000 caracteres — os portais cortam o resto.";
  for (const [c, nome] of [["quartos", "Quartos"], ["suites", "Suítes"], ["banheiros", "Banheiros"], ["lavabos", "Lavabos"], ["salas", "Salas"], ["vagas", "Vagas"]])
    if (b[c] != null && b[c] !== "" && !(numero(b[c]) >= 0 && numero(b[c]) <= 200)) return `${nome}: use um número de 0 a 200.`;
  for (const c of ["metragem", "area_util", "area_total"]) if (b[c] != null && b[c] !== "" && !(numero(b[c]) >= 0)) return "Área inválida.";
  if (b.andar != null && b.andar !== "" && !(numero(b.andar) >= -5 && numero(b.andar) <= 300)) return "Andar inválido.";
  const ano = numero(b.ano_construcao);
  if (b.ano_construcao != null && b.ano_construcao !== "" && !(ano >= 1800 && ano <= new Date().getFullYear() + 10)) return "Ano de construção inválido.";
  for (const [c, nome] of [["video_url", "vídeo"], ["tour_url", "tour virtual"]])
    if (limpar(b[c]) && !/^https:\/\//i.test(String(b[c]).trim())) return `O link do ${nome} precisa começar com https://`;
  const cp = numero(b.comissao_corretor_pct);
  if (b.comissao_corretor_pct != null && b.comissao_corretor_pct !== "" && !(cp >= 0 && cp <= 100)) return "A parte do corretor vai de 0 a 100%.";
  if (b.comissao_pct != null && b.comissao_pct !== "" && !(numero(b.comissao_pct) >= 0 && numero(b.comissao_pct) <= 100)) return "Comissão: use uma porcentagem de 0 a 100.";
  return null;
}

/* IMPORTAR DO TOKKO BROKER (01/12/2026, services/importar-tokko.js). Só o
   gestor: são centenas de imóveis entrando de uma vez no catálogo da casa.
   O corpo é o XML cru (o navegador já manda só os blocos disponíveis, para
   não subir 60 MB); `?previa=1` só conta, sem gravar nada; `?todos=1` traz
   também os indisponíveis e em avaliação, como inativos. */
r.post("/importar/tokko", roles("adm"), express.raw({ limit: "120mb", type: () => true }), async (req, res) => {
  try {
    const texto = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body || "");
    if (!texto.includes("<property>")) return res.status(400).json({ error: "Este arquivo não parece o backup de imóveis do Tokko (o que termina em _properties.xml)." });
    const lidos = await lerBackup(texto, { todos: req.query.todos === "1" });
    if (req.query.previa) return res.json(previa(req.user.org_id, lidos));
    const r2 = importar(req.user.org_id, req.user, lidos);
    console.log(`[importar-tokko] conta ${req.user.org_id}: ${r2.criados} imóveis, ${r2.fotos} fotos na fila de tratamento`);
    res.json(r2);
  } catch (e) {
    console.error("[importar-tokko]", e.message);
    res.status(500).json({ error: "Não consegui ler o arquivo: " + e.message });
  }
});

// Cadastro. Corretor entra como aguardando aprovação; gestor e atendente já
// publicam direto — foi a regra que a operação pediu.
r.post("/", (req, res) => {
  const b = { ...(req.body || {}) };
  const erro = derivarTipo(b) || validar(b);
  if (erro) return res.status(400).json({ error: erro });

  const captador = b.captador_id
    ? db.prepare("SELECT id,name FROM users WHERE id=? AND org_id=?").get(b.captador_id, req.user.org_id)
    : { id: req.user.id, name: req.user.name };
  if (!captador) return res.status(404).json({ error: "Captador não encontrado." });

  const id = "p_" + randomUUID();
  db.prepare(`INSERT INTO produtos
    (id,org_id,tipo,finalidade,titulo,formato,quartos,banheiros,construtor,valor,metragem,cidade,bairro,endereco,
     maps_url,morar_bem,modalidade,comissao_pct,captador_id,captador_nome,observacoes,status,created_by,created_at)
    VALUES (@id,@org_id,@tipo,@finalidade,@titulo,@formato,@quartos,@banheiros,@construtor,@valor,@metragem,@cidade,@bairro,@endereco,
     @maps_url,@morar_bem,@modalidade,@comissao_pct,@captador_id,@captador_nome,@observacoes,@status,@created_by,@created_at)`).run({
    id, org_id: req.user.org_id, tipo: b.tipo, finalidade: b.finalidade === "aluguel" ? "aluguel" : "venda", titulo: limpar(b.titulo),
    formato: b.tipo === "casa" ? b.formato : null,
    quartos: numero(b.quartos), banheiros: numero(b.banheiros), construtor: limpar(b.construtor),
    valor: numero(b.valor), metragem: numero(b.metragem),
    cidade: limpar(b.cidade), bairro: limpar(b.bairro), endereco: limpar(b.endereco), maps_url: limpar(b.maps_url),
    // Os dois são reescritos logo abaixo por gravarCamposFicha, a partir das condições de pagamento.
    modalidade: null, morar_bem: 0,
    comissao_pct: numero(b.comissao_pct),
    captador_id: captador.id, captador_nome: captador.name, observacoes: limpar(b.observacoes),
    status: supervisiona(req.user) ? "ativo" : "aguardando_aprovacao",
    created_by: req.user.id, created_at: Date.now(),
  });
  if (b.comissao_corretor_pct == null || b.comissao_corretor_pct === "")
    b.comissao_corretor_pct = db.prepare("SELECT comissao_corretor_pct c FROM orgs WHERE id=?").get(req.user.org_id)?.c ?? null;
  gravarCamposPortal(id, b, req.user);
  gravarCamposCetro(id, b);
  gravarCamposFicha(id, b);
  res.json(comValores(db.prepare("SELECT * FROM produtos WHERE id=?").get(id), req.user));
});

// Situações terminais: o negócio fechou, de um jeito ou de outro — não
// existe "vendido" para um imóvel anunciado como aluguel, nem o contrário.
const FECHADO = new Set(["vendido", "alugado"]);

// Editar: o dono do cadastro enquanto não foi aprovado, ou quem supervisiona.
/* Edita (inclusive as fotos e vídeos) quem supervisiona, quem cadastrou e QUEM
   CAPTOU (09/12/2026, pedido do Ali: o corretor não conseguia apagar a foto do
   imóvel que ele captou quando o cadastro tinha sido lançado por outra
   pessoa). Fechado (vendido/alugado), só a supervisão. */
function podeEditar(user, p) {
  if (!p) return false;
  return supervisiona(user) || ((p.created_by === user.id || p.captador_id === user.id) && !FECHADO.has(p.status));
}

r.patch("/:id", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!podeEditar(req.user, p)) return res.status(403).json({ error: "Você não pode editar este produto." });
  const b = { ...p, ...req.body };
  if (req.body.categoria === undefined && req.body.tipo === undefined) b.categoria = categoriaDe(p);
  else if (req.body.categoria === undefined) b.categoria = undefined;
  const erro = derivarTipo(b, p) || validar(b);
  if (erro) return res.status(400).json({ error: erro });

  // Transferir a captação: o UPDATE não gravava captador nenhum, então trocar o
  // "Quem captou" na edição não fazia efeito — a tela salvava e o banco ignorava.
  // Vale para a equipe inteira, gestor incluído: ele também capta imóvel.
  let captador = { id: p.captador_id, nome: p.captador_nome };
  if (req.body.captador_id && req.body.captador_id !== p.captador_id) {
    const u = db.prepare("SELECT id,name FROM users WHERE id=? AND org_id=?").get(req.body.captador_id, req.user.org_id);
    if (!u) return res.status(404).json({ error: "Captador não encontrado." });
    captador = { id: u.id, nome: u.name };
  }

  db.prepare(`UPDATE produtos SET tipo=@tipo,finalidade=@finalidade,titulo=@titulo,formato=@formato,quartos=@quartos,banheiros=@banheiros,
    construtor=@construtor,valor=@valor,metragem=@metragem,cidade=@cidade,bairro=@bairro,endereco=@endereco,
    maps_url=@maps_url,comissao_pct=@comissao_pct,
    captador_id=@captador_id,captador_nome=@captador_nome,observacoes=@observacoes WHERE id=@id`).run({
    captador_id: captador.id, captador_nome: captador.nome,
    id: p.id, tipo: b.tipo, finalidade: b.finalidade === "aluguel" ? "aluguel" : "venda",
    titulo: limpar(b.titulo), formato: b.tipo === "casa" ? b.formato : null,
    quartos: numero(b.quartos), banheiros: numero(b.banheiros), construtor: limpar(b.construtor),
    valor: numero(b.valor), metragem: numero(b.metragem), cidade: limpar(b.cidade), bairro: limpar(b.bairro),
    endereco: limpar(b.endereco), maps_url: limpar(b.maps_url),
    comissao_pct: numero(b.comissao_pct), observacoes: limpar(b.observacoes),
  });
  gravarCamposPortal(p.id, b, req.user, p.publicar_portais);
  gravarCamposCetro(p.id, b);
  gravarCamposFicha(p.id, b);
  res.json(comValores(db.prepare("SELECT * FROM produtos WHERE id=?").get(p.id), req.user));
});

/* O corretor fecha o negócio do imóvel que ELE captou (12/10/2026, pedido do
   Ali): "Vendido" no de venda, "Alugado" no de aluguel, e só a partir de
   publicado. A régua é o CAPTADOR, não quem cadastrou: a atendente pode
   cadastrar a captação de um corretor, e quem fechou foi ele. Desfazer, ou
   qualquer outra situação, continua sendo da supervisão — fechado, o imóvel
   sai do catálogo, do site e dos portais, e reabrir é decisão da gestão. */
export function corretorPodeFechar(user, p, status) {
  if (!p || p.captador_id !== user.id || p.status !== "ativo") return false;
  if (p.finalidade !== "aluguel" && p.valor_aluguel > 0) return status === "vendido" || status === "alugado";
  return status === (p.finalidade === "aluguel" ? "alugado" : "vendido");
}

// Aprovação do produto enviado por corretor; supervisão muda qualquer situação.
r.post("/:id/status", (req, res) => {
  const permitidos = ["ativo", "reservado", "recusado", "vendido", "alugado", "inativo"];
  const { status } = req.body || {};
  if (!permitidos.includes(status)) return res.status(400).json({ error: "Situação inválida." });
  if (!supervisiona(req.user)) {
    const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
    if (!p) return res.status(404).json({ error: "Produto não encontrado" });
    if (!corretorPodeFechar(req.user, p, status))
      return res.status(403).json({ error: p.captador_id !== req.user.id
        ? "Só quem captou este imóvel (ou a gestão) pode marcar como " + (p.finalidade === "aluguel" ? "alugado." : "vendido.")
        : p.status !== "ativo" ? "O imóvel precisa estar publicado no catálogo."
        : `Este imóvel é de ${p.finalidade === "aluguel" ? "aluguel: marque como alugado." : "venda: marque como vendido."}` });
  }
  const info = db.prepare("UPDATE produtos SET status=? WHERE id=? AND org_id=?").run(status, req.params.id, req.user.org_id);
  if (!info.changes) return res.status(404).json({ error: "Produto não encontrado" });
  res.json({ ok: true, status });
});

// Apagar do catálogo é só de gestor e atendente. O corretor pode cadastrar e
// corrigir o que enviou, mas tirar produto do ar é decisão da gestão.
/* UNIDADES (CETRO 12.4): só de empreendimento e loteamento. Lê quem vê o
   imóvel; grava quem pode editar o cadastro. A lista vai INTEIRA. */
r.get("/:id/unidades", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado" });
  res.json({ unidades: unidadesDo(p.id), resumo: resumoDasUnidades(p.id) });
});
r.put("/:id/unidades", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado" });
  if (!podeEditar(req.user, p)) return res.status(403).json({ error: "Você não pode editar este produto." });
  if (!COM_UNIDADES.has(categoriaDe(p))) return res.status(409).json({ error: "Unidades existem só em empreendimento e loteamento." });
  const r2 = salvarUnidades(req.user.org_id, p.id, (req.body || {}).unidades);
  if (r2.erro) return res.status(400).json({ error: r2.erro });
  res.json({ ok: true, unidades: r2.unidades, resumo: resumoDasUnidades(p.id) });
});

r.delete("/:id", roles("adm", "sdr"), (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado" });
  for (const m of db.prepare("SELECT chave, variantes FROM produto_midias WHERE produto_id=?").all(p.id)) apagarArquivosDaMidia(m);
  db.prepare("DELETE FROM produto_midias WHERE produto_id=?").run(p.id);
  db.prepare("DELETE FROM produto_unidades WHERE produto_id=?").run(p.id);
  for (const d of db.prepare("SELECT url FROM produto_documentos WHERE produto_id=?").all(p.id)) { const c = chaveDaUrl(d.url); if (c) apagar(c).catch(() => {}); }
  db.prepare("DELETE FROM produto_documentos WHERE produto_id=?").run(p.id);
  db.prepare("DELETE FROM produtos WHERE id=?").run(p.id);
  res.json({ ok: true });
});

/* Confere produto + permissão + teto de mídia por tipo — usada pelas duas
   rotas de upload (foto/áudio em base64 e vídeo binário). Regra escrita duas
   vezes diverge (já custou caro neste projeto antes); ficou num lugar só.
   Devolve `null` depois de já ter respondido o erro. */
function podeReceberMidia(req, res, tipo) {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  // Produto inexistente dava "sem permissão", que mandava procurar o erro no
  // lugar errado. São coisas diferentes e a mensagem tem que dizer qual é.
  if (!p) { res.status(404).json({ error: "Imóvel não encontrado. Salve o cadastro antes de enviar as fotos." }); return null; }
  if (!podeEditar(req.user, p)) { res.status(403).json({ error: "Você não pode enviar mídia para este produto." }); return null; }
  const max = LIMITES[p.tipo][tipo];
  const jaTem = db.prepare("SELECT COUNT(*) n FROM produto_midias WHERE produto_id=? AND tipo=?").get(p.id, tipo).n;
  if (jaTem >= max) {
    res.status(409).json({ error: `Limite de ${max} ${tipo === "foto" ? "fotos" : "vídeo(s)"} por ${p.tipo} atingido.` });
    return null;
  }
  return { p, jaTem, max };
}

function gravarMidia({ p, jaTem, max, tipo, url, chave, campos = {} }) {
  const id = "m_" + randomUUID();
  db.prepare("INSERT INTO produto_midias (id,produto_id,tipo,url,chave,ordem,created_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, p.id, tipo, url, chave, jaTem, Date.now());
  const nomes = Object.keys(campos);
  if (nomes.length) db.prepare(`UPDATE produto_midias SET ${nomes.map(n => `${n}=@${n}`).join(",")} WHERE id=@id`).run({ ...campos, id });
  const todas = midiasDe(p.id);
  const midia = todas.find(m => m.id === id) || { id, tipo, url };
  return { ok: true, midia, restantes: max - jaTem - 1, capa_sugerida: sugestaoDeCapa(todas.filter(m => m.tipo === "foto")) };
}

// Upload de foto (e, historicamente, vídeo pequeno). O arquivo chega em
// base64 para não precisar de biblioteca de multipart — simples e suficiente
// para foto. Vídeo tem rota própria, logo abaixo — ver o comentário dela.
r.post("/:id/midias", async (req, res) => {
  const { mime, base64 } = req.body || {};
  if (!mime || !base64) return res.status(400).json({ error: "Envie o arquivo." });
  if (!tipoPermitido(mime)) return res.status(400).json({ error: "Formato não aceito. Use JPG, PNG, WEBP, MP4 ou MOV." });

  const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ""), "base64");
  const limite = limiteBytes(mime);
  if (buffer.length > limite)
    return res.status(413).json({ error: `Arquivo muito grande (${(buffer.length / 1048576).toFixed(1)} MB). O limite é ${Math.round(limite / 1048576)} MB.` });

  const tipo = ehVideo(mime) ? "video" : "foto";
  const alvo = podeReceberMidia(req, res, tipo);
  if (!alvo) return;

  try {
    /* Foto passa pelo tratamento automático: original limpo (girado, sem a
       localização do celular), versões leves e avisos — `services/fotos.js`. */
    if (tipo === "foto") {
      const { url, chave, campos } = await guardarFotoTratada({ buffer, mime, prefixo: `produtos/${alvo.p.id}` });
      return res.json(gravarMidia({ ...alvo, tipo, url, chave, campos }));
    }
    const { url, chave } = await salvar({ buffer, mime, prefixo: `produtos/${alvo.p.id}` });
    res.json(gravarMidia({ ...alvo, tipo, url, chave }));
  } catch (e) {
    /* "Tente de novo" não ajuda ninguém: se a causa é armazenamento mal
       configurado, tentar de novo dá o mesmo erro para sempre. Devolvemos o
       motivo real — quem lê é o gestor, não o cliente final. */
    console.error("[produtos] falha ao salvar mídia:", e.message);
    res.status(500).json({ error: "Não consegui guardar o arquivo: " + e.message,
      onde: modoArmazenamento() });
  }
});

/* VÍDEO DE IMÓVEL, à parte — travado em 30 MB e sem converter HEVC até
   23/09/2026 (achado ao investigar "vídeo não carrega na sessão de
   imóveis"). Esta rota nasceu junto com a de conversa
   (`POST /leads/:id/anexo/video`, `messages.routes.js`) mas o upload de
   PRODUTO ficou parado no desenho antigo: base64 dentro do JSON, preso ao
   teto de `limiteBytes()` (30 MB) pensado para foto/áudio de conversa — e
   vídeo de celular hoje passa disso com frequência. O corretor selecionava
   um vídeo de 60-150 MB, o navegador lia e codificava o arquivo inteiro
   antes de mandar (minutos em 4G), e só no fim vinha o 413 — indistinguível
   de "trava e não vai".

   Mesmo desenho da rota de conversa, pelo mesmo motivo (ver o comentário
   longo lá): `express.raw()` só nesta rota, corpo cru sem base64, sem
   `JSON.parse` de string gigante travando o processo (Node é de uma thread
   só). `mime` vai na query — aqui o corpo é só o arquivo. */
r.post("/:id/midias/video", express.raw({ limit: `${LIMITE_VIDEO_MB + 5}mb`, type: () => true }), async (req, res) => {
  const mime = String(req.query.mime || "video/mp4");
  if (!ehVideo(mime)) return res.status(400).json({ error: "Esta rota é só para vídeo." });

  const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
  if (buffer.length > limiteVideoBinario())
    return res.status(413).json({ error: `O vídeo passa do limite de ${LIMITE_VIDEO_MB} MB.` });

  const alvo = podeReceberMidia(req, res, "video");
  if (!alvo) return;

  /* HEVC (padrão do iPhone) vira H.264 antes de salvar — o mesmo motivo da
     rota de conversa: o CRM sempre aceitou o arquivo, quem recusa em
     silêncio é o WhatsApp do outro lado quando o corretor manda o imóvel
     pro cliente (`POST /leads/:id/produto`, que envia esta mídia crua). */
  let bufferFinal = buffer, mimeFinal = mime;
  try {
    const processado = await garantirH264(buffer);
    bufferFinal = processado.buffer; mimeFinal = processado.mime;
  } catch (e) {
    return res.status(422).json({ error: e.message });
  }

  try {
    const { url, chave } = await salvar({ buffer: bufferFinal, mime: mimeFinal, prefixo: `produtos/${alvo.p.id}` });
    res.json(gravarMidia({ ...alvo, tipo: "video", url, chave }));
  } catch (e) {
    console.error("[produtos] falha ao salvar vídeo:", e.message);
    res.status(500).json({ error: "Não consegui guardar o vídeo: " + e.message, onde: modoArmazenamento() });
  }
});

/* Pôr uma foto como capa: ela vai para o primeiro lugar e as outras descem
   uma posição, na ordem em que estavam. A capa é a foto que abre o card no
   site e leva a legenda no WhatsApp — por isso quem decide é quem pode editar
   o imóvel; o tratamento automático só sugere. */
r.post("/:id/midias/:midiaId/capa", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!podeEditar(req.user, p)) return res.status(403).json({ error: "Sem permissão." });
  const fotos = db.prepare("SELECT id FROM produto_midias WHERE produto_id=? AND tipo='foto' ORDER BY ordem, created_at").all(p.id);
  if (!fotos.some(f => f.id === req.params.midiaId)) return res.status(404).json({ error: "Foto não encontrada" });
  const nova = [req.params.midiaId, ...fotos.map(f => f.id).filter(id => id !== req.params.midiaId)];
  const upd = db.prepare("UPDATE produto_midias SET ordem=? WHERE id=?");
  db.transaction(() => nova.forEach((id, i) => upd.run(i, id)))();
  res.json(comValores(db.prepare("SELECT * FROM produtos WHERE id=?").get(p.id)));
});

r.delete("/:id/midias/:midiaId", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!podeEditar(req.user, p)) return res.status(403).json({ error: "Sem permissão." });
  const m = db.prepare("SELECT * FROM produto_midias WHERE id=? AND produto_id=?").get(req.params.midiaId, p.id);
  if (!m) return res.status(404).json({ error: "Mídia não encontrada" });
  apagarArquivosDaMidia(m);
  db.prepare("DELETE FROM produto_midias WHERE id=?").run(m.id);
  res.json({ ok: true, capa_sugerida: sugestaoDeCapa(midiasDe(p.id).filter(x => x.tipo === "foto")) });
});

/* Legenda e planta de uma foto (27/11/2026, protótipo CETRO). A legenda vai
   ao site como texto da foto; a planta aparece à parte, em "Plantas". */
r.patch("/:id/midias/:midiaId", (req, res) => {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!podeEditar(req.user, p)) return res.status(403).json({ error: "Sem permissão." });
  const m = db.prepare("SELECT * FROM produto_midias WHERE id=? AND produto_id=?").get(req.params.midiaId, p.id);
  if (!m) return res.status(404).json({ error: "Mídia não encontrada" });
  if (req.body?.legenda !== undefined)
    db.prepare("UPDATE produto_midias SET legenda=? WHERE id=?").run(String(req.body.legenda || "").replace(/\s+/g, " ").trim().slice(0, 140) || null, m.id);
  if (req.body?.planta !== undefined && m.tipo === "foto")
    db.prepare("UPDATE produto_midias SET planta=? WHERE id=?").run(req.body.planta ? 1 : null, m.id);
  res.json(comValores(db.prepare("SELECT * FROM produtos WHERE id=?").get(p.id), req.user));
});

/* DOCUMENTOS DO IMÓVEL (27/11/2026, protótipo CETRO): matrícula, registro,
   autorização de venda. Internos: veem quem vê o proprietário (gestão, quem
   cadastrou, quem captou) — nunca o site, os portais ou o cliente. */
const LIMITE_DOC = 15 * 1048576;
const docPermitido = (mime) => /^image\/(jpeg|png|webp|heic|heif)$/.test(mime) || ehDocumento(mime);
const listarDocs = (id) => db.prepare(`SELECT d.id, d.nome, d.mime, d.tamanho, d.created_at, d.user_id, u.name AS de_quem
  FROM produto_documentos d LEFT JOIN users u ON u.id = d.user_id WHERE d.produto_id = ? ORDER BY d.created_at DESC`).all(id);
function docsAcesso(req, res) {
  const p = db.prepare("SELECT * FROM produtos WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!p) { res.status(404).json({ error: "Produto não encontrado" }); return null; }
  if (!veDono(req.user, p)) { res.status(403).json({ error: "Os documentos do imóvel são da gestão e de quem captou." }); return null; }
  return p;
}
r.get("/:id/documentos", (req, res) => { const p = docsAcesso(req, res); if (p) res.json({ documentos: listarDocs(p.id) }); });
r.post("/:id/documentos", async (req, res) => {
  const p = docsAcesso(req, res); if (!p) return;
  const { nome, mime, base64 } = req.body || {};
  if (!docPermitido(String(mime || ""))) return res.status(400).json({ error: "Dá para anexar PDF, Word, Excel, foto, texto e ZIP." });
  const buffer = Buffer.from(String(base64 || "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
  if (buffer.length > LIMITE_DOC) return res.status(413).json({ error: "O arquivo passa do limite de 15 MB." });
  if (db.prepare("SELECT COUNT(*) n FROM produto_documentos WHERE produto_id=?").get(p.id).n >= 30) return res.status(400).json({ error: "Este imóvel já tem 30 documentos." });
  try {
    const { url } = await salvar({ buffer, mime, prefixo: "documentos-imovel" });
    db.prepare(`INSERT INTO produto_documentos (id,org_id,produto_id,nome,mime,tamanho,url,user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run("pd_" + randomUUID(), p.org_id, p.id, String(nome || "documento").replace(/[\r\n"\\/]/g, "").slice(0, 120) || "documento", mime, buffer.length, url, req.user.id, Date.now());
    res.json({ ok: true, documentos: listarDocs(p.id) });
  } catch (e) { console.error("[documentos do imóvel]", e.message); res.status(502).json({ error: "Não consegui guardar o arquivo." }); }
});
r.get("/:id/documentos/:did/baixar", async (req, res) => {
  const p = docsAcesso(req, res); if (!p) return;
  const d = db.prepare("SELECT * FROM produto_documentos WHERE id=? AND produto_id=?").get(req.params.did, p.id);
  if (!d) return res.status(404).json({ error: "Arquivo não encontrado." });
  try {
    const buffer = await bytesParaBaixar(d.url);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", d.mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${d.nome.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(d.nome)}`);
    res.send(buffer);
  } catch (e) { res.status(502).json({ error: "Não consegui buscar o arquivo." }); }
});
r.delete("/:id/documentos/:did", (req, res) => {
  const p = docsAcesso(req, res); if (!p) return;
  const d = db.prepare("SELECT * FROM produto_documentos WHERE id=? AND produto_id=?").get(req.params.did, p.id);
  if (!d) return res.status(404).json({ error: "Arquivo não encontrado." });
  db.prepare("DELETE FROM produto_documentos WHERE id=?").run(d.id);
  const c = chaveDaUrl(d.url); if (c) apagar(c).catch(() => {});
  res.json({ ok: true, documentos: listarDocs(p.id) });
});

export default r;
