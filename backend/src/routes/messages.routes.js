import express, { Router } from "express";
import { randomUUID } from "crypto";
import db from "../db.js";
import { authRequired, supervisiona, podeVerLead, emitirTokenAnexo } from "../auth.js";
import { lerMensagem } from "../services/leitura-midia.js";
import { sendText, sendMedia, sendLocation, editMessage, deleteMessage } from "../services/uazapi.js";
import { salvar, limiteBytes, bytesDoArquivo, bytesParaBaixar, ehVideo, ehDocumento, LIMITE_VIDEO_MB, limiteVideoBinario } from "../services/storage.js";
import { garantirH264 } from "../services/video.js";
import { pararPorGente } from "../services/robo.js";
import { canalDoLead } from "../services/canais.js";
import { acaoDaCadencia } from "../services/cadencias.js";
import { aoFalarComOCliente } from "../services/movimento.js";
import { agendar, cancelar, listarDoLead } from "../services/agendadas.js";
import { fluxosParaConversa, mandarFluxoNaConversa, pararFluxoNaConversa, fluxosAoEquipeEscrever } from "../services/disparo.js";

/* POR QUAL LINHA ESTA MENSAGEM SAI.

   Uma pergunta só, respondida num lugar só. O lead sabe em que linha a
   conversa está (`leads.canal_id`), e é dela que saem texto, mídia,
   localização, imóvel e edição. Deixar cada rota decidir seria a mesma regra
   escrita cinco vezes — e a que ficasse para trás não daria erro: mandaria a
   mensagem pelo número errado, e só o cliente veria.

   Devolve o id do canal, ou `null` para a linha da casa. */
const linhaDo = (lead) => { const c = canalDoLead(lead); return c && c.tipo !== "imobiliaria" ? c.id : null; };

/* O nome que aparece no pino do mapa. Estava escrito "Conecta Imóveis" no
   código — texto que vai PARA O CLIENTE com o nome de outra imobiliária, do
   mesmo tipo que saiu do prompt do robô em 26/08/2026. Agora vem da conta; e
   numa linha pessoal vai só o nome da pessoa, que é com quem o cliente pensa
   que está falando. */
function nomeNoMapa(lead, firstName) {
  if (canalDoLead(lead)?.tipo === "corretor") return firstName;
  const o = db.prepare("SELECT name FROM orgs WHERE id = ?").get(lead.org_id);
  return o && o.name ? `${firstName} — ${o.name}` : firstName;
}

// O tipo do arquivo pela extensão da URL guardada. Só serve para rotular o
// arquivo embutido no reenvio — o catálogo já limitou o que pode entrar.
const MIME_POR_EXT = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  mp4: "video/mp4", mov: "video/quicktime",
};
const mimeDaUrl = (url) => MIME_POR_EXT[String(url || "").split(".").pop().toLowerCase()] || "application/octet-stream";
import { inferStage } from "../services/stages.js";
import { unidadesDo } from "../services/unidades.js";
import { textoDaCarta } from "../services/cartas.js";
import { caminhoDoImovel } from "../services/site.js";
import { ROTULO_CARACTERISTICA, ROTULO_PAGAMENTO, ROTULO_GARANTIA } from "../services/ficha-imovel.js";

const r = Router();
r.use(authRequired);

/* O TOKEN DE 2 MINUTOS PARA O DOWNLOAD FUNCIONAR NO CELULAR. (21/09/2026,
   relatado pelo Ali.) Esta rota só EMITE o token — quem de fato serve o
   arquivo é `GET /anexo-baixar/:leadId/:messageId` (routes/anexo-download.
   routes.js), fora do prefixo `/leads`.

   TEVE QUE SAIR DAQUI: a primeira tentativa foi deixar a rota de download
   toda dentro deste arquivo, ANTES de `r.use(authRequired)` acima, para
   aceitar o token sem cabeçalho — e não funcionou, porque `server.js`
   protege o prefixo `/leads` inteiro (`cobrando`, que chama `authRequired`)
   ANTES de qualquer coisa deste router rodar. Uma rota sem cabeçalho só
   pode viver fora de `/leads`. Esta aqui (emitir o token) fica DENTRO,
   porque é uma chamada normal do app já logado — o crachá de sempre serve
   para pedi-lo; só a navegação final é que não pode levar cabeçalho. */
r.get("/:id/anexo/:messageId/token-baixar", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json({ token: emitirTokenAnexo(req.user, req.params.id, req.params.messageId) });
});

// Envia mensagem ao lead pelo número único da imobiliária, ASSINADA com o nome
// de quem envia. Depois relê a conversa e RECOMENDA uma etapa — sem mover nada.
r.post("/:id/messages", async (req, res) => {
  const { text, reply_to } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ error: "Mensagem vazia" });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });

  // O corretor só fala com o próprio lead; gestor e atendente falam em qualquer um.
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  /* A mensagem citada tem que ser DESTA conversa. Sem esta checagem, dava para
     citar a mensagem de outro cliente pelo id e vazar o texto dela na tela. */
  const citada = reply_to
    ? db.prepare("SELECT id, wa_id, body FROM messages WHERE id = ? AND lead_id = ?").get(reply_to, lead.id)
    : null;
  if (reply_to && !citada) return res.status(400).json({ error: "A mensagem citada não é desta conversa." });

  try { await enviarTextoDoCrm({ user: req.user, lead, text, citada }); }
  catch (e) { return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message }); }
  res.json({ ok: true });
});

/* O ENVIO DE TEXTO, num lugar só: o botão Enviar e a mensagem agendada
   (services/agendadas.js) passam por aqui — mesma linha, mesma assinatura,
   mesmo registro na conversa e o mesmo efeito no relatório (primeira
   resposta, o robô saindo, a etapa recomendada). Duas cópias divergiriam.
   Lança se o WhatsApp recusar; nada é gravado nesse caso. */
export async function enviarTextoDoCrm({ user, lead, text, citada = null }) {
  const firstName = (user.name || "").split(" ")[0];
  const envio = await sendText({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, text: text.trim(), signedBy: firstName,
    // Sem `wa_id` (mensagem anterior a 09/08/2026) não dá para citar no
    // WhatsApp — mas a citação continua valendo dentro do CRM.
    replyTo: citada && citada.wa_id ? citada.wa_id : null, quotedText: citada ? citada.body : null });

  const now = Date.now();
  // `wa_id`: o webhook devolve esta mesma mensagem daqui a instantes, e e por
  // ele que ela e reconhecida como eco em vez de virar uma copia na conversa.
  gravarOuAssumirEco(envio?.messageid, { user, firstName, body: text.trim(), replyTo: citada ? citada.id : null }, () =>
    db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,wa_id,reply_to,created_at,canal_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run("m_" + randomUUID(), lead.id, "out", user.id, firstName, text.trim(),
        envio?.messageid || null, citada ? citada.id : null, now, linhaDo(lead)));

  // primeira resposta do atendente -> marca tempo de 1ª resposta
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(now, lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, user.id); acaoDaCadencia(lead.id, "mensagem", { userId: user.id, evidencia: "mensagem enviada pelo CRM" });   // gente atendeu: o robô sai desta conversa

  advanceStage(lead.id);
}

/* ENVIAR UMA CARTA DE CRÉDITO NA CONVERSA (29/12/2026, conta de
   correspondente). Sai pelo mesmo envio do botão Enviar (`enviarTextoDoCrm`):
   mesma linha, assinatura, registro e efeito no relatório. `previa: true`
   devolve o texto sem enviar. Só carta desta conta, e não vendida/inativa. */
r.post("/:id/carta", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const carta = db.prepare("SELECT * FROM cartas_credito WHERE id = ? AND org_id = ?").get(String(req.body?.carta_id || ""), lead.org_id);
  if (!carta) return res.status(404).json({ error: "Carta não encontrada." });
  if (carta.situacao === "vendida" || carta.situacao === "inativa")
    return res.status(409).json({ error: "Esta carta não está mais disponível." });
  const texto = textoDaCarta(carta);
  if (req.body?.previa) return res.json({ texto });
  try { await enviarTextoDoCrm({ user: req.user, lead, text: texto }); }
  catch (e) { return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message }); }
  res.json({ ok: true });
});

/* MENSAGENS AGENDADAS (28/10/2026) — regras em services/agendadas.js.
   Agendar e ver é de quem pode abrir a conversa (dono + supervisão). O master
   não agenda dentro da conta de um cliente: a mensagem sairia assinada por
   ele, e na hora de sair ele já não estaria nessa conta. */
r.get("/:id/agendadas", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json({ agendadas: listarDoLead(lead.id) });
});
r.post("/:id/agendadas", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const casa = db.prepare("SELECT org_id FROM users WHERE id = ?").get(req.user.id);
  if (!casa || casa.org_id !== lead.org_id)
    return res.status(403).json({ error: "Agendar mensagem é de quem atende nesta conta." });
  /* COM ARQUIVO (07/11/2026, pedido do Fernando): uma foto, áudio, vídeo ou
     documento por mensagem agendada, nos mesmos tipos e limites do anexo da
     conversa. O arquivo é guardado agora (é dele que o envio vai sair) e o
     texto vira a legenda — no áudio, sai logo depois, como mensagem. */
  let arquivo = null;
  const a = req.body?.arquivo;
  if (a && a.base64) {
    const mime = String(a.mime || "");
    if (!familia(mime)) return res.status(400).json({ error: `Este tipo de arquivo não pode ser enviado (${a.nome || mime || "desconhecido"}).` });
    const buffer = Buffer.from(String(a.base64).replace(/^data:[^;]+;base64,/, ""), "base64");
    if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
    if (buffer.length > limiteBytes(mime))
      return res.status(413).json({ error: `"${a.nome || "arquivo"}" passa do limite de ${Math.round(limiteBytes(mime) / 1048576)} MB.` });
    const pre = agendar({ user: req.user, lead, texto: req.body?.texto || "arquivo", quando: req.body?.quando, so_conferir: true });
    if (pre.erro) return res.status(pre.status || 400).json({ error: pre.erro });
    const { url } = await salvar({ buffer, mime, prefixo: "conversas" });
    arquivo = { url, mime, nome: String(a.nome || "").slice(0, 160) };
  }
  const r2 = agendar({ user: req.user, lead, texto: req.body?.texto, quando: req.body?.quando, arquivo });
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json({ ok: true, agendada: r2.agendada, agendadas: listarDoLead(lead.id) });
});
r.delete("/:id/agendadas/:agId", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const r2 = cancelar({ user: req.user, lead, id: req.params.agId });
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json({ ok: true, agendadas: listarDoLead(lead.id) });
});

/* Editar uma mensagem já enviada, nas regras do WhatsApp.

   Três regras vêm de lá e não são nossas: só até 15 minutos, só texto, e só
   mensagem que saiu daqui. A quarta é da casa: a mensagem é assinada com o
   nome de quem a escreveu, então quem edita é o autor — ou a gestão, que
   responde pelo que sai no número da imobiliária.

   O ponto que sustenta tudo: o texto no CRM só muda DEPOIS que a Orkesio
   confirma a edição. Se ela não editar, o CRM continua mostrando o que o
   cliente tem no celular. Um CRM que mostra uma coisa e o cliente tem outra
   deixa de servir de registro — que é metade do valor deste sistema. */
const JANELA_EDICAO = 15 * 60000;

r.patch("/:id/messages/:msgId", async (req, res) => {
  const { text } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ error: "A mensagem não pode ficar vazia." });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const msg = db.prepare("SELECT * FROM messages WHERE id = ? AND lead_id = ?").get(req.params.msgId, lead.id);
  if (!msg) return res.status(404).json({ error: "Mensagem não encontrada nesta conversa." });
  if (msg.direction !== "out") return res.status(400).json({ error: "Só dá para editar mensagem enviada por vocês." });
  if (msg.media_url) return res.status(400).json({ error: "O WhatsApp não deixa editar foto, áudio nem vídeo — apague e mande de novo." });
  if (!msg.wa_id) return res.status(400).json({ error: "Esta mensagem é antiga demais: foi enviada antes de o CRM guardar o identificador do WhatsApp, então não dá para editá-la lá." });

  const idade = Date.now() - msg.created_at;
  if (idade > JANELA_EDICAO)
    return res.status(400).json({ error: `O WhatsApp só deixa editar nos primeiros 15 minutos. Esta tem ${Math.floor(idade / 60000)} minutos.` });

  if (msg.from_user_id && msg.from_user_id !== req.user.id && !supervisiona(req.user))
    return res.status(403).json({ error: "Esta mensagem foi assinada por outra pessoa." });

  try {
    /* Edita pela linha por onde a mensagem SAIU, não pela linha atual da
       conversa. São coisas diferentes desde que existem duas linhas: o cliente
       pode ter migrado para o número pessoal depois, e a instância da casa é a
       única que consegue editar o que a casa mandou. */
    await editMessage({ orgId: lead.org_id, canalId: msg.canal_id || linhaDo(lead),
      messageid: msg.wa_id, text: text.trim() });
  } catch (e) {
    // De propósito: NADA muda no banco quando a edição não sai no WhatsApp.
    return res.status(502).json({ error: "Não consegui editar no WhatsApp — a mensagem continua como está", detail: e.message });
  }

  db.prepare(`UPDATE messages SET body = ?, edited_at = ?, edited_by = ?,
    body_original = COALESCE(body_original, ?) WHERE id = ?`)
    .run(text.trim(), Date.now(), req.user.id, msg.body, msg.id);

  // O texto mudou, e é o texto que move o funil.
  advanceStage(lead.id);
  res.json({ ok: true });
});

/* APAGAR PARA TODOS (15/10/2026, pedido do Ali: "todos tenham a opção de
   apagar a mensagem exatamente como é no WhatsApp").

   As regras do WhatsApp: só o que saiu daqui, e até cerca de 2 dias e meio
   depois de enviada. O cliente passa a ver "Esta mensagem foi apagada".
   Quem apaga: quem enviou, e a supervisão qualquer uma — a mesma régua da
   edição. Mensagem do cliente não se apaga: o CRM é o registro do atendimento.

   Como na edição, NADA muda no banco se o WhatsApp não apagar: CRM dizendo
   "apagada" com a mensagem ainda no celular do cliente seria pior que não
   ter o botão. E no banco ela não some: fica marcada, e a supervisão
   continua podendo ver o que era. */
export const JANELA_APAGAR = 60 * 3600000;
/* LER UM ÁUDIO OU UMA FOTO DA CONVERSA (11/11/2026, services/leitura-midia.js):
   o botão "Transcrever" / "Ler a imagem". Quem pode abrir a conversa pede;
   a leitura fica guardada na mensagem e vale para todo mundo. Pedir de novo
   o que falhou tenta outra vez. */
r.post("/:id/messages/:msgId/ler", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const msg = db.prepare("SELECT id FROM messages WHERE id = ? AND lead_id = ?").get(req.params.msgId, lead.id);
  if (!msg) return res.status(404).json({ error: "Mensagem não encontrada." });
  const r2 = await lerMensagem(msg.id, { userId: req.user.id, forcar: true });
  if (r2.erro) return res.status(422).json({ error: r2.erro });
  res.json({ ok: true, leitura: r2.leitura });
});

r.delete("/:id/messages/:msgId", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const msg = db.prepare("SELECT * FROM messages WHERE id = ? AND lead_id = ?").get(req.params.msgId, lead.id);
  if (!msg) return res.status(404).json({ error: "Mensagem não encontrada nesta conversa." });
  if (msg.apagada_em) return res.status(409).json({ error: "Esta mensagem já foi apagada." });
  if (msg.direction !== "out") return res.status(400).json({ error: "Só dá para apagar mensagem enviada por vocês — a do cliente fica no registro do atendimento." });
  if (msg.from_user_id && msg.from_user_id !== req.user.id && !supervisiona(req.user))
    return res.status(403).json({ error: "Esta mensagem foi enviada por outra pessoa." });
  if (!msg.wa_id) return res.status(400).json({ error: "Esta mensagem não tem o identificador do WhatsApp (antiga, ou o WhatsApp não o devolveu no envio), então não dá para apagá-la lá." });
  const idade = Date.now() - msg.created_at;
  if (idade > JANELA_APAGAR)
    return res.status(400).json({ error: "O WhatsApp só deixa apagar para todos até cerca de 2 dias e meio depois do envio." });

  try {
    // Pela linha por onde a mensagem SAIU (a mesma razão da edição).
    await deleteMessage({ orgId: lead.org_id, canalId: msg.canal_id || linhaDo(lead), messageid: msg.wa_id, toPhone: lead.phone });
  } catch (e) {
    return res.status(502).json({ error: "Não consegui apagar no WhatsApp — a mensagem continua como está", detail: e.message });
  }
  db.prepare("UPDATE messages SET apagada_em = ?, apagada_por = ? WHERE id = ?").run(Date.now(), req.user.id, msg.id);
  res.json({ ok: true });
});

/* Anexos que o CORRETOR manda: áudio gravado, fotos e vídeo.

   Limites combinados com o Ali (30/07/2026): até 10 fotos por envio, 1 vídeo,
   1 áudio. Não é capricho — cada arquivo vira uma requisição para a Orkesio e
   ocupa disco, e disparo em rajada num número não-oficial é o que mais chama
   atenção do WhatsApp.

   O arquivo é guardado primeiro porque a Orkesio envia a partir de uma URL
   pública: sem guardar, não há o que mandar. Como o arquivo fica salvo, ele
   também aparece no balão da conversa, igual ao que o cliente manda. */
const LIMITES = { image: 10, video: 1, audio: 1, document: 5 };
const familia = (mime) => (/^image\//.test(mime) ? "image" : /^video\//.test(mime) ? "video" : /^audio\//.test(mime) ? "audio"
  : ehDocumento(mime) ? "document" : "");
const NOME_FAMILIA = { image: "fotos", video: "vídeo", audio: "áudio", document: "documentos" };

r.post("/:id/anexo", async (req, res) => {
  const { arquivos } = req.body || {};
  if (!Array.isArray(arquivos) || !arquivos.length) return res.status(400).json({ error: "Nenhum arquivo recebido." });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  // Confere os limites antes de gravar qualquer coisa: melhor recusar tudo do
  // que mandar 10 fotos e falhar na 11ª, deixando o envio pela metade.
  const contagem = {};
  for (const a of arquivos) {
    const f = familia(a.mime || "");
    if (!f) return res.status(400).json({ error: `Este tipo de arquivo não pode ser enviado (${a.nome || a.mime || "desconhecido"}). Dá para mandar foto, vídeo, áudio, PDF, Word, Excel, PowerPoint, texto e ZIP.` });
    contagem[f] = (contagem[f] || 0) + 1;
    if (contagem[f] > LIMITES[f])
      return res.status(400).json({ error: `Máximo de ${LIMITES[f]} ${NOME_FAMILIA[f]} por envio.` });
  }

  const firstName = (req.user.name || "").split(" ")[0];
  const enviados = [];
  try {
    for (const [i, a] of arquivos.entries()) {
      const buffer = Buffer.from(String(a.base64 || "").replace(/^data:[^;]+;base64,/, ""), "base64");
      if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
      if (buffer.length > limiteBytes(a.mime))
        return res.status(413).json({ error: `"${a.nome || "arquivo"}" passa do limite de ${Math.round(limiteBytes(a.mime) / 1048576)} MB.` });

      const { url } = await salvar({ buffer, mime: a.mime, prefixo: "conversas" });
      const f = familia(a.mime);
      // "ptt" é o áudio de voz do WhatsApp — aparece como mensagem de voz, e não
      // como arquivo de música anexado.
      const tipoUazapi = f === "audio" ? "ptt" : f;
      // A legenda vai só na primeira: repetida em 10 fotos, vira spam.
      const legenda = i === 0 && req.body.texto ? String(req.body.texto).trim() : "";
      // `bytes` é o mesmo arquivo que acabou de subir: se a Orkesio não
      // conseguir baixar pela URL, ele vai embutido, sem reler nada.
      // Documento leva o NOME: sem ele o cliente recebe "arquivo.pdf" sem saber o que é.
      const docName = f === "document" ? String(a.nome || "documento").replace(/[\r\n\/\\]/g, " ").slice(0, 120) : undefined;
      const envio = await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, type: tipoUazapi, file: url, bytes: buffer, mime: a.mime,
        caption: legenda || undefined, signedBy: legenda ? firstName : undefined, docName });
      enviados.push({ url, mime: a.mime, nome: a.nome || "", legenda, wa_id: envio?.messageid || null });
    }
  } catch (e) {
    // Parte pode ter ido. Registramos o que saiu para a conversa não mentir.
    for (const m of enviados) gravarSaida(lead, req.user, firstName, m);
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message, enviados: enviados.length });
  }

  for (const m of enviados) gravarSaida(lead, req.user, firstName, m);
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(Date.now(), lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, req.user.id); acaoDaCadencia(lead.id, "mensagem", { userId: req.user.id, evidencia: "mensagem enviada pelo CRM" });   // gente atendeu: o robô sai desta conversa
  advanceStage(lead.id);
  res.json({ ok: true, enviados: enviados.length });
});

/* FLUXO MANDADO DA CONVERSA (30/10/2026, lista do Fernando; ver
   services/disparo.js → mandarFluxoNaConversa). Quem pode abrir a conversa
   lista, manda e para. O master não manda fluxo dentro da conta de um cliente. */
const fluxoErro = (res, e) => res.status(e.status || 500).json({ error: e.status ? e.message : "Não deu para mexer no fluxo agora." });
function leadDaConversa(req, res) {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) { res.status(404).json({ error: "Lead não encontrado" }); return null; }
  if (!podeVerLead(req.user, lead)) { res.status(403).json({ error: "Este lead não está com você" }); return null; }
  return lead;
}
r.get("/:id/fluxos", (req, res) => {
  const lead = leadDaConversa(req, res); if (!lead) return;
  try { res.json(fluxosParaConversa(lead.org_id, lead.id)); } catch (e) { fluxoErro(res, e); }
});
r.post("/:id/fluxos", (req, res) => {
  const lead = leadDaConversa(req, res); if (!lead) return;
  const dono = db.prepare("SELECT org_id FROM users WHERE id = ?").get(req.user.id);
  if (req.user.master && dono && dono.org_id !== lead.org_id)
    return res.status(403).json({ error: "O master não manda fluxo dentro da conta de um cliente." });
  try { res.json(mandarFluxoNaConversa(lead.org_id, req.user, lead.id, String(req.body?.fluxo_id || ""),
    { pararAoResponder: req.body?.parar_ao_responder !== false, pararSeEquipe: req.body?.parar_se_equipe !== false })); } catch (e) { fluxoErro(res, e); }
});
r.delete("/:id/fluxos/:execId", (req, res) => {
  const lead = leadDaConversa(req, res); if (!lead) return;
  try { res.json(pararFluxoNaConversa(lead.org_id, lead.id, req.params.execId, req.user)); } catch (e) { fluxoErro(res, e); }
});

/* O ARQUIVO DE UMA MENSAGEM PRONTA (30/10/2026, lista do Fernando). O arquivo
   já está guardado (subiu em Configurações → Mensagens automáticas); aqui ele
   só sai para o cliente, pelo mesmo envio do anexo, e entra na conversa com
   o autor. O texto da mensagem vai à parte, pelo campo, como sempre: assim o
   corretor ainda pode mexer nele antes de mandar. */
r.post("/:id/pronta/:mid", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const m = db.prepare("SELECT * FROM mensagens_rapidas WHERE id = ? AND org_id = ? AND ativo = 1").get(req.params.mid, lead.org_id);
  if (!m) return res.status(404).json({ error: "Mensagem pronta não encontrada." });
  if (!m.midia_url) return res.status(400).json({ error: "Esta mensagem pronta não tem arquivo." });
  const firstName = (req.user.name || "").split(" ")[0];
  const f = familia(m.midia_mime || "");
  if (!f) return res.status(400).json({ error: "Tipo de arquivo não suportado." });
  try {
    const docName = f === "document" ? String(m.midia_nome || "documento").slice(0, 120) : undefined;
    const envio = await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone,
      type: f === "audio" ? "ptt" : f, file: m.midia_url, mime: m.midia_mime, docName });
    gravarSaida(lead, req.user, firstName, { url: m.midia_url, mime: m.midia_mime, nome: m.midia_nome || "", legenda: "", wa_id: envio?.messageid || null });
  } catch (e) {
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message });
  }
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(Date.now(), lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, req.user.id); acaoDaCadencia(lead.id, "mensagem", { userId: req.user.id, evidencia: "mensagem enviada pelo CRM" });
  res.json({ ok: true });
});

/* VÍDEO GRANDE SOBE CRU, NÃO EM base64. (14/09/2026, pedido do Ali: "aumenta
   o limite do vídeo para 150mb".)

   O `/anexo` de cima manda o arquivo como texto (base64) dentro de um JSON —
   e é exatamente esse formato que tornava 150 MB inviável: em base64 vira
   ~200 MB de TEXTO, e o servidor precisa juntar esse texto inteiro na
   memória e rodar `JSON.parse` nele ANTES de fazer qualquer outra coisa.
   Node roda numa thread só: enquanto isso acontece, o processo INTEIRO fica
   ocupado — inclusive o webhook que recebe lead novo, que desiste de
   chamar se demorar. Um corretor subindo um vídeo grande atrasaria a
   entrada de leads da imobiliária inteira.

   Esta rota é separada de propósito, e só ela usa `express.raw()` — como
   middleware de ROTA, não `app.use()` sem caminho (a armadilha que este
   projeto já documentou em 13/08/2026: middleware sem caminho vale para
   TUDO que vem depois). O corpo chega como Buffer puro, nunca vira texto,
   e o servidor só precisa guardá-lo — sem juntar string gigante, sem
   `JSON.parse`.

   O middleware global de corpo grande (`jsonGrande`/`jsonNormal`, em
   `server.js`) só reage a `Content-Type: application/json`; o navegador
   manda este upload como `video/...` puro, então aquele middleware passa
   direto sem tocar no corpo — quem decide o teto aqui é só o
   `express.raw()` logo abaixo, com folga de 5 MB sobre o limite real para
   não cortar um vídeo exatamente no tamanho permitido por causa de
   arredondamento.

   `mime`/`nome`/`legenda` vão na QUERY, não no corpo — aqui o corpo é só o
   arquivo, sem lugar para mais nada.

   150 MB é o que foi pedido, NÃO uma garantia de entrega: o WhatsApp tem
   limite PRÓPRIO para mensagem do tipo "vídeo", que não temos como saber
   de antemão. Se a Orkesio recusar por tamanho do lado dela, a resposta
   chega como erro de verdade (`sendMedia` repassa a mensagem do provedor),
   nunca como silêncio — é a mesma diferença de sempre entre "não sei se
   coube" e "não coube, e aqui está o porquê". */
r.post("/:id/anexo/video", express.raw({ limit: `${LIMITE_VIDEO_MB + 5}mb`, type: () => true }), async (req, res) => {
  const mime = String(req.query.mime || "video/mp4");
  if (!ehVideo(mime)) return res.status(400).json({ error: "Esta rota é só para vídeo." });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
  if (buffer.length > limiteVideoBinario())
    return res.status(413).json({ error: `O vídeo passa do limite de ${LIMITE_VIDEO_MB} MB.` });

  const nome = String(req.query.nome || "video.mp4").replace(/[\r\n]/g, "").slice(0, 200);
  const legenda = req.query.legenda ? String(req.query.legenda).trim() : "";
  const firstName = (req.user.name || "").split(" ")[0];

  /* HEVC (o padrão do iPhone) VIRA H.264 AQUI, antes de salvar e de mandar
     pro WhatsApp. (14/09/2026, pedido do Ali: "o vídeo... é em formato
     HEVC e não tá carregando".) O CRM sempre aceitou o arquivo — o filtro
     é "começa com video/", não o codec por dentro —, e quem recusava era
     o WhatsApp, do outro lado, em silêncio: ele só entende vídeo em
     H.264/AAC. Ver `services/video.js`: só converte quando o codec não é
     h264, então a maioria dos vídeos (Android, iPhone em "Mais
     compatível") passa direto, sem gastar o tempo da conversão à toa. */
  let bufferFinal = buffer, mimeFinal = mime, nomeFinal = nome, convertido = false;
  try {
    const processado = await garantirH264(buffer);
    bufferFinal = processado.buffer; mimeFinal = processado.mime; convertido = processado.convertido;
    // O nome muda de extensão junto com o conteúdo — um arquivo ".mov" com
    // H.264 por dentro confundiria quem baixasse e tentasse abrir depois.
    if (convertido) nomeFinal = nome.replace(/\.\w+$/, "") + ".mp4";
  } catch (e) {
    return res.status(422).json({ error: e.message });
  }

  let resultado;
  try {
    const { url } = await salvar({ buffer: bufferFinal, mime: mimeFinal, prefixo: "conversas" });
    // `bytes` é o mesmo arquivo que acabou de subir: se a Orkesio não
    // conseguir baixar pela URL, ele vai embutido, sem reler nada.
    const envio = await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, type: "video", file: url, bytes: bufferFinal, mime: mimeFinal,
      caption: legenda || undefined, signedBy: legenda ? firstName : undefined });
    resultado = { url, mime: mimeFinal, nome: nomeFinal, legenda, wa_id: envio?.messageid || null };
  } catch (e) {
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message });
  }

  gravarSaida(lead, req.user, firstName, resultado);
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(Date.now(), lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, req.user.id); acaoDaCadencia(lead.id, "mensagem", { userId: req.user.id, evidencia: "mensagem enviada pelo CRM" });   // gente atendeu: o robô sai desta conversa
  advanceStage(lead.id);
  res.json({ ok: true, enviados: 1, convertido });
});

/* BAIXAR UM ANEXO DA CONVERSA. (14/09/2026, relatado pelo Ali: o botão de
   baixar estava abrindo o arquivo em outra aba em vez de baixar.)

   O botão fazia `fetch()` direto na URL pública do arquivo — funciona no
   disco (mesma origem do CRM), mas metade das contas guarda no Cloudflare
   R2, que é OUTRO domínio. Link cross-origin sem o R2 mandar cabeçalho de
   CORS faz o navegador BLOQUEAR o fetch antes do JS conseguir ler a
   resposta — o `catch` engolia o erro e caía no `window.open`, exatamente o
   "abre numa aba" que o Ali viu, para foto, áudio E documento ao mesmo tempo
   (todos passam pelo mesmo `BotaoBaixar`).

   O conserto é o navegador nunca falar direto com o R2: ele baixa DESTA
   rota, que é sempre a mesma origem do CRM — CORS não existe entre a página
   e o próprio servidor dela — e É O SERVIDOR quem busca o arquivo, com
   `bytesDoArquivo`, que já sabe ler do disco ou do R2 (foi escrita para o
   envio ao WhatsApp, pelo mesmo motivo: não depender de a URL pública estar
   alcançável). */
r.get("/:id/anexo/:messageId/baixar", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const msg = db.prepare("SELECT * FROM messages WHERE id = ? AND lead_id = ?")
    .get(req.params.messageId, lead.id);
  if (!msg || !msg.media_url) return res.status(404).json({ error: "Arquivo não encontrado." });

  const nome = (msg.media_name || "arquivo").replace(/[\r\n"]/g, "");
  try {
    // `bytesParaBaixar` tenta a chave (disco/R2) e cai para a URL pública se
    // a leitura pela API falhar (21/09/2026) — ver o comentário na função.
    const buffer = await bytesParaBaixar(msg.media_url);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", msg.media_mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${nome}"`);
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } catch (e) {
    console.error("[anexo] baixar falhou para lead", lead.id, "mensagem", msg.id, "—", e.message);
    res.status(502).json({ error: "Não consegui buscar o arquivo para baixar." });
  }
});

// Localização de onde o corretor está agora (GPS do celular). Vai como ponto no
// mapa, não como link — o cliente abre direto no aplicativo de mapas dele.
r.post("/:id/localizacao", async (req, res) => {
  const { latitude, longitude } = req.body || {};
  const lat = Number(latitude), lon = Number(longitude);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return res.status(400).json({ error: "Coordenadas inválidas." });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const firstName = (req.user.name || "").split(" ")[0];
  try {
    await sendLocation({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, latitude: lat, longitude: lon, name: nomeNoMapa(lead, firstName) });
  } catch (e) {
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message });
  }

  const now = Date.now();
  db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at,canal_id)
    VALUES (?,?,?,?,?,?,?,?)`).run("m_" + randomUUID(), lead.id, "out", req.user.id, firstName,
      `📍 Localização enviada (https://maps.google.com/?q=${lat},${lon})`, now, linhaDo(lead));
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(now, lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, req.user.id); acaoDaCadencia(lead.id, "mensagem", { userId: req.user.id, evidencia: "mensagem enviada pelo CRM" });   // gente atendeu: o robô sai desta conversa
  res.json({ ok: true });
});

/* O eco chegou antes e já gravou esta mensagem (mesmo id do WhatsApp) como
   "Enviada pelo WhatsApp": em vez de falhar ou duplicar, a linha que já existe
   passa a ser a do CRM, com o autor certo. */
function gravarOuAssumirEco(waId, { user, firstName, body, replyTo = null }, inserir) {
  try { inserir(); }
  catch (e) {
    if (!waId || !/UNIQUE/i.test(e.message)) throw e;
    db.prepare(`UPDATE messages SET from_user_id = ?, from_name = ?, body = ?, reply_to = COALESCE(?, reply_to)
      WHERE direction = 'out' AND wa_id = ?`).run(user.id, firstName, body, replyTo, waId);
  }
}

/* ARQUIVO MANDADO PELO CRM SEM UMA REQUISIÇÃO NA MÃO (07/11/2026): a
   mensagem agendada com foto ou áudio. É o mesmo envio do anexo da conversa
   (sendMedia + gravar na conversa + primeira resposta + robô sai), num lugar
   que o batimento das agendadas consegue chamar. O arquivo já está guardado:
   os bytes vão junto, para a Orkesio não depender de baixar a URL. */
export async function enviarArquivoDoCrm({ user, lead, url, mime, nome = "", legenda = "" }) {
  const firstName = (user.name || "").split(" ")[0];
  const f = familia(mime || "");
  if (!f) throw new Error("Tipo de arquivo que não pode ser enviado.");
  let bytes = null;
  try { const b = await bytesParaBaixar(url); bytes = Buffer.isBuffer(b) ? b : (b && Buffer.isBuffer(b.buffer) ? b.buffer : null); } catch (e) { bytes = null; }
  // Áudio não tem legenda no WhatsApp: o texto sai depois, como mensagem.
  const leg = f === "audio" ? "" : String(legenda || "").trim();
  const docName = f === "document" ? String(nome || "documento").replace(/[\r\n\/\\]/g, " ").slice(0, 120) : undefined;
  const envio = await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, type: f === "audio" ? "ptt" : f,
    file: url, bytes: bytes || undefined, mime, caption: leg || undefined, signedBy: leg ? firstName : undefined, docName });
  gravarSaida(lead, user, firstName, { url, mime, nome, legenda: leg, wa_id: envio?.messageid || null });
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(Date.now(), lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, user.id); acaoDaCadencia(lead.id, "mensagem", { userId: user.id, evidencia: "mensagem enviada pelo CRM" });
  if (f === "audio" && String(legenda || "").trim()) await enviarTextoDoCrm({ user, lead, text: String(legenda).trim() });
}

function gravarSaida(lead, user, firstName, m) {
  const rotulo = /^image\//.test(m.mime) ? "Foto" : /^video\//.test(m.mime) ? "Vídeo" : /^audio\//.test(m.mime) ? "Áudio" : (m.nome || "Arquivo");
  gravarOuAssumirEco(m.wa_id, { user, firstName, body: m.legenda || rotulo }, () =>
    db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,media_url,media_mime,media_name,wa_id,created_at,canal_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run("m_" + randomUUID(), lead.id, "out", user.id, firstName,
        m.legenda || rotulo, m.url, m.mime, m.nome || null, m.wa_id || null, Date.now(), linhaDo(lead)));
}

/* Monta a apresentação do imóvel do jeito que o cliente quer ler: o essencial
   primeiro, sem jargão interno. Comissão e captador NUNCA entram aqui.

   A CONSTRUTORA/CONSTRUTOR TAMBÉM NÃO. (21/09/2026, pedido do Ali: "não
   envie automaticamente a construtora ou o construtor... que seja apenas
   uma informação interna da imobiliária".) `construtor` é dado de
   CAPTAÇÃO — quem a imobiliária negociou o empreendimento, útil para o
   corretor e o gestor identificarem o imóvel internamente — nunca foi
   pensado para o cliente ler. Escrito no WhatsApp, ele dá ao lead um nome
   e um caminho para pular a imobiliária e negociar direto com a
   construtora, o oposto do que a captação existe para proteger. O campo
   continua existindo e aparecendo nas telas internas (busca, formulário
   de captação, ficha do produto) — só não entra mais no texto que sai
   para fora.

   Esta função é o ÚNICO lugar que monta o texto que vai pro cliente
   (`POST /leads/:id/produto`, a única rota que manda um produto pelo
   WhatsApp) — não há uma segunda cópia por imobiliária nem um jeito de
   configurar isso por conta. Por ser código compartilhado, e não um dado
   gravado por lead ou por organização, o conserto vale IMEDIATAMENTE para
   toda conta existente e futura, sem tocar em nenhum lead, mensagem ou
   produto já cadastrado — a identidade de cada lead, de cada imobiliária,
   fica exatamente como estava. */
export function textoDoProduto(p) {
  const moeda = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: p.moeda === "USD" ? "USD" : "BRL", maximumFractionDigits: 0 });
  const lista = (v) => { try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
  const linhas = [`*${p.titulo}*`];
  const local = [p.bairro, p.cidade].filter(Boolean).join(" · ");
  if (local) linhas.push(`📍 ${local}`);
  if (p.tipo === "casa") {
    const comodos = [p.quartos && `${p.quartos} quarto(s)`, p.suites && `${p.suites} suíte(s)`, p.banheiros && `${p.banheiros} banheiro(s)`,
      p.vagas && `${p.vagas} vaga(s)`].filter(Boolean).join(" · ");
    if (comodos) linhas.push(`🛏 ${comodos}`);
    if (p.area_util) linhas.push(`📐 ${Number(p.area_util).toLocaleString("pt-BR")} m² de área construída`);
  }
  if (p.metragem) linhas.push(`📐 ${Number(p.metragem).toLocaleString("pt-BR")} m² de terreno`);
  // Até seis destaques da ficha: o suficiente para despertar interesse sem virar lista de compras.
  const destaques = lista(p.caracteristicas).map(x => ROTULO_CARACTERISTICA[x]).filter(Boolean).slice(0, 6);
  if (destaques.length) linhas.push(`✨ ${destaques.join(" · ")}`);
  if (p.finalidade !== "aluguel") {
    if (p.modalidade) linhas.push(`🏡 Aceita: ${p.modalidade}`);
    else if (p.morar_bem) linhas.push("🏡 Faz parte do programa Morar Bem Pernambuco");
  }
  const negocio = lista(p.pagamentos).filter(x => x === "permuta" || x === "veiculo").map(x => ROTULO_PAGAMENTO[x]);
  if (negocio.length && p.finalidade !== "aluguel") linhas.push(`🤝 ${negocio.join(" · ")}`);
  const garantias = lista(p.garantias).map(x => ROTULO_GARANTIA[x]).filter(Boolean);
  if (garantias.length && p.finalidade === "aluguel") linhas.push(`🔑 Garantias: ${garantias.join(", ")}`);
  if (p.valor) linhas.push(`💰 ${moeda(p.valor)}${p.finalidade === "aluguel" ? "/mês" : ""}`);
  if (p.finalidade !== "aluguel" && p.valor_aluguel > 0) linhas.push(`🔑 Também para alugar: ${moeda(p.valor_aluguel)}/mês`);
  if (p.condominio) linhas.push(`🏢 Condomínio: ${moeda(p.condominio)}/mês`);
  if (p.tour_url) linhas.push(`🎥 Tour virtual: ${p.tour_url}`);
  /* A descrição do anúncio é o texto escrito para o cliente. As observações
     são internas desde 25/11/2026 ("dono aceita 10% abaixo" não pode sair no
     WhatsApp) — só vão quando o imóvel ainda não tem descrição, que é como
     todo cadastro antigo foi escrito. */
  if (p.descricao && String(p.descricao).trim()) linhas.push("", String(p.descricao).trim().slice(0, 1500));
  else if (p.observacoes) linhas.push("", p.observacoes);
  return linhas.join("\n");
}

/* O FORMATO DO ENVIO (27/11/2026, protótipo CETRO). "resumido" manda só o
   nome, o lugar, o essencial e o valor — para quem já conhece o imóvel. O
   link do site vai quando o site está ligado e o corretor marca. A unidade
   (empreendimento/loteamento) leva a identificação, o preço e o FLUXO DE
   PAGAMENTO calculado no servidor — só da unidade disponível. */
export function textoResumido(p) {
  const moeda = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: p.moeda === "USD" ? "USD" : "BRL", maximumFractionDigits: 0 });
  const l = [`*${p.titulo}*`];
  const local = [p.bairro, p.cidade].filter(Boolean).join(" · ");
  if (local) l.push(`📍 ${local}`);
  const ess = [p.tipo === "casa" && p.quartos && `${p.quartos} quarto(s)`, p.area_util ? `${Number(p.area_util).toLocaleString("pt-BR")} m²` : p.metragem ? `${Number(p.metragem).toLocaleString("pt-BR")} m²` : null].filter(Boolean);
  if (ess.length) l.push(`🏠 ${ess.join(" · ")}`);
  if (p.valor) l.push(`💰 ${moeda(p.valor)}${p.finalidade === "aluguel" ? "/mês" : ""}`);
  if (p.finalidade !== "aluguel" && p.valor_aluguel > 0) l.push(`🔑 Também para alugar: ${moeda(p.valor_aluguel)}/mês`);
  return l.join("\n");
}
export function textoDaUnidade(u) {
  const moeda = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: u.moeda === "USD" ? "USD" : "BRL", maximumFractionDigits: 0 });
  const nome = [u.bloco, u.identificacao].filter(Boolean).join(" · ");
  const l = [`🏢 Unidade ${nome}${u.tipologia ? ` (${u.tipologia})` : ""}${u.area ? ` · ${Number(u.area).toLocaleString("pt-BR")} m²` : ""}`];
  if (u.preco) l.push(`💰 ${moeda(u.preco)}`);
  const f = u.fluxo || {};
  const parte = (k, nomeP) => {
    const x = f[k]; if (!x || !x.pct) return;
    const pct = String(x.pct).replace(".", ",") + "%";
    l.push(x.qtd ? `• ${nomeP}: ${pct} em ${x.qtd}x${x.parcela ? ` de ${moeda(x.parcela)}` : ""}` : `• ${nomeP}: ${pct}${x.valor ? ` (${moeda(x.valor)})` : ""}`);
  };
  if (Object.keys(f).length) {
    l.push("Fluxo de pagamento:");
    parte("sinal", "Sinal"); parte("mensais", "Mensais"); parte("reforcos", "Reforços"); parte("chaves", "Chaves"); parte("financiar", "Saldo a financiar");
  }
  return l.join("\n");
}

// Envia o imóvel para o lead: texto + fotos + vídeo, conforme o corretor marcar.
// A localização é opcional DE PROPÓSITO — mandar endereço sem querer é o tipo de
// erro que não dá para desfazer no WhatsApp.
r.post("/:id/produto", async (req, res) => {
  const { produto_id, fotos = true, video = false, localizacao = false, fotos_ids, formato = "completo", link_site = false, unidade_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });

  const p = db.prepare("SELECT * FROM produtos WHERE id = ? AND org_id = ?").get(produto_id, req.user.org_id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado" });

  const firstName = (req.user.name || "").split(" ")[0];
  const midias = db.prepare("SELECT id,tipo,url,chave FROM produto_midias WHERE produto_id=? ORDER BY ordem").all(p.id);

  /* Quais fotos vão. Sem `fotos_ids` continua indo o anúncio inteiro, que é o
     que já acontecia e o que o corretor faz na maior parte das vezes.

     Com a lista, vão só as escolhidas — o captador sobe dez fotos do
     empreendimento e o corretor quer mandar as três do apartamento que
     interessa àquele cliente. Mandar as dez é o jeito rápido de o cliente
     parar de olhar.

     A ordem é sempre a do anúncio, não a da escolha: a primeira foto é a capa
     que o captador definiu, e é ela que leva a legenda. */
  const escolhidas = Array.isArray(fotos_ids) ? new Set(fotos_ids.map(String)) : null;
  const fotosParaEnviar = midias.filter(m => m.tipo === "foto" &&
    (!escolhidas || escolhidas.has(String(m.id))));
  let texto = formato === "resumido" ? textoResumido(p) : textoDoProduto(p);
  let unidade = null;
  if (unidade_id) {
    unidade = unidadesDo(p.id).find(u => u.id === String(unidade_id));
    if (!unidade) return res.status(404).json({ error: "Unidade não encontrada neste imóvel." });
    if (unidade.status !== "disponivel") return res.status(409).json({ error: "Esta unidade não está disponível." });
    texto += "\n\n" + textoDaUnidade(unidade);
  }
  if (link_site) {
    const caminho = caminhoDoImovel(lead.org_id, p);
    if (caminho && p.publicar_site !== 0 && p.status === "ativo") {
      const base = String(process.env.APP_URL || "").replace(/\/+$/, "");
      const url = /^https?:/.test(caminho) ? caminho : base ? base + caminho : null;
      if (url) texto += `\n\n🌐 Veja no site: ${url}`;
    }
  }
  if (localizacao && p.maps_url) texto += `\n\n📍 Localização: ${p.maps_url}`;

  try {
    await sendText({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, text: texto, signedBy: firstName });
    /* A foto do catálogo já está guardada, então aqui não temos o arquivo em
       mãos. `bytes` é uma função: só lê do disco/R2 se a URL falhar — assim o
       envio normal continua tão leve quanto era. */
    if (fotos) for (const m of fotosParaEnviar)
      await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, type: "image", file: m.url,
        bytes: () => bytesDoArquivo(m.chave), mime: mimeDaUrl(m.url) });
    if (video) for (const m of midias.filter(m => m.tipo === "video"))
      await sendMedia({ orgId: lead.org_id, canalId: linhaDo(lead), toPhone: lead.phone, type: "video", file: m.url,
        bytes: () => bytesDoArquivo(m.chave), mime: mimeDaUrl(m.url) });
  } catch (e) {
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message });
  }

  const now = Date.now();
  /* O registro na conversa diz QUANTAS fotos foram quando não foram todas.
     Sem isso, olhando o histórico dois dias depois, ninguém sabe se o cliente
     viu o anúncio inteiro ou três fotos escolhidas — e é essa a diferença que
     explica por que ele não se animou. */
  const todasAsFotos = midias.filter(m => m.tipo === "foto").length;
  const parcial = fotos && fotosParaEnviar.length > 0 && fotosParaEnviar.length < todasAsFotos;
  const registro = `[Imóvel enviado] ${p.titulo}`
    + (unidade ? ` · unidade ${[unidade.bloco, unidade.identificacao].filter(Boolean).join(" ")}` : "")
    + (formato === "resumido" ? " (resumido)" : "")
    + (parcial ? ` (${fotosParaEnviar.length} de ${todasAsFotos} fotos)` : "")
    + (localizacao && p.maps_url ? " (com localização)" : "");
  db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at,canal_id)
    VALUES (?,?,?,?,?,?,?,?)`).run("m_" + randomUUID(), lead.id, "out", req.user.id, firstName, registro, now, linhaDo(lead));
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(now, lead.id);
  pararPorGente(lead.id); fluxosAoEquipeEscrever(lead.id); aoFalarComOCliente(lead.id, req.user.id); acaoDaCadencia(lead.id, "mensagem", { userId: req.user.id, evidencia: "mensagem enviada pelo CRM" });   // gente atendeu: o robô sai desta conversa
  // Guarda como imóvel de interesse, se ainda não houver outro marcado.
  if (!lead.produto_id) db.prepare("UPDATE leads SET produto_id = ? WHERE id = ?").run(p.id, lead.id);

  advanceStage(lead.id);
  res.json({ ok: true, enviadas: (fotos ? fotosParaEnviar.length : 0) + (video ? midias.filter(m => m.tipo === "video").length : 0) });
});

// Imóvel de interesse do lead (opcional, marcado pelo corretor na ficha).
r.patch("/:id/interesse", (req, res) => {
  const { produto_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVerLead(req.user, lead))
    return res.status(403).json({ error: "Este lead não está com você" });
  // Só imóvel desta conta (25/11/2026: o campo passou a ser editável na ficha).
  if (produto_id && !db.prepare("SELECT 1 FROM produtos WHERE id = ? AND org_id = ?").get(String(produto_id), lead.org_id))
    return res.status(400).json({ error: "Imóvel não encontrado no catálogo." });
  db.prepare("UPDATE leads SET produto_id = ? WHERE id = ?").run(produto_id || null, lead.id);
  res.json({ ok: true });
});

/* A CONVERSA SUGERE UMA ETAPA — E NÃO MOVE NADA.

   Isto já foi `advanceStage`, e movia o lead sozinho quando a palavra da etapa
   aparecia na conversa. Saiu a pedido do Ali (26/08/2026), e o motivo não é a
   regra ter errado muito: é que ela e a gestão escreviam no MESMO lugar. O
   funil andava pela palavra, a pessoa corrigia na mão, a palavra aparecia de
   novo na mensagem seguinte e empurrava outra vez — e no fim ninguém sabia
   dizer, olhando o relatório, qual etapa era leitura de gente e qual era
   palpite de regex. Número que ninguém reconhece não sustenta reunião.

   A leitura continua: é de graça, é instantânea e acerta quando a palavra é
   dita mesmo. Só que agora ela vira RECOMENDAÇÃO, guardada ao lado do lead, e
   quem grava a etapa é uma pessoa no botão — pela rota manual de sempre, com
   `motivo='mao'`. É a mesma regra que já valia para a etapa lida pela IA: a
   máquina lê, quem escreve é gente.

   Nunca lança: é chamada de dentro de webhook e de envio de mensagem, e
   sugestão que falha não pode derrubar a entrada de lead. */
export function sugerirEtapa(leadId) {
  try {
    const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(leadId);
    if (!lead) return;
    /* As palavras-chave são de venda de imóvel ("documentação" → Pasta,
       "visita" → Agendamento). No ambiente interno do CETRO elas apontariam
       para etapas que o funil dele não tem. */
    // A conta de empreendimento (services/lotes.js) tem o funil da venda de lote, sem Pasta nem Aprovação.
    // O correspondente (services/kit-cca.js) tem funis de crédito: as palavras são do funil imobiliário.
    // Conta de outro ramo (services/kit-negocio.js): as palavras são de imóvel.
    const o = db.prepare("SELECT tipo, empreendimento, correspondente, negocio FROM orgs WHERE id = ?").get(lead.org_id);
    if (o?.tipo === "interna" || o?.empreendimento || o?.correspondente || o?.negocio) return;
    const msgs = db.prepare("SELECT direction,body FROM messages WHERE lead_id = ? ORDER BY created_at ASC").all(leadId);
    const sugerida = inferStage(lead.stage, msgs);
    /* `inferStage` só anda para a frente, então "igual à atual" quer dizer que
       não há nada a recomendar. Nesse caso a sugestão antiga é limpa — deixá-la
       na tela depois de a pessoa já ter movido o lead seria pedir a mesma
       confirmação duas vezes. */
    if (sugerida === lead.stage) {
      if (lead.sugestao_etapa)
        db.prepare("UPDATE leads SET sugestao_etapa=NULL, sugestao_de=NULL, sugestao_em=NULL WHERE id=?").run(leadId);
      return;
    }
    db.prepare("UPDATE leads SET sugestao_etapa=?, sugestao_de=?, sugestao_em=? WHERE id=?")
      .run(sugerida, lead.stage, Date.now(), leadId);
  } catch (e) {
    console.warn("[etapa] não consegui sugerir para", leadId, e.message);
  }
}

/* Nome antigo, mantido porque o webhook e as rotas de envio o chamam em quatro
   lugares. Aponta para a versão que NÃO move — se algum caminho voltar a
   chamar `advanceStage` esperando que ele mova, ele vai apenas sugerir. */
export const advanceStage = sugerirEtapa;

export default r;
