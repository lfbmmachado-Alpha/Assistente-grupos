// RESPOSTA DIRETA NO GRUPO (teste pedido pelo Luiz em 12/12/2026): nos condomínios que ele ligar com "!direto ligar Nome",
// a IA envia a resposta no próprio grupo de MORADORES, em vez de só sugerir no grupo de sugestões.
// Desligado por padrão. Em todos os outros condomínios nada muda: ela só lê e sugere.
// Travas: só envia quando a segunda leitura (resolver) disser que é seguro; assunto sensível fica só como sugestão;
// não responde se alguém da equipe já respondeu; limite por hora; tudo o que ela envia (ou segura) aparece no grupo 🤖.
import { getSetting, setSetting, saveMessage, recentMessages, pool } from './db.js';
import { sendText } from './evolution.js';
import { getList, sendToSuggestionGroup, truncate } from './util.js';

const MAX_HORA = () => Number(process.env.DIRETO_MAX_HORA || 6);
// assuntos em que a IA nunca responde sozinha, mesmo com o condomínio ligado
export const SENSIVEL = /(inadimpl|d[eé]bito|d[ií]vida|devendo|protesto|negativ|advogad|jur[ií]dic|processo|justi[cç]a|procon|pol[ií]cia|boletim de ocorr|amea[cç]|agress|ass[eé]dio|furto|roubo|assalt|invas[aã]o|acidente|ferid|morte|faleceu|inc[eê]ndio|trocar de administradora|destitui|multa|advert[eê]ncia|notifica[cç][aã]o|indeniza|preju[ií]zo|ressarc)/i;

export async function condosDiretos() { return getList('resposta_direta'); }
export async function diretoLigado(chat) {
  if (!chat?.condo_key || chat.kind !== 'moradores') return false;
  if ((await getSetting('resposta_direta_pausa')) === 'sim') return false;
  return (await condosDiretos()).includes(chat.condo_key);
}

async function assinatura() {
  return (await getSetting('direto_assinatura', 'Assistente virtual')) || 'Assistente virtual';
}
export async function formatarDireto(texto) {
  const corpo = String(texto || '').replace(/\r/g, '').split(/\n+/).map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(att|atenciosamente|abs|abraços?)[.,!]*$/i.test(l) && !/alpha (administradora|condom[ií]nios)/i.test(l)).join('\n\n');
  return `${corpo}\n\nAtt\n\n${await assinatura()}\n*Alpha Administradora*`;
}

// Decide e, se puder, envia. Devolve { enviado: true } ou { enviado: false, motivo } (aí segue como sugestão normal).
export async function tentarRespostaDireta(chat, novas, a) {
  if (!(await diretoLigado(chat))) return { enviado: false, motivo: null };
  const segura = (motivo) => ({ enviado: false, motivo });
  if (!a?.sugestao) return segura('não havia resposta a dar');
  if (!a.envio_direto) return segura('a segunda leitura não rodou (sugestões resolutivas desligadas ou com erro)');
  if (a.envio_direto.pode !== true) return segura(a.envio_direto.motivo || 'a IA não teve segurança para responder sozinha');
  const texto = novas.map((m) => m.text).join('\n');
  if (SENSIVEL.test(texto) || SENSIVEL.test(a.sugestao)) return segura('assunto sensível (cobrança, jurídico, segurança, multa ou conflito): só com a equipe');
  if (a.categoria === 'financeiro' && /(unidade|apto|apartamento|meu boleto|minha taxa|valor)/i.test(texto)) return segura('assunto financeiro de uma unidade: responder no privado');
  // alguém da equipe respondeu enquanto a IA pensava?
  const ultimaTs = new Date(novas[novas.length - 1].ts).getTime();
  const rec = await recentMessages(chat.jid, 15);
  if (rec.some((m) => m.from_me && new Date(m.ts).getTime() > ultimaTs)) return segura('a equipe já respondeu');
  // limite por hora neste grupo
  const n = (await pool.query(`SELECT COUNT(*)::int n FROM messages WHERE chat_jid = $1 AND author_name = $2 AND ts > now() - interval '1 hour'`, [chat.jid, 'Assistente virtual (IA)'])).rows[0].n;
  if (n >= MAX_HORA()) return segura(`limite de ${MAX_HORA()} respostas por hora neste grupo`);

  const msg = await formatarDireto(a.sugestao);
  const r = await sendText(chat.jid, msg);
  const id = r?.key?.id;
  if (!id) return segura('o envio falhou no WhatsApp');
  // guarda a própria resposta no histórico (o webhook ignora o que a IA envia)
  await saveMessage({ id, chatJid: chat.jid, ts: new Date(), authorJid: null, authorName: 'Assistente virtual (IA)', fromMe: true, kind: chat.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
  const autor = novas[0].author_name || 'Morador';
  await sendToSuggestionGroup(
    `🤖✅ *Respondi direto no grupo — ${chat.condo_name || chat.condo_key}*\n\n👤 *${autor}:*\n${truncate(texto, 500)}\n\n💬 *Minha resposta:*\n${truncate(msg, 1500)}` +
    (a.acao_interna ? `\n\n🛠️ *Para resolver:* ${a.acao_interna}` : '') + (a.nota_interna ? `\n\n🔎 _${a.nota_interna}_` : '') +
    `\n\n_Parar tudo: !direto parar_`);
  return { enviado: true };
}

export async function ligarDireto(condoKey, ligar) {
  const l = (await condosDiretos()).filter((k) => k !== condoKey);
  if (ligar) l.push(condoKey);
  await setSetting('resposta_direta', JSON.stringify(l));
  return l;
}
