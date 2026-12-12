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
  // toda resposta no grupo termina colocando-se à disposição (pedido do Luiz)
  const fecho = /(à|a) disposi[çc][ãa]o/i.test(corpo) ? '' : '\n\nPermaneço à disposição.';
  return `${corpo}${fecho}\n\nAtt\n\n${await assinatura()}\n*Alpha Administradora*`;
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

// ---------- retorno de cortesia ----------
// O morador respondeu à IA ("já resolveu, o portão abriu", "obrigada", "ok, vou testar"): a análise normal diz que não precisa
// de atenção, mas quem atende bem não deixa a pessoa falando sozinha. Nos grupos com resposta direta, a IA agradece o retorno
// e fecha o assunto com educação, no jeito do funcionário de referência (Leandro), e avisa a equipe do que mudou.
const INSTR_CORTESIA = `Você é o assistente virtual da Alpha Administradora num grupo de WhatsApp de condomínio. Você respondeu a um morador há pouco
e ele(a) acabou de escrever de volta. Decida se cabe uma resposta curta de cortesia e escreva-a.
RESPONDA (responder: true) quando a pessoa: avisar que o problema se resolveu; agradecer; dar a informação que você pediu; confirmar um teste;
disser que vai fazer o que você orientou. Quem atende bem sempre dá retorno a quem deu retorno.
NÃO RESPONDA (responder: false) quando: for só um emoji/figurinha depois de você já ter se despedido; a mensagem for para outro morador;
a pessoa trouxer um PROBLEMA NOVO, reclamação ou pergunta que precise de análise (aí "novo_assunto": true, e outra rotina cuida).
COMO ESCREVER: MUITO educado, caloroso e breve (agradeça, use "por gentileza", "agradeço", e termine colocando-se à disposição), como o funcionário de referência nos EXEMPLOS (copie o jeito, não o conteúdo).
Formato: "<Bom dia|Boa tarde|Boa noite conforme o HORÁRIO> <primeiro nome>," / linha em branco / corpo em 1 a 3 frases curtas.
Se a pessoa avisou que resolveu: agradeça por avisar, diga que fica registrado (e que o chamado será atualizado, se você tinha dito que encaminharia)
e coloque-se à disposição. Se deu a informação pedida: agradeça e diga o próximo passo SEM prometer prazo, visita nem valor.
Sem emojis, sem assinatura (o sistema acrescenta). Nunca invente fato.
Responda SOMENTE JSON: {"responder": true|false, "texto": "...", "resolvido": true|false, "novo_assunto": true|false,
"para_equipe": "o que a equipe precisa saber ou fazer por causa desse retorno, em uma frase (ex.: 'morador avisou que o portão voltou: cancelar o chamado'); vazio se nada"}`;

export async function retornoCortesia(chat, novas, historico) {
  if (!(await diretoLigado(chat))) return { enviado: false };
  const NOME = 'Assistente virtual (IA)';
  const tsNova = new Date(novas[0].ts).getTime();
  const minhas = historico.filter((m) => m.author_name === NOME && tsNova - new Date(m.ts).getTime() < 6 * 3600 * 1000);
  if (!minhas.length) return { enviado: false };
  const ultimaMinha = minhas[minhas.length - 1];
  const citou = novas.some((m) => m.quoted_id && minhas.some((x) => x.id === m.quoted_id));
  // sem citar: só se for logo depois da minha resposta (conversa em andamento) e ninguém da equipe tiver entrado no meio
  const depois = historico.filter((m) => new Date(m.ts) > new Date(ultimaMinha.ts));
  if (!citou && (tsNova - new Date(ultimaMinha.ts).getTime() > 45 * 60000 || depois.some((m) => m.from_me && m.author_name !== NOME))) return { enviado: false };
  const texto = novas.map((m) => m.text).join('\n');
  if (SENSIVEL.test(texto)) return { enviado: false };
  // não entra em pingue-pongue de agradecimentos
  const chave = `direto_cortesia_${chat.jid}`;
  const ult = await getSetting(chave);
  if (ult && Date.now() - new Date(ult).getTime() < 10 * 60000 && texto.trim().length < 25) return { enviado: false };

  const { gerarJSON } = await import('./gemini.js');
  const ref = await getSetting('tom_referencia', 'Leandro');
  const ex = (await pool.query(
    `SELECT m.text FROM messages m JOIN chats ch ON ch.jid = m.chat_jid
     WHERE ch.kind = 'moradores' AND m.author_name ILIKE $1 AND LENGTH(m.text) BETWEEN 40 AND 500 AND m.text NOT LIKE '[%'
     ORDER BY m.ts DESC LIMIT 10`, [`${ref}%`]).catch(() => ({ rows: [] }))).rows.map((x) => `• ${x.text.replace(/\s+/g, ' ').slice(0, 400)}`);
  const hora = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const l = (m) => `[${hora(m.ts)}] ${m.author_name === NOME ? 'VOCÊ (assistente)' : m.from_me ? `EQUIPE ALPHA (${m.author_name || ''})` : m.author_name || 'Morador'}: ${String(m.text).slice(0, 600)}`;
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', hour: '2-digit', minute: '2-digit' });
  const r = await gerarJSON(INSTR_CORTESIA,
    `HORÁRIO: ${agora}\nCONDOMÍNIO: ${chat.condo_name || ''}\n\nCONVERSA RECENTE:\n${historico.slice(-12).map(l).join('\n')}\n\n` +
    `MENSAGEM QUE ACABOU DE CHEGAR${citou ? ' (respondendo à sua mensagem)' : ''}:\n${novas.map(l).join('\n')}\n\n` +
    `EXEMPLOS DO FUNCIONÁRIO DE REFERÊNCIA (${ref}):\n${ex.join('\n') || '(sem exemplos guardados: seja cordial e simples)'}`,
    { tarefa: 'Resposta direta (retorno ao morador)' });
  if (r?.novo_assunto || !r?.responder || String(r.texto || '').trim().length < 10) return { enviado: false, novo: !!r?.novo_assunto };
  if (SENSIVEL.test(r.texto)) return { enviado: false };
  const msg = await formatarDireto(r.texto);
  const env = await sendText(chat.jid, msg);
  const id = env?.key?.id;
  if (!id) return { enviado: false };
  await saveMessage({ id, chatJid: chat.jid, ts: new Date(), authorJid: null, authorName: NOME, fromMe: true, kind: chat.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(
    `🤖✅ *Dei retorno no grupo — ${chat.condo_name || chat.condo_key}*\n\n👤 *${novas[0].author_name || 'Morador'}:*\n${truncate(texto, 400)}\n\n💬 *Minha resposta:*\n${truncate(msg, 900)}` +
    (r.para_equipe ? `\n\n🛠️ *Para a equipe:* ${String(r.para_equipe).trim()}` : ''));
  return { enviado: true };
}
