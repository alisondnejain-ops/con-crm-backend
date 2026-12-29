import { Router } from "express";
import { normalizePhone } from "../services/stages.js";
import { canalDoWhatsapp } from "../services/canais.js";
import { gravarMensagemDeGrupo, linhaComGrupos } from "../services/grupos.js";
import { processarMensagemRecebida, lembrar } from "../services/mensageria.js";
import db from "../db.js";

const r = Router();

/* Nomes de campo que PARECEM guardar referência a uma mensagem respondida,
   em qualquer profundidade do objeto — sem olhar o VALOR, só o nome da
   chave. Existe para o caso em que `citada` (abaixo) não reconhece nenhum
   dos nomes conhecidos: sem isto, a falha é muda — a mensagem entra "solta"
   e ninguém descobre por quê. Com isto, `/integracoes/webhooks` mostra o
   nome real do campo que a Orkesio usou, e dá pra corrigir no mesmo dia em
   vez de adivinhar mais um nome às cegas. Nunca inclui o VALOR do campo
   (poderia ser o texto da mensagem citada). */
function pistasDeResposta(obj, prefixo = "", profundidade = 0) {
  if (!obj || typeof obj !== "object" || profundidade > 3) return [];
  let achadas = [];
  for (const k of Object.keys(obj)) {
    const caminho = prefixo ? `${prefixo}.${k}` : k;
    if (/quot|reply|context|stanza|cited|refer/i.test(k)) achadas.push(caminho);
    const v = obj[k];
    if (v && typeof v === "object" && !Array.isArray(v)) achadas = achadas.concat(pistasDeResposta(v, caminho, profundidade + 1));
  }
  return achadas;
}

/* O ID DA MENSAGEM QUE O CLIENTE RESPONDEU (25/09/2026, relatado pelo Ali:
   "quando o lead marca uma mensagem não aparece no CRM qual ele marcou").

   A uazapiGO manda `quoted` como TEXTO — o próprio id —, e a leitura antiga
   procurava `quoted.id`/`quoted.messageid`, como se fosse um objeto. Num
   texto isso dá vazio, e a resposta entrava solta, sem erro nenhum. O mesmo
   id também pode vir dentro do `contextInfo` do WhatsApp (`stanzaId`, ou
   `stanzaID` na grafia do Go), no nível da mensagem ou dentro de `content`.

   A busca funda olha só NOMES EXATOS de campo que significam "id da
   respondida" — nunca um nome parecido: `pistasDeResposta` existe para o
   nome desconhecido, e adivinhar aqui faria um campo qualquer virar citação. */
const CAMPOS_ID_CITADO = new Set(["quotedmessageid", "quotedmsgid", "stanzaid", "replyid", "quotedid"]);
function idCitado(m) {
  if (typeof m.quoted === "string" && m.quoted.trim()) return m.quoted.trim();
  const direto = m.quotedMessageId || m.quoted?.messageid || m.quoted?.id || m.quoted?.key?.id
    || m.contextInfo?.stanzaId || m.contextInfo?.stanzaID || m.context?.id || m.replyid;
  if (direto) return String(direto);
  const procurar = (obj, prof = 0) => {
    if (!obj || typeof obj !== "object" || prof > 4) return "";
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string" && v.trim() && CAMPOS_ID_CITADO.has(k.toLowerCase())) return v.trim();
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object" && !Array.isArray(v)) { const achou = procurar(v, prof + 1); if (achou) return achou; }
    }
    return "";
  };
  return procurar(m);
}

/* O TEXTO da mensagem respondida, quando o WhatsApp o manda junto
   (`quotedMessage` dentro do `contextInfo`). Serve de reserva: se a mensagem
   citada não existe no CRM (anterior ao lead, ou mandada do celular antes de
   ele virar lead), o balão ainda mostra o que o cliente respondeu. */
function trechoCitado(m) {
  const achar = (obj, prof = 0) => {
    if (!obj || typeof obj !== "object" || prof > 5) return null;
    if (obj.quotedMessage && typeof obj.quotedMessage === "object") return obj.quotedMessage;
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object" && !Array.isArray(v)) { const q = achar(v, prof + 1); if (q) return q; }
    }
    return null;
  };
  const q = achar(m) || (m.quoted && typeof m.quoted === "object" ? m.quoted : null);
  if (!q) return "";
  const t = q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption
    || q.videoMessage?.caption || q.documentMessage?.fileName || q.text || q.body || q.caption || "";
  if (t) return String(t).slice(0, 500);
  if (q.imageMessage) return "Foto";
  if (q.videoMessage) return "Vídeo";
  if (q.audioMessage) return "Áudio";
  if (q.documentMessage) return "Documento";
  return "";
}

// Extrai número e texto de um payload da Orkesio. O formato varia entre versões
// e tipos de mensagem, então tentamos os caminhos conhecidos em ordem.
/* O ANÚNCIO DE CLIQUE-PARA-WHATSAPP (07/11/2026). A mensagem que nasce de um
   anúncio traz `externalAdReply` (no contextInfo) ou `referral`, com o id do
   anúncio e o título. O lugar muda com a versão, então a busca é por nome de
   campo, até 6 níveis. Devolve só id, título e tipo — nunca o resto. */
function anuncioDaMensagem(m) {
  let achado = null;
  const visitar = (o, nivel) => {
    if (achado || !o || typeof o !== "object" || nivel > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (achado) return;
      if ((k === "externalAdReply" || k === "referral" || k === "adReply") && v && typeof v === "object") {
        const id = v.sourceId || v.sourceID || v.source_id || v.adId || v.ad_id || null;
        const tipo = String(v.sourceType || v.source_type || "").toLowerCase();
        if (id || tipo === "ad") { achado = { ad_id: id ? String(id) : null, titulo: v.title || v.headline || null,
          url: v.sourceUrl || v.source_url || null, ctwa: v.ctwaClid || v.ctwa_clid || null }; return; }
      }
      if (v && typeof v === "object") visitar(v, nivel + 1);
    }
  };
  visitar(m, 0);
  return achado;
}

function extrair(p) {
  const m = p.message || p.data?.message || p.data || p;
  const bruto = m.chatid || m.sender || m.from || p.phone || p.sender || "";
  const chat = String(bruto);

  // Canais e listas de transmissão não são atendimento de lead — ignorar.
  if (chat.includes("@newsletter") || chat.includes("@broadcast"))
    return { ignorar: "grupo/canal" };
  /* GRUPO (31/10/2026): também não é lead. Sai daqui separado, e só é gravado
     se a linha tiver os grupos ligados (services/grupos.js); senão é ignorado
     como sempre foi. */
  if (chat.includes("@g.us")) {
    const autor = String(m.sender || m.participant || m.key?.participant || "");
    return { grupo: {
      jid: chat,
      nomeGrupo: m.groupName || m.chatName || p.chat?.name || p.chat?.wa_name || null,
      autorNumero: autor.includes("@g.us") ? null : autor.replace(/@.*/, "").replace(/\D/g, "") || null,
      autorNome: m.senderName || m.pushName || null,
      fromMe: !!(m.fromMe ?? m.key?.fromMe),
      texto: m.text || m.body || m.caption || m.content?.text || m.conversation || "",
      tipo: m.messageType || m.type || "",
      messageid: m.messageid || m.id || m.key?.id || null,
    } };
  }
  /* Mensagem que SAIU do número da Conecta.

     Antes era descartada aqui, para a mensagem enviada pelo próprio CRM não
     aparecer duas vezes. Só que junto ia embora o que o corretor digita direto
     no celular ou no WhatsApp Web — e o histórico do CRM ficava pela metade,
     que foi a reclamação da equipe.

     Agora ela segue adiante e quem separa é o `messageid`: se for uma que o
     CRM mandou, já está gravada e é descartada lá na frente. */
  const fromMe = !!(m.fromMe ?? m.key?.fromMe);

  const tipo = m.messageType || m.type || "";
  /* RESPOSTA DE BOTÃO E DE LISTA (07/11/2026, pedido do Fernando: "a resposta
     que o cliente escolhe no botão não aparece na conversa"). O clique no
     botão chega como ButtonsResponseMessage / TemplateButtonReplyMessage /
     ListResponseMessage, e o texto do botão NÃO vem em `text` — vem em
     `selectedDisplayText` (ou `title`, na lista), em lugares que mudam conforme
     a versão. Sem ele a mensagem entrava vazia, sumia da conversa, e o fluxo
     de Marketing que espera o botão não reconhecia a escolha. */
  const botao = (o) => !o || typeof o !== "object" ? ""
    : (o.selectedDisplayText || o.SelectedDisplayText || o.Response?.SelectedDisplayText
       || o.response?.selectedDisplayText || o.selectedButtonText || o.displayText
       || o.buttonsResponseMessage?.selectedDisplayText || o.templateButtonReplyMessage?.selectedDisplayText
       || o.listResponseMessage?.title || o.listResponseMessage?.singleSelectReply?.selectedRowId
       || o.interactiveResponseMessage?.body?.text || "");
  const ehBotao = /button|list|template.*reply|interactive/i.test(String(tipo));
  const textoDoBotao = botao(m) || botao(m.content) || botao(m.message)
    || (ehBotao ? (m.content && typeof m.content === "object" ? (m.content.title || m.content.text || "") : "") || m.buttonOrListid || "" : "");
  const texto = m.text || m.body || m.caption || m.content?.text || m.content?.caption || m.conversation || textoDoBotao || "";
  // Em mensagem de mídia, `content` é um objeto com URL, mimetype e o nome do
  // arquivo. Em mensagem de texto ele é uma string — daí a checagem de tipo.
  const content = m.content && typeof m.content === "object" ? m.content : null;
  /* APAGADA NO WHATSAPP (15/10/2026). Quando alguém apaga "para todos", o
     WhatsApp manda uma mensagem de protocolo que aponta a apagada. O nome do
     campo varia; não achando, `apagou` fica nulo e o evento é só descartado. */
  const protocolo = /protocol|revoke/i.test(String(tipo));
  const pm = m.protocolMessage || content?.protocolMessage || m.message?.protocolMessage || null;
  /* EDITADA NO WHATSAPP (28/10/2026, pedido do Fernando: "mensagens duplicadas
     quando eu edito"). A edição chega como uma mensagem NOVA, com id próprio,
     que aponta a original — ou como protocolo (tipo 14, MESSAGE_EDIT), ou com o
     tipo "edited…", ou com o campo `edited` da uazapiGO. Sem reconhecer isso,
     ela virava um segundo balão; e a de protocolo era lida como "apagou",
     marcando a original como apagada. Os nomes variam; vale qualquer um. */
  const textoDe = (o) => !o || typeof o !== "object" ? ""
    : (o.conversation || o.extendedTextMessage?.text || o.text || o.caption
       || o.imageMessage?.caption || o.videoMessage?.caption || o.message?.conversation
       || o.message?.extendedTextMessage?.text || "");
  const editProto = !!(pm && (pm.editedMessage || pm.type === 14 || /edit/i.test(String(pm.type ?? ""))));
  const campoEdited = typeof m.edited === "string" && m.edited.length >= 4 && !/^(true|false)$/i.test(m.edited) && m.edited !== (m.messageid || m.id) ? m.edited : null;
  const editado = editProto || /edit/i.test(String(tipo)) || !!(m.editedMessage || content?.editedMessage) || !!campoEdited;
  const editou = editado
    ? (pm?.key?.id || m.editedMessage?.key?.id || content?.editedMessage?.key?.id || campoEdited || content?.key?.id || null)
    : null;
  const textoEditado = editado
    ? String(textoDe(pm?.editedMessage) || textoDe(m.editedMessage) || textoDe(content?.editedMessage) || texto).trim()
    : "";
  const apagou = protocolo && !editProto
    ? (pm?.key?.id || content?.key?.id || m.key?.revokedId || null)
    : null;
  return {
    anuncio: anuncioDaMensagem(m),
    protocolo, apagou, editado, editou, textoEditado,
    // O número do remetente sempre traz o país — não é lido como brasileiro.
    phone: normalizePhone(chat.split("@")[0], { comCodigo: true }),
    texto: String(texto).trim(),
    tipo,
    content,
    fromMe,
    /* Quando o CLIENTE responde uma mensagem específica, o WhatsApp manda o id
       da citada junto. O campo muda de nome conforme a versão, então tentamos
       os conhecidos — não achando, a mensagem entra sem citação, como antes. */
    citada: idCitado(m),
    citadaTrecho: trechoCitado(m),
    messageid: m.messageid || m.id || m.key?.id || "",
    // A uazapiGO diz se a mensagem saiu pela API (o CRM) ou pelo celular.
    // Ausente em contas antigas: aí fica `undefined`, e quem decide é o
    // registro de envios (services/marca-disparo.js → ecoDoCrm).
    enviadaPelaApi: typeof (m.wasSentByApi ?? m.sentByApi) === "boolean" ? (m.wasSentByApi ?? m.sentByApi) : undefined,
    nome: m.senderName || m.pushName || m.wa_name || m.chatName || "",
    // Só usado quando `citada` acima não achou nada — ver `pistasDeResposta`.
    pistasReply: pistasDeResposta(m),
  };
}

// Mensagens que o LEAD envia chegam aqui.
// Configure na Orkesio: Webhook da Instância -> https://SEU-BACKEND/webhooks/uazapi
//
// Aceitamos também um sufixo no caminho porque a Orkesio tem as opções
// "addUrlTypesMessages" e "addUrlEvents", que acrescentam o tipo da mensagem
// ou o nome do evento na URL (.../uazapi/text, .../uazapi/messages). Ligadas
// sem querer, elas fariam todo webhook cair em 404 silenciosamente.
r.post(["/uazapi", "/uazapi/:sufixo", "/uazapi/:sufixo/:sufixo2"], async (req, res) => {
  res.sendStatus(200); // responde já: a Orkesio não deve esperar nosso processamento
  try {
    const p = req.body || {};
    const evento = p.EventType || p.event || p.type || "";
    // Só interessa mensagem NOVA. "messages_update" (entrega/leitura), presença,
    // conexão e afins também trazem "message" no nome — por isso o descarte explícito.
    const ehMensagemNova = !evento || (/message/i.test(evento) && !/(update|delete|revoke|status|ack|edit)/i.test(evento));
    if (!ehMensagemNova)
      // Guardamos só a FORMA do payload (nomes de campos), nunca o conteúdo das
      // conversas — é o bastante para descobrir se um evento traz mensagem dentro.
      return lembrar({ em: Date.now(), evento, provider: "uazapi", resultado: "ignorado (não é mensagem nova)", campos: Object.keys(p), campos_internos: Object.keys(p.message || p.data || {}).slice(0, 25) });

    const { phone, texto, tipo, content, messageid, nome, fromMe, citada, citadaTrecho, pistasReply, ignorar, enviadaPelaApi, protocolo, apagou, editado, editou, textoEditado, grupo, anuncio } = extrair(p);
    if (ignorar) return lembrar({ em: Date.now(), evento, provider: "uazapi", resultado: "ignorado: " + ignorar });
    if (grupo) {
      const linha = canalDoWhatsapp({
        token: p.token || p.instance_token || p.instanceToken || p.apikey || p.instance?.token,
        numero: p.owner || p.instance?.owner || p.instanceOwner || p.me || "",
      });
      if (!linhaComGrupos(linha)) return lembrar({ em: Date.now(), evento, provider: "uazapi", resultado: "ignorado: grupo (grupos desligados nesta linha)" });
      const r = gravarMensagemDeGrupo({ canal: linha, ...grupo });
      return lembrar({ em: Date.now(), evento, provider: "uazapi", resultado: r.gravou ? "mensagem de grupo gravada" : "grupo: repetida ou eco" });
    }
    if (!phone) return lembrar({ em: Date.now(), evento, provider: "uazapi", resultado: "sem número — payload não reconhecido", amostra: Object.keys(p) });

    /* A MENSAGEM PARECE RESPONDER OUTRA, MAS NENHUM NOME CONHECIDO BATEU.
       (17/09/2026, relatado pela SDR via Ali: "o cliente marca a mensagem
       que respondeu mas no CRM não mostra, só aparece a mensagem solta".)

       Isto não impede a mensagem de entrar — ela segue normal, como sempre
       entrou. É só o registro de que existe uma pista não reconhecida, para
       a PRÓXIMA vez que isto acontecer aparecer aqui com o nome real do
       campo em vez de continuar invisível. */
    if (!citada && pistasReply.length)
      lembrar({ em: Date.now(), evento, provider: "uazapi",
        resultado: "AVISO: a mensagem parece responder outra, mas nenhum campo conhecido trouxe o id — pistas: " + pistasReply.join(", ") });

    /* DE QUAL imobiliária é esta mensagem?

       Com mais de uma imobiliária na plataforma, cada uma tem o seu WhatsApp, e
       este endereço é o mesmo para todas. Sem esta pergunta, a mensagem do
       cliente de uma casa entraria na conversa da outra — e um cliente que já
       existisse como lead na primeira sequestraria a conversa da segunda.

       O reconhecimento é pelo token da instância que a Orkesio manda junto (ou
       pelo número dono dela). Não dando para saber, a mensagem NÃO entra: lead
       na casa errada é pior do que lead perdido, e o diagnóstico mostra o que
       chegou para acertar a configuração. */
    const canal = canalDoWhatsapp({
      token: p.token || p.instance_token || p.instanceToken || p.apikey || p.instance?.token,
      numero: p.owner || p.instance?.owner || p.instanceOwner || p.me || "",
    });
    if (!canal) {
      /* A RECUSA PRECISA DIZER QUAL DAS DUAS COISAS FALTOU. (02/09/2026)

         Desde que o reconhecimento pelo número saiu do padrão (ver
         `canalDoWhatsapp`), existem dois motivos diferentes para cair aqui, e
         eles pedem remédios opostos: "a instância não está conectada" se
         resolve conectando; "o payload veio sem token" se resolve ligando o
         modo de emergência ou acertando a configuração da Orkesio. Uma frase só
         para os dois mandaria metade das pessoas consertar o que não está
         quebrado — que é exatamente o erro que este projeto já cometeu com o
         403 do R2. */
      const tinhaToken = !!(p.token || p.instance_token || p.instanceToken || p.apikey || p.instance?.token);
      return lembrar({ em: Date.now(), evento, provider: "uazapi",
        resultado: tinhaToken
          ? "RECUSADO: veio um token, mas ele não corresponde a nenhuma linha conectada"
          : "RECUSADO: a mensagem chegou SEM o token da instância",
        dica: tinhaToken
          ? "Confira o token em Configurações → Conexão (linha da imobiliária) ou em Minha conta → Meu WhatsApp (linha do corretor). Ele precisa ser o mesmo da instância na Orkesio."
          : "O reconhecimento pelo NÚMERO foi desligado por segurança: o número da imobiliária é público, e qualquer pessoa poderia mandar mensagem falsa para o CRM sabendo ele. Se a sua Orkesio realmente não manda o token, crie a variável UAZAPI_ACEITAR_POR_NUMERO=1 no painel da hospedagem para religar o caminho antigo — e avise o CETRO.",
        campos: Object.keys(p) });
    }

    /* Mensagem de protocolo (apagar, e outras internas do WhatsApp) não é
       conversa: nunca vira balão. Se ela aponta uma mensagem desta conta que o
       CRM conhece, a mensagem passa a "apagada" — vale para o cliente apagando
       e para o eco do "Apagar para todos" feito pelo próprio CRM. */
    /* Edição nunca vira balão novo. Achando a original desta conta, troca o
       texto — só das que NÃO saíram pelo CRM: as do CRM já foram trocadas na
       rota de editar, e o eco traz a assinatura "*Nome:*" na frente. */
    if (editado) {
      let trocada = 0;
      if (editou && textoEditado) {
        const curto = String(editou).includes(":") ? String(editou).split(":").pop() : String(editou);
        trocada = db.prepare(`UPDATE messages SET body_original = COALESCE(body_original, body), body = ?, edited_at = ?
            WHERE apagada_em IS NULL AND from_user_id IS NULL AND direction = ?
            AND (wa_id = ? OR wa_id = ? OR wa_id LIKE ?)
            AND lead_id IN (SELECT id FROM leads WHERE org_id = ?)`)
          // Cada lado só edita o que escreveu: o cliente, as dele; o eco, as que saíram.
          .run(textoEditado.slice(0, 4096), Date.now(), fromMe ? "out" : "in", String(editou), curto, "%:" + curto, canal.org_id).changes;
      }
      return lembrar({ em: Date.now(), evento, provider: "uazapi",
        resultado: trocada ? "mensagem editada no WhatsApp" : editou ? "aviso de edição (original não está no CRM ou saiu pelo CRM)" : "ignorado: edição sem o id da original" });
    }

    if (protocolo) {
      let marcada = 0;
      if (apagou) {
        const curto = String(apagou).includes(":") ? String(apagou).split(":").pop() : String(apagou);
        marcada = db.prepare(`UPDATE messages SET apagada_em = ? WHERE apagada_em IS NULL
            AND (wa_id = ? OR wa_id = ? OR wa_id LIKE ?)
            AND lead_id IN (SELECT id FROM leads WHERE org_id = ?)`)
          .run(Date.now(), String(apagou), curto, "%:" + curto, canal.org_id).changes;
      }
      return lembrar({ em: Date.now(), evento, provider: "uazapi",
        resultado: apagou ? (marcada ? "mensagem apagada no WhatsApp" : "aviso de mensagem apagada (não estava no CRM)") : "ignorado: mensagem de protocolo" });
    }

    // Em mensagem de mídia, `content` é um objeto com URL — em mensagem de
    // texto ele é nulo ou não tem esses campos, daí a checagem aqui e não
    // dentro de services/mensageria.js (que não sabe o formato da Orkesio).
    const temMidia = !!(content && (content.URL || content.url));

    await processarMensagemRecebida({ canal, evento, phone, texto, tipo, content, temMidia, fromMe, citada, citadaTrecho, messageid, nome, enviadaPelaApi, anuncio });
  } catch (e) {
    lembrar({ em: Date.now(), resultado: "erro: " + e.message });
    console.error("[uazapi] webhook erro:", e.message);
  }
});

export default r;
