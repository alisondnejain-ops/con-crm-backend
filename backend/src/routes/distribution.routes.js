import { Router } from "express";
import { paisDaOrg, definirPaisDaOrg } from "../services/pais-da-org.js";
import { filaDaVez, QUEM_RECEBE } from "../services/rodizio.js";
import { filaDoLead, filaDaCatraca, pegarProximoDoLead, marcarQueRecebeuNoLead, listar as listarCatracas,
  criar as criarCatraca, editar as editarCatraca, apagar as apagarCatraca, definirCatracaDoLead,
  ErroCatraca } from "../services/catracas.js";
import { relatorioDasCatracas, relatorioDaCatraca } from "../services/relatorio-catracas.js";
import db from "../db.js";
import { vezDasAtendentes } from "../services/catraca.js";
import { authRequired, roles, semMaster, rolesOuPermissao, soDiretoria, supervisiona, podeVerLead, ehDiretoria } from "../auth.js";
import { tabelaLibera, alcanceDe, gerenciaDe } from "../services/acesso.js";
import { avisar, configurado as pushConfigurado, inscricoesDe } from "../services/push.js";
import { trocarResponsavel } from "../services/movimento.js";
import { aplicarCorte, registrar, historico, resumoDoDia, expedienteDa,
  lerHorario, proximoCorte, PADRAO, validarPonto, ehPonto } from "../services/expediente.js";
import { doDia as plantaoDoDia, TURNOS as TURNOS_PLANTAO } from "../services/plantao.js";
import { esperando, minutosDaOrg, definirMinutos } from "../services/alerta.js";
import { configDoPrazo, definirConfigDoPrazo, etapasComPrazo, etapasComAcaoPropria } from "../services/prazo-vencido.js";
import { estadoDaLeitura } from "../services/leitura-midia.js";

const r = Router();
r.use(authRequired);

/* O corte do fim do expediente roda ANTES de qualquer leitura ou escrita de
   disponibilidade. É o que garante a regra mesmo se o servidor tiver ficado
   fora do ar às 18:00: a primeira pessoa que abrir a tela no dia seguinte já
   encontra todo mundo desligado. É idempotente e custa uma consulta. */
r.use((req, _res, next) => { try { aplicarCorte(req.user.org_id); } catch (e) {} next(); });

// Quem atende (corretores + SDR) com o status de disponibilidade de hoje.
/* Quem entra na catraca: só CORRETOR.
   A atendente saía nesta lista como se fosse mais um de prontidão, e de lá
   dava para ligar a chave dela com um clique — pulando o ponto. Ela não
   disputa lead na catraca; o que ela marca é presença. */
r.get("/attendants", roles("sdr", "adm"), (req, res) => {
  const rows = db.prepare(
    `SELECT u.id,u.name,u.role,u.available FROM users u WHERE u.org_id = ? AND ${QUEM_RECEBE("u")}${semMaster("u")} ORDER BY u.name`
  ).all(req.user.org_id);
  // O gerente vê só a gerência dele (11/12/2026), como nas catracas.
  const g = gerenciaNaCatraca(req.user);
  res.json(rows.filter(u => !g || g.has(u.id)).map(u => ({ ...u, available: !!u.available })));
});

/* QUEM ENTRA NA CATRACA, PESSOA POR PESSOA (11/12/2026, pedido do Fernando).
   Diretor, gestor ou gerente entra na catraca quando a diretoria liga a chave
   dele; aí recebe lead só quando marca disponível, como o corretor. A lista é
   de quem a gestão vê; mudar é da diretoria (sem diretor na conta, o gestor). */
r.get("/na-catraca", roles("adm"), (req, res) => {
  const rows = db.prepare(`SELECT u.id,u.name,u.cargo,u.available,u.na_catraca FROM users u
    WHERE u.org_id = ? AND u.role = 'adm' AND u.status = 'ativo'${semMaster("u")} ORDER BY u.name`).all(req.user.org_id);
  const g = gerenciaNaCatraca(req.user);
  res.json({ pode_editar: ehDiretoria(req.user),
    pessoas: rows.filter(u => !g || g.has(u.id)).map(u => ({ id: u.id, name: u.name, diretor: u.cargo === "diretor",
      available: !!u.available, na_catraca: !!u.na_catraca })) });
});
r.patch("/na-catraca/:id", roles("adm"), soDiretoria, (req, res) => {
  if (typeof req.body?.ligado !== "boolean") return res.status(400).json({ error: "Diga se a pessoa entra na catraca ou não." });
  const alvo = db.prepare(`SELECT id FROM users u WHERE u.id = ? AND u.org_id = ? AND u.role = 'adm'${semMaster("u")}`)
    .get(req.params.id, req.user.org_id);
  if (!alvo) return res.status(404).json({ error: "Pessoa não encontrada entre os gestores desta conta." });
  db.prepare("UPDATE users SET na_catraca = ? WHERE id = ?").run(req.body.ligado ? 1 : null, alvo.id);
  res.json({ ok: true, na_catraca: req.body.ligado });
});

// Catraca dos ATENDENTES — só o gestor. É a fila de quem recebe os leads que
// entram, com quantos cada uma já pegou e quem é a próxima da vez — a MESMA
// conta da catraca (`vezDasAtendentes`), senão a tela diria um nome e o lead
// cairia em outro. `ia: true` = nenhuma ativa, e a IA está cobrindo.
r.get("/atendentes", roles("adm"), (req, res) => {
  const vez = vezDasAtendentes(req.user.org_id);
  const emAberto = db.prepare(
    "SELECT COUNT(*) n FROM leads WHERE assigned_to = ? AND closed_at IS NULL AND stage NOT IN ('Venda','Perdido')"
  );
  res.json({
    proximo: vez.proximo,
    ia_cobrindo: vez.ia,
    atendentes: vez.ordem.map(u => ({
      ...u,
      available: !!u.available,
      proximo_da_vez: u.id === vez.proximo,
      em_aberto: emAberto.get(u.id).n,
    })),
  });
});

/* Prontidão do dia. O próprio usuário pode se prontificar; SDR/ADM ajustam a
   de qualquer um.
   Toda mudança vira uma linha no histórico, com a hora e quem fez — é o que
   permite separar "ele se prontificou" de "o sistema desligou no fim do dia". */
r.post("/availability", (req, res) => {
  const { user_id, available } = req.body || {};
  const target = user_id || req.user.id;
  if (target !== req.user.id && !["sdr", "adm"].includes(req.user.role) && !tabelaLibera(req.user, "catracas.config", "editar"))
    return res.status(403).json({ error: "Só a SDR/ADM altera a disponibilidade de outros" });

  const alvo = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(target, req.user.org_id);
  if (!alvo) return res.status(404).json({ error: "Pessoa não encontrada" });
  // O gerente muda a disponibilidade só de quem é da gerência dele (08/12/2026).
  const minhaGerencia = alcanceDe(req.user);
  if (target !== req.user.id && minhaGerencia.gerente && !minhaGerencia.ids.has(target))
    return res.status(403).json({ error: "Esta pessoa não é da sua gerência." });

  const ligar = !!available;
  /* Ponto da atendente: entrada só é aceita com o local declarado, e "fora da
     imobiliária" exige o motivo. A conferência é aqui, no servidor — deixar
     isso só no popup permitiria bater ponto em branco chamando a rota direto.
     Vale inclusive quando é o gestor quem marca por ela. */
  const impedimento = validarPonto({ role: alvo.role, ativo: ligar,
    local: req.body?.local, observacao: req.body?.observacao });
  if (impedimento) return res.status(400).json({ error: impedimento, precisa_local: true });

  // Clicar duas vezes no mesmo estado não vira duas linhas no histórico.
  if (!!alvo.available === ligar) return res.json({ ok: true, sem_mudanca: true, available: ligar });

  db.prepare("UPDATE users SET available = ?, available_desde = ? WHERE id = ?")
    .run(ligar ? 1 : 0, ligar ? Date.now() : null, alvo.id);
  /* Se a pessoa está escalada hoje, isso entra no registro. É a mesma ideia
     do ponto da atendente: a marcação passa a dizer em que condição ela foi
     feita, e não só a hora. Depois dá para separar "se prontificou num dia
     comum" de "se prontificou no dia do plantão dele". */
  const escalaHoje = plantaoDoDia(req.user.org_id);
  const meusTurnos = TURNOS_PLANTAO.filter(t => escalaHoje[t].some(x => x.user_id === alvo.id));

  registrar({ orgId: req.user.org_id, userId: alvo.id, ativo: ligar,
    plantao: meusTurnos.length ? meusTurnos.join(",") : null,
    origem: target === req.user.id ? "proprio" : "gestor",
    autor: target === req.user.id ? null : { id: req.user.id, name: req.user.name },
    local: ligar && ehPonto(alvo.role) ? req.body.local : null,
    observacao: ligar && ehPonto(alvo.role) && req.body.local === "fora"
      ? String(req.body.observacao).trim().slice(0, 400) : null });

  const horario = lerHorario(expedienteDa(req.user.org_id));
  res.json({ ok: true, available: ligar, ponto: ehPonto(alvo.role),
    plantao: meusTurnos, vale_ate: ligar && horario ? proximoCorte(horario) : null });
});

/* Até quando a prontidão de hoje vale. A tela do corretor usa para dizer
   "sua disponibilidade cai às 18:00" em vez de ele descobrir sozinho. */
r.get("/expediente", (req, res) => {
  const txt = expedienteDa(req.user.org_id);
  const horario = lerHorario(txt);
  res.json({ fim: horario ? txt : null, padrao: PADRAO,
    proximo_corte: horario ? proximoCorte(horario) : null });
});

// Só o gestor muda o horário. Vazio desliga o corte automático.
/* Clientes esperando resposta, e o tempo combinado para o aviso.
   Aberto a quem supervisiona: é material de cobrança. */
r.get("/sem-resposta", roles("adm", "sdr"), (req, res) => {
  const minutos = minutosDaOrg(req.user.org_id);
  res.json({ minutos, leads: esperando(req.user.org_id, { minutos }) });
});

r.patch("/sem-resposta", roles("adm"), (req, res) =>
  res.json({ minutos: definirMinutos(req.user.org_id, req.body && req.body.minutos) }));

/* O que acontece quando o prazo da etapa vence num lead de corretor
   (services/prazo-vencido.js). Só o gestor lê e muda: é a tela
   Configurações → Atendimento. */
r.get("/prazo", roles("adm"), (req, res) =>
  res.json({ ...configDoPrazo(req.user.org_id), etapas_com_prazo: etapasComPrazo(req.user.org_id), etapas_proprias: etapasComAcaoPropria(req.user.org_id) }));
r.patch("/prazo", roles("adm"), (req, res) => {
  const r2 = definirConfigDoPrazo(req.user.org_id, req.body || {});
  if (r2.erro) return res.status(400).json({ error: r2.erro });
  res.json({ ...r2, etapas_com_prazo: etapasComPrazo(req.user.org_id), etapas_proprias: etapasComAcaoPropria(req.user.org_id) });
});

/* País padrão da conta (02/11/2026): como ler número sem o código do país.
   Ver services/pais-da-org.js. Só o gestor muda. */
r.get("/pais", roles("adm"), (req, res) => res.json({ pais: paisDaOrg(req.user.org_id) }));
r.patch("/pais", roles("adm"), (req, res) => {
  const r2 = definirPaisDaOrg(req.user.org_id, req.body?.pais);
  if (r2.erro) return res.status(400).json({ error: r2.erro });
  res.json(r2);
});

/* Ler áudios e fotos do cliente automaticamente (services/leitura-midia.js).
   Ligado por padrão; o gestor desliga. O estado diz também se a transcrição
   e a leitura de imagem estão disponíveis nesta instalação. */
r.get("/leitura", roles("adm"), (req, res) => res.json(estadoDaLeitura(req.user.org_id)));
r.patch("/leitura", roles("adm"), (req, res) => {
  if (typeof req.body?.automatico !== "boolean") return res.status(400).json({ error: "Diga se a leitura automática fica ligada ou não." });
  db.prepare("UPDATE orgs SET ler_midia = ? WHERE id = ?").run(req.body.automatico ? 1 : 0, req.user.org_id);
  res.json(estadoDaLeitura(req.user.org_id));
});

r.patch("/expediente", roles("adm"), (req, res) => {
  const bruto = req.body?.fim == null ? PADRAO : String(req.body.fim).trim();
  if (bruto && !lerHorario(bruto))
    return res.status(400).json({ error: "Informe o horário como HH:MM (ex.: 18:00), ou deixe em branco para desligar." });
  db.prepare("UPDATE orgs SET expediente_fim = ? WHERE id = ?").run(bruto, req.user.org_id);
  const horario = lerHorario(bruto);
  res.json({ ok: true, fim: bruto || null, proximo_corte: horario ? proximoCorte(horario) : null });
});

/* Histórico de disponibilidade — para a atendente e a gestão.
   Fora do alcance do corretor de propósito: é material de cobrança, e quem
   cobra é quem supervisiona. Cada um vê o próprio pelo ?eu=1. */
r.get("/disponibilidade/historico", (req, res) => {
  const supervisiona = ["sdr", "adm"].includes(req.user.role);
  const userId = supervisiona ? (req.query.user_id || null) : req.user.id;
  if (!supervisiona && req.query.user_id && req.query.user_id !== req.user.id)
    return res.status(403).json({ error: "Você vê apenas o seu próprio histórico." });
  // O gerente vê só o histórico das pessoas da gerência dele.
  const g = gerenciaNaCatraca(req.user), ve = (id) => !g || g.has(id);
  if (userId && !ve(userId)) return res.status(403).json({ error: "Essa pessoa é de outra gerência." });
  res.json({
    eventos: historico(req.user.org_id, { dias: req.query.dias, userId }).filter(e => ve(e.user_id)),
    resumo: supervisiona ? resumoDoDia(req.user.org_id).filter(p => ve(p.id)) : null,
    expediente_fim: expedienteDa(req.user.org_id) || null,
  });
});

// Catraca manual: transfere um lead da fila para um atendente específico (disponível).
/* Quem a gestão liberou para transferir (tabela de Permissões) sem ser da
   supervisão só mexe no lead que ele mesmo enxerga: o próprio, ou os da equipe
   quando o escopo dele é maior. A supervisão continua como sempre. */
const leadAlcancavel = (req, res, next) => {
  if (supervisiona(req.user)) return next();
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get((req.body || {}).lead_id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está no seu alcance." });
  next();
};

// O gerente (services/acesso.js): a vez e o repasse só com a gerência dele.
const soDaGerencia = (req) => { const a = alcanceDe(req.user); return a.gerente ? a.ids : null; };

r.post("/transfer", roles("sdr", "adm"), leadAlcancavel, (req, res) => {
  const { lead_id, user_id } = req.body || {};
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(user_id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Atendente não encontrado" });
  const gerencia = soDaGerencia(req);
  if (gerencia && !gerencia.has(u.id)) return res.status(403).json({ error: "Essa pessoa é de outra gerência." });
  if (!u.available) return res.status(409).json({ error: "Atendente indisponível — não entra na catraca" });
  const t = repassar(lead_id, req.user.org_id, user_id, req.user.id);
  if (t.erro) return res.status(404).json({ error: t.erro });
  res.json({ ok: true, assigned_to: user_id, funil: t.funil, aviso: avisarNovoLead(user_id, lead_id) });
});

/* A FILA DA VEZ, numerada. `GET /distribution/rodizio`

   O que a tela mostra é calculado pela MESMA função que a transferência usa
   (`services/rodizio.js`). Número na tela que não é o número usado pelo botão
   é pior do que número nenhum: a atendente combina com o corretor que ele é o
   próximo e o lead cai em outro. */
r.get("/rodizio", rolesOuPermissao("repassar_leads", "sdr", "adm"), (req, res) => {
  /* O corretor com a permissão de repassar vê só a fila de um lead DELE —
     é o que o botão da ficha dele precisa para escrever o nome. */
  if (req.user.role === "corretor") {
    const meu = req.query.lead_id && db.prepare("SELECT id, catraca_id FROM leads WHERE id = ? AND org_id = ? AND assigned_to = ?")
      .get(String(req.query.lead_id), req.user.org_id, req.user.id);
    if (!meu) return res.status(403).json({ error: "Sem permissão" });
    return res.json(filaDoLead(req.user.org_id, meu));
  }
  /* Com `lead_id`, a fila que vale para AQUELE lead — a da catraca do
     produto dele, ou a principal. É o que faz o botão da ficha escrever o
     nome de quem vai receber de verdade. Com `catraca`, a fila de uma
     catraca de produto. Sem nada, a principal, como sempre. */
  const orgId = req.user.org_id;
  if (req.query.lead_id) {
    const lead = db.prepare("SELECT id, catraca_id FROM leads WHERE id = ? AND org_id = ?").get(String(req.query.lead_id), orgId);
    return res.json(filaDoLead(orgId, lead, soDaGerencia(req)));
  }
  if (req.query.catraca) {
    const f = filaDaCatraca(orgId, req.query.catraca, soDaGerencia(req));
    if (!f) return res.status(404).json({ error: "Catraca não encontrada ou desativada." });
    return res.json(f);
  }
  res.json({ ...filaDaVez(orgId, soDaGerencia(req)), catraca: null });
});

/* ===== CATRACAS POR PRODUTO (services/catracas.js) =====
   A atendente vê (é ela quem repassa); só o gestor cria, edita e apaga. */
const erroCatraca = (res, e) => e instanceof ErroCatraca
  ? res.status(e.status).json({ error: e.message })
  : (console.error("[catracas]", e), res.status(500).json({ error: "Não consegui salvar a catraca." }));

/* O GERENTE NA CATRACA (11/12/2026, pedido do Ali: "o gerente precisa editar
   a própria catraca dele… sem que ele precise ter acesso a todos os leads").
   Antes, para o gerente mexer numa catraca, a diretoria tinha que dar a ele a
   visão da operação inteira. Agora a gerência é decidida pela ESTRUTURA, não
   pelos leads que ele vê:
   - ele vê as catracas só com as pessoas da gerência dele;
   - com "Catracas → criar e configurar" liberado pela diretoria, ele cria
     catraca só com gente da gerência e edita por inteiro a catraca que é só
     da gerência dele;
   - na catraca que tem gente de outra equipe, ele só põe e tira as pessoas
     da gerência dele (as outras ficam onde estão, e o resto da catraca não
     muda: canais, etapa e prazo mexem na distribuição de outros times).
   Quem vê a operação inteira (diretoria, ou a regra "Leads da operação")
   continua mexendo em tudo. */
function gerenciaNaCatraca(user) {
  if (ehDiretoria(user)) return null;
  const a = alcanceDe(user);
  if (a.tipo === "operacao") return null;
  if (a.gerente) return a.ids;
  const g = gerenciaDe(user);
  return g ? g.ids : null;
}
const podeMontar = (req, acao) => tabelaLibera(req.user, "catracas.config", acao);
const naoGerente = (acao) => (req, res, next) => {
  req.gerencia = gerenciaNaCatraca(req.user);
  if (req.gerencia && !podeMontar(req, acao))
    return res.status(403).json({ error: "Para montar a catraca da sua equipe, peça à diretoria a liberação em Equipe → Permissões → Catracas." });
  next();
};
r.get("/catracas", roles("sdr", "adm"), (req, res) => {
  const d = listarCatracas(req.user.org_id), ids = gerenciaNaCatraca(req.user);
  if (!ids) return res.json(d);
  const edita = podeMontar(req, "editar"), cria = podeMontar(req, "criar");
  res.json({ ...d, so_leitura: !edita && !cria, pode_criar: cria, principal: { ...filaDaVez(req.user.org_id, ids), catraca: null },
    catracas: d.catracas.map(c => {
      const minha = c.membros.every(id => ids.has(id));
      return { ...c, membros: c.membros.filter(id => ids.has(id)),
        // Catraca com gente de fora: ele só mexe em quem é da gerência dele.
        editavel: edita, so_membros: edita && !minha,
        fila: c.fila ? (filaDaCatraca(req.user.org_id, c.id, ids) || c.fila) : null };
    }) });
});
/* O relatório das catracas (12/10/2026): a comparação de todas, inclusive as
   desativadas, e cada uma por dentro. Registrado antes de qualquer
   "/catracas/:id" que viesse a ser GET. */
r.get("/catracas/relatorio", roles("sdr", "adm"), (req, res) => res.json(relatorioDasCatracas(req.user.org_id, req.query, alcanceDe(req.user).gerente ? alcanceDe(req.user).ids : null)));
r.get("/catracas/:id/relatorio", roles("sdr", "adm"), (req, res) => {
  const a = alcanceDe(req.user);
  const d = relatorioDaCatraca(req.user.org_id, req.params.id, req.query, a.gerente ? a.ids : null);
  if (!d) return res.status(404).json({ error: "Catraca não encontrada." });
  res.json(d);
});
const foraDaGerencia = (req, membros) => Array.isArray(membros) && membros.some(id => !req.gerencia.has(String(id)));
r.post("/catracas", roles("adm"), naoGerente("criar"), (req, res) => {
  if (req.gerencia && foraDaGerencia(req, (req.body || {}).membros))
    return res.status(403).json({ error: "Ponha na catraca só pessoas da sua gerência." });
  try { res.json({ ok: true, id: criarCatraca(req.user.org_id, req.user.id, req.body || {}) }); }
  catch (e) { erroCatraca(res, e); }
});
r.patch("/catracas/:id", roles("adm"), naoGerente("editar"), (req, res) => {
  let b = req.body || {};
  if (req.gerencia) {
    const atual = db.prepare("SELECT id FROM catracas WHERE id = ? AND org_id = ?").get(String(req.params.id), req.user.org_id);
    if (!atual) return res.status(404).json({ error: "Catraca não encontrada." });
    if (foraDaGerencia(req, b.membros)) return res.status(403).json({ error: "Ponha na catraca só pessoas da sua gerência." });
    const hoje = db.prepare(`SELECT m.user_id FROM catraca_membros m JOIN users u ON u.id = m.user_id
      WHERE m.catraca_id = ? AND u.status = 'ativo' AND ${QUEM_RECEBE("u")}`).all(atual.id).map(x => x.user_id);
    const deFora = hoje.filter(id => !req.gerencia.has(id));
    if (deFora.length) {
      // Catraca de várias equipes: só as pessoas dele mudam; quem é de fora continua, e o resto da catraca não muda.
      if (b.membros === undefined) return res.status(403).json({ error: "Esta catraca tem pessoas de outras equipes: você só muda quem da sua gerência está nela." });
      b = { membros: [...deFora, ...b.membros.map(String)] };
    }
  }
  try { editarCatraca(req.user.org_id, req.params.id, b); res.json({ ok: true }); }
  catch (e) { erroCatraca(res, e); }
});
r.delete("/catracas/:id", roles("adm"), soDiretoria, (req, res) => {
  try { res.json({ ok: true, ...apagarCatraca(req.user.org_id, req.params.id) }); }
  catch (e) { erroCatraca(res, e); }
});
// A catraca de UM lead — quem repassa decide (atendente ou gestor).
r.post("/catraca-do-lead", roles("sdr", "adm"), leadAlcancavel, (req, res) => {
  try {
    const { lead_id, catraca_id } = req.body || {};
    res.json({ ok: true, catraca_id: definirCatracaDoLead(req.user.org_id, lead_id, catraca_id || null) });
  } catch (e) { erroCatraca(res, e); }
});

// Catraca automática (rodízio): entrega ao próximo CORRETOR disponível.
r.post("/next", roles("sdr", "adm"), leadAlcancavel, (req, res) => {
  const { lead_id } = req.body || {};
  /* A atendente saiu desta fila (25/08/2026). Ela sorteava entre corretores E
     atendentes, enquanto o repasse da ficha sorteava só entre corretores — e
     os dois mexiam no mesmo contador, então usar um bagunçava a vez do outro.
     A regra escrita já dizia que o repasse nunca volta para a atendente. */
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(lead_id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  // A catraca do produto do lead, ou a principal (services/catracas.js).
  const vez = pegarProximoDoLead(req.user.org_id, lead, soDaGerencia(req));
  const chosen = vez.userId;
  if (!chosen) return res.status(409).json({ error: soDaGerencia(req) ? "Nenhum corretor da sua gerência disponível" : "Nenhum corretor disponível na catraca" });
  const t = repassar(lead_id, req.user.org_id, chosen, req.user.id);
  if (t.erro) return res.status(404).json({ error: t.erro });
  res.json({ ok: true, assigned_to: chosen, funil: t.funil, catraca: vez.catraca, reserva: vez.reserva, catraca_do_lead: vez.catraca_do_lead || null,
    aviso: avisarNovoLead(chosen, lead_id) });
});

// Repasse da SDR: ela faz o 1º atendimento e passa o lead para o CORRETOR da vez
// (rodízio entre corretores disponíveis) ou para um corretor específico. O lead deixa de ser dela.
r.post("/handoff", rolesOuPermissao("repassar_leads", "sdr", "adm"), (req, res) => {
  const { lead_id, user_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(lead_id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  /* O corretor com a permissão (31/10/2026) só repassa o que é DELE, e
     nunca para si mesmo. O resto da regra é a de sempre: só para corretor. */
  if (req.user.role === "corretor" && lead.assigned_to !== req.user.id)
    return res.status(403).json({ error: "Você só repassa os leads que estão com você." });
  if (req.user.role === "corretor" && user_id === req.user.id)
    return res.status(400).json({ error: "O lead já está com você." });
  let chosen = user_id, vez = { catraca: null, reserva: false };
  if (chosen) {
    const u = db.prepare(`SELECT * FROM users u WHERE u.id = ? AND u.org_id = ? AND ${QUEM_RECEBE("u")}`).get(chosen, req.user.org_id);
    if (!u) return res.status(404).json({ error: "Corretor não encontrado" });
    if (soDaGerencia(req) && !soDaGerencia(req).has(u.id)) return res.status(403).json({ error: "Esse corretor é de outra gerência." });
    if (!u.available) return res.status(409).json({ error: "Corretor indisponível" });
  } else {
    // A catraca do produto do lead, ou a principal (services/catracas.js).
    vez = pegarProximoDoLead(req.user.org_id, lead, soDaGerencia(req));
    chosen = vez.userId;
    if (!chosen) return res.status(409).json({ error: soDaGerencia(req) ? "Nenhum corretor da sua gerência disponível" : "Nenhum corretor disponível" });
    if (req.user.role === "corretor" && chosen === lead.assigned_to) return res.status(409).json({ error: "Você é o próximo da vez. Escolha um colega." });
  }
  const t = repassar(lead_id, req.user.org_id, chosen, req.user.id);
  if (t.erro) return res.status(404).json({ error: t.erro });
  /* Escolher um corretor a dedo TAMBÉM move a vez: quem acabou de receber vai
     para o fim da fila. Sem isto, a atendente escolhia a Marina na mão e a
     Marina continuava sendo a próxima do rodízio — recebia de novo em seguida.
     A vez que anda é a da catraca do lead, quando ele é membro dela. */
  if (user_id) marcarQueRecebeuNoLead(req.user.org_id, lead, chosen);
  res.json({ ok: true, assigned_to: chosen, funil: t.funil, catraca: vez.catraca, reserva: vez.reserva, catraca_do_lead: vez.catraca_do_lead || null,
    aviso: avisarNovoLead(chosen, lead_id) });
});

// A ADM assume a negociação: o lead passa a ser dela e sai da lista do corretor.
// Sem checagem de disponibilidade — a ADM não entra no rodízio da catraca, ela
// intervém quando quer (atendimento travado, cliente importante, corretor ausente).
r.post("/assumir", roles("adm", "sdr"), leadAlcancavel, (req, res) => {
  const { lead_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(lead_id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (lead.assigned_to === req.user.id) return res.json({ ok: true, ja_era_seu: true });

  const anterior = lead.assigned_to
    ? db.prepare("SELECT name FROM users WHERE id = ?").get(lead.assigned_to)
    : null;
  const t = repassar(lead.id, req.user.org_id, req.user.id, req.user.id);
  res.json({ ok: true, tirado_de: anterior ? anterior.name : "fila", funil: t.funil });
});

// Devolve o lead: para um corretor específico, ou de volta à fila da catraca
// (sem user_id). Contrapartida do "assumir" — a ADM não fica com o lead preso.
r.post("/devolver", roles("adm", "sdr"), leadAlcancavel, (req, res) => {
  const { lead_id, user_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(lead_id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });

  if (!user_id) {
    repassar(lead.id, req.user.org_id, null, req.user.id);
    return res.json({ ok: true, destino: "fila" });
  }
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ? AND role IN ('corretor','sdr')").get(user_id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Atendente não encontrado" });
  const t = repassar(lead.id, req.user.org_id, u.id, req.user.id);
  res.json({ ok: true, destino: u.name, funil: t.funil });
});


/* TODA MUDANÇA DE DONO PASSA POR AQUI.

   Eram SEIS rotas nesta página fazendo o mesmo `UPDATE leads SET assigned_to`
   cada uma por sua conta — e é exatamente a armadilha que este projeto já
   documentou duas vezes: regra escrita na rota vale para uma e não para as
   outras cinco, e a esquecida não dá erro nenhum. Foi assim que o repasse
   deixou de registrar a transferência em algumas delas, e é assim que o funil
   deixaria de seguir o novo dono em quatro dos seis caminhos.

   `trocarResponsavel` (services/movimento.js) é quem grava: o dono, o
   `assigned_at` que faz o lead subir na caixa de quem recebeu, a linha do
   histórico de transferências e — desde 01/09/2026 — a troca de funil, quando
   a pessoa que recebe tem um funil de entrada escolhido. */
function repassar(leadId, orgId, paraUserId, quemMandou) {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(leadId, orgId);
  if (!lead) return { erro: "Lead não encontrado" };
  const r = trocarResponsavel(lead, paraUserId, quemMandou);
  return { ok: true, funil: (r && r.funil) || null };
}

/* Aviso de lead novo na mão do corretor.

   O DISPARO fica fora do fluxo da resposta de propósito: se o push demorar ou
   falhar, a transferência já aconteceu e não pode ser desfeita por causa disso.

   Mas a RESPOSTA agora diz se ele vai mesmo ser avisado, e isso é outra coisa.
   Antes o repasse respondia "ok" tanto para o corretor que recebe push no
   celular quanto para o que não recebe nada — e a atendente passava o lead
   achando que alguém tinha sido chamado. Lead entregue para quem não sabe que
   recebeu fica parado exatamente como se não tivesse sido entregue.

   A conferência é barata e imediata: o servidor tem chave VAPID? e este
   corretor cadastrou algum aparelho? Não é promessa de entrega — o celular
   pode estar sem sinal —, é a resposta honesta para "ele vai ser avisado?". */
function avisarNovoLead(userId, leadId) {
  const lead = db.prepare("SELECT name FROM leads WHERE id = ?").get(leadId);
  avisar(userId, {
    titulo: "Novo lead com você",
    corpo: `${lead?.name || "Um lead"} acabou de entrar na sua lista. Fale agora — os primeiros minutos decidem.`,
    tipo: "transferencia", leadId,
  });
  if (!pushConfigurado()) return { push: false, motivo: "sem_push_no_servidor" };
  if (!inscricoesDe(userId)) return { push: false, motivo: "corretor_sem_notificacao" };
  return { push: true };
}

export default r;
