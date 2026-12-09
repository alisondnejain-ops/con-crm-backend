/* PERMISSÕES POR PESSOA OU POR GRUPO (28/11/2026, pedido do Fernando).

   Uma regra diz, para UMA PESSOA ou para um GRUPO da estrutura (um nível,
   filtrado por função: todos, o responsável, gestores, corretores ou
   atendentes):
     - escopo: quais LEADS a pessoa vê —
         'proprio'  = só a carteira dela;
         'equipe'   = os leads das pessoas das equipes autorizadas (ou, sem
                      escolha, do nível dela e dos de baixo), mais os dela;
         'operacao' = todos os leads da imobiliária.
     - ferramentas: o que pode fazer em cada ferramenta (entrega B).

   SEM REGRA, VALE O DE SEMPRE: gestor e atendente veem a operação, corretor
   vê a carteira dele. É o que garante que nenhuma conta muda até o gestor
   configurar alguma coisa.

   Ordem: a regra da PESSOA vale mais que a de grupo; entre grupos, o nível
   mais próximo dela (o dela, depois o de cima…), e dentro do mesmo nível a
   regra da função dela vale mais que a de "todos".

   Este arquivo só importa o banco: auth.js usa ele em podeVerLead. */
import { randomUUID } from "node:crypto";
import db from "../db.js";

export const ESCOPOS = ["proprio", "equipe", "operacao"];
export const QUEM = ["todos", "responsavel", "diretor", "gestor", "corretor", "atendente"];
const FUNCAO_DO_PAPEL = { adm: "gestor", corretor: "corretor", sdr: "atendente" };

/* As ferramentas e as ações que existem em cada uma (o resto é "—" na tela).

   PARTES (05/12/2026, pedido do Ali: "configurações tem muuuita função
   dentro"): cada ferramenta pode se abrir em partes, cada uma com as próprias
   ações. Na tabela salva, a parte mora na chave "ferramenta.parte"; a chave da
   ferramenta continua existindo, com cada ação marcada quando alguma parte a
   tem — é ela que o menu lê e que vale para as tabelas salvas antes das partes.

   `herda`: a ação da ferramenta que a parte copia quando a tabela salva não tem
   a parte ainda (apagar mensagem era "editar" do funil antes de ter parte).
   `soRestringe`: marcar não dá a quem a função não dá — só desmarcar tira.
   Transferir lead é assim porque a rota da supervisão não confere de quem é o
   lead; liberar para um corretor seria deixá-lo repassar o lead de qualquer um. */
export const FERRAMENTAS = [
  { id: "painel", nome: "Painel e indicadores", acoes: ["consultar"] },
  { id: "relatorios", nome: "Relatórios e Score", acoes: ["consultar", "exportar"] },
  { id: "funil", nome: "Funil e ficha", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    // Toda função já tem: marcar não libera as rotas da supervisão que moram em /leads.
    { id: "leads", nome: "Leads, conversa e ficha", acoes: ["consultar", "criar", "editar"], soRestringe: true },
    { id: "etapa", nome: "Mover etapa e funil", acoes: ["editar"] },
    { id: "repasse", nome: "Transferir lead", acoes: ["editar"] },
    { id: "venda", nome: "Registrar venda", acoes: ["editar"] },
    { id: "dados", nome: "Temperatura, tags e observações", acoes: ["editar"] },
    { id: "apagar", nome: "Apagar mensagem", acoes: ["excluir"], herda: { excluir: "editar" } },
    { id: "pessoal", nome: "Conversa pessoal", acoes: ["excluir"], herda: { excluir: "editar" } },
    { id: "excluir", nome: "Excluir lead e LGPD", acoes: ["excluir"] } ] },
  { id: "catracas", nome: "Catracas", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    { id: "config", nome: "Criar e configurar", acoes: ["consultar", "criar", "editar"] },
    { id: "relatorio", nome: "Relatório das catracas", acoes: ["consultar"] },
    { id: "excluir", nome: "Excluir catraca", acoes: ["excluir"] } ] },
  { id: "imoveis", nome: "Imóveis", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    { id: "cadastro", nome: "Cadastrar e editar", acoes: ["consultar", "criar", "editar", "excluir"] },
    { id: "situacao", nome: "Aprovar e mudar situação", acoes: ["editar"] },
    { id: "documentos", nome: "Documentos do proprietário", acoes: ["consultar", "criar", "excluir"], herda: { criar: "editar" } },
    { id: "importar", nome: "Importar catálogo", acoes: ["criar"] },
    /* Destacar no site (09/12/2026): ninguém além da diretoria tem por padrão —
       nem a gestão. `herda` aponta para uma ação que não existe, para uma
       tabela salva antes desta parte não ganhar o destaque pelo "Editar". */
    { id: "destacar", nome: "Destacar imóvel no site", acoes: ["editar"], herda: { editar: "_nunca" } },
    { id: "portais", nome: "Portais", acoes: ["consultar", "editar"], herda: { consultar: "consultar", editar: "editar" }, de: "configuracoes" } ] },
  { id: "cetrolab", nome: "Cetrolab", acoes: ["consultar", "editar"] },
  { id: "plantao", nome: "Plantão", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    { id: "escala", nome: "Escala", acoes: ["consultar", "criar", "editar", "excluir"] },
    { id: "presenca", nome: "Conferir presença", acoes: ["editar"] } ] },
  { id: "marketing", nome: "Marketing", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    { id: "disparos", nome: "Disparos em massa", acoes: ["consultar", "criar", "editar"] },
    { id: "fluxos", nome: "Fluxos", acoes: ["consultar", "criar", "editar", "excluir"] },
    { id: "redes", nome: "Redes sociais", acoes: ["consultar", "criar", "editar", "excluir"] },
    { id: "formularios", nome: "Formulários", acoes: ["consultar", "editar"], de: "configuracoes" },
    { id: "contatos", nome: "Listas de contatos e bloqueio", acoes: ["consultar", "criar", "editar"] },
    { id: "config", nome: "Termo, número e ritmo", acoes: ["consultar", "editar"] } ] },
  { id: "base", nome: "Base de leads", acoes: ["consultar", "editar", "exportar"], partes: [
    { id: "importar", nome: "Importar planilha", acoes: ["editar"] },
    { id: "lote", nome: "Ações em lote", acoes: ["editar"] },
    { id: "arrumar", nome: "Arrumar a base", acoes: ["consultar", "editar"] } ] },
  { id: "equipe", nome: "Equipe", acoes: ["consultar", "criar", "editar", "excluir"], partes: [
    { id: "pessoas", nome: "Pessoas", acoes: ["consultar", "editar", "excluir"] },
    { id: "estrutura", nome: "Estrutura", acoes: ["consultar", "criar", "editar", "excluir"] },
    { id: "permissoes", nome: "Permissões", acoes: ["consultar", "editar", "excluir"] } ] },
  { id: "configuracoes", nome: "Configurações", acoes: ["consultar", "editar"], partes: [
    { id: "atendimento", nome: "Atendimento (prazo, aviso, expediente)", acoes: ["consultar", "editar"] },
    { id: "funis", nome: "Funis e etapas", acoes: ["consultar", "editar"] },
    { id: "campos", nome: "Campos e tags", acoes: ["consultar", "editar"] },
    { id: "mensagens", nome: "Mensagens prontas", acoes: ["consultar", "editar"] },
    { id: "autoatendimento", nome: "Autoatendimento (IA)", acoes: ["consultar", "editar"] },
    { id: "conexao", nome: "Conexão do WhatsApp", acoes: ["consultar", "editar"] },
    { id: "anuncios", nome: "Anúncios do Meta", acoes: ["consultar", "editar"] } ] },
];
const PARTES = new Map(FERRAMENTAS.flatMap(f => (f.partes || []).map(p => [`${f.id}.${p.id}`, { ...p, ferramenta: f }])));
export const ACOES = ["consultar", "criar", "editar", "excluir", "exportar"];

const json = (t, d) => { try { const v = JSON.parse(t || ""); return v ?? d; } catch { return d; } };

function niveisDaConta(orgId) {
  return db.prepare("SELECT id, pai_id, responsavel_id FROM estrutura_niveis WHERE org_id=?").all(orgId);
}
function abaixo(niveis, id) {
  const out = new Set([id]); const fila = [id];
  while (fila.length) { const x = fila.shift(); for (const n of niveis) if (n.pai_id === x && !out.has(n.id)) { out.add(n.id); fila.push(n.id); } }
  return out;
}
function acima(niveis, id) {
  const out = []; const visto = new Set(); let x = id;
  while (x && !visto.has(x)) { visto.add(x); out.push(x); x = (niveis.find(n => n.id === x) || {}).pai_id || null; }
  return out;
}

function formatar(r) {
  return r && { id: r.id, alvo_tipo: r.alvo_tipo, alvo_id: r.alvo_id, quem: r.quem, escopo: r.escopo || null,
    equipes: json(r.equipes_json, []), funis: json(r.funis_json, []), ferramentas: json(r.ferramentas_json, null), atualizado_em: r.atualizado_em };
}

/* A regra que vale para esta pessoa, ou null. */
export function regraDe(orgId, u) {
  if (!u) return null;
  const pessoa = db.prepare("SELECT * FROM acesso_regras WHERE org_id=? AND alvo_tipo='pessoa' AND alvo_id=?").get(orgId, u.id);
  if (pessoa) return formatar(pessoa);
  const niveis = niveisDaConta(orgId);
  if (!niveis.length) return null;
  const funcao = FUNCAO_DO_PAPEL[u.role] || "corretor";
  // Diretor é gestão: a regra "só os diretores" vale primeiro, e a de "só os gestores" também o alcança.
  const diretor = u.role === "adm" && u.cargo === "diretor";
  // O nível dela e os de cima; e os níveis de que ela é responsável (e os de cima deles).
  const cadeia = [];
  for (const n of niveis.filter(n => n.responsavel_id === u.id)) for (const x of acima(niveis, n.id)) if (!cadeia.includes(x)) cadeia.push(x);
  if (u.nivel_id) for (const x of acima(niveis, u.nivel_id)) if (!cadeia.includes(x)) cadeia.push(x);
  for (const nivelId of cadeia) {
    const n = niveis.find(x => x.id === nivelId);
    const regras = db.prepare("SELECT * FROM acesso_regras WHERE org_id=? AND alvo_tipo='nivel' AND alvo_id=?").all(orgId, nivelId);
    if (!regras.length) continue;
    const ehResp = n && n.responsavel_id === u.id;
    const membro = u.nivel_id && abaixo(niveis, nivelId).has(u.nivel_id);
    const achar = (q) => regras.find(r => r.quem === q);
    const r = (ehResp && achar("responsavel")) || (membro && diretor && achar("diretor")) || (membro && achar(funcao)) || ((membro || ehResp) && achar("todos"));
    if (r) return formatar(r);
  }
  return null;
}

const CACHE = new Map(); // userId -> { em, valor }
export const limparCache = () => CACHE.clear();

/* Quais leads a pessoa vê: { tipo, ids: Set|null, fila, explicito }.
   ids nulo = a operação inteira. */
export function alcanceDe(user) {
  if (!user || !user.id) return { tipo: "proprio", ids: new Set(), fila: false, explicito: false };
  const c = CACHE.get(user.id);
  if (c && Date.now() - c.em < 15000) return c.valor;
  const u = db.prepare("SELECT id, org_id, role, cargo, nivel_id, COALESCE(master,0) master FROM users WHERE id=?").get(user.id);
  let valor;
  if (!u) valor = { tipo: "proprio", ids: new Set([user.id]), fila: false, explicito: false };
  else {
    const orgId = user.org_id || u.org_id;
    const org = db.prepare("SELECT tipo, dono_user_id FROM orgs WHERE id=?").get(orgId) || {};
    const dono = org.tipo === "autonomo" && org.dono_user_id === u.id;
    const regra = (dono || u.master) ? null : regraDe(orgId, u);
    const sup = u.role === "adm" || u.role === "sdr" || dono || !!u.master;
    /* GERENTE (05/12/2026, pedido do Ali): o gestor que é responsável de um
       nível da Estrutura, numa conta com diretor, vê só a gerência dele — leads,
       números e pessoas. A visão da operação inteira é da diretoria. Regra
       explícita da aba Permissões continua valendo por cima. */
    const ehGerente = gerenteRestrito(orgId, u);
    const gerente = !(regra && regra.escopo) && ehGerente;
    const tipo = regra && regra.escopo ? regra.escopo : gerente ? "equipe" : (sup ? "operacao" : "proprio");
    if (tipo === "operacao") valor = { tipo, ids: null, fila: true, explicito: !!(regra && regra.escopo), ferramentas: (regra && regra.ferramentas) || null };
    else {
      const ids = new Set([u.id]);
      let niveisVistos = null;
      if (tipo === "equipe") {
        const niveis = niveisDaConta(orgId);
        let base = ((regra && regra.equipes) || []).filter(id => niveis.some(n => n.id === id));
        if (!base.length && gerente) base = niveis.filter(n => n.responsavel_id === u.id).map(n => n.id);
        // O gerente é MEMBRO de um nível de cima (a diretoria dele): "a equipe dele" é a que ele chefia, nunca o nível de cima inteiro.
        if (!base.length && ehGerente) base = niveis.filter(n => n.responsavel_id === u.id).map(n => n.id);
        if (!base.length) base = [...niveis.filter(n => n.responsavel_id === u.id).map(n => n.id), ...(u.nivel_id ? [u.nivel_id] : [])];
        const todosNiveis = new Set(); for (const b of base) for (const x of abaixo(niveis, b)) todosNiveis.add(x);
        niveisVistos = todosNiveis;
        if (todosNiveis.size) {
          const lista = [...todosNiveis];
          for (const p of db.prepare(`SELECT id FROM users WHERE org_id=? AND nivel_id IN (${lista.map(() => "?").join(",")})`).all(orgId, ...lista)) ids.add(p.id);
          for (const n of niveis) if (todosNiveis.has(n.id) && n.responsavel_id) ids.add(n.responsavel_id);
        }
      }
      valor = { tipo, ids, fila: u.role === "sdr", explicito: !!(regra && regra.escopo) || !!gerente, gerente: !!gerente, niveis: niveisVistos,
        ...funisInteiros(orgId, regra),
        ferramentas: (regra && regra.ferramentas) || (gerente ? padraoDoGerente() : null),
        // A tabela do gerente sem regra só FECHA; abrir por cima do papel é só a que a diretoria salvou.
        so_fecha: !!gerente && !(regra && regra.ferramentas) };
    }
  }
  CACHE.set(user.id, { em: Date.now(), valor });
  return valor;
}

/* FUNIS COM VISÃO COMPLETA (08/12/2026, pedido do Fernando: "os gerentes não
   conseguem visualizar os leads do Funil de Reativação e do Funil SDR").
   A regra pode listar funis que a pessoa vê INTEIROS, com qualquer dono —
   lá os leads quase sempre estão com a atendente ou na fila, fora da
   gerência. Vale onde o funil aparece (Kanban, Atender, ficha e o funil
   desse funil na Visão geral). Os números por pessoa (Painel, Score,
   Relatórios) continuam os do alcance. Lead sem funil gravado é do funil
   padrão, como no Kanban. */
/* "Inteiro" quer dizer: a fila e os leads das ATENDENTES, mais os da gerência.
   Lead de corretor ou gestor de OUTRA equipe nunca entra (09/12/2026: o
   gerente marcado com o funil inteiro via a equipe de outro gerente). */
function funisInteiros(orgId, regra) {
  const lista = ((regra && regra.funis) || []).filter(id => db.prepare("SELECT 1 FROM pipelines WHERE id=? AND org_id=?").get(id, orgId));
  if (!lista.length) return { funis: null, funilPadrao: null, atendentes: null };
  const padrao = db.prepare("SELECT id FROM pipelines WHERE org_id=? AND is_default=1 LIMIT 1").get(orgId)?.id || null;
  const atendentes = new Set(db.prepare("SELECT id FROM users WHERE org_id=? AND role='sdr'").all(orgId).map(x => x.id));
  return { funis: new Set(lista), funilPadrao: padrao, atendentes };
}
/* Donos cujos leads o funil inteiro mostra: a gerência, as atendentes e a fila. */
export function donosDoFunilInteiro(user) {
  const a = alcanceDe(user);
  return [...new Set([...(a.ids || []), ...(a.atendentes || []), "fila"])];
}
/* O funil `pid` é visto inteiro por esta pessoa? */
export function veFunilInteiro(user, pid) {
  const a = alcanceDe(user);
  return !!(a.ids && a.funis && pid && a.funis.has(pid));
}

/* Gestor (não diretor, não master) responsável de algum nível, numa conta
   que tem diretor ativo. Sem diretor na conta, o gestor faz o que é da
   diretoria (regra das quatro funções) e continua vendo tudo. */
/* A GERÊNCIA de quem chefia um nível (09/12/2026): os níveis que ele chefia e
   os de baixo, e as pessoas deles. Não depende de "quais leads vê" — sem
   isto, a diretoria personalizar o gerente na aba Permissões (o que grava um
   escopo) o fazia deixar de ser gerente, e a liberação da Estrutura nunca
   valia. É o que limita Estrutura e Permissões para ele. null = não chefia. */
export function gerenciaDe(user) {
  if (!user || !user.id) return null;
  const u = db.prepare("SELECT id, org_id, role, cargo, COALESCE(master,0) master FROM users WHERE id=?").get(user.id);
  if (!u) return null;
  const orgId = user.org_id || u.org_id;
  if (!gerenteRestrito(orgId, u)) return null;
  const niveis = niveisDaConta(orgId);
  const vistos = new Set();
  for (const n of niveis) if (n.responsavel_id === u.id) for (const x of abaixo(niveis, n.id)) vistos.add(x);
  const ids = new Set([u.id]);
  if (vistos.size) {
    const lista = [...vistos];
    for (const p of db.prepare(`SELECT id FROM users WHERE org_id=? AND nivel_id IN (${lista.map(() => "?").join(",")})`).all(orgId, ...lista)) ids.add(p.id);
    for (const n of niveis) if (vistos.has(n.id) && n.responsavel_id) ids.add(n.responsavel_id);
  }
  return { ids, niveis: vistos, funis: alcanceDe(user).funis || null };
}
function gerenteRestrito(orgId, u) {
  if (u.role !== "adm" || u.master || u.cargo === "diretor") return false;
  /* Também o gestor que está DENTRO de um nível sem ser o responsável (09/12/2026,
     Chiabai: "leads de corretores de outros gestores aparecem para gestores
     diferentes"). Ele via a operação inteira; agora vê o nível dele e os de baixo.
     Gestor fora da Estrutura continua vendo tudo. */
  const nivel = u.nivel_id !== undefined ? u.nivel_id : db.prepare("SELECT nivel_id FROM users WHERE id=?").get(u.id)?.nivel_id;
  if (!nivel && !db.prepare("SELECT 1 FROM estrutura_niveis WHERE org_id=? AND responsavel_id=? LIMIT 1").get(orgId, u.id)) return false;
  if (nivel && !db.prepare("SELECT 1 FROM estrutura_niveis WHERE id=? AND org_id=?").get(nivel, orgId)
    && !db.prepare("SELECT 1 FROM estrutura_niveis WHERE org_id=? AND responsavel_id=? LIMIT 1").get(orgId, u.id)) return false;
  return !!db.prepare("SELECT 1 FROM users WHERE org_id=? AND role='adm' AND cargo='diretor' AND status='ativo' AND COALESCE(master,0)=0 LIMIT 1").get(orgId);
}

/* OS AVISOS RESPEITAM A GERÊNCIA (08/12/2026, pedido do Fernando: "um gestor
   recebe notificações de leads de corretores de outra gerência"). A gestão
   que deve ser avisada de um lead é a que o ENXERGA: a diretoria e os gestores
   sem restrição sempre; o gerente, só quando o lead está com alguém da
   gerência dele. Lead sem dono (a fila) não é de gerente nenhum. */
export function gestaoQueVe(orgId, assignedTo) {
  return db.prepare("SELECT id FROM users WHERE org_id = ? AND role = 'adm' AND status = 'ativo' AND COALESCE(master, 0) = 0 ORDER BY created_at")
    .all(orgId).map(u => u.id).filter(id => {
      const a = alcanceDe({ id, org_id: orgId });
      return !a.gerente || (!!assignedTo && a.ids.has(assignedTo));
    });
}
export const ehGerenteRestrito = (orgId, id) => !!alcanceDe({ id, org_id: orgId }).gerente;

/* Uma lista de pessoas ({id,…}) cortada ao alcance de quem pergunta. */
export function pessoasNoAlcance(user, lista) {
  const a = alcanceDe(user);
  return a.ids ? lista.filter(p => a.ids.has(p.id)) : lista;
}

/* O lead cabe no alcance? (o org_id é conferido por quem chama) */
export function alcancaLead(user, lead) {
  const a = alcanceDe(user);
  if (!a.ids) return true;
  if (a.funis && a.funis.has(lead.pipeline_id || a.funilPadrao)
    && (!lead.assigned_to || a.ids.has(lead.assigned_to) || a.atendentes.has(lead.assigned_to))) return true;
  if (!lead.assigned_to) return a.fila;
  return a.ids.has(lead.assigned_to);
}

/* O filtro de pessoas de um relatório, limitado ao alcance. `atual` é o que
   veio na query (id, "a,b", lista, "fila"). Devolve string (uma) ou lista. */
export function limitarResponsavel(user, atual, { leituraEquipe = false } = {}) {
  const a = alcanceDe(user);
  if (!a.ids) return atual;
  // O corretor com "ver os relatórios da equipe" e sem regra de escopo continua lendo a equipe.
  if (leituraEquipe && !a.explicito) return atual;
  const pode = new Set([...a.ids, ...(a.fila ? ["fila"] : [])]);
  const pedido = (Array.isArray(atual) ? atual : String(atual || "").split(",")).map(x => String(x).trim()).filter(Boolean);
  let l = pedido.filter(x => pode.has(x));
  if (!l.length) l = [...pode];
  return l.length === 1 ? l[0] : l;
}

/* ===== Leitura e gravação das regras (tela Equipe → Permissões) ===== */

export function listarRegras(orgId) {
  // Para a TELA, a tabela salva antes das partes já vem com elas preenchidas. A conferência
  // (regraDe) lê a tabela como foi salva: até o gestor salvar de novo, vale o que valia.
  return db.prepare("SELECT * FROM acesso_regras WHERE org_id=? ORDER BY atualizado_em DESC").all(orgId)
    .map(r => { const f = formatar(r); return { ...f, ferramentas: completarPartes(f.ferramentas) }; });
}

/* Tabela salva antes das partes: cada parte nasce com o que a ferramenta
   tinha (`herda`/`de` dizem de onde), para a tela mostrar o que já valia. */
function completarPartes(f) {
  if (!f || typeof f !== "object") return f;
  const out = { ...f };
  for (const [k, p] of PARTES) {
    if (out[k]) continue;
    const pai = f[p.de || p.ferramenta.id] || {};
    out[k] = Object.fromEntries(p.acoes.map(a => [a, !!pai[(p.herda && p.herda[a]) || a]]));
  }
  return out;
}

/* Cada ação da ferramenta fica marcada quando alguma parte dela a tem (é o que
   o menu lê); ação que nenhuma parte tem fica como veio. */
function agregar(out, f) {
  for (const t of FERRAMENTAS) {
    const a = {};
    for (const ac of t.acoes) {
      const com = (t.partes || []).filter(p => p.acoes.includes(ac));
      a[ac] = com.length ? com.some(p => out[`${t.id}.${p.id}`][ac]) : !!(f[t.id] && f[t.id][ac]);
    }
    out[t.id] = a;
  }
  return out;
}

function limparFerramentas(f) {
  // Nulo ou vazio = "padrão da função" (a tela só manda a tabela quando o gestor liga "Personalizar").
  if (!f || typeof f !== "object" || !Object.keys(f).length) return null;
  const comPartes = completarPartes(f);
  const out = {};
  for (const [k, p] of PARTES) { const v = comPartes[k] || {}; out[k] = Object.fromEntries(p.acoes.map(a => [a, !!v[a]])); }
  return agregar(out, f);
}

export function salvarRegra(orgId, b, quemSalvou) {
  const alvo_tipo = b.alvo_tipo === "nivel" ? "nivel" : b.alvo_tipo === "pessoa" ? "pessoa" : null;
  if (!alvo_tipo) return { erro: "Escolha uma pessoa ou um grupo." };
  const alvo_id = String(b.alvo_id || "");
  if (alvo_tipo === "pessoa" && !db.prepare("SELECT 1 FROM users WHERE id=? AND org_id=? AND COALESCE(master,0)=0").get(alvo_id, orgId))
    return { erro: "Pessoa não encontrada.", status: 404 };
  if (alvo_tipo === "nivel" && !db.prepare("SELECT 1 FROM estrutura_niveis WHERE id=? AND org_id=?").get(alvo_id, orgId))
    return { erro: "Nível não encontrado.", status: 404 };
  const quem = alvo_tipo === "pessoa" ? "todos" : (QUEM.includes(b.quem) ? b.quem : "todos");
  const escopo = b.escopo == null || b.escopo === "" ? null : (ESCOPOS.includes(b.escopo) ? b.escopo : undefined);
  if (escopo === undefined) return { erro: "Escopo inválido." };
  const niveis = new Set(niveisDaConta(orgId).map(n => n.id));
  const equipes = escopo === "equipe" ? [...new Set((Array.isArray(b.equipes) ? b.equipes : []).map(String))].filter(id => niveis.has(id)) : [];
  const funis = [...new Set((Array.isArray(b.funis) ? b.funis : []).map(String))]
    .filter(id => db.prepare("SELECT 1 FROM pipelines WHERE id=? AND org_id=?").get(id, orgId));
  const ferramentas = limparFerramentas(b.ferramentas);
  const existe = db.prepare("SELECT id FROM acesso_regras WHERE org_id=? AND alvo_tipo=? AND alvo_id=? AND quem=?").get(orgId, alvo_tipo, alvo_id, quem);
  const funisJson = funis.length ? JSON.stringify(funis) : null;
  if (existe) db.prepare("UPDATE acesso_regras SET escopo=?, equipes_json=?, funis_json=?, ferramentas_json=?, atualizado_por=?, atualizado_em=? WHERE id=?")
    .run(escopo, JSON.stringify(equipes), funisJson, ferramentas ? JSON.stringify(ferramentas) : null, quemSalvou || null, Date.now(), existe.id);
  else db.prepare("INSERT INTO acesso_regras (id,org_id,alvo_tipo,alvo_id,quem,escopo,equipes_json,funis_json,ferramentas_json,atualizado_por,atualizado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run("acr_" + randomUUID(), orgId, alvo_tipo, alvo_id, quem, escopo, JSON.stringify(equipes), funisJson, ferramentas ? JSON.stringify(ferramentas) : null, quemSalvou || null, Date.now());
  limparCache();
  return { ok: true, regras: listarRegras(orgId) };
}

export function apagarRegra(orgId, id) {
  const r = db.prepare("DELETE FROM acesso_regras WHERE id=? AND org_id=?").run(id, orgId);
  limparCache();
  return r.changes ? { ok: true, regras: listarRegras(orgId) } : { erro: "Regra não encontrada.", status: 404 };
}

/* ===== A TABELA DE FERRAMENTAS VALENDO (entrega B, 28/11/2026) =====

   Sem tabela salva na regra, vale o papel, como sempre. Com tabela salva,
   ela é a verdade para aquela pessoa: o que está desmarcado é recusado (403),
   e o que está marcado e o papel não daria passa pelas travas `roles(...)`
   (o gestor deu de propósito). O que não está na tabela (WhatsApp, repasse,
   push, hub) continua só com o papel.

   PADRAO é o que cada função faz hoje — é ele que a tela mostra marcado quando
   ainda não há tabela, para salvar sem tirar nada sem querer. */
/* O PADRÃO DO GERENTE (05/12/2026, pedido do Ali): o que a gestão da casa faz,
   menos o que mexe na operação inteira — Marketing (disparos, fluxos, redes,
   formulários), Configurações e montar catraca. Só abre se a diretoria liberar
   na aba Permissões (a tabela da regra dele passa a valer no lugar desta). */
const FECHADO_AO_GERENTE = (k) => k.startsWith("marketing.") || k.startsWith("configuracoes.");
/* Estrutura e Permissões da gerência (08/12/2026): o gerente vê; mexer só com a liberação da diretoria. */
const SO_VER_AO_GERENTE = (k) => k === "equipe.estrutura" || k === "equipe.permissoes";
export function padraoDoGerente() {
  const out = Object.fromEntries([...PARTES].map(([k, p]) => [k, Object.fromEntries(p.acoes.map(a =>
    [a, !FECHADO_AO_GERENTE(k) && !(k === "catracas.config" && a !== "consultar") && !(k === "catracas.excluir")
      // Escala do plantão desmarcada (05/12/2026, pedido do Ali): ele monta só a do time dele, pela regra do plantão.
      && !(k === "plantao.escala" && a !== "consultar")
      && !(SO_VER_AO_GERENTE(k) && a !== "consultar") && k !== "imoveis.destacar"]))]));
  // Ferramentas sem partes (Painel, Relatórios, Cetrolab): abertas, como para a gestão.
  return agregar(out, Object.fromEntries(FERRAMENTAS.map(t => [t.id, Object.fromEntries(t.acoes.map(a => [a, true]))])));
}
const tudo = () => agregar(Object.fromEntries([...PARTES].map(([k, p]) => [k, Object.fromEntries(p.acoes.map(a => [a, true]))])), {});
/* O padrão de cada parte é o que a função faz hoje: do que a ferramenta dá,
   menos o que a rota da parte recusa àquela função. */
const PADRAO_PARTES = {
  sdr: { "funil.leads": ["consultar", "criar", "editar"], "funil.etapa": ["editar"], "funil.repasse": ["editar"], "funil.venda": ["editar"],
    "funil.dados": ["editar"], "funil.apagar": ["excluir"], "funil.pessoal": ["excluir"],
    "catracas.config": ["consultar"], "catracas.relatorio": ["consultar"],
    "imoveis.cadastro": ["consultar", "criar", "editar"], "imoveis.situacao": ["editar"], "imoveis.documentos": ["consultar", "criar"],
    "plantao.escala": ["consultar", "editar"], "plantao.presenca": ["editar"],
    "equipe.pessoas": ["consultar"], "equipe.estrutura": ["consultar"],
    "configuracoes.funis": ["consultar", "editar"], "configuracoes.campos": ["consultar", "editar"], "configuracoes.mensagens": ["consultar", "editar"],
    "configuracoes.autoatendimento": ["consultar", "editar"], "configuracoes.conexao": ["consultar"] },
  corretor: { "funil.leads": ["consultar", "criar", "editar"], "funil.etapa": ["editar"], "funil.repasse": ["editar"], "funil.venda": ["editar"],
    "funil.dados": ["editar"], "funil.apagar": ["excluir"], "funil.pessoal": ["excluir"],
    "imoveis.cadastro": ["consultar", "criar", "editar"], "imoveis.situacao": ["editar"], "imoveis.documentos": ["consultar", "criar"],
    "plantao.escala": ["consultar"] },
};
export function padraoFerramentas(role) {
  if (role === "adm") { const t = tudo(); t["imoveis.destacar"] = { editar: false }; return t; }
  const o = PADRAO_PARTES[role === "sdr" ? "sdr" : "corretor"];
  const out = Object.fromEntries([...PARTES].map(([k, p]) => [k, Object.fromEntries(p.acoes.map(a => [a, (o[k] || []).includes(a)]))]));
  // Ferramentas sem partes e ações que nenhuma parte tem.
  const soPai = { painel: ["consultar"], relatorios: ["consultar"] };
  return agregar(out, Object.fromEntries(FERRAMENTAS.map(f => [f.id, Object.fromEntries(f.acoes.map(a => [a, (soPai[f.id] || []).includes(a)]))])));
}

/* De qual ferramenta e ação é este pedido; null = a tabela não decide. */
function ferramentaAntiga(metodo, caminho) {
  const M = String(metodo || "GET").toUpperCase(), c = String(caminho || "").split("?")[0].replace(/\/+$/, "") || "/";
  const porMetodo = (exato) => M === "GET" ? "consultar" : M === "DELETE" ? "excluir" : (M === "POST" && exato) ? "criar" : "editar";
  const pre = (p) => c === p || c.startsWith(p + "/");
  if (pre("/leads/lote") || pre("/leads/import")) return { id: "base", acao: M === "GET" ? "consultar" : "editar" };
  if (c === "/leads/export") return { id: "base", acao: "exportar" };
  if (c === "/leads") return { id: "funil", acao: M === "POST" ? "criar" : "consultar" };
  if (/^\/leads\/[^/]+$/.test(c) && M === "DELETE") return { id: "funil", acao: "excluir" };
  if (/^\/leads\/[^/]+\/(lgpd\/anonimizar|pessoal)$/.test(c) && M === "POST") return { id: "funil", acao: "excluir" };
  if (pre("/leads") || pre("/tarefas")) return { id: "funil", acao: M === "GET" ? "consultar" : "editar" };
  if (pre("/painel")) return M === "GET" ? { id: "painel", acao: "consultar" } : null;
  if (pre("/reports")) return M === "GET" ? { id: "relatorios", acao: "consultar" } : null;
  if (pre("/distribution/catracas")) return { id: "catracas", acao: porMetodo(c === "/distribution/catracas") };
  if (pre("/produtos")) return { id: "imoveis", acao: /^\/produtos\/[^/]+\/midias\//.test(c) && M === "DELETE" ? "editar" : porMetodo(c === "/produtos") };
  if (pre("/site")) return { id: "cetrolab", acao: M === "GET" ? "consultar" : "editar" };
  if (pre("/plantoes")) return { id: "plantao", acao: porMetodo(true) };
  if (pre("/marketing") || pre("/redes")) return { id: "marketing", acao: porMetodo(true) };
  if (pre("/auth/users")) return { id: "equipe", acao: porMetodo(c === "/auth/users") };
  if (pre("/estrutura") && c !== "/estrutura/meu-alcance") return { id: "equipe", acao: M === "GET" ? "consultar" : "editar" };
  // Configurações: só a escrita é conferida — a leitura alimenta telas do dia a dia (mensagens prontas, selo do WhatsApp, etapas).
  if ((pre("/config") || pre("/pipelines") || pre("/tags") || pre("/portais") || pre("/anuncios-meta")) && M !== "GET")
    return { id: "configuracoes", acao: "editar" };
  return null;
}

/* De qual PARTE é este pedido: ["ferramenta.parte", ação]. Ação nula = a
   parte não confere este pedido (vale a ferramenta, como antes) — é o caso das
   leituras de Configurações, Equipe e Imóveis que alimentam telas do dia a dia
   (mensagens prontas, etapas, lista de pessoas, o imóvel enviado na conversa). */
function parteDaRota(M, c) {
  const G = M === "GET", pre = (p) => c === p || c.startsWith(p + "/");
  const porMetodo = (exato) => G ? "consultar" : M === "DELETE" ? "excluir" : (M === "POST" && exato) ? "criar" : "editar";
  if (c === "/leads/export") return null;
  if (pre("/leads/import")) return ["base.importar", "editar"];  // e /leads/import/ler (05/12/2026)
  if (pre("/leads/lote/acao")) return ["base.lote", "editar"];
  if (pre("/leads/lote")) return ["base.arrumar", G ? "consultar" : "editar"];
  if (/^\/leads\/[^/]+\/(stage|sugestao-etapa)$/.test(c) && !G) return ["funil.etapa", "editar"];
  if (/^\/leads\/[^/]+\/venda$/.test(c) && !G) return ["funil.venda", "editar"];
  if (/^\/leads\/[^/]+\/(temperatura|observacoes(\/[^/]+)?|tags\/[^/]+)$/.test(c) && !G) return ["funil.dados", "editar"];
  if (/^\/leads\/[^/]+\/messages\/[^/]+$/.test(c) && M === "DELETE") return ["funil.apagar", "excluir"];
  if (/^\/triagem\/leads\/[^/]+\/pessoal$/.test(c) && M === "POST") return ["funil.pessoal", "excluir"];
  if ((/^\/leads\/[^/]+$/.test(c) && M === "DELETE") || /^\/leads\/[^/]+\/lgpd\/anonimizar$/.test(c)) return ["funil.excluir", "excluir"];
  if (["/distribution/transfer", "/distribution/next", "/distribution/handoff", "/distribution/assumir", "/distribution/devolver", "/distribution/catraca-do-lead"].includes(c) && !G)
    return ["funil.repasse", "editar"];
  // A fila sem dono é da Catraca, não do funil de cada um.
  if (c === "/leads/queue") return ["catracas.config", "consultar"];
  if (pre("/leads/importacoes") || pre("/leads/grupos-antigos")) return ["base.importar", "editar"];
  if (c === "/leads/reanalise") return ["base.arrumar", G ? "consultar" : "editar"];
  if (/^\/leads\/[^/]+\/lgpd$/.test(c)) return ["funil.excluir", "excluir"];
  if (pre("/leads") || pre("/tarefas")) return ["funil.leads", G ? "consultar" : (c === "/leads" && M === "POST") ? "criar" : "editar"];
  if (c === "/distribution/catracas/relatorio" || /^\/distribution\/catracas\/[^/]+\/relatorio$/.test(c)) return ["catracas.relatorio", "consultar"];
  if (/^\/distribution\/catracas\/[^/]+$/.test(c) && M === "DELETE") return ["catracas.excluir", "excluir"];
  if (pre("/distribution/catracas")) return ["catracas.config", porMetodo(c === "/distribution/catracas")];
  if (["/distribution/prazo", "/distribution/leitura", "/distribution/pais", "/distribution/sem-resposta", "/distribution/expediente"].includes(c) || pre("/config/formulario-site"))
    return ["configuracoes.atendimento", G ? null : "editar"];
  if (c === "/produtos/importar/tokko") return ["imoveis.importar", "criar"];
  if (/^\/produtos\/[^/]+\/status$/.test(c)) return ["imoveis.situacao", "editar"];
  if (/^\/produtos\/[^/]+\/documentos/.test(c)) return ["imoveis.documentos", G ? "consultar" : M === "DELETE" ? "excluir" : "criar"];
  // Tirar uma foto ou vídeo é editar o cadastro, não excluir o imóvel.
  if (/^\/produtos\/[^/]+\/midias\//.test(c) && M === "DELETE") return ["imoveis.cadastro", "editar"];
  if (pre("/produtos")) return ["imoveis.cadastro", G ? null : porMetodo(c === "/produtos")];
  if (pre("/portais")) return ["imoveis.portais", G ? "consultar" : "editar"];
  if (c === "/plantoes/presenca") return ["plantao.presenca", G ? null : "editar"];
  if (pre("/plantoes")) return ["plantao.escala", porMetodo(true)];
  if (pre("/marketing/campanhas")) return ["marketing.disparos", porMetodo(c === "/marketing/campanhas")];
  if (pre("/marketing/publico")) return ["marketing.disparos", G ? "consultar" : "criar"];
  if (pre("/marketing/fluxos") || c === "/marketing/modelos-meta") return ["marketing.fluxos", porMetodo(c === "/marketing/fluxos")];
  if (pre("/marketing/listas") || pre("/marketing/bloqueio")) return ["marketing.contatos", porMetodo(c === "/marketing/listas" || c === "/marketing/bloqueio")];
  if (pre("/marketing/termo") || pre("/marketing/numero")) return ["marketing.config", G ? "consultar" : "editar"];
  if (pre("/redes")) return ["marketing.redes", porMetodo(c === "/redes/posts" || c === "/redes/automacoes")];
  if (pre("/anuncios-meta/formularios")) return ["marketing.formularios", G ? "consultar" : "editar"];
  if (/^\/auth\/users\/[^/]+\/permissoes$/.test(c) || pre("/estrutura/permissoes")) return ["equipe.permissoes", G ? "consultar" : M === "DELETE" ? "excluir" : "editar"];
  if (pre("/auth/users")) return ["equipe.pessoas", G ? null : M === "DELETE" ? "excluir" : "editar"];
  if (pre("/estrutura") && c !== "/estrutura/meu-alcance") return ["equipe.estrutura", G ? null : porMetodo(c === "/estrutura/niveis")];
  const cfg = (k) => ["configuracoes." + k, G ? null : "editar"];
  if (c === "/config/conexao/recebimento") return ["configuracoes.conexao", G ? null : "consultar"];
  if (pre("/config/conexao")) return cfg("conexao");
  if (pre("/config/mensagens")) return cfg("mensagens");
  if (pre("/config/robo")) return cfg("autoatendimento");
  if (pre("/pipelines/campos") || pre("/tags")) return cfg("campos");
  if (pre("/pipelines")) return cfg("funis");
  if (pre("/anuncios-meta")) return cfg("anuncios");
  return null;
}

/* De qual ferramenta e ação é este pedido; null = a tabela não decide.
   `id`/`acao` são a conta de antes das partes (vale para a tabela salva antes
   delas); `parte`/`acaoParte` valem quando a tabela já tem a parte. */
export function ferramentaDaRota(metodo, caminho) {
  const M = String(metodo || "GET").toUpperCase(), c = String(caminho || "").split("?")[0].replace(/\/+$/, "") || "/";
  const antiga = ferramentaAntiga(M, c);
  const p = parteDaRota(M, c);
  if (!antiga && !p) return null;
  return { id: antiga ? antiga.id : null, acao: antiga ? antiga.acao : null, parte: p ? p[0] : null, acaoParte: p ? p[1] : null };
}

/* A tabela de quem pergunta, ou null (vale o papel). Usa o cache do alcance. */
export function ferramentasDe(user) {
  if (!user || !user.id) return null;
  alcanceDe(user);
  const c = CACHE.get(user.id);
  return c && c.valor ? c.valor.ferramentas || null : null;
}

/* { permitido, liberado, nome } — liberado = passa por cima do papel. */
export function conferirFerramenta(user, metodo, caminho) {
  const f = ferramentaDaRota(metodo, caminho);
  if (!f) return { permitido: true, liberado: false };
  const tab = ferramentasDe(user);
  if (!tab) return { permitido: true, liberado: false };
  const r = conferirNaTabela(f, tab);
  const a = alcanceDe(user);
  /* Escala do plantão DESMARCADA para o gerente não o tira da escala do time
     dele: a rota decide (services/plantao-locais.js → podeEscalar). Marcada
     pela diretoria, abre também o plantão geral e os dos outros times. */
  if (a.gerente && f.parte === "plantao.escala" && !r.permitido) return { permitido: true, liberado: false };
  return a.so_fecha ? { ...r, liberado: false } : r;
}
function conferirNaTabela(f, tab) {
  if (f.parte && f.acaoParte && tab[f.parte]) {
    const p = PARTES.get(f.parte);
    const ok = !!tab[f.parte][f.acaoParte];
    return { permitido: ok, liberado: ok && !p.soRestringe, nome: `${p.ferramenta.nome} → ${p.nome}`, acao: f.acaoParte };
  }
  /* Leitura que a parte não confere (a tela de Configurações, a lista da
     Equipe): nunca recusa, mas libera quem a gestão marcou em "Consultar" —
     senão a tela liberada abriria vazia. */
  if (f.parte && !f.acaoParte && tab[f.parte] && tab[f.parte].consultar)
    return { permitido: true, liberado: !PARTES.get(f.parte).soRestringe };
  if (!f.id) return { permitido: true, liberado: false };
  const ok = !!(tab[f.id] && tab[f.id][f.acao]);
  const nome = (FERRAMENTAS.find(x => x.id === f.id) || {}).nome || f.id;
  return { permitido: ok, liberado: ok, nome, acao: f.acao };
}

/* A tabela salva marca esta ação desta parte? (para as rotas que decidem pelo
   corpo do pedido, como mudar a disponibilidade de outra pessoa). */
export function tabelaLibera(user, chave, acao) {
  const t = ferramentasDe(user);
  return !!(t && t[chave] && t[chave][acao] === true);
}
