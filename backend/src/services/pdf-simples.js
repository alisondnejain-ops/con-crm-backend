/* PDF ESCRITO À MÃO, sem biblioteca (01/01/2027). Serve para folha simples:
   texto em Helvetica, linha, retângulo e foto JPEG. Medidas em pontos, com a
   origem no canto de CIMA à esquerda. Usado no pedido de peças e na etiqueta
   das máquinas (services/maquinas-pdf.js). */
const LARG = { " ": 278, i: 222, l: 222, j: 222, t: 278, f: 278, r: 333, I: 278, ".": 278, ",": 278, ":": 278, ";": 278, "!": 278, "|": 260, "'": 191, "(": 333, ")": 333, "-": 333, "/": 278,
  m: 833, w: 722, M: 833, W: 944, c: 500, k: 500, s: 500, v: 500, x: 500, y: 500, z: 500 };
const largura1 = (c) => LARG[c] ?? LARG[c.normalize("NFD")[0]] ?? (/[OQG]/.test(c) ? 778 : /[TFLZ]/.test(c) ? 611 : /[ESPVXYKBA]/.test(c) ? 667 : /[A-ZÀ-Ý]/.test(c) ? 722 : 556);
// Um pouco a mais no negrito: as letras dele são mais largas.
export const larguraTexto = (t, tam, negrito) => [...String(t)].reduce((s, c) => s + largura1(c), 0) / 1000 * tam * (negrito ? 1.04 : 1);
export function quebrar(texto, tam, max, negrito) {
  const linhas = [];
  for (const par of String(texto ?? "").split(/\r?\n/)) {
    let at = "";
    for (let p of par.split(/\s+/).filter(Boolean)) {
      while (larguraTexto(p, tam, negrito) > max) {          // palavra maior que a linha
        let n = p.length; while (n > 1 && larguraTexto(p.slice(0, n), tam, negrito) > max) n--;
        if (at) { linhas.push(at); at = ""; }
        linhas.push(p.slice(0, n)); p = p.slice(n);
      }
      const junto = at ? at + " " + p : p;
      if (larguraTexto(junto, tam, negrito) > max) { linhas.push(at); at = p; } else at = junto;
    }
    linhas.push(at);
  }
  return linhas;
}
// A fonte padrão do PDF só tem os caracteres do latim: o resto vira "?" ou o parecido.
const latim = (t) => String(t).replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u2026/g, "...")
  .replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F]/gu, "").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
const escapar = (t) => latim(t).replace(/[\\()]/g, "\\$&");

export function novoPdf({ largura = 595, altura = 842 } = {}) {
  const paginas = [], imagens = [];
  let p = null;
  const n = (v) => Number(v).toFixed(2);
  const cor = (c) => c.map(v => (v / 255).toFixed(3)).join(" ");
  const d = {
    largura, altura,
    pagina() { p = { ops: [], imgs: new Set(), links: [] }; paginas.push(p); return d; },
    texto(x, y, t, { tam = 11, negrito = false, rgb = [24, 57, 46], centro = false } = {}) {
      const px = centro ? x - larguraTexto(t, tam, negrito) / 2 : x;
      p.ops.push(`BT /F${negrito ? 2 : 1} ${tam} Tf ${cor(rgb)} rg ${n(px)} ${n(altura - y)} Td (${escapar(t)}) Tj ET`); return d;
    },
    ret(x, y, w, h, { rgb = [0, 0, 0], contorno = false } = {}) {
      p.ops.push(contorno ? `${cor(rgb)} RG 0.8 w ${n(x)} ${n(altura - y - h)} ${n(w)} ${n(h)} re S` : `${cor(rgb)} rg ${n(x)} ${n(altura - y - h)} ${n(w)} ${n(h)} re f`); return d;
    },
    // `jpeg`: bytes de um JPEG colorido comum, com as medidas dele.
    foto(x, y, w, h, jpeg, iw, ih) {
      const i = imagens.push({ jpeg, iw, ih }) - 1; p.imgs.add(i);
      p.ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(altura - y - h)} cm /I${i} Do Q`); return d;
    },
    // Área que abre um endereço ao tocar: quem recebe o PDF no celular não tem como apontar a câmera para ele.
    link(x, y, w, h, url) { p.links.push(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${n(x)} ${n(altura - y - h)} ${n(x + w)} ${n(altura - y)}] /A << /S /URI /URI (${escapar(url)}) >> >>`); return d; },
    bytes() {
      const objs = [], add = (b) => objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"));
      const base = 5 + imagens.length;                       // 1 catálogo, 2 páginas, 3 e 4 fontes, depois as fotos
      add("<< /Type /Catalog /Pages 2 0 R >>");
      add(`<< /Type /Pages /Count ${paginas.length} /Kids [${paginas.map((_, i) => `${base + i * 2} 0 R`).join(" ")}] >>`);
      for (const f of ["Helvetica", "Helvetica-Bold"]) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
      for (const im of imagens) add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${im.iw} /Height ${im.ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>\nstream\n`, "latin1"), im.jpeg, Buffer.from("\nendstream", "latin1")]));
      paginas.forEach((pg, i) => {
        const corpo = Buffer.from(pg.ops.join("\n"), "latin1");
        add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${largura} ${altura}] /Contents ${base + i * 2 + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << ${[...pg.imgs].map(k => `/I${k} ${5 + k} 0 R`).join(" ")} >> >>${pg.links.length ? ` /Annots [${pg.links.join(" ")}]` : ""} >>`);
        add(Buffer.concat([Buffer.from(`<< /Length ${corpo.length} >>\nstream\n`, "latin1"), corpo, Buffer.from("\nendstream", "latin1")]));
      });
      const partes = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")], pos = []; let t = partes[0].length;
      const por = (b) => { partes.push(b); t += b.length; };
      objs.forEach((o, i) => { pos.push(t); por(Buffer.from(`${i + 1} 0 obj\n`, "latin1")); por(o); por(Buffer.from("\nendobj\n", "latin1")); });
      const xref = t;
      por(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${pos.map(v => String(v).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`, "latin1"));
      return Buffer.concat(partes);
    },
  };
  return d;
}
