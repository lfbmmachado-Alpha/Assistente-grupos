// "Por que não veio sugestão?" (pedido do Luiz, 30/12/2026).
// 1) anotar(): cada análise deixa registrado o seu desfecho (sugestão enviada, não precisava, erro da IA...), por grupo.
// 2) diagnostico(nome): confere, na ordem em que o sistema decide, o que pode ter impedido a sugestão e mostra o registro.
// 3) reanalisar(nome): roda agora a análise das mensagens de morador ainda sem resposta. Só gera sugestão: nunca escreve no grupo.
import { pool, getSetting, setSetting } from './db.js';
import { getMode, getList } from './util.js';
import { normalize } from './groups.js';

const q = (sql, p) => pool.query(sql, p);
const NOME_IA = 'Assistente virtual (IA)';
const chave = (jid) => `ua:${jid}`;
const quando = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const curto = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export async function anotar(chatJid, resultado, detalhe = '') {
  if (!chatJid) return;
  try {
    let l = []; try { l = JSON.parse(await getSetting(chave(chatJid), '[]')) || []; } catch {}
    l.push({ ts: new Date().toISOString(), r: resultado, d: curto(detalhe, 220) });
    await setSetting(chave(chatJid), JSON.stringify(l.slice(-6)));
  } catch {}
}
async function registros(chatJid) { try { return JSON.parse(await getSetting(chave(chatJid), '[]')) || []; } catch { return []; } }

async function acharGrupos(nome) {
  const alvo = normalize(nome || '');
  if (alvo.length < 3) return [];
  const todos = (await q(`SELECT jid, name, kind, condo_key, condo_name FROM chats WHERE jid LIKE '%@g.us'`)).rows;
  const bate = todos.filter((c) => normalize(c.name || '').includes(alvo) || normalize(c.condo_name || '').includes(alvo) || (c.condo_key || '').includes(alvo));
  const ordem = { moradores: 0, sindico: 1, conselho: 2, outro: 3, interno: 4 };
  return bate.sort((a, b) => (ordem[a.kind] ?? 9) - (ordem[b.kind] ?? 9));
}

// As travas, na mesma ordem em que o sistema decide se uma mensagem vira sugestão
async function travas(chat) {
  const l = [];
  if (chat.kind === 'interno') l.push('é um grupo interno da equipe: não gera sugestão');
  if (chat.kind === 'outro') l.push('o nome do grupo está fora do padrão e ele não foi identificado como grupo de condomínio (veja *!outros* e *!vincular*)');
  else if (!chat.condo_key) l.push('o grupo não está vinculado a nenhum condomínio (veja *!vinculos*)');
  if (chat.condo_key) {
    if ((await getList('ignored_condos')).includes(chat.condo_key)) l.push('o condomínio está na lista de ignorados (*!ativar Nome* volta a monitorar)');
    if ((await getMode()) === 'teste' && !(await getList('test_condos')).includes(chat.condo_key)) l.push('o sistema está em modo teste e este condomínio não está na lista de teste');
    try {
      const e = JSON.parse(await getSetting('estudo', '{}'))[chat.condo_key];
      if (!e) l.push('o condomínio é novo para a Ana: o período de estudo começa na primeira mensagem, e durante ele ela só aprende');
      else if (!e.liberado) {
        const fim = new Date(new Date(e.inicio).getTime() + (Number(e.dias) || 0) * 86400000);
        if (Date.now() < fim.getTime()) l.push(`o condomínio está em período de estudo até ${quando(fim)}: a Ana só aprende, não sugere (*!estudo liberar ${chat.condo_name || 'Nome'}* libera agora)`);
      }
    } catch {}
  }
  return l;
}

export async function diagnostico(nome) {
  const grupos = await acharGrupos(nome);
  if (!grupos.length) return `🔎 Não conheço nenhum grupo com "${nome}" no nome. Ou a Ana não está nesse grupo, ou ele não teve nenhuma mensagem desde que ela entrou.`;
  const partes = [];
  for (const chat of grupos.slice(0, 3)) {
    const rotulo = { moradores: 'moradores', sindico: 'síndico', conselho: 'conselho', outro: 'não identificado', interno: 'interno da equipe' }[chat.kind] || chat.kind;
    const tr = await travas(chat);
    const msgs = (await q(`SELECT ts, author_name, from_me, text, status FROM messages WHERE chat_jid = $1 ORDER BY ts DESC LIMIT 6`, [chat.jid])).rows;
    const reg = await registros(chat.jid);
    const ultMorador = msgs.find((m) => !m.from_me);
    const equipeDepois = ultMorador && msgs.some((m) => m.from_me && m.author_name !== NOME_IA && new Date(m.ts) > new Date(ultMorador.ts));
    const regDepois = ultMorador ? reg.filter((r) => new Date(r.ts) >= new Date(ultMorador.ts)) : [];
    let conclusao;
    if (tr.length) conclusao = `❌ *Não gera sugestão porque* ${tr[0]}.`;
    else if (!msgs.length) conclusao = '❌ *A Ana não tem nenhuma mensagem guardada deste grupo.* Ela pode não estar nele, ou o WhatsApp não está entregando as mensagens dele.';
    else if (!ultMorador) conclusao = 'ℹ️ As últimas mensagens guardadas são todas da equipe: não havia o que sugerir.';
    else if (Date.now() - new Date(ultMorador.ts).getTime() > 36 * 3600000) conclusao = `ℹ️ A última mensagem de morador guardada é de ${quando(ultMorador.ts)}. Se houve mensagem depois disso no grupo, ela *não chegou à Ana* (WhatsApp/conexão).`;
    else if (equipeDepois) conclusao = 'ℹ️ A equipe respondeu depois da última mensagem do morador: nesse caso a Ana não sugere.';
    else if (regDepois.length) {
      const u = regDepois[regDepois.length - 1];
      conclusao = /sugest/.test(u.r) ? `✅ *A sugestão foi enviada* às ${quando(u.ts)}${u.d ? ` (${u.d})` : ''}. Procure no grupo de sugestões por esse horário.`
        : /erro/.test(u.r) ? `❌ *A IA deu erro* às ${quando(u.ts)}: ${u.d || 'sem detalhe'}. Use *!reanalisar ${chat.condo_name || nome}* para tentar de novo.`
          : `ℹ️ Desfecho da análise às ${quando(u.ts)}: *${u.r}*${u.d ? ` — ${u.d}` : ''}.`;
    } else conclusao = `⚠️ *Nenhuma trava encontrada e não há registro de análise depois da última mensagem.* O mais provável é erro da IA naquela hora ou reinício do sistema antes de a análise rodar (o registro por grupo começou em 30/12/2026). Use *!reanalisar ${chat.condo_name || nome}* para gerar a sugestão agora.`;
    partes.push(`🔎 *${chat.name || chat.jid}*\nTipo: ${rotulo} · Condomínio: ${chat.condo_name || '— sem vínculo'}\n\n${conclusao}` +
      (tr.length > 1 ? `\nOutras travas: ${tr.slice(1).join('; ')}.` : '') +
      (msgs.length ? `\n\n*Últimas mensagens guardadas:*\n${msgs.slice().reverse().map((m) => `• ${quando(m.ts)} ${m.from_me ? (m.author_name === NOME_IA ? '🤖 Ana' : `👤 ${curto(m.author_name || 'equipe', 22)}`) : curto(m.author_name || 'morador', 22)}: ${curto(m.text, 70)}${m.status ? ` _(${m.status})_` : ''}`).join('\n')}` : '') +
      (reg.length ? `\n\n*Registro das análises:*\n${reg.map((r) => `• ${quando(r.ts)} → ${r.r}${r.d ? `: ${r.d}` : ''}`).join('\n')}` : ''));
  }
  if (grupos.length > 3) partes.push(`_Há mais ${grupos.length - 3} grupo(s) com esse nome; escreva o nome mais completo._`);
  return partes.join('\n\n———\n\n');
}

export async function reanalisar(nome) {
  const grupos = (await acharGrupos(nome)).filter((c) => ['moradores', 'sindico', 'conselho'].includes(c.kind) && c.condo_key);
  if (!grupos.length) return `Não achei grupo de condomínio com "${nome}" no nome (ou ele não está vinculado a um condomínio).`;
  const moradores = grupos.filter((c) => c.kind === 'moradores');
  const alvo = normalize(nome);
  const exato = (moradores.length ? moradores : grupos).filter((c) => normalize(c.condo_name || '') === alvo || normalize(c.name || '') === alvo);
  const lista = exato.length ? exato : moradores.length ? moradores : grupos;
  if (lista.length > 1) return `Há mais de um grupo com esse nome: ${lista.map((c) => c.name).join(' · ')}. Escreva o nome mais completo.`;
  const chat = lista[0];
  const ult = (await q(`SELECT MAX(ts) AS t FROM messages WHERE chat_jid = $1 AND from_me AND COALESCE(author_name,'') <> $2`, [chat.jid, NOME_IA])).rows[0]?.t;
  const msgs = (await q(`SELECT id, ts, author_name, text FROM messages WHERE chat_jid = $1 AND NOT from_me AND ts > now() - interval '24 hours' AND ts > $2 ORDER BY ts DESC LIMIT 8`,
    [chat.jid, ult || new Date(0)])).rows.reverse();
  if (!msgs.length) return `*${chat.name}:* não há mensagem de morador sem resposta da equipe nas últimas 24 horas.`;
  const { executarAnalise } = await import('./handler.js');
  const r = await executarAnalise(chat, msgs, { semDireto: true }).catch((e) => ({ r: 'erro', d: e.message }));
  const tr = await travas(chat);
  return `🔁 *${chat.name}:* analisei de novo ${msgs.length} mensagem(ns) (a mais recente às ${quando(msgs[msgs.length - 1].ts)}).\nDesfecho: *${r?.r || 'sem desfecho'}*${r?.d ? ` — ${r.d}` : ''}.` +
    (tr.length ? `\n\n⚠️ No automático este grupo não gera sugestão porque ${tr[0]}.` : '') + '\n\n_Esta reanálise só gera sugestão: nada foi escrito no grupo do condomínio._';
}
