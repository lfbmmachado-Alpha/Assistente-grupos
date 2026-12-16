// ALERTA DE LEITURA NA VISTORIA (pedido do Luiz em 16/12/2026): quando alguém da equipe chega a um condomínio que está com a
// leitura pendente (prevista para esta semana ou atrasada), a IA avisa no grupo dessa pessoa, para aproveitar a ida.
// Uma vez por condomínio por dia. Desligar: !leituras alerta desligar
import { getSetting, setSetting } from './db.js';
import { sendText } from './evolution.js';
import { normalize } from './groups.js';
import { situacao, acharCondominio, hojeBR } from './leituras.js';
import { gruposPessoas, grupoGeral } from './diario.js';

const ddmm = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '');
const titulo = (s) => String(s).trim().toLowerCase().replace(/(^|\s)\S/g, (x) => x.toUpperCase()).replace(/ (Da|Das|De|Do|Dos|E) /g, (x) => x.toLowerCase());

// Devolve o item da leitura pendente desse condomínio (ou null se não há leitura a fazer agora)
export async function leituraPendente(condoNome) {
  const s = await situacao();
  const c = await acharCondominio(condoNome, s.itens);
  if (!c) return null;
  const it = s.itens.find((i) => i.chave === c.chave);
  return it && (it.estado === 'semana' || it.estado === 'atrasada') ? it : null;
}

export async function avisarLeituraNaVisita(condoNome, vistoriador, ts = new Date()) {
  if ((await getSetting('alerta_leitura', 'sim')) === 'nao') return null;
  if (Date.now() - new Date(ts).getTime() > 45 * 60000) return null;      // revisão de mensagens antigas não gera alerta
  const it = await leituraPendente(condoNome);
  if (!it) return null;
  let mapa = {};
  try { mapa = JSON.parse(await getSetting('alerta_leitura_enviados', '{}')) || {}; } catch {}
  const hoje = hojeBR();
  const chave = `${it.chave}|${hoje}`;
  if (mapa[chave]) return null;
  const grupos = await gruposPessoas([vistoriador]);
  const g = grupos[normalize(vistoriador)] || (await grupoGeral());
  if (!g) return null;
  const proprio = !!grupos[normalize(vistoriador)];
  const resp = it.responsavel && normalize(it.responsavel) !== normalize(vistoriador) ? `\nResponsável pela leitura: ${it.responsavel}.` : '';
  const quando = it.estado === 'atrasada'
    ? `está *atrasada*${it.alvo ? ` (era para ${ddmm(it.alvo)})` : ''}`
    : `é *desta semana*${it.alvo ? ` (prevista para ${ddmm(it.alvo)})` : ''}`;
  const msg = `📏 *Leitura pendente — ${titulo(it.nome)}*\n\n` +
    `${proprio ? `${vistoriador}, você` : `${vistoriador}`} está no condomínio agora e a leitura ${quando}.` +
    `${it.ultima ? ` Última leitura: ${ddmm(it.ultima)}.` : ''}${resp}\n\n` +
    `Aproveite a ida para fazer.\n_Ao fazer, mande no grupo de controle de leituras como de costume._`;
  await sendText(g.jid, msg);
  for (const k of Object.keys(mapa)) if (!k.endsWith(`|${hoje}`)) delete mapa[k];
  mapa[chave] = new Date().toISOString();
  await setSetting('alerta_leitura_enviados', JSON.stringify(mapa));
  console.log(`[leituras] alerta na vistoria: ${titulo(it.nome)} → ${g.nome || g.name}`);
  return g.nome || g.name;
}
