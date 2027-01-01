/* CHECKLIST DE MÁQUINAS (01/01/2027, pedido do Ali para uma empresa e
   outras empresas de obra, jazida e frota).

   O problema não era falta de formulário: era o operador que não preenche.
   Por isso as regras desta casa:
   0. Quem preenche pode ler pouco e nunca usou sistema (01/01/2027). A página é
      um item por tela, com desenho, cor e voz, e não pede para escrever nada.
      Operador não vê o que está quebrado nem o histórico: isso é do escritório.
      Errou? Refaz na mesma hora, com a MESMA etiqueta.
   1. UMA etapa só, com a máquina ligada esquentando. Nada aqui pede motor
      frio: óleo e temperatura são lidos pela LUZ DO PAINEL.
   2. O código colado na máquina abre a página certa. Sem login e sem senha.
   3. Foto do painel obrigatória, e o tempo que a pessoa levou fica gravado:
      "feito em 6 segundos" aparece para a gestão.
   4. Quem decide se é grave é o modelo do checklist, nunca o operador. Grave
      não para a máquina sozinho: ela ESPERA a autorização de um superior (não
      há máquina reserva — pedido do Ali). Ele libera por hoje ou até o
      conserto, ou manda parar, e a decisão fica com o nome dele.
      São três respostas por item: Bom (100%), OK (não está 100%, mas roda) e
      Problema. Só o Problema em item grave pede autorização; o OK fica
      anotado para a gestão acompanhar.
   5. Quem não fez aparece. No horário combinado sai um aviso com os nomes das
      máquinas que faltam.
   6. Jazida não tem sinal: o envio nasce no celular com um id próprio, fica
      guardado e sobe depois. Chegar duas vezes não conta duas.

   O PDF das peças é mandado por gente, num botão — ele não sai sozinho. */
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import db from "../db.js";
import { salvar } from "./storage.js";
import { sendText } from "./uazapi.js";
import { avisar } from "./push.js";
import { transcreverAudio, transcricaoConfigurada } from "./leitura-midia.js";
import { normalizePhone, validarTelefone } from "./telefone.js";
import { diaDe, horaDe, diaBR } from "./agente-caderno.js";

export class ErroMaquina extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const falha = (msg, status = 400) => { throw new ErroMaquina(status, msg); };
const ler = (t, padrao) => { try { return JSON.parse(t) ?? padrao; } catch { return padrao; } };
const limpo = (t, max) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/* ===== modelos prontos ===== [texto, grave]
   Saíram do checklist de 61 itens do caminhão pipa que o Ali já usava no
   papel, cortados para o que dá para ver com a máquina ligada. São ponto de
   partida: a gestão muda tudo na tela, e o mecânico confere o que é grave. */
const PAINEL = ["Luzes de alerta do painel", 1], VAZA = ["Vazamentos (óleo, água, combustível)", 1], FREIO = ["Freio", 1], DIRECAO = ["Direção", 1],
  MANG = ["Mangueiras e cilindros", 0], LUZ = ["Faróis, buzina e alarme de ré", 0], CINTO = ["Cinto, cabine e retrovisores", 0], BARULHO = ["Barulho e fumaça", 0],
  RODA = ["Pneus e parafusos das rodas", 1], LUZES = ["Faróis, freio, seta e ré", 1], SEG = ["Extintor, triângulo e macaco", 0];
export const MODELOS_PRONTOS = {
  "Pá carregadeira": [PAINEL, VAZA, FREIO, DIRECAO, ["Pneus e parafusos das rodas", 0], ["Movimentos da concha", 0], ["Dentes e lâmina da concha", 0], MANG, LUZ, CINTO, BARULHO],
  "Escavadeira": [PAINEL, VAZA, ["Esteiras e roletes", 0], ["Lança, braço e concha", 0], ["Giro e freio do giro", 1], ["Dentes da concha", 0], MANG, LUZ, CINTO, BARULHO],
  "Retroescavadeira": [PAINEL, VAZA, FREIO, DIRECAO, ["Pneus e parafusos das rodas", 0], ["Concha da frente e de trás", 0], ["Sapatas", 1], MANG, LUZ, CINTO, BARULHO],
  "Caminhão caçamba": [PAINEL, VAZA, FREIO, DIRECAO, RODA, LUZES, ["Caçamba: subida, descida e trava", 1], ["Lona e tampa traseira", 0], ["Suspensão e molas", 0], CINTO, SEG, BARULHO],
  "Caminhão pipa": [PAINEL, VAZA, FREIO, DIRECAO, RODA, LUZES, ["Bomba de água", 0], ["Tanque, tampa e registros", 0], ["Mangueiras e conexões da água", 0], CINTO, SEG, BARULHO],
  "Espargidor": [PAINEL, VAZA, FREIO, DIRECAO, RODA, LUZES, ["Maçarico e aquecimento", 1], ["Barra e bicos", 0], ["Bomba e registros", 0], CINTO, SEG, BARULHO],
  "Caminhão leve": [PAINEL, VAZA, FREIO, DIRECAO, RODA, LUZES, ["Carroceria e amarração", 0], ["Suspensão e molas", 0], CINTO, SEG, BARULHO],
  "Britador": [["Botão de emergência", 1], ["Proteção das correias", 1], ["Área livre de pessoas", 1], ["Correias", 0], ["Mandíbula e parafusos", 0], ["Peneira e telas", 0], ["Vazamento de óleo", 0], ["Cabos e quadro elétrico", 1], BARULHO],
};
export const contaTemMaquinas = (orgId) => !!db.prepare("SELECT maquinas FROM orgs WHERE id = ?").get(orgId)?.maquinas;
export function liberarMaquinas(orgId, liberada) {
  db.transaction(() => {
    db.prepare("UPDATE orgs SET maquinas = ? WHERE id = ?").run(liberada ? 1 : null, orgId);
    if (!liberada) return;
    db.prepare("INSERT OR IGNORE INTO maq_config (org_id) VALUES (?)").run(orgId);
    if (db.prepare("SELECT 1 FROM maq_modelos WHERE org_id = ?").get(orgId)) return;
    const põe = db.prepare("INSERT INTO maq_modelos (id,org_id,nome,itens,created_at) VALUES (?,?,?,?,?)");
    Object.entries(MODELOS_PRONTOS).forEach(([nome, itens], i) =>
      põe.run(randomUUID(), orgId, nome, JSON.stringify(itens.map(([texto, grave]) => ({ id: randomUUID().slice(0, 8), texto, grave: !!grave }))), Date.now() + i));
  })();
}

/* ===== ajustes ===== */
export function configDe(orgId) {
  const c = db.prepare("SELECT * FROM maq_config WHERE org_id = ?").get(orgId) || { contatos: "[]", dias: "[1,2,3,4,5,6]", hora_limite: "08:30" };
  return { contatos: ler(c.contatos, []), dias: ler(c.dias, []), hora_limite: c.hora_limite, faltas_dia: c.faltas_dia || null };
}
export function salvarConfig(orgId, b) {
  const contatos = (Array.isArray(b.contatos) ? b.contatos : []).slice(0, 10).map(c => {
    const nome = limpo(c.nome, 60), telefone = normalizePhone(c.telefone);
    if (!nome) falha("Escreva o nome de quem recebe o aviso.");
    const erro = validarTelefone(telefone); if (erro) falha(`${nome}: ${typeof erro === "string" ? erro : erro.error || "confira o número."}`);
    return { nome, telefone, grave: !!c.grave, faltas: !!c.faltas, pecas: !!c.pecas };
  });
  const dias = [...new Set((Array.isArray(b.dias) ? b.dias : []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
  if (!dias.length) falha("Marque pelo menos um dia de trabalho.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora_limite || "")) falha("Confira o horário.");
  db.prepare("INSERT INTO maq_config (org_id,contatos,dias,hora_limite) VALUES (?,?,?,?) ON CONFLICT(org_id) DO UPDATE SET contatos=excluded.contatos, dias=excluded.dias, hora_limite=excluded.hora_limite")
    .run(orgId, JSON.stringify(contatos), JSON.stringify(dias), b.hora_limite);
}
export const operadoresDe = (orgId) => db.prepare("SELECT id, nome FROM maq_operadores WHERE org_id = ? AND ativo = 1 ORDER BY nome COLLATE NOCASE").all(orgId);
export function criarOperador(orgId, nome) {
  nome = limpo(nome, 60); if (!nome) falha("Escreva o nome.");
  if (operadoresDe(orgId).some(o => o.nome.toLowerCase() === nome.toLowerCase())) falha("Esse nome já está na lista.", 409);
  db.prepare("INSERT INTO maq_operadores (id,org_id,nome,created_at) VALUES (?,?,?,?)").run(randomUUID(), orgId, nome, Date.now());
}
export const tirarOperador = (orgId, id) => db.prepare("UPDATE maq_operadores SET ativo = 0 WHERE id = ? AND org_id = ?").run(id, orgId);

/* ===== modelos e máquinas ===== */
export const modelosDe = (orgId) => db.prepare("SELECT id, nome, itens FROM maq_modelos WHERE org_id = ? ORDER BY created_at").all(orgId)
  .map(m => ({ ...m, itens: ler(m.itens, []) }));
export function salvarModelo(orgId, id, b) {
  const nome = limpo(b.nome, 60); if (!nome) falha("Dê um nome ao checklist.");
  const itens = (Array.isArray(b.itens) ? b.itens : []).map(i => ({ id: /^[\w-]{1,40}$/.test(i.id || "") ? i.id : randomUUID().slice(0, 8), texto: limpo(i.texto, 90), grave: !!i.grave })).filter(i => i.texto);
  if (!itens.length) falha("Coloque pelo menos um item.");
  if (itens.length > 20) falha("Até 20 itens. Com mais que isso o operador não preenche.");
  if (new Set(itens.map(i => i.id)).size !== itens.length) falha("Há dois itens iguais. Recarregue a tela.");
  if (!id) { id = randomUUID(); db.prepare("INSERT INTO maq_modelos (id,org_id,nome,itens,created_at) VALUES (?,?,?,?,?)").run(id, orgId, nome, JSON.stringify(itens), Date.now()); }
  else if (!db.prepare("UPDATE maq_modelos SET nome = ?, itens = ? WHERE id = ? AND org_id = ?").run(nome, JSON.stringify(itens), id, orgId).changes) falha("Checklist não encontrado.", 404);
  return id;
}
export function apagarModelo(orgId, id) {
  const n = db.prepare("SELECT COUNT(*) n FROM maq_maquinas WHERE org_id = ? AND modelo_id = ? AND arquivada_em IS NULL").get(orgId, id).n;
  if (n) falha(`${n === 1 ? "Uma máquina usa" : n + " máquinas usam"} este checklist. Troque antes de apagar.`, 409);
  db.prepare("DELETE FROM maq_modelos WHERE id = ? AND org_id = ?").run(id, orgId);
}
const novoToken = () => randomBytes(12).toString("base64url");
export const maquinaDe = (orgId, id) => db.prepare("SELECT * FROM maq_maquinas WHERE id = ? AND org_id = ? AND arquivada_em IS NULL").get(id, orgId) || falha("Máquina não encontrada.", 404);
export const maquinasDe = (orgId) => db.prepare("SELECT * FROM maq_maquinas WHERE org_id = ? AND arquivada_em IS NULL ORDER BY nome COLLATE NOCASE").all(orgId);
export function salvarMaquina(orgId, id, b) {
  const nome = limpo(b.nome, 60), placa = limpo(b.placa, 20).toUpperCase() || null, medidor = ["horas", "km", "nao"].includes(b.medidor) ? b.medidor : "horas";
  if (!nome) falha("Dê um nome à máquina.");
  if (!db.prepare("SELECT 1 FROM maq_modelos WHERE id = ? AND org_id = ?").get(b.modelo_id || "", orgId)) falha("Escolha o checklist da máquina.");
  if (maquinasDe(orgId).some(m => m.id !== id && m.nome.toLowerCase() === nome.toLowerCase())) falha("Já existe uma máquina com esse nome.", 409);
  if (id) { maquinaDe(orgId, id); db.prepare("UPDATE maq_maquinas SET nome=?, placa=?, medidor=?, modelo_id=? WHERE id=?").run(nome, placa, medidor, b.modelo_id, id); return id; }
  id = randomUUID();
  db.prepare("INSERT INTO maq_maquinas (id,org_id,modelo_id,nome,placa,medidor,token,created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, orgId, b.modelo_id, nome, placa, medidor, novoToken(), Date.now());
  return id;
}
export function mudarSituacao(orgId, id, { parada, folga }) {
  maquinaDe(orgId, id);
  if (typeof parada === "boolean") db.prepare("UPDATE maq_maquinas SET parada = ? WHERE id = ?").run(parada ? 1 : 0, id);
  if (typeof folga === "boolean") db.prepare("UPDATE maq_maquinas SET folga_dia = ? WHERE id = ?").run(folga ? diaDe() : null, id);
}
// Etiqueta perdida ou fotografada por quem não devia: o código antigo para de abrir.
export const trocarCodigo = (orgId, id) => { maquinaDe(orgId, id); db.prepare("UPDATE maq_maquinas SET token = ? WHERE id = ?").run(novoToken(), id); };
// O histórico fica; a máquina sai da lista e o código dela para de abrir.
export const arquivarMaquina = (orgId, id) => { maquinaDe(orgId, id); db.prepare("UPDATE maq_maquinas SET arquivada_em = ?, token = ? WHERE id = ?").run(Date.now(), "x" + novoToken(), id); };

/* ===== a página do operador ===== */
export const maquinaDoCodigo = (token) => {
  const m = /^[\w-]{10,40}$/.test(token || "") && db.prepare("SELECT * FROM maq_maquinas WHERE token = ? AND arquivada_em IS NULL").get(token);
  return m && contaTemMaquinas(m.org_id) ? m : null;
};
const itensDa = (m) => ler(db.prepare("SELECT itens FROM maq_modelos WHERE id = ?").get(m.modelo_id)?.itens, []);
/* A SITUAÇÃO DE QUEM TEM PROBLEMA GRAVE ABERTO. Uma regra só, para a tela do
   operador, o link do superior e a gestão. Basta um grave recusado para parar,
   e basta um sem resposta para esperar. */
const liberado = (p, dia = diaDe()) => p.lib === "conserto" || (p.lib === "hoje" && p.lib_dia === dia);
export function travaDe(maquinaId) {
  const g = db.prepare("SELECT * FROM maq_problemas WHERE maquina_id = ? AND grave = 1 AND resolvido_em IS NULL ORDER BY aberto_em").all(maquinaId);
  if (!g.length) return null;
  const nao = g.find(p => p.lib === "nao"), estado = nao ? "nao" : g.some(p => !liberado(p)) ? "esperando" : "liberada", d = nao || (estado === "liberada" ? g.reduce((a, b) => b.lib_em > a.lib_em ? b : a) : null);
  return { estado, por: d?.lib_por || null, em: d?.lib_em || null, obs: d?.lib_obs || null, ate: estado === "liberada" ? (g.every(p => p.lib === "conserto") ? "conserto" : "hoje") : null,
    itens: g.map(p => ({ id: p.id, item_id: p.item_id, item: p.item, obs: p.obs, foto_url: p.foto_url, audio_url: p.audio_url, operador: p.operador_nome, desde: diaBR(diaDe(p.aberto_em)), liberado: liberado(p) })) };
}
// O operador só precisa saber se espera, roda ou para. O que está quebrado é assunto do escritório.
const paraCelular = (t) => t && { estado: t.estado, por: t.por, obs: t.obs, ate: t.ate, itens: t.itens.map(i => i.item_id) };
const DECISAO = { hoje: "pode rodar hoje, com atenção", conserto: "pode rodar até o conserto, com atenção", nao: "não deve rodar" };
/* Vale só para os problemas que a pessoa VIU: o que apareceu depois continua esperando. */
export function decidir(orgId, maquinaId, { decisao, obs, itens }, { nome, telefone = null, via }) {
  const m = maquinaDe(orgId, maquinaId);
  if (!DECISAO[decisao]) falha("Escolha uma das opções.");
  const t = travaDe(m.id), alvo = (t?.itens || []).filter(i => Array.isArray(itens) && itens.includes(i.id));
  if (!alvo.length) falha("Este problema já foi resolvido.", 409);
  obs = limpo(obs, 200) || null; const id = randomUUID(), agora = Date.now();
  db.transaction(() => {
    for (const i of alvo) db.prepare("UPDATE maq_problemas SET lib = ?, lib_dia = ?, lib_por = ?, lib_em = ?, lib_obs = ? WHERE id = ?").run(decisao, diaDe(agora), nome, agora, obs, i.id);
    db.prepare("INSERT INTO maq_decisoes (id,org_id,maquina_id,decisao,itens,obs,por,via,created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, orgId, m.id, decisao, JSON.stringify(alvo.map(i => i.item)), obs, nome, via, agora);
    // Os outros superiores ficam sabendo: duas pessoas não decidem coisas opostas sem ver.
    naFila(orgId, "decisao:" + id, "grave", () => `*${m.nome}*: ${nome} decidiu que ${DECISAO[decisao]}.\nProblema: ${alvo.map(i => i.item).join(", ")}.${obs ? `\n"${obs}"` : ""}`, telefone);
  })();
  enviarAvisos().catch(e => console.error("[maquinas] aviso:", e.message));
  return travaDe(m.id);
}
export function doLink(token) {
  const l = /^[\w-]{20,40}$/.test(token || "") && db.prepare("SELECT * FROM maq_links WHERE token = ? AND created_at > ?").get(token, Date.now() - 7 * 86400000);
  const m = l && contaTemMaquinas(l.org_id) && db.prepare("SELECT * FROM maq_maquinas WHERE id = ? AND arquivada_em IS NULL").get(l.maquina_id);
  // Quem saiu da lista de Ajustes não autoriza mais, nem com um link antigo.
  return m && configDe(l.org_id).contatos.some(c => c.grave && c.telefone === l.telefone) ? { l, m } : falha("Este link não vale mais. Abra o CETRO ou peça outro.", 404);
}
export const paraSuperior = ({ l, m }) => ({ nome: l.nome, maquina: m.nome, placa: m.placa, empresa: db.prepare("SELECT name FROM orgs WHERE id = ?").get(l.org_id).name, trava: travaDe(m.id) });

export function paraOperador(m) {
  return {
    maquina: m.nome, placa: m.placa, empresa: db.prepare("SELECT name FROM orgs WHERE id = ?").get(m.org_id).name,
    itens: itensDa(m), dia: diaDe(), operadores: operadoresDe(m.org_id),
    trava: paraCelular(travaDe(m.id)),
  };
}
async function guardarFoto(dados) {
  const m = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(dados || "");
  if (!m) falha("A foto não chegou. Tire de novo.");
  let jpg;
  // Regravada: deita pelo celular, limita o tamanho e tira localização e qualquer coisa que não seja imagem.
  try { jpg = await sharp(Buffer.from(m[1], "base64")).rotate().resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 76 }).toBuffer(); }
  catch { falha("Não consegui abrir a foto. Tire de novo."); }
  return (await salvar({ buffer: jpg, mime: "image/jpeg", prefixo: "maquinas" })).url;
}
/* O operador fala em vez de escrever. O áudio fica guardado; com a transcrição
   ligada, o que ele disse vira o texto do problema sozinho. */
async function guardarAudio(dados) {
  const m = /^data:(audio\/(?:webm|mp4|ogg|mpeg|wav))[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(dados || "");
  const buffer = m && Buffer.from(m[2], "base64");
  if (!buffer || buffer.length < 200 || buffer.length > 2 * 1024 * 1024) return null;   // áudio ruim não pode segurar o checklist
  return { url: (await salvar({ buffer, mime: m[1], prefixo: "maquinas" })).url, buffer };
}
async function escutar(envioId, orgId, maquinaId, itemId, buffer) {
  const r = await transcreverAudio(buffer, { vocabulario: "Operador de máquina pesada explicando um defeito: pá carregadeira, caçamba, freio, mangueira, cilindro, vazamento, óleo, diesel, pneu, direção, embreagem, motor." });
  const texto = r.ok && limpo(r.texto ?? r.text, 300); if (!texto) return;
  const e = db.prepare("SELECT respostas FROM maq_envios WHERE id = ?").get(envioId), l = ler(e?.respostas, []);
  db.prepare("UPDATE maq_envios SET respostas = ? WHERE id = ?").run(JSON.stringify(l.map(x => x.id === itemId && !x.obs ? { ...x, obs: texto } : x)), envioId);
  refazerProblema(orgId, maquinaId, itemId);
}
/* O PROBLEMA ABERTO É O RESUMO DOS CHECKLISTS VÁLIDOS desde o último conserto.
   Sempre recalculado, nunca somado à mão: assim desconsiderar um checklist
   errado desfaz exatamente o que ele causou, e mais nada. */
function refazerProblema(orgId, maquinaId, itemId) {
  const aberto = db.prepare("SELECT id FROM maq_problemas WHERE maquina_id = ? AND item_id = ? AND resolvido_em IS NULL").get(maquinaId, itemId);
  const desde = db.prepare("SELECT MAX(resolvido_em) t FROM maq_problemas WHERE maquina_id = ? AND item_id = ?").get(maquinaId, itemId).t || 0;
  const vezes = db.prepare("SELECT operador_nome, feito_em, respostas FROM maq_envios WHERE maquina_id = ? AND anulado_em IS NULL AND feito_em > ? AND problemas + atencoes > 0 ORDER BY feito_em").all(maquinaId, desde)
    .map(e => ({ ...e, r: ler(e.respostas, []).find(x => x.id === itemId) })).filter(e => e.r && e.r.nota !== "bom");
  if (!vezes.length) { if (aberto) db.prepare("DELETE FROM maq_problemas WHERE id = ?").run(aberto.id); return; }
  const u = vezes.at(-1), ultimo = (c) => vezes.map(e => e.r[c]).filter(Boolean).at(-1) || null, grave = vezes.some(e => e.r.grave) ? 1 : 0, atencao = vezes.every(e => e.r.nota === "ok") ? 1 : 0;
  const v = [u.r.texto, grave, atencao, ultimo("obs"), ultimo("foto"), ultimo("audio"), u.operador_nome, vezes.length, vezes[0].feito_em, u.feito_em];
  if (aberto) db.prepare("UPDATE maq_problemas SET item=?, grave=?, atencao=?, obs=?, foto_url=?, audio_url=?, operador_nome=?, vezes=?, aberto_em=?, ultimo_em=? WHERE id=?").run(...v, aberto.id);
  else db.prepare("INSERT INTO maq_problemas (item,grave,atencao,obs,foto_url,audio_url,operador_nome,vezes,aberto_em,ultimo_em,id,org_id,maquina_id,item_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...v, randomUUID(), orgId, maquinaId, itemId);
}
/* Some da conta, fica no histórico. Se o pedido de autorização já tinha saído
   e deixou de existir, os superiores são avisados. */
function anular(m, envioId, quem) {
  const e = db.prepare("SELECT * FROM maq_envios WHERE id = ? AND maquina_id = ? AND anulado_em IS NULL").get(envioId, m.id);
  if (!e) return false;
  const antes = travaDe(m.id);
  db.prepare("UPDATE maq_envios SET anulado_em = ?, anulado_por = ? WHERE id = ?").run(Date.now(), quem, e.id);
  for (const r of ler(e.respostas, [])) if (r.nota !== "bom") refazerProblema(m.org_id, m.id, r.id);
  return !!antes;
}
function avisarSeSumiu(m, tinha, chave) {
  if (tinha && !travaDe(m.id)) naFila(m.org_id, "sumiu:" + chave, "grave", () => `*${m.nome}*: o checklist foi corrigido e não há mais problema grave. Não precisa autorizar.`);
}
export function desconsiderar(orgId, maquinaId, envioId, quem) {
  const m = maquinaDe(orgId, maquinaId);
  if (!db.prepare("SELECT 1 FROM maq_envios WHERE id = ? AND maquina_id = ? AND anulado_em IS NULL").get(envioId, m.id)) falha("Checklist não encontrado.", 404);
  db.transaction(() => avisarSeSumiu(m, anular(m, envioId, quem), envioId))();
  enviarAvisos().catch(e => console.error("[maquinas] aviso:", e.message));
}
const emAndamento = new Map();
export function receber(m, b) {
  const id = String(b.id || "");
  if (!/^[\w-]{16,60}$/.test(id)) falha("Envio inválido. Recarregue a página.");
  // O celular que não ouviu a resposta manda de novo: as duas chegadas esperam a mesma gravação.
  const chave = m.id + id;
  if (!emAndamento.has(chave)) emAndamento.set(chave, gravar(m, id, b).finally(() => emAndamento.delete(chave)));
  return emAndamento.get(chave);
}
async function gravar(m, id, b) {
  const ja = db.prepare("SELECT maquina_id, problemas, grave FROM maq_envios WHERE id = ?").get(id);
  if (ja) return ja.maquina_id === m.id ? { ok: true, repetido: true, problemas: ja.problemas, grave: !!ja.grave, trava: paraCelular(travaDe(m.id)) } : falha("Envio inválido. Recarregue a página.");
  const op = operadoresDe(m.org_id).find(o => o.id === b.operador_id);
  const nome = op ? op.nome : limpo(b.operador_nome, 60);
  if (!nome) falha("Diga quem é você.");
  /* A lista que vale é a que o operador VIU (o celular pode estar sem sinal e
     a gestão ter mudado o modelo). A gravidade vem do modelo quando o item
     ainda existe; quando não existe mais, vale a que estava na página. */
  const atual = new Map(itensDa(m).map(i => [i.id, i])), dadas = Array.isArray(b.respostas) ? b.respostas.slice(0, 20) : [], vistos = new Set();
  const resp = dadas.filter(r => r && /^[\w-]{1,40}$/.test(r.id || "") && !vistos.has(r.id) && vistos.add(r.id)).map(r => {
    const i = atual.get(r.id) || { id: r.id, texto: limpo(r.texto, 90), grave: !!r.grave };
    const bom = r.nota === "bom";
    return { id: i.id, texto: i.texto, item_grave: !!i.grave, grave: !!i.grave && r.nota === "problema", nota: r.nota, obs: bom ? "" : limpo(r.obs, 300), foto: bom ? null : r.foto, audio: bom ? null : r.audio };
  }).filter(r => r.texto);
  if (!resp.length || dadas.some(r => !["bom", "ok", "problema"].includes(r?.nota))) falha("Responda todos os itens.");
  const agora = Date.now(), dito = Number(b.feito_em);
  // Sem sinal, o envio pode subir depois: vale a hora do celular, até 3 dias para trás e nunca no futuro.
  const feito = dito > agora - 3 * 86400000 && dito <= agora ? dito : agora;
  const medida = m.medidor !== "nao" && Number(b.medida) > 0 && Number(b.medida) < 1e7 ? Number(b.medida) : null;
  const foto_url = await guardarFoto(b.foto);
  const falas = [];
  for (const r of resp) { if (r.foto) r.foto = await guardarFoto(r.foto); const a = r.audio && await guardarAudio(r.audio); r.audio = a?.url || null; if (a) falas.push([r.id, a.buffer]); }
  const apontados = resp.filter(r => r.nota !== "bom"), ruins = apontados.filter(r => r.nota === "problema"), grave = ruins.some(r => r.grave), segundos = Number(b.segundos) > 0 ? Math.min(86400, Math.round(b.segundos)) : null;
  let pedir = false;
  db.transaction(() => {
    // "Errei, fazer de novo": vale por 2 horas, só para o checklist que este celular mandou (ele é quem sabe o id).
    const errado = /^[\w-]{16,60}$/.test(b.corrige || "") && db.prepare("SELECT id FROM maq_envios WHERE id = ? AND recebido_em > ?").get(b.corrige, agora - 2 * 3600000);
    const tinha = errado && anular(m, errado.id, "o próprio operador, que refez");
    db.prepare(`INSERT INTO maq_envios (id,org_id,maquina_id,operador_id,operador_nome,dia,feito_em,recebido_em,segundos,medida,foto_url,respostas,problemas,grave,atencoes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, m.org_id, m.id, op?.id || null, nome, diaDe(feito), feito, agora, segundos, medida, foto_url, JSON.stringify(resp), ruins.length, grave ? 1 : 0, apontados.length - ruins.length);
    for (const r of apontados) refazerProblema(m.org_id, m.id, r.id);
    avisarSeSumiu(m, tinha, id);
    // O que já foi autorizado não vira pedido de novo todo dia; grave novo, ou sem resposta, vira.
    const t = grave && travaDe(m.id); pedir = !!t && t.estado !== "liberada";
    if (pedir) naFila(m.org_id, "grave:" + id, "grave", c => `🚨 *${m.nome}${m.placa ? " (" + m.placa + ")" : ""} espera sua autorização*\n${t.itens.filter(i => !i.liberado).map(i => `• ${i.item}${i.obs ? ": " + i.obs : ""}`).join("\n")}\n\nOperador: ${nome}, às ${horaDe(feito)}.\nVeja e decida aqui:\n${linkPara(m, c)}`);
  })();
  if (pedir || b.corrige) enviarAvisos().catch(e => console.error("[maquinas] aviso:", e.message));
  if (pedir) {
    for (const u of db.prepare("SELECT id FROM users WHERE org_id = ? AND role = 'adm' AND status = 'ativo' AND COALESCE(master,0) = 0").all(m.org_id))
      avisar(u.id, { titulo: `${m.nome} espera sua autorização`, corpo: ruins.filter(r => r.grave).map(r => r.texto).join(", ") }).catch(() => {});
  }
  if (falas.length && transcricaoConfigurada()) (async () => { for (const [item, som] of falas) await escutar(id, m.org_id, m.id, item, som); })().catch(e => console.error("[maquinas] áudio:", e.message));
  return { ok: true, problemas: ruins.length, grave, trava: paraCelular(travaDe(m.id)) };
}

/* ===== avisos no WhatsApp ===== */
function linkPara(m, c) {
  const token = randomBytes(18).toString("base64url");
  db.prepare("INSERT INTO maq_links (token,org_id,maquina_id,nome,telefone,created_at) VALUES (?,?,?,?,?,?)").run(token, m.org_id, m.id, c.nome, c.telefone, Date.now());
  return `${(process.env.APP_URL || "").replace(/\/$/, "")}/m/a/${token}`;
}
function naFila(orgId, chave, tipo, texto, menos = null) {
  for (const c of configDe(orgId).contatos.filter(c => c[tipo] && c.telefone !== menos))
    db.prepare("INSERT OR IGNORE INTO maq_avisos (chave,org_id,nome,telefone,texto,created_at) VALUES (?,?,?,?,?,?)").run(`${chave}:${c.telefone}`, orgId, c.nome, c.telefone, texto(c), Date.now());
}
let enviando = false, deNovo = false;
export async function enviarAvisos() {
  // Aviso que entra na fila durante um envio sai logo depois dele, sem esperar o próximo minuto.
  if (enviando) { deNovo = true; return; }
  enviando = true; deNovo = false;
  try {
    const agora = Date.now();
    for (const a of db.prepare("SELECT * FROM maq_avisos WHERE enviado_em IS NULL AND tentativas < 6 AND created_at > ? AND (tentado_em IS NULL OR tentado_em < ? - 60000 * tentativas) ORDER BY created_at LIMIT 20").all(agora - 6 * 3600000, agora)) {
      if (!contaTemMaquinas(a.org_id)) continue;
      db.prepare("UPDATE maq_avisos SET tentativas = tentativas + 1, tentado_em = ? WHERE chave = ?").run(Date.now(), a.chave);
      try { await sendText({ orgId: a.org_id, toPhone: a.telefone, text: a.texto }); db.prepare("UPDATE maq_avisos SET enviado_em = ?, erro = NULL WHERE chave = ?").run(Date.now(), a.chave); }
      catch (e) { db.prepare("UPDATE maq_avisos SET erro = ? WHERE chave = ?").run(String(e.message).slice(0, 200), a.chave); }
    }
  } finally { enviando = false; }
  if (deNovo) return enviarAvisos();
}
const diaDaSemana = (dia) => new Date(dia + "T12:00:00Z").getUTCDay();
export function situacaoDoDia(orgId, dia = diaDe()) {
  const cfg = configDe(orgId), hoje = dia === diaDe(), trabalha = cfg.dias.includes(diaDaSemana(dia));
  const ultimos = new Map();
  for (const e of db.prepare("SELECT * FROM maq_envios WHERE org_id = ? AND dia = ? AND anulado_em IS NULL ORDER BY feito_em").all(orgId, dia)) ultimos.set(e.maquina_id, { e, n: (ultimos.get(e.maquina_id)?.n || 0) + 1 });
  const abertos = new Map(db.prepare("SELECT maquina_id, COUNT(*) n, MAX(grave) g FROM maq_problemas WHERE org_id = ? AND resolvido_em IS NULL GROUP BY maquina_id").all(orgId).map(x => [x.maquina_id, x]));
  return maquinasDe(orgId).filter(m => diaDe(m.created_at) <= dia).map(m => {
    const u = ultimos.get(m.id), a = abertos.get(m.id);
    const t = hoje ? travaDe(m.id) : null;   // a autorização é de agora; dia passado mostra só o que foi apontado
    const estado = u && t ? t.estado : u ? (u.e.grave ? "grave" : u.e.problemas ? "problema" : u.e.atencoes ? "atencao" : "feito") : hoje && m.parada ? "parada" : m.folga_dia === dia ? "folga" : !trabalha ? "sem_expediente" : "falta";
    return { id: m.id, nome: m.nome, placa: m.placa, estado, abertos: a?.n || 0, aberto_grave: !!a?.g, trava: t,
      envio: u ? { id: u.e.id, nome: u.e.operador_nome, feito_em: u.e.feito_em, segundos: u.e.segundos, medida: u.e.medida, problemas: u.e.problemas, vezes: u.n } : null };
  });
}
// Roda de minuto em minuto: passou do horário combinado, avisa quem faltou. Uma vez por dia.
export function cobrarFaltas(agora = Date.now()) {
  const dia = diaDe(agora), hora = horaDe(agora);
  for (const { id } of db.prepare("SELECT id FROM orgs WHERE maquinas = 1").all()) {
    const cfg = configDe(id);
    if (cfg.faltas_dia === dia || hora < cfg.hora_limite || !cfg.dias.includes(diaDaSemana(dia))) continue;
    const todas = situacaoDoDia(id, dia), faltam = todas.filter(m => m.estado === "falta"), fizeram = todas.filter(m => m.envio).length;
    db.prepare("UPDATE maq_config SET faltas_dia = ? WHERE org_id = ?").run(dia, id);
    if (faltam.length) naFila(id, `faltas:${id}:${dia}`, "faltas", () => `*Checklist de ${diaBR(dia)}*\nAté as ${hora}, ${faltam.length === 1 ? "falta 1 máquina" : `faltam ${faltam.length} máquinas`}:\n${faltam.map(m => `• ${m.nome}${m.placa ? " (" + m.placa + ")" : ""}`).join("\n")}${fizeram ? `\n\n${fizeram === 1 ? "1 já fez" : fizeram + " já fizeram"}.` : ""}`);
  }
}

/* ===== leitura da gestão ===== */
export const problemasDe = (orgId, maquinaId = null) => db.prepare(`SELECT p.*, m.nome AS maquina, m.placa FROM maq_problemas p JOIN maq_maquinas m ON m.id = p.maquina_id
  WHERE p.org_id = ? AND p.resolvido_em IS NULL AND m.arquivada_em IS NULL ${maquinaId ? "AND p.maquina_id = ?" : ""} ORDER BY p.grave DESC, p.atencao, m.nome COLLATE NOCASE, p.aberto_em`).all(...[orgId, maquinaId].filter(Boolean));
export function mexerNoProblema(orgId, id, { peca, resolvido }, quem) {
  const p = db.prepare("SELECT * FROM maq_problemas WHERE id = ? AND org_id = ?").get(id, orgId) || falha("Problema não encontrado.", 404);
  if (peca !== undefined) db.prepare("UPDATE maq_problemas SET peca = ? WHERE id = ?").run(limpo(peca, 300) || null, id);
  if (resolvido === true && !p.resolvido_em) db.prepare("UPDATE maq_problemas SET resolvido_em = ?, resolvido_por = ? WHERE id = ?").run(Date.now(), quem, id);
}
export function historicoDe(orgId, id) {
  maquinaDe(orgId, id);
  return {
    envios: db.prepare("SELECT * FROM maq_envios WHERE org_id = ? AND maquina_id = ? ORDER BY feito_em DESC LIMIT 30").all(orgId, id).map(e => ({ ...e, grave: !!e.grave, respostas: ler(e.respostas, []) })),
    decisoes: db.prepare("SELECT id, decisao, itens, obs, por, created_at FROM maq_decisoes WHERE org_id = ? AND maquina_id = ? ORDER BY created_at DESC LIMIT 30").all(orgId, id).map(x => ({ ...x, itens: ler(x.itens, []) })),
    resolvidos: db.prepare("SELECT id, item, grave, obs, peca, aberto_em, resolvido_em, resolvido_por FROM maq_problemas WHERE org_id = ? AND maquina_id = ? AND resolvido_em IS NOT NULL ORDER BY resolvido_em DESC LIMIT 30").all(orgId, id),
  };
}
export const avisosComFalha = (orgId) => db.prepare("SELECT nome, erro, created_at FROM maq_avisos WHERE org_id = ? AND enviado_em IS NULL AND erro IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 5").all(orgId, Date.now() - 2 * 86400000);
