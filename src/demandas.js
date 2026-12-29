// Controle de PENDÊNCIAS levantadas nos grupos (fichas com ciclo de vida).
// Cada pedido/reclamação/problema vira uma ficha: aberta → encaminhada (a Alpha respondeu/prometeu) → agendada → concluída.
// "Vou verificar e retorno" NÃO fecha a ficha: só registra a promessa; se o retorno não vier no prazo, ela fica atrasada.
// Responsável = vistoriador do condomínio no quadro. Piloto: só os responsáveis em pendencias_piloto (começa com Nathan).
import { pool, getSetting, setSetting } from './db.js';
import { gerarJSON } from './gemini.js';
import { sendText } from './evolution.js';
import { normalize } from './groups.js';
import { universo } from './visitas.js';
import { gruposConfigurados } from './leituras.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const ABERTOS = ['aberta', 'encaminhada', 'agendada'];

// Liderança direta (recebe as atrasadas da equipe). Pode ser trocada por !pendencias lideranca Nome = Líder
const LIDERANCA_PADRAO = { leandro: 'Janaina', samuel: 'Janaina', carlos: 'Kesse', kesse: 'Ederson', nathan: 'Ederson', janaina: 'Ederson' };

export async function initDemandas() {
  await q(`CREATE TABLE IF NOT EXISTS demandas (
    id SERIAL PRIMARY KEY, condo_key TEXT, condo_nome TEXT, chat_jid TEXT, titulo TEXT, detalhe TEXT,
    categoria TEXT, urgencia TEXT, autor TEXT, aberta_em TIMESTAMPTZ, prazo TIMESTAMPTZ,
    status TEXT DEFAULT 'aberta', promessa TEXT, agendado_para TIMESTAMPTZ, responsavel TEXT,
    atualizado_em TIMESTAMPTZ DEFAULT now(), concluida_em TIMESTAMPTZ, conclusao TEXT,
    historico JSONB DEFAULT '[]'::jsonb, msg_ids TEXT[])`);
  await q(`CREATE INDEX IF NOT EXISTS idx_dem_condo ON demandas (condo_key, status)`);
  // análise de atendimento: quando e quem respondeu primeiro, e quantas vezes o morador cobrou
  await q(`ALTER TABLE demandas ADD COLUMN IF NOT EXISTS primeira_resposta_em TIMESTAMPTZ`);
  await q(`ALTER TABLE demandas ADD COLUMN IF NOT EXISTS respondido_por TEXT`);
  await q(`ALTER TABLE demandas ADD COLUMN IF NOT EXISTS cobrancas INT DEFAULT 0`);
}

// ---------- datas ----------
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const fmt = (d) => { const x = br(d); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}`; };
const fmtH = (d) => { const x = br(d); return `${fmt(d)} ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`; };
const diaSem = (d) => DIAS[br(d).getUTCDay()];
// soma dias úteis e fixa às 18h (horário de Brasília)
function diasUteis(inicio, n) {
  const x = br(inicio);
  let faltam = n;
  while (faltam > 0) {
    x.setUTCDate(x.getUTCDate() + 1);
    const d = x.getUTCDay();
    if (d !== 0 && d !== 6) faltam--;
  }
  x.setUTCHours(18, 0, 0, 0);
  return new Date(x.getTime() + OFFSET);
}
// prazo pela demanda (quando ninguém prometeu data)
function prazoPadrao(urgencia, aberta) {
  const a = new Date(aberta);
  if (urgencia === 'urgente') return new Date(a.getTime() + 4 * 3600 * 1000);
  if (urgencia === 'alta') return diasUteis(a, 1);
  if (urgencia === 'baixa') return diasUteis(a, 5);
  return diasUteis(a, 2);
}
// "AAAA-MM-DD HH:MM" (horário de Brasília) → Date
function lerDataIA(s) {
  const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 18, m[5] ? +m[5] : 0) + OFFSET);
}

// ---------- piloto e responsáveis ----------
export async function piloto() {
  try { return JSON.parse(await getSetting('pendencias_piloto', '["Nathan"]')); } catch { return ['Nathan']; }
}
async function lideranca() {
  try { return { ...LIDERANCA_PADRAO, ...JSON.parse(await getSetting('pendencias_lideranca', '{}')) }; } catch { return LIDERANCA_PADRAO; }
}
// condomínios (com grupo) dos responsáveis do piloto: [{condo_key, nome, responsavel, chats:[jid]}]
// Quem a IA ANALISA (fichas e análise de atendimento): todos, por padrão. Quem RECEBE cobrança no grupo COND.: o piloto.
export async function escopoAnalise() {
  try { return JSON.parse(await getSetting('pendencias_analise', '["todos"]')); } catch { return ['todos']; }
}
async function condominiosNoEscopo() {
  const pil = (await escopoAnalise()).map(normalize);
  const todos = pil.includes('todos');
  const { itens } = await universo();
  const alvo = itens.filter((i) => i.condo_key && (todos || pil.includes(normalize(i.vistoriador))));
  if (!alvo.length) return [];
  const chats = (await q(`SELECT jid, condo_key FROM chats WHERE condo_key = ANY($1) AND kind IN ('moradores','sindico','conselho')
                          AND COALESCE(ativo, TRUE)`, [alvo.map((i) => i.condo_key)])).rows;
  return alvo.map((i) => ({ condo_key: i.condo_key, nome: i.nome, responsavel: i.vistoriador, chats: chats.filter((c) => c.condo_key === i.condo_key).map((c) => c.jid) }))
    .filter((c) => c.chats.length);
}

// "Nathan Alpha", "Samuel - Alpha Administradora" → "Nathan", "Samuel"
export function nomeEquipe(n) {
  const ini = String(n || '').match(/^\s*alpha\s+(?!administradora|condom)([A-Za-zÀ-ú]+)/i); // "Alpha Atendimento" → "Atendimento"
  if (ini) return ini[1].replace(/^\w/, (x) => x.toUpperCase());
  const t = String(n || '').replace(/[-–|·]?\s*alpha.*$/i, '').replace(/\s+(adm|administradora|condom[ií]nios?)$/i, '').trim();
  return t ? t.split(/\s+/)[0].replace(/^\w/, (x) => x.toUpperCase()) : 'Equipe';
}

// Mensagem da Alpha: número cadastrado da equipe OU nome/assinatura da Alpha (atendimento, operacional e outros
// números que não estão cadastrados como equipe também respondem nos grupos).
export function daAlpha(m) {
  if (m.from_me || m.da_equipe) return true; // da_equipe: marcado pela apuração (número cadastrado)
  if (/\balpha\b/i.test(m.author_name || '')) return true;
  return /alpha\s*(administradora|condom[ií]nios)\W{0,6}$/i.test(String(m.text || '').trim().slice(-90));
}

// ---------- IA: ler as mensagens novas e atualizar as fichas ----------
const INSTR = `Você controla as PENDÊNCIAS da Alpha Administradora (administradora de condomínios) a partir das mensagens dos grupos de WhatsApp de UM condomínio.
Recebe: as fichas de pendência ABERTAS deste condomínio e as MENSAGENS NOVAS (marcadas EQUIPE ALPHA ou MORADOR/SÍNDICO).

1) NOVAS PENDÊNCIAS: crie uma ficha para cada demanda que precisa de ação/retorno da Alpha: pedido, reclamação, problema na área comum,
   pedido de orçamento, documento, 2ª via, cobrança de retorno, assunto do síndico para a administradora.
   NÃO crie para: conversa entre moradores, avisos, agradecimentos, "bom dia", assunto que a própria mensagem já resolve,
   ou algo que já tem ficha aberta (nesse caso, é atualização da ficha existente).
   Mensagens da EQUIPE ALPHA também podem criar ficha quando a própria equipe assume uma tarefa ("vamos solicitar orçamento do portão").
   Para cada nova: titulo (até 70 caracteres, claro: "Portão da garagem não fecha"), detalhe (1 frase), categoria
   (manutenção | segurança | limpeza | financeiro | documento | obra | convivência | administrativo | outro),
   urgencia: urgente (risco/segurança: vazamento grande, portão aberto ou travado, elevador com pessoa presa ou parado, falta geral de água/luz/gás, cheiro de gás),
             alta (equipamento comum parado: elevador, bomba, interfone geral, portão com defeito; infiltração ativa),
             normal (manutenção, orçamento, reclamação, documento, financeiro),
             baixa (sugestão, informação, melhoria sem pressa);
   autor (nome de quem levantou), msg_ids (ids das mensagens).
   Se, NAS MESMAS MENSAGENS NOVAS, a Alpha já respondeu a essa demanda, a ficha nasce respondida: informe status
   ("encaminhada", "agendada" ou "concluida"), resposta_msg_id (id da mensagem da Alpha) e promessa / prazo_prometido /
   agendado_para / conclusao, como nas atualizações. Sem resposta da Alpha nas mensagens: status "aberta".
O QUE CONTA COMO RESPOSTA DA ALPHA (vale para fichas novas e para as abertas): QUALQUER mensagem da EQUIPE ALPHA, depois do pedido,
   que trate do mesmo assunto — MESMO que não marque (cite) a mensagem do morador, não diga o nome dele e seja escrita para todos:
   "Prezados moradores, o técnico do portão virá amanhã", "Pessoal, a bomba já foi religada", um comunicado sobre o assunto,
   "estou no condomínio para verificar o portão", uma foto com legenda do serviço sendo feito, ou uma resposta curta logo em seguida
   ao pedido ("ok, vou ver", "já estou verificando", "vou solicitar"). Na dúvida entre "é resposta a este pedido" e "não é",
   se o assunto é o mesmo e a mensagem veio depois, É resposta. Só NÃO conta mensagem da Alpha sobre outro assunto.
2) ATUALIZAÇÕES das fichas abertas (use o id da ficha):
   - "encaminhada": a Alpha respondeu e assumiu ("vou verificar", "já acionei o técnico", "vamos pedir orçamento"). Guarde em promessa o que foi
     dito (curto) e, se houver data/hora prometida ("retorno amanhã", "até sexta"), prazo_prometido no formato AAAA-MM-DD HH:MM.
   - "agendada": a Alpha marcou data para o serviço/visita → agendado_para AAAA-MM-DD HH:MM.
   - "concluida": a Alpha informou que resolveu/fez E/OU o morador confirmou ("já arrumaram", "resolvido", "obrigado, deu certo"). conclusao: curto.
   - "descartada": perdeu o sentido (morador desistiu, foi engano, não é com a administradora).
   - "cobrada": o morador voltou a cobrar sem ter tido retorno (isso deixa a ficha mais urgente).
   "vou verificar e retorno" NÃO conclui: é "encaminhada".
   Em toda atualização causada por mensagem, informe msg_id = id da mensagem que causou a mudança (a da Alpha, quando foi ela).
Datas relativas: use a data/hora da própria mensagem como referência. Hoje é informado na entrada.
Responda SOMENTE JSON:
{"novas":[{"titulo":"","detalhe":"","categoria":"","urgencia":"","autor":"","msg_ids":[],"status":"aberta","resposta_msg_id":"","promessa":"","prazo_prometido":"","agendado_para":"","conclusao":""}],
 "atualizacoes":[{"id":0,"status":"","msg_id":"","promessa":"","prazo_prometido":"","agendado_para":"","conclusao":"","nota":""}]}`;

async function analisarCondo(c, { desde = null } = {}) {
  const chave = `dem_cursor_${c.condo_key}`;
  const cursor = desde || (await getSetting(chave)) || new Date(Date.now() - 15 * 86400000).toISOString();
  const msgs = (await q(
    `SELECT id, ts, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts > $2 ORDER BY ts LIMIT 250`,
    [c.chats, cursor])).rows.filter((m) => (m.text || '').trim());
  if (!msgs.length) return { novas: 0, atualizadas: 0 };
  const abertas = (await q(`SELECT * FROM demandas WHERE condo_key = $1 AND status = ANY($2) ORDER BY id`, [c.condo_key, ABERTOS])).rows;
  const entrada = `Hoje: ${fmtH(new Date())} (${diaSem(new Date())}). Condomínio: ${c.nome}.\n\n` +
    `FICHAS ABERTAS:\n${abertas.length ? abertas.map((d) => `id=${d.id} [${d.status}] aberta ${fmtH(d.aberta_em)} por ${d.autor || '?'}: ${d.titulo}${d.promessa ? ` · Alpha disse: ${d.promessa}` : ''}`).join('\n') : '(nenhuma)'}\n\n` +
    `MENSAGENS NOVAS:\n${msgs.map((m) => `[${m.id}] ${fmtH(m.ts)} ${daAlpha(m) ? 'EQUIPE ALPHA' : 'MORADOR/SÍNDICO'} ${m.author_name || ''}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')}`;
  const r = await gerarJSON(INSTR, entrada, { leve: true, tarefa: 'Pendências (controle)' });
  if (!r) return { novas: 0, atualizadas: 0, erro: true }; // não avança o cursor: tenta de novo na próxima
  const porId = new Map(msgs.map((m) => [m.id, m]));
  let novas = 0, atualizadas = 0;
  for (const n of r.novas || []) {
    if (!n.titulo) continue;
    const ms = (n.msg_ids || []).map((i) => porId.get(i)).filter(Boolean);
    const aberta = ms.length ? ms[0].ts : msgs[msgs.length - 1].ts;
    const urg = ['urgente', 'alta', 'normal', 'baixa'].includes(n.urgencia) ? n.urgencia : 'normal';
    // evita duplicar: mesmo título aberto no condomínio
    const dup = abertas.find((d) => normalize(d.titulo) === normalize(n.titulo));
    if (dup) continue;
    const daEquipe = ms[0] ? daAlpha(ms[0]) : false;
    // a resposta da Alpha veio no mesmo lote de mensagens: a ficha já nasce respondida
    const st = ['encaminhada', 'agendada', 'concluida'].includes(n.status) ? n.status : 'aberta';
    let resp = porId.get(n.resposta_msg_id);
    if (resp && (!daAlpha(resp) || new Date(resp.ts) < new Date(aberta))) resp = null;
    const status = st !== 'aberta' && (resp || daEquipe) ? st : 'aberta';
    const hist = [{ em: new Date(aberta).toISOString(), ev: 'aberta', txt: n.detalhe || n.titulo }];
    if (status !== 'aberta') hist.push({ em: new Date((resp || ms[0]).ts).toISOString(), ev: status, txt: n.conclusao || n.promessa || '' });
    await q(`INSERT INTO demandas (condo_key, condo_nome, chat_jid, titulo, detalhe, categoria, urgencia, autor, aberta_em, prazo, responsavel, msg_ids, historico,
               primeira_resposta_em, respondido_por, status, promessa, agendado_para, concluida_em, conclusao)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [c.condo_key, c.nome, ms[0] ? c.chats[0] : c.chats[0], String(n.titulo).slice(0, 120), n.detalhe || null, n.categoria || 'outro', urg,
        n.autor || ms[0]?.author_name || null, aberta, (status !== 'aberta' && lerDataIA(n.prazo_prometido)) || prazoPadrao(urg, aberta), c.responsavel, ms.map((m) => m.id),
        JSON.stringify(hist),
        resp ? resp.ts : daEquipe ? aberta : null, resp ? nomeEquipe(resp.author_name) : daEquipe ? nomeEquipe(ms[0].author_name) : null,
        status, status !== 'aberta' ? (n.promessa || null) : null, status === 'agendada' ? lerDataIA(n.agendado_para) : null,
        status === 'concluida' ? (resp || ms[0]).ts : null, status === 'concluida' ? (n.conclusao || null) : null]);
    novas++;
  }
  for (const a of r.atualizacoes || []) {
    const d = abertas.find((x) => x.id === Number(a.id));
    if (!d || !a.status) continue;
    const hist = [...(d.historico || []), { em: new Date().toISOString(), ev: a.status, txt: a.conclusao || a.promessa || a.nota || '' }];
    // primeira resposta da Alpha: a mensagem indicada pela IA (se for da equipe) ou a 1ª da equipe depois da abertura
    if (!d.primeira_resposta_em && a.status !== 'cobrada') {
      let m = porId.get(a.msg_id);
      if (!m || !daAlpha(m)) m = msgs.find((x) => daAlpha(x) && new Date(x.ts) >= new Date(d.aberta_em));
      if (m) await q(`UPDATE demandas SET primeira_resposta_em = $2, respondido_por = $3 WHERE id = $1 AND primeira_resposta_em IS NULL`,
        [d.id, m.ts, nomeEquipe(m.author_name)]);
    }
    if (a.status === 'concluida' || a.status === 'descartada') {
      await q(`UPDATE demandas SET status = $2, concluida_em = now(), conclusao = $3, historico = $4, atualizado_em = now() WHERE id = $1`,
        [d.id, a.status, a.conclusao || a.nota || null, JSON.stringify(hist)]);
    } else if (a.status === 'encaminhada') {
      const prom = lerDataIA(a.prazo_prometido);
      await q(`UPDATE demandas SET status = 'encaminhada', promessa = COALESCE($2, promessa), prazo = COALESCE($3, prazo), historico = $4, atualizado_em = now() WHERE id = $1`,
        [d.id, a.promessa || null, prom, JSON.stringify(hist)]);
    } else if (a.status === 'agendada') {
      const ag = lerDataIA(a.agendado_para);
      await q(`UPDATE demandas SET status = 'agendada', agendado_para = COALESCE($2, agendado_para), promessa = COALESCE($3, promessa), historico = $4, atualizado_em = now() WHERE id = $1`,
        [d.id, ag, a.promessa || null, JSON.stringify(hist)]);
    } else if (a.status === 'cobrada') {
      // morador cobrou de novo: sobe a urgência um degrau e marca no histórico
      const prox = { baixa: 'normal', normal: 'alta', alta: 'urgente', urgente: 'urgente' }[d.urgencia] || 'alta';
      await q(`UPDATE demandas SET urgencia = $2, historico = $3, cobrancas = COALESCE(cobrancas, 0) + 1, atualizado_em = now() WHERE id = $1`, [d.id, prox, JSON.stringify(hist)]);
    } else continue;
    atualizadas++;
  }
  await setSetting(chave, new Date(msgs[msgs.length - 1].ts).toISOString());
  return { novas, atualizadas };
}

// ---------- revisão das fichas "sem resposta" ----------
// Confere, ficha por ficha, se a Alpha respondeu de forma GERAL (sem marcar a mensagem nem citar a pessoa) depois do pedido.
const INSTR_REVER = `Você confere se a Alpha Administradora (administradora de condomínios) JÁ RESPONDEU a pedidos feitos em grupos de WhatsApp.
Recebe pedidos (fichas) marcados como "sem resposta" e, para cada um, as mensagens que a EQUIPE ALPHA mandou nos grupos do mesmo condomínio DEPOIS do pedido.
Conta como resposta QUALQUER mensagem da Alpha que trate do mesmo assunto do pedido, mesmo sem marcar a mensagem do morador, sem citar o nome dele e
escrita para todos ("Prezados moradores, o técnico virá amanhã", "a bomba já foi religada", comunicado sobre o assunto, "estou no condomínio para
verificar o portão", legenda de foto do serviço) ou uma resposta curta logo depois do pedido ("ok, vou ver", "já estou verificando").
Se o assunto é o mesmo, É resposta. Não conta: mensagem sobre outro assunto, bom-dia, aviso de vistoria que não toca no problema.
Para cada ficha respondida devolva: id, msg_id (a PRIMEIRA mensagem da Alpha que responde), status
("encaminhada" = assumiu/vai verificar · "agendada" = marcou data · "concluida" = informou que resolveu), promessa (o que a Alpha disse, curto),
agendado_para (AAAA-MM-DD HH:MM, se houver) e conclusao (se concluída). Fichas sem resposta: não inclua.
Responda SOMENTE JSON: {"respondidas":[{"id":0,"msg_id":"","status":"","promessa":"","agendado_para":"","conclusao":""}]}`;

export async function reverSemResposta({ dias = 45 } = {}) {
  const fichas = (await q(`SELECT * FROM demandas WHERE status = ANY($1) AND primeira_resposta_em IS NULL AND aberta_em > now() - ($2 || ' days')::interval ORDER BY condo_key, aberta_em`,
    [ABERTOS, String(dias)])).rows;
  const porCondo = new Map();
  for (const f of fichas) porCondo.set(f.condo_key, [...(porCondo.get(f.condo_key) || []), f]);
  let conferidas = 0, corrigidas = 0;
  for (const [condoKey, lista] of porCondo) {
    try {
      const chats = (await q(`SELECT jid FROM chats WHERE condo_key = $1 AND kind IN ('moradores','sindico','conselho')`, [condoKey])).rows.map((r) => r.jid);
      if (!chats.length) continue;
      const inicio = lista[0].aberta_em;
      const todas = (await q(`SELECT id, ts, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts >= $2 ORDER BY ts LIMIT 6000`, [chats, inicio])).rows
        .filter((m) => (m.text || '').trim() && daAlpha(m));
      const blocos = [], porId = new Map();
      for (const f of lista) {
        conferidas++;
        const depois = todas.filter((m) => new Date(m.ts) >= new Date(f.aberta_em)).slice(0, 25);
        if (!depois.length) continue; // a Alpha não escreveu nada depois: segue sem resposta
        depois.forEach((m) => porId.set(m.id, m));
        blocos.push(`FICHA id=${f.id} — pedido de ${f.autor || 'morador'} em ${fmtH(f.aberta_em)}: ${f.titulo}${f.detalhe ? ` (${f.detalhe})` : ''}\n` +
          `MENSAGENS DA ALPHA DEPOIS DO PEDIDO:\n${depois.map((m) => `[${m.id}] ${fmtH(m.ts)} ${m.author_name || ''}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}`);
      }
      for (let i = 0; i < blocos.length; i += 8) {
        const r = await gerarJSON(INSTR_REVER, `Condomínio: ${lista[0].condo_nome}\n\n${blocos.slice(i, i + 8).join('\n\n')}`, { leve: true, tarefa: 'Pendências (revisão das sem resposta)' });
        for (const x of r?.respondidas || []) {
          const f = lista.find((y) => y.id === Number(x.id));
          const m = porId.get(x.msg_id);
          if (!f || !m || new Date(m.ts) < new Date(f.aberta_em)) continue;
          const st = ['encaminhada', 'agendada', 'concluida'].includes(x.status) ? x.status : 'encaminhada';
          const hist = [...(f.historico || []), { em: new Date(m.ts).toISOString(), ev: st, txt: x.conclusao || x.promessa || 'resposta geral no grupo' }];
          await q(`UPDATE demandas SET primeira_resposta_em = $2, respondido_por = $3, status = $4, promessa = COALESCE($5, promessa),
                     agendado_para = COALESCE($6, agendado_para), concluida_em = $7, conclusao = COALESCE($8, conclusao), historico = $9, atualizado_em = now()
                   WHERE id = $1 AND primeira_resposta_em IS NULL`,
            [f.id, m.ts, nomeEquipe(m.author_name), st, x.promessa || null, st === 'agendada' ? lerDataIA(x.agendado_para) : null,
              st === 'concluida' ? m.ts : null, st === 'concluida' ? (x.conclusao || null) : null, JSON.stringify(hist)]);
          corrigidas++;
        }
      }
    } catch (e) { console.error(`[pendências revisão] ${condoKey}:`, e.message); }
  }
  if (conferidas) console.log(`[pendências] revisão das sem resposta: ${conferidas} conferida(s), ${corrigidas} já tinham resposta`);
  return { conferidas, corrigidas, restam: conferidas - corrigidas };
}

export async function analisarPendencias({ desde = null } = {}) {
  const condos = await condominiosNoEscopo();
  let novas = 0, atualizadas = 0;
  for (const c of condos) {
    try {
      const r = await analisarCondo(c, { desde });
      novas += r.novas; atualizadas += r.atualizadas;
    } catch (e) { console.error(`[pendências] ${c.nome}:`, e.message); }
  }
  if (novas || atualizadas) console.log(`[pendências] ${condos.length} condomínio(s): ${novas} nova(s), ${atualizadas} atualizada(s)`);
  return { condos: condos.length, novas, atualizadas };
}

// ---------- situação ----------
function atrasada(d, agora = new Date()) {
  if (d.status === 'agendada') return d.agendado_para && new Date(d.agendado_para).getTime() + 86400000 < agora.getTime();
  return d.prazo && new Date(d.prazo) < agora;
}
export async function listar({ responsavel = null } = {}) {
  const rows = (await q(`SELECT * FROM demandas WHERE status = ANY($1) ORDER BY aberta_em`, [ABERTOS])).rows;
  const pil = (await escopoAnalise()).map(normalize);
  return rows.filter((d) => (pil.includes('todos') || pil.includes(normalize(d.responsavel || ''))) &&
    (!responsavel || normalize(d.responsavel || '') === normalize(responsavel)))
    .map((d) => ({ ...d, atrasada: atrasada(d) }));
}

const URG = { urgente: '🔴', alta: '🟠', normal: '🟡', baixa: '⚪' };
function linhaFicha(d) {
  const dias = Math.floor((Date.now() - new Date(d.aberta_em)) / 86400000);
  const quando = d.status === 'agendada' && d.agendado_para ? `agendada p/ ${diaSem(d.agendado_para)} ${fmtH(d.agendado_para)}`
    : d.atrasada ? `prazo era ${fmtH(d.prazo)}` : `prazo ${diaSem(d.prazo)} ${fmtH(d.prazo)}`;
  return `${URG[d.urgencia] || '🟡'} *#${d.id} ${d.condo_nome}* — ${d.titulo}\n` +
    `   ${d.autor ? `${d.autor} · ` : ''}aberta ${fmt(d.aberta_em)} (${dias === 0 ? 'hoje' : dias === 1 ? 'há 1 dia' : `há ${dias} dias`}) · ${quando}` +
    (d.promessa ? `\n   _Alpha disse: "${String(d.promessa).slice(0, 90)}"_` : '\n   _sem retorno da Alpha ainda_');
}
export function relatorioResponsavel(nome, fichas) {
  const atr = fichas.filter((d) => d.atrasada);
  const ag = fichas.filter((d) => !d.atrasada && d.status === 'agendada');
  const prazo = fichas.filter((d) => !d.atrasada && d.status !== 'agendada');
  const partes = [`📌 *Pendências — ${nome}* · ${diaSem(new Date())} ${fmt(new Date())}\n${fichas.length} aberta(s)${atr.length ? ` · ⚠️ *${atr.length} atrasada(s)*` : ''}`];
  if (atr.length) partes.push(`⚠️ *Atrasadas (${atr.length})*\n${atr.map(linhaFicha).join('\n\n')}`);
  if (prazo.length) partes.push(`🕒 *No prazo (${prazo.length})*\n${prazo.map(linhaFicha).join('\n\n')}`);
  if (ag.length) partes.push(`📅 *Agendadas (${ag.length})*\n${ag.map(linhaFicha).join('\n\n')}`);
  if (!fichas.length) partes.push('🎉 Nenhuma pendência aberta.');
  partes.push('_Para dar baixa, é só responder ao morador no grupo do condomínio: a IA acompanha e fecha a ficha._');
  return partes.join('\n\n');
}

// visão geral para o grupo de sugestões
export async function visaoGeral(filtro = '') {
  const fichas = await listar({ responsavel: filtro || null });
  if (filtro) return [relatorioResponsavel(filtro, fichas)];
  const por = new Map();
  for (const d of fichas) por.set(d.responsavel || 'Sem responsável', [...(por.get(d.responsavel || 'Sem responsável') || []), d]);
  const pil = await piloto();
  const cab = `📌 *Pendências* (piloto: ${pil.join(', ')})\n${fichas.length} aberta(s) · ⚠️ ${fichas.filter((d) => d.atrasada).length} atrasada(s)\n\n` +
    [...por.entries()].map(([p, l]) => `• *${p}*: ${l.length} aberta(s), ${l.filter((d) => d.atrasada).length} atrasada(s)`).join('\n');
  return [cab, ...[...por.entries()].map(([p, l]) => relatorioResponsavel(p, l))];
}

export async function detalhe(id) {
  const d = (await q('SELECT * FROM demandas WHERE id = $1', [id])).rows[0];
  if (!d) return `Não achei a pendência #${id}.`;
  const hist = (d.historico || []).map((h) => `• ${fmtH(h.em)} — ${h.ev}${h.txt ? `: ${h.txt}` : ''}`).join('\n');
  return `📌 *#${d.id} ${d.condo_nome}* — ${d.titulo}\n${d.detalhe || ''}\n\n` +
    `Status: *${d.status}*${atrasada(d) && ABERTOS.includes(d.status) ? ' (⚠️ atrasada)' : ''} · urgência ${d.urgencia} · ${d.categoria}\n` +
    `Responsável: ${d.responsavel || '—'} · levantada por ${d.autor || '—'} em ${fmtH(d.aberta_em)}\n` +
    `Prazo: ${d.prazo ? fmtH(d.prazo) : '—'}${d.agendado_para ? ` · agendada para ${fmtH(d.agendado_para)}` : ''}\n` +
    (d.promessa ? `Alpha disse: "${d.promessa}"\n` : '') + (d.conclusao ? `Conclusão: ${d.conclusao}\n` : '') +
    `\n*Histórico*\n${hist || '—'}\n\n!pendencia concluir ${d.id} · !pendencia descartar ${d.id} · !pendencia prazo ${d.id} dd/mm`;
}
export async function mudarStatus(id, status, nota = '') {
  const d = (await q('SELECT * FROM demandas WHERE id = $1', [id])).rows[0];
  if (!d) return null;
  const hist = [...(d.historico || []), { em: new Date().toISOString(), ev: `${status} (manual)`, txt: nota }];
  const fecha = status === 'concluida' || status === 'descartada';
  await q(`UPDATE demandas SET status = $2, historico = $3, atualizado_em = now(), concluida_em = ${fecha ? 'now()' : 'NULL'},
           conclusao = ${fecha ? '$4' : 'conclusao'} WHERE id = $1`, fecha ? [id, status, JSON.stringify(hist), nota || null] : [id, status, JSON.stringify(hist)]);
  return d;
}
export async function mudarPrazo(id, data) {
  const m = String(data).match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s+(\d{1,2})[:h](\d{2})?)?/);
  if (!m) return null;
  const ano = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : br(new Date()).getUTCFullYear();
  const quando = new Date(Date.UTC(ano, +m[2] - 1, +m[1], m[4] ? +m[4] : 18, m[5] ? +m[5] : 0) + OFFSET);
  const d = (await q('SELECT * FROM demandas WHERE id = $1', [id])).rows[0];
  if (!d) return null;
  const hist = [...(d.historico || []), { em: new Date().toISOString(), ev: 'prazo (manual)', txt: fmtH(quando) }];
  await q(`UPDATE demandas SET prazo = $2, historico = $3, atualizado_em = now() WHERE id = $1`, [id, quando, JSON.stringify(hist)]);
  return quando;
}

// ---------- envios: todo dia útil 08:00 no grupo COND. de cada responsável; atrasadas também para a liderança ----------
export async function enviarRelatorios({ so = null } = {}) {
  const grupos = await gruposConfigurados(); // { jid, nome, lider } (COND. NATHAN → Nathan)
  const grupoDe = (p) => grupos.find((g) => normalize(g.lider) === normalize(p));
  const fichas = await listar();
  const pil = (await piloto()).map(normalize);
  const pessoas = [...new Set([...(await piloto()).filter((p) => normalize(p) !== 'todos'), ...fichas.map((d) => d.responsavel).filter(Boolean)])]
    .filter((p) => pil.includes('todos') || pil.includes(normalize(p))); // cobrança no grupo COND. só para quem está no piloto
  const lid = await lideranca();
  const atrasadasDoLider = new Map();
  let n = 0;
  for (const p of pessoas) {
    if (so && normalize(so) !== normalize(p)) continue;
    const minhas = fichas.filter((d) => normalize(d.responsavel || '') === normalize(p));
    const g = grupoDe(p);
    if (g) { await sendText(g.jid, relatorioResponsavel(p, minhas)); n++; }
    const l = lid[normalize(p)];
    const atr = minhas.filter((d) => d.atrasada);
    if (l && atr.length) atrasadasDoLider.set(l, [...(atrasadasDoLider.get(l) || []), ...atr]);
  }
  for (const [l, atr] of atrasadasDoLider) {
    const g = grupoDe(l);
    if (!g || (so && normalize(so) !== normalize(l))) continue;
    const por = [...new Set(atr.map((d) => d.responsavel))];
    await sendText(g.jid, `⚠️ *Pendências atrasadas da sua equipe — ${l}*\n${atr.length} atrasada(s): ${por.map((p) => `${p} (${atr.filter((d) => d.responsavel === p).length})`).join(', ')}\n\n` +
      atr.map(linhaFicha).join('\n\n'));
    n++;
  }
  return n;
}
export async function rodarPendencias() {
  const agora = br(new Date());
  const dow = agora.getUTCDay();
  const min = agora.getUTCHours() * 60 + agora.getUTCMinutes();
  const hoje = agora.toISOString().slice(0, 10);
  const [h, m] = (await getSetting('pendencias_hora', '08:00')).split(':').map(Number);
  if (dow >= 1 && dow <= 6 && min >= h * 60 + m && !(await getSetting(`pend_env_${hoje}`))) {
    await setSetting(`pend_env_${hoje}`, '1');
    await analisarPendencias().catch((e) => console.error('[pendências]', e.message));
    const n = await enviarRelatorios();
    if (n) console.log(`[pendências] relatório enviado para ${n} grupo(s)`);
  }
}
export async function definirPiloto(lista) { await setSetting('pendencias_piloto', JSON.stringify(lista)); }
export async function definirLider(pessoa, lider) {
  let m = {};
  try { m = JSON.parse(await getSetting('pendencias_lideranca', '{}')); } catch {}
  m[normalize(pessoa)] = lider;
  await setSetting('pendencias_lideranca', JSON.stringify(m));
}

// ---------- planilha Google: aba Pendências ----------
export async function planilhaPendencias() {
  const rows = (await q(`SELECT * FROM demandas WHERE status = ANY($1) OR concluida_em > now() - interval '90 days' ORDER BY aberta_em DESC`, [ABERTOS])).rows;
  const ST = { aberta: 'Aberta', encaminhada: 'Encaminhada', agendada: 'Agendada', concluida: 'Concluída', descartada: 'Descartada' };
  return rows.map((d) => {
    const fim = d.concluida_em ? new Date(d.concluida_em) : new Date();
    const dias = Math.max(0, Math.floor((fim - new Date(d.aberta_em)) / 86400000));
    const atr = ABERTOS.includes(d.status) && atrasada(d);
    return {
      id: d.id, condominio: d.condo_nome, responsavel: d.responsavel || '', titulo: d.titulo, detalhe: d.detalhe || '',
      categoria: d.categoria || '', urgencia: (d.urgencia || 'normal').replace(/^./, (x) => x.toUpperCase()),
      situacao: atr ? 'Atrasada' : ST[d.status] || d.status, autor: d.autor || '',
      aberta: fmtH(d.aberta_em), prazo: d.prazo ? fmtH(d.prazo) : '', agendado: d.agendado_para ? fmtH(d.agendado_para) : '',
      dias, promessa: d.promessa || '', conclusao: d.conclusao || '', concluida: d.concluida_em ? fmtH(d.concluida_em) : '',
    };
  });
}
