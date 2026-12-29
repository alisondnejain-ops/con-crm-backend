/* CARTAS DE CRÉDITO (29/12/2026, pedido do Ali para a ML, da Maíra): o
   catálogo do correspondente bancário, no lugar dos imóveis. Cada carta é uma
   cota de consórcio à venda: o crédito, a parcela, o prazo e se já está
   contemplada (o crédito já pode ser usado) ou não.

   O que é interno nunca sai para o site: observações e quem cadastrou. O site
   lê só `publica()`. */
import db from "../db.js";
import { randomUUID } from "node:crypto";

export const TIPOS_CARTA = { imovel: "Imóvel", veiculo: "Veículo", pesado: "Pesados", servico: "Serviços" };
export const SITUACOES_CARTA = { disponivel: "Disponível", reservada: "Reservada", vendida: "Vendida", inativa: "Inativa" };

const texto = (v, max) => { const t = String(v ?? "").trim(); return t ? t.slice(0, max) : null; };
function numero(v, nome, { inteiro = false, max = 1e10 } = {}) {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[R$\s.]/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${nome} inválido.`);
  return inteiro ? Math.round(n) : Math.round(n * 100) / 100;
}

const linha = (orgId, id) => db.prepare("SELECT * FROM cartas_credito WHERE id = ? AND org_id = ?").get(id, orgId);

export function listarCartas(orgId) {
  return db.prepare(`SELECT * FROM cartas_credito WHERE org_id = ?
    ORDER BY CASE situacao WHEN 'disponivel' THEN 0 WHEN 'reservada' THEN 1 ELSE 2 END, destaque DESC, criado_em DESC`).all(orgId);
}

/* Cria (sem id) ou edita (com id). Devolve a carta ou lança Error com a frase. */
export function salvarCarta(orgId, userId, b = {}, id = null) {
  const atual = id ? linha(orgId, id) : null;
  if (id && !atual) { const e = new Error("Carta não encontrada."); e.status = 404; throw e; }
  const c = { ...(atual || { tipo: "imovel", contemplada: 0, situacao: "disponivel", publicar_site: 1, destaque: 0 }) };
  if ("tipo" in b) { if (!TIPOS_CARTA[b.tipo]) throw new Error("Tipo de carta inválido."); c.tipo = b.tipo; }
  if ("situacao" in b) { if (!SITUACOES_CARTA[b.situacao]) throw new Error("Situação inválida."); c.situacao = b.situacao; }
  for (const [k, max] of [["codigo", 30], ["administradora", 80], ["grupo", 30], ["cota", 30], ["descricao", 1500], ["observacoes", 2000]])
    if (k in b) c[k] = texto(b[k], max);
  for (const [k, nome, op] of [["credito", "Valor do crédito", {}], ["parcela", "Valor da parcela", {}], ["entrada", "Valor de entrada", {}],
    ["taxa_adm", "Taxa de administração", { max: 100 }], ["prazo", "Prazo", { inteiro: true, max: 600 }], ["pagas", "Parcelas pagas", { inteiro: true, max: 600 }]]) {
    const n = numero(b[k], nome, op); if (n !== undefined) c[k] = n;
  }
  for (const k of ["contemplada", "publicar_site", "destaque"]) if (k in b) c[k] = b[k] ? 1 : 0;
  if (!c.credito) throw new Error("Informe o valor do crédito.");
  if (c.prazo && c.pagas && c.pagas > c.prazo) throw new Error("Parcelas pagas não pode passar do prazo.");
  const agora = Date.now();
  if (atual) {
    db.prepare(`UPDATE cartas_credito SET codigo=@codigo, tipo=@tipo, administradora=@administradora, grupo=@grupo, cota=@cota, credito=@credito,
      parcela=@parcela, prazo=@prazo, pagas=@pagas, taxa_adm=@taxa_adm, entrada=@entrada, contemplada=@contemplada, situacao=@situacao,
      publicar_site=@publicar_site, destaque=@destaque, descricao=@descricao, observacoes=@observacoes, atualizado_em=@agora WHERE id=@id AND org_id=@org_id`)
      .run({ ...vazios(c), agora, id, org_id: orgId });
    return linha(orgId, id);
  }
  const novo = randomUUID();
  db.prepare(`INSERT INTO cartas_credito (id, org_id, codigo, tipo, administradora, grupo, cota, credito, parcela, prazo, pagas, taxa_adm, entrada,
    contemplada, situacao, publicar_site, destaque, descricao, observacoes, criado_por, criado_em, atualizado_em)
    VALUES (@id, @org_id, @codigo, @tipo, @administradora, @grupo, @cota, @credito, @parcela, @prazo, @pagas, @taxa_adm, @entrada,
    @contemplada, @situacao, @publicar_site, @destaque, @descricao, @observacoes, @criado_por, @agora, @agora)`)
    .run({ ...vazios(c), id: novo, org_id: orgId, criado_por: userId || null, agora });
  return linha(orgId, novo);
}
const vazios = (c) => {
  const o = {};
  for (const k of ["codigo", "tipo", "administradora", "grupo", "cota", "credito", "parcela", "prazo", "pagas", "taxa_adm", "entrada",
    "contemplada", "situacao", "publicar_site", "destaque", "descricao", "observacoes"]) o[k] = c[k] ?? null;
  return o;
};

export function apagarCarta(orgId, id) {
  return db.prepare("DELETE FROM cartas_credito WHERE id = ? AND org_id = ?").run(id, orgId).changes > 0;
}

/* O que o site mostra: lista branca, nunca a linha inteira. */
export function publica(c) {
  return { id: c.id, codigo: c.codigo || c.id.slice(0, 6).toUpperCase(), tipo: c.tipo, tipo_nome: TIPOS_CARTA[c.tipo] || "Crédito",
    administradora: c.administradora || null, grupo: c.grupo || null, credito: c.credito, parcela: c.parcela, prazo: c.prazo,
    pagas: c.pagas, restantes: c.prazo && c.pagas != null ? Math.max(0, c.prazo - c.pagas) : null, taxa_adm: c.taxa_adm,
    entrada: c.entrada, contemplada: !!c.contemplada, destaque: !!c.destaque, descricao: c.descricao || null };
}
/* O TEXTO QUE VAI PARA O CLIENTE NO WHATSAPP (29/12/2026, pedido do Ali:
   mandar a carta pelo Atender como se manda o anúncio de um imóvel). Sai só
   o que é público (`publica`): nunca a observação interna nem a cota.
   `*negrito*` é o do WhatsApp. */
const reais = (v) => "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
const ICONE_CARTA = { imovel: "🏠", veiculo: "🚗", pesado: "🚛", servico: "🛠️" };
export function textoDaCarta(linha) {
  const c = publica(linha);
  const l = [`${ICONE_CARTA[c.tipo] || "💳"} *Carta de crédito · ${c.tipo_nome}*${c.contemplada ? " · *Contemplada*" : ""}`, ""];
  if (c.credito) l.push(`💰 Crédito: *${reais(c.credito)}*`);
  if (c.parcela) l.push(`📅 Parcela: ${reais(c.parcela)}${c.prazo ? ` em ${c.prazo} meses` : ""}`);
  else if (c.prazo) l.push(`📅 Prazo: ${c.prazo} meses`);
  if (c.contemplada && c.pagas != null) l.push(`✅ ${c.pagas} parcela(s) paga(s)${c.restantes != null ? `, faltam ${c.restantes}` : ""}`);
  if (c.entrada) l.push(`🔑 Entrada para assumir: ${reais(c.entrada)}`);
  if (c.taxa_adm != null) l.push(`📊 Taxa de administração: ${String(c.taxa_adm).replace(".", ",")}%`);
  if (c.administradora) l.push(`🏦 ${c.administradora}`);
  if (c.descricao) l.push("", c.descricao);
  l.push("", `Código ${c.codigo}`);
  return l.join("\n");
}

export function cartasDoSite(orgId) {
  return db.prepare(`SELECT * FROM cartas_credito WHERE org_id = ? AND situacao = 'disponivel' AND publicar_site = 1
    ORDER BY destaque DESC, contemplada DESC, credito ASC`).all(orgId).map(publica);
}
