// RESPOSTA DIRETA NO GRUPO (teste pedido pelo Luiz em 12/12/2026): nos condomínios que ele ligar com "!direto ligar Nome",
// a IA envia a resposta no próprio grupo de MORADORES, em vez de só sugerir no grupo de sugestões.
// Desligado por padrão. Em todos os outros condomínios nada muda: ela só lê e sugere.
// Travas: só envia quando a segunda leitura (resolver) disser que é seguro; assunto sensível fica só como sugestão;
// não responde se alguém da equipe já respondeu; limite por hora; tudo o que ela envia (ou segura) aparece no grupo 🤖.
import { getSetting, setSetting, saveMessage, recentMessages, pool } from './db.js';
import { sendText } from './evolution.js';
import { getList, sendToSuggestionGroup, truncate } from './util.js';
import { normalize } from './groups.js';

const MAX_HORA = () => Number(process.env.DIRETO_MAX_HORA || 6);
// assuntos em que a IA nunca responde sozinha, mesmo com o condomínio ligado
export const SENSIVEL = /(inadimpl|d[eé]bito|d[ií]vida|devendo|protesto|negativ|advogad|jur[ií]dic|processo|justi[cç]a|procon|pol[ií]cia|boletim de ocorr|amea[cç]|agress|ass[eé]dio|furto|roubo|assalt|invas[aã]o|acidente|ferid|morte|faleceu|inc[eê]ndio|trocar de administradora|destitui|multa|advert[eê]ncia|notifica[cç][aã]o|indeniza|preju[ií]zo|ressarc)/i;

// promessa que a IA não pode fazer sozinha (agendar, técnico vai, visita na unidade, diagnóstico): segura como sugestão
export const PROMESSA = /(\b(vou|irei|vamos|iremos)\s+(agendar|marcar|enviar (um|o) t[eé]cnico)|agendar a (verifica[cç][aã]o|visita)|agendaremos|defini[cç][aã]o sobre a visita|o t[eé]cnico (ir[aá]|vai|estar[aá]|comparecer[aá])|vistoria espec[ií]fica|no seu aparelho|mau contato|na pr[oó]pria placa|o seu caso [eé] o [uú]nico|\b(estou|estamos)\s+(em contato|cobrando|tratando com|acompanhando junto)|verificando[^.\n]{0,60}(concession[aá]ria|copasa|cemig|empresa|t[eé]cnic)|em contato (direto )?com (a|o|os|as)?\s*(equipe t[eé]cnica|concession[aá]ria|empresa|t[eé]cnicos?|copasa|cemig)|cobrando (prioridade|urg[eê]ncia|a empresa|o t[eé]cnico)|\bj[aá] (acionei|acionamos|contatei|contatamos|solicitei|solicitamos|abri|abrimos) )/i;

export async function condosDiretos() { return getList('resposta_direta'); }
export async function diretoLigado(chat) {
  if (!chat?.condo_key || chat.kind !== 'moradores') return false;
  if ((await getSetting('resposta_direta_pausa')) === 'sim') return false;
  return (await condosDiretos()).includes(chat.condo_key);
}

async function assinatura() {
  return (await getSetting('direto_assinatura', 'Ana')) || 'Ana';
}
// Conversa em andamento: a IA já escreveu neste grupo há menos de 1 hora. Aí não se repete "Tudo bem?" nem a saudação do horário
// (ficava chato: duas mensagens seguidas começando "Boa tarde Fulano, Tudo bem?"). Garantido aqui no código, não só na instrução.
export async function conversaEmAndamento(jid, minutos = 60) {
  const r = await pool.query(`SELECT 1 FROM messages WHERE chat_jid = $1 AND author_name = 'Assistente virtual (IA)' AND ts > now() - ($2 || ' minutes')::interval LIMIT 1`, [jid, String(minutos)]);
  return r.rows.length > 0;
}
export async function formatarDireto(texto, { continuacao = false } = {}) {
  let linhas = String(texto || '').replace(/\r/g, '').split(/\n+/).map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(att|atenciosamente|abs|abraços?)[.,!]*$/i.test(l) && !/alpha (administradora|condom[ií]nios)/i.test(l));
  if (continuacao) {
    linhas = linhas.filter((l) => !/^tudo bem\s*\?$/i.test(l));
    if (linhas.length > 1) {
      const m = linhas[0].match(/^(bom dia|boa tarde|boa noite)[,!.]?\s*(.*)$/i);
      if (m) {
        const resto = m[2].replace(/[,.!\s]+$/, '');
        if (!resto || /^(prezad|pessoal|a todos|moradores)/i.test(resto)) linhas.shift();   // "Boa tarde," sozinho: sai
        else linhas[0] = `${resto},`;                                                          // "Boa tarde Felipe," → "Felipe,"
      }
    }
  }
  const corpo = linhas.join('\n\n');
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
  if (PROMESSA.test(a.sugestao)) return segura('a resposta prometia algo ou afirmava uma providência que eu não tomei (contato com empresa/concessionária, agendamento, diagnóstico): revisar antes de enviar');
  if (a.consulta?.ok) return segura('a resposta usa dados consultados no sistema (contas, convenção ou atas): sempre passa por revisão antes de ir ao grupo');
  // posicionamento: nada de retorno vago, e o dia prometido tem de ser o do sistema (ou o de um compromisso já aberto)
  const POS = await import('./posicao.js');
  let comp = null, jaAbertos = [];
  if (await POS.ligado()) {
    if (POS.VAGO.test(a.sugestao)) return segura('a resposta era um retorno vago ("estamos verificando", "sigo acompanhando"), sem dizer quem cuida e quando');
    const hoje = POS.diaBR();
    jaAbertos = await POS.abertos(chat.condo_key).catch(() => []);
    comp = POS.conferir(a.compromisso, a.sugestao, { hoje, dias: [POS.proximoDiaUtil(hoje), ...jaAbertos.map((c) => c.para)] });
    if (comp && !comp.diaOk) return segura(`a resposta prometia "${comp.dia}", que não é o dia padrão do compromisso (${POS.textoDia(POS.proximoDiaUtil(hoje), hoje)}): confira o dia antes de enviar`);
  }
  if (a.categoria === 'financeiro' && /(unidade|apto|apartamento|meu boleto|minha taxa|valor)/i.test(texto)) return segura('assunto financeiro de uma unidade: responder no privado');
  // alguém da equipe respondeu enquanto a IA pensava?
  const ultimaTs = new Date(novas[novas.length - 1].ts).getTime();
  const rec = await recentMessages(chat.jid, 15);
  if (rec.some((m) => m.from_me && new Date(m.ts).getTime() > ultimaTs)) return segura('a equipe já respondeu');
  // limite por hora neste grupo
  const n = (await pool.query(`SELECT COUNT(*)::int n FROM messages WHERE chat_jid = $1 AND author_name = $2 AND ts > now() - interval '1 hour'`, [chat.jid, 'Assistente virtual (IA)'])).rows[0].n;
  if (n >= MAX_HORA()) return segura(`limite de ${MAX_HORA()} respostas por hora neste grupo`);

  const msg = await formatarDireto(a.sugestao, { continuacao: await conversaEmAndamento(chat.jid) });
  const r = await sendText(chat.jid, msg);
  const id = r?.key?.id;
  if (!id) return segura('o envio falhou no WhatsApp');
  // guarda a própria resposta no histórico (o webhook ignora o que a IA envia)
  await saveMessage({ id, chatJid: chat.jid, ts: new Date(), authorJid: null, authorName: 'Assistente virtual (IA)', fromMe: true, kind: chat.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
  const pede = msg.replace(/tudo bem\?/gi, '');
  if (!comp && pede.includes('?') && !/confirmad[oa]|equipe respons[aá]vel j[aá] foi avisada|avisei a equipe/i.test(pede)) await agendarInsistencia(chat, id).catch(() => {});
  else await cancelarInsistencia(chat.jid).catch(() => {});
  const autor = novas[0].author_name || 'Morador';
  // o que eu prometi vira tarefa para o responsável (só se for promessa nova: repetir o combinado não abre outra)
  const reg = await registrarCompromisso(chat, comp, jaAbertos, { autor, texto, resumo: a.resumo, jid: novas[0].author_jid });
  await sendToSuggestionGroup(
    `🤖✅ *Respondi direto no grupo — ${chat.condo_name || chat.condo_key}*\n\n👤 *${autor}:*\n${truncate(texto, 500)}\n\n💬 *Minha resposta:*\n${truncate(msg, 1500)}` +
    (reg?.linha ? `\n\n${reg.linha}` : '') +
    (a.acao_interna ? `\n\n🛠️ *Para resolver:* ${a.acao_interna}` : '') + (a.nota_interna ? `\n\n🔎 _${a.nota_interna}_` : '') +
    `\n\n_Parar tudo: !direto parar_`);
  return { enviado: true, compromisso: reg?.novo ? reg.c : null };
}

// Compromisso dito no grupo → tarefa para a equipe. Promessa não declarada que só repete o que já está combinado não abre outra.
async function registrarCompromisso(chat, comp, jaAbertos, { autor, texto, resumo, jid }) {
  if (!comp) return null;
  try {
    const POS = await import('./posicao.js');
    if (!comp.declarado && jaAbertos.some((c) => c.tipo === comp.tipo)) return null;
    const fone = /@s\.whatsapp\.net$/.test(String(jid || '')) ? `+${String(jid).split('@')[0].split(':')[0].replace(/\D/g, '')}` : '';
    const c = await POS.registrar(chat, { tipo: comp.tipo, o_que: comp.o_que || truncate(String(resumo || texto).replace(/\s+/g, ' '), 120) }, { morador: autor, texto, fone });
    if (c.repetido) return { c, novo: false };
    const hoje = POS.diaBR();
    return { c, novo: true, linha: `📌 *Compromisso assumido:* ${POS.descreve(c, hoje)}${c.somado ? ' (somado à ida já combinada)' : ''}. Mandei a tarefa para a equipe; se o dia mudar, é só responderem a ela que eu aviso os moradores.` };
  } catch (e) { console.error('[posição] registro', e.message); return null; }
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
const INSTR_CORTESIA = `Você é a assistente virtual da Alpha Administradora num grupo de WhatsApp de condomínio. Você respondeu a um morador há pouco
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
SEGUNDO RELATO: se a pessoa confirma que TAMBÉM está com o problema que outro morador relatou (quem perguntou "alguém mais está com problema?" já é o
1º relato), o problema está CONFIRMADO e é do condomínio: agradeça, diga que com os relatos de <nomes> está confirmado e que a equipe responsável
já foi avisada para acionar a manutenção; "para_equipe": "ACIONAR a manutenção de <equipamento>: confirmado por <nomes>". Nunca diga que o caso é o único.
Não dê diagnóstico técnico e não prometa agendamento, técnico ou visita: afirme só "registrei a ocorrência e avisei a equipe responsável".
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
  const { textoPersona } = await import('./persona.js');
  const POS = await import('./posicao.js');
  const bloco = await POS.blocoCompromisso(chat, { direto: true }).catch(() => '');
  const r = await gerarJSON((bloco ? POS.ajustarInstrucao(INSTR_CORTESIA, { campo: true }) : INSTR_CORTESIA) + (await textoPersona({ direto: true })),
    `HORÁRIO: ${agora}\nCONDOMÍNIO: ${chat.condo_name || ''}${bloco ? `\n${bloco}` : ''}\n\nCONVERSA RECENTE:\n${historico.slice(-12).map(l).join('\n')}\n\n` +
    `MENSAGEM QUE ACABOU DE CHEGAR${citou ? ' (respondendo à sua mensagem)' : ''}:\n${novas.map(l).join('\n')}\n\n` +
    `EXEMPLOS DO FUNCIONÁRIO DE REFERÊNCIA (${ref}):\n${ex.join('\n') || '(sem exemplos guardados: seja cordial e simples)'}`,
    { tarefa: 'Resposta direta (retorno ao morador)' });
  if (r?.novo_assunto || !r?.responder || String(r.texto || '').trim().length < 10) return { enviado: false, novo: !!r?.novo_assunto };
  if (SENSIVEL.test(r.texto) || PROMESSA.test(r.texto)) {
    await sendToSuggestionGroup(`⏸️ *${chat.condo_name || chat.condo_key}:* ${novas[0].author_name || 'morador'} respondeu ("${truncate(texto, 200)}") e eu não respondi sozinha porque meu texto prometia algo ou tocava em assunto sensível. Sugestão para revisar:\n\n${truncate(String(r.texto), 900)}`).catch(() => {});
    return { enviado: false };
  }
  let comp = null, jaAbertos = [];
  if (bloco) {
    const hoje = POS.diaBR();
    jaAbertos = await POS.abertos(chat.condo_key).catch(() => []);
    comp = POS.conferir(r.compromisso, r.texto, { hoje, dias: [POS.proximoDiaUtil(hoje), ...jaAbertos.map((c) => c.para)] });
    if (POS.VAGO.test(r.texto) || (comp && !comp.diaOk)) {
      await sendToSuggestionGroup(`⏸️ *${chat.condo_name || chat.condo_key}:* ${novas[0].author_name || 'morador'} respondeu ("${truncate(texto, 200)}") e eu não respondi sozinha porque meu texto ${comp && !comp.diaOk ? `prometia um dia fora do padrão ("${comp.dia}")` : 'era um retorno vago, sem dizer quem cuida e quando'}. Sugestão para revisar:\n\n${truncate(String(r.texto), 900)}`).catch(() => {});
      return { enviado: false };
    }
  }
  const msg = await formatarDireto(r.texto, { continuacao: true });
  const env = await sendText(chat.jid, msg);
  const id = env?.key?.id;
  if (!id) return { enviado: false };
  await saveMessage({ id, chatJid: chat.jid, ts: new Date(), authorJid: null, authorName: NOME, fromMe: true, kind: chat.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
  const reg = await registrarCompromisso(chat, comp, jaAbertos, { autor: novas[0].author_name || 'Morador', texto, resumo: r.para_equipe || r.compromisso?.o_que, jid: novas[0].author_jid });
  // com compromisso novo a tarefa já foi para a equipe: não repete o mesmo aviso como chamado
  if (!reg?.novo && /acionar|verificar/i.test(String(r.para_equipe || ''))) await avisarChamado(chat, { resumo: r.para_equipe, acao: '', texto }).catch(() => {});
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(
    `🤖✅ *Dei retorno no grupo — ${chat.condo_name || chat.condo_key}*\n\n👤 *${novas[0].author_name || 'Morador'}:*\n${truncate(texto, 400)}\n\n💬 *Minha resposta:*\n${truncate(msg, 900)}` +
    (reg?.linha ? `\n\n${reg.linha}` : '') +
    (r.para_equipe ? `\n\n🛠️ *Para a equipe:* ${String(r.para_equipe).trim()}` : ''));
  return { enviado: true };
}


// ---------- insistência quando ninguém responde ----------
// A IA perguntou ou pediu um teste e o grupo ficou em silêncio: depois de um tempo (padrão 15 min; !direto insistir N) ela pergunta
// UMA vez ao grupo todo se alguém pode testar/confirmar. Se continuar em silêncio pelo mesmo tempo, avisa a equipe no grupo 🤖 e para.
const NOME_IA = 'Assistente virtual (IA)';
async function filaInsistencia() { try { return JSON.parse(await getSetting('direto_insistencias', '[]')) || []; } catch { return []; } }
export async function agendarInsistencia(chat, msgId, fase = 1) {
  const f = (await filaInsistencia()).filter((x) => x.jid !== chat.jid);
  f.push({ jid: chat.jid, condo_key: chat.condo_key, condo_name: chat.condo_name, kind: chat.kind, msgId, ts: new Date().toISOString(), fase });
  await setSetting('direto_insistencias', JSON.stringify(f.slice(-50)));
}

export async function cancelarInsistencia(jid) {
  const f = await filaInsistencia();
  if (f.some((x) => x.jid === jid)) await setSetting('direto_insistencias', JSON.stringify(f.filter((x) => x.jid !== jid)));
}

const INSTR_INSISTIR = `Você é a assistente virtual da Alpha Administradora num grupo de WhatsApp de condomínio. Você fez uma pergunta ou pediu um teste
a um morador e NINGUÉM respondeu. Escreva UMA mensagem curta, muito educada, agora dirigida a TODOS os moradores, perguntando se alguém pode
fazer o teste ou confirmar a situação, para a administradora saber se precisa acionar a manutenção.
Formato: "Prezados moradores," / linha em branco / "<Bom dia|Boa tarde|Boa noite conforme o HORÁRIO>" / linha em branco / corpo em 2 ou 3 frases.
Diga exatamente o que testar e inclua a dica prática do caso (portão: tentar com outro controle ou tag, pois pode ser bateria fraca do controle;
interfone: se mais alguém está com problema e pedir para revisar o encaixe do aparelho; elevador: se está parado e em qual andar; água/luz: se é só em uma unidade ou no prédio). Explique em meia frase por que pede ("para confirmarmos
antes de acionar a manutenção"). Não prometa prazo nem visita. Sem emojis, sem assinatura (o sistema acrescenta).
Trate SOMENTE do assunto da SUA ÚLTIMA mensagem (a pergunta que ficou sem resposta). Não misture assuntos antigos da conversa.
Se a conversa mostrar que a pergunta JÁ foi respondida ou que o problema já foi confirmado por mais de uma pessoa ou resolvido, NÃO insista: devolva "texto" vazio.
Responda SOMENTE JSON: {"texto": "...", "assunto": "o assunto em 3 ou 4 palavras"}`;

export async function rodarInsistencias() {
  const fila = await filaInsistencia();
  if (!fila.length) return;
  const espera = (Number(await getSetting('direto_insistir_min', '15')) || 15) * 60000;
  if (espera <= 0) return;
  const resto = [];
  for (const it of fila) {
    const idade = Date.now() - new Date(it.ts).getTime();
    if (idade < espera) { resto.push(it); continue; }
    if (idade > 6 * 3600 * 1000) continue; // velho demais (sistema ficou fora do ar): descarta
    try {
      const chat = { jid: it.jid, condo_key: it.condo_key, condo_name: it.condo_name, kind: it.kind };
      if (!(await diretoLigado(chat))) continue;
      const depois = (await pool.query(`SELECT 1 FROM messages WHERE chat_jid = $1 AND ts > $2 AND COALESCE(author_name,'') <> $3 LIMIT 1`, [it.jid, it.ts, NOME_IA])).rows;
      if (depois.length) continue; // alguém respondeu: assunto segue pelo caminho normal
      const h = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false }));
      if (h < 7 || h >= 22) { resto.push(it); continue; } // de madrugada não insiste; tenta de manhã
      if (it.fase >= 2) {
        await avisarChamado(chat, { resumo: 'Perguntei no grupo duas vezes e ninguém respondeu sobre o problema relatado.', acao: 'Verificar com o zelador/portaria ou no local.', texto: (await recentMessages(it.jid, 6)).map((m) => m.text).join(' ') }).catch(() => {});
        await sendToSuggestionGroup(`🔔 *${it.condo_name || it.condo_key}:* perguntei no grupo duas vezes e ninguém respondeu. Vale alguém da equipe verificar (ligar para o zelador/portaria ou passar no local).`);
        continue;
      }
      const { gerarJSON } = await import('./gemini.js');
      const hist = (await recentMessages(it.jid, 12)).filter((m) => Date.now() - new Date(m.ts).getTime() < 3 * 3600 * 1000);
      const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', hour: '2-digit', minute: '2-digit' });
      const { textoPersona } = await import('./persona.js');
      const r = await gerarJSON(INSTR_INSISTIR + (await textoPersona({ direto: true })),
        `HORÁRIO: ${agora}\nCONDOMÍNIO: ${it.condo_name || ''}\nMINUTOS SEM RESPOSTA: ${Math.round(idade / 60000)}\n\nCONVERSA:\n` +
        hist.map((m) => `${m.author_name === NOME_IA ? 'VOCÊ (assistente)' : m.author_name || 'Morador'}: ${String(m.text).slice(0, 600)}`).join('\n'),
        { tarefa: 'Resposta direta (retorno ao morador)' });
      if (!r?.texto || String(r.texto).length < 20 || SENSIVEL.test(r.texto)) continue;
      const msg = await formatarDireto(r.texto);
      const env = await sendText(it.jid, msg);
      const id = env?.key?.id;
      if (!id) continue;
      await saveMessage({ id, chatJid: it.jid, ts: new Date(), authorJid: null, authorName: NOME_IA, fromMe: true, kind: it.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
      resto.push({ ...it, msgId: id, ts: new Date().toISOString(), fase: 2 });
      await sendToSuggestionGroup(`🤖🔁 *Ninguém respondeu em ${Math.round(idade / 60000)} min — perguntei ao grupo todo (${it.condo_name || it.condo_key})*\n\n💬 ${truncate(msg, 900)}`);
    } catch (e) { console.error('[direto] insistência', e.message); }
  }
  await setSetting('direto_insistencias', JSON.stringify(resto));
}


// ---------- chamado para a equipe verificar (grupo "Falando com a Cheru") ----------
// Nos condomínios com resposta direta, quando há algo que a equipe precisa verificar ou acionar, a IA avisa o grupo da equipe.
// Grupo configurável: !direto chamados = Nome do grupo. Não repete o mesmo assunto do mesmo condomínio em menos de 3 horas.
export async function grupoChamados() {
  const nome = await getSetting('direto_grupo_chamados', 'Falando com a Cheru');
  const alvo = normalize(nome);
  const chats = (await pool.query(`SELECT jid, name FROM chats WHERE jid LIKE '%@g.us'`)).rows;
  return chats.find((c) => normalize(c.name || '') === alvo) || chats.find((c) => normalize(c.name || '').includes(alvo)) || null;
}
const ASSUNTO = [['portão', /port[aã]o|garagem|controle/i], ['interfone', /interfone/i], ['elevador', /elevador/i], ['água', /[aá]gua|vazamento|infiltra/i],
  ['energia', /luz|energia|disjuntor/i], ['gás', /g[aá]s\b/i]];
export async function avisarChamado(chat, { resumo, acao, texto }) {
  if (!(await diretoLigado(chat))) return false;
  const base = `${resumo || ''} ${acao || ''} ${texto || ''}`;
  const assunto = (ASSUNTO.find(([, re]) => re.test(base)) || ['geral'])[0];
  let mapa = {};
  try { mapa = JSON.parse(await getSetting('direto_chamados_enviados', '{}')) || {}; } catch {}
  const chave = `${chat.condo_key}|${assunto}`;
  if (mapa[chave] && Date.now() - new Date(mapa[chave]).getTime() < 3 * 3600 * 1000) return false;
  const msg = `🔧 *Chamado para verificar — ${chat.condo_name || chat.condo_key}*\n\n` +
    `📌 ${String(resumo || '').trim() || truncate(texto || '', 300)}` +
    (acao ? `\n\n🛠️ *O que fazer:* ${String(acao).trim()}` : '') +
    `\n\n_Aviso automático da assistente virtual (grupo do condomínio)._`;
  const g = await grupoChamados();
  if (g) await sendText(g.jid, msg);
  else await sendToSuggestionGroup(`${msg}\n\n⚠️ Não achei o grupo de chamados ("${await getSetting('direto_grupo_chamados', 'Falando com a Cheru')}"). Estou nele? Para trocar: !direto chamados = Nome do grupo`);
  for (const k of Object.keys(mapa)) if (Date.now() - new Date(mapa[k]).getTime() > 24 * 3600 * 1000) delete mapa[k];
  mapa[chave] = new Date().toISOString();
  await setSetting('direto_chamados_enviados', JSON.stringify(mapa));
  if (!(await (await import('./posicao.js')).ligado())) await iniciarAcompanhamento(chat, assunto, resumo).catch(() => {}); // posicionamento: nada de "sigo acompanhando"
  return !!g;
}


// ---------- acompanhamento: dar retorno mesmo sem novidade ----------
// Pedido do Luiz (14/12/2026): morador fica carente de retorno. Enquanto um problema confirmado (chamado avisado à equipe) segue
// sem atualização, a IA volta ao grupo de tempos em tempos (padrão 60 min; !direto acompanhar N) para dizer, com verdade, que segue
// acompanhando e que ainda não há novidade. Para quando: a equipe escreve no grupo, alguém avisa que resolveu, ou depois de 3 retornos
// (aí avisa a equipe). Não escreve entre 22h e 7h.
async function filaAcomp() { try { return JSON.parse(await getSetting('direto_acompanhamentos', '[]')) || []; } catch { return []; } }
export async function iniciarAcompanhamento(chat, assunto, resumo) {
  const f = (await filaAcomp()).filter((x) => !(x.jid === chat.jid && x.assunto === assunto));
  const agora = new Date().toISOString();
  f.push({ jid: chat.jid, condo_key: chat.condo_key, condo_name: chat.condo_name, kind: chat.kind, assunto, resumo: String(resumo || '').slice(0, 300), aberto: agora, ultimo: agora, n: 0 });
  await setSetting('direto_acompanhamentos', JSON.stringify(f.slice(-40)));
}

const INSTR_ACOMPANHAR = `Você é a assistente virtual da Alpha Administradora num grupo de WhatsApp de condomínio. Há um problema confirmado no condomínio,
a equipe da Alpha foi avisada e AINDA NÃO HÁ ATUALIZAÇÃO. Os moradores estão esperando e precisam de retorno, mesmo que seja para dizer que ainda não
há novidade. Leia a conversa desde a abertura e decida:
- "resolvido": true se algum morador ou alguém da equipe já disse que voltou/normalizou/foi resolvido (aí não escreva nada);
- senão, escreva UMA mensagem curta para todos, começando por "Pessoal," ou "Prezados moradores,", dizendo com simplicidade que você segue acompanhando
  de perto, que ainda não tivemos atualização sobre <o problema>, e que avisa por aqui assim que houver novidade. Se alguém cobrou ou reclamou da
  demora, reconheça o incômodo concreto em meia frase (sem exagero). Varie a redação em relação às suas mensagens anteriores na conversa: não repita
  a mesma frase. No máximo 3 frases.
Só diga a verdade: você acompanha o grupo e a equipe foi avisada. NÃO diga que falou com concessionária, técnico ou empresa, NÃO dê prazo, causa nem previsão
que não esteja escrita na conversa por alguém da equipe. Sem "Tudo bem?", sem emojis, sem assinatura (o sistema acrescenta).
Responda SOMENTE JSON: {"resolvido": true|false, "texto": "..."}`;

export async function rodarAcompanhamentos() {
  if (await (await import('./posicao.js')).ligado()) return; // posicionamento (29/12/2026): a IA não volta ao grupo sem fato novo
  const fila = await filaAcomp();
  if (!fila.length) return;
  const min = Number(await getSetting('direto_acompanhar_min', '60'));
  if (!(min > 0)) return;
  const resto = [];
  for (const it of fila) {
    try {
      const chat = { jid: it.jid, condo_key: it.condo_key, condo_name: it.condo_name, kind: it.kind };
      if (Date.now() - new Date(it.aberto).getTime() > 12 * 3600 * 1000) continue;       // passou de 12 h: encerra
      if (!(await diretoLigado(chat))) continue;
      const desde = (await pool.query(`SELECT ts, text, author_name, from_me FROM messages WHERE chat_jid = $1 AND ts > $2 ORDER BY ts`, [it.jid, it.aberto])).rows;
      if (desde.some((m) => m.from_me && m.author_name !== NOME_IA)) continue;              // a equipe entrou no grupo: ela conduz
      // se a própria IA escreveu há pouco (respondeu a uma cobrança, por exemplo), conta o tempo a partir daí
      const minhas = desde.filter((m) => m.author_name === NOME_IA);
      const ref = Math.max(new Date(it.ultimo).getTime(), minhas.length ? new Date(minhas[minhas.length - 1].ts).getTime() : 0);
      if (Date.now() - ref < min * 60000) { resto.push(it); continue; }
      const h = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false }));
      if (h < 7 || h >= 22) { resto.push(it); continue; }
      if (it.n >= 3) {
        await sendToSuggestionGroup(`🔔 *${it.condo_name || it.condo_key}:* já dei 3 retornos no grupo sobre "${it.assunto}" e continuo sem atualização da equipe. Os moradores seguem aguardando.`);
        continue;
      }
      const { gerarJSON } = await import('./gemini.js');
      const { textoPersona } = await import('./persona.js');
      const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', hour: '2-digit', minute: '2-digit' });
      const r = await gerarJSON(INSTR_ACOMPANHAR + (await textoPersona({ direto: true })),
        `HORÁRIO: ${agora}\nCONDOMÍNIO: ${it.condo_name || ''}\nPROBLEMA: ${it.assunto} — ${it.resumo}\nABERTO HÁ: ${Math.round((Date.now() - new Date(it.aberto).getTime()) / 60000)} minutos\n\nCONVERSA DESDE A ABERTURA:\n` +
        (desde.slice(-25).map((m) => `${m.author_name === NOME_IA ? 'VOCÊ (assistente)' : m.author_name || 'Morador'}: ${String(m.text).slice(0, 500)}`).join('\n') || '(ninguém escreveu)'),
        { tarefa: 'Resposta direta (retorno ao morador)' });
      if (r?.resolvido) continue;
      if (!r?.texto || String(r.texto).length < 20 || SENSIVEL.test(r.texto) || PROMESSA.test(r.texto)) { resto.push({ ...it, ultimo: new Date().toISOString() }); continue; }
      const msg = await formatarDireto(r.texto, { continuacao: true });
      const env = await sendText(it.jid, msg);
      const id = env?.key?.id;
      if (!id) { resto.push(it); continue; }
      await saveMessage({ id, chatJid: it.jid, ts: new Date(), authorJid: null, authorName: NOME_IA, fromMe: true, kind: it.kind, text: msg, quotedId: null, quotedText: null }).catch(() => {});
      resto.push({ ...it, ultimo: new Date().toISOString(), n: it.n + 1 });
      await sendToSuggestionGroup(`🤖🕐 *Retorno sem novidade (${it.n + 1}/3) — ${it.condo_name || it.condo_key}*\nAssunto: ${it.assunto}\n\n💬 ${truncate(msg, 700)}\n\n_Quando houver atualização, escrevam no grupo do condomínio que eu paro de repetir._`);
    } catch (e) { console.error('[direto] acompanhamento', e.message); resto.push(it); }
  }
  await setSetting('direto_acompanhamentos', JSON.stringify(resto));
}
