import { config } from './config.js';
import { getSetting, setSetting } from './db.js';
import { sendText } from './evolution.js';

export async function getMode() {
  return getSetting('mode', config.defaultMode);
}

export async function getList(key) {
  try { return JSON.parse(await getSetting(key, '[]')); } catch { return []; }
}

export async function sendToSuggestionGroup(text) {
  const g = await getSetting('suggestion_group');
  if (!g) { console.warn('[sugestões] grupo de sugestões ainda não definido (envie !aqui)'); return; }
  return sendText(g, truncate(text, 3900));
}

export function truncate(s, n) {
  s = s || '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export const digitos = (jid) => (jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

// A mensagem é da equipe? (o próprio número da IA, quem fez o !aqui, ou EQUIPE_NUMEROS)
export async function isEquipe(msg) {
  if (msg.fromMe) return true;
  const admins = await getList('admins');
  const vist = await getVistoriadores();
  const ids = [digitos(msg.authorJid), digitos(msg.authorAlt)].filter(Boolean);
  let auto = [];
  try { auto = JSON.parse(await getSetting('equipe_auto', '[]')); } catch {}
  // pessoa marcada como NÃO Alpha (!naoequipe): nunca é equipe, mesmo que o número tenha sido aprendido sem querer
  const nao = await getList('nao_equipe');
  if (ids.some((i) => nao.includes(i))) return false;
  const ok = ids.some((i) => admins.includes(i) || config.equipe.includes(i) || vist[i] || auto.includes(i));
  // Em grupo o WhatsApp às vezes manda só o LID: quando vierem os dois, guarda o LID do vistoriador
  const [lid, tel] = ids;
  if (ids.length === 2 && vist[tel] && !vist[lid]) {
    vist[lid] = vist[tel];
    await setSetting('vistoriadores', JSON.stringify(vist));
  }
  return ok;
}

// { "<telefone ou LID>": "Nome do vistoriador" }
export async function getVistoriadores() {
  try { return JSON.parse(await getSetting('vistoriadores', '{}')); } catch { return {}; }
}

export async function registrarAdmin(msg) {
  const admins = await getList('admins');
  const ids = [digitos(msg.authorJid), digitos(msg.authorAlt)].filter(Boolean);
  await setSetting('admins', JSON.stringify([...new Set([...admins, ...ids])]));
}

// Assinaturas: { padrao: "Luiz", "cristiana": "Ygor", ... } (chave = condo_key)
export async function getAssinaturas() {
  try { return JSON.parse(await getSetting('assinaturas', '{}')); } catch { return {}; }
}

// Garante parágrafos separados por linha em branco e acrescenta a assinatura padrão da Alpha
export async function formatarSugestao(texto, condoKey) {
  const corpo = String(texto || '')
    .replace(/\r/g, '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^(att|atenciosamente|abs|abraços?)[.,!]*$/i.test(l) && !/alpha (administradora|condom[ií]nios)/i.test(l))
    .join('\n\n');
  const ass = await getAssinaturas();
  const nome = (condoKey && ass[condoKey]) || ass.padrao || '';
  return `${corpo}\n\nAtt\n\n${nome ? `${nome}\n` : ''}*Alpha Administradora*`;
}

// Marca como "não é da Alpha" quem tem esse nome no WhatsApp: tira dos reconhecidos como equipe/vistoriador,
// apaga as idas lançadas em nome dela e impede que volte a contar. Devolve o resumo.
export async function marcarNaoEquipe(nome) {
  const { pool } = await import('./db.js');
  const alvo = String(nome || '').trim();
  if (alvo.length < 3) return null;
  const r = await pool.query(`SELECT DISTINCT author_jid FROM messages WHERE author_name ILIKE $1 AND author_jid IS NOT NULL`, [alvo + '%']);
  const ids = [...new Set(r.rows.map((x) => digitos(x.author_jid)).filter(Boolean))];
  const nao = await getList('nao_equipe');
  await setSetting('nao_equipe', JSON.stringify([...new Set([...nao, ...ids])]));
  const vist = await getVistoriadores();
  for (const i of ids) delete vist[i];
  await setSetting('vistoriadores', JSON.stringify(vist));
  const auto = (await getList('equipe_auto')).filter((i) => !ids.includes(i));
  await setSetting('equipe_auto', JSON.stringify(auto));
  const primeiro = alvo.split(/\s+/)[0];
  const v = await pool.query(`DELETE FROM visitas WHERE vistoriador ILIKE $1 RETURNING condo_key, condo_nome, entrada`, [primeiro]);
  let desc = [];
  try { desc = JSON.parse(await getSetting('visitas_descartadas', '[]')); } catch {}
  const dia = (d) => new Date(new Date(d).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  for (const x of v.rows) if (x.entrada) { const k = `${x.condo_key}|${dia(x.entrada)}`; if (!desc.includes(k)) desc.push(k); }
  await setSetting('visitas_descartadas', JSON.stringify(desc.slice(-500)));
  try { const { ajustarOrdinarias } = await import('./visitas.js'); await ajustarOrdinarias(); } catch {}
  return { ids: ids.length, apagadas: v.rows };
}
