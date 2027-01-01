/* A PORTA DE ENTRADA DE QUEM VEM DO SITE. (02/09/2026)

   Até aqui a conta de corretor autônomo só nascia de um jeito: o Ali criando
   uma a uma no hub. Isso servia enquanto a venda era conversada — e deixa de
   servir no minuto em que existe um site com um botão "Testar 14 dias grátis",
   porque cada clique viraria uma mensagem para ele responder no dia seguinte.

   Esta rota é o outro lado desse botão: o corretor preenche três campos no
   site, a conta nasce em teste e ele recebe o link para criar a senha e entrar.
   Ninguém do CETRO precisa estar acordado.

   ===== POR QUE ELA MORA SOZINHA, NUM ARQUIVO SÓ DELA =====

   Porque é a ÚNICA rota de escrita da plataforma que qualquer pessoa da
   internet pode chamar sem estar logada e sem código de convite. O
   `/auth/register` é aberto, mas exige o `ADM_CODE` da imobiliária; o
   `/orgs/autonomos` exige master. Esta não exige nada — e uma rota assim
   precisa de um lugar onde as travas dela sejam a primeira coisa que se lê,
   não uma linha perdida no meio de um arquivo de duzentas.

   ===== AS TRAVAS =====

   1. FREIO POR IP. Sem ele, um laço de dez linhas cria dez mil imobiliárias
      numa madrugada, e a limpeza é manual. É em memória de propósito: some no
      reinício, e isso é aceitável — o objetivo é impedir a enxurrada, não
      construir um cadastro de infratores.

   2. E-MAIL QUE JÁ TEM CONTA ATIVA NÃO CRIA OUTRA. Devolve "faça login", que é
      o que a pessoa quer de verdade quando digita o próprio e-mail de novo.

   3. NADA DE VALOR VEM DO CORPO DA REQUISIÇÃO. O preço sai da tabela do
      servidor (`services/planos.js`) e o teste é o de sempre. É a mesma regra
      de 27/08/2026, e aqui ela pesa mais: do outro lado não tem nem cliente
      logado, tem a internet. */

import { planosCetrolab } from "../services/cetrolab/planos.js";
import { TRIAL_DIAS } from "../services/assinatura.js";
import { Router } from "express";
import { randomUUID, randomBytes } from "crypto";
import db from "../db.js";
import { codigoLivre } from "../services/codigo.js";
import { telefoneDeCadastro } from "../services/telefone.js";
import { PAISES } from "../services/paises.js";
import { sendMail, inviteEmail, mailConfigured } from "../services/mail.js";
import { planosDe, planoDaFamilia, PLANOS_COMPLETOS, PLANO_BASICO } from "../services/planos.js";
import { resumoDeConvite, sign, cadastroPodeReaproveitar, EMAIL_EM_USO } from "../auth.js";
import { ipDe } from "../seguranca.js";
import bcrypt from "bcryptjs";
import * as pagarme from "../services/pagarme.js";
import { pagarmePadrao } from "../services/cobranca.js";
import { assinarPlanoNoPagarme } from "./assinatura.routes.js";
import { aplicarKitCca, TRIAL_DIAS_CCA, VALOR_CCA } from "../services/kit-cca.js";
import { asaasConfigurado, criarCliente as criarClienteAsaas, criarAssinatura as criarAssinaturaAsaas, linkDaPrimeiraFatura } from "../services/asaas.js";
import { aplicarKitNegocio, ramoDe, TRIAL_DIAS_NEGOCIO } from "../services/kit-negocio.js";

const r = Router();

const siteUrl = (req) =>
  (process.env.SITE_URL || process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

/* O FREIO. Cinco contas por IP a cada hora.

   O número é generoso de propósito: uma imobiliária inteira testando do mesmo
   escritório passa, e o robô que quer criar mil não. Quando o teto é atingido a
   resposta é 429 com uma frase de gente — quem esbarrar nisso por acidente
   precisa entender que não é erro do site dele. */
const JANELA = 60 * 60 * 1000;
const TETO_POR_IP = 5;
const tentativas = new Map();

function passouNoFreio(ip) {
  const agora = Date.now();
  const lista = (tentativas.get(ip) || []).filter(t => agora - t < JANELA);
  if (lista.length >= TETO_POR_IP) { tentativas.set(ip, lista); return false; }
  lista.push(agora);
  tentativas.set(ip, lista);
  /* Limpeza preguiçosa: sem ela o Map cresceria para sempre num servidor que
     fica meses de pé. Roda junto com o pedido, que é raro o bastante. */
  if (tentativas.size > 5000)
    for (const [chave, ts] of tentativas)
      if (!ts.some(t => agora - t < JANELA)) tentativas.delete(chave);
  return true;
}

/* Quantos dias o teste dura. O mesmo número do resto do sistema — e ele mora
   aqui repetido de propósito NÃO: é importado de onde já era. */
// O número mora em services/assinatura.js (7 dias desde 04/10/2026).

/* Os planos, para o site montar a tela de preços a partir do servidor.

   Aberto sem login porque é informação pública — é o preço que está na
   vitrine. E vindo daqui, o dia em que o preço mudar o site muda junto: uma
   tabela copiada no Lovable seria uma segunda verdade sobre dinheiro,
   divergindo no primeiro reajuste e sendo descoberta pelo cliente. */
const paraVitrine = (p) => ({
  id: p.id, nome: p.nome, plano: p.plano || null, ciclo_nome: p.ciclo_nome,
  limite: p.limite, mensal: p.mensal, meses: p.meses,
  total: p.total, forma: p.forma, resumo: p.resumo,
});

/* CETROLAB: os planos de quem vai contratar SÓ o site (12/10/2026). É o
   gatilho para a página de venda do Cetrolab — os preços vêm do hub, como os
   do CETRO vêm da tabela do servidor: preço copiado na página divergiria no
   primeiro reajuste. A contratação em si é a etapa seguinte. */
/* A lista de países do telefone (02/11/2026), para as páginas de cadastro —
   que são HTML puro e não passam pelo build do app. É a MESMA lista do
   servidor (services/paises.js): uma cópia na página divergiria no primeiro
   país acrescentado. Sem dado nenhum de conta. */
/* O CONVITE É DE UM CORRESPONDENTE? (29/12/2026) A página de cadastro da
   equipe (/cadastro?c=CÓDIGO) é a mesma para toda conta; com isto ela abre
   laranja e com as palavras do correspondente. Devolve só o sim/não, nem o
   nome da conta. */
r.get("/publico/convite", (req, res) => {
  const codigo = String(req.query.c || "").trim().toUpperCase().slice(0, 60);
  const org = codigo ? db.prepare("SELECT correspondente, tipo, obra FROM orgs WHERE adm_code = ?").get(codigo) : null;
  res.set("Cache-Control", "no-store");
  res.json({ correspondente: !!(org && org.correspondente), obra: !!(org && org.obra), autonomo: !!(org && org.tipo === "autonomo") });
});

r.get("/publico/paises", (_req, res) => {
  res.set("Cache-Control", "public, max-age=3600");
  res.json({ paises: PAISES.map(({ iso, nome, ddi, min, max }) => ({ iso, nome, ddi, min, max })) });
});

r.get("/publico/cetrolab/planos", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json({ planos: planosCetrolab({ soAtivos: true, para: "fora" })
    .map(({ id, nome, resumo, valor_mensal }) => ({ id, nome, resumo, valor_mensal })) });
});

r.get("/publico/planos", (_req, res) => {
  res.json({
    trial_dias: TRIAL_DIAS,
    /* `planos` continua sendo o do autônomo, sozinho, porque era isso que este
       campo significava quando o site começou a ler daqui. Renomeá-lo agora
       quebraria a vitrine publicada sem nenhum aviso — e o site é publicado por
       outro caminho, então os dois lados nunca sobem no mesmo instante. Os
       novos vêm ao lado, em campos próprios. */
    planos: PLANOS_COMPLETOS.map(paraVitrine),
    autonomo: PLANOS_COMPLETOS.map(paraVitrine),
    /* O básico (29/09/2026) vem num campo próprio: a vitrine publicada monta
       os cards a partir de `autonomo`, e um quarto card chegando sem ninguém
       ter mexido no site desalinharia a tela de preços. Aparece quando o site
       for ajustado para ler este campo. */
    autonomo_basico: [PLANO_BASICO].map(paraVitrine),
    imobiliaria: planosDe("imobiliaria").map(paraVitrine),
    /* O cadastro do site pode pedir o cartão na própria página? Só quando a
       conta nova vai ser cobrada pelo Pagar.me (chaves de produção). A chave
       PÚBLICA vai junto: com ela só se cria o token do cartão. */
    checkout: pagarmePadrao()
      ? { pagarme: true, chave_publica: pagarme.CHAVE_PUBLICA() }
      : { pagarme: false },
  });
});

/* COMEÇAR O TESTE. É o botão do site.

   Cria a conta e devolve o link para a pessoa criar a senha — isso não
   cobra nada e não pede cartão AQUI. Mas o teste de 14 dias grátis passou a
   exigir cartão cadastrado (22/09/2026, pedido do Ali: "sim temos um teste
   de 14 dias mas precisa SIM cadastrar o cartão de crédito"): depois de
   criar a senha, a pessoa cai numa tela que pede para escolher o plano e
   vai para a fatura hospedada pelo Asaas — é lá, no domínio deles, que o
   cartão é digitado, nunca aqui (a mesma razão de sempre: número de cartão
   trafegando por este servidor entraria em escopo PCI-DSS pesado à toa).

   `exige_cartao=1` é o que marca essa conta para passar por essa tela —
   diferente das que o Ali cria na mão no hub (`POST /orgs/autonomos`,
   `POST /orgs`), que continuam sem essa trava: ali a venda já foi
   conversada, e o link de convite não precisa de um pedágio no meio. */
r.post("/publico/comecar", async (req, res) => {
  const ip = ipDe(req);
  if (!passouNoFreio(ip))
    return res.status(429).json({
      error: "Muitos cadastros seguidos deste computador. Espere uma hora ou fale com a gente pelo WhatsApp." });

  const nome = String(req.body?.nome || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const tel = telefoneDeCadastro(req.body?.telefone, req.body?.pais);
  const telefone = tel.phone || "";
  const marca = String(req.body?.marca || "").trim().slice(0, 80) || nome;

  if (nome.length < 2) return res.status(400).json({ error: "Escreva o seu nome." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return res.status(400).json({ error: "Confira o e-mail: parece que falta alguma coisa." });
  if (tel.erro) return res.status(400).json({ error: tel.erro });

  /* QUEM É E O QUE ESCOLHEU, vindo do popup do site. (02/09/2026)

     O `tipo` não é preferência de tela: ele define o TAMANHO DA CASA. Conta de
     autônomo recusa cadastro de corretor e limita a um atendente — travas que
     existem para o link de convite não montar uma equipe inteira dentro de uma
     assinatura individual. Uma imobiliária que caísse como autônomo por
     descuido descobriria isso na hora de cadastrar o segundo corretor, com a
     equipe olhando. Por isso só o valor exato "imobiliaria" muda o tipo;
     qualquer outra coisa mantém o autônomo, que é o padrão desde sempre. */
  /* OUTRO RAMO (22/12/2026, página /negocio): uma clínica, uma loja… A conta
     é sempre uma EMPRESA (recepção, consultoras e gestor), sem cartão no
     cadastro, e quem a monta é a conversa com o assistente na primeira
     entrada. O ramo é obrigatório: é dele que a conversa parte. */
  const negocio = String(req.body?.vertical || "").trim() === "negocio";
  const ramo = negocio ? ramoDe(req.body?.ramo) : null;
  if (negocio && !ramo) return res.status(400).json({ error: "Diga qual é o ramo do seu negócio (ex.: clínica de estética)." });
  const tipo = negocio || String(req.body?.tipo || "").trim() === "imobiliaria" ? "imobiliaria" : "autonomo";

  /* O CORRESPONDENTE CAIXA AQUI (15/12/2026, página /correspondente): 3 meses
     grátis SEM cartão (decisão do Ali) e o pacote da CCA aplicado na hora. O
     plano não é escolhido aqui: no fim dos 90 dias a conta escolhe pela tela
     de assinatura de sempre. */
  const cca = String(req.body?.vertical || "").trim() === "cca";

  /* O PLANO ESCOLHIDO é conferido contra a tabela do servidor, e nada além do
     id vem do cliente — preço, ciclo e forma de cobrança saem daqui. É a regra
     de 27/08/2026 valendo num caminho novo, e aqui ela pesa mais: do outro lado
     não tem nem cliente logado, tem a internet.

     ID QUE NÃO EXISTE NÃO DERRUBA O CADASTRO. É deliberado, e é o contrário do
     que este projeto costuma fazer com entrada inválida. O motivo é que o site
     e o servidor moram em repositórios e hospedagens DIFERENTES, e sobem em
     momentos diferentes: no dia em que um id de plano mudar aqui, o site lá
     fora continuaria mandando o nome velho por algumas horas. Recusar faria a
     ÚNICA porta de entrada de cliente novo fechar em silêncio, e ninguém
     descobre uma porta que não toca campainha. Então o cadastro segue sem a
     escolha, o log grita, e a resposta diz `plano_reconhecido: false` para a
     página perguntar de novo em vez de fingir que anotou. */
  const planoPedido = cca || negocio ? "" : String(req.body?.plano || "").trim();
  const plano = planoPedido ? planoDaFamilia(planoPedido, tipo) : null;
  if (planoPedido && !plano)
    console.error(`[publico] plano desconhecido vindo do site: "${planoPedido}" para tipo "${tipo}" — cadastro seguiu sem ele`);

  /* E-mail que JÁ TEM CONTA ATIVA não cria outra — devolve o caminho de
     entrar. Criar a segunda conta seria a pior resposta possível: a pessoa
     ficaria com duas, cada uma com metade dos leads, e descobriria isso
     semanas depois. */
  const jaExiste = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (jaExiste && jaExiste.status === "ativo")
    return res.status(409).json({
      error: "Esse e-mail já tem conta no CETRO. Entre com a sua senha — ou peça uma nova na tela de entrada.",
      ja_tem_conta: true, entrar: `${siteUrl(req)}/app`,
    });
  if (!cadastroPodeReaproveitar(jaExiste))
    return res.status(409).json({ error: EMAIL_EM_USO, ja_tem_conta: true, entrar: `${siteUrl(req)}/app` });

  /* O CARTÃO DO CORRESPONDENTE NO PRÓPRIO CADASTRO (29/12/2026, pedido do Ali).
     Com o Asaas ligado, o cadastro pelo /correspondente já cria o cliente e a
     assinatura mensal no Asaas, com a primeira cobrança no fim dos 90 dias, e
     devolve a fatura onde a pessoa cadastra o cartão (o cartão nunca passa
     pelo CETRO). A conta nasce pedindo o cartão: até o Asaas confirmar, o CRM
     mostra a tela de cadastrar o cartão, e os 90 dias contam da confirmação.
     O Asaas vem ANTES de a conta nascer: recusado, nada é criado e o e-mail
     não fica preso. Sem o Asaas configurado, segue o caminho antigo (sem cartão). */
  let cobrancaCca = null;
  if (cca && asaasConfigurado()) {
    const doc = String(req.body?.cpfCnpj || "").replace(/\D/g, "");
    if (doc.length !== 11 && doc.length !== 14) return res.status(400).json({ error: "Informe o CPF ou o CNPJ (só os números) para cadastrar o cartão." });
    const fim = new Date(Date.now() + TRIAL_DIAS_CCA * 86400000 - 3 * 3600000).toISOString().slice(0, 10);
    try {
      const cliente = await criarClienteAsaas({ nome, cpfCnpj: doc, email, telefone });
      const assinatura = await criarAssinaturaAsaas({ clienteId: cliente.id, valor: VALOR_CCA(), vencimento: fim,
        descricao: `CETRO para correspondente · ${marca} (R$ ${VALOR_CCA().toFixed(2).replace(".", ",")}/mês)` });
      let fatura = null;
      try { fatura = await linkDaPrimeiraFatura(assinatura.id); } catch (e) { console.warn("[publico] fatura do Asaas não lida:", e.message); }
      cobrancaCca = { cliente: cliente.id, assinatura: assinatura.id, fatura, vence: fim };
    } catch (e) {
      console.error("[publico] Asaas recusou o cadastro do correspondente:", e.message);
      return res.status(502).json({ error: "Não deu para preparar o cadastro do cartão no Asaas: " + e.message });
    }
  }

  const token = randomBytes(24).toString("hex");
  const expira = Date.now() + 7 * 86400000;
  const orgId = "org_" + randomUUID().slice(0, 8);
  const userId = jaExiste ? jaExiste.id : "u_" + randomUUID();
  const agora = Date.now();

  const criar = db.transaction(() => {
    /* `plano_escolhido` guarda a INTENÇÃO, e não vai para `plano_id`: aquele é
       o plano CONTRATADO, gravado quando o Asaas confirma a cobrança, e é ele
       que manda no vencimento. Gravar a intenção lá diria que a conta tem plano
       contratado durante os 14 dias de teste. Ver o comentário em `db.js`. */
    db.prepare(`INSERT INTO orgs (id,name,adm_code,wa_number,wa_connected,distribution_ptr,created_at,tipo,plano_escolhido,exige_cartao,correspondente)
      VALUES (?,?,?,'',0,0,?,?,?,?,?)`)
      .run(orgId, marca, codigoLivre(marca), agora, tipo, plano ? plano.id : null, cobrancaCca ? 1 : cca || negocio ? 0 : 1, cca ? 1 : null);
    if (cobrancaCca)
      db.prepare(`UPDATE orgs SET cobranca = 'asaas', asaas_customer_id = ?, asaas_subscription_id = ?, valor_mensal = ?, link_pagamento = ? WHERE id = ?`)
        .run(cobrancaCca.cliente, cobrancaCca.assinatura, VALOR_CCA(), cobrancaCca.fatura, orgId);
    /* Conta que existe mas nunca foi ativada (pendente, recusada) é
       reaproveitada: quem tentou uma vez e não terminou não pode ficar preso
       para sempre sem conseguir se cadastrar de novo. */
    /* O AUTÔNOMO NASCE COMO CORRETOR, não como gestor. (02/09/2026)

       Ele é as duas coisas na prática, mas o papel que o sistema precisa
       enxergar é `corretor`: é ele que faz a catraca entregar lead, o rodízio
       incluir na fila, e o score e o relatório de produtividade terem o nome
       dele. Como `adm` ele ficava fora de todos esses — pagava por um CRM cujo
       relatório principal nunca teria o nome dele.

       O acesso de gestor vem de ser o DONO da conta, resolvido num lugar só em
       `auth.js` → `roles`/`ehDonoAutonomo`.

       E `available = 1`: numa casa de uma pessoa, esperar que ele marque
       prontidão para receber o próprio lead é uma catraca de uma fila só que
       começa vazia. A imobiliária continua começando em 0, porque lá a
       prontidão é a declaração de quem entra no rodízio do dia. */
    const papel = tipo === "autonomo" ? "corretor" : "adm";
    const prontidao = tipo === "autonomo" ? 1 : 0;
    if (jaExiste) {
      db.prepare(`UPDATE users SET org_id=?, name=?, phone=?, role=?, available=?, status='pendente',
        invite_hash=?, invite_expires=?, invite_tipo='fundador' WHERE id=?`)
        .run(orgId, nome, telefone, papel, prontidao, resumoDeConvite(token), expira, userId);
    } else {
      db.prepare(`INSERT INTO users (id,org_id,name,email,phone,pass_hash,role,available,created_at,status,invite_hash,invite_expires,invite_tipo)
        VALUES (?,?,?,?,?,'',?,?,?,'pendente',?,?,'fundador')`)
        .run(userId, orgId, nome, email, telefone, papel, prontidao, agora, resumoDeConvite(token), expira);
    }
    db.prepare("UPDATE orgs SET dono_user_id = ? WHERE id = ?").run(userId, orgId);
  });
  criar();
  if (cca) {
    try { aplicarKitCca(orgId, { id: userId }); }
    catch (e) { console.error("[publico] pacote da CCA não aplicado:", e.message); }
  }
  if (negocio) {
    try { aplicarKitNegocio(orgId, ramo, { id: userId }); }
    catch (e) { console.error("[publico] pacote de outro ramo não aplicado:", e.message); }
  }

  /* O TESTE NÃO COMEÇA NEM AQUI, NEM NO `set-password` (mudou em 22/09/2026).

     Até o cartão obrigatório, quem iniciava a contagem era o `set-password` —
     regra de 27/08/2026, para alguém que preenche o formulário às 23h e só
     abre o e-mail na segunda não perder três dias de graça. Essa razão
     continua de pé, só que agora existe um passo a mais antes de haver
     "teste" para começar: sem cartão cadastrado não há nada rodando ainda.
     `trial_ate` só é gravado quando o Asaas confirma o cartão anexado (ver
     `tentarConfirmarCartao` em assinatura.routes.js) — nunca antes disso. */

  const link = `${siteUrl(req)}/definir-senha?token=${token}`;
  let enviado = false;
  if (mailConfigured()) {
    try {
      const { subject, html } = inviteEmail({ name: nome, link, orgName: marca });
      enviado = !!(await sendMail({ to: email, subject, html })).sent;
    } catch (e) { console.error("[publico] e-mail não saiu:", e.message); }
  }
  console.log(`[publico] conta de teste criada pelo site: ${nome} <${email}> — ${tipo}${cca ? " (CCA)" : ""}${negocio ? ` (outro ramo: ${ramo})` : ""}`
    + `${plano ? `, plano pretendido ${plano.id}` : ", sem plano escolhido"} — link: ${link}`);

  /* O LINK VOLTA NA RESPOSTA, e não só no e-mail.

     É a mesma decisão do cadastro de corretor: sem provedor de e-mail
     contratado, ou com o e-mail caindo em spam, o fluxo continua funcionando —
     o site manda a pessoa direto para a tela de criar a senha. Um cadastro que
     depende de um e-mail chegar é um cadastro que falha em silêncio para uma
     parte das pessoas, e essa parte nunca reclama: ela desiste. */
  res.status(201).json({
    cartao: cobrancaCca ? { fatura: cobrancaCca.fatura, valor: VALOR_CCA(), primeira_cobranca: cobrancaCca.vence } : null,
    ok: true, nome, email, link, email_enviado: enviado, dias: cca ? TRIAL_DIAS_CCA : negocio ? TRIAL_DIAS_NEGOCIO : TRIAL_DIAS, correspondente: cca, negocio: ramo,
    tipo,
    plano: plano ? { id: plano.id, nome: plano.nome, mensal: plano.mensal } : null,
    /* Só é `false` quando o site MANDOU um plano e ele não foi reconhecido —
       não quando ninguém escolheu nada. A tela precisa saber a diferença: no
       primeiro caso ela pergunta de novo, no segundo não há nada a perguntar. */
    plano_reconhecido: planoPedido ? !!plano : null,
  });
});

/* CADASTRO COM O CARTÃO NA MESMA PÁGINA (04/10/2026, pedido do Ali: "o cara
   tem que acessar a conta dele para cadastrar o cartão… por que ele não
   cadastra na hora que clica lá no site e aí sim é redirecionado para o
   dashboard?").

   Uma página só: nome, e-mail, WhatsApp, SENHA, plano, CPF/CNPJ e cartão. O
   cartão vai do navegador direto para o Pagar.me (token); aqui chega só o
   token. Deu certo, a conta nasce ATIVA, com o cartão confirmado, o teste
   correndo e o plano assinado (primeira cobrança no fim do teste), e a
   resposta traz o crachá — a página guarda e abre o CRM já logado.

   A ORDEM É O QUE PROTEGE: o cartão é guardado no Pagar.me ANTES de qualquer
   linha nascer aqui. Cartão recusado = nenhuma conta criada, e o e-mail não
   fica preso numa conta pela metade.

   A SENHA É CRIADA AQUI, sem passar pelo e-mail de confirmação: é o que leva
   a pessoa direto ao painel. Quem digitar o e-mail de outro não ganha nada que
   o dono não recupere — "esqueci minha senha" manda o link para a caixa do
   dono do endereço.

   Só vale com o Pagar.me como provedor padrão. Sem ele (chaves de teste ou
   Asaas), a página usa o caminho antigo, `/publico/comecar`. */
r.post("/publico/assinar", async (req, res) => {
  const ip = ipDe(req);
  if (!passouNoFreio(ip))
    return res.status(429).json({
      error: "Muitos cadastros seguidos deste computador. Espere uma hora ou fale com a gente pelo WhatsApp." });
  if (!pagarmePadrao())
    return res.status(409).json({ error: "O cadastro com cartão não está disponível agora.", sem_checkout: true });

  const nome = String(req.body?.nome || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const tel = telefoneDeCadastro(req.body?.telefone, req.body?.pais);
  const telefone = tel.phone || "";
  const marca = String(req.body?.marca || "").trim().slice(0, 80) || nome;
  const senha = String(req.body?.senha || "");
  const doc = String(req.body?.cpfCnpj || "").replace(/\D/g, "");
  const token = String(req.body?.token || "");
  const tipo = String(req.body?.tipo || "").trim() === "imobiliaria" ? "imobiliaria" : "autonomo";
  const plano = planoDaFamilia(String(req.body?.plano || "").trim(), tipo);

  if (nome.length < 2) return res.status(400).json({ error: "Escreva o seu nome." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return res.status(400).json({ error: "Confira o e-mail: parece que falta alguma coisa." });
  if (tel.erro) return res.status(400).json({ error: tel.erro });
  if (senha.length < 6) return res.status(400).json({ error: "A senha precisa ter pelo menos 6 caracteres." });
  if (!plano) return res.status(400).json({ error: "Escolha um dos planos." });
  if (doc.length !== 11 && doc.length !== 14)
    return res.status(400).json({ error: "Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)." });
  if (!/^token_[A-Za-z0-9]+$/.test(token))
    return res.status(400).json({ error: "Os dados do cartão não chegaram. Digite de novo." });

  const jaExiste = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (jaExiste && jaExiste.status === "ativo")
    return res.status(409).json({
      error: "Esse e-mail já tem conta no CETRO. Entre com a sua senha — ou peça uma nova na tela de entrada.",
      ja_tem_conta: true, entrar: `${siteUrl(req)}/app`,
    });
  if (!cadastroPodeReaproveitar(jaExiste))
    return res.status(409).json({ error: EMAIL_EM_USO, ja_tem_conta: true, entrar: `${siteUrl(req)}/app` });

  const orgId = "org_" + randomUUID().slice(0, 8);
  // 1) O cartão, antes de qualquer conta existir.
  let cliente, cartao;
  try {
    cliente = await pagarme.criarCliente({ nome, email, telefone, documento: doc, orgId });
    cartao = await pagarme.salvarCartao(cliente.id, token);
  } catch (e) {
    console.warn(`[publico] cartão recusado no cadastro de ${email}: ${e.message}`);
    return res.status(402).json({ error: "O cartão não foi aceito: " + e.message.replace(/^Pagar\.me: /, "") });
  }

  // 2) A conta, já ativa, com o cartão confirmado e o teste correndo.
  const agora = Date.now();
  const userId = jaExiste ? jaExiste.id : "u_" + randomUUID();
  const papel = tipo === "autonomo" ? "corretor" : "adm";
  const prontidao = tipo === "autonomo" ? 1 : 0;
  const hash = bcrypt.hashSync(senha, 10);
  db.transaction(() => {
    db.prepare(`INSERT INTO orgs (id,name,adm_code,wa_number,wa_connected,distribution_ptr,created_at,tipo,plano_escolhido,
        exige_cartao,cartao_confirmado_em,trial_ate,cobranca,pagarme_customer_id,pagarme_card_id,pagarme_card_json)
      VALUES (?,?,?,'',0,0,?,?,?,1,?,?,'pagarme',?,?,?)`)
      .run(orgId, marca, codigoLivre(marca), agora, tipo, plano.id, agora, agora + TRIAL_DIAS * 86400000,
        cliente.id, cartao.id, JSON.stringify(pagarme.resumoDoCartao(cartao)));
    if (jaExiste) {
      db.prepare(`UPDATE users SET org_id=?, name=?, phone=?, role=?, available=?, status='ativo', pass_hash=?,
        invite_token=NULL, invite_hash=NULL, invite_expires=NULL, invite_tipo=NULL WHERE id=?`)
        .run(orgId, nome, telefone, papel, prontidao, hash, userId);
    } else {
      db.prepare(`INSERT INTO users (id,org_id,name,email,phone,pass_hash,role,available,created_at,status)
        VALUES (?,?,?,?,?,?,?,?,?,'ativo')`)
        .run(userId, orgId, nome, email, telefone, hash, papel, prontidao, agora);
    }
    db.prepare("UPDATE orgs SET dono_user_id = ? WHERE id = ?").run(userId, orgId);
  })();

  // 3) O plano: com o teste correndo, a primeira cobrança cai no fim dele.
  const assinatura = await assinarPlanoNoPagarme(orgId, plano, nome);
  const aviso = assinatura.error
    ? `A conta foi criada e o cartão salvo, mas o plano não foi assinado (${assinatura.error}). Escolha o plano em Minha conta.`
    : null;
  console.log(`[publico] conta criada com cartão pelo site: ${nome} <${email}> — ${tipo}, plano ${plano.id}${aviso ? " — SEM PLANO: " + assinatura.error : ""}`);

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  res.status(201).json({
    ok: true, token: sign(user), nome, dias: TRIAL_DIAS, plano: { id: plano.id, nome: plano.nome },
    cobra_em: assinatura.body?.cobra_em || null, pago: !!assinatura.body?.pago, aviso,
  });
});

export default r;
