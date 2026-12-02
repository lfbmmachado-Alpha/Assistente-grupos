// Sugestões enviadas no grupo 🤖 Sugestões: guardadas para (1) refinar quando alguém responde a elas
// ("mais curta", "inclua o prazo de sexta") e (2) aprender comparando com o que a equipe realmente mandou no grupo.
import { pool, getSetting, setSetting } from './db.js';
import { gerarJSON } from './gemini.js';
import { formatarSugestao, sendToSuggestionGroup } from './util.js';
import { normalize } from './groups.js';

const q = (sql, p) => pool.query(sql, p);

export async function initSugestoes() {
  await q(`CREATE TABLE IF NOT EXISTS sugestoes (
    id TEXT PRIMARY KEY, chat_jid TEXT, condo_key TEXT, condo_nome TEXT, texto TEXT, contexto TEXT,
    enviado TEXT, enviado_em TIMESTAMPTZ, ajustes JSONB DEFAULT '[]'::jsonb, criado_em TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS idx_sug_chat ON sugestoes (chat_jid, criado_em DESC)`);
}

export async function registrarSugestao(msgId, { chat, texto, contexto }) {
  if (!msgId || !texto) return;
  await q(`INSERT INTO sugestoes (id, chat_jid, condo_key, condo_nome, texto, contexto) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
    [msgId, chat.jid, chat.condo_key || null, chat.condo_name || null, texto, String(contexto || '').slice(0, 3000)]);
}

// A equipe respondeu no grupo do condomínio: guarda o que foi enviado de verdade junto da última sugestão (até 24h)
export async function registrarEnviado(chatJid, texto) {
  if (!texto || texto.length < 15) return;
  await q(`UPDATE sugestoes SET enviado = $2, enviado_em = now()
           WHERE id = (SELECT id FROM sugestoes WHERE chat_jid = $1 AND enviado IS NULL AND criado_em > now() - interval '24 hours'
                       ORDER BY criado_em DESC LIMIT 1)`, [chatJid, texto.slice(0, 3000)]);
}

async function acharSugestao(msg) {
  if (msg.quotedId) {
    const r = (await q('SELECT * FROM sugestoes WHERE id = $1', [msg.quotedId])).rows[0];
    if (r) return r;
  }
  // citação sem id conhecido (ex.: depois de reiniciar): procura pelo começo do texto citado
  if (msg.quotedText && msg.quotedText.length > 30) {
    const ini = msg.quotedText.slice(0, 60);
    return (await q(`SELECT * FROM sugestoes WHERE texto LIKE $1 || '%' ORDER BY criado_em DESC LIMIT 1`, [ini])).rows[0] || null;
  }
  return null;
}

const INSTR_REFINAR = `Você reescreve uma sugestão de resposta da Alpha Administradora (administradora de condomínios) para um grupo de WhatsApp.
Recebe: a conversa que gerou a sugestão (contexto), a sugestão atual e o PEDIDO de ajuste da equipe.
Reescreva seguindo o pedido à risca, mantendo o padrão da Alpha: cordial, objetivo, parágrafos curtos separados por linha em branco,
sem inventar fatos, datas ou valores que não estejam no pedido ou no contexto. Não coloque assinatura (é acrescentada depois).
Se o pedido for uma PREFERÊNCIA GERAL que deve valer sempre (ex.: "nunca prometa prazo sem confirmar", "sempre chame pelo nome",
"evite a palavra infelizmente", "da próxima vez já pergunte se testou outro controle"), escreva-a como regra curta em regra_geral.
Se for só deste caso ("mais curta", "inclua sexta-feira"), regra_geral = "".
Responda SOMENTE JSON: {"sugestao":"...","regra_geral":""}`;

// Resposta (citação) a uma sugestão no grupo de sugestões → reescreve e, se for preferência geral, aprende a regra
export async function talvezRefinar(msg) {
  const s = await acharSugestao(msg);
  if (!s) return false;
  const pedido = msg.text.trim();
  if (pedido.length < 2) return false;
  const r = await gerarJSON(INSTR_REFINAR,
    `CONTEXTO (${s.condo_nome || ''}):\n${s.contexto || '-'}\n\nSUGESTÃO ATUAL:\n${s.texto}\n\nPEDIDO DA EQUIPE:\n${pedido}`,
    { tarefa: 'Sugestões (ajuste pedido pela equipe)' });
  if (!r?.sugestao) { await sendToSuggestionGroup('❌ Não consegui reescrever agora. Tente de novo em instantes.'); return true; }
  const ajustes = [...(s.ajustes || []), { pedido, em: new Date().toISOString() }];
  await q('UPDATE sugestoes SET ajustes = $2 WHERE id = $1', [s.id, JSON.stringify(ajustes)]);
  await sendToSuggestionGroup(`✏️ *Sugestão ajustada* (${s.condo_nome || 'condomínio'}) — responda a ela de novo para outro ajuste 👇`);
  const enviado = await sendToSuggestionGroup(await formatarSugestao(r.sugestao, s.condo_key));
  const id = enviado?.key?.id;
  if (id) await q(`INSERT INTO sugestoes (id, chat_jid, condo_key, condo_nome, texto, contexto, ajustes) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [id, s.chat_jid, s.condo_key, s.condo_nome, r.sugestao, s.contexto, JSON.stringify(ajustes)]);
  if (r.regra_geral && r.regra_geral.trim().length > 8) {
    let regras = [];
    try { regras = JSON.parse(await getSetting('regras_atendimento', '[]')); } catch {}
    const nova = r.regra_geral.trim();
    if (!regras.some((x) => normalize(x) === normalize(nova))) {
      regras.push(nova);
      await setSetting('regras_atendimento', JSON.stringify(regras));
      await sendToSuggestionGroup(`📚 *Aprendi para as próximas:* ${nova}\n_(ver ou tirar: !regras · !regra remover N)_`);
    }
  }
  return true;
}
