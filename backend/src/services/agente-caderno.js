/* O CADERNO DA AGENTE ADMINISTRATIVA (01/01/2027, pedido do Ali para o Grupo
   empresa de obra: a assistente saiu, e uma agente no WhatsApp recebe a foto da nota
   manual, lança, controla gastos e manda o relatório do dia).

   Aqui moram as REGRAS DO DINHEIRO, sem IA nenhuma. A IA (services/
   agente-admin.js) lê a foto e conversa; quem faz conta, decide o que falta,
   lança e soma é este arquivo. É de propósito: modelo de linguagem erra
   conta, e erro de conta em relatório de caixa ninguém percebe.

   O CAMINHO DE UM LANÇAMENTO
     rascunho → (falta algo? pergunta) → cartão para conferir → "ok" da pessoa
     → lançamento. A IA NÃO TEM como lançar: só o "ok", lido por código, lança.

   CORRIGIR NÃO APAGA. Correção e cancelamento também passam por rascunho e
   "ok", e o antes/depois fica em `agente_historico`.

   O DIA DO RELATÓRIO (`dia`) é gravado na hora do lançamento: depois do
   horário do relatório, vai para o dia seguinte. Gravado, e não calculado na
   leitura, para nada cair no vão: nota mandada 16h50 e confirmada 17h10 entra
   no relatório seguinte, com o horário em que chegou.

   Dinheiro em centavos inteiros. Fuso: o da operação (Petrolina, Juazeiro). */
import { randomUUID } from "crypto";
import db from "../db.js";
import { normalizePhone } from "./telefone.js";
import { caixaDeDinheiro, clientePorNome, espelhar, obrasDoCliente, saldoDo } from "./financeiro.js";

export class ErroAgente extends Error { constructor(status, m) { super(m); this.status = status; } }

export const MATERIAIS_PADRAO = ["Areia média", "Brita 12", "Brita 19", "Aterro", "Pó de brita"].map(nome => ({ nome, preco: null }));
export const FORMAS = { dinheiro: "dinheiro", pix: "Pix", cartao: "cartão da empresa", prazo: "a prazo" };
const FORMA_VENDA = { ...FORMAS, cartao: "cartão" };
const TIPOS = ["venda", "recebimento", "gasto", "retirada"];
const FUSO = "America/Recife";

/* ===== datas e dinheiro ===== */
export const diaDe = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: FUSO });
export const horaDe = (t = Date.now()) => new Date(t).toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const somarDias = (dia, n) => new Date(Date.parse(dia + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export const diaBR = (dia) => dia ? dia.split("-").reverse().join("/") : "";
export const dataValida = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) && !Number.isNaN(Date.parse(d + "T12:00:00Z")) && somarDias(d, 0) === d;
export const reais = (c) => (c < 0 ? "-" : "") + "R$ " + (Math.abs(c) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const qtd = (n) => String(Math.round(n * 1000) / 1000).replace(".", ",");
const semAcento = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const ler = (t, padrao) => { try { return JSON.parse(t) ?? padrao; } catch { return padrao; } };
const texto = (v, max = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/* ===== configuração ===== */
export const contaTemAgente = (orgId) => !!db.prepare("SELECT agente_admin FROM orgs WHERE id = ?").get(orgId)?.agente_admin;
export function liberarAgente(orgId, liberada) {
  db.prepare("UPDATE orgs SET agente_admin = ? WHERE id = ?").run(liberada ? 1 : null, orgId);
  if (liberada) db.prepare("INSERT OR IGNORE INTO agente_config (org_id, materiais, updated_at) VALUES (?,?,?)")
    .run(orgId, JSON.stringify(MATERIAIS_PADRAO), Date.now());
}
export function configDe(orgId) {
  const c = db.prepare("SELECT * FROM agente_config WHERE org_id = ?").get(orgId);
  if (!c) return null;
  return { ...c, ligada: !!c.ligada, frete_ida_volta: !!c.frete_ida_volta, autorizados: ler(c.autorizados, []), materiais: ler(c.materiais, []) };
}
export const agenteLigada = (orgId) => contaTemAgente(orgId) && !!configDe(orgId)?.ligada;
export const autorizado = (cfg, phone) => (cfg?.autorizados || []).find(a => a.telefone === normalizePhone(phone, { comCodigo: true })) || null;

const centavos = (v, campo) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e8) throw new ErroAgente(400, `O valor de ${campo} não é válido.`);
  return Math.round(n * 100);
};

/* Recebe valores em REAIS (é o que a tela e a IA escrevem) e grava em centavos. */
export function salvarConfig(orgId, b = {}, agora = Date.now()) {
  const c = configDe(orgId);
  if (!c) throw new ErroAgente(404, "Esta conta não tem a agente administrativa.");
  const n = { ...c };
  if (b.autorizados !== undefined) {
    if (!Array.isArray(b.autorizados) || b.autorizados.length > 10) throw new ErroAgente(400, "Informe até 10 pessoas autorizadas.");
    n.autorizados = b.autorizados.map(a => {
      const nome = texto(a?.nome, 60), telefone = normalizePhone(a?.telefone);
      if (!nome) throw new ErroAgente(400, "Escreva o nome de cada pessoa autorizada.");
      if (telefone.length < 12) throw new ErroAgente(400, `O WhatsApp de ${nome} está incompleto. Use DDD e número.`);
      return { nome, telefone, relatorio: !!a.relatorio };
    });
    if (new Set(n.autorizados.map(a => a.telefone)).size !== n.autorizados.length) throw new ErroAgente(400, "O mesmo WhatsApp aparece duas vezes.");
  }
  if (b.materiais !== undefined) {
    if (!Array.isArray(b.materiais) || b.materiais.length > 60) throw new ErroAgente(400, "Lista de materiais inválida.");
    n.materiais = b.materiais.map(m => ({ nome: texto(m?.nome, 60), preco: centavos(m?.preco, "material") || null }));
    if (n.materiais.some(m => !m.nome)) throw new ErroAgente(400, "Escreva o nome de cada material.");
    if (new Set(n.materiais.map(m => semAcento(m.nome))).size !== n.materiais.length) throw new ErroAgente(400, "Há um material repetido.");
  }
  if (b.frete_km !== undefined) n.frete_km = centavos(b.frete_km, "frete") || null;
  if (b.frete_ida_volta !== undefined) n.frete_ida_volta = !!b.frete_ida_volta;
  if (b.relatorio_hora !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.relatorio_hora)) throw new ErroAgente(400, "Horário do relatório inválido.");
    n.relatorio_hora = b.relatorio_hora;
  }
  if (b.grupo_id !== undefined) {
    if (b.grupo_id && !grupoDoRelatorio(orgId, b.grupo_id)) throw new ErroAgente(400, "Grupo não encontrado.");
    n.grupo_id = b.grupo_id || null;
  }
  if (b.relatorio_destino !== undefined) n.relatorio_destino = b.relatorio_destino === "grupo" ? "grupo" : "pessoas";
  if (n.relatorio_destino === "grupo" && !n.grupo_id) throw new ErroAgente(400, "Escolha o grupo que recebe o relatório.");
  if (b.caixa_inicial !== undefined) {
    const v = centavos(b.caixa_inicial, "dinheiro no caixa");
    /* Contar o caixa de novo recomeça a conta a partir do que ainda vai ser
       relatado: o que já foi contado está dentro do valor informado. */
    if (v !== c.caixa_inicial || b.recontar) { n.caixa_inicial = v; n.caixa_desde = v === null ? null : agora; }
  }
  if (b.ligada !== undefined) n.ligada = !!b.ligada;
  if (n.ligada && !n.autorizados.length) throw new ErroAgente(400, "Informe quem pode mandar notas antes de ligar.");
  if (n.ligada && n.relatorio_destino === "pessoas" && !n.autorizados.some(a => a.relatorio)) throw new ErroAgente(400, "Escolha quem recebe o relatório.");
  /* Ao ligar, o primeiro relatório é o próximo horário: sem isto, ligar às 20h
     mandaria na hora um relatório vazio. */
  if (n.ligada && !c.ligada) n.ultimo_relatorio_dia = somarDias(diaDoLancamento(n, agora), -1);
  db.prepare(`UPDATE agente_config SET ligada=?, autorizados=?, materiais=?, frete_km=?, frete_ida_volta=?, relatorio_hora=?,
    relatorio_destino=?, grupo_id=?, caixa_inicial=?, caixa_desde=?, ultimo_relatorio_dia=?, updated_at=? WHERE org_id=?`)
    .run(n.ligada ? 1 : 0, JSON.stringify(n.autorizados), JSON.stringify(n.materiais), n.frete_km, n.frete_ida_volta ? 1 : 0, n.relatorio_hora,
      n.relatorio_destino, n.grupo_id, n.caixa_inicial, n.caixa_desde, n.ultimo_relatorio_dia, agora, orgId);
  return configDe(orgId);
}

// Só grupo do número da casa: é por ele que a agente fala.
export const gruposDaCasa = (orgId) => db.prepare(`SELECT g.id, g.nome, g.jid FROM wa_grupos g JOIN canais c ON c.id = g.canal_id
  WHERE g.org_id = ? AND c.tipo = 'imobiliaria' ORDER BY g.ultima_em DESC LIMIT 200`).all(orgId);
export const grupoDoRelatorio = (orgId, id) => gruposDaCasa(orgId).find(g => g.id === id) || null;

/* Em que relatório entra o que for lançado agora. */
export function diaDoLancamento(cfg, agora = Date.now()) {
  const hoje = diaDe(agora);
  const jaFechou = horaDe(agora) >= cfg.relatorio_hora || (cfg.ultimo_relatorio_dia && cfg.ultimo_relatorio_dia >= hoje);
  return jaFechou ? somarDias(hoje, 1) : hoje;
}

/* ===== rascunho ===== */
function acharMaterial(cfg, nome) {
  const n = semAcento(nome);
  if (!n) return null;
  const exato = cfg.materiais.find(m => semAcento(m.nome) === n);
  if (exato) return exato;
  const perto = cfg.materiais.filter(m => semAcento(m.nome).includes(n) || n.includes(semAcento(m.nome)));
  return perto.length === 1 ? perto[0] : null;
}

/* Junta o que a IA leu agora com o que o rascunho já tinha. Campo que não veio
   fica como estava; nulo apaga. Tudo é conferido: a IA escreve, não manda. */
export function juntarDados(cfg, atual, novo, agora = Date.now()) {
  const d = { ...atual };
  const tem = (k) => Object.prototype.hasOwnProperty.call(novo, k) && novo[k] !== undefined;
  if (tem("tipo")) {
    if (!TIPOS.includes(novo.tipo)) throw new ErroAgente(400, "tipo precisa ser venda, recebimento, gasto ou retirada");
    d.tipo = novo.tipo;
  }
  for (const k of ["cliente", "recibo", "motorista", "placa", "obra", "descricao"]) if (tem(k)) d[k] = texto(novo[k]) || null;
  if (tem("categoria")) d.categoria = texto(novo.categoria, 40) || null;
  for (const k of ["frete", "total_nota", "valor"]) if (tem(k)) d[k] = centavos(novo[k], k);
  if (tem("km")) { const n = novo.km === null ? null : Number(novo.km); if (n !== null && !(n > 0 && n < 5000)) throw new ErroAgente(400, "km inválido"); d.km = n; }
  if (tem("km_nao_sei")) d.km_nao_sei = !!novo.km_nao_sei;
  if (tem("centro")) d.centro = novo.centro === "obra" ? "obra" : novo.centro === "jazida" ? "jazida" : null;
  if (tem("forma")) {
    if (novo.forma !== null && !FORMAS[novo.forma]) throw new ErroAgente(400, "forma precisa ser dinheiro, pix, cartao ou prazo");
    d.forma = novo.forma;
    if (d.forma !== "prazo") d.vencimento = null;
  }
  if (tem("prazo_dias") && novo.prazo_dias !== null) {
    const n = Number(novo.prazo_dias);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new ErroAgente(400, "prazo_dias inválido");
    d.vencimento = somarDias(diaDe(agora), n);
  }
  for (const k of ["vencimento", "data_nota"]) if (tem(k)) {
    if (novo[k] !== null && !dataValida(novo[k])) throw new ErroAgente(400, `${k} precisa ser uma data AAAA-MM-DD`);
    d[k] = novo[k];
  }
  if (tem("venda_numero")) { const n = Number(novo.venda_numero); d.venda_numero = Number.isInteger(n) && n > 0 ? n : null; }
  if (tem("itens")) {
    if (!Array.isArray(novo.itens) || novo.itens.length > 20) throw new ErroAgente(400, "itens inválidos");
    d.itens = novo.itens.map(i => {
      const q = i?.quantidade === null || i?.quantidade === undefined ? null : Number(i.quantidade);
      if (q !== null && !(q > 0 && q < 100000)) throw new ErroAgente(400, "quantidade inválida");
      const m = acharMaterial(cfg, i?.material);
      return { material: m ? m.nome : texto(i?.material, 60) || null, quantidade: q, preco: centavos(i?.preco_unitario, "preço") || null };
    });
  }
  /* A dúvida vale até a pessoa responder: a atualização que não repete a
     dúvida a encerra. Sem isto o rascunho ficaria preso para sempre. */
  d.duvidas = Array.isArray(novo.duvidas) ? novo.duvidas.map(t => texto(t, 200)).filter(Boolean).slice(0, 5) : [];
  return d;
}

/* O que o escritório recebeu pela tela do Financeiro também abate a venda. */
const saldoDaVenda = (v, ignorar = null) => v.valor - (db.prepare(`SELECT COALESCE(SUM(valor),0) s FROM agente_lancamentos
  WHERE org_id = ? AND venda_id = ? AND status = 'valendo' AND id <> ?`).get(v.org_id, v.id, ignorar || "").s)
  - db.prepare(`SELECT COALESCE(SUM(m.quita),0) s FROM fin_movimentos m JOIN fin_parcelas p ON p.id = m.parcela_id JOIN fin_contas c ON c.id = p.conta_id
    WHERE c.org_id = ? AND c.origem_id = ? AND m.origem <> 'agente'`).get(v.org_id, v.id).s;
export const lancamentoPorNumero = (orgId, numero) => db.prepare("SELECT * FROM agente_lancamentos WHERE org_id = ? AND numero = ?").get(orgId, Number(numero)) || null;

/* O que falta, o que merece aviso e quanto dá. É a única conta do sistema. */
export function avaliar(orgId, cfg, dados, { lancamentoId = null, rascunhoId = null, agora = Date.now() } = {}) {
  const d = { ...dados }, falta = [], avisos = [];
  const fim = (valor) => ({ dados: d, falta: [...falta, ...(d.duvidas || [])], avisos, valor });
  if (!d.tipo) { falta.push("Isso é uma venda, um gasto, um recebimento ou material para obra do grupo?"); return fim(0); }
  if (!d.centro) d.centro = d.tipo === "retirada" ? "obra" : "jazida";

  if (d.tipo === "venda" || d.tipo === "retirada") {
    if (!d.itens?.length) falta.push("Qual foi o material e a quantidade em m³?");
    d.itens = (d.itens || []).map(i => {
      const m = acharMaterial(cfg, i.material);
      if (!i.material) falta.push("Qual foi o material?");
      else if (!m) falta.push(`Não achei "${i.material}" na lista. É qual destes: ${cfg.materiais.map(x => x.nome).join(", ")}?`);
      if (!i.quantidade) falta.push(`Quantos m³${i.material ? " de " + i.material : ""}?`);
      if (d.tipo === "retirada") return { ...i, preco: null };
      if (!i.preco && m?.preco) return { ...i, preco: m.preco, da_tabela: true };
      if (!i.preco) falta.push(`Qual o preço do m³${i.material ? " de " + i.material : ""}?`);
      else if (!i.da_tabela && m?.preco && m.preco !== i.preco) avisos.push(`O m³ de ${m.nome} está a ${reais(i.preco)}, e na tabela é ${reais(m.preco)}.`);
      return i;
    });
  }
  if (d.tipo === "retirada") {
    if (!d.obra) falta.push("Para qual obra foi o material?");
    return fim(0);
  }
  if (d.tipo === "venda") {
    const material = d.itens.reduce((s, i) => s + Math.round((i.quantidade || 0) * (i.preco || 0)), 0);
    if (d.km && (d.frete === null || d.frete === undefined) && cfg.frete_km) {
      d.frete = Math.round(d.km * cfg.frete_km * (cfg.frete_ida_volta ? 2 : 1)); d.frete_calculado = true;
    }
    const frete = d.frete || 0, soma = material + frete;
    d.material_total = material;
    const itensOk = d.itens.length && d.itens.every(i => i.quantidade && i.preco);
    if (itensOk && d.total_nota && Math.abs(d.total_nota - soma) > 5) {
      const dif = d.total_nota - soma;
      const conta = d.itens.map(i => `${qtd(i.quantidade)} x ${reais(i.preco)}`).join(" + ") + (frete ? ` + frete ${reais(frete)}` : "");
      falta.push(dif > 0 && !frete
        ? `A conta não fecha: ${conta} dá ${reais(soma)}, e a nota diz ${reais(d.total_nota)}. A diferença de ${reais(dif)} é frete?`
        : `A conta não fecha: ${conta} dá ${reais(soma)}, e a nota diz ${reais(d.total_nota)}. Qual é o certo?`);
    } else if (frete && !d.km && !d.km_nao_sei) falta.push("Quantos quilômetros rodou esse frete?");
    if (!d.cliente) falta.push("Quem é o cliente?");
    // No Financeiro toda entrada é de uma obra do cliente. Só pergunta quando há mais de uma.
    if (d.cliente && !d.obra) { const c = clientePorNome(orgId, d.cliente), o = c ? obrasDoCliente(orgId, c.id) : []; if (o.length > 1) falta.push(`É para qual obra de ${c.nome}: ${o.map(x => x.nome).join(", ")}?`); }
    if (!d.forma) falta.push("Como foi o pagamento: dinheiro, Pix, cartão ou a prazo?");
    if (d.forma === "prazo" && !d.vencimento) falta.push("Para qual data ficou o pagamento?");
    if (d.recibo) {
      const rep = db.prepare("SELECT numero, dia FROM agente_lancamentos WHERE org_id = ? AND recibo = ? AND status = 'valendo' AND id <> ? LIMIT 1").get(orgId, d.recibo, lancamentoId || "");
      if (rep) avisos.push(`O recibo ${d.recibo} JÁ FOI LANÇADO (lançamento ${rep.numero}, ${diaBR(rep.dia)}). Confira antes de dar o ok.`);
      else if (db.prepare("SELECT dados FROM agente_rascunhos WHERE org_id = ? AND status = 'aberto' AND operacao = 'novo' AND id <> ?").all(orgId, rascunhoId || "")
        .some(r => ler(r.dados, {}).recibo === d.recibo)) avisos.push(`O recibo ${d.recibo} está em outra nota que ainda espera o seu ok.`);
    }
    if (d.vencimento && d.vencimento < diaDe(agora)) avisos.push(`A data combinada (${diaBR(d.vencimento)}) já passou.`);
    return fim(soma);
  }
  if (!d.valor) falta.push("Qual foi o valor?");
  if (d.forma === "prazo") { d.forma = null; }
  if (d.tipo === "gasto") {
    if (!d.descricao) falta.push("Esse gasto foi com o quê?");
    if (!d.forma) falta.push("Pagou como: dinheiro do caixa, Pix ou cartão da empresa?");
    return fim(d.valor || 0);
  }
  // recebimento de venda a prazo
  const abertas = aReceber(orgId, lancamentoId);
  let v = d.venda_numero ? abertas.find(x => x.numero === d.venda_numero) : null;
  if (!v && !d.venda_numero && d.cliente) {
    const dele = abertas.filter(x => semAcento(x.cliente).includes(semAcento(d.cliente)));
    if (dele.length === 1) { v = dele[0]; d.venda_numero = v.numero; }
  }
  if (!v) {
    falta.push(abertas.length
      ? `Esse recebimento é de qual venda a prazo?\n${abertas.slice(0, 10).map(x => `   ${x.numero} · ${x.cliente} · falta ${reais(x.saldo)} · para ${diaBR(x.vencimento)}`).join("\n")}`
      : "Não tenho nenhuma venda a prazo em aberto. Esse dinheiro é de uma venda nova?");
  } else {
    d.cliente = v.cliente;
    if (d.valor > v.saldo) falta.push(`O valor é maior que o que falta da venda ${v.numero} (${reais(v.saldo)}). Qual é o certo?`);
    else if (d.valor && d.valor < v.saldo) avisos.push(`Pagamento parcial: ainda ficam ${reais(v.saldo - d.valor)} da venda ${v.numero}.`);
  }
  if (!d.forma) falta.push("Ele pagou como: dinheiro, Pix ou cartão?");
  return fim(d.valor || 0);
}

export function aReceber(orgId, ignorarRecebimento = null) {
  return db.prepare("SELECT * FROM agente_lancamentos WHERE org_id = ? AND tipo = 'venda' AND forma = 'prazo' AND status = 'valendo' ORDER BY vencimento, numero").all(orgId)
    .map(v => ({ id: v.id, numero: v.numero, cliente: v.cliente, vencimento: v.vencimento, valor: v.valor, saldo: saldoDaVenda(v, ignorarRecebimento) }))
    .filter(v => v.saldo > 0);
}

const comDados = (r) => r && { ...r, dados: ler(r.dados, {}) };
export const rascunhosAbertos = (orgId, phone) => db.prepare("SELECT * FROM agente_rascunhos WHERE org_id = ? AND phone = ? AND status = 'aberto' ORDER BY created_at, numero").all(orgId, phone).map(comDados);
export const rascunhoPorNumero = (orgId, phone, numero) => rascunhosAbertos(orgId, phone).find(r => r.numero === Number(numero)) || null;

function criarRascunho(orgId, phone, { operacao = "novo", lancamentoId = null, dados, midiaUrl = null, enviadoEm }) {
  // O menor número livre: "ok 1", "ok 2" é mais fácil de digitar que um código comprido.
  const usados = new Set(rascunhosAbertos(orgId, phone).map(r => r.numero));
  let numero = 1; while (usados.has(numero)) numero++;
  const id = "ar_" + randomUUID();
  db.prepare(`INSERT INTO agente_rascunhos (id,org_id,numero,phone,operacao,lancamento_id,dados,midia_url,enviado_em,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, orgId, numero, phone, operacao, lancamentoId, JSON.stringify(dados), midiaUrl, enviadoEm, Date.now());
  return rascunhoPorNumero(orgId, phone, numero);
}

/* Cria ou atualiza. `rascunho` é o número do rascunho aberto; `lancamento`, o
   número de um lançamento já feito que a pessoa quer corrigir. */
export function anotar(orgId, phone, entrada, { midiaUrl = null, enviadoEm = Date.now() } = {}) {
  const cfg = configDe(orgId);
  const { rascunho, lancamento, ...campos } = entrada || {};
  if (rascunho) {
    const r = rascunhoPorNumero(orgId, phone, rascunho);
    if (!r) throw new ErroAgente(404, `não existe rascunho ${rascunho} aberto`);
    if (r.operacao === "cancelamento") throw new ErroAgente(400, "este rascunho é um cancelamento; descarte-o e corrija o lançamento");
    const dados = juntarDados(cfg, r.dados, campos);
    db.prepare("UPDATE agente_rascunhos SET dados = ?, midia_url = COALESCE(midia_url, ?), mostrado_em = NULL WHERE id = ?").run(JSON.stringify(dados), midiaUrl, r.id);
    return rascunhoPorNumero(orgId, phone, r.numero);
  }
  if (lancamento) {
    const l = lancamentoPorNumero(orgId, lancamento);
    if (!l || l.status !== "valendo") throw new ErroAgente(404, `não existe lançamento ${lancamento} valendo`);
    if (campos.tipo && campos.tipo !== l.tipo) throw new ErroAgente(400, "o tipo de um lançamento não muda: cancele este e faça outro");
    const base = ler(l.dados, {});
    /* Corrigir quantidade, preço ou frete muda o total: o da nota antiga não
       pode continuar cobrando a conta velha. */
    if (campos.total_nota === undefined && ["itens", "frete", "km"].some(k => campos[k] !== undefined)) base.total_nota = null;
    if (campos.km !== undefined && campos.frete === undefined && base.frete_calculado) base.frete = null;
    return criarRascunho(orgId, phone, { operacao: "correcao", lancamentoId: l.id, dados: juntarDados(cfg, base, campos), midiaUrl, enviadoEm });
  }
  return criarRascunho(orgId, phone, { dados: juntarDados(cfg, {}, campos), midiaUrl, enviadoEm });
}

export function pedirCancelamento(orgId, phone, numero, motivo, { enviadoEm = Date.now() } = {}) {
  const l = lancamentoPorNumero(orgId, numero);
  if (!l || l.status !== "valendo") throw new ErroAgente(404, `não existe lançamento ${numero} valendo`);
  return criarRascunho(orgId, phone, { operacao: "cancelamento", lancamentoId: l.id, dados: { ...ler(l.dados, {}), motivo: texto(motivo, 200) || null, duvidas: [] }, enviadoEm });
}
export function descartar(orgId, phone, numero) {
  const r = rascunhoPorNumero(orgId, phone, numero);
  if (!r) throw new ErroAgente(404, `não existe rascunho ${numero} aberto`);
  db.prepare("UPDATE agente_rascunhos SET status = 'descartado' WHERE id = ?").run(r.id);
  return r;
}
export const marcarMostrado = (id, waId, agora = Date.now()) =>
  db.prepare("UPDATE agente_rascunhos SET mostrado_em = ?, mostrado_wa_id = COALESCE(?, mostrado_wa_id) WHERE id = ?").run(agora, waId || null, id);

/* O "ok" da pessoa. Confere tudo de novo (o mundo pode ter mudado entre o
   cartão e o ok) e grava numa transação. */
export function confirmar(orgId, rascunhoId, autor, agora = Date.now()) {
  return db.transaction(() => {
    const r = comDados(db.prepare("SELECT * FROM agente_rascunhos WHERE id = ? AND org_id = ? AND status = 'aberto'").get(rascunhoId, orgId));
    if (!r) throw new ErroAgente(409, "Esse rascunho não está mais aberto.");
    const cfg = configDe(orgId), dia = diaDoLancamento(cfg, agora);
    const fechar = () => db.prepare("UPDATE agente_rascunhos SET status = 'lancado' WHERE id = ?").run(r.id);
    const antes = r.lancamento_id ? db.prepare("SELECT * FROM agente_lancamentos WHERE id = ? AND org_id = ?").get(r.lancamento_id, orgId) : null;
    if (r.lancamento_id && antes?.status !== "valendo") throw new ErroAgente(409, "Esse lançamento já foi cancelado.");
    const recebido = antes?.tipo === "venda" ? antes.valor - saldoDaVenda(antes) : 0;
    const historico = (depois) => db.prepare(`INSERT INTO agente_historico (id,org_id,lancamento_id,operacao,antes,depois,dia,autor_nome,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run("ah_" + randomUUID(), orgId, antes.id, r.operacao, JSON.stringify(antes), JSON.stringify(depois), dia, autor?.nome || null, agora);
    if (r.operacao === "cancelamento") {
      if (recebido) throw new ErroAgente(409, `A venda ${antes.numero} já teve ${reais(recebido)} recebidos. Cancele o recebimento antes.`);
      historico({ status: "cancelado", motivo: r.dados.motivo });
      db.prepare("UPDATE agente_lancamentos SET status = 'cancelado' WHERE id = ?").run(antes.id);
      espelhar(orgId, lancamentoPorNumero(orgId, antes.numero));
      fechar();
      return { operacao: r.operacao, lancamento: lancamentoPorNumero(orgId, antes.numero) };
    }
    const a = avaliar(orgId, cfg, r.dados, { lancamentoId: r.lancamento_id, rascunhoId: r.id, agora });
    if (a.falta.length) throw new ErroAgente(409, "Ainda falta: " + a.falta[0]);
    const d = a.dados;
    if (recebido && (d.forma !== "prazo" || a.valor < recebido)) throw new ErroAgente(409, `A venda ${antes.numero} já teve ${reais(recebido)} recebidos. Corrija o recebimento antes.`);
    const vendaId = d.tipo === "recebimento" ? lancamentoPorNumero(orgId, d.venda_numero).id : null;
    const campos = [d.centro, a.valor, d.forma || null, d.vencimento || null, d.cliente || null, d.recibo || null, vendaId, JSON.stringify(d)];
    let numero;
    if (antes) {
      numero = antes.numero;
      db.prepare(`UPDATE agente_lancamentos SET centro=?, valor=?, forma=?, vencimento=?, cliente=?, recibo=?, venda_id=?, dados=? WHERE id=?`).run(...campos, antes.id);
      historico(lancamentoPorNumero(orgId, numero));
    } else {
      numero = db.prepare("SELECT COALESCE(MAX(numero),0)+1 n FROM agente_lancamentos WHERE org_id = ?").get(orgId).n;
      db.prepare(`INSERT INTO agente_lancamentos (centro,valor,forma,vencimento,cliente,recibo,venda_id,dados,id,org_id,numero,tipo,midia_url,enviado_em,dia,autor_nome,autor_phone,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(...campos, "al_" + randomUUID(), orgId, numero, d.tipo, r.midia_url, r.enviado_em, dia, autor?.nome || null, autor?.telefone || null, agora);
    }
    espelhar(orgId, lancamentoPorNumero(orgId, numero)); // entra no Financeiro, quando a conta tem
    fechar();
    return { operacao: r.operacao, lancamento: lancamentoPorNumero(orgId, numero) };
  })();
}

/* ===== o que a pessoa lê no WhatsApp ===== */
const NOME_TIPO = { venda: "VENDA", recebimento: "RECEBIMENTO", gasto: "GASTO", retirada: "RETIRADA PARA OBRA" };
const formaDe = (d) => d.tipo === "gasto" ? FORMAS[d.forma] : FORMA_VENDA[d.forma];
export function detalhes(d, valor) {
  const l = [];
  if (d.recibo) l.push(`Recibo: ${d.recibo}${d.data_nota ? ` (${diaBR(d.data_nota)})` : ""}`);
  if (d.obra) l.push(`Obra: ${d.obra}`);
  if (d.cliente) l.push(`Cliente: ${d.cliente}`);
  if (d.descricao) l.push(`O quê: ${d.descricao}`);
  for (const i of d.itens || []) l.push(`${i.material || "Material?"}: ${i.quantidade ? qtd(i.quantidade) : "?"} m³`
    + (i.preco ? ` x ${reais(i.preco)}${i.da_tabela ? " (tabela)" : ""} = ${reais(Math.round((i.quantidade || 0) * i.preco))}` : ""));
  if (d.tipo === "venda" && d.frete) l.push(`Frete: ${reais(d.frete)}${d.km ? ` (${qtd(d.km)} km)` : ""}`);
  if (d.tipo === "recebimento" && d.venda_numero) l.push(`Da venda: ${d.venda_numero}`);
  if (valor) l.push(`*Total: ${reais(valor)}*`);
  if (d.forma) l.push(`Pagamento: ${formaDe(d)}${d.vencimento ? " para " + diaBR(d.vencimento) : ""}`);
  if (d.motorista) l.push(`Motorista: ${d.motorista}`);
  if (d.centro) l.push(`Conta: ${d.centro}`);
  return l;
}

export function cartao(orgId, r, { varios = false, agora = Date.now() } = {}) {
  const alvo = r.lancamento_id ? db.prepare("SELECT numero, tipo, valor FROM agente_lancamentos WHERE id = ?").get(r.lancamento_id) : null;
  const ok = `ok${varios ? " " + r.numero : ""}`;
  if (r.operacao === "cancelamento")
    return { completo: true, texto: [`*CANCELAR o lançamento ${alvo.numero}?* (${r.numero})`, NOME_TIPO[alvo.tipo], ...detalhes(r.dados, alvo.valor), "", `Responda *${ok}* para cancelar.`].join("\n") };
  const a = avaliar(orgId, configDe(orgId), r.dados, { lancamentoId: r.lancamento_id, rascunhoId: r.id, agora });
  const titulo = r.operacao === "correcao" ? `*CORREÇÃO do lançamento ${alvo.numero}* (${r.numero})` : `*${NOME_TIPO[a.dados.tipo] || "ANOTAÇÃO"}* (${r.numero})`;
  const l = [titulo, ...detalhes(a.dados, a.valor)];
  if (a.avisos.length) l.push("", ...a.avisos.map(t => "⚠️ " + t));
  if (a.falta.length) l.push("", a.falta.length > 1 ? "*Preciso saber:*" : "*Falta só isto:*", ...a.falta.map((t, i) => a.falta.length > 1 ? `${i + 1}. ${t}` : t));
  else l.push("", `Está certo? Responda *${ok}* que eu lanço.`);
  return { completo: !a.falta.length, texto: l.join("\n") };
}

/* ===== consulta e relatório ===== */
export function lancamentosEntre(orgId, de, ate, tipo = null) {
  return db.prepare(`SELECT * FROM agente_lancamentos WHERE org_id = ? AND status = 'valendo' AND dia >= ? AND dia <= ?${tipo ? " AND tipo = ?" : ""} ORDER BY enviado_em, numero`)
    .all(...[orgId, de, ate, ...(tipo ? [tipo] : [])]).map(comDados);
}
export function totais(lista) {
  const s = (f) => lista.filter(f).reduce((t, l) => t + l.valor, 0);
  const aVista = (l) => l.tipo === "venda" && l.forma !== "prazo", receb = (l) => l.tipo === "recebimento", gasto = (l) => l.tipo === "gasto";
  const entrou = (l) => aVista(l) || receb(l);
  const porForma = (f) => Object.fromEntries(["dinheiro", "pix", "cartao"].map(k => [k, s(l => f(l) && l.forma === k)]));
  return { vendas: s(l => l.tipo === "venda"), vendas_a_vista: s(aVista), vendas_a_prazo: s(l => l.tipo === "venda" && l.forma === "prazo"),
    recebimentos: s(receb), entrou: s(entrou), entrou_por_forma: porForma(entrou), saiu: s(gasto), saiu_por_forma: porForma(gasto) };
}

/* Dinheiro vivo que deve estar no caixa ao fim do dia: o contado + o que
   entrou - o que saiu em dinheiro, do que foi lançado DEPOIS da contagem. */
export function dinheiroNoCaixa(orgId, ate) {
  // Com o Financeiro ligado, o dinheiro vivo é o saldo de lá: um número só.
  const caixa = caixaDeDinheiro(orgId);
  if (caixa) return saldoDo(caixa, ate < diaDe() ? ate : diaDe());
  const c = configDe(orgId);
  if (!c || c.caixa_inicial === null) return null;
  const t = totais(db.prepare("SELECT * FROM agente_lancamentos WHERE org_id = ? AND status = 'valendo' AND dia <= ? AND created_at >= ?").all(orgId, ate, c.caixa_desde || 0));
  return c.caixa_inicial + t.entrou_por_forma.dinheiro - t.saiu_por_forma.dinheiro;
}

const linhaDoRelatorio = (l) => {
  const d = l.dados, h = horaDe(l.enviado_em), itens = (d.itens || []).map(i => `${qtd(i.quantidade)} m³ de ${i.material}`).join(" + ");
  const obra = l.centro === "obra" && l.tipo !== "retirada" ? " [obra]" : "";
  if (l.tipo === "venda") return `• ${h} · ${l.cliente} · ${itens}${d.frete ? ` + frete ${reais(d.frete)}` : ""} · *${reais(l.valor)}* · ${l.forma === "prazo" ? "para " + diaBR(l.vencimento) : FORMA_VENDA[l.forma]}${obra}`;
  if (l.tipo === "recebimento") return `• ${h} · ${l.cliente} · venda ${d.venda_numero} · *${reais(l.valor)}* · ${FORMA_VENDA[l.forma]}${obra}`;
  if (l.tipo === "gasto") return `• ${h} · ${d.descricao} · *${reais(l.valor)}* · ${FORMAS[l.forma]}${obra}`;
  return `• ${h} · ${d.obra} · ${itens}`;
};
export function relatorioDoDia(orgId, dia) {
  const ls = lancamentosEntre(orgId, dia, dia), t = totais(ls);
  const parte = (titulo, lista, total) => lista.length ? ["", `*${titulo}*${total === undefined ? "" : ` · ${reais(total)}`}`, ...lista.map(linhaDoRelatorio)] : ["", `*${titulo}*`, "Nada no dia."];
  const formas = (f, nomes) => Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${nomes[k]} ${reais(v)}`).join(" · ");
  const l = [`*RELATÓRIO DO DIA ${diaBR(dia)}*`,
    ...parte("VENDAS À VISTA", ls.filter(x => x.tipo === "venda" && x.forma !== "prazo"), t.vendas_a_vista),
    ...parte("VENDAS A PRAZO", ls.filter(x => x.tipo === "venda" && x.forma === "prazo"), t.vendas_a_prazo),
    ...parte("RECEBIDO DE VENDAS ANTIGAS", ls.filter(x => x.tipo === "recebimento"), t.recebimentos),
    "", `*ENTROU DE VERDADE: ${reais(t.entrou)}*`, ...(t.entrou ? [formas(t.entrou_por_forma, FORMA_VENDA)] : []),
    ...parte("SAÍDAS", ls.filter(x => x.tipo === "gasto"), t.saiu), ...(t.saiu ? [formas(t.saiu_por_forma, FORMAS)] : []),
    ...parte("RETIRADAS PARA OBRAS DO GRUPO", ls.filter(x => x.tipo === "retirada"))];
  const caixa = dinheiroNoCaixa(orgId, dia);
  l.push("", caixa === null ? `*DINHEIRO VIVO:* entrou ${reais(t.entrou_por_forma.dinheiro)}, saiu ${reais(t.saiu_por_forma.dinheiro)}. Falta informar quanto havia no caixa no começo.`
    : `*DEVE HAVER NO CAIXA: ${reais(caixa)}* em dinheiro vivo`);
  const hist = db.prepare("SELECT * FROM agente_historico WHERE org_id = ? AND dia = ? ORDER BY created_at").all(orgId, dia)
    .map(h => ({ ...h, antes: ler(h.antes, {}), depois: ler(h.depois, {}) })).filter(h => h.antes.dia < dia);
  if (hist.length) l.push("", "*CORREÇÕES DE DIAS ANTERIORES*", ...hist.map(h => `• lançamento ${h.antes.numero} (${diaBR(h.antes.dia)}): ${h.operacao === "cancelamento" ? `cancelado, era ${reais(h.antes.valor)}` : `${reais(h.antes.valor)} → ${reais(h.depois.valor)}`}`));
  const pend = db.prepare("SELECT COUNT(*) n FROM agente_rascunhos WHERE org_id = ? AND status = 'aberto'").get(orgId).n;
  if (pend) l.push("", `⚠️ ${pend === 1 ? "1 anotação ainda espera" : `${pend} anotações ainda esperam`} confirmação e não ${pend === 1 ? "entrou" : "entraram"} na conta.`);
  return l.join("\n");
}
