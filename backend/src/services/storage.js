// Armazenamento de arquivos (fotos e vídeos dos imóveis) com dois modos:
//
//   disco — padrão. Grava no volume da hospedagem e serve por /arquivos/...
//           Funciona hoje, sem contratar nada. Bom para fotos; vídeo grande
//           enche o volume rápido.
//   r2    — Cloudflare R2. Liga sozinho quando as variáveis R2_* existirem.
//           É o modo definitivo: barato, sem limite prático e fora do servidor.
//
// A troca de um para o outro não muda nada no resto do código: quem chama
// só conhece salvar() e apagar().

import { mkdir, writeFile, unlink, readFile } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";

const raiz = path.dirname(fileURLToPath(import.meta.url));
// Ao lado do banco: se o DB está no volume, os arquivos também ficam.
const PASTA = process.env.UPLOAD_DIR ||
  (process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), "uploads")
                       : path.join(raiz, "..", "..", "uploads"));

/* Limpa o que quase sempre vem junto quando alguém cola a chave no painel da
   hospedagem: espaço sobrando, aspas e os sinais < > que a gente usa em
   instrução para dizer "coloque seu valor aqui". Uma chave com um `<` na
   frente é recusada pela Cloudflare com um erro que não explica nada — melhor
   aceitar e avisar (ver conferirR2) do que quebrar em silêncio. */
const limpar = (v) => String(v ?? "").trim().replace(/^["'<]+|["'>]+$/g, "").trim();

const CRU = {
  conta: process.env.R2_ACCOUNT_ID,
  chave: process.env.R2_ACCESS_KEY_ID,
  segredo: process.env.R2_SECRET_ACCESS_KEY,
  bucket: process.env.R2_BUCKET,
  publico: process.env.R2_PUBLIC_URL,
};
const R2 = {
  conta: limpar(CRU.conta),
  chave: limpar(CRU.chave),
  segredo: limpar(CRU.segredo),
  bucket: limpar(CRU.bucket),
  publico: limpar(CRU.publico).replace(/\/$/, ""),
};
export const usandoR2 = () => !!(R2.conta && R2.chave && R2.segredo && R2.bucket && R2.publico);
export const modoArmazenamento = () => (!usandoR2() ? "disco da hospedagem"
  : (estadoPublicoR2 && estadoPublicoR2.ok === false)
    ? "disco da hospedagem (o R2 está configurado, mas o endereço público dele não abre)"
    : "Cloudflare R2");

/* Conferência das variáveis do R2, para o painel de integrações.

   Existe porque "não funciona" no R2 é sempre erro de digitação, e o erro que
   a Cloudflare devolve não diz qual campo está errado. Aqui a gente diz.

   NUNCA devolve o valor de nada — só o diagnóstico. Este endereço é público. */
const VARS = [
  { env: "R2_ACCOUNT_ID", campo: "conta", ajuda: "São 32 caracteres (números e letras de a-f). Está na página do R2, no quadro Account ID — ou no meio do endereço do navegador: dash.cloudflare.com/AQUI/r2/overview." },
  { env: "R2_ACCESS_KEY_ID", campo: "chave", ajuda: "É o Access Key ID que a Cloudflare mostrou ao criar o token do R2." },
  { env: "R2_SECRET_ACCESS_KEY", campo: "segredo", ajuda: "É o Secret Access Key, mostrado uma única vez ao criar o token. Se perdeu, crie outro token." },
  { env: "R2_BUCKET", campo: "bucket", ajuda: "O nome exato do bucket, como aparece na lista do R2." },
  { env: "R2_PUBLIC_URL", campo: "publico", ajuda: "O endereço público do bucket, começando com https://. Ou o domínio que você ligou em Settings > Custom Domains, ou o pub-xxxx.r2.dev de Public Development URL." },
];

export function conferirR2() {
  const problemas = [];
  const campos = {};

  for (const { env, campo, ajuda } of VARS) {
    const cru = CRU[campo];
    // A barra no fim da URL pública é legítima — comparamos antes de tirá-la,
    // senão ela vira falso alarme de "valor sujo".
    const val = campo === "publico" ? limpar(cru) : R2[campo];
    if (!val) {
      campos[env] = "faltando";
      problemas.push(`${env} está vazia. ${ajuda}`);
      continue;
    }
    campos[env] = "preenchida";
    if (String(cru).trim() !== val)
      problemas.push(`${env} veio com aspas, espaço ou os sinais < > em volta. Eu limpei para funcionar, mas corrija no painel: o valor vai sozinho, sem nada em volta.`);
  }

  // Erros de campo trocado — os que mais custaram tempo na instalação.
  if (R2.conta) {
    if (/^cfat[_-]/i.test(R2.conta))
      problemas.push("R2_ACCOUNT_ID está com o ID do TOKEN (começa com cfat_), não com o ID da CONTA. " + VARS[0].ajuda);
    /* O endpoint inteiro colado no lugar do Account ID. A tela do R2 mostra os
       dois juntos ("Use this S3 endpoint: https://<conta>.r2.cloudflarestorage.com"),
       e o endereço é o que parece mais com "a configuração". O sintoma é feio e
       não aponta para cá: a conexão TLS é recusada com "SSL alert number 40",
       porque o endereço montado fica com o endpoint duas vezes. */
    else if (/^https?:\/\//i.test(R2.conta) || R2.conta.includes("/") || /r2\.cloudflarestorage\.com/i.test(R2.conta))
      problemas.push("R2_ACCOUNT_ID está com o ENDEREÇO do R2, não com o ID da conta. O sistema monta o endereço sozinho — aqui vai só o identificador. " + VARS[0].ajuda);
    else if (R2.conta.includes("."))
      problemas.push("R2_ACCOUNT_ID tem ponto, e um Account ID não tem. Parece que veio um pedaço do endereço junto. " + VARS[0].ajuda);
    else if (!/^[0-9a-f]{32}$/i.test(R2.conta))
      problemas.push(`R2_ACCOUNT_ID tem ${R2.conta.length} caracteres e o esperado são 32 (números e letras de a-f). ` + VARS[0].ajuda);
    /* O Access Key ID colado nos DOIS campos (05/10/2026, backup com "SSL alert
       number 40"). Os dois têm a mesma forma — 32 caracteres de 0-9 e a-f —,
       então a conferência de formato passa, e o endereço montado vira o de uma
       conta que não existe: a Cloudflare recusa a conexão antes de olhar a
       chave, e o erro não diz qual campo. */
    else if (R2.chave && R2.conta.toLowerCase() === R2.chave.toLowerCase())
      problemas.push("R2_ACCOUNT_ID está igual ao R2_ACCESS_KEY_ID — o mesmo valor foi colado nos dois. O Account ID é outro número: " + VARS[0].ajuda);
  }
  /* AS DUAS CHAVES TÊM FORMA FIXA, e conferi-la aqui evita a pior mensagem
     possível: "o R2 não reconheceu a chave", que manda procurar defeito sem
     dizer onde. As credenciais do S3 do R2 são derivadas do token:

       R2_ACCESS_KEY_ID     = 32 caracteres hexadecimais (o ID do token)
       R2_SECRET_ACCESS_KEY = 64 caracteres hexadecimais

     Os dois erros que essa conferência pega, e que custam uma tarde cada:

     1. colar o TOKEN da API do Cloudflare (aquele texto de ~40 caracteres com
        hífen e sublinhado) no lugar do Access Key ID. Acontece porque a tela
        do Cloudflare mostra os dois juntos, e o token é o que fica em destaque;
     2. colar o segredo pela metade. Ele tem 64 caracteres e sai numa caixinha
        que rola — selecionar com o mouse corta o fim, e o R2 recusa com a
        mesma cara de "chave errada".

     NUNCA imprime o valor: esta rota é pública. Só o tamanho e a forma. */
  const chaveOk = (v) => /^[0-9a-f]{32}$/i.test(v);
  if (R2.chave && !chaveOk(R2.chave)) {
    if (/^[A-Za-z0-9_-]{35,}$/.test(R2.chave) && /[-_]/.test(R2.chave))
      problemas.push("R2_ACCESS_KEY_ID parece ser o TOKEN da API do Cloudflare, não o Access Key ID do R2. Na tela em que o token foi criado, o Access Key ID é o campo de 32 caracteres (só números e letras de a-f).");
    else
      problemas.push(`R2_ACCESS_KEY_ID tem ${R2.chave.length} caracteres; o esperado são 32 (só números e letras de a-f). Copie de novo o Access Key ID, inteiro.`);
  }
  if (R2.segredo && !/^[0-9a-f]{64}$/i.test(R2.segredo)) {
    if (/^[0-9a-f]+$/i.test(R2.segredo) && R2.segredo.length < 64)
      problemas.push(`R2_SECRET_ACCESS_KEY tem ${R2.segredo.length} caracteres; o esperado são 64. Ele provavelmente foi cortado ao copiar — o campo rola, e a seleção com o mouse perde o fim. Se o token já foi fechado, o segredo não aparece mais: crie outro token.`);
    else
      problemas.push("R2_SECRET_ACCESS_KEY não tem a cara de um Secret Access Key do R2 (64 caracteres, só números e letras de a-f). Confira se não trocou de campo.");
  }

  if (R2.publico && !/^https?:\/\//i.test(R2.publico))
    problemas.push("R2_PUBLIC_URL precisa começar com https://.");
  if (R2.bucket && /[^a-z0-9.-]/.test(R2.bucket))
    problemas.push("R2_BUCKET tem caractere estranho (espaço, maiúscula ou acento). Copie o nome exato da lista de buckets.");

  return {
    ligado: usandoR2(),
    campos,
    problemas,
    tudo_certo: usandoR2() && problemas.length === 0,
  };
}

// Cadastro de imóveis: só foto e vídeo. É esta lista que `tipoPermitido` guarda.
const EXTENSOES = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
  "video/mp4": ".mp4", "video/quicktime": ".mov",
};
// O que chega do cliente pelo WhatsApp é mais variado: áudio de voz e a papelada
// da pasta (RG, comprovante de renda). Vale para guardar e exibir na conversa,
// mas NÃO libera esses tipos no catálogo de imóveis — são listas separadas.
const EXTENSOES_RECEBIDAS = {
  ...EXTENSOES,
  "image/gif": ".gif", "video/3gpp": ".3gp", "video/webm": ".webm",
  // audio/webm é o que o navegador do Android grava; audio/mp4, o do iPhone.
  // Sem os dois, o áudio gravado no CRM não teria extensão e não tocaria.
  "audio/ogg": ".ogg", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/amr": ".amr",
  "audio/wav": ".wav", "audio/webm": ".webm",
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "text/plain": ".txt",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/rtf": ".rtf",
  "text/csv": ".csv",
  "application/zip": ".zip",
};
/* DOCUMENTO QUE A EQUIPE MANDA NA CONVERSA (27/10/2026, relato de cliente: "não
   consigo enviar arquivo pelo chat"). Até aqui o clipe só tinha foto, vídeo e
   áudio, e o servidor recusava o resto — contrato, simulação, ficha do imóvel
   em PDF não tinham por onde sair. A lista é FECHADA de propósito: executável
   ou página HTML não entram (o arquivo fica num endereço do CRM). */
export const DOCUMENTOS = new Set([
  "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
  "application/rtf", "text/plain", "text/csv", "application/zip",
]);
export const ehDocumento = (mime) => DOCUMENTOS.has(String(mime));
export const tipoPermitido = (mime) => !!EXTENSOES[mime];
export const ehVideo = (mime) => String(mime).startsWith("video/");

/* Limites por tipo de mídia.

   VÍDEO PRECISA CABER NO CORPO DA REQUISIÇÃO, NÃO SÓ NO ARMAZENAMENTO
   (09/09/2026, relatado pelo Ali: "os vídeos carregam e não vai"). O upload
   sobe em base64 dentro do JSON — `POST /leads/:id/anexo` e `POST /produtos`
   caem em `jsonGrande` (30 MB, `server.js`), e base64 infla o arquivo em
   ~33%. O limite de vídeo aqui dizia 60 MB quando o R2 estava ligado, mas
   60 MB em base64 vira ~80 MB: a requisição nunca chegava a esta função, o
   Express já tinha recusado o corpo antes — o corretor via o vídeo
   "carregando" e nada saía, sem nenhuma mensagem de erro amigável (o 413
   escrito na rota nunca disparava, porque o corpo morria antes de chegar
   nela).

   20 MB era o que sobrava depois do base64 (~26,7 MB) dentro do teto de
   30 MB, com folga para o resto do JSON. E parou de depender do R2: o
   gargalo real nunca foi o disco da hospedagem, foi sempre o transporte —
   R2 guardaria um vídeo de 60 MB sem problema, mas ele não chega vivo até
   lá.

   SUBIU PARA 30 MB (14/09/2026, pedido do Ali depois de continuar ouvindo
   reclamação de corretor mesmo com o limite de 09/09 já no ar): a régua
   virou o teto do CORPO (`jsonGrande`, `server.js`), que subiu junto para
   45 MB — 30 MB em base64 cabem em ~40 MB, com a mesma folga proporcional
   de antes. Os dois números SEMPRE andam juntos: mexer neste sem mexer no
   `jsonGrande` de lá volta a ter um limite de rota que nunca dispara porque
   o corpo já foi recusado antes. */
export const limiteBytes = (mime) =>
  ehVideo(mime) || ehDocumento(mime) ? 30 * 1024 * 1024 : 8 * 1024 * 1024;

/* VÍDEO GRANDE (150 MB) SAIU DO CAMINHO DO base64. (14/09/2026, pedido do
   Ali: *"aumenta o limite do vídeo para 150mb"*.)

   30 MB já era o máximo defensável dentro do formato antigo: em base64 vira
   ~40 MB, e um corpo de JSON desse tamanho obriga o servidor a carregar o
   texto inteiro na memória e rodar `JSON.parse` nele antes de processar
   qualquer coisa — com o processo TRAVADO enquanto isso acontece, porque
   Node é de uma thread só. Um vídeo de 150 MB em base64 viraria ~200 MB de
   texto: tempo suficiente de `JSON.parse` para atrasar webhook da Orkesio
   (que desiste de chamar se demorar) enquanto UM corretor sobe UM vídeo.

   Por isso vídeo GRANDE (`POST /leads/:id/anexo/video`, em
   `messages.routes.js`) passou a subir como CORPO CRU — o arquivo puro,
   sem virar texto, com `express.raw()` só nessa rota. Sem base64, o limite
   deixa de ser "quanto cabe depois de inflar 33%" e vira só "quanto o
   servidor aguenta guardar" — bem mais folgado. `limiteBytes()` (30 MB)
   continua valendo para o caminho ANTIGO (`POST /leads/:id/anexo`, ainda
   usado por foto/áudio/documento, que continuam pequenos o bastante para o
   JSON) — os dois nunca precisam bater no mesmo número, porque não competem
   pelo mesmo corpo de requisição.

   150 MB É O QUE O ALI PEDIU, NÃO UMA GARANTIA DE ENTREGA: o WhatsApp tem
   limite PRÓPRIO para mensagem do tipo "vídeo", independente do nosso — se
   a Orkesio recusar por tamanho do lado dela, a resposta chega como erro de
   verdade (`sendMedia` já repassa a mensagem do provedor), nunca como
   silêncio. */
export const LIMITE_VIDEO_MB = 150;
export const limiteVideoBinario = () => LIMITE_VIDEO_MB * 1024 * 1024;

let clienteR2 = null;
async function s3() {
  if (clienteR2) return clienteR2;
  const { S3Client } = await import("@aws-sdk/client-s3");
  clienteR2 = new S3Client({
    region: "auto",
    // R2_ENDPOINT só existe para os testes apontarem um R2 de mentira.
    ...(process.env.R2_ENDPOINT ? { endpoint: process.env.R2_ENDPOINT, forcePathStyle: true }
      : { endpoint: `https://${R2.conta}.r2.cloudflarestorage.com` }),
    credentials: { accessKeyId: R2.chave, secretAccessKey: R2.segredo },
  });
  return clienteR2;
}

/* Última falha do R2, para o diagnóstico. Credencial errada não avisa: o
   sintoma é o corretor não conseguir subir foto, e o motivo fica só no log. */
let ultimaFalhaR2 = null;
export const falhaR2 = () => ultimaFalhaR2;

async function gravarNoDisco(chave, buffer) {
  const destino = path.join(PASTA, chave);
  await mkdir(path.dirname(destino), { recursive: true });
  await writeFile(destino, buffer);
  const base = (process.env.APP_URL || "").replace(/\/$/, "");
  return { url: `${base}/arquivos/${chave}`, chave };
}

/* O ENDEREÇO PÚBLICO DO R2 ABRE DE VERDADE? (05/10/2026)

   Corrigida a chave do R2 (o backup voltou a subir), os arquivos da conversa
   passaram a ir para o R2 — e o endereço que vai na mensagem é o de
   `R2_PUBLIC_URL`. Gravar e ler pela API não dizem nada sobre esse endereço:
   se o bucket não está aberto ao público (ou a variável aponta para o
   endereço da API, que pede senha), o arquivo sobe, mas ninguém abre — o
   áudio não toca na conversa, a foto aparece quebrada e o WhatsApp não
   consegue buscar o que o corretor mandou. Só "baixar" funcionava, porque o
   download passa pelo servidor com a chave. Foi exatamente o relato do Ali:
   "agora precisa baixar o áudio para ouvir".

   Então o servidor confere: grava um arquivinho, tenta abri-lo pelo endereço
   público, apaga. Abriu, vale o R2. Não abriu, os arquivos da conversa e dos
   imóveis vão para o disco (`/arquivos`, como era antes de o R2 funcionar) e
   o motivo aparece em /integracoes. O backup não muda: ele não usa o
   endereço público. Confere ao ligar e a cada 10 minutos — quando alguém
   arrumar o domínio no Cloudflare, volta para o R2 sozinho. */
let estadoPublicoR2 = null;      // { ok, quando, erro, endereco } — null: ainda não conferido
let conferindoPublico = null;
export const publicoR2 = () => estadoPublicoR2;
export function conferirPublicoR2() {
  if (!usandoR2()) { estadoPublicoR2 = null; return Promise.resolve(null); }
  if (conferindoPublico) return conferindoPublico;
  conferindoPublico = (async () => {
    const chave = `teste/publico-${Date.now()}-${randomUUID().slice(0, 8)}.txt`;
    let gravou = false;
    try {
      const { PutObjectCommand } = await import("@aws-sdk/client-s3");
      const cliente = await s3();
      await cliente.send(new PutObjectCommand({ Bucket: R2.bucket, Key: chave, Body: Buffer.from("conhub"), ContentType: "text/plain" }));
      gravou = true;
    } catch (e) {
      // Não conseguir GRAVAR é outro problema, que `salvar` já trata sozinho
      // (cai para o disco). Aqui não se decide nada com isso.
      return estadoPublicoR2;
    }
    const antes = estadoPublicoR2 && estadoPublicoR2.ok;
    let ok = false, erro = null;
    try {
      const r = await fetch(`${R2.publico}/${chave}`, { signal: AbortSignal.timeout(10000) });
      ok = r.ok;
      if (!ok) erro = `o endereço público respondeu HTTP ${r.status}`;
    } catch (e) { erro = `o endereço público não abriu (${e.cause?.code || e.message})`; }
    if (gravou) await apagarNoR2(chave).catch(() => {});
    estadoPublicoR2 = { ok, quando: Date.now(), erro, endereco: R2.publico };
    if (ok !== antes) console[ok ? "log" : "error"](ok
      ? "[storage] o endereço público do R2 abre: arquivos novos vão para o R2."
      : `[storage] ${erro} (R2_PUBLIC_URL=${R2.publico}). Arquivos novos vão para o disco até isso ser corrigido.`);
    return estadoPublicoR2;
  })().finally(() => { conferindoPublico = null; });
  return conferindoPublico;
}

// Devolve { url, chave }. A url é pública — é ela que vai para o WhatsApp.
export async function salvar({ buffer, mime, prefixo = "produtos" }) {
  // Aceita tanto os tipos do catálogo quanto os recebidos na conversa. Quem
  // decide o que pode entrar é o chamador; aqui só resolvemos a extensão.
  const ext = EXTENSOES_RECEBIDAS[mime] || "";
  /* O NOME DO ARQUIVO É A ÚNICA FECHADURA QUE ELE TEM. (02/09/2026)

     Era `Date.now()-<8 caracteres>`. Oito caracteres hexadecimais são 32 bits,
     e o resto do nome é o RELÓGIO — quem sabe mais ou menos quando uma foto
     foi enviada reduz a busca a algumas horas de milissegundos vezes 4 bilhões.
     É pouco para chutar de primeira e é MUITO pouco para o que está guardado
     ali: em `conversas/` moram os arquivos que o CLIENTE mandou no WhatsApp —
     print de simulação da Caixa (renda, CPF), foto de documento, áudio com a
     voz da pessoa. Nada disso pede senha para abrir, porque o R2 é público e o
     `/arquivos` é servido estático (e precisa ser: é assim que o WhatsApp
     busca a mídia que o corretor envia).

     Enquanto a lista de endereços não vazar, um nome curto parece seguro — e é
     exatamente esse "enquanto" que não é uma garantia. O UUID inteiro custa
     nada e leva a adivinhação de "difícil" para "impossível": 122 bits de
     aleatório de verdade.

     Vale só para arquivo NOVO. Os antigos continuam com o nome curto — trocar
     exigiria mover tudo e reescrever cada endereço já gravado em `messages`,
     com risco de perder mídia de conversa antiga. Está na lista do que ficou
     pendente, com o porquê. */
  const chave = `${prefixo}/${Date.now()}-${randomUUID().replace(/-/g, "")}${ext}`;

  // Primeira gravação depois de ligar: espera a conferência do endereço
  // público (até 10s) em vez de mandar para um endereço que talvez não abra.
  if (usandoR2() && !estadoPublicoR2) await conferirPublicoR2().catch(() => {});
  if (usandoR2() && estadoPublicoR2 && estadoPublicoR2.ok === false) return gravarNoDisco(chave, buffer);

  if (usandoR2()) {
    try {
      const { PutObjectCommand } = await import("@aws-sdk/client-s3");
      const cliente = await s3();
      await cliente.send(new PutObjectCommand({
        Bucket: R2.bucket, Key: chave, Body: buffer, ContentType: mime,
      }));
      ultimaFalhaR2 = null;
      return { url: `${R2.publico}/${chave}`, chave };
    } catch (e) {
      /* R2 configurado errado NÃO pode impedir o corretor de cadastrar imóvel.
         Cai para o disco e grita no log: a foto entra, a operação continua, e
         o problema fica visível em /integracoes em vez de virar "deu erro".
         Mesmo princípio do e-mail, do push e da IA — serviço externo fora do ar
         degrada, não derruba. */
      // O `name` vai junto: é ele que separa "chave errada" de "sem permissão",
      // e sem ele o diagnóstico só tem a mensagem para adivinhar.
      ultimaFalhaR2 = { quando: Date.now(), erro: e.message, nome: e.name || null };
      console.error("[storage] R2 recusou o arquivo, gravando no disco:", e.message);
      clienteR2 = null;   // credencial pode ter mudado; força refazer na próxima
      return gravarNoDisco(chave, buffer);
    }
  }

  return gravarNoDisco(chave, buffer);
}

export async function apagar(chave) {
  if (!chave) return;
  try {
    // Com o R2 ligado, um arquivo pode ter ido para o disco (o R2 recusou, ou o
    // endereço público não abria). Apaga onde ele estiver.
    const local = path.join(PASTA, chave);
    if (existsSync(local)) { await unlink(local); return; }
    if (usandoR2()) {
      const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
      const cliente = await s3();
      await cliente.send(new DeleteObjectCommand({ Bucket: R2.bucket, Key: chave }));
      return;
    }
    const destino = path.join(PASTA, chave);
    if (existsSync(destino)) await unlink(destino);
  } catch (e) {
    // Arquivo órfão não pode derrubar a exclusão do cadastro.
    console.warn("[storage] não consegui apagar", chave, e.message);
  }
}

/* Lê o arquivo de volta, do disco ou do R2.

   Existe para o envio pelo WhatsApp não depender de a URL pública estar
   alcançável de fora: quando a Orkesio não consegue baixar pelo link, o
   arquivo vai embutido na requisição (ver sendMedia). Aqui o servidor lê o
   próprio arquivo, o que funciona mesmo com o domínio fora do ar. */
export async function bytesDoArquivo(chave) {
  if (!chave) throw new Error("sem a chave do arquivo");
  const local = path.join(PASTA, chave);
  if (existsSync(local)) return readFile(local);
  if (usandoR2()) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const cliente = await s3();
    const saida = await cliente.send(new GetObjectCommand({ Bucket: R2.bucket, Key: chave }));
    const pedacos = [];
    for await (const p of saida.Body) pedacos.push(p);
    return Buffer.concat(pedacos);
  }
  return readFile(path.join(PASTA, chave));
}

export const pastaLocal = () => PASTA;

/* Volta da URL pública guardada em `messages.media_url` para a CHAVE do
   arquivo (o `Key` do R2, ou o caminho dentro de PASTA no disco) — é o
   inverso de `salvar()`. Existe para a rota de download (14/09/2026, ver
   `messages.routes.js`): o navegador baixa pelo endereço do PRÓPRIO CRM, e o
   servidor busca o arquivo de verdade com `bytesDoArquivo`, que já sabe ler
   dos dois lugares. Sem isto a rota teria que reconstruir a lógica de R2 x
   disco que já existe aqui. */
export function chaveDaUrl(url) {
  if (!url) return null;
  const porArquivos = url.match(/\/arquivos\/(.+)$/);
  if (porArquivos) return decodeURIComponent(porArquivos[1]);
  if (R2.publico && url.startsWith(R2.publico + "/"))
    return decodeURIComponent(url.slice(R2.publico.length + 1));
  return null;
}

/* Última falha ao buscar um anexo para DOWNLOAD (não upload — ver `falhaR2`
   para isso), com a chave envolvida. Existe pela mesma razão de `falhaR2`:
   "não consegui baixar" sem mais nada não diz se é chave que não bate, R2
   sem permissão de LEITURA ou arquivo que sumiu — e o log do Railway não é
   onde alguém vai procurar. */
let ultimaFalhaDownload = null;
export const falhaDownload = () => ultimaFalhaDownload;

/* Busca o arquivo para o corretor BAIXAR, com uma rede de segurança que
   `bytesDoArquivo` sozinho não tinha. (21/09/2026, relatado pelo Ali: o
   download continuava falhando com "Não consegui buscar o arquivo para
   baixar." mesmo depois do conserto de mobile do mesmo dia.)

   `bytesDoArquivo` lê pela API do R2 (GetObject) ou do disco — e API de
   LEITURA é um caminho que, até este recurso existir, quase nunca era
   exercitado de verdade: o upload (PutObject) já era usado toda hora, mas
   ler de volta só acontecia no reenvio de mídia pro WhatsApp quando a URL
   pública falhava, um caso raro. Um token do R2 com permissão só de
   ESCREVER (ou uma chave que não bate mais com R2_PUBLIC_URL depois de
   trocar de domínio) nunca teria aparecido antes — e apareceria agora, toda
   vez que alguém clicasse em baixar.

   Por isso, se a leitura pela chave falhar, tenta a URL PÚBLICA direto: o
   bucket é público (é para isso que existe R2_PUBLIC_URL), então mesmo sem
   permissão de leitura pela API o arquivo costuma abrir por HTTP comum. Só
   quando as duas falham é que o download realmente não tem como acontecer
   — e aí o erro de verdade (não o genérico da tela) fica registrado aqui
   para o próximo diagnóstico, em vez de só sumir num 502. */
export async function bytesParaBaixar(mediaUrl) {
  const chave = chaveDaUrl(mediaUrl);
  if (chave) {
    try {
      return await bytesDoArquivo(chave);
    } catch (e) {
      ultimaFalhaDownload = { quando: Date.now(), chave, erro: e.message, nome: e.name || null };
      console.error("[storage] não consegui ler pela chave, tentando a URL pública:", chave, e.message);
    }
  }
  // `mediaUrl` deveria sempre ser absoluta (é o `APP_URL` que a monta em
  // `gravarNoDisco`, e sem ele o envio pro WhatsApp já não funcionaria) —
  // mas uma linha muito antiga, salva antes de `APP_URL` estar configurado,
  // pode ter ficado relativa. `fetch` de uma URL relativa, no servidor
  // (sem `document.baseURI` nenhum), lança um erro de parse cru; resolver
  // contra o próprio APP_URL é melhor que deixar essa mensagem crua subir.
  const alvo = /^https?:\/\//i.test(mediaUrl)
    ? mediaUrl
    : `${(process.env.APP_URL || "").replace(/\/$/, "")}${mediaUrl}`;
  const res = await fetch(alvo);
  if (!res.ok) {
    const erro = new Error(`HTTP ${res.status} ao buscar a URL pública`);
    if (!ultimaFalhaDownload || ultimaFalhaDownload.chave === chave)
      ultimaFalhaDownload = { quando: Date.now(), chave, erro: erro.message, nome: null };
    throw erro;
  }
  return Buffer.from(await res.arrayBuffer());
}

/* ===== R2 DIRETO, SEM REDE DE SEGURANÇA =====

   `salvar()` cai para o disco quando o R2 recusa, e está certo: foto que não
   sobe não pode impedir o corretor de cadastrar imóvel.

   O BACKUP É O CONTRÁRIO. Um backup gravado no disco da hospedagem fica no
   MESMO volume do banco que ele deveria proteger — e o cenário que o backup
   existe para cobrir é justamente perder esse volume. Ele não seria uma cópia
   pior; seria uma cópia que some junto, dando a impressão de que existe.

   Por isso estas três funções falham alto: quem chama precisa saber que não
   subiu, para dizer isso na tela em vez de mostrar um backup que não existe. */
export async function enviarAoR2(chave, buffer, mime = "application/octet-stream") {
  if (!usandoR2()) throw new Error("O Cloudflare R2 não está configurado neste servidor.");
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  const cliente = await s3();
  await cliente.send(new PutObjectCommand({ Bucket: R2.bucket, Key: chave, Body: buffer, ContentType: mime }));
  return { chave, bytes: buffer.length };
}

/* Lista o que está guardado sob um prefixo. É o que responde "o último backup
   foi quando?" olhando o R2, e não um registro nosso — registro nosso diz o
   que o servidor ACHA que aconteceu; isto diz o que está lá. */
export async function listarNoR2(prefixo) {
  if (!usandoR2()) throw new Error("O Cloudflare R2 não está configurado neste servidor.");
  const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  const cliente = await s3();
  const itens = [];
  let token;
  do {
    const saida = await cliente.send(new ListObjectsV2Command({
      Bucket: R2.bucket, Prefix: prefixo, ContinuationToken: token }));
    for (const o of saida.Contents || [])
      itens.push({ chave: o.Key, bytes: o.Size, quando: new Date(o.LastModified).getTime() });
    token = saida.IsTruncated ? saida.NextContinuationToken : null;
  } while (token);
  return itens.sort((a, b) => b.quando - a.quando);
}

export async function apagarNoR2(chave) {
  if (!usandoR2()) throw new Error("O Cloudflare R2 não está configurado neste servidor.");
  const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  const cliente = await s3();
  await cliente.send(new DeleteObjectCommand({ Bucket: R2.bucket, Key: chave }));
}

/* PASSAR UM ARQUIVO DO DISCO PARA O R2, COM A MESMA CHAVE (02/12/2026,
   pedido do Ali depois de o endereço público do R2 voltar a abrir). Enquanto
   ele não abria, `salvar()` gravou fotos no disco da hospedagem — o mesmo
   volume do banco. Aqui o arquivo sobe para o R2 com a MESMA chave (só o
   endereço muda), e só quando o endereço público do R2 está abrindo: subir
   para um endereço que ninguém abre trocaria uma foto que funciona por uma
   quebrada. Não apaga o arquivo local — quem chama apaga DEPOIS de gravar o
   endereço novo no banco. Devolve null quando não há o que passar. */
const MIME_DA_EXTENSAO = Object.fromEntries(Object.entries(EXTENSOES_RECEBIDAS).map(([m, e]) => [e, m]));
MIME_DA_EXTENSAO[".jpeg"] = "image/jpeg";
export const r2Abrindo = () => usandoR2() && estadoPublicoR2?.ok === true;
export async function passarParaR2(chave) {
  if (!chave || !r2Abrindo()) return null;
  const base = path.resolve(PASTA), local = path.resolve(base, chave);
  if (!local.startsWith(base + path.sep) || !existsSync(local)) return null;
  const buffer = await readFile(local);
  await enviarAoR2(chave, buffer, MIME_DA_EXTENSAO[path.extname(chave).toLowerCase()] || "application/octet-stream");
  return { url: `${R2.publico}/${chave}`, bytes: buffer.length };
}
export async function apagarDoDisco(chave) {
  const base = path.resolve(PASTA), local = path.resolve(base, chave || "");
  if (chave && local.startsWith(base + path.sep) && existsSync(local)) await unlink(local).catch(() => {});
}
