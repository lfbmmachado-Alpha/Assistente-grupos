// ALERTA DE PENDÊNCIAS NA VISTORIA (pedido do Luiz em 29/12/2026): quando alguém da equipe chega a um condomínio, a IA lista no grupo
// dessa pessoa as pendências operacionais abertas na apuração. Uma vez por condomínio por dia. Desligar: !apuracao alerta desligar
import { pool, getSetting, setSetting } from './db.js';
import { sendText } from './evolution.js';
import { normalize } from './groups.js';
import { gruposPessoas, grupoGeral } from './diario.js';
import { hojeBR } from './leituras.js';

const diaMes = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
const FORA = ['Resolvida', 'Sem necessidade de atuação', 'Informações insuficientes'];
const chaveNome = (s) => normalize(String(s || '')).replace(/\b(condominio|cond|edificio|ed|residencial|do|da|de)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export async function pendenciasDoCondominio(condoNome) {
  const P = await import('./apuracao.js');
  const d = await P.dados();
  if (!d) return [];
  const chats = (await pool.query(`SELECT DISTINCT condo_key FROM chats WHERE condo_name = $1 OR condo_key = $2`, [condoNome, normalize(condoNome)])).rows.map((r) => r.condo_key);
  const alvo = chaveNome(condoNome);
  return d.itens.filter((i) => (chats.includes(i.condo_key) || chaveNome(i.condominio) === alvo) && !FORA.includes(i.classe) && /operacional/i.test(i.area));
}

export async function avisarPendenciasNaVisita(condoNome, vistoriador, ts = new Date()) {
  if ((await getSetting('alerta_pendencias', 'sim')) === 'nao') return null;
  if (Date.now() - new Date(ts).getTime() > 45 * 60000) return null; // revisão de mensagens antigas não gera alerta
  const l = await pendenciasDoCondominio(condoNome);
  if (!l.length) return null;
  let mapa = {};
  try { mapa = JSON.parse(await getSetting('alerta_pendencias_enviados', '{}')) || {}; } catch {}
  const hoje = hojeBR();
  const chave = `${chaveNome(condoNome)}|${hoje}`;
  if (mapa[chave]) return null;
  const grupos = await gruposPessoas([vistoriador]);
  const g = grupos[normalize(vistoriador)] || (await grupoGeral());
  if (!g) return null;
  const peso = (i) => (i.negligenciada ? 0 : i.atraso ? 1 : 2);
  const linhas = l.sort((a, b) => peso(a) - peso(b) || a.id - b.id).slice(0, 10)
    .map((i) => `• *${i.id}* ${i.problema} _(aberta em ${diaMes(i.aberta_em)})_${i.falta ? `\n   ↳ ${i.falta}` : ''}${i.atraso ? ' _(em atraso)_' : ''}`);
  await sendText(g.jid, `📌 *Pendências — ${l[0].condominio}*\n\n${vistoriador}, aproveite que está no condomínio para verificar:\n\n${linhas.join('\n')}` +
    `${l.length > 10 ? `\n… e mais ${l.length - 10} na aba Apuração` : ''}`);
  for (const k of Object.keys(mapa)) if (!k.endsWith(`|${hoje}`)) delete mapa[k];
  mapa[chave] = new Date().toISOString();
  await setSetting('alerta_pendencias_enviados', JSON.stringify(mapa));
  return g.nome || g.name;
}
