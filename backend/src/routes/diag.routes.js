import { googleConfigurado } from "../services/google-agenda.js";
import { pagarmeConfigurado, ambientePagarme, ambientePagarmeConfere } from "../services/pagarme.js";
import { transcricaoConfigurada, falhaDaTranscricao } from "../services/leitura-midia.js";
import { Router } from "express";
import db from "../db.js";
import { conferirCrachaDeSessao } from "../auth.js";
import { instanceStatus, citacaoDiagnostico, edicaoDiagnostico, envioSemIdDiagnostico } from "../services/uazapi.js";
import { mailConfigured , emailDiagnostico } from "../services/mail.js";
import { iaConfigurada, modeloIA } from "../services/ia.js";
import { ultimosEventos } from "../services/mensageria.js";
import { modoArmazenamento, usandoR2, salvar, apagar, conferirR2, falhaR2, falhaDownload, publicoR2, conferirPublicoR2 } from "../services/storage.js";
/* A tradução dos erros do R2 mora no backup.js porque foi lá que ela nasceu.
   Aqui ela vale igual: este teste é a prova de fogo do armazenamento, e devolver
   "@aws-sdk XML parse error… inspect the hidden field {error}.$response" numa
   tela feita para diagnóstico é entregar o problema sem a pista. */
import { emPortugues } from "../services/backup.js";
import { cofreLigado } from "../services/cofre.js";
import { situacaoDosTokens } from "../services/segredo-whatsapp.js";
import { ffmpegConfigurado } from "../services/video.js";
import { fotosPendentes, fotosNoDisco } from "../services/fotos-imovel.js";

const r = Router();
// Quando este processo subiu — a lista de webhooks abaixo só vale a partir daqui.
const inicio = Date.now();

/* QUEM ESTÁ OLHANDO MUDA O QUE APARECE. (02/09/2026)

   Esta página nasceu pública de propósito, e continua: ela é o primeiro passo
   de "parou de chegar lead", e exigir login aqui obrigaria a abrir o CRM
   justamente quando a dúvida é se o servidor está de pé. O `ultima_entrada`,
   que é o diagnóstico de verdade, segue aberto.

   O que ela NÃO podia continuar contando para a internet inteira:

     - o NOME da primeira imobiliária e QUANTAS existem na plataforma;
     - quantos usuários, leads e mensagens o CETRO tem no total;
     - o registro das últimas tentativas de e-mail, com os endereços
       parcialmente escondidos e o domínio inteiro à mostra.

   Nada disso é segredo técnico — é informação COMERCIAL e é dado pessoal de
   quem usa. Servia de reconhecimento para quem quisesse atacar (quantas contas
   valem a pena?) e, no caso do e-mail, de confirmação de que um endereço está
   cadastrado. Agora essa parte só aparece para o master, que é quem administra
   a plataforma, e a página abre sem login com o que ela existe para responder. */
/* CORRIGIDO EM 23/09/2026 (reauditoria de segurança) — esta função
   reimplementava `jwt.verify` com a própria cópia do `|| "dev-secret"`, a
   mesma linha que a auditoria de 02/09/2026 já tinha removido de `auth.js`
   por ser "a pior linha do sistema" (segredo público quando falta a
   variável). Só que ela nunca tinha sido removida DAQUI — e como desde
   03/09/2026 o servidor não recusa mais subir sem `JWT_SECRET` (gera uma
   chave aleatória e persiste no banco, para não derrubar a operação por
   variável esquecida — ver `auth.js`), a chave real dos crachás deixou de
   ser "dev-secret" havia semanas. Só esta função continuava tentando abrir
   com ela: sem `JWT_SECRET` configurada, qualquer pessoa que soubesse (ou
   adivinhasse) o id de um usuário master forjava um crachá com
   `jwt.sign({id}, "dev-secret")` e lia os dados comerciais que a auditoria
   de 02/09 tirou do público (nome/quantidade de imobiliárias, contagem de
   usuários/leads/mensagens).

   Regra escrita duas vezes diverge — o mesmo defeito que este projeto já
   documentou várias vezes. A correção não é trocar a chave aqui de novo, é
   parar de ter uma segunda implementação: usa a mesma `conferirCrachaDeSessao`
   que toda rota autenticada já usa, com a MESMA conferência no banco (status
   ativo, carimbo de sessão). */
/* CORRIGIDO EM 23/09/2026 (reauditoria de segurança) — `citacao`/`edicao`
   guardam `resposta`, o CORPO BRUTO que a Orkesio devolveu para um envio real
   (`services/uazapi.js`). O comentário ao lado daquele campo promete "nada do
   conteúdo da conversa", mas o corpo cru de uma API de WhatsApp não-oficial
   costuma ecoar o número do destinatário — e esta rota é pública, sem login,
   de propósito (é o primeiro passo de "parou de chegar lead"). `envio_sem_id`
   (ao lado) está certo desde que nasceu: guarda só NOMES de campo
   (`Object.keys`), nunca valor. `citacao`/`edicao` deveriam seguir a mesma
   régua e não seguiram. Em vez de mudar o que `services/uazapi.js` guarda
   (esse registro serve para o master investigar o corpo de verdade depois),
   a resposta crua só sai daqui para quem já passou por `ehMaster` — mesma
   trava que já protege nome/contagens da plataforma duas linhas acima. */
const semRespostaCrua = (diag, master) => {
  if (!diag || master) return diag;
  const { resposta, ...resto } = diag;
  return resto;
};

const ehMaster = (req) => {
  const h = String(req.headers.authorization || "");
  if (!h.startsWith("Bearer ")) return false;
  const r = conferirCrachaDeSessao(h.slice(7));
  return !r.erro && !!r.user.master;
};

/* O WHATSAPP DA IMOBILIÁRIA MAIS ANTIGA NÃO SAI DAQUI (29/09/2026).

   Esta página é pública, e o bloco `whatsapp` é o da imobiliária mais antiga
   do servidor — a Conecta. Ele saía inteiro: o número, o NOME DO PERFIL do
   WhatsApp e, com o número desconectado, o QR CODE e o código de pareamento.
   Qualquer pessoa na internet podia ler o QR e parear o WhatsApp da Conecta no
   próprio celular. E o CRM de TODA imobiliária lia este bloco para pintar o
   selo "WhatsApp conectado" no topo: um cliente novo, sem nada conectado, via
   "conectado" — com o número da Conecta por trás (relato do Ali no onboarding
   de Maragogi).

   Sem login sobra só "está configurado / respondeu / pareado". O master vê o
   número e o nome, mas QR e código de pareamento não saem nem para ele: parear
   é na tela de Conexão, dentro da conta, nunca numa página de diagnóstico. */
function resumoDoWhatsapp(w, master) {
  if (!w) return w;
  const { qrcode, paircode, ...semPareamento } = w;
  if (master) return semPareamento;
  return { configurado: w.configurado, ok: w.ok, conectado: w.conectado, status: w.status };
}

// Painel de instalação: diz o que já está ligado, SEM devolver nenhum segredo.
// Tokens e senhas nunca aparecem aqui — só "configurado: true/false" e o estado da conexão.
r.get("/integracoes", async (_req, res) => {
  const master = ehMaster(_req);
  /* Painel da INSTALAÇÃO: mostra a imobiliária mais antiga, que é a dona deste
     servidor. Com várias na plataforma, cada uma vê a sua conexão na própria
     tela de Configurações — aqui não daria para escolher, porque esta página
     não pede login. */
  const org = db.prepare("SELECT id,name FROM orgs ORDER BY created_at, name LIMIT 1").get();
  const n = (sql, ...a) => db.prepare(sql).get(...a)?.n ?? 0;

  const base = (process.env.APP_URL || "").replace(/\/$/, "");
  res.json({
    /* Nome da imobiliária e tamanho da plataforma são informação comercial:
       só para quem administra o CETRO. Para o visitante fica um "sim, o
       servidor conhece uma imobiliária", que é o que o diagnóstico precisa. */
    org: master ? (org?.name || null) : (org ? "configurada" : null),
    imobiliarias: master ? db.prepare("SELECT COUNT(*) n FROM orgs").get().n : undefined,
    detalhe_completo: master ? true : "entre como CETRO (master) para ver os números da plataforma",
    cole_este_webhook_na_uazapi: `${base}/webhooks/uazapi`,
    whatsapp: resumoDoWhatsapp(await instanceStatus(org?.id), master),
    meta: {
      /* "configurado" = a Meta consegue verificar e entregar avisos de lead.
         Antes exigia o token da página antiga, e dizia "false" para quem só
         usa o botão "Conectar com Facebook" — com tudo funcionando. */
      configurado: !!(process.env.META_VERIFY_TOKEN && (process.env.META_PAGE_ACCESS_TOKEN || (process.env.META_APP_ID && process.env.META_APP_SECRET))),
      pagina_antiga_do_servidor: !!process.env.META_PAGE_ACCESS_TOKEN,
      // O botão "Conectar com Facebook" (01/10/2026) precisa do ID e do segredo do aplicativo.
      botao_conectar: process.env.META_APP_ID && process.env.META_APP_SECRET
        ? "ligado" : "DESLIGADO (falta META_APP_ID e/ou META_APP_SECRET)",
      cole_este_redirect_no_app_da_meta: `${base}/conectar-facebook/retorno`,
      cole_este_webhook_no_app_da_meta: `${base}/webhooks/meta`,
      paginas_conectadas: master ? db.prepare("SELECT COUNT(*) n FROM meta_paginas").get().n : undefined,
    },
    // Google Agenda e Meet (31/10/2026, services/google-agenda.js).
    google_agenda: {
      configurado: googleConfigurado(),
      falta: !(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) ? "GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET (cliente OAuth do Google Cloud, com a API do Calendar ligada)"
        : !googleConfigurado() ? "CRYPTO_KEY (a permissão do Google só é guardada criptografada)" : null,
      cole_este_redirect_no_google: `${base}/conectar-google/retorno`,
      contas_ligadas: master ? db.prepare("SELECT COUNT(*) n FROM google_contas").get().n : undefined,
    },
    /* E-MAIL: não basta dizer "configurado". A recusa do provedor não aparece
       em tela nenhuma — a tela do "esqueci minha senha" responde a mesma frase
       de propósito — então é aqui que se descobre por que o e-mail não chegou.
       Ver `emailDiagnostico` em services/mail.js. */
    /* O registro de tentativas traz endereços de e-mail (mascarados, mas com o
       domínio inteiro) e serve para confirmar que um endereço está cadastrado.
       Público, ele fazia o oposto do que a rota `/esqueci-senha` foi desenhada
       para não fazer. Sem login sobra o essencial: está configurado ou não. */
    email: master ? emailDiagnostico() : { configurado: mailConfigured() },
    /* IA: liga a leitura do print da Caixa e o resumo da conversa. A chave
       nunca aparece aqui — só se ela chegou e qual modelo está em uso, que é
       o bastante para saber se falta configurar ou se o problema é outro. */
    ia: { configurada: iaConfigurada(), modelo: iaConfigurada() ? modeloIA() : null,
      recursos: iaConfigurada() ? ["resumo da conversa", "leitura do print da Caixa"] : [] },
    /* Áudio (05/12/2026): o Autoatendimento ler o áudio do cliente e o gestor
       falar com o Claude por voz dependem da TRANSCRICAO_API_KEY (ou
       OPENAI_API_KEY). Sem ela o microfone nem aparece. A chave nunca sai. */
    transcricao_audio: { configurada: transcricaoConfigurada(), ultima_falha: master ? falhaDaTranscricao() : undefined,
      falta: transcricaoConfigurada() ? null : "Coloque TRANSCRICAO_API_KEY (chave da OpenAI) nas variáveis do Railway." },
    arquivos: { modo: modoArmazenamento(), r2: usandoR2(), conferencia: conferirR2(), ultima_falha: falhaR2(),
      /* O endereço público do R2 abre? Se não, os arquivos novos estão indo
         para o disco (ver conferirPublicoR2 em services/storage.js). */
      endereco_publico_r2: publicoR2(),
      /* Falha ao BAIXAR (ler de volta), não ao subir — são caminhos diferentes
         do R2 (GetObject x PutObject) e um token pode ter um sem o outro
         (21/09/2026, ver bytesParaBaixar em services/storage.js). */
      ultima_falha_download: falhaDownload() },
    /* Conversão de vídeo (14/09/2026): confere que o `ffmpeg`/`ffprobe`
       (pacotes `ffmpeg-static`/`ffprobe-static`) existem e respondem, sem
       converter nada — é só "a ferramenta está instalada?". Sem isso,
       vídeo em HEVC (padrão do iPhone) volta a falhar sem explicação, do
       jeito que o Ali relatou antes deste recurso existir. */
    conversao_video: { configurado: await ffmpegConfigurado() },
    /* Tratamento automático das fotos dos imóveis (12/10/2026): quantas fotos
       antigas ainda esperam o batimento e quantas não puderam ser tratadas.
       Os números são só do master, como o resto do que conta a base. */
    tratamento_fotos: master ? {
      pendentes: fotosPendentes(),
      com_erro: db.prepare("SELECT COUNT(*) n FROM produto_midias WHERE tipo='foto' AND tratamento_erro IS NOT NULL").get().n,
      // Fotos/vídeos de imóvel ainda no disco da hospedagem (sobem sozinhos para o R2).
      no_disco: fotosNoDisco(),
    } : { ligado: true },
    // Última tentativa de citar uma mensagem: o que foi mandado e o que voltou.
    // A citação falha calada, então é aqui que se descobre o motivo.
    citacao: semRespostaCrua(citacaoDiagnostico(), master) || "nenhuma tentativa desde que o servidor subiu",
    edicao: semRespostaCrua(edicaoDiagnostico(), master) || "nenhuma tentativa desde que o servidor subiu",
    /* A mesma pergunta, para o caso mais comum: um ENVIO NORMAL (sem citar
       nada) cuja resposta não trouxe id nenhum reconhecido. Mensagem sem
       `wa_id` guardado nunca poderá ser citada depois pelo cliente — é a
       explicação mais provável para "o cliente respondeu uma mensagem e não
       apareceu ligada a ela" no CRM. */
    envio_sem_id: envioSemIdDiagnostico() || "nenhum envio sem id desde que o servidor subiu",
    /* QUANDO foi a última vez que entrou alguma coisa.

       É a pergunta que se faz quando alguém diz "parou de chegar lead", e o
       painel não respondia: dava para ver quantos leads existem, não quando o
       último chegou. Sem isso, "parou agora" e "parou há três dias" são
       indistinguíveis — e são problemas completamente diferentes.

       A mensagem RECEBIDA é o sinal mais sensível: ela chega pelo mesmo
       webhook do lead novo. Se as mensagens continuam entrando e leads não,
       o WhatsApp está de pé e o problema é outro. Se as duas pararam na mesma
       hora, o caminho até aqui é que caiu. */
    ultima_entrada: (() => {
      const q = (sql) => db.prepare(sql).get()?.q || null;
      const desde = (ms) => ms ? { em: new Date(ms).toISOString(), ha_minutos: Math.round((Date.now() - ms) / 60000) } : null;
      return {
        lead: desde(q("SELECT MAX(created_at) q FROM leads")),
        mensagem_recebida: desde(q("SELECT MAX(created_at) q FROM messages WHERE direction='in'")),
        mensagem_enviada: desde(q("SELECT MAX(created_at) q FROM messages WHERE direction='out'")),
      };
    })(),
    /* SEGURANÇA DA INSTALAÇÃO: sem valor nenhum, só sim/não. É o que responde
       "publiquei e esqueci de alguma variável?" — e cada linha aqui é uma
       falha real que a auditoria de 02/09/2026 encontrou aberta. */
    seguranca: {
      criptografia_do_backup: cofreLigado() ? "ligada" : "DESLIGADA — a cópia de segurança sobe em claro para o R2 (falta CRYPTO_KEY)",
      /* Os tokens do WhatsApp (07/11/2026): quantos estão fechados e quantos
         em claro — números, nunca valores. */
      tokens_do_whatsapp: (() => { const t = situacaoDosTokens();
        return { fechando: t.fecha, fechados: t.fechados, em_claro: t.em_claro, aviso: t.motivo || null }; })(),
      webhook_do_asaas: process.env.ASAAS_WEBHOOK_TOKEN
        ? "protegido" : "SEM TOKEN — o webhook está recusando tudo (falta ASAAS_WEBHOOK_TOKEN)",
      /* Pagar.me (04/10/2026): sem valor de chave, só se está ligado, em que
         ambiente, e se as duas chaves combinam. */
      cobranca_pagarme: pagarmeConfigurado()
        ? (ambientePagarmeConfere() || (ambientePagarme() === "teste"
          ? "ligado em TESTE — o checkout só aparece nas contas que o master pôs no Pagar.me; troque pelas chaves de produção para valer para todos"
          : "ligado (produção) — padrão das contas sem cobrança no Asaas"))
        : (ambientePagarmeConfere() || "não configurado"),
      webhook_da_meta: process.env.META_APP_SECRET
        ? "assinatura conferida" : "sem conferência de assinatura (falta META_APP_SECRET)",
      whatsapp_aceita_por_numero: process.env.UAZAPI_ACEITAR_POR_NUMERO === "1"
        ? "SIM — modo de emergência ligado; qualquer um que saiba o número pode mandar mensagem falsa" : "não (recomendado)",
      origens_permitidas: (process.env.FRONTEND_ORIGIN || "só a própria origem"),
    },
    banco: master ? {
      caminho: process.env.DB_PATH ? "disco persistente" : "dentro do container (some no deploy)",
      usuarios: n("SELECT COUNT(*) n FROM users"),
      pendentes: n("SELECT COUNT(*) n FROM users WHERE status = 'pendente'"),
      leads: n("SELECT COUNT(*) n FROM leads"),
      leads_na_fila: n("SELECT COUNT(*) n FROM leads WHERE assigned_to IS NULL"),
      mensagens: n("SELECT COUNT(*) n FROM messages"),
    } : {
      caminho: process.env.DB_PATH ? "disco persistente" : "dentro do container (some no deploy)",
    },
  });
});

// Últimos webhooks recebidos da Orkesio — para conferir a instalação.
// Mostra só o resultado do processamento, nunca o conteúdo das conversas.
/* O nome do lead que chegou é dado pessoal de um cliente — e desta lista, que
   mistura as imobiliárias todas, só o master pode ler (29/09/2026). Sem login
   fica o que o diagnóstico precisa: que evento chegou e o que o CRM fez. */
r.get("/integracoes/webhooks", (_req, res) => res.json({
  /* A lista vive na memória e zera a cada publicação. Dizer isso junto evita a
     leitura errada mais provável: lista vazia logo depois de um deploy não
     significa que a Orkesio parou de chamar — significa que ainda não chamou
     DESDE o deploy. */
  no_ar_desde: new Date(inicio).toISOString(),
  ha_minutos: Math.round((Date.now() - inicio) / 60000),
  observacao: "Esta lista zera a cada publicação. Vazia logo após um deploy não quer dizer que a Orkesio parou — quer dizer que ela ainda não chamou desde então.",
  recebidos: ultimosEventos.length,
  eventos: ehMaster(_req) ? ultimosEventos : ultimosEventos.map(({ lead, ...resto }) => resto),
}));

/* Teste do armazenamento: grava um arquivo de verdade, confere que ele abre
   pela URL pública e apaga. Vale mais que "as variáveis estão preenchidas" —
   chave certa com bucket sem acesso público passa na conferência e falha na
   hora de o corretor abrir a foto.

   Fica FORA do login de propósito: é um teste de instalação, e exigir token
   aqui obrigava a abrir o console do navegador — o que na prática significava
   ninguém conseguir rodar. Não devolve segredo nenhum, só o resultado dos três
   passos, e a espera de 30s abaixo impede que alguém fique chamando em série. */
let ultimoTeste = { quando: 0, resposta: null };
const ESPERA_TESTE = 30000;

r.get("/integracoes/armazenamento/teste", async (_req, res) => {
  if (ultimoTeste.resposta && Date.now() - ultimoTeste.quando < ESPERA_TESTE)
    return res.json({ ...ultimoTeste.resposta, nota: "resultado dos últimos 30 segundos" });
  // PNG de 1 pixel, o menor arquivo válido possível.
  const buffer = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const passos = [];
  const conferencia = conferirR2();
  const responder = (corpo, status = 200) => {
    const resposta = { ...corpo, conferencia };
    ultimoTeste = { quando: Date.now(), resposta };
    res.status(status).json(resposta);
  };

  // Erro de digitação na variável é o motivo de quase toda falha aqui, e a
  // mensagem que a Cloudflare devolve não diz qual campo está errado. Melhor
  // parar antes e apontar o campo.
  if (usandoR2() && conferencia.problemas.length)
    return responder({ modo: modoArmazenamento(), tudo_certo: false, passos,
      erro: "Tem variável do R2 com problema — veja a conferência abaixo. Corrija no painel da hospedagem e faça o deploy de novo." });

  // O endereço público é conferido ANTES: se ele não abre, `salvar` grava no
  // disco e o resto do teste leria o disco — dizendo "tudo certo" sobre o R2.
  const publico = usandoR2() ? await conferirPublicoR2().catch(() => null) : null;
  if (publico && publico.ok === false)
    return responder({ modo: modoArmazenamento(), tudo_certo: false, passos: [
      { passo: "abrir pela URL pública do R2", ok: false, erro: publico.erro, endereco: publico.endereco,
        dica: "O R2 grava, mas o endereço de R2_PUBLIC_URL não abre para quem está de fora. No Cloudflare: R2 → o bucket → Settings → Public access → ligue o domínio r2.dev (ou um domínio próprio) e cole esse endereço em R2_PUBLIC_URL. Enquanto isso, áudio, foto e vídeo vão para o disco da hospedagem e funcionam normalmente." }] });

  let chave = null;
  try {
    const r1 = await salvar({ buffer, mime: "image/png", prefixo: "teste" });
    chave = r1.chave;
    /* salvar() cai para o disco quando o R2 recusa — de propósito, para o
       corretor não ficar travado. Aqui isso NÃO pode passar como sucesso: é
       justamente o que este teste existe para revelar. */
    const caiu = usandoR2() && falhaR2();
    passos.push({ passo: "gravar", ok: !caiu, url: r1.url,
      erro: caiu ? "O R2 recusou o arquivo: " + emPortugues({ message: caiu.erro, name: caiu.nome }) : undefined,
      /* A dica dizia que as fotos "somem quando o servidor é trocado". Não é
         verdade quando existe disco persistente: com DB_PATH em /data, elas vão
         para /data/uploads e sobrevivem ao deploy. Dito daquele jeito, assustava
         com a coisa errada — e escondia a certa, que é bem mais séria: elas
         passam a morar no MESMO volume do banco, que é o ponto único de falha
         que a cópia de segurança existe para cobrir. E a cópia leva o banco,
         não as fotos. */
      dica: caiu ? "As fotos estão sendo salvas no disco da hospedagem, no mesmo volume do banco de dados. Elas sobrevivem ao deploy, mas ficam fora da cópia de segurança diária — se o volume se perder, os imóveis perdem as fotos. Confira as variáveis R2_* na conferência abaixo." : undefined });

    let leitura;
    try {
      const resp = await fetch(r1.url);
      leitura = { ok: resp.ok, status: resp.status, tipo: resp.headers.get("content-type") };
    } catch (e) { leitura = { ok: false, erro: e.message }; }
    /* Quando a gravação caiu para o disco, este passo leu o arquivo do DISCO —
       e dizer "ok" sem essa ressalva faz o teste parecer 2 de 3 quando o R2
       está 0 de 3. O passo fez o que promete; o que faltava era dizer sobre
       qual cópia ele respondeu. */
    passos.push({ passo: "abrir pela URL pública", ...leitura,
      testou: caiu ? "o arquivo no disco da hospedagem, porque o envio ao R2 falhou" : undefined,
      dica: leitura.ok
        ? (caiu ? "Isto NÃO diz que o R2 está funcionando: o arquivo lido é o que caiu no disco." : undefined)
        : "O arquivo subiu mas não abre. No R2, isso quase sempre é o bucket sem domínio público ligado (R2_PUBLIC_URL)." });

    await apagar(chave);
    passos.push({ passo: "apagar", ok: true });
    responder({ modo: modoArmazenamento(), tudo_certo: passos.every(p => p.ok !== false), passos });
  } catch (e) {
    if (chave) await apagar(chave).catch(() => {});
    responder({ modo: modoArmazenamento(), tudo_certo: false, erro: emPortugues(e), passos }, 500);
  }
});

export default r;
