/* Os dois papéis do checklist de máquinas (services/maquinas.js): o pedido de
   peças para o administrativo e a etiqueta com o código para colar na máquina. */
import qrcode from "qrcode-generator";
import sharp from "sharp";
import { novoPdf, quebrar } from "./pdf-simples.js";
import { bytesParaBaixar } from "./storage.js";
import { diaBR, diaDe, horaDe } from "./agente-caderno.js";
const VERDE = [10, 45, 36], CINZA = [86, 101, 93], LINHA = [214, 222, 214], VERMELHO = [184, 67, 47];

export async function pdfDasPecas({ empresa, problemas, quem }) {
  const d = novoPdf(), M = 42, W = d.largura - M * 2; let y = 0;
  const topo = () => { d.pagina(); d.ret(0, 0, d.largura, 74, { rgb: VERDE });
    d.texto(M, 33, "Pedido de peças e reparos", { tam: 19, negrito: true, rgb: [255, 255, 255] });
    d.texto(M, 54, `${empresa}, ${diaBR(diaDe())} às ${horaDe()}${quem ? ", por " + quem : ""}`, { tam: 10, rgb: [198, 216, 206] }); y = 100; };
  topo();
  let maq = null;
  for (const p of problemas) {
    const obs = p.obs ? quebrar(`Operador disse: ${p.obs}`, 10, W - 120) : [], peca = quebrar(p.peca || "", 11, W - 130, true);
    let foto = null;
    // Foto que não abre não pode impedir o pedido de sair.
    if (p.foto_url) try { const b = await sharp(await bytesParaBaixar(p.foto_url)).resize({ width: 500, height: 500, fit: "inside" }).jpeg({ quality: 74 }).toBuffer({ resolveWithObject: true }); foto = { b: b.data, w: b.info.width, h: b.info.height }; } catch { /* segue sem a foto */ }
    const esc = foto ? Math.min(96 / foto.w, 96 / foto.h) : 0, alt = Math.max(58 + obs.length * 13 + Math.max(1, p.peca ? peca.length : 1) * 15, foto ? 118 : 0);
    if (y + alt + (p.maquina_id !== maq ? 34 : 0) > d.altura - 46) { topo(); maq = null; }
    if (p.maquina_id !== maq) { maq = p.maquina_id; d.texto(M, y + 14, `${p.maquina}${p.placa ? "  " + p.placa : ""}`, { tam: 14, negrito: true }); y += 26; }
    d.ret(M, y, W, alt, { rgb: LINHA, contorno: true });
    if (p.grave) d.ret(M, y, 4, alt, { rgb: VERMELHO });
    d.texto(M + 14, y + 20, p.item, { tam: 12, negrito: true });
    d.texto(M + 14, y + 35, `${p.grave ? "GRAVE. " : p.atencao ? "Ainda roda, ficar de olho. " : ""}Desde ${diaBR(diaDe(p.aberto_em))}${p.vezes > 1 ? `, apontado ${p.vezes} vezes` : ""}. Operador: ${p.operador_nome || "não informado"}${p.lib === "nao" ? `. Parada por ${p.lib_por}` : p.lib === "conserto" || p.lib_dia === diaDe() ? `. Rodando autorizada por ${p.lib_por}` : ""}`, { tam: 9.5, rgb: p.grave ? VERMELHO : CINZA });
    let yy = y + 50; for (const l of obs) { d.texto(M + 14, yy, l, { tam: 10 }); yy += 13; }
    d.texto(M + 14, yy + 3, "Peça:", { tam: 11, rgb: CINZA });
    if (p.peca) peca.forEach((l, i) => d.texto(M + 48, yy + 3 + i * 15, l, { tam: 11, negrito: true })); else d.ret(M + 48, yy + 5, W - 180, 0.8, { rgb: LINHA });
    if (foto) d.foto(M + W - 12 - foto.w * esc, y + 11, foto.w * esc, foto.h * esc, foto.b, foto.w, foto.h);
    y += alt + 9;
  }
  return d.bytes();
}

/* Quatro etiquetas por folha A4: recortar e plastificar. Nível H aguenta até
   30% do código sujo ou riscado. */
export function pdfDasEtiquetas({ empresa, maquinas, base }) {
  const d = novoPdf(), LW = d.largura / 2, LH = d.altura / 2;
  maquinas.forEach((m, i) => {
    if (i % 4 === 0) d.pagina();
    const x = (i % 2) * LW + 16, y = (Math.floor(i / 2) % 2) * LH + 16, w = LW - 32, h = LH - 32, cx = x + w / 2;
    d.ret(x, y, w, h, { rgb: LINHA, contorno: true }); d.ret(x, y, w, 54, { rgb: VERDE });
    d.texto(cx, y + 24, "CHECKLIST ANTES DE RODAR", { tam: 13.5, negrito: true, rgb: [255, 255, 255], centro: true });
    d.texto(cx, y + 41, "Ligue a máquina e aponte a câmera", { tam: 10.5, rgb: [198, 216, 206], centro: true });
    const q = qrcode(0, "H"); q.addData(`${base}/m/${m.token}`); q.make();
    const n = q.getModuleCount(), lado = 236, c = lado / n, qx = cx - lado / 2, qy = y + 70;
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) {
      let f = k; while (f + 1 < n && q.isDark(r, f + 1)) f++;              // uma faixa por sequência, sem fresta entre os quadrados
      d.ret(qx + k * c, qy + r * c, (f - k + 1) * c, c + 0.15); k = f; }
    d.link(x, y, w, h, `${base}/m/${m.token}`);
    const ls = quebrar(m.nome, 17, w - 24, true).slice(0, 2);
    ls.forEach((l, j) => d.texto(cx, qy + lado + 30 + j * 20, l, { tam: 17, negrito: true, centro: true }));
    d.texto(cx, qy + lado + 30 + ls.length * 20, [m.placa, empresa].filter(Boolean).join("  "), { tam: 10.5, rgb: CINZA, centro: true });
  });
  return d.bytes();
}
