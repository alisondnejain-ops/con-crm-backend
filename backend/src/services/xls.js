/* Leitor do Excel antigo (.xls, Excel 97–2003), sem biblioteca externa
   (05/12/2026, leads da Chiabai exportados da Univen em .xls).

   O .xls é um "arquivo composto" da Microsoft (um mini sistema de arquivos
   dentro do arquivo) com um fluxo chamado "Workbook" (ou "Book", no BIFF5).
   Esse fluxo é uma lista de registros: [tipo 2 bytes][tamanho 2 bytes][dados].
   Lemos só o necessário para importar uma lista: a primeira planilha, texto,
   número, data e o último valor calculado das fórmulas. Formatação, gráficos
   e as outras abas são ignorados.

   Mesma razão do leitor de .xlsx para não usar biblioteca: a biblioteca
   conhecida para isso (SheetJS) parou no npm numa versão com falhas de
   segurança conhecidas, e o arquivo aqui vem de fora (de outro sistema). */

const MAGICO = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
export const ehXlsAntigo = (buf) => buf.length >= 512 && buf.subarray(0, 8).equals(MAGICO);

const FIM = 0xfffffffe;

function fluxoDoWorkbook(buf) {
  const tamSetor = 1 << buf.readUInt16LE(0x1e);
  const tamMini = 1 << buf.readUInt16LE(0x20);
  const corteMini = buf.readUInt32LE(0x38);
  const setor = (n) => {
    const ini = (n + 1) * tamSetor;
    if (ini + tamSetor > buf.length + tamSetor) throw new Error("O arquivo .xls está incompleto ou corrompido.");
    return buf.subarray(ini, Math.min(ini + tamSetor, buf.length));
  };

  // Tabela de alocação (FAT): os setores dela estão listados no cabeçalho
  // (109 primeiros) e, se houver mais, numa corrente de setores DIFAT.
  const setoresFat = [];
  for (let i = 0; i < 109; i++) { const s = buf.readUInt32LE(0x4c + i * 4); if (s < 0xfffffffa) setoresFat.push(s); }
  let difat = buf.readUInt32LE(0x44), guarda = 0;
  while (difat < 0xfffffffa && guarda++ < 10000) {
    const d = setor(difat), por = tamSetor / 4 - 1;
    for (let i = 0; i < por; i++) { const s = d.readUInt32LE(i * 4); if (s < 0xfffffffa) setoresFat.push(s); }
    difat = d.readUInt32LE(por * 4);
  }
  const fat = [];
  for (const s of setoresFat) { const d = setor(s); for (let i = 0; i + 4 <= d.length; i += 4) fat.push(d.readUInt32LE(i)); }

  const corrente = (inicio, tabela) => {
    const lista = []; let s = inicio, guarda2 = 0;
    while (s < 0xfffffffa && guarda2++ < 2000000) { lista.push(s); s = tabela[s]; if (s === undefined) break; }
    return lista;
  };
  const lerGrande = (inicio, tamanho) =>
    Buffer.concat(corrente(inicio, fat).map(setor)).subarray(0, tamanho);

  // Diretório: entradas de 128 bytes, a primeira é a raiz (que guarda o mini fluxo).
  const dir = lerGrande(buf.readUInt32LE(0x30), Infinity);
  const entradas = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const lenNome = dir.readUInt16LE(p + 0x40);
    const nome = dir.toString("utf16le", p, p + Math.max(0, lenNome - 2));
    entradas.push({ nome, tipo: dir[p + 0x42], inicio: dir.readUInt32LE(p + 0x74), tamanho: dir.readUInt32LE(p + 0x78) });
  }
  const raiz = entradas.find(e => e.tipo === 5);
  const alvo = entradas.find(e => e.tipo === 2 && /^(workbook|book)$/i.test(e.nome));
  if (!alvo) throw new Error("Este arquivo não é uma planilha do Excel (não achei a pasta de trabalho dentro dele).");

  if (alvo.tamanho >= corteMini || !raiz) return lerGrande(alvo.inicio, alvo.tamanho);
  // Fluxo pequeno: mora no mini fluxo da raiz, em blocos de 64 bytes.
  const miniFat = [];
  let mf = buf.readUInt32LE(0x3c);
  for (const s of corrente(mf, fat)) { const d = setor(s); for (let i = 0; i + 4 <= d.length; i += 4) miniFat.push(d.readUInt32LE(i)); }
  const mini = lerGrande(raiz.inicio, raiz.tamanho);
  return Buffer.concat(corrente(alvo.inicio, miniFat).map(n => mini.subarray(n * tamMini, (n + 1) * tamMini))).subarray(0, alvo.tamanho);
}

const cp1252 = (() => { try { return new TextDecoder("windows-1252"); } catch { return null; } })();
const texto8 = (b) => (cp1252 ? cp1252.decode(b) : b.toString("latin1"));

/* Texto do BIFF8 a partir de uma lista de pedaços (o registro e os CONTINUE
   que vêm depois). Quando o texto atravessa para o próximo pedaço, o novo
   pedaço começa com um byte que diz se os caracteres seguintes são de 1 ou 2
   bytes — é o detalhe que, se ignorado, embaralha todo o resto da lista. */
function leitor(pedacos) {
  let i = 0, p = 0;
  const atual = () => pedacos[i];
  const garantir = () => { while (i < pedacos.length && p >= pedacos[i].length) { i++; p = 0; } };
  const u8 = () => { garantir(); return pedacos[i][p++]; };
  const u16 = () => u8() | (u8() << 8);
  const u32 = () => (u16() | (u16() << 16)) >>> 0;
  const pular = (n) => { while (n > 0) { garantir(); if (i >= pedacos.length) return; const k = Math.min(n, atual().length - p); p += k; n -= k; } };
  const textoUnicode = (cch, comFlags = true) => {
    let flags = comFlags ? u8() : 0;
    const rico = flags & 0x08 ? u16() : 0;
    const ext = flags & 0x04 ? u32() : 0;
    let alto = flags & 0x01, s = "", resta = cch;
    while (resta > 0) {
      if (i < pedacos.length && p >= atual().length) { i++; p = 0; if (i >= pedacos.length) break; alto = atual()[p++] & 0x01; }
      if (i >= pedacos.length) break;
      const cabe = alto ? Math.floor((atual().length - p) / 2) : atual().length - p;
      const n = Math.min(resta, cabe);
      if (n <= 0) { p = atual().length; continue; }
      s += alto ? atual().toString("utf16le", p, p + n * 2) : texto8(atual().subarray(p, p + n));
      p += alto ? n * 2 : n; resta -= n;
    }
    pular(rico * 4); pular(ext);
    return s;
  };
  return { u8, u16, u32, textoUnicode, fim: () => { garantir(); return i >= pedacos.length; } };
}

const rkParaNumero = (rk) => {
  let v;
  if (rk & 0x02) v = rk >> 2;
  else { const b = Buffer.alloc(8); b.writeInt32LE(rk & 0xfffffffc, 4); v = b.readDoubleLE(0); }
  return rk & 0x01 ? v / 100 : v;
};

function dataDoExcel(n) {
  const d = new Date(Math.round((n - 25569) * 86400000));
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
}
const numeroEmTexto = (n) => (Number.isInteger(n) ? String(n) : String(+n.toFixed(10)));

const FORMATOS_DATA = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const formatoEhData = (f) => /[dmy]/i.test(f.replace(/"[^"]*"|\[[^\]]*\]/g, "")) && !/[hs]/i.test(f.replace(/"[^"]*"|\[[^\]]*\]/g, ""));

/* Devolve a primeira planilha como matriz de texto, no mesmo formato do
   `lerXlsx`: buracos viram "" para a coluna 3 continuar sendo a coluna 3. */
export function lerXls(buf) {
  const wb = fluxoDoWorkbook(buf);
  const registros = [];
  for (let p = 0; p + 4 <= wb.length;) {
    const tipo = wb.readUInt16LE(p), tam = wb.readUInt16LE(p + 2);
    registros.push({ tipo, dados: wb.subarray(p + 4, p + 4 + tam) });
    p += 4 + tam;
  }

  let biff8 = true, sst = [], xfs = [], formatosData = new Set(FORMATOS_DATA);
  let folhas = 0, naFolha = false, terminou = false, esperaString = null;
  const linhas = [];
  const por = (lin, col, v) => {
    if (lin > 200000 || col > 1000) return;
    while (linhas.length <= lin) linhas.push([]);
    const l = linhas[lin];
    while (l.length < col) l.push("");
    l[col] = v;
  };
  const numeroNaCelula = (ixfe, n) => {
    const f = xfs[ixfe];
    return f !== undefined && formatosData.has(f) && n > 1 ? dataDoExcel(n) : numeroEmTexto(n);
  };

  for (let k = 0; k < registros.length && !terminou; k++) {
    const { tipo, dados: d } = registros[k];
    if (tipo === 0x0809 || tipo === 0x0209 || tipo === 0x0409) {     // BOF
      if (tipo === 0x0809) biff8 = d.readUInt16LE(0) === 0x0600;
      const sub = d.length >= 4 ? d.readUInt16LE(2) : 0x10;
      if (sub === 0x0010) { folhas++; naFolha = folhas === 1; } else if (sub !== 0x0005) naFolha = false;
      continue;
    }
    if (tipo === 0x002f) throw new Error("A planilha está protegida por senha. Abra no Excel, tire a senha e salve de novo.");
    if (tipo === 0x000a) { if (naFolha) terminou = true; naFolha = false; continue; } // EOF
    if (tipo === 0x00e0) { xfs.push(d.readUInt16LE(2)); continue; }                  // XF
    if (tipo === 0x041e) {                                                            // FORMAT
      const id = d.readUInt16LE(0);
      let f = "";
      try {
        if (biff8) f = leitor([d.subarray(4)]).textoUnicode(d.readUInt16LE(2));
        else f = texto8(d.subarray(3, 3 + d[2]));
      } catch { f = ""; }
      if (formatoEhData(f)) formatosData.add(id);
      continue;
    }
    if (tipo === 0x00fc) {                                                            // SST
      const pedacos = [d];
      while (k + 1 < registros.length && registros[k + 1].tipo === 0x003c) pedacos.push(registros[++k].dados);
      const r = leitor(pedacos);
      r.u32(); const unicos = r.u32();
      for (let n = 0; n < unicos && !r.fim(); n++) sst.push(r.textoUnicode(r.u16()));
      continue;
    }
    if (!naFolha) continue;

    if (tipo === 0x00fd) por(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? "");      // LABELSST
    else if (tipo === 0x0204 || tipo === 0x00d6) {                                                     // LABEL / RSTRING
      const cch = d.readUInt16LE(6);
      por(d.readUInt16LE(0), d.readUInt16LE(2), biff8 ? leitor([d.subarray(8)]).textoUnicode(cch) : texto8(d.subarray(8, 8 + cch)));
    } else if (tipo === 0x0203) por(d.readUInt16LE(0), d.readUInt16LE(2), numeroNaCelula(d.readUInt16LE(4), d.readDoubleLE(6))); // NUMBER
    else if (tipo === 0x027e) por(d.readUInt16LE(0), d.readUInt16LE(2), numeroNaCelula(d.readUInt16LE(4), rkParaNumero(d.readInt32LE(6)))); // RK
    else if (tipo === 0x00bd) {                                                                        // MULRK
      const lin = d.readUInt16LE(0); let col = d.readUInt16LE(2);
      for (let p = 4; p + 6 <= d.length - 2; p += 6, col++) por(lin, col, numeroNaCelula(d.readUInt16LE(p), rkParaNumero(d.readInt32LE(p + 2))));
    } else if (tipo === 0x0205) {                                                                      // BOOLERR
      if (!d[7]) por(d.readUInt16LE(0), d.readUInt16LE(2), d[6] ? "VERDADEIRO" : "FALSO");
    } else if (tipo === 0x0006) {                                                                      // FORMULA: o último valor calculado
      const lin = d.readUInt16LE(0), col = d.readUInt16LE(2);
      if (d.readUInt16LE(12) === 0xffff) {
        if (d[6] === 0) esperaString = [lin, col];
        else if (d[6] === 1) por(lin, col, d[8] ? "VERDADEIRO" : "FALSO");
      } else por(lin, col, numeroNaCelula(d.readUInt16LE(4), d.readDoubleLE(6)));
    } else if (tipo === 0x0207 && esperaString) {                                                      // STRING (resultado de fórmula)
      const cch = d.readUInt16LE(0);
      por(esperaString[0], esperaString[1], biff8 ? leitor([d.subarray(2)]).textoUnicode(cch) : texto8(d.subarray(2, 2 + cch)));
      esperaString = null;
    }
  }
  return linhas;
}
