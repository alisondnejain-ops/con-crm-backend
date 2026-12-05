/* LER A TABELA DE UM PDF (05/12/2026, pedido do Ali: a escala do plantão
   também em PDF).

   PDF não tem tabela: tem pedaços de texto soltos, cada um numa posição da
   página. Este leitor junta os pedaços que estão na mesma altura numa LINHA e,
   achada a linha do cabeçalho, usa a posição de cada título como o começo de
   uma COLUNA — cada pedaço das linhas de baixo vai para a coluna em que ele
   começa. O resultado é a mesma matriz de texto que `lerXlsx`/`lerCSV`
   devolvem, e daí em diante o caminho é o mesmo da planilha.

   O que NÃO dá para ler: PDF que é foto (escaneado ou print), porque ali não
   há texto nenhum — só uma imagem. A recusa diz isso. */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const TOL_LINHA = 3;          // pontos de diferença na altura que ainda são a mesma linha
const MAX_PAGINAS = 20;

const semAcento = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// Os pedaços de texto de todas as páginas, agrupados em linhas de cima para baixo.
async function linhasDoPdf(buf) {
  const doc = await getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const linhas = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGINAS); n++) {
      const pag = await doc.getPage(n);
      const { items } = await pag.getTextContent();
      const pedacos = items.filter(i => i.str && i.str.trim())
        .map(i => ({ x: i.transform[4], y: i.transform[5], fim: i.transform[4] + (i.width || 0), t: i.str.trim() }))
        .sort((a, b) => b.y - a.y || a.x - b.x);
      const daPagina = [];
      for (const p of pedacos) {
        const l = daPagina.find(l => Math.abs(l.y - p.y) <= TOL_LINHA);
        if (l) l.itens.push(p); else daPagina.push({ y: p.y, itens: [p] });
      }
      for (const l of daPagina) { l.itens.sort((a, b) => a.x - b.x); linhas.push(l); }
    }
  } finally { await doc.destroy().catch(() => {}); }
  return linhas;
}

// Junta pedaços vizinhos da mesma linha (uma célula pode vir em vários pedaços).
function juntar(itens) {
  const out = [];
  for (const p of itens) {
    const ult = out[out.length - 1];
    if (ult && p.x - ult.fim < 4) { ult.t += (p.x - ult.fim > 0.8 ? " " : "") + p.t; ult.fim = p.fim; }
    else out.push({ ...p });
  }
  return out;
}

/* A matriz de texto da tabela. `ehCabecalho(textos)` diz qual linha é o
   cabeçalho (cada leitor sabe o que procura); sem ela, devolve as linhas com
   os pedaços em ordem, sem colunas. */
export async function lerTabelaPdf(buf, { ehCabecalho } = {}) {
  let linhas;
  try { linhas = await linhasDoPdf(buf); }
  catch (e) { throw new Error("o PDF não abriu (pode estar protegido por senha ou corrompido)"); }
  if (!linhas.length) throw new Error("o PDF não tem texto — parece ser uma foto ou um escaneado. Mande a planilha (.xlsx ou .csv) ou um PDF exportado do Excel");

  const blocos = linhas.map(l => juntar(l.itens));
  const iCab = ehCabecalho ? blocos.findIndex(b => ehCabecalho(b.map(p => semAcento(p.t)))) : -1;
  if (iCab < 0) return blocos.map(b => b.map(p => p.t));

  /* Cada pedaço vai para a coluna cujo título tem o CENTRO mais perto do
     centro dele. Pela borda não dá: o título costuma vir centralizado e o
     nome encostado à esquerda da célula, e cairia na coluna de antes. */
  const cab = blocos[iCab];
  const centros = cab.map(p => (p.x + p.fim) / 2);
  const matriz = blocos.slice(0, iCab).map(b => b.map(p => p.t));
  matriz.push(cab.map(p => p.t));
  for (const b of blocos.slice(iCab + 1)) {
    const linha = new Array(cab.length).fill("");
    for (const p of b) {
      const c = (p.x + p.fim) / 2;
      let col = 0;
      for (let k = 1; k < centros.length; k++) if (Math.abs(c - centros[k]) < Math.abs(c - centros[col])) col = k;
      linha[col] = linha[col] ? `${linha[col]} ${p.t}` : p.t;
    }
    matriz.push(linha);
  }
  return matriz;
}
