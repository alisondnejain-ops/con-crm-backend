/* OS AVISOS RESPEITAM A GERÊNCIA (08/12/2026). Rodar:  npm run teste:avisos-gerencia */
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
process.env.DB_PATH = path.join(os.tmpdir(), "concrm-teste-avisos-gerencia.db");
process.env.JWT_SECRET = "teste";
for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(process.env.DB_PATH + s); } catch (e) {} }
const { default: db } = await import("../src/db.js");
const { randomUUID } = await import("crypto");
const { quemCuidaDaFila } = await import("../src/services/push.js");
const { gestaoQueVe, limparCache } = await import("../src/services/acesso.js");
const { gestorDaConta, gerenteDe } = await import("../src/services/catracas.js");
let t = Date.now() - 100000;
const conta = (nome) => { const id = "org_" + randomUUID().slice(0, 8); db.prepare("INSERT INTO orgs (id,name,adm_code,created_at) VALUES (?,?,?,?)").run(id, nome, "X-" + id, Date.now()); return id; };
const novo = (org, nome, role, cargo = null) => { const id = "u_" + randomUUID();
  db.prepare(`INSERT INTO users (id,org_id,name,email,pass_hash,role,cargo,available,created_at,status) VALUES (?,?,?,?,?,?,?,1,?,'ativo')`).run(id, org, nome, id + "@t.com", "x", role, cargo, t++); return id; };
const nivel = (org, nome, resp) => { const id = "niv_" + randomUUID(); db.prepare("INSERT INTO estrutura_niveis (id,org_id,nome,ordem,created_at,responsavel_id) VALUES (?,?,?,?,?,?)").run(id, org, nome, 0, Date.now(), resp); return id; };

const org = conta("Com diretoria");
const gerA = novo(org, "Gerente A", "adm"), gerB = novo(org, "Gerente B", "adm"); // criados antes da diretora
const dir = novo(org, "Diretora", "adm", "diretor");
const ana = novo(org, "Ana", "corretor"), caio = novo(org, "Caio", "corretor");
const nA = nivel(org, "A", gerA), nB = nivel(org, "B", gerB);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nA, ana);
db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(nB, caio);
limparCache();
let falhas = 0;
const caso = (n, f) => { try { f(); console.log("  ✓ " + n); } catch (e) { falhas++; console.log("  ✗ " + n + "\n    " + e.message); } };

caso("1. Lead sem dono (fila, sem atendente ativa): avisa a diretoria, não os gerentes", () => {
  const ids = quemCuidaDaFila(org);
  assert.ok(ids.includes(dir)); assert.ok(!ids.includes(gerA)); assert.ok(!ids.includes(gerB));
});
caso("2. Lead da Ana: a gestão avisada é a diretoria e o gerente dela, não o da outra gerência", () => {
  const ids = gestaoQueVe(org, ana);
  assert.deepEqual(new Set(ids), new Set([dir, gerA]));
  assert.deepEqual(new Set(gestaoQueVe(org, null)), new Set([dir]), "sem dono: só quem vê a casa");
});
caso("3. O gestor da conta (lead repetido, destino 'gestor' da catraca) é quem vê a casa, não o primeiro gerente criado", () => {
  assert.equal(gestorDaConta(org), dir);
  assert.equal(gerenteDe(org, ana), gerA, "o gerente da Ana continua sendo o dela");
  assert.equal(gerenteDe(org, caio), gerB);
});
caso("3b. O diretor não recebe LEAD sozinho (21/12/2026): sai da conta quando o lead vai para alguém", () => {
  assert.equal(gestorDaConta(org, { lead: true }), null, "só gerentes restritos e o diretor: o lead fica na fila");
  const solto = novo(org, "Zeca", "corretor");
  assert.notEqual(gerenteDe(org, solto, { lead: true }), dir, "corretor sem nível não sobe até o diretor");
  const nTopo = nivel(org, "Diretoria", dir);
  db.prepare("UPDATE estrutura_niveis SET pai_id=? WHERE id=?").run(nTopo, nA);
  db.prepare("UPDATE estrutura_niveis SET responsavel_id=NULL WHERE id=?").run(nA);
  assert.equal(gerenteDe(org, ana), dir, "para avisar, continua subindo até a diretoria");
  assert.notEqual(gerenteDe(org, ana, { lead: true }), dir, "para entregar o lead, o diretor é pulado");
  db.prepare("UPDATE users SET na_catraca=1 WHERE id=?").run(dir);
  assert.equal(gerenteDe(org, ana, { lead: true }), dir, "com a chave Entra na catraca, ele volta a receber");
  assert.equal(gestorDaConta(org, { lead: true }), dir);
  db.prepare("UPDATE users SET na_catraca=NULL WHERE id=?").run(dir);
  db.prepare("UPDATE estrutura_niveis SET responsavel_id=?, pai_id=NULL WHERE id=?").run(gerA, nA);
});
caso("4. Conta sem diretor: nada muda (todos os gestores veem a casa)", () => {
  const o2 = conta("Sem diretoria");
  const g1 = novo(o2, "G1", "adm"), g2 = novo(o2, "G2", "adm"), c = novo(o2, "C", "corretor");
  const n1 = nivel(o2, "N1", g1); db.prepare("UPDATE users SET nivel_id=? WHERE id=?").run(n1, c); limparCache();
  assert.deepEqual(new Set(quemCuidaDaFila(o2)), new Set([g1, g2]));
  assert.deepEqual(new Set(gestaoQueVe(o2, null)), new Set([g1, g2]));
  assert.equal(gestorDaConta(o2), g1);
});
caso("5. Com atendente ativa, a fila continua indo só para ela", () => {
  const sdr = novo(org, "Atendente", "sdr"); limparCache();
  assert.deepEqual(quemCuidaDaFila(org), [sdr]);
});
console.log(falhas ? `\n${falhas} falha(s).` : "\nOK — avisos por gerência.");
process.exit(falhas ? 1 : 0);
