// VÍDEO "PORTÃO NO MANUAL" (pedido do Luiz em 29/12/2026): cada condomínio do quadro precisa de um vídeo ensinando a colocar o portão no manual.
//  - CONTROLE: tabela portao_manual (condomínio, dia da execução, quem enviou). Aparece na aba "Portão Manual" da planilha e no !portao.
//  - BAIXA: vídeo enviado no grupo interno "Portão Manual". O condomínio vem da legenda, de uma mensagem do mesmo autor até 10 minutos antes
//    ou depois, ou de uma resposta (citação) ao vídeo. Sem identificar o condomínio, não dá baixa: avisa no grupo de sugestões.
//  - COBRANÇA: quando alguém da equipe chega a um condomínio que ainda não tem o vídeo, a IA cobra no grupo dessa pessoa
//    (uma vez por condomínio por dia). Desligar: !portao alerta desligar
//  - RETORNO: no grupo do próprio vistoriador (COND. FULANO), a IA confirma a baixa e, se o vídeo ficou 10 minutos sem o nome do
//    condomínio, pede o nome. Quem não tem grupo próprio: o aviso vai para o grupo de sugestões. Desligar: !portao retorno desligar
// A IA só LÊ o grupo Portão Manual; não escreve nele. Não é grupo de condomínio: não gera sugestão, ida nem pendência.
import { pool, getSetting, setSetting } from './db.js';
import { sendText, fetchAllGroups } from './evolution.js';
import { normalize, chaveDoNome } from './groups.js';
import { gruposPessoas, grupoGeral } from './diario.js';
import { universo, nomeVistoriador } from './visitas.js';
import { sendToSuggestionGroup, digitos } from './util.js';
import { gerarJSON } from './gemini.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const JANELA = 10 * 60000; // vídeo e nome do condomínio em mensagens separadas: até 10 minutos entre uma e outra
const ALBUM = 30000;       // vários vídeos mandados juntos (a legenda vai em um só): até 30 segundos entre eles
const SO_MIDIA = `texto ~* '^\\s*\\[v.deo\\]\\s*$'`; // vídeo sem legenda nenhuma
export const diaBR = (d = new Date()) => new Date(new Date(d).getTime() - OFFSET).toISOString().slice(0, 10);
const ddmmaa = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
const ddmm = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '');
const horaBR = (d) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const NOME_GRUPO = /\bport(ao|oes)\b.*\bmanual\b|\bmanual\b.*\bport(ao|oes)\b/;

let pronto = null;
function tabelas() {
  if (!pronto) {
    pronto = q(`
      CREATE TABLE IF NOT EXISTS portao_manual (
        chave      TEXT PRIMARY KEY,           -- nome do condomínio no quadro, normalizado
        condo_nome TEXT NOT NULL,
        situacao   TEXT NOT NULL DEFAULT 'feito', -- feito | dispensado (condomínio sem portão automático)
        feito_em   TEXT,                       -- dia da execução (AAAA-MM-DD, horário de Brasília)
        por        TEXT,                       -- quem enviou o vídeo
        origem     TEXT,                       -- lista inicial | vídeo no grupo | lançado pelo gestor
        msg_id     TEXT,
        obs        TEXT,
        criado     TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS portao_msgs (  -- mensagens do grupo Portão Manual (para ligar vídeo e nome enviados separados)
        id        TEXT PRIMARY KEY,
        ts        TIMESTAMPTZ NOT NULL,
        autor_id  TEXT,
        autor     TEXT,
        quem      TEXT,
        video     BOOLEAN DEFAULT FALSE,
        texto     TEXT,
        chave     TEXT,                        -- condomínio(s) a que a mensagem foi ligada
        avisado   BOOLEAN DEFAULT FALSE        -- vídeo sem condomínio: já foi pedido o nome (ao autor ou ao gestor)
      );
      ALTER TABLE portao_msgs ADD COLUMN IF NOT EXISTS avisado_em TIMESTAMPTZ;
      ALTER TABLE portao_msgs ADD COLUMN IF NOT EXISTS avisado_gestor BOOLEAN DEFAULT FALSE; -- o gestor já foi avisado
      `).catch((e) => { pronto = null; throw e; });
  }
  return pronto;
}

// ---------- grupo ----------
export async function grupoPortao() {
  const jid = await getSetting('portao_grupo');
  return jid ? { jid, nome: (await getSetting('portao_grupo_nome')) || 'Portão Manual' } : null;
}
async function marcarInterno(jid, nome) {
  await q(`INSERT INTO chats (jid, name, kind, manual) VALUES ($1, $2, 'interno', TRUE)
           ON CONFLICT (jid) DO UPDATE SET kind = 'interno', condo_key = NULL, condo_name = NULL, manual = TRUE, name = COALESCE(EXCLUDED.name, chats.name)`, [jid, nome || null]);
}
export async function definirGrupo(jid, nome) {
  await setSetting('portao_grupo', jid);
  await setSetting('portao_grupo_nome', nome || 'Portão Manual');
  await marcarInterno(jid, nome);
}
// Procura o grupo pelo nome ("Portão Manual", "Portão no manual"…) entre os grupos do número. Com `nome`, procura esse nome.
export async function localizarGrupo(nome = null) {
  const alvo = nome ? normalize(nome) : null;
  const serve = (n) => (alvo ? normalize(n) === alvo || normalize(n).includes(alvo) : NOME_GRUPO.test(normalize(n)));
  let grupos = [];
  try { grupos = await fetchAllGroups(); } catch (e) { console.error('[portão] lista de grupos', e.message); }
  if (!grupos.length) grupos = (await q(`SELECT jid, name FROM chats WHERE jid LIKE '%@g.us'`)).rows;
  const achados = grupos.filter((g) => serve(g.name || ''));
  const g = achados.find((x) => alvo && normalize(x.name) === alvo) || (achados.length === 1 ? achados[0] : null);
  if (g) await definirGrupo(g.jid, g.name);
  return { grupo: g || null, candidatos: achados.map((x) => x.name) };
}
// A mensagem é do grupo Portão Manual? (se o grupo ainda não foi guardado, reconhece pelo nome e guarda)
export async function ehGrupoPortao(chatJid, chat) {
  const jid = await getSetting('portao_grupo');
  if (jid) return jid === chatJid;
  if (chat?.name && NOME_GRUPO.test(normalize(chat.name))) { await definirGrupo(chatJid, chat.name); return true; }
  return false;
}

// ---------- de qual condomínio é o vídeo ----------
const NUMERAL = /^(i|ii|iii|iv|v|vi|[a-d]|\d+)$/;
const tokensDe = (s) => chaveDoNome(s).split(' ').filter(Boolean);
const semMidia = (t) => String(t || '').replace(/^\s*\[(v[ií]deo|imagem|documento|[aá]udio)\]\s*/i, '').replace(/https?:\/\/\S+/g, ' ').trim();

// Nomes do quadro que aparecem no texto. 1º o nome inteiro (do mais comprido para o mais curto: "Minas das Esmeraldas" antes de "Minas");
// depois a palavra que só existe no nome de UM condomínio ("Castanheiras", "Augustus", "Mauá").
export function acharNoTexto(texto, itens) { return casar(texto, itens).achados; }
// achados = condomínios citados; sobras = quantas outras palavras o texto tem além dos nomes (texto que é "só o nome" tem 0 ou 1)
function casar(texto, itens) {
  const alvo = tokensDe(semMidia(texto));
  if (!alvo.length) return { achados: [], sobras: 0 };
  const nomes = itens.map((i) => ({ item: i, tk: tokensDe(i.nome) })).filter((n) => n.tk.length);
  const freq = new Map();
  for (const n of nomes) for (const t of new Set(n.tk)) freq.set(t, (freq.get(t) || 0) + 1);
  const usado = new Array(alvo.length).fill(false);
  const achados = [];
  for (const n of [...nomes].sort((a, b) => b.tk.length - a.tk.length)) {
    for (let i = 0; i + n.tk.length <= alvo.length; i++) {
      if (n.tk.every((t, k) => alvo[i + k] === t && !usado[i + k])) { n.tk.forEach((_, k) => { usado[i + k] = true; }); if (!achados.includes(n.item)) achados.push(n.item); break; }
    }
  }
  alvo.forEach((t, i) => {
    if (usado[i] || t.length < 3 || NUMERAL.test(t) || freq.get(t) !== 1) return;
    const n = nomes.find((x) => x.tk.includes(t));
    if (n && !achados.includes(n.item)) achados.push(n.item);
    usado[i] = true;
  });
  return { achados, sobras: alvo.filter((t, i) => !usado[i] && t.length >= 3 && !SEM_PESO.has(t)).length };
}
const SEM_PESO = new Set(['video', 'videos', 'portao', 'portoes', 'manual', 'segue', 'seguem', 'esse', 'este', 'essa', 'esta', 'aqui', 'att', 'alpha', 'administradora', 'garagem', 'social', 'pedestre', 'pedestres']);

function distancia(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}
// o nome indicado pela IA tem de estar, de algum jeito, escrito no texto (erro de digitação ou abreviação valem; invenção não)
function pareceEscrito(nome, texto) {
  const tn = tokensDe(nome).filter((t) => t.length >= 3 && !NUMERAL.test(t));
  const tt = tokensDe(texto).filter((t) => t.length >= 3);
  return tn.some((a) => tt.some((b) => distancia(a, b) <= (Math.min(a.length, b.length) >= 6 ? 2 : 1) || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))));
}

const INSTR_ID = `Você recebe a legenda ou a mensagem que acompanha um vídeo enviado no grupo interno "Portão Manual" de uma administradora de
condomínios (vídeo que ensina a colocar o portão de um condomínio no manual) e uma lista de condomínios.
Diga de qual condomínio da lista é o vídeo, usando o nome EXATAMENTE como está na lista. Pode ser mais de um, se o texto disser que há vídeos
de mais de um ("Antares e Augustus").
Só indique um condomínio se o nome dele estiver escrito no texto (vale abreviação, apelido óbvio, falta de acento ou erro de digitação).
Nome citado só como referência ("igual ao do Antares", "portão do lado leste") não conta. Se o texto fala de um vídeo que AINDA será feito
("amanhã faço o do Betel"), de outro assunto, ou cobra alguém, devolva a lista vazia. Na dúvida, devolva a lista vazia.
Responda SOMENTE JSON: {"condominios":["Nome"]}`;

// Devolve os itens do quadro a que o texto se refere ([] = não deu para saber).
// estrito = o texto NÃO é a legenda do vídeo (mensagem solta antes ou depois dele): só vale sozinho se for praticamente só o nome;
// frase maior ("amanhã faço o do Betel") passa pela IA, para um comentário não virar baixa.
export async function identificar(texto, itens = null, { estrito = false } = {}) {
  const lista = itens || (await universo()).itens;
  const t = semMidia(texto);
  if (normalize(t).replace(/\s/g, '').length < 3) return [];
  const { achados, sobras } = casar(t, lista);
  if (achados.length === 1 && !(estrito && sobras >= 2)) return achados;
  if (estrito && !achados.length) return []; // mensagem solta sem nome de condomínio: é conversa
  // nenhum nome reconhecido, ou mais de um: a IA decide, só entre nomes da lista
  try {
    const candidatos = achados.length ? achados : lista;
    const r = await gerarJSON(INSTR_ID, `Condomínios${achados.length ? ' citados no texto' : ''}: ${candidatos.map((i) => i.nome).join('; ')}\n\nTexto: ${t.slice(0, 500)}`,
      { leve: true, tarefa: 'Portão manual (qual condomínio)' });
    const nomes = (Array.isArray(r?.condominios) ? r.condominios : []).map((n) => normalize(String(n)));
    return candidatos.filter((i) => nomes.includes(normalize(i.nome)) && (achados.length || pareceEscrito(i.nome, t)));
  } catch (e) { console.error('[portão] identificar', e.message); return []; }
}

// ---------- controle ----------
export async function situacao() {
  await tabelas();
  const { itens } = await universo();
  const rows = (await q(`SELECT * FROM portao_manual`)).rows;
  const por = new Map(rows.map((r) => [r.chave, r]));
  const usados = new Set();
  const lista = itens.map((i) => {
    const chave = chaveDoNome(i.nome);
    const r = por.get(chave);
    if (r) usados.add(chave);
    return { nome: i.nome, chave, condo_key: i.condo_key, vistoriador: i.vistoriador, situacao: r ? r.situacao : 'pendente', feito_em: r?.feito_em || '', por: r?.por || '', origem: r?.origem || '', obs: r?.obs || '' };
  });
  // registrados que não estão (ou não estão mais) no quadro: continuam guardados e aparecem à parte
  const fora = rows.filter((r) => !usados.has(r.chave)).map((r) => ({ nome: r.condo_nome, chave: r.chave, condo_key: null, vistoriador: 'Fora do quadro', situacao: r.situacao, feito_em: r.feito_em || '', por: r.por || '', origem: r.origem || '', obs: r.obs || '' }));
  return { lista, fora };
}

// Dá baixa. Já tinha vídeo: mantém o primeiro dia e só anota o novo envio.
export async function registrar(nome, { dia = null, quando = new Date(), por = null, origem = 'vídeo no grupo', msgId = null } = {}) {
  await tabelas();
  const chave = chaveDoNome(nome);
  const d = dia || diaBR(quando);
  const r = await q(`INSERT INTO portao_manual (chave, condo_nome, situacao, feito_em, por, origem, msg_id) VALUES ($1,$2,'feito',$3,$4,$5,$6) ON CONFLICT (chave) DO NOTHING`, [chave, nome, d, por, origem, msgId]);
  if (r.rowCount) return 'novo';
  const a = (await q(`SELECT * FROM portao_manual WHERE chave = $1`, [chave])).rows[0];
  if (a.situacao !== 'feito') {
    await q(`UPDATE portao_manual SET situacao = 'feito', feito_em = $2, por = $3, origem = $4, msg_id = $5, obs = NULL WHERE chave = $1`, [chave, d, por, origem, msgId]);
    return 'novo';
  }
  if (a.msg_id && a.msg_id === msgId) return 'repetido';
  await q(`UPDATE portao_manual SET obs = $2 WHERE chave = $1`, [chave, `Novo vídeo em ${ddmm(d)}${por ? ` (${por})` : ''}`]);
  return 'repetido';
}
// Baixa lançada à mão pelo gestor logo depois de um vídeo que ficou sem condomínio: se há UM só vídeo nessa situação (últimas 72 h),
// é dele que o gestor está falando. A baixa leva o dia e o autor do vídeo, e o vídeo deixa de gerar aviso.
export async function baixaPeloGestor(nome, dia = null) {
  await tabelas();
  const pend = dia ? [] : (await q(`SELECT * FROM portao_msgs WHERE video AND chave IS NULL AND ts > now() - interval '72 hours' ORDER BY ts`)).rows;
  if (pend.length !== 1) return { resultado: await registrar(nome, { dia, por: null, origem: 'lançado pelo gestor' }), video: null };
  const v = pend[0];
  const resultado = await registrar(nome, { quando: v.ts, por: v.quem, origem: 'vídeo no grupo (condomínio informado pelo gestor)', msgId: v.id });
  await q(`UPDATE portao_msgs SET chave = $2 WHERE id = $1`, [v.id, chaveDoNome(nome)]);
  return { resultado, video: { quem: v.quem, quando: `${ddmm(diaBR(v.ts))} ${horaBR(v.ts)}` } };
}
export async function desfazer(nome) {
  await tabelas();
  return (await q(`DELETE FROM portao_manual WHERE chave = $1`, [chaveDoNome(nome)])).rowCount > 0;
}
export async function dispensar(nome, motivo = null) {
  await tabelas();
  await q(`INSERT INTO portao_manual (chave, condo_nome, situacao, origem, obs) VALUES ($1,$2,'dispensado','lançado pelo gestor',$3)
           ON CONFLICT (chave) DO UPDATE SET situacao = 'dispensado', feito_em = NULL, por = NULL, origem = 'lançado pelo gestor', msg_id = NULL, obs = EXCLUDED.obs`, [chaveDoNome(nome), nome, motivo]);
}

// ---------- mensagens do grupo Portão Manual ----------
const LINK_VIDEO = /https?:\/\/(www\.|m\.)?(youtu\.be|youtube\.com|drive\.google\.com|vimeo\.com)\/\S+/i;
export function ehVideo(msg) {
  const t = String(msg.text || '');
  return /^\s*\[v[ií]deo\]/i.test(t) || /^video\//i.test(msg.documento?.mimetype || '') || /\.(mp4|mov|3gp|mkv|avi|m4v)$/i.test(msg.documento?.nome || '') || LINK_VIDEO.test(t);
}
const idAutor = (msg) => (msg.fromMe ? 'telefone-alpha' : digitos(msg.authorAlt) || digitos(msg.authorJid) || normalize(msg.authorName) || 'desconhecido');
async function quemEnviou(msg) {
  let n = null;
  try { n = await nomeVistoriador(msg); } catch {}
  if (!n || /^(voc[eê]|equipe)$/i.test(n)) n = msg.fromMe ? 'Telefone da Alpha' : (msg.authorName || '').trim().split(/\s+/)[0] || 'Equipe';
  return n;
}
// vídeo SEM legenda mandado junto (até 30 segundos) com outro do mesmo autor que já foi identificado: é do mesmo condomínio
async function doMesmoAlbum(autor, ts, id) {
  return (await q(`SELECT chave FROM portao_msgs WHERE autor_id = $1 AND video AND chave IS NOT NULL AND id <> $4 AND ts >= $2 AND ts <= $3 ORDER BY ts DESC LIMIT 1`,
    [autor, new Date(new Date(ts).getTime() - ALBUM), new Date(new Date(ts).getTime() + ALBUM), id])).rows[0]?.chave || null;
}
// grupo do próprio colaborador (COND. FULANO); quem não é do quadro não tem
async function grupoDe(quem) {
  if (!quem) return null;
  try { return (await gruposPessoas([quem]))[normalize(quem)] || null; } catch { return null; }
}
const retornoLigado = async () => (await getSetting('portao_retorno', 'sim')) !== 'nao';
// confirma a baixa no grupo de quem enviou (só para mensagem recente: releitura de mensagem antiga registra em silêncio)
async function confirmarAoAutor(por, res, quando, ref) {
  if (!(await retornoLigado()) || Date.now() - new Date(ref || quando).getTime() > 45 * 60000) return;
  const g = await grupoDe(por);
  if (!g) return;
  const novos = res.filter((r) => r.resultado === 'novo').map((r) => r.nome);
  const rep = res.filter((r) => r.resultado !== 'novo').map((r) => r.nome);
  const linhas = [];
  if (novos.length) linhas.push(`✅ *Vídeo do portão no manual registrado:* ${novos.join(', ')} (${ddmm(diaBR(quando))}). Obrigada, ${por}!`);
  if (rep.length) linhas.push(`ℹ️ ${rep.join(', ')} já ${rep.length > 1 ? 'tinham' : 'tinha'} vídeo no controle. Anotei o novo envio.`);
  if (linhas.length) await sendText(g.jid, linhas.join('\n'));
}
async function baixar(condos, { quando, por, msgId, ids, autor = null, ref = null }) {
  const res = [];
  for (const c of condos) res.push({ nome: c.nome, resultado: await registrar(c.nome, { quando, por, msgId, origem: 'vídeo no grupo' }) });
  confirmarAoAutor(por, res, quando, ref).catch((e) => console.error('[portão] confirmação', e.message));
  const chave = condos.map((c) => chaveDoNome(c.nome)).join(',');
  await q(`UPDATE portao_msgs SET chave = $2 WHERE id = ANY($1)`, [ids, chave]);
  if (autor) await q(`UPDATE portao_msgs SET chave = $2 WHERE autor_id = $1 AND video AND chave IS NULL AND ${SO_MIDIA} AND ts >= $3 AND ts <= $4`,
    [autor, chave, new Date(new Date(quando).getTime() - ALBUM), new Date(new Date(quando).getTime() + ALBUM)]);
  for (const r of res) console.log(`[portão] ${r.resultado === 'novo' ? 'BAIXA' : 'vídeo repetido'}: ${r.nome} · ${por} · ${ddmm(diaBR(quando))}`);
  return res;
}

export async function tratarMensagemGrupo(msg) {
  await tabelas();
  const video = ehVideo(msg);
  const autor = idAutor(msg);
  const quem = await quemEnviou(msg);
  const ts = new Date(msg.ts || Date.now());
  const ins = await q(`INSERT INTO portao_msgs (id, ts, autor_id, autor, quem, video, texto) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
    [msg.id, ts, autor, msg.authorName || '', quem, video, String(msg.text || '').slice(0, 1000)]);
  if (!ins.rowCount) return { tipo: 'repetida' };
  const { itens } = await universo();
  if (video) {
    let condos = await identificar(msg.text, itens);
    const ids = [msg.id];
    if (!condos.length) {
      // vídeo sem legenda: o nome pode ter vindo numa mensagem do mesmo autor, até 10 minutos antes
      const antes = (await q(`SELECT * FROM portao_msgs WHERE autor_id = $1 AND NOT video AND chave IS NULL AND ts >= $2 AND ts <= $3 ORDER BY ts DESC LIMIT 5`, [autor, new Date(ts.getTime() - JANELA), ts])).rows;
      for (const a of antes) { condos = await identificar(a.texto, itens, { estrito: true }); if (condos.length) { ids.push(a.id); break; } }
    }
    if (!condos.length) {
      const album = semMidia(msg.text) ? null : await doMesmoAlbum(autor, ts, msg.id);
      if (album) { await q(`UPDATE portao_msgs SET chave = $2 WHERE id = $1`, [msg.id, album]); return { tipo: 'album' }; }
      console.log(`[portão] vídeo de ${quem} sem condomínio identificado (aguardando o nome)`);
      return { tipo: 'pendente' };
    }
    return { tipo: 'baixa', itens: await baixar(condos, { quando: ts, por: quem, msgId: msg.id, ids, autor }) };
  }
  // texto: resposta citando um vídeo que ficou sem condomínio, ou o nome logo depois de um vídeo sem legenda (mesmo autor, até 10 minutos)
  let pend = [];
  if (msg.quotedId) pend = (await q(`SELECT * FROM portao_msgs WHERE id = $1 AND video AND chave IS NULL`, [msg.quotedId])).rows;
  const citouVideoAntigo = !pend.length && !!msg.quotedId && /^\s*\[v[ií]deo\]/i.test(msg.quotedText || '') && !(await q(`SELECT 1 FROM portao_msgs WHERE id = $1`, [msg.quotedId])).rows.length;
  // (depois que a IA pede o nome, a resposta solta do autor vale por 30 minutos)
  if (!pend.length && !citouVideoAntigo) pend = (await q(`SELECT * FROM portao_msgs WHERE autor_id = $1 AND video AND chave IS NULL AND ts <= $3 AND (ts >= $2 OR avisado_em >= $4) ORDER BY ts`,
    [autor, new Date(ts.getTime() - JANELA), ts, new Date(ts.getTime() - 30 * 60000)])).rows;
  if (!pend.length && !citouVideoAntigo) return { tipo: 'nada' };
  const condos = await identificar(msg.text, itens, { estrito: true });
  if (!condos.length) return { tipo: 'nada' };
  if (citouVideoAntigo) return { tipo: 'baixa', itens: await baixar(condos, { quando: ts, por: quem, msgId: msg.quotedId, ids: [msg.id] }) }; // vídeo de antes de a IA entrar no grupo
  // cada nome dá baixa em um "envio" (vídeos sem legenda a até 30 s um do outro), do mais antigo para o mais novo:
  // "vídeo, vídeo, Antares, Augustus" → o 1º é do Antares e o 2º do Augustus; o que sobrar sem nome continua aguardando
  const grupos = [];
  for (const p of pend) { const u = grupos[grupos.length - 1]; if (u && new Date(p.ts) - new Date(u[u.length - 1].ts) <= ALBUM) u.push(p); else grupos.push([p]); }
  const usados = grupos.slice(0, Math.max(1, condos.length)).flat();
  const v = usados[0];
  return { tipo: 'baixa', itens: await baixar(condos, { quando: v.ts, por: v.quem, msgId: v.id, ids: [...usados.map((x) => x.id), msg.id], ref: ts }) };
}

// Legenda editada depois (o vistoriador acrescentou o nome do condomínio)
export async function tratarEdicao(msg) {
  await tabelas();
  if (!msg.editadoId) return { tipo: 'nada' };
  const v = (await q(`SELECT * FROM portao_msgs WHERE id = $1 AND video AND chave IS NULL`, [msg.editadoId])).rows[0];
  if (!v) return { tipo: 'nada' };
  await q(`UPDATE portao_msgs SET texto = $2 WHERE id = $1`, [v.id, String(msg.text || '').slice(0, 1000)]);
  const condos = await identificar(msg.text);
  if (!condos.length) return { tipo: 'nada' };
  return { tipo: 'baixa', itens: await baixar(condos, { quando: v.ts, por: v.quem, msgId: v.id, ids: [v.id], autor: v.autor_id, ref: new Date() }) };
}

// Vídeo sem condomínio identificado. Nunca dá baixa por palpite: baixa errada esconderia um condomínio que ainda não tem vídeo.
//  1) depois de 10 minutos: pede o nome a quem enviou, no grupo dele (quem não tem grupo próprio: aviso direto ao gestor);
//  2) depois de 24 horas ainda sem nome: o gestor fica sabendo, uma vez, no grupo de sugestões.
const legendaDe = (p) => { const t = semMidia(p.texto).replace(/\s+/g, ' ').slice(0, 80); return t ? `legenda “${t}”` : 'sem legenda'; };
async function palpitePelaVisita(quem, ts) {
  try {
    const v = (await q(`SELECT condo_nome FROM visitas WHERE vistoriador = $1 AND entrada <= $2 AND entrada >= $2::timestamptz - interval '4 hours'
      AND (saida IS NULL OR saida >= $2::timestamptz - interval '30 minutes') ORDER BY entrada DESC LIMIT 1`, [quem, ts])).rows[0];
    return v ? `\nPelo horário, ${quem} estava no *${v.condo_nome}* (confira antes de lançar).` : '';
  } catch { return ''; }
}
const porQuem = (l) => { const m = new Map(); for (const p of l) { if (!m.has(p.quem)) m.set(p.quem, []); m.get(p.quem).push(p); } return m; };
async function avisarGestor(quem, l, atraso = '') {
  await q(`UPDATE portao_msgs SET avisado_gestor = TRUE WHERE id = ANY($1)`, [l.map((p) => p.id)]);
  await sendToSuggestionGroup(`🎥 *Portão Manual:* não identifiquei o condomínio de ${l.length === 1 ? 'um vídeo' : `${l.length} vídeos`} de *${quem}*${atraso} e não dei baixa:\n` +
    `${l.map((p) => `• ${ddmm(diaBR(p.ts))} ${horaBR(p.ts)} — ${legendaDe(p)}`).join('\n')}${await palpitePelaVisita(quem, l[0].ts)}\n` +
    `Para dar baixa: *!portao feito <condomínio>*`);
}
export async function varrerPortao() {
  await tabelas();
  let n = 0;
  let pend = (await q(`SELECT * FROM portao_msgs WHERE video AND chave IS NULL AND NOT avisado AND ts < now() - interval '10 minutes' AND ts > now() - interval '24 hours' ORDER BY ts LIMIT 20`)).rows;
  // os que vieram junto com um vídeo já identificado não precisam de aviso
  for (const p of pend) { const album = semMidia(p.texto) ? null : await doMesmoAlbum(p.autor_id, p.ts, p.id); if (album) { await q(`UPDATE portao_msgs SET chave = $2 WHERE id = $1`, [p.id, album]); p.album = true; } }
  pend = pend.filter((p) => !p.album);
  if (pend.length) {
    await q(`UPDATE portao_msgs SET avisado = TRUE, avisado_em = now() WHERE id = ANY($1)`, [pend.map((p) => p.id)]);
    const grupo = (await grupoPortao())?.nome || 'Portão Manual';
    for (const [quem, l] of porQuem(pend)) {
      const g = (await retornoLigado()) ? await grupoDe(quem) : null;
      if (!g) { await avisarGestor(quem, l); continue; }
      await sendText(g.jid, `🎥 *Vídeo do portão no manual* — ${quem}, recebi ${l.length === 1 ? 'seu vídeo' : `seus ${l.length} vídeos`} no grupo *${grupo}*, mas não identifiquei o condomínio:\n` +
        `${l.map((p) => `• ${horaBR(p.ts)} — ${legendaDe(p)}`).join('\n')}\n\n` +
        `Responda ao vídeo, lá no grupo, com o nome do condomínio (ou edite a legenda), para eu dar baixa.`);
    }
    n += pend.length;
  }
  const velhos = (await q(`SELECT * FROM portao_msgs WHERE video AND chave IS NULL AND avisado AND NOT COALESCE(avisado_gestor, FALSE) AND ts < now() - interval '24 hours' AND ts > now() - interval '7 days' ORDER BY ts LIMIT 20`)).rows;
  for (const [quem, l] of porQuem(velhos)) await avisarGestor(quem, l, ' (pedi o nome a quem enviou e não veio)');
  return n + velhos.length;
}

// ---------- cobrança na chegada do vistoriador ----------
export async function avisarPortaoNaVisita(condoKey, vistoriador, ts = new Date()) {
  if ((await getSetting('portao_alerta', 'sim')) === 'nao') return null;
  if (Date.now() - new Date(ts).getTime() > 45 * 60000) return null; // revisão de mensagens antigas não gera cobrança
  if (!condoKey) return null;
  const { lista } = await situacao();
  const it = lista.find((i) => i.condo_key === condoKey);
  if (!it || it.situacao !== 'pendente') return null; // fora do quadro, já tem vídeo ou foi dispensado
  let mapa = {};
  try { mapa = JSON.parse(await getSetting('portao_alerta_enviados', '{}')) || {}; } catch {}
  const hoje = diaBR();
  const chave = `${it.chave}|${hoje}`;
  if (mapa[chave]) return null;
  const grupos = await gruposPessoas([vistoriador]);
  const g = grupos[normalize(vistoriador)] || (await grupoGeral());
  if (!g) return null;
  const grupo = (await grupoPortao())?.nome || 'Portão Manual';
  await sendText(g.jid, `🎥 *Vídeo do portão no manual — ${it.nome}*\n\n` +
    `${vistoriador}, este condomínio ainda *não tem* o vídeo ensinando a colocar o portão no manual.\n\n` +
    `Aproveite que está aí: grave agora e envie no grupo *${grupo}*, com o nome do condomínio na legenda.`);
  for (const k of Object.keys(mapa)) if (!k.endsWith(`|${hoje}`)) delete mapa[k];
  mapa[chave] = new Date().toISOString();
  await setSetting('portao_alerta_enviados', JSON.stringify(mapa));
  console.log(`[portão] cobrança na vistoria: ${it.nome} → ${g.nome || g.name}`);
  return g.nome || g.name;
}

// ---------- consulta ----------
export async function textoStatus() {
  const { lista, fora } = await situacao();
  const conta = lista.filter((i) => i.situacao !== 'dispensado');
  const feitos = conta.filter((i) => i.situacao === 'feito');
  const blocos = [`🎥 *Vídeo do portão no manual*\n✅ *${feitos.length} de ${conta.length}* condomínios · faltam ${conta.length - feitos.length}`];
  for (const v of [...new Set(lista.map((i) => i.vistoriador))]) {
    const meus = conta.filter((i) => i.vistoriador === v);
    if (!meus.length) continue;
    const f = meus.filter((i) => i.situacao === 'feito');
    const faltam = meus.filter((i) => i.situacao === 'pendente').map((i) => i.nome);
    blocos.push(`👷 *${v}* — ${f.length} de ${meus.length}${f.length ? `\n✅ ${f.map((i) => `${i.nome} (${ddmm(i.feito_em)})`).join(', ')}` : ''}${faltam.length ? `\n⏳ Faltam: ${faltam.join(', ')}` : '\n🎉 Todos feitos'}`);
  }
  const disp = lista.filter((i) => i.situacao === 'dispensado').map((i) => i.nome);
  if (disp.length) blocos.push(`⚪ Dispensados (sem portão automático): ${disp.join(', ')}`);
  if (fora.length) blocos.push(`❔ Com vídeo, mas fora do quadro de vistorias: ${fora.map((i) => i.nome).join(', ')}`);
  // junta os blocos em mensagens de até ~3.500 caracteres (o WhatsApp do grupo de sugestões corta acima disso)
  const msgs = [];
  for (const b of blocos) { const u = msgs.length - 1; if (u >= 0 && (msgs[u] + '\n\n' + b).length <= 3500) msgs[u] += '\n\n' + b; else msgs.push(b); }
  return msgs;
}

export async function planilhaPortao() {
  const { lista, fora } = await situacao();
  const ordemSit = { pendente: 0, feito: 1, dispensado: 2 };
  const conta = lista.filter((i) => i.situacao !== 'dispensado');
  const itens = [...lista, ...fora].sort((a, b) => normalize(a.vistoriador).localeCompare(normalize(b.vistoriador)) || ordemSit[a.situacao] - ordemSit[b.situacao] || a.nome.localeCompare(b.nome))
    .map((i) => ({ condominio: i.nome, carteira: i.vistoriador, situacao: i.situacao === 'feito' ? 'Feito' : i.situacao === 'dispensado' ? 'Dispensado' : 'Pendente',
      feito_em: ddmmaa(i.feito_em), por: i.por, origem: i.origem ? i.origem.charAt(0).toUpperCase() + i.origem.slice(1) : '', obs: i.obs }));
  return { total: conta.length, feitos: conta.filter((i) => i.situacao === 'feito').length, grupo: (await grupoPortao())?.nome || '', itens };
}
