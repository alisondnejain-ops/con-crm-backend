/* O ASSISTENTE (Claude) E A NUVEM DE SUPORTE (05/10/2026).

   `/assistente` — configurar a conta conversando. Só quem administra a conta
   (gestor, ou o dono da conta de autônomo): é configuração, e as ferramentas
   chamam rotas que já são da gestão. Fica atrás do porteiro da assinatura,
   como o resto do sistema.

   `/suporte` — a nuvem do canto da tela, para TODO mundo da equipe. Fica
   FORA do porteiro de propósito: conta travada por pagamento é justamente a
   que mais precisa falar com o suporte. Exige só estar logado.

   `/suporte/hub` — a configuração do suporte e a lista de chamados, no hub do
   master. */

import express, { Router } from "express";
import { registrar } from "../services/iauso.js";
import { transcreverAudio, transcricaoConfigurada } from "../services/leitura-midia.js";
import db from "../db.js";
import { authRequired, soMaster, ehDonoAutonomo } from "../auth.js";
import { marcarMontado } from "../services/kit-negocio.js";
import { daEquipeConHub } from "../services/interno.js";
import {
  conversar, conversaAtual, novaConversa, itensDa, disponibilidade,
  ferramentasDeConfig, executorDeConfig, sistemaDeConfig,
  FERRAMENTAS_CONSULTA, executorDeConsulta, sistemaDeConsulta, menuDoCorpo,
} from "../services/assistente.js";
import {
  sistemaDeSuporte, FERRAMENTAS_SUPORTE, executorDeSuporte,
  chamadoAberto, mensagensDo, abrirChamado, mensagemDoCliente, fecharChamado,
  respostaDoSuporte, configDoSuporte, salvarConfig, testarEnvio, chamadosParaOHub, chamadosEsperando,
} from "../services/suporte.js";
import { montarAnexos } from "../services/assistente-anexos.js";

const orgDe = (orgId) => db.prepare("SELECT id, name, tipo, negocio, negocio_montado_em FROM orgs WHERE id = ?").get(orgId);
const textoDoCorpo = (req) => String(req.body?.texto || "").trim().slice(0, 4000);

/* ===== O ASSISTENTE =====
   Dois modos, decididos AQUI e não na tela: quem administra a conta (gestor,
   ou o dono da conta de autônomo) configura; a atendente e o corretor só
   CONSULTAM (05/10/2026) — tiram dúvidas e pesquisam, sem nenhuma ferramenta
   que mude a conta. As conversas dos dois modos são separadas (`tipo`). */
export const assistente = Router();
const configura = (user) => user.role === "adm" || ehDonoAutonomo(user);
const modoDe = (user) => (configura(user) ? "config" : "consulta");

assistente.get("/", (req, res) => {
  const modo = modoDe(req.user);
  const c = conversaAtual(req.user.id, modo);
  // `parou`: o último trabalho ficou no meio — a tela oferece continuar.
  res.json({ ...disponibilidade(req.user, modo), modo, itens: itensDa(c), parou: !!(c && c.pendente),
    teto_texto: TETO_TEXTO[modo], anexos: modo === "config" });
});

/* A montagem da conta de outro ramo terminou (services/kit-negocio.js). Só quem
   administra a conta; quem chama é a ferramenta concluir_montagem. */
assistente.post("/montagem/concluir", (req, res) => {
  if (!configura(req.user)) return res.status(403).json({ error: "Só quem administra a conta conclui a montagem." });
  marcarMontado(req.user.org_id);
  res.json({ ok: true });
});

assistente.post("/nova", (req, res) => {
  const modo = modoDe(req.user);
  novaConversa(req.user, modo);
  res.json({ ...disponibilidade(req.user, modo), modo, itens: [], teto_texto: TETO_TEXTO[modo], anexos: modo === "config" });
});

/* O GESTOR ESCREVE MAIS E MANDA ARQUIVO (07/10/2026, pedido do Ali — "essa
   liberdade maior é apenas para gestores"). O teto do texto e os anexos são
   decididos AQUI, pelo modo: a tela só esconde o botão, e esconder botão não
   é trava. Texto acima do teto é recusado com a frase, não cortado calado —
   cortar faria a IA responder a um pedido que não é o que a pessoa escreveu. */
export const TETO_TEXTO = { config: 30000, consulta: 4000 };

// O que cada modo leva para a conversa — o mesmo na pergunta e na continuação.
function parametrosDoModo(modo, user, conversa, autorizacao, menu) {
  return modo === "config" ? {
    conversa, user, tipo: "config", effort: "medium", voltas: 25,
    system: sistemaDeConfig(user, orgDe(user.org_id)),
    tools: ferramentasDeConfig(),
    executar: executorDeConfig({ autorizacao, user, conversaId: conversa.id, menu }),
  } : {
    conversa, user, tipo: "consulta", effort: "medium", voltas: 15,
    system: sistemaDeConsulta(user, orgDe(user.org_id)),
    tools: FERRAMENTAS_CONSULTA(),
    executar: executorDeConsulta({ autorizacao, user, conversaId: conversa.id, menu }),
  };
}
/* FALAR COM O CLAUDE POR ÁUDIO (11/11/2026, services/leitura-midia.js): o
   microfone do painel grava, o servidor transcreve e devolve o TEXTO, que
   vai para o campo — a pessoa confere e manda. Não manda sozinho: a
   transcrição pode errar um nome, e um pedido de configuração errado é
   trabalho desfeito. O corpo é o áudio cru (o tipo vem no cabeçalho), lido
   só por esta rota. Até 30 por hora por pessoa. */
const pedidosDeVoz = new Map();
assistente.post("/transcrever", express.raw({ type: () => true, limit: "15mb" }), async (req, res) => {
  if (!transcricaoConfigurada()) return res.status(503).json({ error: "A transcrição de áudio não está ligada nesta instalação." });
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf || buf.length < 500) return res.status(400).json({ error: "O áudio chegou vazio. Grave de novo." });
  const agora = Date.now();
  const meus = (pedidosDeVoz.get(req.user.id) || []).filter(t => agora - t < 3600000);
  if (meus.length >= 30) return res.status(429).json({ error: "São até 30 áudios por hora. Escreva o pedido, ou tente daqui a pouco." });
  meus.push(agora); pedidosDeVoz.set(req.user.id, meus);
  const r2 = await transcreverAudio(buf);
  if (!r2.ok) return res.status(422).json({ error: r2.erro });
  registrar({ orgId: req.user.org_id, userId: req.user.id, recurso: "transcricao", uso: { entrada: 0, saida: 0 },
    modelo: process.env.TRANSCRICAO_MODELO || "gpt-4o-transcribe",
    custo: r2.segundos ? Math.round(r2.segundos / 60 * Number(process.env.TRANSCRICAO_CUSTO_MIN || 0.006) * 1e6) / 1e6 : 0 });
  res.json({ ok: true, texto: r2.texto });
});

assistente.post("/mensagem", async (req, res) => {
  const modo = modoDe(req.user);
  /* CONTINUAÇÃO AUTOMÁTICA (08/10/2026): o trabalho da pergunta anterior
     parou pelo tempo de uma requisição e a tela pede para seguir. Não é
     pergunta nova: não traz texto nem arquivo e não conta no limite do mês —
     o trabalho já foi pago quando a pessoa perguntou. */
  if (req.body?.continuar === true) {
    const conversa = conversaAtual(req.user.id, modo);
    if (!conversa || !conversa.pendente) return res.json({ itens: [], parou: false, falhou: false, ...disponibilidade(req.user, modo), modo });
    const autorizacao = req.headers.authorization;
    const menu = menuDoCorpo(req.body?.menu);
    const r = await conversar({ ...parametrosDoModo(modo, req.user, conversa, autorizacao, menu), continuar: true, texto: "" });
    return res.json({ ...r, ...disponibilidade(req.user, modo), modo, teto_texto: TETO_TEXTO[modo], anexos: modo === "config" });
  }
  const bruto = String(req.body?.texto || "").trim();
  const teto = TETO_TEXTO[modo];
  if (bruto.length > teto) return res.status(400).json({ error: `O texto tem ${bruto.length.toLocaleString("pt-BR")} caracteres; o máximo é ${teto.toLocaleString("pt-BR")}.` });
  const temAnexos = Array.isArray(req.body?.anexos) && req.body.anexos.length > 0;
  if (temAnexos && modo !== "config") return res.status(403).json({ error: "Mandar arquivos para o Claude é só da gestão." });
  const anexos = temAnexos ? await montarAnexos(req.body.anexos) : null;
  if (anexos?.erro) return res.status(400).json({ error: anexos.erro });
  const texto = bruto || (temAnexos ? "(sem texto — veja o que mandei)" : "");
  if (!texto) return res.status(400).json({ error: modo === "config" ? "Escreva o que você quer configurar." : "Escreva a sua pergunta." });
  const disp = disponibilidade(req.user, modo);
  if (!disp.disponivel) return res.status(409).json({ error: disp.motivo });
  const conversa = conversaAtual(req.user.id, modo) || novaConversa(req.user, modo);
  const autorizacao = req.headers.authorization;
  const menu = menuDoCorpo(req.body?.menu);
  const r = await conversar({ ...parametrosDoModo(modo, req.user, conversa, autorizacao, menu), texto, anexos });
  res.json({ ...r, ...disponibilidade(req.user, modo), modo, teto_texto: TETO_TEXTO[modo], anexos: modo === "config" });
});

/* ===== NUVEM DE SUPORTE ===== */
export const suporte = Router();
suporte.use(authRequired);

function estado(user, { marcarLidas = false } = {}) {
  const ch = chamadoAberto(user.id)
    || db.prepare(`SELECT * FROM suporte_chamados WHERE user_id = ? AND status = 'fechado'
        AND fechado_em > ? ORDER BY fechado_em DESC LIMIT 1`).get(user.id, Date.now() - 6 * 3600000) || null;
  const naoLidas = ch ? db.prepare(`SELECT COUNT(*) n FROM suporte_mensagens
    WHERE chamado_id = ? AND de IN ('suporte','sistema') AND lida = 0`).get(ch.id).n : 0;
  if (ch && marcarLidas) db.prepare("UPDATE suporte_mensagens SET lida = 1 WHERE chamado_id = ? AND lida = 0").run(ch.id);
  return {
    ia: { ...disponibilidade(user, "suporte"), itens: itensDa(conversaAtual(user.id, "suporte")) },
    chamado: ch ? { numero: ch.numero, status: ch.status, mensagens: mensagensDo(ch.id) } : null,
    nao_lidas: naoLidas,
  };
}

suporte.get("/", (req, res) => res.json(estado(req.user, { marcarLidas: req.query.ler === "1" })));
suporte.get("/nao-lidas", (req, res) => res.json({ nao_lidas: estado(req.user).nao_lidas }));

suporte.post("/mensagem", async (req, res) => {
  const texto = textoDoCorpo(req);
  if (!texto) return res.status(400).json({ error: "Escreva a sua dúvida." });

  // Conversa com o suporte aberta: vai direto para a pessoa.
  if (chamadoAberto(req.user.id)) {
    const r = await mensagemDoCliente(req.user, texto);
    if (r.erro) return res.status(400).json({ error: r.erro });
    return res.json({ ...estado(req.user, { marcarLidas: true }), aviso: r.aviso });
  }
  /* Sem IA (chave ausente ou teto do mês): a dúvida vai para uma pessoa —
     a nuvem nunca fica sem resposta por causa da IA. */
  const disp = disponibilidade(req.user, "suporte");
  if (!disp.disponivel) {
    await abrirChamado(req.user, { resumo: texto });
    return res.json(estado(req.user, { marcarLidas: true }));
  }
  const conversa = conversaAtual(req.user.id, "suporte") || novaConversa(req.user, "suporte");
  const r = await conversar({
    conversa, user: req.user, tipo: "suporte", texto, effort: "low",
    system: sistemaDeSuporte(req.user, orgDe(req.user.org_id)),
    tools: FERRAMENTAS_SUPORTE, executar: executorDeSuporte(),
  });
  res.json({ ...estado(req.user), navegar: r.navegar, humano: r.humano });
});

/* "Falar com o suporte" — pelo formulário da nuvem (05/10/2026, pedido do
   Ali): o nome de quem está pedindo e um breve resumo vêm ANTES de o chamado
   abrir, para o suporte já chegar sabendo com quem fala e do que se trata. */
suporte.post("/humano", async (req, res) => {
  const resumo = String(req.body?.resumo || "").trim();
  if (resumo.length < 5) return res.status(400).json({ error: "Escreva um breve resumo do que você precisa." });
  const nome = String(req.body?.nome || "").trim();
  const r = await abrirChamado(req.user, { resumo, nome: nome || req.user.name, contato: req.body?.contato });
  res.json({ ...estado(req.user, { marcarLidas: true }), entregue: r.entregue });
});

suporte.post("/fechar", async (req, res) => {
  await fecharChamado(chamadoAberto(req.user.id), "cliente");
  res.json(estado(req.user, { marcarLidas: true }));
});

// Recomeçar a conversa com a IA (a anterior fica guardada).
suporte.post("/nova", (req, res) => {
  novaConversa(req.user, "suporte");
  res.json(estado(req.user));
});

/* ===== HUB DO MASTER E TELA DE SUPORTE DO AMBIENTE INTERNO =====

   A configuração (número que recebe, linha que envia) continua só do master.
   A FILA de chamados abre também para a equipe do CETRO — quem está ativo
   no ambiente interno (05/10/2026): o suporte vai ser um time, e cada pessoa
   dele responde de dentro do sistema, com o próprio login. */
const equipeDeSuporte = (req, res, next) => {
  const master = db.prepare("SELECT master FROM users WHERE id = ?").get(req.user.id)?.master;
  if (master || daEquipeConHub(req.user.id)) return next();
  res.status(403).json({ error: "Área restrita à equipe do CETRO." });
};

suporte.get("/chamados", equipeDeSuporte, (req, res) => res.json({ chamados: chamadosParaOHub(), config: configDoSuporte(), esperando: chamadosEsperando() }));
// O número ao lado de "Suporte" no menu do ambiente interno.
suporte.get("/chamados/esperando", equipeDeSuporte, (req, res) => res.json({ esperando: chamadosEsperando() }));

suporte.get("/hub", soMaster, (req, res) => res.json({
  config: configDoSuporte(), chamados: chamadosParaOHub(),
  contas: db.prepare(`SELECT o.id, o.name, (SELECT COUNT(*) FROM canais c WHERE c.org_id = o.id
      AND c.tipo = 'imobiliaria' AND c.token IS NOT NULL AND c.token <> '') AS linha
    FROM orgs o ORDER BY o.name`).all().map(o => ({ id: o.id, nome: o.name, linha_ligada: !!o.linha })),
}));

suporte.patch("/hub/config", soMaster, (req, res) => {
  const r = salvarConfig(req.body || {});
  if (r.erro) return res.status(400).json({ error: r.erro });
  res.json(r);
});

suporte.post("/hub/teste", soMaster, async (req, res) => {
  const r = await testarEnvio();
  if (!r.ok) return res.status(502).json({ error: r.erro });
  res.json({ ok: true });
});

const chamadoDoHub = (req, res) => {
  const ch = db.prepare("SELECT * FROM suporte_chamados WHERE id = ?").get(req.params.id);
  if (!ch) { res.status(404).json({ error: "Chamado não encontrado." }); return null; }
  return ch;
};
suporte.get("/hub/chamados/:id", equipeDeSuporte, (req, res) => {
  const ch = chamadoDoHub(req, res); if (!ch) return;
  res.json({ numero: ch.numero, status: ch.status, resumo: ch.resumo, mensagens: mensagensDo(ch.id) });
});
suporte.post("/hub/chamados/:id/responder", equipeDeSuporte, async (req, res) => {
  const ch = chamadoDoHub(req, res); if (!ch) return;
  const r = await respostaDoSuporte(ch, textoDoCorpo(req), { viaPainel: true, por: req.user.name || null });
  if (r.erro) return res.status(400).json({ error: r.erro });
  res.json({ ok: true, mensagens: mensagensDo(ch.id) });
});
suporte.post("/hub/chamados/:id/fechar", equipeDeSuporte, async (req, res) => {
  const ch = chamadoDoHub(req, res); if (!ch) return;
  await fecharChamado(ch, "suporte");
  res.json({ ok: true });
});
