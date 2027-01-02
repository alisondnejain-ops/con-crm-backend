import { Router } from "express";
import { TRIAL_DIAS } from "../services/assinatura.js";
import { TRIAL_DIAS_CCA, papelNaConta, atendenteSimples } from "../services/kit-cca.js";
import { TRIAL_DIAS_NEGOCIO } from "../services/kit-negocio.js";
import bcrypt from "bcryptjs";
import { randomUUID, randomBytes } from "crypto";
import db from "../db.js";
import { cadastroPodeReaproveitar, EMAIL_EM_USO, PERMISSOES, permissoesDe } from "../auth.js";
import { sign, authRequired, roles, supervisiona, PAPEIS, papelDoFormulario, cargoDoFormulario, rotuloDe, ehDiretoria, ehUsuarioDiretor, semMaster, ehDonoAutonomo,
         resumoDeConvite, porConvite, encerrarSessoes } from "../auth.js";
import { normalizePhone } from "../services/stages.js";
import { telefoneDeCadastro } from "../services/telefone.js";
import { sendMail, mailConfigured, inviteEmail, senhaEmail } from "../services/mail.js";
import { salvar, apagar, tipoPermitido, ehVideo } from "../services/storage.js";
import { aplicarCorte } from "../services/expediente.js";
import { codigoLivre } from "../services/codigo.js";
import { marcaDaOrg } from "../services/marca.js";
import { trocarResponsavel } from "../services/movimento.js";
import { podeTentar, zerarTentativas, faltamSegundos, ipDe, semSegredo, mascararEmail } from "../seguranca.js";
import { mapaDeRecursos } from "../services/recursos.js";
import { tabelaLibera, pessoasNoAlcance, alcanceDe, gerenciaDe } from "../services/acesso.js";
import { codigoAtual, acessosDaConta, encerrarAcessos, contaPedeCodigo, ACESSO_HORAS, ACESSO_LIVRE_HORAS, acessoLivre, usadoHoje, implantacaoAtiva } from "../services/acesso-master.js";
import { ligarCaptadores } from "../services/importar-tokko.js";
import { transcricaoConfigurada, leituraDeImagemConfigurada } from "../services/leitura-midia.js";
import { podeVer as podeVerFinanceiro } from "../services/financeiro.js";

const r = Router();
const INVITE_DAYS = 7;
// O teste grátis do corretor autônomo. Ver orgs.routes.js -> /autonomos.
// O número mora em services/assinatura.js (7 dias desde 04/10/2026).

// URL pública deste backend — usada para montar o link "definir senha" do e-mail.
const appUrl = (req) => (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
/* Endereço do SITE, que é o que vai para o corretor no link de definir senha.
   Separado do APP_URL de propósito: aquele é o do servidor e continua sendo
   usado para servir os arquivos das conversas (/arquivos). Trocar um pelo outro
   quebraria as fotos. Sem SITE_URL definido, cai no comportamento antigo. */
const siteUrl = (req) => (process.env.SITE_URL || process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const newToken = () => randomBytes(24).toString("hex");
const norm = (e) => String(e || "").trim().toLowerCase();

// A imobiliária de alguém, no formato que as telas usam.
/* A marca vem JUNTO com a imobiliária, não numa requisição depois.
   Buscá-la separado faria a barra nascer verde e trocar de cor um instante
   depois, em todo login — o piscar diria à equipe que a marca dela é um
   enfeite que o sistema aplica com atraso. */
/* AS CONTAS DA MESMA PESSOA (11/11/2026). Cada conta tem a própria linha da
   pessoa (papel, aprovação e disponibilidade são de cada casa), e o que liga
   as linhas é o e-mail. Só entram as ATIVAS: quem ainda espera aprovação na
   outra casa não troca para ela. O master não tem: ele entra pelo hub. */
function contasDaPessoa(user) {
  if (!user || user.master) return [];
  return db.prepare(`SELECT u.id, u.org_id, u.role, u.cargo, o.name AS org_nome FROM users u JOIN orgs o ON o.id = u.org_id
      WHERE u.email = ? AND u.status = 'ativo' AND COALESCE(u.master,0) = 0 ORDER BY o.name`).all(user.email)
    .map(c => ({ org_id: c.org_id, nome: c.org_nome, papel: rotuloDe(c), atual: c.id === user.id }));
}

/* A senha é uma só para a pessoa: trocar numa conta troca em todas, e o
   bloqueio por senha errada sai junto. `derrubar` encerra as sessões das
   outras linhas (troca de senha e redefinição derrubam os outros aparelhos). */
function senhaNasOutrasContas(userId, { derrubar = false } = {}) {
  const u = db.prepare("SELECT id, email, pass_hash, master FROM users WHERE id = ?").get(userId);
  if (!u || u.master || !u.pass_hash) return;
  const outras = db.prepare("SELECT id FROM users WHERE email = ? AND id <> ? AND pass_hash <> '' AND COALESCE(master,0) = 0").all(u.email, u.id);
  for (const o of outras) {
    db.prepare("UPDATE users SET pass_hash = ?, senha_erros = 0, senha_bloqueada_em = NULL WHERE id = ?").run(u.pass_hash, o.id);
    if (derrubar) encerrarSessoes(o.id);
  }
}

function orgDoUsuario(user) {
  const o = db.prepare("SELECT id,name,adm_code,logo_url,cor_barra,tipo,pais_padrao,fila_por_etapa,empreendimento,correspondente,negocio,negocio_montado_em,painel_kpis,agente_admin,maquinas,obra FROM orgs WHERE id = ?").get(user.org_id);
  /* `tipo` vem junto porque decide o MENU: a conta de corretor autônomo não
     mostra catraca — fila de distribuição com uma pessoa não é fila. */
  /* As ferramentas (`recursos`) decidem o menu: Marketing só aparece com a
     ferramenta, e a tela do Autoatendimento muda com ela. Vêm aqui para a
     liberação feita no hub não esperar o login seguinte para aparecer.
     `marketing_liberado` continua, com o mesmo significado, para a tela. */
  if (!o) return null;
  const recursos = mapaDeRecursos(o.id);
  return { id: o.id, nome: o.name, codigo: o.adm_code, tipo: o.tipo || "imobiliaria",
    recursos, marketing_liberado: recursos.marketing, pais_padrao: o.pais_padrao || "BR",
    // A fila pela primeira etapa (services/fila-etapa.js): muda o texto da Catraca.
    fila_por_etapa: !!o.fila_por_etapa,
    // Gestores e gerentes na catraca (services/rodizio.js → QUEM_RECEBE): decide quem aparece na disponibilidade.
    // Modo empreendimento (services/lotes.js): troca Imóveis/Plantão/Site pelo espelho de lotes.
    empreendimento: !!o.empreendimento,
    // Agente administrativa (services/agente-admin.js): põe a tela dela no menu da diretoria.
    agente_admin: !!o.agente_admin,
    obra: !!o.obra,           // empresa de obra: menu só do escritório dela
    maquinas: !!o.maquinas,   // checklist de máquinas (services/maquinas.js)
    financeiro: podeVerFinanceiro(user), // da PESSOA, não da conta: só a diretoria e quem ela escolheu
    // Correspondente Caixa Aqui (services/kit-cca.js): tira Imóveis e o site, "Corretor(a)" vira "Consultor(a)".
    correspondente: !!o.correspondente,
    negocio: o.negocio || null,
    negocio_montado: !!o.negocio_montado_em,
    painel_kpis: (() => { try { const v = JSON.parse(o.painel_kpis || "null"); return Array.isArray(v) ? v : null; } catch { return null; } })(),
    // Transcrição de áudio e leitura de foto disponíveis (services/leitura-midia.js): decide se a conversa mostra os botões.
    leitura_midia: { audio: transcricaoConfigurada(), imagem: leituraDeImagemConfigurada() }, ...marcaDaOrg(o) };
}
// O link que o gestor manda para os corretores dele.
function linkDaEquipe(req, user) {
  const o = orgDoUsuario(user);
  return o ? `${siteUrl(req)}/cadastro?c=${o.codigo}` : null;
}

/* ── Cadastro do DONO da imobiliária (link público) ──────────────────────────

   Duas portas diferentes, de propósito:

   - O corretor entra por `/cadastro?c=CODIGO`. Ele não escolhe imobiliária:
     o código do link já diz de qual casa ele é.
   - O dono entra por aqui. Ele ainda não tem casa — ele CRIA a casa, e é no
     fim deste cadastro que nasce o código exclusivo dela, que ele vai mandar
     para a equipe.

   Antes existia só a primeira porta, e a tela de entrada sugeria o código da
   Conecta para qualquer visitante: quem quisesse abrir a própria imobiliária
   acabava virando corretor da Conecta.

   O dono NÃO passa por aprovação — não há quem aprove numa imobiliária que
   acabou de nascer. Ele é marcado como fundador no convite, e é o que dá a
   ele o acesso direto lá no set-password. */
/* As duas portas ABERTAS de cadastro ganham freio por IP. (02/09/2026)

   Nenhuma das duas tinha: `/criar-imobiliaria` é totalmente aberta e
   `/register` só exige o código da casa, que circula no grupo da equipe. Um
   laço de dez linhas criava imobiliárias e convites a noite inteira — e cada
   um deles DISPARA UM E-MAIL pelo nosso Resend, o que transforma o CETRO numa
   máquina de spam com o nosso domínio assinando. A limpeza é manual e a
   reputação do domínio queimado não se limpa.

   Em memória e generoso, como o de `/publico/comecar`: some no reinício, e a
   ideia é impedir a enxurrada, não pegar quem errou o formulário duas vezes. */
const TETO_CADASTRO = 10, JANELA_CADASTRO = 60 * 60 * 1000;
const freioDeCadastro = (req, res, next) =>
  podeTentar("cadastro:" + ipDe(req), TETO_CADASTRO, JANELA_CADASTRO) ? next()
    : res.status(429).json({ error: "Muitos cadastros a partir deste acesso. Tente de novo daqui a pouco." });

r.post("/criar-imobiliaria", freioDeCadastro, async (req, res) => {
  const { imobiliaria, name, email, phone } = req.body || {};
  const nomeOrg = String(imobiliaria || "").trim();
  const cleanName = String(name || "").trim();

  if (!nomeOrg || !cleanName || !email || !phone)
    return res.status(400).json({ error: "Preencha o nome da imobiliária, seu nome, e-mail e telefone." });
  if (nomeOrg.length < 2) return res.status(400).json({ error: "Informe o nome da imobiliária." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(norm(email)))
    return res.status(400).json({ error: "E-mail inválido." });
  const tel = telefoneDeCadastro(phone, req.body?.pais);
  if (tel.erro) return res.status(400).json({ error: tel.erro });

  const mail = norm(email);
  const existente = db.prepare("SELECT * FROM users WHERE email = ?").get(mail);
  /* Quem já tem conta ativa não abre imobiliária por aqui — entraria em duas
     casas com o mesmo e-mail, e o login não saberia qual abrir. */
  if (existente && existente.status === "ativo")
    return res.status(409).json({ error: "Esse e-mail já tem conta ativa. Entre no CRM com ele — ou use outro e-mail para a imobiliária nova." });
  if (!cadastroPodeReaproveitar(existente)) return res.status(409).json({ error: EMAIL_EM_USO });

  /* Cadastro repetido (fechou a aba, errou o e-mail, tentou de novo) reaproveita
     a imobiliária que ficou pela metade em vez de criar outra. Sem isto, cada
     tentativa deixaria uma imobiliária fantasma na plataforma. */
  const orgPendente = existente
    ? db.prepare("SELECT * FROM orgs WHERE dono_user_id = ?").get(existente.id)
    : null;

  const token = newToken();
  const expires = Date.now() + INVITE_DAYS * 86400000;
  let org = orgPendente;

  const gravar = db.transaction(() => {
    if (org) {
      db.prepare("UPDATE orgs SET name = ?, exige_cartao = 1 WHERE id = ?").run(nomeOrg, org.id);
      db.prepare(`UPDATE users SET name=?, phone=?, role='adm', invite_hash=?, invite_expires=?,
        invite_tipo='fundador' WHERE id=?`).run(cleanName, tel.phone, resumoDeConvite(token), expires, existente.id);
      org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(org.id);
      return;
    }
    const orgId = "org_" + randomUUID().slice(0, 8);
    /* `exige_cartao=1` (22/09/2026, pedido do Ali: teste de 14 dias com
       cartão obrigatório): esta é a porta MAIS ANTIGA de imobiliária —
       `/publico/comecar` (02/09/2026) veio depois e passou a cobrir o mesmo
       caso, mas esta continua de pé e linkada (o rodapé de `comecar.html`
       manda "tem imobiliária com equipe?" para cá). Sem marcar aqui também,
       o mesmo cadastro que o cartão obrigatório existe para cobrir passaria
       batido por uma porta mais velha — a trava vale pelo destino
       (`orgs.exige_cartao`), não pela porta por onde a pessoa entrou. */
    db.prepare(`INSERT INTO orgs (id,name,adm_code,wa_number,wa_connected,distribution_ptr,created_at,exige_cartao)
                VALUES (?,?,?,'',0,0,?,1)`).run(orgId, nomeOrg, codigoLivre(nomeOrg), Date.now());

    const userId = existente ? existente.id : "u_" + randomUUID();
    if (existente) {
      db.prepare(`UPDATE users SET org_id=?, name=?, phone=?, role='adm', status='pendente',
        invite_hash=?, invite_expires=?, invite_tipo='fundador' WHERE id=?`)
        .run(orgId, cleanName, tel.phone, resumoDeConvite(token), expires, userId);
    } else {
      db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,available,created_at,phone,status,invite_hash,invite_expires,invite_tipo)
        VALUES (?,?,?,?,'','adm',0,?,?,'pendente',?,?,'fundador')`)
        .run(userId, orgId, cleanName, mail, Date.now(), tel.phone, resumoDeConvite(token), expires);
    }
    // Dono da conta: é quem responde pela mensalidade e quem vê a cobrança.
    db.prepare("UPDATE orgs SET dono_user_id = ? WHERE id = ?").run(userId, orgId);
    org = db.prepare("SELECT * FROM orgs WHERE id = ?").get(orgId);
  });
  gravar();

  const link = `${siteUrl(req)}/definir-senha?token=${token}`;
  const { subject, html } = inviteEmail({ name: cleanName, link, orgName: org.name });
  const out = await sendMail({ to: mail, subject, html });
  if (!out.sent) console.log(`[imobiliária nova] ${org.name} (${org.adm_code}) — o e-mail não saiu; link de senha para ${mascararEmail(mail)}: ${link}`);

  res.json({
    ok: true,
    emailSent: out.sent,
    imobiliaria: org.name,
    codigo: org.adm_code,
    link_equipe: `${siteUrl(req)}/cadastro?c=${org.adm_code}`,
    // Sem provedor de e-mail, o link volta na tela — é o modo manual de sempre.
    link: mailConfigured() ? undefined : link,
  });
});

// ── Cadastro do corretor (link público) ───────────────────────────────────────
// Cria a conta como PENDENTE e dispara o e-mail com o link para definir a senha.
// Se o mesmo e-mail já tem convite pendente, apenas reenvia um token novo.
r.post("/register", freioDeCadastro, async (req, res) => {
  const { name, email, phone, adm_code, funcao } = req.body || {};
  if (!name || !email || !phone || !adm_code)
    return res.status(400).json({ error: "Preencha nome, e-mail, telefone e o código da imobiliária." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(norm(email)))
    return res.status(400).json({ error: "E-mail inválido." });
  const tel = telefoneDeCadastro(phone, req.body?.pais);
  if (tel.erro) return res.status(400).json({ error: tel.erro });

  // Sem função informada, assume corretor — é o caso da grande maioria.
  let role = papelDoFormulario(funcao || "corretor");
  if (!role) return res.status(400).json({ error: "Escolha se você é corretor, atendente, gestor ou diretor." });
  const cargo = role === "adm" ? cargoDoFormulario(funcao) : null;

  const org = db.prepare("SELECT * FROM orgs WHERE adm_code = ?").get(String(adm_code).trim().toUpperCase());
  if (!org) return res.status(403).json({ error: "Código da imobiliária inválido. Peça o link de cadastro à gestão da sua imobiliária." });
  // Correspondente com equipe: a atendente tem o acesso simples (services/kit-cca.js).
  role = papelNaConta(org, role);
  const rotulo = atendenteSimples(org) && role === "corretor" ? "Atendente" : rotuloDe({ role, cargo });

  /* O TAMANHO DA CASA DO AUTÔNOMO.

     A conta dele é uma org como qualquer outra, e por isso o link de cadastro
     funcionaria igual — montando uma equipe inteira numa conta vendida como
     individual. Duas travas, e as duas ficam AQUI, na porta:

     - corretor não entra: o corretor é ele. Uma segunda pessoa atendendo já é
       imobiliária, e imobiliária é outro plano;
     - atendente, no máximo um. Pode ser gente ou a IA do fora-do-expediente
       fazendo a qualificação — a IA não ocupa a vaga porque não é conta.

     Recusar com a razão escrita, e não com "não pode": quem está cadastrando é
     alguém que o corretor convidou, e precisa entender por que foi barrado. */
  if ((org.tipo || "imobiliaria") === "autonomo") {
    if (role !== "sdr")
      return res.status(403).json({
        error: "Esta é uma conta de corretor autônomo: ela aceita apenas um atendente, e nenhum corretor além do titular." });
    const jaTem = db.prepare(
      `SELECT COUNT(*) n FROM users u WHERE u.org_id = ? AND u.role = 'sdr'
        AND u.status IN ('ativo','pendente','aguardando_aprovacao') AND u.email <> ?${semMaster("u")}`)
      .get(org.id, norm(email)).n;
    if (jaTem >= 1)
      return res.status(409).json({
        error: "Esta conta já tem o atendente dela. O plano de corretor autônomo vai até um." });
  }

  const mail = norm(email);
  const linhas = db.prepare("SELECT * FROM users WHERE email = ? ORDER BY (status = 'ativo') DESC, created_at ASC").all(mail);
  const nestaConta = linhas.find(l => l.org_id === org.id);
  /* JÁ USA O CONHUB EM OUTRA CONTA (11/11/2026, pedido do Ali: corretores da
     Conecta também atendem a Reserva Real do Rio). Em vez de recusar, a pessoa
     PEDE ACESSO a esta conta digitando a senha que já usa — é ela que prova
     que o e-mail é dela (o link de cadastro circula em grupo). Nasce uma linha
     desta conta, com a mesma senha, sempre aguardando a aprovação da gestão
     daqui (mesmo corretor: é acesso a mais uma casa, e quem decide é ela).
     Depois de aprovada, a pessoa escolhe a conta ao entrar e troca pelo app. */
  const ativaFora = !nestaConta && !linhas.some(l => l.master)
    && linhas.find(l => l.status === "ativo" && l.pass_hash);
  if (ativaFora) {
    const senhaAtual = req.body?.senha_atual;
    const pedido = "Esse e-mail já usa o CETRO em outra conta. Para pedir acesso a esta também, digite a senha que você já usa no CETRO.";
    if (!senhaAtual) return res.status(409).json({ ja_tem_conta: true, error: pedido });
    const chave = "vincular:" + mail;
    if (!podeTentar(chave, 8, 15 * 60 * 1000))
      return res.status(429).json({ ja_tem_conta: true, error: `Muitas tentativas. Tente de novo em ${Math.ceil(faltamSegundos(chave) / 60)} minuto(s).` });
    if (ativaFora.senha_bloqueada_em)
      return res.status(423).json({ ja_tem_conta: true, error: BLOQUEADA });
    if (!bcrypt.compareSync(String(senhaAtual), ativaFora.pass_hash))
      return res.status(401).json({ ja_tem_conta: true, error: "Senha incorreta. Use a mesma senha com que você entra no CETRO." });
    zerarTentativas(chave);
    db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,phone,status)
      VALUES (?,?,?,?,?,?,?,0,?,?,'aguardando_aprovacao')`)
      .run("u_" + randomUUID(), org.id, String(name).trim() || ativaFora.name, mail, ativaFora.pass_hash, role, cargo, Date.now(), tel.phone || ativaFora.phone);
    console.log(`[cadastro] ${mascararEmail(mail)} pediu acesso a mais uma conta (${rotulo})`);
    return res.json({ ok: true, vinculo: true, precisaAprovacao: true, funcao: rotulo });
  }
  const existing = nestaConta || linhas[0];
  if (existing && existing.status === "ativo")
    return res.status(409).json({ error: existing.org_id === org.id
      ? "Esse e-mail já tem acesso a esta conta. Use 'Entrar' no CRM." : "Esse e-mail já tem conta ativa. Use 'Entrar' no CRM." });
  /* Convite repetido só reaproveita conta DESTA imobiliária e que não é do
     CETRO: um sócio convidado (master) ou alguém de outra casa não pode ter
     o convite reemitido por quem tem o link de cadastro de uma imobiliária. */
  if (existing && (existing.master || existing.org_id !== org.id))
    return res.status(409).json({ error: EMAIL_EM_USO });

  const token = newToken();
  const expires = Date.now() + INVITE_DAYS * 86400000;
  const cleanName = String(name).trim();

  if (existing) {
    db.prepare("UPDATE users SET name=?, phone=?, role=?, cargo=?, invite_hash=?, invite_expires=?, invite_tipo='convite' WHERE id=?")
      .run(cleanName, tel.phone, role, cargo, resumoDeConvite(token), expires, existing.id);
  } else {
    db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,phone,status,invite_hash,invite_expires,invite_tipo)
      VALUES (?,?,?,?,'',?,?,0,?,?,'pendente',?,?,'convite')`)
      .run("u_" + randomUUID(), org.id, cleanName, mail, role, cargo, Date.now(), tel.phone, resumoDeConvite(token), expires);
  }

  const link = `${siteUrl(req)}/definir-senha?token=${token}`;
  const { subject, html } = inviteEmail({ name: cleanName, link, orgName: org.name });
  const out = await sendMail({ to: mail, subject, html });

  if (!out.sent) console.log(`[convite] o e-mail não saiu; link para ${mascararEmail(mail)} (${rotulo}): ${link}`);
  // Sem provedor de e-mail configurado, devolvemos o link para a ADM repassar na mão.
  res.json({
    ok: true, emailSent: out.sent,
    precisaAprovacao: PAPEIS[role].precisaAprovacao,
    funcao: rotulo,
    link: mailConfigured() ? undefined : link,
  });
});

// Valida o token do e-mail e devolve de quem é o convite (para a página mostrar o nome).
/* O dono da conta nunca passa por aprovação: não há gestão acima dele. */
const ehTitular = (u) => !!db.prepare("SELECT 1 FROM orgs WHERE id = ? AND dono_user_id = ?").get(u.org_id, u.id);

r.get("/invite/:token", (req, res) => {
  const u = porConvite(req.params.token, "id,org_id,name,email,role,cargo,invite_expires,invite_tipo,status");
  if (!u) return res.status(404).json({ error: "Este link não vale mais. Peça um novo por e-mail." });
  const redefinicao = u.invite_tipo === "redefinicao";
  // Redefinição vale JUSTAMENTE para conta ativa — é quem esqueceu a senha.
  if (!redefinicao && u.status === "ativo")
    return res.status(409).json({ error: "Esse convite já foi usado. Faça login no CRM." });
  if (!u.invite_expires || u.invite_expires < Date.now())
    return res.status(410).json({ error: redefinicao
      ? "Este link de nova senha expirou. Peça outro à gestão."
      : "Link expirado. Faça o cadastro de novo para receber um link novo." });
  /* O fundador não passa por aprovação, e a página precisa saber disso para
     não prometer uma espera que não existe. */
  /* O TITULAR DA CONTA (`orgs.dono_user_id`) também é fundador, venha o
     convite de onde vier (10/12/2026: corretor autônomo, dono da própria
     conta, caía em "a gestão precisa aprovar seu acesso" — numa casa em que
     ele é a gestão). Quem é dono não espera aprovação de ninguém. */
  const fundador = u.invite_tipo === "fundador" || ehTitular(u);
  res.json({ name: u.name, email: u.email, funcao: rotuloDe(u), redefinicao, fundador,
    precisaAprovacao: redefinicao || fundador ? false : PAPEIS[u.role].precisaAprovacao });
});

// Define a senha e ativa a conta. Devolve o token de sessão já logado.
r.post("/set-password", (req, res) => {
  const { token, password } = req.body || {};
  if (!password || String(password).length < 6)
    return res.status(400).json({ error: "A senha precisa ter pelo menos 6 caracteres." });

  const u = porConvite(token);
  if (!u) return res.status(404).json({ error: "Este link não vale mais. Peça um novo por e-mail." });
  const redefinicao = u.invite_tipo === "redefinicao";
  if (!redefinicao && u.status === "ativo") return res.status(409).json({ error: "Esse convite já foi usado." });
  if (!u.invite_expires || u.invite_expires < Date.now())
    return res.status(410).json({ error: redefinicao
      ? "Este link de nova senha expirou. Peça outro à gestão." : "Link expirado. Faça o cadastro de novo." });

  /* Trocar a senha NÃO mexe no status nem no papel. Quem já era ativo entra
     direto; quem estava aguardando aprovação continua aguardando — senão a
     redefinição viraria um atalho para pular o aval da gestão. */
  if (redefinicao) {
    db.prepare(`UPDATE users SET pass_hash=?, invite_token=NULL, invite_hash=NULL, invite_expires=NULL,
         invite_tipo=NULL, sessoes_desde=?, senha_erros=0, senha_bloqueada_em=NULL WHERE id=?`)
      .run(bcrypt.hashSync(String(password), 10), Date.now(), u.id);
    senhaNasOutrasContas(u.id, { derrubar: true });
    const atual = db.prepare("SELECT * FROM users WHERE id = ?").get(u.id);
    if (atual.status !== "ativo")
      return res.json({ aguardandoAprovacao: true, funcao: rotuloDe(atual), user: publicUser(atual) });
    return res.json({ token: sign(atual), user: publicUser(atual), redefinicao: true });
  }

  /* Corretor entra direto. Atendente e gestor ficam aguardando o aval do gestor,
     porque esses papéis enxergam a operação inteira.

     O fundador é a exceção óbvia: ele é o gestor da imobiliária que ele mesmo
     acabou de criar, e não existe ninguém do outro lado para aprovar. Mandá-lo
     para a fila de aprovação seria trancar a porta com a chave dentro. */
  /* O TITULAR DA CONTA (`orgs.dono_user_id`) também é fundador, venha o
     convite de onde vier (10/12/2026: corretor autônomo, dono da própria
     conta, caía em "a gestão precisa aprovar seu acesso" — numa casa em que
     ele é a gestão). Quem é dono não espera aprovação de ninguém. */
  const fundador = u.invite_tipo === "fundador" || ehTitular(u);
  /* O SÓCIO DA PLATAFORMA também entra direto, e por um motivo parecido: a
     aprovação dele JÁ ACONTECEU, no momento em que outro sócio o convidou pelo
     hub. Sem esta linha ele cairia em `aguardando_aprovacao` dentro de uma
     imobiliária qualquer — e ficaria preso lá para sempre, porque `semMaster`
     mantém o master fora da lista de equipe, que é onde o gestor aprova. Um
     convite que não dá para aceitar nem para recusar. */
  const socio = !!u.master;
  const novoStatus = fundador || socio || !PAPEIS[u.role].precisaAprovacao ? "ativo" : "aguardando_aprovacao";
  db.prepare("UPDATE users SET pass_hash=?, status=?, invite_token=NULL, invite_hash=NULL, invite_expires=NULL WHERE id=?")
    .run(bcrypt.hashSync(String(password), 10), novoStatus, u.id);

  /* O TESTE GRÁTIS DO AUTÔNOMO COMEÇAVA AQUI — hoje só quando a conta NÃO
     exige cartão (`exige_cartao`, 22/09/2026).

     Pedido do Ali: o relógio só corre depois que a conta está efetivada. Criar
     a conta na segunda e mandar o link na quinta não pode custar três dias de
     teste a quem ainda não tinha entrado. Essa razão continua de pé para quem
     não passa pelo cartão — conta criada na mão pelo Ali (`POST
     /orgs/autonomos`), sem `exige_cartao`.

     Quem VEIO PELO SITE (`exige_cartao=1`) tem um passo a mais antes de haver
     teste para começar: sem cartão cadastrado não há nada rodando ainda. Para
     essa conta, `trial_ate` só é gravado quando o Asaas confirma o cartão
     anexado (`tentarConfirmarCartao`, assinatura.routes.js) — nunca aqui.
     Setar os dois de qualquer jeito não quebraria nada sozinho (a checagem de
     `exige_cartao` em `situacao()` roda ANTES do bloco de teste e bloquearia
     do mesmo jeito), mas deixaria `trial_ate` com uma data que não corresponde
     a quando o teste de verdade começou, e o campo perderia o sentido.

     Só o FUNDADOR dispara: quem entra depois é o atendente dele, e o teste da
     casa não recomeça porque chegou mais alguém. */
  if (fundador) {
    const casa = db.prepare("SELECT id, tipo, trial_ate, exige_cartao, correspondente, negocio FROM orgs WHERE id = ?").get(u.org_id);
    // Conta de outro ramo (22/12/2026): o teste começa ao criar a senha, sem cartão.
    if (casa && casa.negocio && !casa.correspondente && !casa.trial_ate && !casa.exige_cartao) {
      db.prepare("UPDATE orgs SET trial_ate = ? WHERE id = ?").run(Date.now() + TRIAL_DIAS_NEGOCIO * 86400000, casa.id);
      console.log(`[negocio] teste de ${TRIAL_DIAS_NEGOCIO} dias começou para ${u.name}`);
    } else
    // Correspondente Caixa Aqui (15/12/2026): 90 dias, empresa ou autônomo, sem cartão.
    if (casa && casa.correspondente && !casa.trial_ate && !casa.exige_cartao) {
      db.prepare("UPDATE orgs SET trial_ate = ? WHERE id = ?").run(Date.now() + TRIAL_DIAS_CCA * 86400000, casa.id);
      console.log(`[cca] teste de ${TRIAL_DIAS_CCA} dias começou para ${u.name}`);
    } else if (casa && casa.tipo === "autonomo" && !casa.trial_ate && !casa.exige_cartao) {
      const ate = Date.now() + TRIAL_DIAS * 86400000;
      db.prepare("UPDATE orgs SET trial_ate = ? WHERE id = ?").run(ate, casa.id);
      console.log(`[autonomo] teste de ${TRIAL_DIAS} dias começou para ${u.name}`);
    }
  }

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(u.id);
  if (novoStatus === "aguardando_aprovacao")
    return res.json({ aguardandoAprovacao: true, funcao: rotuloDe(u), user: publicUser(user) });
  /* Para o fundador, a resposta carrega o código da imobiliária e o link da
     equipe: é o momento em que ele precisa disso na mão, e é o que ele veio
     buscar aqui. */
  res.json({ token: sign(user), user: publicUser(user), org: orgDoUsuario(user),
    fundador, link_equipe: fundador ? linkDaEquipe(req, user) : undefined });
});

/* ===== O FREIO DA PORTA DE ENTRADA (02/09/2026) =====

   Esta rota não tinha nenhum. Com o e-mail de um corretor — que circula no
   grupo da equipe e está no rodapé de todo e-mail — dava para tentar senha
   atrás de senha, sem limite, sem rastro e sem ninguém perceber. Uma senha de
   seis dígitos cai em minutos assim.

   E havia um agravante que quase ninguém enxerga de primeira: o
   `bcrypt.compareSync` PARA o servidor enquanto calcula (uns 20 ms). Um laço
   de tentativas não estava só adivinhando a senha — estava derrubando o CRM da
   imobiliária inteira ao mesmo tempo. A mesma porta servia de martelo.

   DUAS CHAVES, como em `/esqueci-senha`, e cada uma barra um ataque diferente:
   por IP (uma máquina martelando uma conta) e por E-MAIL (muitas máquinas
   martelando a mesma conta). A do e-mail é deliberadamente mais CURTA e mais
   larga — 10 em 15 minutos —, senão ela vira a arma: bastaria errar a senha do
   colega vinte vezes para trancá-lo fora do trabalho a manhã inteira.

   O 429 DIZ QUANTOS SEGUNDOS FALTAM. "Tente mais tarde" faz a pessoa tentar
   de novo agora, e cada tentativa renova o bloqueio dela — o freio passaria a
   punir quem só errou a senha, que é a maioria absoluta de quem cai aqui. */
/* OS DOIS NÚMEROS SÃO MUITO DIFERENTES, E ISSO É UMA ESCOLHA.

   Por IP é o freio de trabalho: 20 em 15 minutos. Uma pessoa que esqueceu a
   senha tenta quatro ou cinco vezes; um laço tenta vinte em dois segundos.

   Por e-mail ele é MUITO mais largo (50 por hora) porque aqui existe um efeito
   colateral que o freio apertado cria: quem souber o e-mail de um corretor —
   e ele circula no grupo da equipe — poderia errar a senha dele dez vezes e
   TRANCÁ-LO FORA DO TRABALHO a manhã inteira, de propósito. O remédio viraria
   uma arma melhor que a doença.

   Então a divisão de trabalho é essa: o freio de IP para a força bruta comum,
   e o de e-mail só para o ataque distribuído (muitas máquinas contra uma conta
   só), onde 50 tentativas por hora é lento demais para servir de alguma coisa.
   Um usuário de verdade nunca chega perto disso; e ao acertar a senha, as duas
   contagens zeram. */
const TETO_LOGIN_IP = 20, JANELA_LOGIN = 15 * 60 * 1000;
const TETO_LOGIN_EMAIL = 50, JANELA_LOGIN_EMAIL = 60 * 60 * 1000;

const TETO_SENHA = 4;
const BLOQUEADA = "Esta conta foi bloqueada depois de 4 tentativas de senha erradas. Para desbloquear, clique em “Esqueci minha senha” e crie uma nova pelo link que chega no seu e-mail.";

r.post("/login", (req, res) => {
  const { email, password } = req.body || {};
  const chaveIp = "login-ip:" + ipDe(req);
  const chaveEmail = "login-em:" + norm(email);
  if (!podeTentar(chaveIp, TETO_LOGIN_IP, JANELA_LOGIN) ||
      !podeTentar(chaveEmail, TETO_LOGIN_EMAIL, JANELA_LOGIN_EMAIL)) {
    const s = Math.max(faltamSegundos(chaveIp), faltamSegundos(chaveEmail));
    return res.status(429).json({ error: `Muitas tentativas de entrada. Tente de novo em ${Math.ceil(s / 60)} minuto(s).` });
  }

  /* O mesmo e-mail pode ter uma linha em cada conta (11/11/2026). Entra pela
     ativa (a senha é a mesma em todas); `org_id` no corpo escolhe a conta. */
  const linhasDoEmail = db.prepare("SELECT * FROM users WHERE email = ? ORDER BY (status = 'ativo') DESC, created_at ASC").all(norm(email));
  const pedida = req.body?.org_id && linhasDoEmail.find(l => l.org_id === req.body.org_id && l.status === "ativo");
  const user = pedida || linhasDoEmail[0];
  if (!user) return res.status(401).json({ error: "E-mail ou senha incorretos." });
  // Convite ainda não confirmado: sem senha definida, a mensagem precisa apontar o caminho certo.
  if (user.status === "pendente" || !user.pass_hash)
    return res.status(403).json({ error: "Sua conta ainda não foi confirmada. Abra o link que enviamos no seu e-mail e crie sua senha." });
  /* 4 SENHAS ERRADAS SEGUIDAS TRAVAM A CONTA (14/10/2026, pedido do Ali).
     Travada, nem a senha certa entra: só a nova senha pelo e-mail ("Esqueci
     minha senha") destrava — quem tem a caixa de entrada é o dono da conta.
     O link de "Nova senha" que a gestão gera também é uma redefinição e
     destrava junto. Acertar antes da quarta zera a contagem. */
  /* A conta de demonstração fica de fora: o login dela é público (vai em
     reunião e em print), e bastaria errar 4 vezes para derrubá-la antes de uma
     reunião comercial. Ela não tem dado de cliente nenhum. */
  const demo = !!db.prepare("SELECT demo FROM orgs WHERE id = ?").get(user.org_id)?.demo;
  if (user.senha_bloqueada_em && !demo)
    return res.status(423).json({ bloqueada: true, error: BLOQUEADA });
  if (!bcrypt.compareSync(password || "", user.pass_hash)) {
    if (demo) return res.status(401).json({ error: "E-mail ou senha incorretos." });
    const erros = (user.senha_erros || 0) + 1;
    if (erros >= TETO_SENHA) {
      // A senha é uma só para as contas da pessoa: bloqueia todas juntas.
      db.prepare("UPDATE users SET senha_erros = ?, senha_bloqueada_em = ? WHERE id = ? OR (email = ? AND COALESCE(master,0) = 0 AND ? = 0)")
        .run(erros, Date.now(), user.id, user.email, user.master ? 1 : 0);
      console.log(`[login] conta ${mascararEmail(user.email)} bloqueada após ${TETO_SENHA} senhas erradas`);
      return res.status(423).json({ bloqueada: true, error: BLOQUEADA });
    }
    db.prepare("UPDATE users SET senha_erros = ? WHERE id = ? OR (email = ? AND COALESCE(master,0) = 0 AND ? = 0)")
      .run(erros, user.id, user.email, user.master ? 1 : 0);
    const sobra = TETO_SENHA - erros;
    return res.status(401).json({ error: `E-mail ou senha incorretos. ${sobra === 1 ? "Mais 1 tentativa errada" : `Mais ${sobra} tentativas erradas`} e a conta é bloqueada.` });
  }
  if (user.senha_erros) db.prepare("UPDATE users SET senha_erros = 0 WHERE id = ?").run(user.id);
  // Só entra quem está ativo. Qualquer outro estado tem sua própria explicação.
  if (user.status !== "ativo") {
    const motivos = {
      aguardando_aprovacao: `Seu cadastro como ${rotuloDe(user)} está aguardando a aprovação da gestão. Você será avisado assim que for liberado.`,
      recusado: "Seu acesso não foi liberado. Fale com a gestão da sua imobiliária.",
      removido: "Seu acesso foi encerrado. Fale com a gestão da sua imobiliária.",
    };
    return res.status(403).json({ error: motivos[user.status] || "Sua conta não está ativa. Fale com a gestão da sua imobiliária." });
  }
  /* Acertou: a contagem zera. Sem isto, quem erra quatro vezes, acerta na
     quinta e volta do almoço encontra a conta bloqueada por um erro que já
     tinha sido resolvido — o freio atrapalharia justamente quem ele protege. */
  zerarTentativas(chaveIp, chaveEmail);
  res.json({ token: sign(user), user: publicUser(user), org: orgDoUsuario(user), contas: contasDaPessoa(user) });
});

r.get("/me", authRequired, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "Não encontrado" });
  /* A imobiliária vem do TOKEN, não do cadastro da pessoa. Para quase todo
     mundo dá no mesmo; para o master é a diferença entre "a casa dele" e "a
     casa em que ele está trabalhando agora", escolhida no hub de contas. */
  // Mesma montagem do login (orgDoUsuario) — era uma cópia à parte, e o campo
  // novo que entrasse só lá sumia aqui até o próximo login.
  // Master com a entrada na conta vencida: volta ao hub (org nula).
  /* Devolve também um crachá da casa DELE: o antigo ainda aponta para a conta
     do cliente, e cada tela que o usasse levaria 403 — o app ficaria
     recarregando em volta disso. */
  if (req.user.acessoVencido) return res.json({ user: publicUser(user), org: null, acesso_vencido: true, token: sign(user) });
  res.json({ user: publicUser(user), org: orgDoUsuario({ id: req.user.id, org_id: req.user.org_id }), contas: contasDaPessoa(user) });
});

/* TROCAR DE CONTA (11/11/2026): a mesma pessoa, já logada, passa para a linha
   dela em outra conta — sem senha de novo, porque é a mesma pessoa e a linha
   de lá foi aprovada pela gestão de lá. Só para conta ATIVA desta pessoa. */
r.post("/trocar-conta", authRequired, (req, res) => {
  const eu = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!eu) return res.status(404).json({ error: "Conta não encontrada" });
  if (eu.master) return res.status(403).json({ error: "O master troca de conta pelo hub." });
  const alvo = db.prepare("SELECT * FROM users WHERE email = ? AND org_id = ? AND status = 'ativo' AND COALESCE(master,0) = 0")
    .get(eu.email, String(req.body?.org_id || ""));
  if (!alvo) return res.status(404).json({ error: "Você não tem acesso liberado a essa conta." });
  if (alvo.senha_bloqueada_em) return res.status(423).json({ bloqueada: true, error: BLOQUEADA });
  res.json({ token: sign(alvo), user: publicUser(alvo), org: orgDoUsuario(alvo), contas: contasDaPessoa(alvo) });
});

// ── Minha conta ───────────────────────────────────────────────────────────────
// Cada pessoa cuida dos próprios dados. Nada aqui depende de papel: corretor,
// atendente e gestor têm exatamente as mesmas opções.

r.patch("/me", authRequired, (req, res) => {
  const { name, email, phone } = req.body || {};
  const eu = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!eu) return res.status(404).json({ error: "Conta não encontrada" });

  const nome = String(name ?? eu.name).trim();
  if (nome.length < 2) return res.status(400).json({ error: "Informe seu nome completo." });

  const mail = norm(email ?? eu.email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return res.status(400).json({ error: "E-mail inválido." });
  if (mail !== eu.email && db.prepare("SELECT 1 FROM users WHERE email = ? AND id <> ?").get(mail, eu.id))
    return res.status(409).json({ error: "Já existe outra conta com esse e-mail." });

  /* O telefone segue a regra do cadastro (país escolhido, padrão Brasil). Só é
     conferido quando MUDA: quem só trocou o nome não pode ser barrado por um
     número antigo gravado antes desta conferência existir. */
  let fone = eu.phone;
  if (phone !== undefined) {
    const bruto = String(phone).trim();
    const mesmo = (x) => String(x || "").replace(/\D/g, "") === String(eu.phone || "").replace(/\D/g, "");
    if (!bruto) fone = "";
    else if (!mesmo(bruto) && !mesmo(normalizePhone(bruto, { pais: req.body?.pais || "BR" }))) {
      const tel = telefoneDeCadastro(bruto, req.body?.pais);
      if (tel.erro) return res.status(400).json({ error: tel.erro });
      fone = tel.phone;
    }
  }

  // A mesma pessoa nas outras contas (mesmo e-mail) muda junto: senão o
  // e-mail novo separaria as linhas e ela perderia a troca de conta.
  if (eu.master) db.prepare("UPDATE users SET name=?, email=?, phone=? WHERE id=?").run(nome, mail, fone, eu.id);
  else db.prepare("UPDATE users SET name=?, email=?, phone=? WHERE email=? AND COALESCE(master,0)=0").run(nome, mail, fone, eu.email);
  const atualizado = db.prepare("SELECT * FROM users WHERE id = ?").get(eu.id);
  // O nome viaja dentro do token e é ele que assina as mensagens no WhatsApp —
  // então trocar o nome exige um token novo, senão as mensagens sairiam com o antigo.
  res.json({ token: sign(atualizado, { orgId: req.user.org_id }), user: publicUser(atualizado) });
});

/* Recolher ou abrir a barra lateral. `POST /auth/me/barra`

   Rota própria em vez de entrar no PATCH /me: aquele valida nome, e-mail e
   telefone e devolve um TOKEN NOVO, porque o nome viaja dentro dele e assina
   as mensagens no WhatsApp. Recolher uma barra não pode passar por nada
   disso — seria um clique de layout capaz de derrubar a sessão de quem
   estivesse com o cadastro pela metade. */
r.post("/me/barra", authRequired, (req, res) => {
  const recolhida = req.body?.recolhida ? 1 : 0;
  db.prepare("UPDATE users SET barra_recolhida=? WHERE id=?").run(recolhida, req.user.id);
  res.json({ barra_recolhida: !!recolhida });
});

/* Os indicadores que a pessoa escolheu ver no Painel (13/11/2026, CETRO 06.2).
   Guarda só CHAVES de uma lista fechada; o que não está nela é descartado. */
export const KPIS_PAINEL = ["vgv", "vgc", "ticket_medio", "vendas", "lead_em_venda_pct", "leads",
  "qualificados", "visitas", "agendamentos", "ligacoes", "faladas", "propostas"];
const kpisDoPainel = (v) => Array.isArray(v) ? [...new Set(v.filter(k => KPIS_PAINEL.includes(k)))] : null;
r.post("/me/painel", authRequired, (req, res) => {
  const lista = kpisDoPainel(req.body?.kpis);
  const valor = lista && lista.length ? JSON.stringify(lista) : null;
  db.prepare("UPDATE users SET painel_kpis=? WHERE id=?").run(valor, req.user.id);
  res.json({ painel_kpis: valor ? lista : null });
});

/* A ordem do menu da própria pessoa. `POST /auth/me/menu`

   Preferência de tela, como a barra recolhida, e pelo mesmo motivo numa rota
   própria. Guarda só CHAVES de tela (nunca nomes): o rótulo de cada item
   continua vindo do código, então não há como renomear uma função por aqui.
   Chave que não existe no menu dela é ignorada na tela. Lista vazia volta à
   ordem padrão. */
const CHAVE_DE_TELA = /^[a-z][a-z0-9_:-]{0,39}$/;
export function ordemDoMenu(valor) {
  if (!Array.isArray(valor)) return null;
  const vistas = [];
  for (const v of valor.slice(0, 40)) {
    const k = String(v || "").trim();
    if (CHAVE_DE_TELA.test(k) && !vistas.includes(k)) vistas.push(k);
  }
  return vistas.length ? vistas : null;
}
r.post("/me/menu", authRequired, (req, res) => {
  if (req.body?.ordem !== undefined && !Array.isArray(req.body.ordem))
    return res.status(400).json({ error: "Mande a ordem como uma lista de telas." });
  const ordem = ordemDoMenu(req.body?.ordem);
  db.prepare("UPDATE users SET menu_ordem=? WHERE id=?").run(ordem ? JSON.stringify(ordem) : null, req.user.id);
  res.json({ menu_ordem: ordem });
});

/* O CÓDIGO DE ACESSO DA CONTA (14/10/2026) — ver services/acesso-master.js.
   Só a gestão da própria conta vê o código; o master nunca, nem de dentro da
   conta (senão quem entrou uma vez leria o código seguinte e voltaria sem
   pedir). Junto, a lista das entradas do CETRO e o botão de encerrar. */
const soGestaoDaConta = (req, res, next) =>
  req.user.master ? res.status(403).json({ error: "O código de acesso é da gestão da conta." }) : next();

r.get("/conta/acesso", authRequired, roles("adm"), soGestaoDaConta, (req, res) => {
  const org = db.prepare("SELECT id, tipo, demo, parceira, acesso_livre, acesso_livre_em, implantacao_ate FROM orgs WHERE id = ?").get(req.user.org_id);
  res.json({ pede_codigo: contaPedeCodigo(org), ...(codigoAtual(req.user.org_id) || {}),
    horas: ACESSO_HORAS, acessos: acessosDaConta(req.user.org_id), agora: Date.now(),
    /* A exceção ligada pelo CETRO fica à vista de quem é dono dos dados. */
    livre: acessoLivre(org) ? { desde: org.acesso_livre_em || null, horas: ACESSO_LIVRE_HORAS, usado_hoje_ms: usadoHoje(org.id) } : null,
    implantacao_ate: implantacaoAtiva(org) ? org.implantacao_ate : null });
});
/* A gestão desliga a entrada sem código que o CETRO ligou: a partir daí o
   código volta a ser pedido. Junto, encerra a entrada que estiver aberta. */
r.post("/conta/acesso/livre/desligar", authRequired, roles("adm"), soGestaoDaConta, (req, res) => {
  db.prepare(`UPDATE orgs SET acesso_livre = 0, acesso_livre_em = NULL, acesso_livre_por = NULL,
    implantacao_ate = NULL, implantacao_por = NULL WHERE id = ?`).run(req.user.org_id);
  const n = encerrarAcessos(req.user.org_id);
  console.log(`[acesso] ${req.user.name} voltou a exigir o código na conta ${req.user.org_id} (${n} entrada(s) encerrada(s))`);
  res.json({ ok: true, livre: null, implantacao_ate: null, acessos: acessosDaConta(req.user.org_id) });
});
r.post("/conta/acesso/encerrar", authRequired, roles("adm"), soGestaoDaConta, (req, res) => {
  const n = encerrarAcessos(req.user.org_id);
  if (n) console.log(`[acesso] ${req.user.name} encerrou ${n} acesso(s) do CETRO à conta ${req.user.org_id}`);
  res.json({ ok: true, encerrados: n, acessos: acessosDaConta(req.user.org_id) });
});

r.post("/me/senha", authRequired, (req, res) => {
  const { atual, nova } = req.body || {};
  const eu = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!eu) return res.status(404).json({ error: "Conta não encontrada" });
  if (!bcrypt.compareSync(String(atual || ""), eu.pass_hash))
    return res.status(403).json({ error: "A senha atual não confere." });
  if (!nova || String(nova).length < 6)
    return res.status(400).json({ error: "A nova senha precisa ter pelo menos 6 caracteres." });
  if (bcrypt.compareSync(String(nova), eu.pass_hash))
    return res.status(400).json({ error: "A nova senha é igual à atual." });

  /* TROCAR A SENHA DERRUBA OS OUTROS APARELHOS. (02/09/2026)

     Antes não derrubava nada: o crachá dura 30 dias e continuava valendo com a
     senha antiga. Ou seja, quem troca a senha porque desconfia que alguém a
     descobriu continuava com o intruso lá dentro — e o gesto universal de "me
     tira daqui" não fazia absolutamente nada contra ele.

     E o token DESTA sessão é reemitido na resposta: quem trocou a senha não
     pode ser deslogado pelo próprio ato de trocá-la. */
  const trocar = db.transaction(() => {
    db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(bcrypt.hashSync(String(nova), 10), eu.id);
    encerrarSessoes(eu.id);
    senhaNasOutrasContas(eu.id, { derrubar: true });
  });
  trocar();
  const atualizado = db.prepare("SELECT * FROM users WHERE id = ?").get(eu.id);
  res.json({ ok: true, token: sign(atualizado, { orgId: req.user.org_id }),
    aviso: "Sua senha foi alterada. Os outros aparelhos onde você estava conectado precisam entrar de novo." });
});

r.post("/me/foto", authRequired, async (req, res) => {
  const { mime, base64 } = req.body || {};
  if (!mime || !base64) return res.status(400).json({ error: "Escolha uma imagem." });
  if (ehVideo(mime) || !tipoPermitido(mime))
    return res.status(400).json({ error: "Use uma imagem JPG, PNG ou WEBP." });

  const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ""), "base64");
  if (buffer.length > 4 * 1024 * 1024)
    return res.status(413).json({ error: "Imagem muito grande. O limite é 4 MB." });

  const eu = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  try {
    const { url, chave } = await salvar({ buffer, mime, prefixo: `perfil/${eu.id}` });
    if (eu.avatar_key) apagar(eu.avatar_key); // não acumula foto antiga
    db.prepare("UPDATE users SET avatar_url=?, avatar_key=? WHERE id=?").run(url, chave, eu.id);
    res.json({ ok: true, avatar_url: url });
  } catch (e) {
    console.error("[perfil] falha ao salvar foto:", e.message);
    res.status(500).json({ error: "Não consegui guardar a foto. Tente de novo." });
  }
});

r.delete("/me/foto", authRequired, (req, res) => {
  const eu = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (eu.avatar_key) apagar(eu.avatar_key);
  db.prepare("UPDATE users SET avatar_url=NULL, avatar_key=NULL WHERE id=?").run(eu.id);
  res.json({ ok: true });
});

// Quem já se cadastrou. Gestor e atendente acompanham as confirmações e aprovações.
// Traz também quantos leads a pessoa tem em aberto — é o que a gestão precisa saber
// antes de remover alguém: esses leads têm que ir para algum lugar.
/* A Catraca liberada na aba Permissões mostra a disponibilidade das pessoas:
   a lista vem junto (a tabela também a libera com "Equipe → Pessoas"). */
const comCatraca = (req, res, next) => { if (tabelaLibera(req.user, "catracas.config", "consultar")) req.liberadoPorFerramenta = true; next(); };
r.get("/users", authRequired, comCatraca, roles("adm", "sdr"), (req, res) => {
  // A tela mostra quem está disponível — precisa refletir o corte das 18:00
  // mesmo que ninguém tenha aberto a catraca desde ontem.
  try { aplicarCorte(req.user.org_id); } catch (e) {}
  const rows = db.prepare(`
    SELECT u.id,u.name,u.email,u.phone,u.role,u.cargo,u.status,u.available,u.na_catraca,u.created_at,u.avatar_url,u.permissoes,
      (SELECT COUNT(*) FROM leads l WHERE l.assigned_to = u.id
        AND l.stage NOT IN ('Venda','Perdido')) AS leads_abertos
    FROM users u WHERE u.org_id = ?${semMaster("u")} ORDER BY u.created_at DESC`).all(req.user.org_id);
  res.json(pessoasNoAlcance(req.user, rows).map(u => ({ ...u, available: !!u.available, funcao: rotuloDe(u),
    na_catraca: !!u.na_catraca, permissoes: u.role === "corretor" ? permissoesDe(u.id) : [] })));
});

/* PERMISSÕES INDIVIDUAIS (31/10/2026). Só o GESTOR dá ou tira, e só a um
   corretor desta conta: são acréscimos ao papel (auth.js → PERMISSOES). A
   lista que chega é peneirada pela lista fechada — chave inventada some. */
r.get("/permissoes", authRequired, roles("adm"), (_req, res) =>
  res.json({ permissoes: Object.entries(PERMISSOES).map(([chave, nome]) => ({ chave, nome })) }));
r.patch("/users/:id/permissoes", authRequired, roles("adm"), (req, res) => {
  const u = db.prepare("SELECT id, role, status, name FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Pessoa não encontrada nesta imobiliária." });
  if (u.role !== "corretor") return res.status(400).json({ error: "As permissões individuais são para corretores. Gestão e atendente já têm o que o papel dá." });
  // O gerente só mexe em quem é da gerência dele (08/12/2026).
  const a = alcanceDe(req.user);
  if (a.gerente && !a.ids.has(u.id)) return res.status(403).json({ error: "Esta pessoa não é da sua gerência." });
  const pedidas = Array.isArray(req.body?.permissoes) ? req.body.permissoes : [];
  const lista = [...new Set(pedidas.map(String).filter(k => PERMISSOES[k]))];
  db.prepare("UPDATE users SET permissoes = ? WHERE id = ?").run(lista.length ? JSON.stringify(lista) : null, u.id);
  console.log(`[permissoes] ${req.user.name} definiu ${lista.length} permissão(ões) para ${u.name}`);
  res.json({ ok: true, permissoes: lista });
});

// Só o gestor mexe em outro gestor — senão um atendente poderia desligar a
// própria chefia ou se promover aprovando um gestor cúmplice.
function podeMexer(autor, alvo) {
  if (alvo.role === "adm" && autor.role !== "adm") return "Só um gestor pode alterar outro gestor.";
  if (alvo.id === autor.id) return "Você não pode alterar a própria conta por aqui.";
  if (ehUsuarioDiretor(alvo) && !ehDiretoria(autor)) return "Só a diretoria pode alterar um diretor.";
  return null;
}

// Aprovação de atendente/gestor. Só quem já supervisiona pode liberar outro
// supervisor — o corretor nunca passa por aqui, ele entra direto pelo link.
// Aprovar serve também para reativar quem foi recusado ou removido.
r.post("/users/:id/aprovar", authRequired, roles("adm", "sdr"), (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  const impedimento = podeMexer(req.user, u);
  if (impedimento) return res.status(403).json({ error: impedimento });
  if (u.status === "ativo") return res.status(409).json({ error: "Esse cadastro já está ativo." });
  if (u.status === "pendente") return res.status(409).json({ error: "Essa pessoa ainda não confirmou o e-mail e criou a senha." });
  db.prepare("UPDATE users SET status = 'ativo' WHERE id = ?").run(u.id);
  res.json({ ok: true, nome: u.name, funcao: rotuloDe(u) });
});

/* Link de nova senha, gerado pela gestão.

   Existe porque o e-mail ainda não está ligado e alguém sempre esquece a
   senha. O gestor gera o link e manda no WhatsApp; a pessoa abre a MESMA
   página de sempre e escolhe a senha nova.

   Só o gestor: com este link se entra na conta de outra pessoa, então não é
   coisa para a atendente nem para o corretor emitirem.

   Vale 24 horas, e não 7 dias como o convite. Convite fica parado esperando
   alguém se cadastrar; este aqui é para usar agora, e link de acesso que
   sobra numa conversa de WhatsApp por uma semana é risco à toa.

   Gerar um link novo INVALIDA o anterior — é o mesmo campo. Isso é proposital:
   se o gestor gerou dois por engano, só o último funciona. */
const REDEFINICAO_HORAS = 24;

/* ===== "ESQUECI MINHA SENHA" ===== (02/09/2026, pedido do Ali)

   Até aqui a única forma de recuperar senha era pedir ao gestor, que gerava um
   link em Equipe → Nova senha e repassava no WhatsApp. Isso funcionava porque
   não havia e-mail configurado. Com o Resend ligado, manter o caminho manual
   seria continuar dependendo de alguém estar acordado — e a pessoa que mais
   precisa disso é justamente quem tenta entrar às 22h de um domingo.

   ===== A RESPOSTA É SEMPRE A MESMA =====

   Existindo ou não a conta, esta rota responde 200 com a mesma frase. É a
   trava principal, e ela não é decoração: qualquer diferença — mensagem,
   código HTTP, até o tempo de resposta — transforma a rota num CONSULTOR DE
   E-MAILS. Quem quisesse saber quais dos seus clientes usam o CETRO bastaria
   ir testando endereços aqui até a resposta mudar.

   Pelo mesmo motivo, conta removida, recusada ou que nunca definiu senha
   também recebe a mesma resposta — e nenhum e-mail.

   ===== O FREIO É DUPLO =====

   Por IP (impede a varredura) e por E-MAIL (impede usar o CETRO para encher a
   caixa de alguém: sem ele, um laço manda mil e-mails para o mesmo endereço em
   nome da nossa marca, e quem paga a conta do domínio queimado somos nós).
   Em memória de propósito, igual ao freio de `/publico/comecar`: some no
   reinício, e o objetivo é impedir a enxurrada, não guardar cadastro de
   infrator. */
const JANELA_SENHA = 60 * 60 * 1000;
const TETO_IP = 10;      // uma pessoa tentando de verdade não chega perto
const TETO_EMAIL = 3;    // três links por hora para o mesmo endereço já é muito
const pedidosDeSenha = new Map();

function podePedirSenha(chave, teto) {
  const agora = Date.now();
  const lista = (pedidosDeSenha.get(chave) || []).filter(t => agora - t < JANELA_SENHA);
  if (lista.length >= teto) { pedidosDeSenha.set(chave, lista); return false; }
  lista.push(agora);
  pedidosDeSenha.set(chave, lista);
  if (pedidosDeSenha.size > 5000)
    for (const [k, ts] of pedidosDeSenha)
      if (!ts.some(t => agora - t < JANELA_SENHA)) pedidosDeSenha.delete(k);
  return true;
}

r.post("/esqueci-senha", async (req, res) => {
  const email = norm(req.body?.email);
  const ip = ipDe(req);

  /* A MESMA FRASE PARA TUDO — inclusive para o freio. Dizer "muitas
     tentativas para este e-mail" já contaria que o e-mail existe. */
  const resposta = { ok: true, mensagem:
    "Se existir uma conta com esse e-mail, o link para criar uma senha nova acabou de ser enviado. Confira a caixa de entrada e o spam." };

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return res.status(400).json({ error: "Confira o e-mail: parece que falta alguma coisa." });

  if (!podePedirSenha("ip:" + ip, TETO_IP) || !podePedirSenha("em:" + email, TETO_EMAIL))
    return res.json(resposta);

  const u = db.prepare("SELECT * FROM users WHERE email = ? ORDER BY (status = 'ativo') DESC, (pass_hash <> '') DESC, created_at ASC").get(email);
  /* Sem senha definida a pessoa nunca ativou a conta: o caminho dela é o
     convite, não a redefinição. Responder igual mantém a rota calada sobre em
     que estado a conta está — e o convite original continua valendo. */
  /* QUEM NUNCA DEFINIU SENHA RECEBE O CONVITE DE NOVO (10/12/2026). O
     convite antigo deixa de valer quando outro é gerado (cadastro refeito,
     conta criada de novo pelo hub), e a pessoa ficava sem caminho sozinha —
     a tela de senha dizia "Link inválido" sem saída. Mesmo freio e mesma
     resposta; o e-mail só vai para o dono do endereço. Mantém o tipo do
     convite (o fundador continua fundador; quem precisa de aprovação continua
     precisando). */
  if (u && u.status === "pendente" && !u.pass_hash) {
    const token = newToken();
    /* Um "Nova senha" gerado antes da correção deixou o tipo como
       redefinição: volta a ser convite, senão a pessoa nunca ativa. */
    const tipo = u.invite_tipo && u.invite_tipo !== "redefinicao" ? u.invite_tipo : "convite";
    db.prepare("UPDATE users SET invite_token=NULL, invite_hash=?, invite_expires=?, invite_tipo=? WHERE id=?")
      .run(resumoDeConvite(token), Date.now() + 7 * 86400000, tipo, u.id);
    const link = `${siteUrl(req)}/definir-senha?token=${token}`;
    const org = db.prepare("SELECT name FROM orgs WHERE id = ?").get(u.org_id);
    let saiu = false;
    if (mailConfigured()) {
      try {
        const { subject, html } = inviteEmail({ name: u.name, link, orgName: org ? org.name : "sua imobiliária" });
        const out = await sendMail({ to: u.email, subject, html });
        saiu = !!out.sent;
        if (!out.sent) console.error(`[senha] o convite para ${mascararEmail(u.email)} NÃO saiu: ${out.reason}`);
      } catch (e) { console.error("[senha] não consegui reenviar o convite:", e.message); }
    }
    if (saiu) console.log(`[senha] convite reenviado por e-mail para ${mascararEmail(u.email)}`);
    else console.log(`[senha] o e-mail NÃO saiu; convite para ${mascararEmail(u.email)}: ${link}`);
    return res.json(resposta);
  }
  if (!u || u.status !== "ativo" || !u.pass_hash) {
    console.log(`[senha] pedido de redefinição para ${mascararEmail(email)} — sem conta ativa, nada enviado`);
    return res.json(resposta);
  }

  const token = newToken();
  const expires = Date.now() + REDEFINICAO_HORAS * 3600000;
  db.prepare("UPDATE users SET invite_hash=?, invite_expires=?, invite_tipo='redefinicao' WHERE id=?")
    .run(resumoDeConvite(token), expires, u.id);

  const link = `${siteUrl(req)}/definir-senha?token=${token}`;
  let saiu = false;
  if (mailConfigured()) {
    try {
      const { subject, html } = senhaEmail({ name: u.name, link, horas: REDEFINICAO_HORAS });
      const out = await sendMail({ to: u.email, subject, html });
      saiu = !!out.sent;
      /* A resposta ao visitante continua a mesma sempre — mas o LOG tem que
         gritar. Sem isto, "o e-mail não chegou" e "o provedor recusou" ficam
         indistinguíveis, e o motivo só existiria dentro do sendMail. O que
         voltou do provedor também fica em /integracoes. */
      if (!out.sent) console.error(`[senha] o e-mail para ${u.email} NÃO saiu: ${out.reason}`);
    } catch (e) { console.error("[senha] não consegui enviar o e-mail:", e.message); }
  } else {
    console.warn("[senha] RESEND_API_KEY/MAIL_FROM não configurados — nenhum e-mail foi enviado.");
  }
  /* O link vai para o LOG e nunca para a resposta. Devolvê-lo aqui entregaria
     a chave da conta a quem só digitou o endereço de e-mail de outra pessoa —
     é exatamente o contrário do que esta rota existe para fazer. Na rota do
     gestor ele volta porque lá quem pede já está logado e é o dono da casa. */
  /* O LINK INTEIRO SÓ VAI PARA O LOG SE O E-MAIL NÃO SAIU. (02/09/2026)

     Ele estava sendo escrito SEMPRE, em texto puro. O log do Railway não é
     privado — fica retido, quem tem o painel lê tudo, e um dia alguém liga um
     coletor de terceiros. Era uma lista de links prontos para trocar a senha
     de contas ativas, num lugar onde ninguém pensaria em procurar.

     Mas apagá-lo de vez tiraria o modo de emergência documentado: sem provedor
     de e-mail, o log é o único caminho para a pessoa receber o link. Então a
     régua passa a ser a mesma do convite e do cadastro da imobiliária: SAIU o
     e-mail, o log só registra que saiu; NÃO saiu, o link aparece — porque aí
     ele é a única forma de a pessoa voltar a entrar. */
  if (saiu) console.log(`[senha] link de redefinição enviado por e-mail para ${mascararEmail(u.email)} — ${semSegredo(link)}`);
  else console.log(`[senha] o e-mail NÃO saiu; link de redefinição para ${mascararEmail(u.email)}: ${link}`);
  res.json(resposta);
});

r.post("/users/:id/redefinir-senha", authRequired, roles("adm"), async (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  if (u.id === req.user.id)
    return res.status(400).json({ error: "Para trocar a sua própria senha, use Minha conta." });
  if (ehUsuarioDiretor(u) && !ehDiretoria(req.user))
    return res.status(403).json({ error: "Só a diretoria pode alterar um diretor." });
  if (u.status === "removido" || u.status === "recusado")
    return res.status(409).json({ error: "Essa pessoa não está mais na equipe. Aprove o cadastro antes." });

  /* QUEM NUNCA DEFINIU SENHA RECEBE O CONVITE, NÃO UMA REDEFINIÇÃO
     (16/12/2026, a Janaína da Chiabai). A redefinição não mexe no status:
     criada a senha por ela, a pessoa continuava "pendente" e não entrava —
     e o "Esqueci minha senha" deixava de reenviar o convite. Mantém o tipo do
     convite que ela tinha (quem precisa de aprovação continua precisando). */
  const nuncaAtivou = u.status === "pendente" && !u.pass_hash;
  const tipo = nuncaAtivou ? (u.invite_tipo && u.invite_tipo !== "redefinicao" ? u.invite_tipo : "convite") : "redefinicao";
  const token = newToken();
  const expires = Date.now() + (nuncaAtivou ? 7 * 86400000 : REDEFINICAO_HORAS * 3600000);
  db.prepare("UPDATE users SET invite_token=NULL, invite_hash=?, invite_expires=?, invite_tipo=? WHERE id=?")
    .run(resumoDeConvite(token), expires, tipo, u.id);

  const link = `${siteUrl(req)}/definir-senha?token=${token}`;
  /* Manda por e-mail SE estiver configurado, e devolve o link de qualquer
     jeito. Quando o Resend entrar, isto passa a funcionar sozinho sem trocar
     uma linha; enquanto não entra, a gestão repassa na mão. */
  let enviado = false;
  if (mailConfigured()) {
    try {
      const org = db.prepare("SELECT name FROM orgs WHERE id = ?").get(u.org_id);
      const { subject, html } = inviteEmail({ name: u.name, link, orgName: org ? org.name : "sua imobiliária" });
      const out = await sendMail({ to: u.email, subject: nuncaAtivou ? subject : subject.replace(/convite/i, "nova senha"), html });
      enviado = !!out.sent;
      if (!out.sent) console.error(`[senha] o e-mail para ${mascararEmail(u.email)} NÃO saiu: ${out.reason}`);
    } catch (e) { console.error("[senha] não consegui enviar o e-mail:", e.message); }
  }
  console.log(`[senha] link de nova senha gerado para ${mascararEmail(u.email)} — ${semSegredo(link)}`);
  res.json({ ok: true, nome: u.name, email: u.email, link, email_enviado: enviado, horas: nuncaAtivou ? 7 * 24 : REDEFINICAO_HORAS });
});

r.post("/users/:id/recusar", authRequired, roles("adm", "sdr"), (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  const impedimento = podeMexer(req.user, u);
  if (impedimento) return res.status(403).json({ error: impedimento });
  db.prepare("UPDATE users SET status = 'recusado', available = 0 WHERE id = ?").run(u.id);
  encerrarSessoes(u.id);   // quem definiu a senha ja recebeu um cracha; ele morre aqui
  res.json({ ok: true, nome: u.name });
});

// Troca a função de um cadastro (ex.: promover a corretora a atendente).
// Um atendente não pode criar nem alterar gestor — seria escalar o próprio poder.
r.post("/users/:id/funcao", authRequired, roles("adm", "sdr"), (req, res) => {
  const pedido = papelDoFormulario(req.body && req.body.funcao);
  if (!pedido) return res.status(400).json({ error: "Função inválida. Use corretor, atendente, gestor ou diretor." });
  const novo = papelNaConta(db.prepare("SELECT id, correspondente, tipo FROM orgs WHERE id = ?").get(req.user.org_id), pedido);
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  const impedimento = podeMexer(req.user, u);
  if (impedimento) return res.status(403).json({ error: impedimento });
  if (novo === "adm" && req.user.role !== "adm")
    return res.status(403).json({ error: "Só um gestor pode promover alguém a gestor." });
  const cargo = novo === "adm" ? cargoDoFormulario(req.body.funcao) : null;
  if (cargo === "diretor" && !ehDiretoria(req.user))
    return res.status(403).json({ error: "Só a diretoria pode promover alguém a diretor." });
  if (u.role === novo && (u.cargo || null) === cargo) return res.json({ ok: true, funcao: rotuloDe(u), sem_mudanca: true });

  // Gestor não entra na catraca; ao virar gestor, sai da fila de distribuição.
  db.prepare("UPDATE users SET role = ?, cargo = ?, available = CASE WHEN ? = 'adm' THEN 0 ELSE available END WHERE id = ?")
    .run(novo, cargo, novo, u.id);
  /* Rebaixar tem que valer AGORA. `authRequired` ja rele o papel do banco a
     cada chamada, entao o poder cai no mesmo instante; encerrar a sessao junto
     evita o resto — a tela dela continuaria montada com os botoes do papel
     antigo ate ela recarregar, oferecendo acoes que o servidor vai recusar. */
  encerrarSessoes(u.id);
  res.json({ ok: true, nome: u.name, funcao: rotuloDe({ role: novo, cargo }) });
});

// Apagar de vez. Só depois de removido — é uma porta de duas etapas de propósito.
// O histórico de conversa sobrevive: as mensagens guardam o nome de quem enviou
// (from_name), então quem lê a conversa antiga continua entendendo quem falou.
r.delete("/users/:id", authRequired, roles("adm"), (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  if (u.id === req.user.id) return res.status(400).json({ error: "Você não pode apagar a própria conta." });
  if (ehUsuarioDiretor(u) && !ehDiretoria(req.user))
    return res.status(403).json({ error: "Só a diretoria pode alterar um diretor." });
  /* CONVITE QUE NUNCA VIROU CONTA some direto.

     A regra "remova da equipe primeiro" existe para proteger o histórico: quem
     atendeu aparece nas conversas e nos relatórios, e apagar de uma vez
     quebraria isso. Só que ela vinha valendo também para quem NUNCA definiu
     senha nem entrou — e aí não há histórico nenhum para proteger.

     Na prática isso deixava a conta de teste presa na tela para sempre: a tela
     não oferece "Remover" para quem não está ativo, e o servidor não deixava
     apagar quem não tinha sido removido. Duas metades que não se encontravam. */
  const nuncaEntrou = u.status === "pendente" || u.status === "recusado";
  if (u.status !== "removido" && !nuncaEntrou)
    return res.status(409).json({ error: "Remova a pessoa da equipe primeiro. Apagar é o passo seguinte." });

  const apagar = db.transaction(() => {
    // Leads que ainda estivessem com ela voltam para a fila, nunca somem.
    db.prepare("UPDATE leads SET assigned_to = NULL WHERE assigned_to = ?").run(u.id);
    db.prepare("UPDATE messages SET from_user_id = NULL WHERE from_user_id = ?").run(u.id);
    db.prepare("DELETE FROM users WHERE id = ?").run(u.id);
  });
  apagar();
  res.json({ ok: true, nome: u.name });
});

// Remover da equipe. NÃO apaga o cadastro: desativa. Apagar de verdade quebraria
// o histórico — as conversas e os relatórios apontam para quem atendeu.
// Os leads em aberto precisam de destino, senão o cliente fica esperando sozinho.
r.post("/users/:id/remover", authRequired, roles("adm", "sdr"), (req, res) => {
  const { destino_leads } = req.body || {};
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!u) return res.status(404).json({ error: "Usuário não encontrado" });
  const impedimento = podeMexer(req.user, u);
  if (impedimento) return res.status(403).json({ error: impedimento });

  /* Nunca deixar a organização sem gestor ativo.

     Só vale para quem ESTÁ ativo: tirar da equipe um gestor que nunca
     confirmou o e-mail não muda a cobertura da imobiliária em nada, e a trava
     impedia justamente isso — inclusive quando o único gestor ativo era o
     master, que `semMaster` não conta. */
  if (u.role === "adm" && u.status === "ativo") {
    const gestores = db.prepare(`SELECT COUNT(*) n FROM users u WHERE u.org_id=? AND u.role='adm' AND u.status='ativo'${semMaster("u")}`).get(req.user.org_id).n;
    if (gestores <= 1) return res.status(409).json({ error: "Esse é o único gestor ativo. Promova ou aprove outro antes de remover." });
  }

  /* E O TITULAR DA CONTA NUNCA SAI. (02/09/2026)

     A trava acima conta GESTORES ativos, e ela deixou de cobrir o titular no
     dia em que o corretor autônomo passou a ser `corretor`: numa casa dessas
     não existe nenhum `adm`, então a contagem dá zero e a trava nem dispara.
     Removê-lo deixaria a conta sem dono — sem quem responda pela mensalidade,
     sem quem configure e sem caminho de volta pela tela.

     Vale para os dois tipos de conta: numa imobiliária o titular também é quem
     paga, e perdê-lo é o mesmo estrago com outro nome. */
  const casa = db.prepare("SELECT dono_user_id FROM orgs WHERE id = ?").get(req.user.org_id);
  if (casa && casa.dono_user_id && casa.dono_user_id === u.id)
    return res.status(409).json({
      error: "Essa pessoa é a titular da conta — é quem responde pela mensalidade. Para trocar o titular, fale com o CETRO." });

  let destino = null;
  if (destino_leads) {
    destino = db.prepare(`SELECT * FROM users u WHERE u.id=? AND u.org_id=? AND u.status='ativo' AND u.role IN ('corretor','sdr')${semMaster("u")}`).get(destino_leads, req.user.org_id);
    if (!destino) return res.status(404).json({ error: "Escolha um atendente ativo para receber os leads." });
  }

  /* Passa por `trocarResponsavel`, lead a lead — não um UPDATE em massa.
     Era a mesma armadilha que este arquivo já documentou (seis rotas fazendo
     esse UPDATE antes de existir `trocarResponsavel`, 01/09/2026): sem ele,
     o destino não ganha `assigned_at` (o selo "novo com você" some), o lead
     não segue o funil de quem recebeu, e a transferência não fica no
     histórico — como se o repasse nunca tivesse acontecido.
     Leads fechados ficam com ele, para o histórico e os relatórios
     continuarem certos. */
  const abertosIds = db.prepare(
    "SELECT id FROM leads WHERE assigned_to=? AND stage NOT IN ('Venda','Perdido')").all(u.id).map(l => l.id);
  for (const leadId of abertosIds) trocarResponsavel(leadId, destino ? destino.id : null, req.user.id, "saida_equipe");
  const abertos = abertosIds.length;
  db.prepare("UPDATE users SET status='removido', available=0 WHERE id=?").run(u.id);
  /* E O ACESSO CAI NA HORA. (02/09/2026)

     Sem esta linha, "Remover da equipe" mudava uma palavra no banco e mais
     nada: o cracha dura 30 dias e `authRequired` so conferia a assinatura,
     entao a pessoa demitida continuava entrando, lendo as conversas dos
     clientes e mandando mensagem pelo WhatsApp da imobiliaria por ate um mes.
     O gestor clicava no botao, via o nome sumir da tela e ia dormir tranquilo.
     E o pior caso deste sistema: quem sai brigado sai com a base na mao. */
  encerrarSessoes(u.id);
  /* Os imóveis que essa conta captou saem dela na hora: vão para a conta
     ativa da mesma pessoa (mesmo e-mail ou o mesmo nome, sem ambiguidade);
     sem par, ficam com o nome escrito para "Ligar captadores". É o que une
     uma conta duplicada à que ficou (16/12/2026, o Augusto da Chiabai). */
  try { ligarCaptadores(req.user.org_id); } catch (e) { console.warn("[captadores]", e.message); }

  res.json({ ok: true, nome: u.name, leads_movidos: abertos, destino: destino ? destino.name : "fila da catraca",
    aviso_acesso: "O acesso dela ao CRM foi encerrado imediatamente, em todos os aparelhos." });
});

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role,
           funcao: rotuloDe(u), org_id: u.org_id, status: u.status,
           available: !!u.available, avatar_url: u.avatar_url || null,
           // A diretoria pôs esta pessoa (diretor, gestor ou gerente) na catraca.
           na_catraca: u.role === "adm" && !!u.na_catraca && !u.master,
           // Preferência de tela: a barra lateral nasce recolhida ou aberta.
           barra_recolhida: !!u.barra_recolhida,
           // A ordem do menu que a pessoa escolheu (nulo = padrão do papel).
           menu_ordem: (() => { try { return ordemDoMenu(JSON.parse(u.menu_ordem || "null")); } catch { return null; } })(),
           painel_kpis: (() => { try { return kpisDoPainel(JSON.parse(u.painel_kpis || "null")); } catch { return null; } })(),
           /* PODE GERIR A PRÓPRIA CASA sem ser `adm`. (02/09/2026)

              É o corretor autônomo: o papel dele é `corretor`, porque é isso
              que faz a catraca entregar lead e o nome dele aparecer no score —
              mas ele é o dono e precisa configurar o WhatsApp, o funil e a
              assinatura, porque não existe mais ninguém na conta.

              Vem do SERVIDOR e não é deduzido na tela: quem decide permissão é
              quem a aplica, e uma segunda dedução no navegador seria uma
              segunda verdade sobre quem pode o quê. */
           gestor: u.role === "adm" || ehDonoAutonomo({ id: u.id, org_id: u.org_id }),
           // Diretor x gestor (04/12/2026): o que só a diretoria faz.
           cargo: u.role === "adm" ? (u.cargo === "diretor" ? "diretor" : "gestor") : null,
           diretoria: ehDiretoria({ id: u.id, org_id: u.org_id }),
           // Gerente (05/12/2026): vê só a gerência dele (services/acesso.js).
           gerente: !!alcanceDe({ id: u.id, org_id: u.org_id }).gerente,
           // Chefia um nível (09/12/2026): mexe na Estrutura/Permissões da gerência com a liberação, tenha ou não escopo próprio.
           chefia: !!gerenciaDe({ id: u.id, org_id: u.org_id }),
           // Permissões a mais que o gestor deu a este corretor (31/10/2026).
           permissoes: u.role === "corretor" ? permissoesDe(u.id) : [],
           // A própria pessoa sabe que é master; a equipe nunca a vê na lista.
           master: !!u.master };
}

export default r;
