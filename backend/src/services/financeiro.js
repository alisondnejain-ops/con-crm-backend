/* O FINANCEIRO DA EMPRESA DE OBRA (02/01/2027, pedido do Ali: as funções do
   sistema antigo que o escritório mais usa). Só na conta que o master liberou.

   UMA CONTA SÓ PARA CADA PERGUNTA, e são três palavras, sempre com o mesmo
   sentido em toda tela:
     comprado  = o valor da conta, na data da compra (`emissao`)
     pago      = o dinheiro que saiu, na data em que saiu
     a pagar   = o que falta das parcelas
   (e o espelho disso para o que entra: vendido, recebido, a receber).

   O CLIENTE VEM PRIMEIRO (pedido do Ali, o jeito do sistema antigo): toda obra
   é de um cliente ou da própria empresa, toda ENTRADA diz o cliente e a obra, e
   todo gasto diz a obra ou o setor. É o que faz o filtro por cliente trazer tudo
   o que entrou e tudo o que saiu por ele (`donoDaParte`).

   COMO É GUARDADO
     conta → parcelas → movimentos. Todo dinheiro que se mexe é um movimento, e
     o saldo de um caixa é a soma deles. Não existe campo "pago": quem diz se a
     parcela está paga é a soma do que já foi quitado, então pagar e desfazer
     não deixam sobra.
     Cartão é um caixa que fica negativo; a fatura é montada das compras dele e
     paga por transferência. "Pago por alguém da equipe" (reembolso) é igual.

   A AGENTE DO WHATSAPP LANÇA AQUI TAMBÉM (`espelhar`): o que ela confirma vira
   conta com origem "agente". Valor e cancelamento dessas continuam sendo pela
   conversa, para não existirem dois donos do mesmo número.

   Dinheiro em centavos inteiros. A tela manda reais. */
import { randomUUID } from "crypto";
import db from "../db.js";
import { avisar } from "./push.js";
import { ehDiretoria } from "../auth.js";
import { dataValida, diaBR, diaDe, horaDe, reais, somarDias } from "./agente-caderno.js";

export class ErroFin extends Error { constructor(status, m) { super(m); this.status = status; } }
const erro = (m, s = 400) => { throw new ErroFin(s, m); };
const novoId = (p) => p + "_" + randomUUID();
const texto = (v, max = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const ou = (v, max) => texto(v, max) || null;
export const semAcento = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const ler = (t, p) => { try { return JSON.parse(t) ?? p; } catch { return p; } };
const LIMITE = 1e11; // R$ 1 bilhão, em centavos: acima disso é dedo a mais
export function centavos(v, campo, { negativo = false, zero = false, vazio = false } = {}) {
  if (v === null || v === undefined || v === "") { if (vazio) return null; erro(`Informe ${campo}.`); }
  const n = Math.round(Number(v) * 100);
  if (!Number.isFinite(n) || Math.abs(n) > LIMITE || (!negativo && n < 0) || (!zero && n === 0)) erro(`Confira ${campo}.`);
  return n;
}
const dia = (v, campo) => dataValida(v) ? v : erro(`Confira ${campo}.`);
export function somarMeses(d, n) {
  const [a, m, x] = d.split("-").map(Number), alvo = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  return `${alvo.getUTCFullYear()}-${String(alvo.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(x, ultimo)).padStart(2, "0")}`;
}
/* Divide um valor por pesos sem perder nem inventar centavo: o que sobra do
   arredondamento vai para o último. */
export function dividir(total, pesos) {
  const soma = pesos.reduce((s, p) => s + p, 0);
  let resto = total;
  return pesos.map((p, i) => { const v = i === pesos.length - 1 ? resto : Math.round(total * (soma ? p / soma : 1 / pesos.length)); resto -= v; return v; });
}
const um = (tabela, orgId, id, nome) => db.prepare(`SELECT * FROM ${tabela} WHERE id = ? AND org_id = ?`).get(id || "", orgId) || erro(`${nome} não encontrado(a).`, 404);
const anotar = (orgId, contaId, t, quem, antes = null) => db.prepare("INSERT INTO fin_historico (id,org_id,conta_id,texto,antes,autor,created_at) VALUES (?,?,?,?,?,?,?)")
  .run(novoId("fh"), orgId, contaId, t, antes && JSON.stringify(antes), quem || null, Date.now());

/* ===== liberar e quem entra ===== */
export const contaTemFinanceiro = (orgId) => !!db.prepare("SELECT financeiro FROM orgs WHERE id = ?").get(orgId)?.financeiro;
const CATEGORIAS_PADRAO = {
  pagar: ["Material de obra", "Mão de obra e salários", "Combustível", "Manutenção de máquinas", "Aluguel de máquinas", "Fretes", "Alimentação", "Impostos e taxas", "Escritório", "Outros gastos"],
  receber: ["Venda de material", "Serviços e obras", "Loteamentos", "Outras entradas"],
};
export const configDe = (orgId) => { const c = db.prepare("SELECT * FROM fin_config WHERE org_id = ?").get(orgId); return c && { ...c, acesso: ler(c.acesso, []) }; };
export function liberarFinanceiro(orgId, liberado) {
  db.transaction(() => {
    db.prepare("UPDATE orgs SET financeiro = ? WHERE id = ?").run(liberado ? 1 : null, orgId);
    if (!liberado) return;
    if (!configDe(orgId)) {
      const c = (nome, tipo) => salvarCaixa(orgId, null, { nome, tipo, saldo: 0, saldo_dia: diaDe() }).id;
      db.prepare("INSERT INTO fin_config (org_id, caixa_dinheiro, caixa_pix) VALUES (?,?,?)").run(orgId, c("Dinheiro no escritório", "dinheiro"), c("Conta no banco", "banco"));
      for (const s of ["pagar", "receber"]) for (const nome of CATEGORIAS_PADRAO[s]) salvarCategoria(orgId, null, { nome, sentido: s });
      salvarObra(orgId, null, { nome: "Administrativo", tipo: "setor" });
    }
    /* O que a agente já tinha lançado entra junto. E o que ela lançou enquanto
       a tela esteve retirada também: `espelhar` só refaz, nunca duplica. */
    for (const l of db.prepare("SELECT * FROM agente_lancamentos WHERE org_id = ? ORDER BY numero").all(orgId)) espelhar(orgId, l);
  })();
}
/* A diretoria sempre entra; os outros, só quem ela escolheu em Ajustes. Lido do
   banco a cada pedido: tirar alguém da lista vale na hora. */
export function podeVer(user) {
  if (!user?.id || !contaTemFinanceiro(user.org_id)) return false;
  return ehDiretoria(user) || (configDe(user.org_id)?.acesso || []).includes(user.id);
}
export const equipeDe = (orgId) => db.prepare("SELECT id, name AS nome FROM users WHERE org_id = ? AND status = 'ativo' AND COALESCE(master,0) = 0 ORDER BY name").all(orgId);
export function salvarAcesso(orgId, ids) {
  const existem = new Set(equipeDe(orgId).map(u => u.id));
  if (!Array.isArray(ids) || ids.some(i => !existem.has(i))) erro("Confira quem vai ter acesso.");
  db.prepare("UPDATE fin_config SET acesso = ? WHERE org_id = ?").run(JSON.stringify([...new Set(ids)]), orgId);
}
export function salvarCaixasDaAgente(orgId, b) {
  const v = (id, tipos) => { if (!id) return null; const c = um("fin_caixas", orgId, id, "Caixa"); if (!c.ativo || !tipos.includes(c.tipo)) erro("Esse caixa não serve para essa forma de pagamento."); return c.id; };
  db.prepare("UPDATE fin_config SET caixa_dinheiro = ?, caixa_pix = ?, caixa_cartao = ? WHERE org_id = ?")
    .run(v(b.caixa_dinheiro, ["dinheiro"]), v(b.caixa_pix, ["banco"]), v(b.caixa_cartao, ["cartao", "banco"]), orgId);
}

/* ===== cadastros ===== */
// As situações que o escritório já usa. "material": o cliente que só compra da jazida.
const SITUACOES = ["orcamento", "andamento", "parada", "concluida", "material", "diversas"];
const repetido = (tabela, orgId, nome, id, extra = "", p = []) => db.prepare(`SELECT id, nome FROM ${tabela} WHERE org_id = ? ${extra}`).all(orgId, ...p).find(x => x.id !== id && semAcento(x.nome) === semAcento(nome));
export const obrasDe = (orgId) => db.prepare("SELECT o.*, c.nome cliente FROM fin_obras o LEFT JOIN fin_pessoas c ON c.id = o.cliente_id WHERE o.org_id = ? ORDER BY o.tipo, CASE o.situacao WHEN 'concluida' THEN 1 ELSE 0 END, o.nome").all(orgId);
export function salvarObra(orgId, id, b) {
  const nome = texto(b.nome, 80) || erro("Escreva o nome.");
  if (id) um("fin_obras", orgId, id, "Obra");
  const setor = b.tipo === "setor", cliente = !setor && b.cliente_id ? um("fin_pessoas", orgId, b.cliente_id, "Cliente") : null;
  if (!setor && !cliente && !b.propria) erro("Diga de qual cliente é a obra, ou que ela é da própria empresa.");
  // Dois clientes podem ter uma obra "Casa": o nome só não se repete dentro do mesmo dono.
  if (repetido("fin_obras", orgId, nome, id, "AND COALESCE(cliente_id,'') = ?", [cliente?.id || ""])) erro(`Já existe "${nome}"${cliente ? " de " + cliente.nome : ""}.`, 409);
  if (id && (cliente || setor) && db.prepare("SELECT 1 FROM fin_rateio r JOIN fin_contas c ON c.id = r.conta_id WHERE r.obra_id = ? AND c.sentido = 'receber' AND c.status = 'valendo' AND COALESCE(c.pessoa_id,'') <> ?").get(id, cliente?.id || "-")) erro("Esta obra já tem entradas de outro cliente. Mude as entradas antes de trocar o dono.", 409);
  if (cliente && !cliente.cliente) db.prepare("UPDATE fin_pessoas SET cliente = 1 WHERE id = ?").run(cliente.id);
  const d = [nome, setor ? "setor" : "obra", cliente?.id || null, ou(b.local, 160), b.inicio ? dia(b.inicio, "a data de início") : null, b.fim ? dia(b.fim, "a previsão de término") : null,
    centavos(b.orcado, "o valor orçado", { vazio: true, zero: true }) || null, SITUACOES.includes(b.situacao) ? b.situacao : "andamento"];
  if (id) db.prepare("UPDATE fin_obras SET nome=?, tipo=?, cliente_id=?, local=?, inicio=?, fim=?, orcado=?, situacao=? WHERE id=?").run(...d, id);
  else db.prepare("INSERT INTO fin_obras (nome,tipo,cliente_id,local,inicio,fim,orcado,situacao,id,org_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(...d, id = novoId("fo"), orgId, Date.now());
  return um("fin_obras", orgId, id, "Obra");
}
/* Só se apaga o que nunca foi usado. O que já foi usado se conclui ou se
   desativa, e a recusa diz o que está prendendo. */
export function apagarObra(orgId, id) {
  um("fin_obras", orgId, id, "Obra");
  const c = db.prepare("SELECT COUNT(*) n FROM fin_rateio WHERE obra_id = ?").get(id).n, d = db.prepare("SELECT COUNT(*) n FROM fin_docs WHERE obra_id = ?").get(id).n;
  if (c || d) erro(`Tem ${[c && `${c} conta(s)`, d && `${d} documento(s)`].filter(Boolean).join(" e ")} aqui dentro. Marque como concluída em vez de apagar.`, 409);
  db.prepare("DELETE FROM fin_obras WHERE id = ?").run(id);
}
export const pessoasDe = (orgId) => db.prepare("SELECT * FROM fin_pessoas WHERE org_id = ? ORDER BY nome COLLATE NOCASE").all(orgId)
  .map(p => ({ ...p, fornecedor: !!p.fornecedor, cliente: !!p.cliente, funcionario: !!p.funcionario, ativo: !!p.ativo }));
export function salvarPessoa(orgId, id, b) {
  const antes = id ? um("fin_pessoas", orgId, id, "Cadastro") : null, nome = texto(b.nome, 120) || erro("Escreva o nome.");
  const doc = String(b.documento || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase() || null;
  if (doc && ![11, 14].includes(doc.length)) erro("O CPF tem 11 números e o CNPJ tem 14.");
  if (!b.fornecedor && !b.cliente && !b.funcionario) erro("Marque se é fornecedor, cliente ou funcionário.");
  const igual = repetido("fin_pessoas", orgId, nome, id) || (doc && db.prepare("SELECT nome FROM fin_pessoas WHERE org_id = ? AND documento = ? AND id <> ?").get(orgId, doc, id || ""));
  if (igual) erro(`Já existe o cadastro "${igual.nome}". Use ele e marque a outra função.`, 409);
  const d = [nome, b.fornecedor ? 1 : 0, b.cliente ? 1 : 0, b.funcionario ? 1 : 0, doc, ou(b.telefone, 30), ou(b.email, 120), ou(b.pix, 120), ou(b.banco, 160), ou(b.obs, 400), b.ativo === false ? 0 : 1];
  if (antes) db.prepare("UPDATE fin_pessoas SET nome=?, fornecedor=?, cliente=?, funcionario=?, documento=?, telefone=?, email=?, pix=?, banco=?, obs=?, ativo=? WHERE id=?").run(...d, id);
  else db.prepare("INSERT INTO fin_pessoas (nome,fornecedor,cliente,funcionario,documento,telefone,email,pix,banco,obs,ativo,id,org_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...d, id = novoId("fp"), orgId, Date.now());
  return um("fin_pessoas", orgId, id, "Cadastro");
}
export function apagarPessoa(orgId, id) {
  um("fin_pessoas", orgId, id, "Cadastro");
  const n = db.prepare("SELECT (SELECT COUNT(*) FROM fin_contas WHERE pessoa_id = ?) + (SELECT COUNT(*) FROM fin_docs WHERE pessoa_id = ?) + (SELECT COUNT(*) FROM fin_obras WHERE cliente_id = ?) n").get(id, id, id).n;
  if (n) erro("Este cadastro já tem obras, contas ou documentos. Desative em vez de apagar.", 409);
  db.prepare("DELETE FROM fin_pessoas WHERE id = ?").run(id);
}
const acharOuCriar = (orgId, nome, papel) => {
  const limpo = ou(nome, 120); if (!limpo) return null;
  const p = pessoasDe(orgId).find(x => semAcento(x.nome) === semAcento(limpo));
  if (!p) return salvarPessoa(orgId, null, { nome: limpo, [papel]: true }).id;
  if (!p[papel]) db.prepare(`UPDATE fin_pessoas SET ${papel} = 1 WHERE id = ?`).run(p.id);
  return p.id;
};
export const categoriasDe = (orgId) => db.prepare("SELECT * FROM fin_categorias WHERE org_id = ? ORDER BY sentido, nome COLLATE NOCASE").all(orgId).map(c => ({ ...c, ativa: !!c.ativa }));
export function salvarCategoria(orgId, id, b) {
  const nome = texto(b.nome, 60) || erro("Escreva o nome."), antes = id ? um("fin_categorias", orgId, id, "Tipo de gasto") : null;
  const sentido = antes ? antes.sentido : b.sentido === "receber" ? "receber" : "pagar";
  if (repetido("fin_categorias", orgId, nome, id, "AND sentido = ?", [sentido])) erro(`Já existe "${nome}".`, 409);
  if (antes) db.prepare("UPDATE fin_categorias SET nome = ?, ativa = ? WHERE id = ?").run(nome, b.ativa === false ? 0 : 1, id);
  else db.prepare("INSERT INTO fin_categorias (id,org_id,nome,sentido,created_at) VALUES (?,?,?,?,?)").run(id = novoId("fk"), orgId, nome, sentido, Date.now());
  return um("fin_categorias", orgId, id, "Tipo de gasto");
}
const categoriaPorNome = (orgId, nome, sentido) => {
  const limpo = ou(nome, 60); if (!limpo) return null;
  const c = categoriasDe(orgId).find(x => x.sentido === sentido && semAcento(x.nome) === semAcento(limpo));
  return c ? c.id : salvarCategoria(orgId, null, { nome: limpo, sentido }).id;
};
/* Por nome, para a planilha e a agente. Com cliente, procura entre as obras dele;
   achando uma sem dono com o mesmo nome (criada pelos gastos), ela vira dele. */
const obraPorNome = (orgId, nome, { cliente = null, tipo = "obra" } = {}) => {
  const limpo = ou(nome, 80); if (!limpo) return null;
  const iguais = obrasDe(orgId).filter(x => semAcento(x.nome) === semAcento(limpo));
  if (!cliente) return iguais[0]?.id || salvarObra(orgId, null, { nome: limpo, tipo, propria: true }).id;
  const dele = iguais.find(x => x.cliente_id === cliente); if (dele) return dele.id;
  const semDono = iguais.find(x => x.tipo === "obra" && !x.cliente_id && !db.prepare("SELECT 1 FROM fin_rateio r JOIN fin_contas c ON c.id = r.conta_id WHERE r.obra_id = ? AND c.sentido = 'receber' AND c.status = 'valendo'").get(x.id));
  if (semDono) { db.prepare("UPDATE fin_obras SET cliente_id = ? WHERE id = ?").run(cliente, semDono.id); return semDono.id; }
  return salvarObra(orgId, null, { nome: limpo, cliente_id: cliente }).id;
};
/* Entrada sem a obra escrita: a única obra em andamento do cliente, ou uma com o nome dele. */
export const obrasDoCliente = (orgId, cliente) => obrasDe(orgId).filter(o => o.cliente_id === cliente && o.situacao !== "concluida");
function obraDaEntrada(orgId, cliente, nome, material = false) {
  if (ou(nome, 80)) return obraPorNome(orgId, nome, { cliente });
  const o = obrasDoCliente(orgId, cliente);
  if (o.length === 1) return o[0].id;
  if (material) return o.find(x => x.situacao === "material")?.id || salvarObra(orgId, null, { nome: "Material da jazida", cliente_id: cliente, situacao: "material" }).id;
  return obraPorNome(orgId, "Obra de " + um("fin_pessoas", orgId, cliente, "Cliente").nome, { cliente });
}
export const clientePorNome = (orgId, nome) => contaTemFinanceiro(orgId) ? pessoasDe(orgId).find(x => semAcento(x.nome) === semAcento(nome)) || null : null;

/* ===== caixas ===== */
const TIPOS_CAIXA = ["banco", "dinheiro", "cartao", "reembolso"];
export const saldoDo = (c, ate = diaDe()) => c.saldo_inicial + db.prepare("SELECT COALESCE(SUM(valor),0) s FROM fin_movimentos WHERE caixa_id = ? AND dia >= ? AND dia <= ?").get(c.id, c.saldo_dia, ate).s;
export const caixasDe = (orgId) => db.prepare("SELECT * FROM fin_caixas WHERE org_id = ? ORDER BY ativo DESC, CASE tipo WHEN 'banco' THEN 0 WHEN 'dinheiro' THEN 1 WHEN 'cartao' THEN 2 ELSE 3 END, nome").all(orgId)
  .map(c => ({ ...c, ativo: !!c.ativo, saldo: saldoDo(c), faturas: c.tipo === "cartao" ? faturasDe(c).filter(f => f.falta > 0) : undefined }));
export function salvarCaixa(orgId, id, b) {
  const antes = id ? um("fin_caixas", orgId, id, "Caixa") : null, nome = texto(b.nome, 60) || erro("Escreva o nome.");
  const tipo = antes ? antes.tipo : TIPOS_CAIXA.includes(b.tipo) ? b.tipo : erro("Escolha o tipo do caixa.");
  if (repetido("fin_caixas", orgId, nome, id)) erro(`Já existe "${nome}".`, 409);
  let saldo = centavos(b.saldo ?? 0, "o saldo", { negativo: true, zero: true });
  // Em cartão e reembolso a tela pergunta "quanto já se deve": guardado negativo.
  if (["cartao", "reembolso"].includes(tipo)) saldo = -Math.abs(saldo) || 0;
  const d1a28 = (v, campo) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 28 ? n : erro(`Informe ${campo}, de 1 a 28.`); };
  const d = [nome, saldo, dia(b.saldo_dia || diaDe(), "a data do saldo"), tipo === "cartao" ? d1a28(b.fecha_dia, "o dia em que a fatura fecha") : null, tipo === "cartao" ? d1a28(b.vence_dia, "o dia em que a fatura vence") : null, b.ativo === false ? 0 : 1];
  if (d[2] > diaDe()) erro("A data do saldo não pode ser no futuro.");
  if (antes) {
    if (!d[5] && saldoDo(antes, "9999-12-31")) erro(`Ainda há saldo em "${antes.nome}". Transfira ou acerte antes de desativar.`, 409);
    db.prepare("UPDATE fin_caixas SET nome=?, saldo_inicial=?, saldo_dia=?, fecha_dia=?, vence_dia=?, ativo=? WHERE id=?").run(...d, id);
    if (antes.saldo_inicial !== d[1] || antes.saldo_dia !== d[2]) anotar(orgId, null, `Saldo inicial de ${nome}: ${reais(antes.saldo_inicial)} em ${diaBR(antes.saldo_dia)} virou ${reais(d[1])} em ${diaBR(d[2])}`, b.quem);
  } else db.prepare("INSERT INTO fin_caixas (nome,saldo_inicial,saldo_dia,fecha_dia,vence_dia,ativo,id,org_id,tipo,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(...d, id = novoId("fx"), orgId, tipo, Date.now());
  return um("fin_caixas", orgId, id, "Caixa");
}
const caixaAtivo = (orgId, id) => { const c = um("fin_caixas", orgId, id, "Caixa"); return c.ativo ? c : erro(`"${c.nome}" está desativado.`); };
const mov = (orgId, m) => { const id = novoId("fm");
  db.prepare(`INSERT INTO fin_movimentos (id,org_id,caixa_id,dia,valor,tipo,parcela_id,quita,juros,desconto,credito_conta_id,transferencia_id,descricao,origem,origem_id,autor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, orgId, m.caixa_id || null, m.dia, m.valor, m.tipo, m.parcela_id || null, m.quita || 0, m.juros || 0, m.desconto || 0, m.credito_conta_id || null, m.transferencia_id || null, m.descricao || null, m.origem || "tela", m.origem_id || null, m.autor || null, Date.now());
  return id; };
export function transferir(orgId, b, quem) {
  const de = caixaAtivo(orgId, b.de), para = caixaAtivo(orgId, b.para), valor = centavos(b.valor, "o valor"), d = dia(b.dia, "a data");
  if (de.id === para.id) erro("Escolha dois caixas diferentes.");
  if (d > diaDe()) erro("A data não pode ser no futuro.");
  const t = novoId("ft"), descricao = ou(b.descricao) || (para.tipo === "cartao" ? `Pagamento da fatura ${para.nome}` : para.tipo === "reembolso" ? `Reembolso de ${para.nome}` : `De ${de.nome} para ${para.nome}`);
  db.transaction(() => { for (const [c, s] of [[de, -1], [para, 1]]) mov(orgId, { caixa_id: c.id, dia: d, valor: s * valor, tipo: "transferencia", transferencia_id: t, descricao, autor: quem }); })();
}

/* AS FATURAS DO CARTÃO. Cada compra cai na fatura que fecha depois dela; o que
   se paga abate da mais antiga para a mais nova. Assim a compra em 6 vezes já
   aparece nas seis faturas, e pagar a mais ou a menos não pede conserto. */
export function faturasDe(c) {
  const f = new Map(); let pago = 0;
  const por = (d, v) => {
    const fecha = Number(d.slice(8)) <= c.fecha_dia ? `${d.slice(0, 8)}${String(c.fecha_dia).padStart(2, "0")}` : somarMeses(`${d.slice(0, 8)}${String(c.fecha_dia).padStart(2, "0")}`, 1);
    f.set(fecha, (f.get(fecha) || 0) + v);
  };
  if (c.saldo_inicial < 0) por(c.saldo_dia, -c.saldo_inicial); else pago += c.saldo_inicial;
  for (const m of db.prepare("SELECT dia, valor FROM fin_movimentos WHERE caixa_id = ? AND dia >= ? ORDER BY dia").all(c.id, c.saldo_dia)) if (m.valor < 0) por(m.dia, -m.valor); else pago += m.valor;
  return [...f].sort(([a], [b]) => a < b ? -1 : 1).map(([fecha, valor]) => {
    const q = Math.min(valor, pago); pago -= q;
    const mesmo = `${fecha.slice(0, 8)}${String(c.vence_dia).padStart(2, "0")}`;
    return { fecha, vence: c.vence_dia > c.fecha_dia ? mesmo : somarMeses(mesmo, 1), valor, falta: valor - q };
  });
}

/* ===== contas ===== */
const QUITADO = "(SELECT COALESCE(SUM(m.quita),0) FROM fin_movimentos m WHERE m.parcela_id = p.id)";
const parcelasDe = (contaId) => db.prepare(`SELECT p.*, ${QUITADO} AS quitado FROM fin_parcelas p WHERE p.conta_id = ? ORDER BY p.numero`).all(contaId).map(p => ({ ...p, falta: p.valor - p.quitado }));
const rateioDe = (contaId) => db.prepare("SELECT r.obra_id, r.valor, o.nome FROM fin_rateio r JOIN fin_obras o ON o.id = r.obra_id WHERE r.conta_id = ? ORDER BY r.valor DESC").all(contaId);
const contaValendo = (orgId, id) => { const c = um("fin_contas", orgId, id, "Conta"); return c.status === "valendo" ? c : erro("Esta conta foi excluída.", 409); };
const totalDa = (contaId) => db.prepare("SELECT COALESCE(SUM(valor),0) s FROM fin_parcelas WHERE conta_id = ?").get(contaId).s;
function gravarRateio(orgId, contaId, total, r) {
  db.prepare("DELETE FROM fin_rateio WHERE conta_id = ?").run(contaId);
  if (!r.length) return;
  const valores = r.length === 1 ? [total] : r.map(x => x.valor);
  if (valores.some(v => v <= 0) || valores.reduce((s, v) => s + v, 0) !== total) erro(`A divisão entre as obras precisa somar ${reais(total)}.`);
  r.forEach((x, i) => db.prepare("INSERT INTO fin_rateio (conta_id,org_id,obra_id,valor) VALUES (?,?,?,?)").run(contaId, orgId, x.obra_id, valores[i]));
}
function lerConta(orgId, b, antes) {
  const sentido = antes ? antes.sentido : ["pagar", "receber"].includes(b.sentido) ? b.sentido : erro("Diga se é a pagar ou a receber.");
  const c = { sentido, descricao: texto(b.descricao, 160) || erro("Escreva do que é a conta."), documento: ou(b.documento, 60), emissao: dia(b.emissao || diaDe(), "a data da compra ou venda"), obs: ou(b.obs, 600),
    pessoa_id: b.pessoa_id ? um("fin_pessoas", orgId, b.pessoa_id, "Cadastro").id : null, estimada: b.estimada ? 1 : 0, adiantamento: b.adiantamento ? 1 : 0, categoria_id: null };
  if (b.categoria_id) { const k = um("fin_categorias", orgId, b.categoria_id, "Tipo de gasto"); if (k.sentido !== sentido) erro("Esse tipo não serve para esta conta."); c.categoria_id = k.id; }
  if (c.adiantamento && !c.pessoa_id) erro("Adiantamento precisa dizer de quem é.");
  const r = Array.isArray(b.rateio) ? b.rateio : [];
  if (r.length > 30 || new Set(r.map(x => x.obra_id)).size !== r.length) erro("Há uma obra repetida na divisão.");
  c.rateio = r.map(x => ({ obra_id: um("fin_obras", orgId, x.obra_id, "Obra").id, valor: r.length > 1 ? centavos(x.valor, "o valor de cada obra") : 0 }));
  if (!c.rateio.length) erro(sentido === "receber" ? "Diga para qual obra do cliente é esta entrada." : "Diga para qual obra ou setor foi o gasto.");
  if (sentido === "receber") {
    if (!c.pessoa_id) erro("Diga de qual cliente é a entrada.");
    for (const x of c.rateio) { const o = um("fin_obras", orgId, x.obra_id, "Obra"); if (o.cliente_id && o.cliente_id !== c.pessoa_id) erro(`A obra "${o.nome}" é de outro cliente.`); }
  }
  if (!Array.isArray(b.parcelas) || !b.parcelas.length || b.parcelas.length > 120) erro("Informe o valor e o vencimento.");
  c.parcelas = b.parcelas.map(p => ({ id: p.id || null, vencimento: dia(p.vencimento, "o vencimento"), valor: centavos(p.valor, "o valor da parcela") }));
  return c;
}
function inserir(orgId, c, quem, x = {}) {
  const id = novoId("fc"), numero = db.prepare("SELECT COALESCE(MAX(numero),0)+1 n FROM fin_contas WHERE org_id = ?").get(orgId).n;
  db.prepare(`INSERT INTO fin_contas (id,org_id,numero,sentido,descricao,pessoa_id,categoria_id,documento,emissao,obs,estimada,adiantamento,serie_id,origem,origem_id,autor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, orgId, numero, c.sentido, c.descricao, c.pessoa_id || null, c.categoria_id || null, c.documento || null, c.emissao, c.obs || null, c.estimada || 0, c.adiantamento || 0, x.serie || null, x.origem || "tela", x.origem_id || null, quem || null, Date.now());
  const ps = [...c.parcelas].sort((a, b) => a.vencimento < b.vencimento ? -1 : 1);
  ps.forEach((p, i) => db.prepare("INSERT INTO fin_parcelas (id,org_id,conta_id,numero,vencimento,valor) VALUES (?,?,?,?,?,?)").run(novoId("fq"), orgId, id, i + 1, p.vencimento, p.valor));
  gravarRateio(orgId, id, ps.reduce((s, p) => s + p.valor, 0), c.rateio || []);
  return id;
}
/* Nova conta. `repetir` cria a mesma conta nos meses seguintes; `pago` já dá
   baixa (o gasto que se lança depois de feito, que é a maioria). No cartão, cada
   parcela cai no mês dela. */
export function criarConta(orgId, b, quem) {
  return db.transaction(() => {
    const c = lerConta(orgId, b), vezes = Number(b.repetir || 1);
    if (!Number.isInteger(vezes) || vezes < 1 || vezes > 60) erro("A conta pode se repetir de 1 a 60 meses.");
    if (vezes > 1 && c.parcelas.length > 1) erro("Ou a conta é parcelada, ou ela se repete todo mês.");
    const serie = vezes > 1 ? novoId("fs") : null, p0 = c.parcelas[0], ids = [];
    for (let i = 0; i < vezes; i++) ids.push(inserir(orgId, { ...c, emissao: i ? somarMeses(c.emissao, i) : c.emissao, parcelas: i ? [{ ...p0, vencimento: somarMeses(p0.vencimento, i) }] : c.parcelas }, quem, { serie }));
    if (b.pago) {
      const caixa = caixaAtivo(orgId, b.pago.caixa_id), d = dia(b.pago.dia, "a data do pagamento"), ps = parcelasDe(ids[0]);
      if (ps.length > 1 && caixa.tipo !== "cartao") erro("Conta parcelada só nasce paga no cartão. Salve e dê baixa na parcela que já foi paga.");
      if (d > diaDe()) erro("A data do pagamento não pode ser no futuro.");
      ps.forEach((p, i) => darBaixa(orgId, p.id, { caixa_id: caixa.id, dia: somarMeses(d, i), valor: p.valor / 100 }, quem, { futuro: true }));
    }
    return ids[0];
  })();
}
const daAgente = (c) => { if (c.origem === "agente") erro("Esta conta veio da agente do WhatsApp. Para mudar o valor ou cancelar, peça a ela na conversa.", 409); };
export function editarConta(orgId, id, b, quem) {
  return db.transaction(() => {
    const a = contaValendo(orgId, id), ps = parcelasDe(id), antes = detalheDaConta(orgId, id);
    if (a.origem === "agente") { // só o que ela não pergunta: o tipo, a obra e a observação
      const c = lerConta(orgId, { ...b, descricao: a.descricao, emissao: a.emissao, pessoa_id: a.pessoa_id, parcelas: ps.map(p => ({ ...p, valor: p.valor / 100 })) }, a);
      db.prepare("UPDATE fin_contas SET categoria_id = ?, obs = ? WHERE id = ?").run(c.categoria_id, c.obs, id);
      gravarRateio(orgId, id, totalDa(id), c.rateio);
    } else {
      const c = lerConta(orgId, b, a), ficam = new Set(c.parcelas.map(p => p.id).filter(Boolean));
      if (a.adiantamento !== c.adiantamento && usoDoCredito(id)) erro("Este adiantamento já foi usado para abater outra conta.", 409);
      for (const p of ps) { const n = c.parcelas.find(x => x.id === p.id);
        if (p.quitado && !n) erro(`A parcela ${p.numero} já foi paga. Desfaça o pagamento antes de tirá-la.`, 409);
        if (n && n.valor < p.quitado) erro(`A parcela ${p.numero} já teve ${reais(p.quitado)} pagos: o valor não pode ficar menor.`, 409);
        if (!ficam.has(p.id)) db.prepare("DELETE FROM fin_parcelas WHERE id = ?").run(p.id); }
      [...c.parcelas].sort((x, y) => x.vencimento < y.vencimento ? -1 : 1).forEach((p, i) => {
        if (p.id && ps.some(x => x.id === p.id)) db.prepare("UPDATE fin_parcelas SET numero=?, vencimento=?, valor=? WHERE id=?").run(i + 1, p.vencimento, p.valor, p.id);
        else db.prepare("INSERT INTO fin_parcelas (id,org_id,conta_id,numero,vencimento,valor) VALUES (?,?,?,?,?,?)").run(novoId("fq"), orgId, id, i + 1, p.vencimento, p.valor); });
      db.prepare("UPDATE fin_contas SET descricao=?, pessoa_id=?, categoria_id=?, documento=?, emissao=?, obs=?, estimada=?, adiantamento=? WHERE id=?").run(c.descricao, c.pessoa_id, c.categoria_id, c.documento, c.emissao, c.obs, c.estimada, c.adiantamento, id);
      gravarRateio(orgId, id, totalDa(id), c.rateio);
    }
    const dep = totalDa(id);
    anotar(orgId, id, antes.valor !== dep ? `Editada: de ${reais(antes.valor)} para ${reais(dep)}` : "Editada", quem, antes);
  })();
}
/* EXCLUIR É UM PASSO SÓ: desfaz os pagamentos e tira a conta das somas, de uma
   vez. O que havia fica no histórico. `serie` leva junto as próximas do mês a
   mês que ainda não foram pagas. */
export function excluirConta(orgId, id, { serie = false } = {}, quem) {
  return db.transaction(() => {
    const c = contaValendo(orgId, id); daAgente(c);
    const venc = parcelasDe(id)[0]?.vencimento || "";
    const alvos = [c, ...(serie && c.serie_id ? db.prepare("SELECT * FROM fin_contas WHERE org_id = ? AND serie_id = ? AND id <> ? AND status = 'valendo'").all(orgId, c.serie_id, id).filter(x => { const p = parcelasDe(x.id); return p[0]?.vencimento > venc && p.every(y => !y.quitado); }) : [])];
    for (const x of alvos) {
      if (usoDoCredito(x.id)) erro("Este adiantamento já abateu outra conta. Desfaça o abatimento antes.", 409);
      const antes = detalheDaConta(orgId, x.id);
      db.prepare("DELETE FROM fin_movimentos WHERE parcela_id IN (SELECT id FROM fin_parcelas WHERE conta_id = ?)").run(x.id);
      db.prepare("UPDATE fin_contas SET status = 'excluida' WHERE id = ?").run(x.id);
      anotar(orgId, x.id, `Excluída${antes.pagamentos.length ? `, com ${antes.pagamentos.length} pagamento(s) desfeito(s)` : ""}`, quem, antes);
    }
    return alvos.length;
  })();
}

/* ===== pagar, receber e desfazer ===== */
const usoDoCredito = (contaId) => db.prepare("SELECT COALESCE(SUM(quita),0) s FROM fin_movimentos WHERE credito_conta_id = ?").get(contaId).s;
export function creditosDe(orgId, pessoaId, sentido) {
  if (!pessoaId) return [];
  return db.prepare(`SELECT c.id, c.numero, c.descricao, (SELECT COALESCE(SUM(m.quita),0) FROM fin_movimentos m JOIN fin_parcelas p ON p.id = m.parcela_id WHERE p.conta_id = c.id) pago
    FROM fin_contas c WHERE c.org_id = ? AND c.pessoa_id = ? AND c.sentido = ? AND c.adiantamento = 1 AND c.status = 'valendo'`).all(orgId, pessoaId, sentido)
    .map(c => ({ ...c, saldo: c.pago - usoDoCredito(c.id) })).filter(c => c.saldo > 0);
}
/* `valor` é o dinheiro que saiu ou entrou. Juros não quitam, desconto quita:
   o que a parcela baixa é valor - juros + desconto. Pagar só uma parte deixa o
   resto na mesma parcela, com outro vencimento se a pessoa quiser. */
export function darBaixa(orgId, parcelaId, b, quem, { futuro = false, origem, origem_id } = {}) {
  return db.transaction(() => {
    const p0 = um("fin_parcelas", orgId, parcelaId, "Parcela"), c = contaValendo(orgId, p0.conta_id), d = dia(b.dia, "a data do pagamento");
    if (!futuro && d > diaDe()) erro("A data do pagamento não pode ser no futuro.");
    let p = parcelasDe(c.id).find(x => x.id === p0.id);
    if (p.falta <= 0) erro("Esta parcela já está paga.", 409);
    if (b.credito_conta_id) {
      if (c.adiantamento) erro("Um adiantamento não abate outro.");
      const k = creditosDe(orgId, c.pessoa_id, c.sentido).find(x => x.id === b.credito_conta_id) || erro("Esse adiantamento não está disponível.", 409), v = centavos(b.valor, "o valor");
      if (v > k.saldo) erro(`Desse adiantamento restam ${reais(k.saldo)}.`);
      if (v > p.falta) erro(`Falta só ${reais(p.falta)} nesta parcela.`);
      mov(orgId, { dia: d, valor: 0, tipo: "credito", parcela_id: p.id, quita: v, credito_conta_id: k.id, descricao: `Abatido do adiantamento ${k.numero}`, autor: quem });
      return anotar(orgId, c.id, `Abatido ${reais(v)} do adiantamento ${k.numero}`, quem);
    }
    const caixa = caixaAtivo(orgId, b.caixa_id), valor = centavos(b.valor, "o valor pago"), juros = centavos(b.juros ?? 0, "os juros", { zero: true }), desconto = centavos(b.desconto ?? 0, "o desconto", { zero: true }), quita = valor - juros + desconto;
    if (c.sentido === "receber" && caixa.tipo === "cartao") erro("Cartão não recebe dinheiro. Escolha o banco ou o dinheiro.");
    if (quita <= 0) erro("Os juros não podem ser maiores que o valor pago.");
    // Conta de valor estimado (luz, água): o que se pagou passa a ser o valor certo.
    if (c.estimada && !b.parcial && quita !== p.falta) {
      const novo = p.quitado + quita, r = rateioDe(c.id), total = totalDa(c.id) - p.valor + novo;
      db.prepare("UPDATE fin_parcelas SET valor = ? WHERE id = ?").run(novo, p.id);
      gravarRateio(orgId, c.id, total, dividir(total, r.map(x => x.valor)).map((v, i) => ({ obra_id: r[i].obra_id, valor: v })));
      anotar(orgId, c.id, `Valor estimado de ${reais(p.valor)} virou ${reais(novo)}`, quem);
      p = { ...p, falta: quita };
    }
    if (quita > p.falta) erro(`Falta só ${reais(p.falta)} nesta parcela. Se pagou a mais por atraso, ponha a diferença em juros.`);
    if (quita < p.falta && b.resto_vencimento) db.prepare("UPDATE fin_parcelas SET vencimento = ? WHERE id = ?").run(dia(b.resto_vencimento, "o novo vencimento"), p.id);
    const s = c.sentido === "pagar" ? -1 : 1;
    mov(orgId, { caixa_id: caixa.id, dia: d, valor: s * valor, tipo: "baixa", parcela_id: p.id, quita, juros, desconto, origem, origem_id, autor: quem });
    if (c.estimada && quita === p.falta) db.prepare("UPDATE fin_contas SET estimada = 0 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM fin_parcelas p WHERE p.conta_id = fin_contas.id AND p.valor > " + QUITADO + ")").run(c.id);
    anotar(orgId, c.id, `${s < 0 ? "Pago" : "Recebido"} ${reais(valor)} em ${diaBR(d)}, ${caixa.nome}${juros ? `, com ${reais(juros)} de juros` : ""}${desconto ? `, com ${reais(desconto)} de desconto` : ""}${quita < p.falta ? `. Faltam ${reais(p.falta - quita)}` : ""}`, quem);
  })();
}
export function baixaEmLote(orgId, b, quem) {
  if (!Array.isArray(b.parcelas) || !b.parcelas.length || b.parcelas.length > 300) erro("Marque as contas.");
  return db.transaction(() => {
    for (const id of new Set(b.parcelas)) {
      const p = um("fin_parcelas", orgId, id, "Parcela"), x = parcelasDe(p.conta_id).find(y => y.id === id);
      if (um("fin_contas", orgId, p.conta_id, "Conta").estimada) erro(`"${contaValendo(orgId, p.conta_id).descricao}" tem valor estimado: dê baixa nela sozinha, com o valor certo.`);
      darBaixa(orgId, id, { caixa_id: b.caixa_id, dia: b.no_vencimento ? (x.vencimento < diaDe() ? x.vencimento : diaDe()) : b.dia, valor: x.falta / 100 }, quem);
    }
    return b.parcelas.length;
  })();
}
export function desfazer(orgId, movId, quem) {
  return db.transaction(() => {
    const m = um("fin_movimentos", orgId, movId, "Lançamento");
    if (m.origem === "agente") erro("Isto veio da agente do WhatsApp. Peça o cancelamento a ela na conversa.", 409);
    if (m.transferencia_id) { db.prepare("DELETE FROM fin_movimentos WHERE transferencia_id = ?").run(m.transferencia_id); return anotar(orgId, null, `Transferência desfeita: ${reais(Math.abs(m.valor))} de ${diaBR(m.dia)} (${m.descricao})`, quem, m); }
    const p = um("fin_parcelas", orgId, m.parcela_id, "Parcela"), c = um("fin_contas", orgId, p.conta_id, "Conta");
    if (c.adiantamento && parcelasDe(c.id).reduce((s, x) => s + x.quitado, 0) - m.quita < usoDoCredito(c.id)) erro("Este adiantamento já abateu outra conta. Desfaça o abatimento antes.", 409);
    db.prepare("DELETE FROM fin_movimentos WHERE id = ?").run(m.id);
    anotar(orgId, c.id, `Desfeito: ${reais(m.valor ? Math.abs(m.valor) : m.quita)} de ${diaBR(m.dia)}`, quem, m);
  })();
}

/* ===== consultas ===== */
export function detalheDaConta(orgId, id) {
  const c = um("fin_contas", orgId, id, "Conta"), ps = parcelasDe(id);
  return { ...c, estimada: !!c.estimada, adiantamento: !!c.adiantamento, valor: ps.reduce((s, p) => s + p.valor, 0), quitado: ps.reduce((s, p) => s + p.quitado, 0), parcelas: ps, rateio: rateioDe(id),
    pagamentos: db.prepare("SELECT m.id, m.parcela_id, m.dia, m.valor, m.quita, m.juros, m.desconto, m.tipo, m.descricao, m.autor, m.origem, x.nome caixa FROM fin_movimentos m JOIN fin_parcelas p ON p.id = m.parcela_id LEFT JOIN fin_caixas x ON x.id = m.caixa_id WHERE p.conta_id = ? ORDER BY m.dia, m.created_at").all(id),
    creditos: c.adiantamento ? [] : creditosDe(orgId, c.pessoa_id, c.sentido), credito_restante: c.adiantamento ? ps.reduce((s, p) => s + p.quitado, 0) - usoDoCredito(id) : null,
    na_serie: c.serie_id ? db.prepare("SELECT COUNT(*) n FROM fin_contas WHERE serie_id = ? AND status = 'valendo'").get(c.serie_id).n : 0,
    historico: db.prepare("SELECT texto, autor, created_at FROM fin_historico WHERE conta_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 60").all(id) };
}
/* DE QUEM É CADA PARTE DE UMA CONTA: o dono da obra. Entrada numa obra da própria
   empresa (um lote vendido) é de quem comprou. Gasto em obra própria ou setor não
   é de cliente nenhum. */
const donosDasObras = (orgId) => new Map(obrasDe(orgId).map(o => [o.id, o.cliente_id]));
const donoDaParte = (conta, obraId, donos) => donos.get(obraId) || (conta.sentido === "receber" ? conta.pessoa_id : null) || null;
/* Uma linha por parcela: é o que se paga. Uma consulta só para a tela, o
   aviso da manhã, o fluxo e a planilha, para os números serem os mesmos. */
export function linhas(orgId, f = {}) {
  const onde = ["c.org_id = ?", "c.status = 'valendo'"], p = [orgId];
  if (f.sentido) { onde.push("c.sentido = ?"); p.push(f.sentido); }
  if (f.de) { onde.push("p.vencimento >= ?"); p.push(dia(f.de, "a data")); }
  if (f.ate) { onde.push("p.vencimento <= ?"); p.push(dia(f.ate, "a data")); }
  if (f.pessoa) { onde.push("c.pessoa_id = ?"); p.push(f.pessoa); }
  if (f.categoria) { onde.push(f.categoria === "sem" ? "c.categoria_id IS NULL" : "c.categoria_id = ?"); if (f.categoria !== "sem") p.push(f.categoria); }
  if (f.obra) { onde.push(f.obra === "sem" ? "NOT EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = c.id)" : "EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = c.id AND r.obra_id = ?)"); if (f.obra !== "sem") p.push(f.obra); }
  const hoje = diaDe(), busca = semAcento(f.busca), donos = f.cliente ? donosDasObras(orgId) : null, pesos = new Map();
  /* Filtrando obra ou cliente, a conta dividida entra só com a parte dele. */
  const parteDe = (x) => {
    if (!f.cliente && (!f.obra || f.obra === "sem")) return 1;
    if (!pesos.has(x.conta_id)) { const rs = rateioDe(x.conta_id), t = rs.reduce((s, y) => s + y.valor, 0), dele = (o) => (!f.cliente || donoDaParte(x, o, donos) === f.cliente) && (!f.obra || f.obra === "sem" || o === f.obra);
      pesos.set(x.conta_id, t ? rs.filter(y => dele(y.obra_id)).reduce((s, y) => s + y.valor, 0) / t : f.cliente && x.sentido === "receber" && x.pessoa_id === f.cliente ? 1 : 0); }
    return pesos.get(x.conta_id);
  };
  const r = db.prepare(`SELECT p.id, p.conta_id, p.numero parcela, p.vencimento, p.valor, ${QUITADO} quitado, (SELECT COUNT(*) FROM fin_parcelas y WHERE y.conta_id = c.id) de,
      (SELECT MAX(m.dia) FROM fin_movimentos m WHERE m.parcela_id = p.id) pago_em, c.numero, c.sentido, c.descricao, c.documento, c.emissao, c.estimada, c.adiantamento, c.origem, c.serie_id,
      c.pessoa_id, f.nome pessoa, f.pix, k.nome categoria, (SELECT GROUP_CONCAT(o.nome || COALESCE(' (' || q.nome || ')', ''), ', ') FROM fin_rateio r JOIN fin_obras o ON o.id = r.obra_id LEFT JOIN fin_pessoas q ON q.id = o.cliente_id WHERE r.conta_id = c.id) obra_e_cliente, (SELECT GROUP_CONCAT(DISTINCT q.nome) FROM fin_rateio r JOIN fin_obras o ON o.id = r.obra_id JOIN fin_pessoas q ON q.id = o.cliente_id WHERE r.conta_id = c.id) cliente, (SELECT GROUP_CONCAT(o.nome, ', ') FROM fin_rateio r JOIN fin_obras o ON o.id = r.obra_id WHERE r.conta_id = c.id) obra,
      (SELECT COUNT(*) FROM fin_docs d WHERE d.conta_id = c.id) anexos
    FROM fin_parcelas p JOIN fin_contas c ON c.id = p.conta_id LEFT JOIN fin_pessoas f ON f.id = c.pessoa_id LEFT JOIN fin_categorias k ON k.id = c.categoria_id
    WHERE ${onde.join(" AND ")} ORDER BY p.vencimento, c.numero, p.numero`).all(...p)
    .map(x => { const falta = x.valor - x.quitado; return { ...x, estimada: !!x.estimada, adiantamento: !!x.adiantamento, falta, estado: falta <= 0 ? "paga" : x.vencimento < hoje ? "atrasada" : x.quitado ? "parcial" : "aberta" }; })
    .map(x => { const k = parteDe(x); return k === 1 ? x : k > 0 ? { ...x, parte: { valor: Math.round(x.valor * k), quitado: Math.round(x.quitado * k), falta: Math.round(x.falta * k) } } : null; }).filter(Boolean)
    .filter(x => !busca || semAcento([x.descricao, x.pessoa, x.cliente, x.documento, x.obra, x.categoria, x.numero, (x.valor / 100).toFixed(2).replace(".", ",")].join(" ")).includes(busca));
  if (f.situacao === "abertas") return r.filter(x => x.falta > 0);
  if (f.situacao === "atrasadas") return r.filter(x => x.estado === "atrasada");
  if (f.situacao === "pagas") return r.filter(x => x.falta <= 0).sort((a, b) => a.pago_em < b.pago_em ? 1 : -1);
  return r;
}
export function extrato(orgId, caixaId, de, ate) {
  const c = um("fin_caixas", orgId, caixaId, "Caixa"); dia(de, "a data"); dia(ate, "a data");
  const ms = db.prepare(`SELECT m.id, m.dia, m.valor, m.tipo, m.descricao, m.autor, m.origem, c.id conta_id, c.descricao conta, f.nome pessoa FROM fin_movimentos m LEFT JOIN fin_parcelas p ON p.id = m.parcela_id LEFT JOIN fin_contas c ON c.id = p.conta_id LEFT JOIN fin_pessoas f ON f.id = c.pessoa_id
    WHERE m.caixa_id = ? AND m.dia >= ? AND m.dia <= ? ORDER BY m.dia, m.created_at`).all(caixaId, de, ate);
  let saldo = de > c.saldo_dia ? saldoDo(c, somarDias(de, -1)) : c.saldo_inicial; const inicio = saldo;
  // Antes da data do saldo informado, o movimento já está dentro dele.
  return { caixa: c.nome, tipo: c.tipo, saldo_dia: c.saldo_dia, inicio, movimentos: ms.map(m => ({ ...m, saldo: m.dia >= c.saldo_dia ? (saldo += m.valor) : null })), fim: saldo };
}
/* O FLUXO DE CAIXA PARA A FRENTE: parte do dinheiro que existe hoje (bancos e
   dinheiro) e soma o que vence, dia a dia. O atrasado entra como se fosse hoje.
   A fatura do cartão entra no vencimento dela, e só ela (as compras já estão
   lá dentro). O que se deve a alguém da equipe não tem data: vai à parte. */
export function fluxo(orgId, dias = 30) {
  const hoje = diaDe(), fim = somarDias(hoje, Math.min(Math.max(Number(dias) || 30, 1), 366)), cs = caixasDe(orgId).filter(c => c.ativo);
  const inicial = cs.filter(c => ["banco", "dinheiro"].includes(c.tipo)).reduce((s, c) => s + c.saldo, 0), itens = [];
  for (const x of linhas(orgId, { situacao: "abertas", ate: fim })) itens.push({ dia: x.vencimento < hoje ? hoje : x.vencimento, vencimento: x.vencimento, valor: x.sentido === "pagar" ? -x.falta : x.falta, texto: x.descricao, pessoa: x.pessoa, conta_id: x.conta_id, atrasada: x.vencimento < hoje, estimada: x.estimada });
  for (const c of cs.filter(c => c.tipo === "cartao")) for (const f of c.faturas) if (f.vence <= fim) itens.push({ dia: f.vence < hoje ? hoje : f.vence, vencimento: f.vence, valor: -f.falta, texto: `Fatura ${c.nome}`, atrasada: f.vence < hoje });
  itens.sort((a, b) => a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : b.valor - a.valor);
  const por = new Map(); for (const i of itens) { if (!por.has(i.dia)) por.set(i.dia, []); por.get(i.dia).push(i); }
  let saldo = inicial, menor = { dia: hoje, saldo: inicial };
  const ds = [...por].map(([d, is]) => { const entra = is.filter(i => i.valor > 0).reduce((s, i) => s + i.valor, 0), sai = -is.filter(i => i.valor < 0).reduce((s, i) => s + i.valor, 0); saldo += entra - sai; if (saldo < menor.saldo) menor = { dia: d, saldo }; return { dia: d, entra, sai, saldo, itens: is }; });
  return { hoje, fim, inicial, final: saldo, entra: ds.reduce((s, d) => s + d.entra, 0), sai: ds.reduce((s, d) => s + d.sai, 0), menor, falta_em: ds.find(d => d.saldo < 0)?.dia || null, reembolsos: -cs.filter(c => c.tipo === "reembolso").reduce((s, c) => s + c.saldo, 0), dias: ds };
}
/* O RESULTADO, por obra e por tipo. `base`: "pago" (o dinheiro que se mexeu) ou
   "comprado" (o que se comprou ou vendeu, pago ou não). Conta dividida entre
   obras reparte cada pagamento na mesma proporção. Adiantamento não é compra:
   só entra em "pago". Transferência não é gasto. */
export function resultado(orgId, { de, ate, base = "pago", obra = null, cliente = null } = {}) {
  const donos = donosDasObras(orgId);
  dia(de, "a data"); dia(ate, "a data"); if (ate < de) erro("A data final é antes da inicial.");
  const ev = base === "comprado"
    ? db.prepare("SELECT c.id, c.sentido, c.pessoa_id, c.categoria_id, (SELECT COALESCE(SUM(valor),0) FROM fin_parcelas WHERE conta_id = c.id) v FROM fin_contas c WHERE c.org_id = ? AND c.status = 'valendo' AND c.adiantamento = 0 AND c.emissao >= ? AND c.emissao <= ?").all(orgId, de, ate)
    : db.prepare("SELECT c.id, c.sentido, c.pessoa_id, c.categoria_id, ABS(m.valor) v FROM fin_movimentos m JOIN fin_parcelas p ON p.id = m.parcela_id JOIN fin_contas c ON c.id = p.conta_id WHERE m.org_id = ? AND m.tipo = 'baixa' AND m.dia >= ? AND m.dia <= ?").all(orgId, de, ate);
  const nomesO = new Map(obrasDe(orgId).map(o => [o.id, o.nome])), nomesC = new Map(categoriasDe(orgId).map(c => [c.id, c.nome])), rs = new Map(), obras = new Map(), cats = new Map();
  let entrou = 0, saiu = 0;
  const soma = (m, id, nome, s, v) => { const x = m.get(id) || { id, nome, entrou: 0, saiu: 0 }; x[s] += v; m.set(id, x); };
  for (const e of ev) {
    if (!rs.has(e.id)) rs.set(e.id, rateioDe(e.id));
    const r = rs.get(e.id), s = e.sentido === "pagar" ? "saiu" : "entrou", partes = r.length ? dividir(e.v, r.map(x => x.valor)).map((v, i) => [r[i].obra_id, v]) : [["sem", e.v]];
    for (const [o, v] of partes) { if ((obra && o !== obra) || (cliente && donoDaParte(e, o, donos) !== cliente)) continue;
      soma(obras, o, nomesO.get(o) || "Sem obra", s, v); soma(cats, `${e.sentido}:${e.categoria_id || "sem"}`, nomesC.get(e.categoria_id) || "Sem tipo", s, v);
      if (s === "saiu") saiu += v; else entrou += v; }
  }
  const ord = (m) => [...m.values()].sort((a, b) => b.saiu + b.entrou - a.saiu - a.entrou);
  return { de, ate, base, entrou, saiu, resultado: entrou - saiu, obras: ord(obras), categorias: ord(cats) };
}
/* Cada obra e cada cliente com os números da vida inteira, da mesma conta. */
export function obrasComNumeros(orgId) {
  const donos = donosDasObras(orgId), porCliente = new Map();
  const zero = () => ({ comprado: 0, pago: 0, a_pagar: 0, vendido: 0, recebido: 0, a_receber: 0 }), n = new Map();
  for (const c of db.prepare("SELECT id, sentido, pessoa_id, adiantamento FROM fin_contas c WHERE org_id = ? AND status = 'valendo' AND EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = c.id)").all(orgId)) {
    const r = rateioDe(c.id), pesos = r.map(x => x.valor), ps = parcelasDe(c.id), total = ps.reduce((s, p) => s + p.valor, 0), falta = ps.reduce((s, p) => s + p.falta, 0);
    const mexeu = db.prepare("SELECT COALESCE(SUM(ABS(m.valor)),0) s FROM fin_movimentos m JOIN fin_parcelas p ON p.id = m.parcela_id WHERE p.conta_id = ? AND m.tipo = 'baixa'").get(c.id).s;
    const [T, P, F] = [dividir(c.adiantamento ? 0 : total, pesos), dividir(mexeu, pesos), dividir(falta, pesos)], k = c.sentido === "pagar" ? ["comprado", "pago", "a_pagar"] : ["vendido", "recebido", "a_receber"];
    r.forEach((x, i) => { const o = n.get(x.obra_id) || zero(); const dono = donoDaParte(c, x.obra_id, donos), q = dono && (porCliente.get(dono) || zero());
      for (const y of [o, q]) if (y) { y[k[0]] += T[i]; y[k[1]] += P[i]; y[k[2]] += F[i]; } n.set(x.obra_id, o); if (q) porCliente.set(dono, q); });
  }
  const docs = new Map(db.prepare("SELECT obra_id, COUNT(*) n FROM fin_docs WHERE org_id = ? AND obra_id IS NOT NULL GROUP BY obra_id").all(orgId).map(d => [d.obra_id, d.n]));
  const obras = obrasDe(orgId).map(o => ({ ...o, ...(n.get(o.id) || zero()), documentos: docs.get(o.id) || 0 }));
  return { obras, clientes: pessoasDe(orgId).filter(p => p.cliente || porCliente.has(p.id)).map(p => ({ id: p.id, nome: p.nome, ativo: p.ativo, telefone: p.telefone, obras: obras.filter(o => o.cliente_id === p.id).length, ...(porCliente.get(p.id) || zero()) })) };
}
export function resumo(orgId) {
  const hoje = diaDe(), ab = linhas(orgId, { situacao: "abertas" }), p = ab.filter(x => x.sentido === "pagar"), r = ab.filter(x => x.sentido === "receber"), s7 = somarDias(hoje, 7);
  const t = (l) => ({ n: l.length, valor: l.reduce((s, x) => s + x.falta, 0) });
  const sem = (campo) => db.prepare(`SELECT COUNT(*) n FROM fin_contas c WHERE c.org_id = ? AND c.status = 'valendo' AND ${campo}`).get(orgId).n;
  return { hoje, atrasadas: t(p.filter(x => x.vencimento < hoje)), vence_hoje: t(p.filter(x => x.vencimento === hoje)), semana: t(p.filter(x => x.vencimento > hoje && x.vencimento <= s7)),
    receber_atrasado: t(r.filter(x => x.vencimento < hoje)), receber_semana: t(r.filter(x => x.vencimento >= hoje && x.vencimento <= s7)),
    lista: p.filter(x => x.vencimento <= s7).slice(0, 40), receber: r.filter(x => x.vencimento <= s7).slice(0, 20),
    sem_obra: sem("NOT EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = c.id)"), sem_tipo: sem("c.categoria_id IS NULL"), fluxo: (({ inicial, menor, falta_em, reembolsos }) => ({ inicial, menor, falta_em, reembolsos }))(fluxo(orgId, 30)) };
}

/* ===== a agente do WhatsApp lança aqui ===== */
const TIPO_DO_CAIXA = { dinheiro: "dinheiro", pix: "banco", cartao: "cartao" };
function caixaDaForma(orgId, sentido, forma) {
  const cfg = configDe(orgId), tipo = TIPO_DO_CAIXA[forma] || "dinheiro", cs = db.prepare("SELECT * FROM fin_caixas WHERE org_id = ? AND ativo = 1 ORDER BY created_at").all(orgId);
  // Cliente que paga no cartão: o dinheiro cai no banco, não na nossa fatura.
  const quer = sentido === "receber" && forma === "cartao" ? "pix" : forma, escolhido = cs.find(c => c.id === cfg?.["caixa_" + quer]);
  if (escolhido) return escolhido.id;
  const t = quer === "pix" ? "banco" : tipo, c = cs.find(x => x.tipo === t) || (t === "cartao" && cs.find(x => x.tipo === "banco"));
  return c ? c.id : salvarCaixa(orgId, null, { nome: t === "dinheiro" ? "Dinheiro no escritório" : "Conta no banco", tipo: t === "dinheiro" ? "dinheiro" : "banco", saldo: 0, saldo_dia: diaDe() }).id;
}
export const caixaDeDinheiro = (orgId) => contaTemFinanceiro(orgId) ? db.prepare("SELECT x.* FROM fin_caixas x JOIN fin_config c ON c.caixa_dinheiro = x.id WHERE c.org_id = ? AND x.ativo = 1").get(orgId) || null : null;
/* Deixa o financeiro igual ao que a agente tem. Pode rodar de novo à vontade:
   refaz o pagamento dela e atualiza a conta, sem tocar no que o escritório
   classificou (tipo, obra) nem no que ele recebeu por aqui. */
export function espelhar(orgId, l) {
  if (!contaTemFinanceiro(orgId) || l.tipo === "retirada") return;
  const d = typeof l.dados === "string" ? ler(l.dados, {}) : l.dados, quando = diaDe(l.enviado_em), pagar = l.tipo === "gasto", quem = l.autor_nome ? `${l.autor_nome} (agente)` : "Agente";
  db.transaction(() => {
    db.prepare("DELETE FROM fin_movimentos WHERE org_id = ? AND origem = 'agente' AND origem_id = ?").run(orgId, l.id);
    const baixar = (contaId) => { const p = parcelasDe(contaId)[0];
      if (p) mov(orgId, { caixa_id: caixaDaForma(orgId, pagar ? "pagar" : "receber", l.forma), dia: quando, valor: pagar ? -l.valor : l.valor, tipo: "baixa", parcela_id: p.id, quita: l.valor, origem: "agente", origem_id: l.id, autor: quem }); };
    if (l.tipo === "recebimento") { const c = l.status === "valendo" && db.prepare("SELECT id FROM fin_contas WHERE org_id = ? AND origem_id = ?").get(orgId, l.venda_id); if (c) baixar(c.id); return; }
    let c = db.prepare("SELECT * FROM fin_contas WHERE org_id = ? AND origem_id = ?").get(orgId, l.id);
    if (l.status !== "valendo") { if (c && c.status === "valendo") { db.prepare("UPDATE fin_contas SET status = 'excluida' WHERE id = ?").run(c.id); anotar(orgId, c.id, "Cancelada pela agente", quem); } return; }
    const descricao = pagar ? texto(d.descricao, 160) || "Gasto" : "Venda: " + texto((d.itens || []).map(i => `${String(i.quantidade).replace(".", ",")} m³ de ${i.material}`).join(" + ") || "material", 150);
    const pessoa = pagar ? null : acharOuCriar(orgId, l.cliente, "cliente"), vence = l.forma === "prazo" ? l.vencimento : quando;
    if (!c) {
      const obra = !pagar ? obraDaEntrada(orgId, pessoa, d.obra, true) : d.obra ? obraPorNome(orgId, d.obra) : l.centro === "jazida" ? obraPorNome(orgId, "Jazida", { tipo: "setor" }) : null;
      const id = inserir(orgId, { sentido: pagar ? "pagar" : "receber", descricao, pessoa_id: pessoa, categoria_id: categoriaPorNome(orgId, pagar ? d.categoria : "Venda de material", pagar ? "pagar" : "receber"), documento: l.recibo, emissao: quando, parcelas: [{ vencimento: vence, valor: l.valor }], rateio: obra ? [{ obra_id: obra, valor: 0 }] : [] }, quem, { origem: "agente", origem_id: l.id });
      c = { id };
      if (l.midia_url) db.prepare("INSERT INTO fin_docs (id,org_id,nome,tipo,conta_id,emissao,arquivo,mime,url,origem,autor,created_at) VALUES (?,?,?,'nota',?,?,?,'image/jpeg',?,'agente',?,?)").run(novoId("fd"), orgId, `Foto da nota${l.recibo ? " " + l.recibo : ""}`, id, quando, `nota-${l.numero}.jpg`, l.midia_url, quem, Date.now());
    } else {
      const r = rateioDe(c.id);
      // Cliente corrigido na conversa: a obra do cliente errado não fica com a venda.
      if (!pagar && pessoa !== c.pessoa_id) r.splice(0, r.length, { obra_id: obraDaEntrada(orgId, pessoa, d.obra, true), valor: l.valor });
      db.prepare("UPDATE fin_contas SET descricao = ?, pessoa_id = ?, documento = ?, status = 'valendo' WHERE id = ?").run(descricao, pessoa, l.recibo, c.id);
      db.prepare("UPDATE fin_parcelas SET valor = ?, vencimento = ? WHERE conta_id = ?").run(l.valor, vence, c.id);
      gravarRateio(orgId, c.id, l.valor, dividir(l.valor, r.map(x => x.valor)).map((v, i) => ({ obra_id: r[i].obra_id, valor: v })));
    }
    if (l.forma !== "prazo") baixar(c.id);
  })();
}

/* ===== importar planilha ===== */
const COLUNAS = { vencimento: ["vencimento", "data de vencimento", "vence", "data venc"], valor: ["valor", "valor total", "valor da parcela", "valor parcela", "total"], descricao: ["descricao", "historico", "observacao", "referente", "item"],
  pessoa: ["fornecedor", "cliente", "favorecido", "nome", "credor", "razao social", "fornecedor/cliente"], obra: ["obra", "centro de custo", "projeto"], categoria: ["conta gerencial", "categoria", "tipo de gasto", "plano de contas", "classificacao"],
  documento: ["numero", "documento", "nota", "nf", "no documento", "numero documento", "n documento"], emissao: ["emissao", "data de emissao", "data emissao", "data da compra"], pago_em: ["pagamento", "data de pagamento", "data pagamento", "pago em", "data de recebimento", "recebido em", "liquidacao"] };
const diaDaPlanilha = (v) => { const t = String(v ?? "").trim(); let m;
  if (!t) return null;
  if ((m = /^(\d{4}-\d{2}-\d{2})/.exec(t))) return dataValida(m[1]) ? m[1] : undefined;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(t))) { const d = `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; return dataValida(d) ? d : undefined; }
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400000).toISOString().slice(0, 10);
  return undefined; };
const valorDaPlanilha = (v) => { let t = String(v ?? "").replace(/[R$\s\u00a0]/g, ""); if (!t) return null; t = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t; const n = Math.round(Math.abs(Number(t)) * 100); return Number.isFinite(n) && n > 0 && n <= LIMITE ? n : null; };
/* A mesma leitura serve à prévia e à gravação: o que a tela mostrou é o que
   entra. Linha com problema fica de fora e diz o porquê. */
export function importar(orgId, planilha, { sentido, caixa_id, previa = true }, quem) {
  if (!["pagar", "receber"].includes(sentido)) erro("Diga se a planilha é de contas a pagar ou a receber.");
  const ini = planilha.slice(0, 15).findIndex(l => { const n = l.map(semAcento); return COLUNAS.vencimento.some(a => n.includes(a)) && COLUNAS.valor.some(a => n.includes(a)); });
  if (ini < 0) erro("Não achei as colunas Vencimento e Valor nesta planilha.");
  const cab = planilha[ini].map(semAcento), col = Object.fromEntries(Object.entries(COLUNAS).map(([k, as]) => [k, as.map(a => cab.indexOf(a)).find(i => i >= 0) ?? -1]));
  if (planilha.length - ini > 5001) erro("A planilha passa de 5.000 linhas. Divida em duas.");
  const chave = (x) => [x.vencimento, x.valor, semAcento(x.pessoa), semAcento(x.documento), semAcento(x.descricao)].join("|");
  const tem = new Set(linhas(orgId, { sentido }).map(chave)), boas = [], fora = [];
  planilha.slice(ini + 1).forEach((l, i) => {
    if (!l.some(c => String(c ?? "").trim())) return;
    const g = (k) => col[k] < 0 ? "" : texto(l[col[k]], 160), x = { vencimento: diaDaPlanilha(g("vencimento")), valor: valorDaPlanilha(g("valor")), pessoa: g("pessoa"), obra: g("obra"), categoria: g("categoria"), documento: g("documento").slice(0, 60), emissao: diaDaPlanilha(g("emissao")), pago_em: diaDaPlanilha(g("pago_em")) };
    x.descricao = g("descricao") || x.categoria || x.pessoa || "Importada"; x.pessoa = x.pessoa.slice(0, 120); x.obra = x.obra.slice(0, 80); x.categoria = x.categoria.slice(0, 60);
    const porque = !x.vencimento ? "sem vencimento válido" : !x.valor ? "sem valor" : x.pago_em === undefined ? "data de pagamento inválida" : x.pago_em > diaDe() ? "pagamento no futuro" : sentido === "receber" && !x.pessoa ? "sem o nome do cliente" : tem.has(chave(x)) ? "já está lançada" : null;
    if (porque) fora.push({ linha: ini + i + 2, porque, texto: [x.descricao, x.pessoa].filter(Boolean).join(", ") }); else { tem.add(chave(x)); boas.push(x); }
  });
  const pagas = boas.filter(x => x.pago_em), novos = (k, l) => [...new Map(boas.filter(x => x[k]).map(x => [semAcento(x[k]), x[k]])).entries()].filter(([a]) => !l.some(y => semAcento(y.nome) === a)).map(([, n]) => n);
  const r = { entram: boas.length, total: boas.reduce((s, x) => s + x.valor, 0), pagas: pagas.length, fora: fora.length, motivos: fora.slice(0, 30), colunas: Object.fromEntries(Object.entries(col).map(([k, i]) => [k, i < 0 ? null : texto(planilha[ini][i], 40)])), amostra: boas.slice(0, 8),
    novas_pessoas: novos("pessoa", pessoasDe(orgId)), novas_obras: novos("obra", obrasDe(orgId)), novas_categorias: novos("categoria", categoriasDe(orgId).filter(c => c.sentido === sentido)) };
  if (previa) return r;
  if (!boas.length) erro("Nenhuma linha para importar.");
  if (pagas.length && !caixa_id) erro("Diga de qual caixa saíram (ou entraram) as que já estão pagas.");
  db.transaction(() => { for (const x of boas) {
    const pessoa = acharOuCriar(orgId, x.pessoa, sentido === "pagar" ? "fornecedor" : "cliente"), obra = sentido === "receber" ? obraDaEntrada(orgId, pessoa, x.obra) : obraPorNome(orgId, x.obra), id = inserir(orgId, { sentido, descricao: x.descricao, documento: x.documento, emissao: x.emissao || (x.vencimento < diaDe() ? x.vencimento : diaDe()), pessoa_id: pessoa, categoria_id: categoriaPorNome(orgId, x.categoria, sentido), parcelas: [x], rateio: obra ? [{ obra_id: obra, valor: 0 }] : [] }, quem, { origem: "planilha" });
    if (x.pago_em) darBaixa(orgId, parcelasDe(id)[0].id, { caixa_id, dia: x.pago_em, valor: x.valor / 100 }, quem);
  } anotar(orgId, null, `Planilha importada: ${boas.length} conta(s), ${reais(r.total)}`, quem); })();
  return r;
}

/* ===== o aviso da manhã ===== */
export function avisoDaManha(agora = Date.now()) {
  if (horaDe(agora) < "07:30") return;
  const hoje = diaDe(agora);
  for (const { org_id } of db.prepare("SELECT c.org_id FROM fin_config c JOIN orgs o ON o.id = c.org_id WHERE o.financeiro = 1 AND COALESCE(c.aviso_dia,'') < ?").all(hoje)) {
    db.prepare("UPDATE fin_config SET aviso_dia = ? WHERE org_id = ?").run(hoje, org_id);
    const r = resumo(org_id), docs = db.prepare("SELECT COUNT(*) n FROM fin_docs WHERE org_id = ? AND validade IS NOT NULL AND (validade = ? OR julianday(validade) - julianday(?) = avisar_dias)").get(org_id, hoje, hoje).n, l = [];
    if (r.vence_hoje.n) l.push(`${r.vence_hoje.n} conta(s) vence(m) hoje: ${reais(r.vence_hoje.valor)}`);
    if (r.atrasadas.n) l.push(`${r.atrasadas.n} atrasada(s): ${reais(r.atrasadas.valor)}`);
    if (docs) l.push(`${docs} documento(s) perto do vencimento`);
    if (!l.length) continue;
    for (const u of db.prepare("SELECT id, org_id, role FROM users WHERE org_id = ? AND status = 'ativo' AND COALESCE(master,0) = 0").all(org_id)) if (podeVer(u)) avisar(u.id, { titulo: "Financeiro de hoje", corpo: l.join(" · "), tipo: "financeiro" }).catch(() => {});
  }
}
