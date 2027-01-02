/* OS DOCUMENTOS DA EMPRESA DE OBRA (02/01/2027): contrato, nota, projeto,
   licença, documento de funcionário. Um lugar só: o anexo de uma conta é o
   mesmo documento que aparece na pasta da obra dela.

   O arquivo é guardado FECHADO (services/cofre.js) quando há CRYPTO_KEY e só
   sai pelo servidor, com login: aqui moram contrato e RG, e o armazenamento
   tem endereço público. O link nunca vai para a tela. */
import { randomUUID } from "crypto";
import db from "../db.js";
import { abrirArquivo, fecharArquivo } from "./cofre.js";
import { apagar as apagarArquivo, bytesParaBaixar, chaveDaUrl, ehDocumento, salvar as guardar } from "./storage.js";
import { dataValida, diaDe, somarDias } from "./agente-caderno.js";
import { ErroFin, semAcento } from "./financeiro.js";

const erro = (m, s = 400) => { throw new ErroFin(s, m); };
export const TIPOS_DOC = { contrato: "Contrato", nota: "Nota ou recibo", comprovante: "Comprovante de pagamento", projeto: "Projeto e planta", licenca: "Licença e alvará", pessoal: "Documento de pessoa", maquina: "Documento de máquina", foto: "Foto da obra", outro: "Outro" };
const LIMITE = 30 * 1048576;
const texto = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const doc = (orgId, id) => db.prepare("SELECT * FROM fin_docs WHERE id = ? AND org_id = ?").get(id, orgId) || erro("Documento não encontrado.", 404);

export function listar(orgId, f = {}) {
  const hoje = diaDe(), busca = semAcento(f.busca);
  const onde = ["d.org_id = ?"], p = [orgId];
  for (const [k, c] of [["conta", "d.conta_id"], ["pessoa", "d.pessoa_id"], ["tipo", "d.tipo"]]) if (f[k]) { onde.push(`${c} = ?`); p.push(f[k]); }
  // Do cliente: o que é dele, das obras dele e das entradas dele.
  if (f.cliente) { onde.push("(d.pessoa_id = ? OR o.cliente_id = ? OR (c.sentido = 'receber' AND c.pessoa_id = ?) OR EXISTS (SELECT 1 FROM fin_rateio r JOIN fin_obras y ON y.id = r.obra_id WHERE r.conta_id = d.conta_id AND y.cliente_id = ?))"); p.push(f.cliente, f.cliente, f.cliente, f.cliente); }
  // A pasta da obra mostra também o anexo das contas dela.
  if (f.obra === "sem") onde.push("d.obra_id IS NULL AND NOT EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = d.conta_id)");
  else if (f.obra) { onde.push("(d.obra_id = ? OR EXISTS (SELECT 1 FROM fin_rateio r WHERE r.conta_id = d.conta_id AND r.obra_id = ?))"); p.push(f.obra, f.obra); }
  const r = db.prepare(`SELECT d.*, o.nome obra, f.nome pessoa, c.numero conta_numero, c.descricao conta FROM fin_docs d LEFT JOIN fin_obras o ON o.id = d.obra_id LEFT JOIN fin_pessoas f ON f.id = d.pessoa_id LEFT JOIN fin_contas c ON c.id = d.conta_id
    WHERE ${onde.join(" AND ")} ORDER BY d.created_at DESC`).all(...p)
    .map(({ url, org_id, ...d }) => ({ ...d, tem_arquivo: !!url, situacao: !d.validade ? null : d.validade < hoje ? "vencido" : d.validade <= somarDias(hoje, d.avisar_dias) ? "vencendo" : "em_dia" }))
    .filter(d => !busca || semAcento([d.nome, d.obra, d.pessoa, d.conta, d.obs, TIPOS_DOC[d.tipo]].join(" ")).includes(busca));
  return f.situacao === "atencao" ? r.filter(d => d.situacao === "vencido" || d.situacao === "vencendo").sort((a, b) => a.validade < b.validade ? -1 : 1) : r;
}
function lerDoc(orgId, b) {
  const dono = (t, id, n) => !id ? null : db.prepare(`SELECT id FROM ${t} WHERE id = ? AND org_id = ?`).get(id, orgId)?.id || erro(`${n} não encontrado(a).`, 404);
  const dia = (v, n) => !v ? null : dataValida(v) ? v : erro(`Confira ${n}.`), av = Number(b.avisar_dias ?? 30);
  if (!TIPOS_DOC[b.tipo]) erro("Escolha o tipo do documento.");
  if (!Number.isInteger(av) || av < 0 || av > 365) erro("O aviso pode ser de 0 a 365 dias antes.");
  return [texto(b.nome, 120) || erro("Dê um nome ao documento."), b.tipo, dono("fin_obras", b.obra_id, "Obra"), dono("fin_pessoas", b.pessoa_id, "Cadastro"), dono("fin_contas", b.conta_id, "Conta"), dia(b.emissao, "a data do documento"), dia(b.validade, "a validade"), av, texto(b.obs, 400) || null];
}
async function receberArquivo(a) {
  const mime = String(a?.mime || ""), buffer = Buffer.from(String(a?.base64 || "").replace(/^data:[^;]*;base64,/, ""), "base64");
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(mime) && !ehDocumento(mime)) erro("Dá para guardar foto, PDF, Word, Excel, PowerPoint, texto e ZIP.");
  if (!buffer.length) erro("O arquivo está vazio.");
  if (buffer.length > LIMITE) erro("O arquivo passa de 30 MB.", 413);
  // Fechado, deixa de ser imagem ou PDF: o tipo guardado lá fora é genérico.
  const { buffer: pronto, criptografado } = fecharArquivo(buffer), { url } = await guardar({ buffer: pronto, mime: criptografado ? "application/octet-stream" : mime, prefixo: "documentos" });
  return [texto(a.nome, 120).replace(/["\\/]/g, "") || "arquivo", mime, buffer.length, url];
}
const jogarFora = (d) => { const k = d.origem !== "agente" && d.url && chaveDaUrl(d.url); if (k) apagarArquivo(k).catch(() => {}); };
export async function criar(orgId, b, quem) {
  const campos = lerDoc(orgId, b); if (!b.arquivo) erro("Escolha o arquivo.");
  const arq = await receberArquivo(b.arquivo), id = "fd_" + randomUUID();
  db.prepare("INSERT INTO fin_docs (nome,tipo,obra_id,pessoa_id,conta_id,emissao,validade,avisar_dias,obs,arquivo,mime,tamanho,url,id,org_id,autor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...campos, ...arq, id, orgId, quem || null, Date.now());
  return id;
}
export async function editar(orgId, id, b) {
  const antes = doc(orgId, id), campos = lerDoc(orgId, { conta_id: antes.conta_id, ...b });
  const arq = b.arquivo ? await receberArquivo(b.arquivo) : [antes.arquivo, antes.mime, antes.tamanho, antes.url];
  db.prepare("UPDATE fin_docs SET nome=?,tipo=?,obra_id=?,pessoa_id=?,conta_id=?,emissao=?,validade=?,avisar_dias=?,obs=?,arquivo=?,mime=?,tamanho=?,url=?,origem=? WHERE id=?").run(...campos, ...arq, b.arquivo ? "tela" : antes.origem, id);
  if (b.arquivo) jogarFora(antes);
}
export function excluir(orgId, id) { const d = doc(orgId, id); db.prepare("DELETE FROM fin_docs WHERE id = ?").run(id); jogarFora(d); }
export async function baixar(orgId, id) { const d = doc(orgId, id); if (!d.url) erro("Este documento não tem arquivo.", 404); return { nome: d.arquivo, mime: d.mime, buffer: abrirArquivo(await bytesParaBaixar(d.url)) }; }
