/* PRIMEIRO ATENDIMENTO AUTOMÁTICO, FORA DO EXPEDIENTE.

   O problema que ele resolve: lead que chama no sábado à noite. A Vanessa não
   está, ninguém responde, e na segunda o cliente já falou com outra
   imobiliária. Não é o CRM que falha — é que não tem gente às 21h de sábado.

   A regra do Ali, em três partes, e cada uma existe por um motivo diferente:

   1) SÓ FORA DO EXPEDIENTE (18:00 → 09:00). Às 09:00 a atendente assume e o
      robô cala. Isso não é só cortesia: é o que mantém o tempo de resposta
      DELA mensurável. Robô respondendo às 10h da manhã zeraria o número que o
      gestor usa para avaliar a equipe.

   2) SÓ LEAD QUE NÃO ESTÁ COM CORRETOR. Lead já repassado é atendimento de
      alguém, com nome e cobrança em cima. O robô cobre a fila e o que está
      com a atendente — o pedaço que ainda não tem dono de verdade.

   3) SÓ QUEM ESTÁ SEM RETORNO. A última mensagem da conversa tem que ser do
      cliente. É a mesma definição que o aviso de espera usa (`alerta.js`), e
      ela garante sozinha que o robô nunca fale por cima de gente.

   E uma quarta, que é minha e não do Ali: GENTE ENTROU, ROBÔ SAIU PARA SEMPRE
   (`robo_parado`). Sem isso, a atendente responde às 19h, o cliente treplica
   às 19h05 e o robô volta a falar no meio de um atendimento humano.

   NADA AQUI ENTRA NO CAMINHO DO WEBHOOK. O webhook grava a mensagem e
   responde; o robô roda depois, por fora. Webhook lento é webhook que a
   Orkesio desiste de chamar — e aí para de entrar lead, que é o pior estrago
   possível neste sistema. */

import db from "../db.js";
import { randomUUID } from "crypto";
import { atenderPrimeiroContato, iaConfigurada, camposDa } from "./ia.js";
import { registrar as registrarUsoIA } from "./iauso.js";
import { sendText, sendMedia } from "./uazapi.js";
import { bytesDoArquivo } from "./storage.js";
import { canalDoLead } from "./canais.js";
import { emFluxoDeDisparo } from "./disparo.js";
import { semDisparo } from "./marca-disparo.js";
import { lerHorario } from "./expediente.js";
import { temRecurso } from "./recursos.js";
import { semAtendenteAtiva } from "./rodizio.js";
import { fichaDoLead, outrasFichas, catracaDoProduto } from "./ia-produtos.js";
import { textoParaIA as textoDosLotes, configDoEmpreendimento } from "./lotes.js";
import { definirCatracaDoLead } from "./catracas.js";
import { gravarCampos } from "./campos-lead.js";
import { moverLead } from "./movimento.js";
import { temCredito } from "./ia-creditos.js";
import { aprenderDoAtendimento, aprendeLigado } from "./aprendizado.js";
import { corpoParaIA, esperarLeiturasDoLead } from "./leitura-midia.js";

export const TETO_PADRAO = 12;

/* SEM LIMITE DE MENSAGENS (07/11/2026, pedido do Ali: "prefiro que não tenha
   limite nesse momento"). O teto por conta (`orgs.robo_teto`, 2 a 30) deixou
   de valer e saiu da tela; o que resta é uma TRAVA CONTRA LOOP: a IA para
   depois de 200 mensagens no mesmo lead. Conversa de gente não chega lá — só
   chega um robô conversando com outro robô do lado do cliente, que gastaria
   o crédito da conta sozinho. `ROBO_TRAVA_LOOP` troca o número (os testes
   usam um pequeno). A coluna antiga fica no banco, sem uso. */
export const travaLoop = () => Math.max(2, Number(process.env.ROBO_TRAVA_LOOP) || 200);

/* Como as mensagens do robô ficam assinadas na conversa.

   É por este nome que ele se reconhece depois. Mensagem enviada do celular
   não tem autor (`from_user_id` nulo) — o número é único e o WhatsApp não diz
   quem digitou — então "tem autor?" NÃO serve para separar gente de robô: a
   Vanessa respondendo pelo WhatsApp Web cairia do lado errado. O que separa é
   a assinatura. */
export const ASSINATURA_ROBO = "Atendimento automático";

/* ATRASO ANTES DE RESPONDER — e ele faz duas coisas.

   A visível: resposta em dois segundos às 23h de sábado grita "robô" mais
   alto do que qualquer texto. Gente lê, pensa e digita.

   A invisível, e é a que conserta um defeito de verdade: o cliente manda "oi"
   e, três segundos depois, "tenho interesse nas casas". São dois webhooks,
   duas chamadas ao mesmo tempo — as duas veem uma conversa esperando resposta
   e as duas respondem. O cliente receberia duas mensagens quase iguais. A
   trava embaixo segura a segunda, e o atraso faz a primeira já ler as duas
   frases juntas, que é como uma pessoa responderia.

   3 a 8 segundos desde 09/10/2026 (pedido do Ali: "reduz a espera, tá muito
   ruim") — eram 8 a 20. Com a espera curta, a mensagem que o cliente manda
   enquanto a IA ainda está escrevendo fica mais comum; ela não é mais
   descartada: `deNovo` faz o atendimento rodar outra vez ao terminar. */
const ATRASO_MIN = Number(process.env.ROBO_ATRASO_MIN ?? 3000), ATRASO_MAX = Number(process.env.ROBO_ATRASO_MAX ?? 8000);
const deNovo = new Set();
const esperar = (ms) => new Promise(r => setTimeout(r, ms));

/* Conversas sendo atendidas AGORA, neste processo. Um Set na memória basta:
   o CRM roda num processo só, e uma trava no banco para um caso que dura
   quinze segundos seria mais peça para dar errado do que proteção. */
const atendendoAgora = new Set();

// 0=domingo … 6=sábado, como o JavaScript conta em `getDay()`.
export const DIAS_PADRAO = [1, 2, 3, 4, 5];
export const lerDias = (txt) => {
  if (txt === null || txt === undefined) return DIAS_PADRAO;
  const d = String(txt).split(",").map(x => Number(x.trim()))
    .filter(x => Number.isInteger(x) && x >= 0 && x <= 6);
  // Texto vazio é escolha de dizer "não tem expediente nenhum dia" — e isso é
  // diferente de coluna nunca preenchida, que cai no padrão.
  return String(txt).trim() === "" ? [] : (d.length ? [...new Set(d)].sort() : DIAS_PADRAO);
};

/* O que a equipe ensinou ao robô, na ordem em que foi escrito.

   Só as linhas ligadas. Desligar em vez de apagar importa: a atendente testa
   uma orientação num fim de semana, não gosta, desliga — e não perde o texto
   para voltar a ligar depois. */
export function orientacoes(orgId, todas = false) {
  // As da equipe primeiro; as aprendidas pela IA (origem 'ia', 07/11/2026) depois.
  return db.prepare(`SELECT id, texto, ativo, ordem, created_at, origem FROM robo_ensino
    WHERE org_id = ?${todas ? "" : " AND ativo = 1"} ORDER BY (COALESCE(origem,'') = 'ia'), ordem, created_at`).all(orgId);
}

export function configDoRobo(orgId) {
  const o = db.prepare(
    `SELECT robo_ativo, robo_inicio, robo_fim, robo_teto, robo_dias, robo_sempre, tipo,
            robo_escopo, robo_campos, robo_observacao, robo_etapa_final, robo_abre_formulario
       FROM orgs WHERE id = ?`).get(orgId) || {};
  const json = (t, p) => { try { return t ? JSON.parse(t) : p; } catch { return p; } };
  const esc = json(o.robo_escopo, {});
  const autonomo = o.tipo === "autonomo";
  /* NULO = ninguém escolheu, e aí quem responde é o TIPO da conta.

     No corretor autônomo o padrão é atender a qualquer hora: não há turno de
     ninguém para cobrir nem tempo de resposta de outra pessoa para preservar,
     e o lead que chega às 22h esfria até ele ver. Na imobiliária o padrão
     continua sendo a janela — lá o robô existe para cobrir a ausência da
     atendente, e se calar às 09:00 é o que mantém o tempo de resposta DELA
     sendo o número do relatório.

     Escolher grava 0 ou 1 e vale mais que o tipo: quem quiser se organizar
     como uma imobiliária liga a janela, e quem não tiver expediente fixo
     desliga. */
  const sempre = o.robo_sempre === null || o.robo_sempre === undefined
    ? autonomo : !!o.robo_sempre;
  return {
    ativo: !!o.robo_ativo,
    /* A FERRAMENTA (29/09/2026): o Autoatendimento vem no plano, é contratado
       avulso ou liberado pelo master (services/recursos.js). Sem ela o robô
       não fala — mas `ativo` fica gravado como estava, para voltar sozinho no
       dia em que a ferramenta voltar, sem ninguém ter de reconfigurar. */
    incluido: temRecurso(orgId, "autoatendimento"),
    sempre,
    // Quem NÃO escolheu ainda continua vendo o padrão da casa dele. É o que
    // faz a tela explicar por que o horário está inativo em vez de o gestor
    // achar que os campos quebraram.
    escolheu_janela: !(o.robo_sempre === null || o.robo_sempre === undefined),
    autonomo,
    inicio: o.robo_inicio || "18:00",
    fim: o.robo_fim || "09:00",
    teto: travaLoop(),
    dias: lerDias(o.robo_dias),
    configurada: iaConfigurada(),
    /* ONDE E O QUE A IA FAZ (08/10/2026). `escopo` vazio = em todo lugar. */
    escopo: { pipelines: Array.isArray(esc.pipelines) ? esc.pipelines : [], etapas: Array.isArray(esc.etapas) ? esc.etapas : [] },
    campos: json(o.robo_campos, []).filter(k => typeof k === "string"),
    observacao: !!o.robo_observacao,
    etapa_final: o.robo_etapa_final || null,
    // Abre a conversa com o lead que chega por formulário (12/11/2026). Nulo = não.
    abre_formulario: !!o.robo_abre_formulario,
    aprender: aprendeLigado(orgId),
  };
}

/* A IA está em condição de cobrir o time de SDR? Contratada, ligada e com a
   chave da IA no servidor. É o que a catraca pergunta antes de deixar um lead
   sem dono para ela atender — sem isso o lead ficaria solto e mudo. */
export function roboCobre(orgId) {
  const c = configDoRobo(orgId);
  return !!(c.incluido && c.ativo && c.configurada);
}

/* O robô fala AGORA?

   Duas perguntas, nesta ordem, e a primeira é a que o Ali pediu em 16/08/2026:

   1) HOJE TEM EXPEDIENTE? No sábado e no domingo não tem — e aí não existe
      "fora do expediente", existe "não tem expediente". Ele atende o dia
      inteiro, sem olhar a hora.

   2) SE TEM, ESTAMOS FORA DELE? A janela 18:00 → 09:00 atravessa a
      meia-noite: é "depois das 18 OU antes das 9", não "entre 18 e 9", que
      nunca seria verdade. Errar isto deixa o robô mudo a noite inteira sem
      nenhum erro aparecer em lugar nenhum.

   Sexta 18h até segunda 9h vira um bloco contínuo sem nenhum caso especial:
   sexta cai na regra 2, sábado e domingo na regra 1, segunda de novo na 2. */
export function dentroDaJanela(cfg, agora = Date.now()) {
  /* "A QUALQUER HORA" curto-circuita as duas perguntas. (02/09/2026)

     Dava para escrever isto como "nenhum dia de expediente" — a regra 1 já
     devolveria `true` sempre —, e foi o que quase aconteceu. O problema é que
     o estado ficaria escondido num detalhe: sete botões desmarcados, e um
     clique acidental em qualquer um deles emudeceria o robô das 09:00 às
     18:00 sem que ninguém entendesse por quê. Um campo que diz o que é vale a
     linha de código a mais. */
  if (cfg.sempre) return true;

  const d = new Date(agora);
  const dias = cfg.dias || DIAS_PADRAO;
  if (!dias.includes(d.getDay())) return true;

  const ini = lerHorario(cfg.inicio), fim = lerHorario(cfg.fim);
  if (!ini || !fim) return false;
  const min = d.getHours() * 60 + d.getMinutes();
  const a = ini.h * 60 + ini.m, b = fim.h * 60 + fim.m;
  return a === b ? true : a < b ? (min >= a && min < b) : (min >= a || min < b);
}

/* Quem é o dono de uma casa de corretor autônomo — ou nulo, se a conta é uma
   imobiliária. Vai ao BANCO e não ao crachá: é a mesma régua de `ehDonoAutonomo`
   em `auth.js`, e aqui não existe crachá nenhum (o robô responde a um webhook,
   sem ninguém logado). */
const orgDoAutonomo = (orgId) => {
  const o = db.prepare("SELECT tipo, dono_user_id FROM orgs WHERE id = ?").get(orgId);
  return o && o.tipo === "autonomo" ? o.dono_user_id || null : null;
};

/* Quem o robô pode atender AGORA. Devolve o motivo quando não pode: sem isso,
   "o robô não respondeu" é indistinguível de "o robô está quebrado", e essa
   dúvida custa mais tempo do que o recurso economiza. */
export function podeAtender(orgId, leadId, agora = Date.now(), { abrir = false } = {}) {
  const cfg = configDoRobo(orgId);
  if (!cfg.incluido) return { pode: false, motivo: "sem_autoatendimento" };
  if (!cfg.ativo) return { pode: false, motivo: "desligado" };
  if (!cfg.configurada) return { pode: false, motivo: "ia_nao_configurada" };
  const lead = db.prepare(`SELECT l.*, u.role AS dono_papel FROM leads l
    LEFT JOIN users u ON u.id = l.assigned_to WHERE l.id = ? AND l.org_id = ?`).get(leadId, orgId);
  /* A IA FAZ PARTE DO TIME DE SDR (01/10/2026, pedido do Ali): com nenhuma
     atendente ativa, a catraca deixa o lead sem dono para ela — e ela atende
     na hora, mesmo dentro do expediente. Só o lead SEM dono: o que já está
     com uma atendente continua esperando por ela durante o dia. */
  const cobrindo = !!lead && !lead.assigned_to && semAtendenteAtiva(orgId);
  if (!dentroDaJanela(cfg, agora) && !cobrindo && !abrir) return { pode: false, motivo: "dentro_do_expediente" };
  if (!lead) return { pode: false, motivo: "lead_nao_encontrado" };
  /* Neutro de propósito: aqui só interessa que ele está fora da conversa. POR
     QUE ele saiu — gente respondeu, ele se despediu, bateu o teto, a atendente
     conferiu — é conta de `estadoNoLead`, que é quem escreve na tela. Dizer
     "alguém já respondeu" neste ponto fazia a ficha culpar uma pessoa que
     nunca falou. */
  if (lead.robo_parado) return { pode: false, motivo: "robo_encerrado" };
  /* EM QUAIS FUNIS E ETAPAS ELA ATUA (08/10/2026, pedido do Ali). Nada
     marcado = em todo lugar, que é o de sempre. Marcado, vale o funil inteiro
     OU a etapa escolhida. */
  if (!noEscopo(cfg.escopo, lead)) return { pode: false, motivo: "fora_do_escopo" };
  /* A trava é o CORRETOR, e só ele. Lead na fila, com a atendente OU com o
     gestor é tudo a mesma situação: ainda não tem dono de verdade, ninguém
     tem esse atendimento no nome para ser cobrado por ele. Lead repassado a
     corretor é o contrário disso, e é o único caso em que o robô se cala. */
  /* A LINHA PESSOAL INVERTE ESTA REGRA, e por isso ela vem antes.

     "Já tem corretor, o robô se cala" vale no número da CASA: ali o robô cobre
     o vazio entre o lead chegar e alguém assumir. Na linha PESSOAL de alguém
     não existe esse vazio — todo lead dela é dela, então a trava do dono
     silenciaria o robô em 100% das conversas e o recurso não existiria.

     O que sustenta a inversão é o consentimento: a linha nasce com o robô
     DESLIGADO e quem liga é o dono dela, na tela dele. Ninguém acorda com uma
     IA falando pelo próprio WhatsApp por causa de uma versão nova. */
  const canal = canalDoLead(lead);
  const pessoal = canal && canal.tipo === "corretor";
  /* No número de DISPARO quem conduz a conversa é o fluxo do marketing. Dois
     automáticos respondendo a mesma pessoa se atropelariam. */
  if (canal && canal.tipo === "disparo") return { pode: false, motivo: "linha_de_disparo" };
  /* Pessoa no meio de um fluxo de disparo: é o fluxo que responde. Vale na
     linha da CASA também — sem número de contingência, o disparo sai por ela,
     e o robô responderia por cima do botão que a pessoa acabou de apertar. */
  if (emFluxoDeDisparo(lead.org_id, lead.phone)) return { pode: false, motivo: "fluxo_de_disparo" };
  if (pessoal && !canal.robo_ligado) return { pode: false, motivo: "robo_desligado_nesta_linha" };

  /* O DONO DA CASA DE UM CORRETOR SÓ NÃO ATIVA ESTA TRAVA. (02/09/2026)

     Furo criado pela mudança de papel de hoje de manhã: o corretor autônomo
     deixou de ser `adm` e virou `corretor`, que é o que a catraca, o rodízio e
     o score precisam enxergar. Só que a catraca entrega TODO lead dele a ele
     — e a trava abaixo lê "já tem corretor" e cala o robô. Resultado: o
     atendimento automático ficaria ligado e mudo em 100% das conversas da
     conta, sem erro nenhum em lugar nenhum. Ligado e mudo é justamente o
     estado que ninguém consegue diagnosticar olhando a tela.

     A trava é a mesma inversão da linha pessoal, e pelo mesmo motivo: no
     número da CASA de uma imobiliária o robô cobre o vazio entre o lead
     chegar e alguém assumir, e lead repassado a corretor já tem dono com nome.
     Na casa de uma pessoa esse vazio não existe — todo lead é dele desde o
     primeiro segundo —, então manter a trava seria apagar o recurso em vez de
     protegê-lo. O que sustenta a inversão é o mesmo consentimento: o robô
     nasce desligado e quem liga é ele, no próprio painel. */
  const casaDele = !!(lead.assigned_to && orgDoAutonomo(orgId) === lead.assigned_to);
  if (!pessoal && !casaDele && lead.dono_papel === "corretor")
    return { pode: false, motivo: "ja_com_corretor" };
  if ((lead.robo_msgs || 0) >= cfg.teto) return { pode: false, motivo: "teto_de_mensagens" };
  // O crédito de IA da conta acabou (services/ia-creditos.js): a conversa fica para a equipe.
  if (!temCredito(orgId)) return { pode: false, motivo: "sem_credito" };

  // Sem retorno = a última mensagem da conversa é do cliente. Uma linha de SQL
  // que substitui três regras: não fala sozinho, não fala por cima de gente e
  // não fala duas vezes seguidas.
  const ultima = db.prepare(
    `SELECT direction FROM messages WHERE lead_id = ? AND ${semDisparo()} ORDER BY created_at DESC LIMIT 1`).get(leadId);
  /* ABRIR A CONVERSA COM O LEAD DO FORMULÁRIO (12/11/2026, pedido do Ali para o
     Reserva Real do Rio). O lead que preencheu um formulário chega sem
     mensagem nenhuma, e a regra de sempre ("só fala quando a última é do
     cliente") deixava a IA esperando para sempre. Com a conta ligada, ela
     manda a PRIMEIRA mensagem — mas só enquanto ninguém falou com o cliente:
     nenhuma mensagem enviada por ninguém (gente, robô, disparo ou automação)
     e nenhum fluxo andando para ele. O resto das travas acima vale igual. */
  if (abrir) {
    if (!cfg.abre_formulario) return { pode: false, motivo: "nao_abre_formulario" };
    if (!lead.formulario_em) return { pode: false, motivo: "nao_veio_de_formulario" };
    if (!lead.phone) return { pode: false, motivo: "sem_telefone" };
    const emFluxo = db.prepare(`SELECT 1 FROM marketing_execucoes WHERE org_id = ? AND lead_id = ?
      AND estado IN ('ativa','aguardando_resposta') LIMIT 1`).get(orgId, leadId);
    if (emFluxo) return { pode: false, motivo: "fluxo_de_disparo" };
    const jaFalou = db.prepare("SELECT 1 FROM messages WHERE lead_id = ? AND direction = 'out' LIMIT 1").get(leadId);
    // Já existe conversa: vale a regra de sempre (responde se o cliente for o último a falar).
    if (!jaFalou) return ultima && ultima.direction === "in" ? { pode: true, lead, cfg } : { pode: true, lead, cfg, abrindo: true };
  }
  if (!ultima || ultima.direction !== "in") return { pode: false, motivo: "nao_esta_esperando" };

  return { pode: true, lead, cfg };
}

/* Gente falou nesta conversa: o robô sai e não volta.

   Chamado de todo lugar em que um humano manda mensagem — pelo CRM ou pelo
   celular. Só marca quem o robô estava atendendo: marcar lead nenhum tocado
   pelo robô encheria a coluna de 1 sem significar nada. */
export const noEscopo = (esc, lead) => {
  const ps = esc?.pipelines || [], es = esc?.etapas || [];
  if (!ps.length && !es.length) return true;
  return ps.includes(lead.pipeline_id) || es.includes(lead.stage_id);
};

/* A ÚLTIMA VEZ QUE A IA FALHOU NESTE LEAD (09/10/2026). Falha da IA deixa a
   conversa parada, e sem isto a ficha dizia "se o cliente escrever agora, a IA
   responde" — verdade sobre as regras, mentira sobre o que estava acontecendo.
   Em memória: some na publicação seguinte, que é quando um conserto chega. */
const falhas = new Map();

/* Partes separadas por linha em branco, no máximo três. */
export function partesDaResposta(texto) {
  const p = String(texto || "").split(/\n\s*\n/).map(t => t.trim()).filter(Boolean);
  if (p.length <= 3) return p.length ? p : [String(texto || "").trim()];
  return [p[0], p[1], p.slice(2).join("\n\n")];
}

export function pararPorGente(leadId) {
  const l = db.prepare("SELECT robo_msgs, robo_parado FROM leads WHERE id = ?").get(leadId);
  if (!l || l.robo_parado || !(l.robo_msgs > 0)) return false;
  db.prepare("UPDATE leads SET robo_parado = 1 WHERE id = ?").run(leadId);
  console.log(`[robo] gente entrou na conversa ${leadId} — o robô não fala mais neste lead`);
  return true;
}

const lerColetado = (lead) => { try { return JSON.parse(lead.robo_json || "{}") || {}; } catch { return {}; } };

/* A IA ABRE A CONVERSA COM O LEAD DO FORMULÁRIO (12/11/2026). Chamado por
   `receberLead` (formulário do site, da Meta e portais) sem esperar. Só faz
   alguma coisa na conta que ligou a opção — o resto é conferido por
   `podeAtender` com `abrir`. Nunca lança. */
export function abrirConversaDoFormulario(orgId, leadId) {
  try {
    if (!configDoRobo(orgId).abre_formulario) return;
    atender(orgId, leadId, { abrir: true })
      .then(r => { if (!r.atendeu && r.motivo !== "ja_respondendo") console.log(`[robo] não abri a conversa do formulário: ${r.motivo}`); })
      .catch(() => {});
  } catch (e) { console.warn("[robo] abrir conversa:", e.message); }
}

/* Atende uma vez: lê a conversa, escreve a resposta, confere e envia.

   Nunca lança. É chamado sem `await` pelo webhook — uma exceção aqui viraria
   um `unhandledRejection` que derruba o processo inteiro, e o processo inteiro
   é o CRM da Conecta. */
export async function atender(orgId, leadId, opcoes = {}) {
  const { agora = Date.now(), atraso = null, abrir = false } = opcoes;
  // Já tem uma resposta a caminho para esta conversa: a segunda mensagem do
  // cliente não vira uma segunda resposta. Ela vai ser lida pela primeira.
  // Se ela chegou depois de a conversa ter sido lida, a resposta a caminho
  // não a viu: ao terminar, o atendimento confere de novo (ver `deNovo`).
  if (atendendoAgora.has(leadId)) { deNovo.add(leadId); return { atendeu: false, motivo: "ja_respondendo" }; }
  atendendoAgora.add(leadId);
  try {
    // `agora` existe para o teste poder ser 21h de sábado a qualquer hora do
    // dia. Em produção é sempre o relógio.
    const antes = podeAtender(orgId, leadId, agora, { abrir });
    if (!antes.pode) return { atendeu: false, motivo: antes.motivo };

    const espera = atraso == null ? ATRASO_MIN + Math.random() * (ATRASO_MAX - ATRASO_MIN) : atraso;
    if (espera > 0) await esperar(espera);
    /* Áudio e foto do cliente ainda sendo lidos (services/leitura-midia.js):
       espera a leitura, com teto, para responder ao que a pessoa disse e não
       ao rótulo "Áudio". */
    await esperarLeiturasDoLead(leadId, { orgId });

    /* Confere DE NOVO depois de esperar. Nesses segundos a Vanessa pode ter
       respondido pelo celular, ou o gestor pode ter desligado o robô. Decidir
       antes de esperar e agir depois é como um recurso automático atropela uma
       pessoa que estava trabalhando. */
    const t = podeAtender(orgId, leadId, agora, { abrir });
    if (!t.pode) return { atendeu: false, motivo: t.motivo };
    const { lead, cfg } = t;
    /* Abrindo a conversa: a IA recebe o que a pessoa respondeu no formulário
       (a observação que o formulário gravou), para a primeira mensagem já
       mostrar que a equipe leu o cadastro — e não perguntar o que já foi dito. */
    const abertura = t.abrindo ? {
      formulario: lead.form_name || lead.origem || null,
      respostas: db.prepare(`SELECT texto FROM observacoes WHERE lead_id = ? ORDER BY created_at DESC LIMIT 3`).all(leadId)
        .map(o => o.texto).join("\n\n").slice(0, 3000),
    } : null;

    /* A resposta entra na conversa com a hora em que a IA LEU a conversa, não
       com a hora em que saiu. Ela responde ao que leu: a mensagem que o cliente
       manda enquanto ela escreve fica DEPOIS dela, como pergunta ainda sem
       resposta — e é isso que faz a conferência de `deNovo` respondê-la. */
    const lidoEm = Date.now();
    const msgs = db.prepare(
      `SELECT direction, ${corpoParaIA()} AS body FROM messages WHERE lead_id = ? AND apagada_em IS NULL ORDER BY created_at ASC`).all(leadId);
    const coletado = lerColetado(lead);

    // A ficha do produto deste atendimento e os campos que ela pode preencher.
    const ficha = fichaDoLead(orgId, lead);
    // As outras fichas da conta, as citadas na conversa primeiro (ia-produtos.js).
    const outros = outrasFichas(orgId, ficha?.id || null,
      msgs.filter(m => m.direction === "in").map(m => m.body || "").join(" "));
    /* CONTA DE EMPREENDIMENTO (11/11/2026, services/lotes.js): a situação dos
       lotes agora entra junto do produto — na ficha deste atendimento, ou como
       mais um produto quando o lead não tem ficha ligada. */
    const lotesAgora = textoDosLotes(orgId);
    if (lotesAgora) {
      if (ficha) ficha.texto = [ficha.texto, lotesAgora].filter(Boolean).join("\n\n");
      else outros.fichas.unshift({ nome: configDoEmpreendimento(orgId).nome || "O empreendimento", texto: lotesAgora });
    }
    const defs = cfg.campos.length ? db.prepare(`SELECT key, name, type, options FROM custom_fields WHERE org_id = ? AND is_active = 1
      AND key IN (${cfg.campos.map(() => "?").join(",")})`).all(orgId, ...cfg.campos).map(d => ({ chave: d.key, nome: d.name, tipo: d.type,
        opcoes: (() => { try { return JSON.parse(d.options || "[]"); } catch { return []; } })() })) : [];
    let jaPreenchidos = {}; try { jaPreenchidos = JSON.parse(lead.custom_fields || "{}"); } catch {}
    /* As fichas com fotos que a IA pode mandar (31/10/2026): imóvel do
       catálogo PUBLICADO (status ativo), com foto, e ainda não mandado neste lead. */
    let jaMandou = []; try { jaMandou = JSON.parse(lead.robo_fotos || "[]"); } catch {}
    const comFotos = db.prepare(`SELECT f.id, f.nome, f.produto_id FROM ia_produtos f JOIN produtos p ON p.id = f.produto_id AND p.org_id = f.org_id
      WHERE f.org_id = ? AND f.ativo = 1 AND p.status = 'ativo'
        AND EXISTS (SELECT 1 FROM produto_midias m WHERE m.produto_id = p.id AND m.tipo = 'foto')`).all(orgId)
      .filter(f => !jaMandou.includes(f.id));
    const r = await atenderPrimeiroContato({
      comFotos: comFotos.map(f => f.nome),
      produto: ficha,
      outrosProdutos: outros,
      campos: defs.map(d => ({ ...d, valor: jaPreenchidos[d.chave] })),
      resumo: cfg.observacao,
      nome: lead.name,
      // A IA se apresenta com o nome DESTA imobiliária, não com um nome fixo.
      imobiliaria: db.prepare("SELECT name FROM orgs WHERE id = ?").get(orgId)?.name || "",
      // Corretor autônomo: a IA fala em nome DELE, não de uma equipe (11/12/2026).
      autonomo: db.prepare("SELECT tipo FROM orgs WHERE id = ?").get(orgId)?.tipo === "autonomo",
      coletado,
      // Quantas ainda cabem, contando esta. É o que permite a última ser uma
      // despedida em vez de um silêncio no meio de uma pergunta.
      restantes: cfg.teto - (lead.robo_msgs || 0),
      // O jeito de falar que a atendente ensinou.
      orientacoes: orientacoes(orgId).filter(o => o.origem !== "ia").map(o => o.texto),
      // O que ela aprendeu nos atendimentos anteriores (services/aprendizado.js).
      aprendidas: orientacoes(orgId).filter(o => o.origem === "ia").map(o => o.texto),
      mensagens: msgs.map(m => ({ de: m.direction === "in" ? "cliente" : "imobiliaria", texto: m.body })),
      abertura,
    });
    if (!r.ok) {
      console.warn(`[robo] não atendi ${lead.name}: ${r.erro}`);
      falhas.set(leadId, { em: Date.now(), erro: r.erro });
      return { atendeu: false, motivo: "ia_falhou", erro: r.erro };
    }
    falhas.delete(leadId);
    registrarUsoIA({ orgId, userId: null, leadId, recurso: "atendimento", uso: r.uso });

    /* O filtro de palavras que barrava a resposta ("visita", "contrato",
       "proposta"…) saiu em 08/10/2026: ele era uma regra fixa do CETRO, e as
       regras do atendimento agora são de cada conta. A palavra também já não
       move o funil (26/08/2026), e `advanceStage` não roda enquanto a IA atende. */

    /* Grava o que ele apurou ANTES de enviar. Se o envio falhar, o CRM perdeu
       uma mensagem; se a ordem fosse a outra e a gravação falhasse, o cliente
       teria recebido uma resposta que a Conecta não tem registro de ter
       mandado — e é o registro que sustenta o atendimento de segunda-feira. */
    const juntado = { ...coletado, ...r.resposta.coletado };
    db.prepare("UPDATE leads SET robo_json = ?, robo_msgs = COALESCE(robo_msgs,0) + 1, robo_em = ? WHERE id = ?")
      .run(JSON.stringify(juntado), Date.now(), leadId);

    /* Sem assinatura. Toda mensagem do CRM sai com "*Nome:*" do corretor; esta
       não tem corretor e não vai fingir um. Sai como a Conecta falando. */
    const canalDaVez = canalDoLead(lead);
    const canalId = canalDaVez && canalDaVez.tipo === "corretor" ? canalDaVez.id : null;
    /* EM PARTES, NÃO UM BLOCO (09/10/2026, print do Ali: a apresentação do
       empreendimento chegou num parágrafo só, "cansativo pra os olhos"). A IA
       separa por linha em branco; cada parte sai como uma mensagem, na ordem,
       no máximo três (o resto vai junto da última). Conta como UMA resposta
       no teto: é uma vez que ela falou. */
    const partes = partesDaResposta(r.resposta.texto);
    for (let i = 0; i < partes.length; i++) {
      if (i > 0 && atraso == null) await esperar(1200);
      const envio = await sendText({ orgId, canalId, toPhone: lead.phone, text: partes[i] });
      /* A mensagem entra na conversa SEM autor (`from_user_id` nulo) e com
         `from_name` dizendo que foi o atendimento automático. Duas consequências
         de propósito: a tela mostra quem falou, e o score não conta isso como
         resposta de ninguém — o tempo de primeira resposta continua sendo o da
         Vanessa, que é o número que o gestor usa. */
      db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,wa_id,created_at,canal_id)
        VALUES (?,?,'out',NULL,?,?,?,?,?)`)
        .run("m_" + randomUUID(), leadId, ASSINATURA_ROBO, partes[i], envio?.messageid || null, lidoEm + i, canalId);
    }

    /* As fotos que a IA escolheu mandar, depois do texto. Falha numa foto não
       derruba o atendimento: o texto já saiu. */
    const fichaFotos = r.resposta.fotos && comFotos.find(f => f.nome.toLowerCase() === r.resposta.fotos.toLowerCase());
    if (fichaFotos) {
      const fotos = db.prepare("SELECT url, chave FROM produto_midias WHERE produto_id = ? AND tipo = 'foto' ORDER BY ordem, created_at LIMIT 4").all(fichaFotos.produto_id);
      let mandadas = 0;
      for (let i = 0; i < fotos.length; i++) {
        try {
          if (atraso == null) await esperar(900);
          const envio = await sendMedia({ orgId, canalId, toPhone: lead.phone, type: "image", file: fotos[i].url, mime: "image/jpeg",
            bytes: fotos[i].chave ? () => bytesDoArquivo(fotos[i].chave) : undefined });
          db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,media_url,media_mime,wa_id,created_at,canal_id)
            VALUES (?,?,'out',NULL,?,?,?,?,?,?,?)`)
            .run("m_" + randomUUID(), leadId, ASSINATURA_ROBO, "Foto", fotos[i].url, "image/jpeg", envio?.messageid || null, lidoEm + partes.length + i, canalId);
          mandadas++;
        } catch (e) { console.warn("[robo] foto não enviada:", e.message); break; }
      }
      if (mandadas) db.prepare("UPDATE leads SET robo_fotos = ? WHERE id = ?").run(JSON.stringify([...jaMandou, fichaFotos.id]), leadId);
    }

    /* `first_resp_at` NÃO é carimbado aqui. Ele é o relógio da equipe: se o
       robô o marcasse, um lead atendido só por robô apareceria no relatório
       como respondido, e a Conecta acharia que atendeu quem ninguém atendeu. */

    if (r.resposta.encerrar) {
      db.prepare("UPDATE leads SET robo_parado = 1 WHERE id = ?").run(leadId);
      // Encerrou: relê a conversa e aprende (sem esperar — o atendimento já terminou).
      aprenderDoAtendimento(orgId, leadId);
    }

    /* O QUE A IA FAZ NO LEAD (08/10/2026, pedido do Ali: "isso fecha o ciclo
       sem depender de uma pessoa"). Depois do envio, e nunca derruba o
       atendimento: a mensagem já foi; o que falhar aqui vira log. */
    const acoes = aplicarAcoesDaIA(orgId, lead, cfg, r.resposta, defs);

    console.log(`[robo] respondeu ${lead.name} (${(lead.robo_msgs || 0) + 1}/${cfg.teto})` +
      `${r.resposta.encerrar ? " — encerrou" : ""}`);
    return { atendeu: true, texto: r.resposta.texto, coletado: juntado, encerrou: r.resposta.encerrar, acoes };
  } catch (e) {
    console.error("[robo] erro ao atender:", e.message);
    return { atendeu: false, motivo: "erro", erro: e.message };
  } finally {
    atendendoAgora.delete(leadId);
    /* Chegou mensagem do cliente durante este atendimento: roda outra vez.
       Se a última mensagem já é a resposta que acabou de sair (a espera leu as
       duas juntas), `podeAtender` vê "sem cliente esperando" e não responde. */
    if (deNovo.delete(leadId)) setTimeout(() => { atender(orgId, leadId, { ...opcoes, abrir: false, agora: opcoes.agora ?? Date.now() }).catch(() => {}); }, 0);
  }
}

/* As três ações, cada uma só quando o gestor ligou:
   - campos: os que a IA preencheu (só os escolhidos; tipados pela mesma
     função da ficha, e o que não servir é pulado — `estrito: false`);
   - observação: o resumo, quando ela se despede;
   - etapa final: quando ela se despede E o cliente quer seguir. Vai pela
     porta de sempre (moverLead), então a automação e a catraca da etapa
     entregam o lead ao corretor. Motivo 'automatica', não 'ia': no score,
     'ia' conta como etapa confirmada por gente, e isto é a máquina movendo. */
function aplicarAcoesDaIA(orgId, lead, cfg, resposta, defs) {
  const feito = {};
  /* O produto que a pessoa escolheu põe o lead na catraca dele (09/10/2026).
     Só quando o lead ainda está na principal: catraca escolhida na ficha ou
     vinda do formulário foi decisão de alguém, e a leitura da IA não a desfaz.
     Não muda o dono — muda quem recebe no próximo repasse. */
  try {
    if (resposta.produto && !lead.catraca_id) {
      const alvo = catracaDoProduto(orgId, resposta.produto);
      if (alvo) {
        definirCatracaDoLead(orgId, lead.id, alvo.catraca_id);
        feito.catraca = alvo.catraca;
        console.log(`[robo] ${lead.name} escolheu ${alvo.ficha} — entrou na catraca ${alvo.catraca}`);
      }
    }
  } catch (e) {
    console.error("[robo] catraca do produto não aplicada:", e.message);
  }
  try {
    const permitidos = new Set(defs.map(d => d.chave));
    const valores = Object.fromEntries(Object.entries(resposta.campos || {}).filter(([k, v]) => permitidos.has(k) && v !== "" && v != null));
    if (Object.keys(valores).length) {
      const g = gravarCampos(orgId, lead.id, valores, { estrito: false });
      feito.campos = g.preenchidos;
    }
    if (resposta.encerrar && cfg.observacao && resposta.resumo) {
      // Sem autor de gente (a observação não é de ninguém da equipe): o texto diz de onde veio.
      db.prepare("INSERT INTO observacoes (id,org_id,lead_id,texto,autor_id,created_at) VALUES (?,?,?,?,NULL,?)")
        .run("ob_" + randomUUID(), orgId, lead.id, `Resumo do ${ASSINATURA_ROBO}:\n${String(resposta.resumo).slice(0, 2000)}`, Date.now());
      feito.observacao = true;
    }
    if (resposta.encerrar && resposta.interessado && cfg.etapa_final) {
      const m = moverLead({ leadId: lead.id, paraEtapaId: cfg.etapa_final, motivo: "automatica", userId: null });
      if (m.bloqueado || m.erro) console.warn(`[robo] não movi ${lead.name} para a etapa final: ${m.error || m.erro}`);
      else feito.etapa = m.stage;
    }
  } catch (e) {
    console.error("[robo] ação da IA não aplicada:", e.message);
  }
  return feito;
}

/* ===== LIGAR E DESLIGAR NUM LEAD ESPECÍFICO =====

   O robô sai de uma conversa em três situações: gente respondeu, ele mesmo se
   despediu, ou a atendente conferiu. Até aqui isso não tinha volta — e tem que
   ter: a Vanessa responde às 19h, vai jantar, e o cliente continua escrevendo.
   Quem decide se vale a pena o robô assumir de novo é ela, olhando a conversa.

   Devolver o estado JUNTO com o botão não é enfeite. As regras gerais
   continuam valendo depois de religar (a janela de horário, o dono do lead, o
   interruptor da imobiliária), então religar num lead que já está com corretor
   é um clique que não faz nada. Um botão que não faz nada e não diz por quê é
   pior do que botão nenhum. */
export function estadoNoLead(orgId, leadId, agora = Date.now()) {
  const cfg = configDoRobo(orgId);
  const lead = db.prepare("SELECT robo_msgs, robo_parado, robo_conferido_em FROM leads WHERE id = ? AND org_id = ?").get(leadId, orgId);
  if (!lead) return null;
  const t = podeAtender(orgId, leadId, agora);

  /* O motivo MOSTRADO prefere a causa deste lead à causa do relógio.

     `podeAtender` confere o horário primeiro, porque é a conta mais barata. Só
     que, para quem está olhando a ficha às duas da tarde, "agora é horário de
     expediente" é uma resposta que muda sozinha às 18h — e esconde a que
     interessa e não muda: alguém já respondeu, ou o lead é de um corretor. É
     essa que o botão resolve. */
  /* POR QUE ele está fora desta conversa. São quatro causas diferentes, e
     dizer "alguém já respondeu" quando na verdade ele se despediu sozinho é o
     tipo de frase que faz a atendente procurar uma mensagem que não existe.

     Gente responder é o único caso que precisa ser conferido no histórico: as
     outras três estão no próprio lead. */
  const teveGente = !!db.prepare(`SELECT 1 FROM messages
    WHERE lead_id = ? AND direction = 'out' AND COALESCE(from_name,'') <> ? LIMIT 1`)
    .get(leadId, ASSINATURA_ROBO);
  const doLead =
      lead.robo_conferido_em ? "ja_conferido"
    : teveGente ? "gente_assumiu"
    // Bater o teto é causa deste lead, e não do relógio: às 14h a ficha diria
    // "agora é expediente" e esconderia o motivo que o botão resolve.
    : (lead.robo_msgs || 0) >= cfg.teto ? "teto_de_mensagens"
    : lead.robo_parado ? "ele_se_despediu"
    : null;
  return {
    // Ligado NESTE lead. Diferente de `cfg.ativo`, que é da imobiliária toda.
    ligado: !lead.robo_parado,
    mensagens: lead.robo_msgs || 0,
    teto: cfg.teto,
    org_ativo: cfg.ativo,
    configurada: cfg.configurada,
    // Sem janela não há horário para escrever: dizer "das 18:00 às 09:00" numa
    // conta que atende a qualquer hora é a tela afirmando o contrário de si
    // mesma, e o corretor iria procurar o defeito no horário.
    sempre: cfg.sempre,
    // A tela usa isto só para nomear a aba certa ao mandar alguém ligar o
    // robô: numa casa de um corretor só ela se chama "Atendimento pela IA".
    autonomo: cfg.autonomo,
    janela: cfg.sempre ? null : `${cfg.inicio} às ${cfg.fim}`,
    dias: cfg.sempre ? null : cfg.dias,
    dentro_da_janela: dentroDaJanela(cfg),
    // O que aconteceria se o cliente escrevesse AGORA, e por quê.
    responderia: t.pode,
    motivo: t.pode ? null : (doLead || t.motivo),
    ultima_falha: falhas.get(leadId) || null,
  };
}

/* Religa (ou desliga) o robô neste lead.

   Religar ZERA a contagem de mensagens. "Ativar de novo" tem que significar
   que ele volta a poder conversar — religar um lead que já bateu o teto e
   deixá-lo mudo seria o mesmo botão que não faz nada, com outra roupa. */
export function ligarNoLead(orgId, leadId, ativo) {
  const lead = db.prepare("SELECT id, name FROM leads WHERE id = ? AND org_id = ?").get(leadId, orgId);
  if (!lead) return { erro: "Lead não encontrado." };
  if (ativo) db.prepare("UPDATE leads SET robo_parado = 0, robo_msgs = 0, robo_conferido_em = NULL WHERE id = ?").run(leadId);
  else db.prepare("UPDATE leads SET robo_parado = 1 WHERE id = ?").run(leadId);
  console.log(`[robo] ${ativo ? "religado" : "desligado"} no lead ${lead.name}`);
  return { ok: true, estado: estadoNoLead(orgId, leadId) };
}

/* A lista de segunda-feira: quem o robô atendeu e ninguém conferiu ainda.

   Este é o par obrigatório do robô, não um extra. Sem ela, a conversa do
   sábado tem a última mensagem da imobiliária — e some da fila de "cliente
   esperando", que é onde a atendente olha. O robô trocaria "ninguém
   respondeu" por "ninguém percebeu que ainda faltava responder". */
export function paraConferir(orgId) {
  const linhas = db.prepare(`
    SELECT l.id, l.name, l.phone, l.robo_json, l.robo_msgs, l.robo_em, l.assigned_to,
           u.name AS dono,
           (SELECT COUNT(*) FROM messages m WHERE m.lead_id = l.id) AS mensagens
    FROM leads l LEFT JOIN users u ON u.id = l.assigned_to
    WHERE l.org_id = ? AND l.robo_msgs > 0 AND l.robo_conferido_em IS NULL
    ORDER BY l.robo_em DESC`).all(orgId);

  return linhas.map(l => {
    let coletado = {}; try { coletado = JSON.parse(l.robo_json || "{}") || {}; } catch {}
    return {
      id: l.id, nome: l.name, telefone: l.phone, dono: l.dono || null,
      mensagens: l.mensagens, respostas_do_robo: l.robo_msgs, quando: l.robo_em,
      coletado,
      /* Compra e aluguel têm cinco campos cada, mas não os mesmos. Contar pela
         lista da compra num lead de aluguel daria "1 de 5" numa conversa
         completa — e a atendente ligaria à toa. */
      finalidade: coletado.finalidade || null,
      completos: camposDa(coletado.finalidade).filter(c => coletado[c]).length,
      total_campos: camposDa(coletado.finalidade).length,
    };
  });
}

/* A atendente conferiu. Sai da lista e, se ela quiser, o que o robô apurou
   entra na ficha do lead — a mesma `qual_json` que o formulário do Meta
   preenche, para o corretor não ter que ler a conversa inteira. */
export function conferir(orgId, leadId, { gravarNaFicha = true, userId = null } = {}) {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(leadId, orgId);
  if (!lead) return { erro: "Lead não encontrado." };

  if (gravarNaFicha) {
    let atual = {}; try { atual = JSON.parse(lead.qual_json || "{}") || {}; } catch {}
    let doRobo = {}; try { doRobo = JSON.parse(lead.robo_json || "{}") || {}; } catch {}

    /* A ficha do lead tem os campos da COMPRA — são os do formulário do Meta.
       Num lead de aluguel, "orçamento" e "garantia" não têm onde caber, e
       jogá-los em "entrada" e "cpf" seria escrever mentira num campo com nome.
       Então eles entram na SITUAÇÃO, que é texto livre e é o primeiro campo
       que o corretor lê. Sem isto, o que o robô apurou no aluguel sumiria
       exatamente na hora de virar atendimento de gente. */
    const alugando = String(doRobo.finalidade || "").toLowerCase().startsWith("alug");
    if (alugando) {
      const extras = [
        "ALUGUEL",
        doRobo.orcamento ? `orçamento ${doRobo.orcamento}` : null,
        doRobo.garantia ? `garantia: ${doRobo.garantia}` : null,
        doRobo.situacao || null,
      ].filter(Boolean);
      doRobo = { renda: doRobo.renda, prazo: doRobo.prazo, situacao: extras.join(" · ") };
    }
    // O que já estava na ficha ganha: alguém digitou aquilo olhando o cliente.
    const junto = { ...doRobo, ...atual };
    db.prepare("UPDATE leads SET qual_json = ? WHERE id = ?").run(JSON.stringify(junto), leadId);
  }
  db.prepare("UPDATE leads SET robo_conferido_em = ?, robo_parado = 1 WHERE id = ?").run(Date.now(), leadId);
  console.log(`[robo] ${lead.name} conferido${userId ? " por " + userId : ""}`);
  return { ok: true };
}
