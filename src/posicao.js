// POSICIONAMENTO (pedido do Luiz, 29/12/2026): a resposta ao morador tem de ser a de uma pessoa resolvendo, não a de uma secretária
// eletrônica. Em vez de "estamos verificando" repetido, UMA resposta com posição: quem cuida, o que será feito e QUANDO.
// Depois disso a IA só volta ao grupo com fato novo (resultado, mudança de data, resposta a uma pergunta direta).
//  - O dia e a pessoa do compromisso vêm do sistema (responsável pelo condomínio, próximo dia útil): a IA não inventa.
//  - Nos grupos com resposta direta, cada compromisso vira tarefa no grupo do responsável e no grupo de chamados. A equipe responde à
//    tarefa (novo dia, ou o que foi feito) e a IA repassa aos moradores. Venceu sem registro de ida: cobra a equipe e avisa o gestor,
//    sem escrever nada vago aos moradores.
//  - Nos demais condomínios nada é enviado pela IA: a sugestão já vem nesse formato e o cartão mostra o que ela promete.
// Voltar ao comportamento anterior, sem deploy: !posicao desligar
import { pool, getSetting, setSetting, saveMessage } from './db.js';
import { sendText } from './evolution.js';
import { normalize } from './groups.js';
import { sendToSuggestionGroup, truncate } from './util.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const NOME_IA = 'Assistente virtual (IA)';
export const TIPOS = ['visita', 'resposta', 'urgente'];
const VIVOS = ['aberto', 'cobrado', 'visitado'];
export const ligado = async () => (await getSetting('posicionamento', 'sim')) !== 'nao';
// retorno vazio: a IA não envia isso sozinha (e o cartão de sugestão avisa quando aparece)
export const VAGO = /((sigo|seguimos|continuo|continuamos|estou|estamos) acompanhando|est(ou|amos) verificando|vou verificar e (te |lhe )?retorn|assim que (houver|tiver|tivermos) (alguma |uma |qualquer )?(novidade|atualiza[cç][aã]o|retorno|posi[cç][aã]o|previs[aã]o)|ainda n[aã]o (temos|tivemos|h[aá]|tenho) (uma |nenhuma |qualquer )?(previs[aã]o|atualiza[cç][aã]o|novidade|retorno))/i;

// ---------- datas (horário de Brasília) ----------
const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const RAIZ = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const FERIADOS = new Set(['01-01', '04-21', '05-01', '08-15', '09-07', '10-12', '11-02', '11-15', '11-20', '12-08', '12-25']); // nacionais + BH (fixos)
export const diaBR = (d = new Date()) => new Date(new Date(d).getTime() - OFFSET).toISOString().slice(0, 10);
const meioDia = (dia) => new Date(`${dia}T12:00:00Z`);
const somar = (dia, n) => new Date(meioDia(dia).getTime() + n * 86400000).toISOString().slice(0, 10);
const util = (dia) => { const w = meioDia(dia).getUTCDay(); return w !== 0 && w !== 6 && !FERIADOS.has(dia.slice(5)); };
export function proximoDiaUtil(hoje = diaBR()) {
  let d = somar(hoje, 1);
  while (!util(d)) d = somar(d, 1);
  return d;
}
const ddmm = (dia) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const semana = (dia) => SEMANA[meioDia(dia).getUTCDay()];
// "amanhã (quarta-feira)" · "hoje (terça-feira)" · "na segunda-feira (04/01)"
export function textoDia(dia, hoje = diaBR()) {
  if (dia === hoje) return `hoje (${semana(dia)})`;
  if (dia === somar(hoje, 1)) return `amanhã (${semana(dia)})`;
  const s = semana(dia);
  return `${/^(s[aá]bado|domingo)$/.test(s) ? 'no' : 'na'} ${s} (${ddmm(dia)})`;
}
// instante em Brasília (dia AAAA-MM-DD + hora) → Date
const instante = (dia, hora) => new Date(new Date(`${dia}T${String(hora).padStart(2, '0')}:00:00Z`).getTime() + OFFSET);
const horaBR = (d = new Date()) => new Date(new Date(d).getTime() - OFFSET).getUTCHours();
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// ---------- tabela ----------
let pronto = null;
function tabela() {
  if (!pronto) {
    pronto = q(`CREATE TABLE IF NOT EXISTS compromissos (
      id SERIAL PRIMARY KEY, condo_key TEXT, condo_nome TEXT, chat_jid TEXT,
      tipo TEXT NOT NULL,             -- visita | resposta | urgente
      o_que TEXT, quem TEXT, morador TEXT,
      para TEXT,                      -- dia combinado (AAAA-MM-DD)
      periodo TEXT,                   -- "de manhã", "até as 10h" (quando a equipe remarcou)
      status TEXT NOT NULL DEFAULT 'aberto', -- aberto | cobrado | visitado | cumprido | encerrado | vencido
      tarefa_ids TEXT,                -- mensagens de tarefa enviadas à equipe (JSON)
      remarcado INT DEFAULT 0, cobrado_em TIMESTAMPTZ, criado TIMESTAMPTZ DEFAULT now(), fechado_em TIMESTAMPTZ, resultado TEXT
    )`).catch((e) => { pronto = null; throw e; });
  }
  return pronto;
}

// ---------- quem é o responsável pelo condomínio ----------
export async function responsavel(chat) {
  if (!chat?.condo_key) return null;
  try { const m = JSON.parse(await getSetting('direto_responsaveis', '{}')) || {}; if (m[chat.condo_key]) return m[chat.condo_key]; } catch {}
  try {
    const { universo } = await import('./visitas.js');
    const it = (await universo()).itens.find((i) => i.condo_key === chat.condo_key);
    if (it?.vistoriador && !/^sem /i.test(it.vistoriador)) return it.vistoriador;
  } catch {}
  return null;
}
export async function definirResponsavel(condoKey, nome) {
  let m = {}; try { m = JSON.parse(await getSetting('direto_responsaveis', '{}')) || {}; } catch {}
  if (nome) m[condoKey] = nome; else delete m[condoKey];
  await setSetting('direto_responsaveis', JSON.stringify(m));
}

export async function abertos(condoKey) {
  await tabela();
  return (await q(`SELECT * FROM compromissos WHERE condo_key = $1 AND status = ANY($2) ORDER BY criado`, [condoKey, VIVOS])).rows;
}
const hm = (d) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
export const descreve = (c, hoje = diaBR()) => c.tipo === 'visita' ? `${c.quem || 'alguém da equipe'} vai ${textoDia(c.para, hoje)}${c.periodo ? `, ${c.periodo}` : ''} ver "${c.o_que}"`
  : c.tipo === 'resposta' ? `responder "${c.o_que}" ${textoDia(c.para, hoje)}${c.periodo ? `, ${c.periodo}` : ', até as 12h'}` : `urgência "${c.o_que}": plantão avisado`;

// ---------- o que a IA pode prometer (entra no material das leituras) ----------
export async function blocoCompromisso(chat, { direto = false } = {}) {
  if (!(await ligado()) || !chat?.condo_key) return '';
  const hoje = diaBR();
  const dia = proximoDiaUtil(hoje);
  const quem = await responsavel(chat);
  const lista = await abertos(chat.condo_key).catch(() => []);
  const estado = (c) => c.status === 'cobrado' ? ' (VENCEU sem registro de ida: a equipe está sendo cobrada e ainda não informou novo dia)'
    : c.status === 'visitado' ? ' (a ida ao condomínio já aconteceu; aguardando a equipe contar o resultado)' : '';
  return `
COMPROMISSO QUE VOCÊ PODE ASSUMIR NESTA RESPOSTA (padrão definido pelo Luiz; a pessoa e o dia vêm do sistema: use exatamente estes, não invente outros nem acrescente hora ou período)
- VISITA de quem é da Alpha, quando o caso precisa de alguém no condomínio: "${quem ? `${quem} vai` : 'alguém da nossa equipe vai'} ao condomínio ${textoDia(dia, hoje)}".
- RESPOSTA que depende de um dado deste condomínio que não está no material (financeiro, documento, decisão): "respondo aqui ${textoDia(dia, hoje)}, até as 12h".
- URGÊNCIA (pessoa presa, entrada ou saída bloqueada, falta geral de água, luz ou gás, vazamento grande, risco): ${direto
    ? '"avisei o plantão agora e pedi que liguem para você" — o sistema avisa o plantão junto com esta resposta.'
    : 'diga o que a pessoa faz agora e que o plantão está sendo avisado neste momento (quem enviar a mensagem avisa o plantão).'}
COMPROMISSOS JÁ ASSUMIDOS COM OS MORADORES DESTE CONDOMÍNIO E AINDA EM ABERTO:
${lista.length ? lista.map((c) => `- assumido em ${ddmm(diaBR(c.criado))} ${hm(c.criado)}, a pedido de ${c.morador || 'morador'}: ${descreve(c, hoje)}${estado(c)}`).join('\n') : '(nenhum)'}`;
}

// ---------- o texto promete o quê? ----------
// Confere pelo próprio texto, para a tarefa nunca cobrar o que não foi dito e para não deixar passar promessa que a IA não declarou.
// Frase a frase: VISITA = alguém "vai/passa/estará" + lugar ("aí", "ao condomínio") + dia; RESPOSTA = "respondo/retorno" + dia; URGENTE = "avisei o plantão".
// ("a coleta passa na segunda e na quinta" não é compromisso: não tem o lugar.)
const V = /\b(vai|vao|passa|passara|ira|irao|estara|estarao|comparecera|vem|vira)\b/;
const P = /\b(ai|ao condominio|no condominio|ao predio|no predio|ao edificio|no edificio|ao local|no local)\b/;
const R = /(?<!\b(o|um|seu|nosso|de|do|pelo|ao|no|meu|este|esse)\s)\b(respondo|retorno|respondemos|retornamos|dou retorno|darei retorno|volto a falar|volto aqui|te informo|informo aqui)\b/;
const DIA = /\b(amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/g;
const palavrasDoDia = (dia, hoje) => [RAIZ[meioDia(dia).getUTCDay()], ...(dia === somar(hoje, 1) ? ['amanha'] : []), ...(dia === hoje ? ['hoje'] : [])];
function diasDaFrase(f, verbo) {
  const todos = [...f.matchAll(DIA)].map((m) => ({ d: m[1], i: m.index }));
  const depois = todos.filter((x) => x.i > verbo);
  return (depois.length ? depois : todos).map((x) => x.d);
}
// dias: datas (AAAA-MM-DD) que a resposta pode citar como compromisso (a do sistema + as dos compromissos já abertos)
export function conferir(comp, texto, { hoje = diaBR(), dias = [proximoDiaUtil(hoje)] } = {}) {
  const frases = semAcento(texto).split(/[.!?\n]+/).map((f) => f.trim()).filter(Boolean);
  let urg = false, visita = null, resposta = null;
  for (const f of frases) {
    if (/\bplantao\b/.test(f) && /\b(avisei|acionei|chamei)\b/.test(f)) urg = true;
    const v = f.match(V), r = f.match(R);
    if (!visita && v && P.test(f)) { const d = diasDaFrase(f, v.index); if (d.length) visita = d; }
    if (!resposta && r) { const d = diasDaFrase(f, r.index); if (d.length) resposta = d; }
  }
  const dito = TIPOS.includes(comp?.tipo) ? comp.tipo : null;
  const tipo = dito === 'urgente' && urg ? 'urgente' : dito === 'visita' && visita ? 'visita' : dito === 'resposta' && resposta ? 'resposta'
    : urg ? 'urgente' : visita ? 'visita' : resposta ? 'resposta' : null;
  if (!tipo) return null; // o texto não promete nada com dia marcado, diga o que disser o campo
  const citados = tipo === 'visita' ? visita : tipo === 'resposta' ? resposta : [];
  const permitidas = new Set(dias.flatMap((d) => palavrasDoDia(d, hoje)));
  return { tipo, o_que: String(comp?.o_que || '').replace(/\s+/g, ' ').trim().slice(0, 160), declarado: dito === tipo,
    diaOk: citados.every((d) => permitidas.has(d)), dia: citados[0] || null };
}
export const fraseCompromisso = (c, { quem, dia, hoje = diaBR() }) => c.tipo === 'visita' ? `visita de ${quem || 'alguém da equipe'} ${textoDia(dia, hoje)}`
  : c.tipo === 'resposta' ? `resposta ${textoDia(dia, hoje)}, até as 12h` : 'aviso ao plantão agora, com pedido de ligação para a pessoa';

// ---------- registro + tarefa para a equipe (só nos grupos em que a própria IA respondeu) ----------
async function grupoDe(nome) {
  if (!nome) return null;
  try { const { gruposPessoas } = await import('./diario.js'); return (await gruposPessoas([nome]))[normalize(nome)]?.jid || null; } catch { return null; }
}
async function gruposDaTarefa(quem) {
  const l = [];
  const g1 = await grupoDe(quem); if (g1) l.push(g1);
  try { const { grupoChamados } = await import('./direto.js'); const g = await grupoChamados(); if (g && !l.includes(g.jid)) l.push(g.jid); } catch {}
  return l;
}
const mandar = async (jids, texto) => { const ids = []; for (const j of jids) { try { const e = await sendText(j, texto); if (e?.key?.id) ids.push(e.key.id); } catch (e) { console.error('[posição] envio', e.message); } } return ids; };
const juntarIds = (c, ids) => { let a = []; try { a = JSON.parse(c.tarefa_ids || '[]') || []; } catch {} return JSON.stringify([...a, ...ids].slice(-12)); };
const pal = (t) => [...new Set(normalize(t).split(' ').filter((w) => w.length > 4))];
const parecidos = (a, b) => { const A = pal(a), B = pal(b); if (!A.length || !B.length) return 0; const c = B.filter((w) => A.includes(w)).length; return Math.max(c / A.length, c / B.length); };

export async function registrar(chat, comp, { morador = '', texto = '', fone = '' } = {}) {
  await tabela();
  const hoje = diaBR();
  const quem = await responsavel(chat);
  const para = comp.tipo === 'urgente' ? hoje : proximoDiaUtil(hoje);
  const oQue = comp.o_que || truncate(String(texto).replace(/\s+/g, ' '), 120);
  const vivos = await abertos(chat.condo_key);
  // o mesmo assunto já combinado (o morador só voltou a falar): não abre outro
  const igual = vivos.find((c) => c.tipo === comp.tipo && parecidos(c.o_que, oQue) >= 0.5);
  if (igual) return { ...igual, repetido: true };
  // já há uma ida combinada para o mesmo dia: a mesma ida resolve os dois assuntos
  const mesmaIda = comp.tipo === 'visita' && vivos.find((c) => c.tipo === 'visita' && c.para === para && c.status === 'aberto');
  if (mesmaIda) {
    const ids = await mandar(await gruposDaTarefa(mesmaIda.quem), `➕ *${mesmaIda.condo_nome}:* na mesma ida de ${textoDia(para, hoje)}, ver também: *${oQue}* (pedido de ${morador || 'morador'}). Eu disse isso no grupo do condomínio.`);
    await q(`UPDATE compromissos SET o_que = $2, tarefa_ids = $3 WHERE id = $1`, [mesmaIda.id, `${mesmaIda.o_que}; ${oQue}`.slice(0, 300), juntarIds(mesmaIda, ids)]);
    return { ...mesmaIda, o_que: `${mesmaIda.o_que}; ${oQue}`, somado: true };
  }
  const r = (await q(`INSERT INTO compromissos (condo_key, condo_nome, chat_jid, tipo, o_que, quem, morador, para) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [chat.condo_key, chat.condo_name || chat.condo_key, chat.jid, comp.tipo, oQue, quem, morador, para])).rows[0];
  const condo = r.condo_nome;
  const pedido = `${morador || 'Morador'}: “${truncate(String(texto).replace(/\s+/g, ' '), 220)}”`;
  const msg = comp.tipo === 'urgente'
    ? `🚨 *URGENTE — ${condo}*\n${pedido}${fone ? `\nWhatsApp de quem pediu: ${fone}` : ''}\n\nEu disse no grupo que avisei o plantão e pedi que liguem para a pessoa. *Quem assume?* Responda esta mensagem.`
    : comp.tipo === 'visita'
      ? `📌 *Compromisso com os moradores — ${condo}*\n*O quê:* ${oQue}\n*Quem:* ${quem || 'a definir (não sei quem é o responsável por este condomínio)'}\n*Quando:* ${textoDia(para, hoje)}, ${ddmm(para)}\n\n${pedido}\n\n` +
        `Foi o que eu disse no grupo do condomínio. Se não der nesse dia, *responda esta mensagem* com o novo dia, que eu aviso os moradores. Depois de ir, responda aqui com o que foi feito, que eu passo o retorno a eles.`
      : `📌 *Compromisso com os moradores — ${condo}*\n*O quê:* responder: ${oQue}\n*Até:* ${textoDia(para, hoje)}, ${ddmm(para)}, 12h\n\n${pedido}\n\n` +
        `*Responda esta mensagem* com a resposta, que eu repasso no grupo do condomínio (ou com o novo dia, se precisar de mais tempo).`;
  const destinos = await gruposDaTarefa(quem);
  const ids = await mandar(destinos, msg);
  if (!ids.length || comp.tipo === 'urgente') {
    const e = await sendToSuggestionGroup(ids.length ? msg : `${msg}\n\n⚠️ Não achei grupo da equipe para mandar esta tarefa (grupo do responsável ou grupo de chamados).`).catch(() => null);
    if (e?.key?.id) ids.push(e.key.id);
  }
  await q(`UPDATE compromissos SET tarefa_ids = $2 WHERE id = $1`, [r.id, JSON.stringify(ids)]);
  console.log(`[posição] compromisso #${r.id} (${comp.tipo}) — ${condo}: ${oQue} · ${quem || '-'} · ${para}`);
  return { ...r, tarefa_ids: JSON.stringify(ids) };
}

// ---------- a equipe respondeu à tarefa: novo dia, ou o que foi feito ----------
export async function tarefaCitada(quotedId) {
  const id = String(quotedId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (id.length < 6) return null;
  await tabela();
  return (await q(`SELECT * FROM compromissos WHERE status = ANY($2) AND tarefa_ids LIKE $1 ORDER BY id DESC LIMIT 1`, [`%"${id}"%`, VIVOS])).rows[0] || null;
}
const INSTR_TAREFA = `Alguém da equipe de uma administradora de condomínios respondeu a um compromisso assumido com os moradores (ir ao condomínio em certo dia
para ver algo, responder uma dúvida até certa hora, ou atender uma urgência). Classifique a resposta:
- "remarcar": informa outro dia para a ida ou para a resposta → "dia" (AAAA-MM-DD, calculado a partir de HOJE) e "periodo" (ex.: "de manhã", "até as 10h"; vazio se não disse);
- "feito": já foi ao condomínio, já resolveu ou já está cuidando da urgência → "resultado": o que foi encontrado, o que foi feito e o que ainda falta, só com fatos ditos pela pessoa;
- "resposta": traz a resposta da dúvida → "resultado": a resposta;
- "outro": pergunta, comentário, "ok", recusa sem novo dia, ou não dá para saber.
Em "resultado" escreva só fatos sobre o condomínio. Deixe de fora comentários internos, opinião sobre moradores, valores e nomes de fornecedores.
Responda SOMENTE JSON: {"tipo":"remarcar|feito|resposta|outro","dia":"","periodo":"","resultado":""}`;
const INSTR_REPASSE = `Você vai avisar os moradores, no grupo de WhatsApp do condomínio, do resultado de algo que foi combinado com eles.
Escreva como uma pessoa da administradora escreveria: comece pelo primeiro nome de quem pediu, diga o que foi encontrado e feito e, se algo ainda
falta, o que e quando. De 1 a 3 frases curtas, sem saudação de horário, sem "Tudo bem?", sem emojis, sem assinatura (o sistema acrescenta).
Use SOMENTE os fatos do RESULTADO: não acrescente causa, prazo, promessa nem detalhe que não esteja ali. Responda SOMENTE JSON: {"texto":"..."}`;
const INSTR_TRATOU = `Uma administradora de condomínios assumiu um compromisso com os moradores. Abaixo estão as mensagens que a EQUIPE da administradora escreveu
no grupo do condomínio depois disso. A equipe já deu aos moradores o retorno desse assunto (contou o que foi feito, ou informou nova data)?
Mensagem sobre outro assunto, saudação ou aviso geral NÃO conta. Responda SOMENTE JSON: {"tratou": true|false, "como": "em uma frase, o que a equipe disse (vazio se não tratou)"}`;

async function dizerNoGrupo(c, corpo) {
  const { formatarDireto, diretoLigado, SENSIVEL } = await import('./direto.js');
  const chat = { jid: c.chat_jid, condo_key: c.condo_key, condo_name: c.condo_nome, kind: 'moradores' };
  if (!(await diretoLigado(chat)) || SENSIVEL.test(corpo)) return false;
  const msg = await formatarDireto(corpo, { continuacao: true });
  const e = await sendText(c.chat_jid, msg);
  if (!e?.key?.id) return false;
  await saveMessage({ id: e.key.id, chatJid: c.chat_jid, ts: new Date(), authorJid: null, authorName: NOME_IA, fromMe: true, kind: 'moradores', text: msg, quotedId: null, quotedText: null }).catch(() => {});
  return msg;
}
const primeiro = (n) => String(n || '').trim().split(/\s+/)[0] || 'Pessoal';

export async function tratarRespostaTarefa(msg, c) {
  const { gerarJSON } = await import('./gemini.js');
  const hoje = diaBR();
  const r = await gerarJSON(INSTR_TAREFA, `HOJE: ${semana(hoje)}, ${hoje}\nCOMPROMISSO: ${descreve(c, hoje)} (condomínio ${c.condo_nome})\nRESPOSTA DA EQUIPE (${msg.authorName || 'equipe'}): ${String(msg.text).slice(0, 800)}`,
    { leve: true, tarefa: 'Posicionamento (resposta da equipe)' });
  const tipo = String(r?.tipo || 'outro');
  const responder = (t) => sendText(msg.chatJid, t).catch(() => {});
  if (tipo === 'remarcar' && c.tipo !== 'urgente' && /^\d{4}-\d{2}-\d{2}$/.test(r.dia || '') && r.dia >= hoje && r.dia <= somar(hoje, 30)) {
    const periodo = String(r.periodo || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const corpo = c.tipo === 'visita'
      ? `${primeiro(c.morador)}, a visita ${c.quem ? `de ${c.quem}` : 'da nossa equipe'} mudou de dia: em vez de ${textoDia(c.para, hoje)}, será ${textoDia(r.dia, hoje)}${periodo ? `, ${periodo}` : ''}.\n\nPeço desculpas pela mudança.`
      : `${primeiro(c.morador)}, preciso de um pouco mais de tempo para te responder: em vez de ${textoDia(c.para, hoje)}, respondo ${textoDia(r.dia, hoje)}${periodo ? `, ${periodo}` : ''}.\n\nPeço desculpas pela demora.`;
    const mesmoDia = r.dia === c.para && (c.periodo || '') === periodo;
    await q(`UPDATE compromissos SET para = $2, periodo = $3, status = 'aberto', remarcado = remarcado + 1, cobrado_em = NULL WHERE id = $1`, [c.id, r.dia, periodo || null]);
    const enviado = mesmoDia ? false : await dizerNoGrupo(c, corpo);
    await responder(mesmoDia ? `✅ Mantido: ${textoDia(r.dia, hoje)}.` : enviado ? `✅ Anotado: ${textoDia(r.dia, hoje)}${periodo ? `, ${periodo}` : ''}. Já avisei os moradores do ${c.condo_nome}.` : `✅ Anotado: ${textoDia(r.dia, hoje)}. Não escrevi no grupo do ${c.condo_nome}: avisem os moradores.`);
    if (enviado) await sendToSuggestionGroup(`🤖📅 *${c.condo_nome}:* ${msg.authorName || 'a equipe'} remarcou o compromisso e eu avisei os moradores:\n\n${truncate(enviado, 700)}`).catch(() => {});
    return 'remarcado';
  }
  if ((tipo === 'feito' || tipo === 'resposta') && String(r.resultado || '').trim().length > 8) {
    const { textoPersona } = await import('./persona.js');
    const t = await gerarJSON(INSTR_REPASSE + (await textoPersona({ direto: true })), `QUEM PEDIU: ${c.morador || 'morador'}\nO QUE FOI COMBINADO: ${descreve(c, hoje)}\nRESULTADO (dito por ${msg.authorName || 'equipe'}): ${String(r.resultado).slice(0, 700)}`,
      { tarefa: 'Posicionamento (resultado aos moradores)' });
    await q(`UPDATE compromissos SET status = 'cumprido', fechado_em = now(), resultado = $2 WHERE id = $1`, [c.id, String(r.resultado).slice(0, 700)]);
    const enviado = t?.texto && String(t.texto).trim().length > 15 ? await dizerNoGrupo(c, String(t.texto).trim()) : false;
    await responder(enviado ? `✅ Compromisso encerrado. Já passei o retorno aos moradores do ${c.condo_nome}.` : `✅ Compromisso encerrado. Não escrevi no grupo do ${c.condo_nome}: passem o retorno aos moradores.`);
    if (enviado) await sendToSuggestionGroup(`🤖✅ *${c.condo_nome}:* ${msg.authorName || 'a equipe'} informou o resultado e eu repassei aos moradores:\n\n${truncate(enviado, 700)}`).catch(() => {});
    return 'cumprido';
  }
  if (c.tipo === 'urgente' && tipo !== 'outro') { await q(`UPDATE compromissos SET status = 'encerrado', fechado_em = now(), resultado = $2 WHERE id = $1`, [c.id, `${msg.authorName || 'equipe'} assumiu`]); return 'assumido'; }
  return 'outro';
}

// ---------- prazo: cumpriu? senão, cobra a equipe (nunca o morador) ----------
async function equipeTratou(c, desde) {
  const ms = (await q(`SELECT author_name, text FROM messages WHERE chat_jid = $1 AND ts > $2 AND from_me AND COALESCE(author_name,'') <> $3 ORDER BY ts LIMIT 12`, [c.chat_jid, desde, NOME_IA])).rows;
  if (!ms.length) return null;
  if (c.tipo === 'urgente') return 'a equipe assumiu no grupo do condomínio';
  const { gerarJSON } = await import('./gemini.js');
  const r = await gerarJSON(INSTR_TRATOU, `COMPROMISSO: ${descreve(c)} (pedido de ${c.morador || 'morador'})\n\nMENSAGENS DA EQUIPE NO GRUPO DEPOIS DISSO:\n${ms.map((m) => `${m.author_name || 'Equipe'}: ${String(m.text).slice(0, 500)}`).join('\n')}`,
    { leve: true, tarefa: 'Posicionamento (conferência do prazo)' }).catch(() => null);
  return r?.tratou === true ? String(r.como || 'a equipe deu o retorno no grupo').slice(0, 300) : null;
}
const fechar = (c, status, resultado) => q(`UPDATE compromissos SET status = $2, fechado_em = now(), resultado = $3 WHERE id = $1`, [c.id, status, resultado]);

export async function verificarCompromissos(agora = new Date()) {
  if (!(await ligado())) return 0;
  await tabela();
  const lista = (await q(`SELECT * FROM compromissos WHERE status = ANY($1) ORDER BY id`, [VIVOS])).rows;
  let n = 0;
  const hoje = diaBR(agora);
  for (const c of lista) {
    try {
      if (c.status === 'visitado') { // foi ao condomínio; falta contar o resultado
        const como = await equipeTratou(c, c.cobrado_em);
        if (como) { await fechar(c, 'cumprido', como); continue; }
        if (agora.getTime() - new Date(c.cobrado_em).getTime() > 20 * 3600000 && horaBR(agora) >= 8 && horaBR(agora) < 20) {
          await sendToSuggestionGroup(`🟠 *${c.condo_nome}:* ${c.quem || 'a equipe'} foi ao condomínio, mas não informou o resultado de “${truncate(c.o_que, 120)}” (pedido de ${c.morador || 'morador'}). Os moradores ficaram sem retorno.`).catch(() => {});
          await fechar(c, 'cumprido', 'foi ao condomínio; resultado não informado'); n++;
        }
        continue;
      }
      if (c.tipo === 'visita') {
        const v = (await q(`SELECT vistoriador, entrada, saida FROM visitas WHERE condo_key = $1 AND entrada >= $2 ORDER BY entrada DESC LIMIT 1`, [c.condo_key, c.criado]).catch(() => ({ rows: [] }))).rows[0];
        if (v && !v.saida && agora.getTime() - new Date(v.entrada).getTime() < 2 * 3600000) continue; // está lá agora: espera terminar
        if (v) {
          const como = await equipeTratou(c, v.entrada);
          if (como) { await fechar(c, 'cumprido', como); continue; }
          const quem = v.vistoriador || c.quem;
          const jids = [await grupoDe(quem)].filter(Boolean);
          const ids = await mandar(jids.length ? jids : await gruposDaTarefa(c.quem),
            `📝 *${c.condo_nome}* — ${quem || 'equipe'}, vi que houve ida ao condomínio. Sobre o que combinamos com os moradores (*${truncate(c.o_que, 160)}*, pedido de ${c.morador || 'morador'}): o que foi feito?\n\n*Responda esta mensagem* que eu passo o retorno no grupo do condomínio.`);
          await q(`UPDATE compromissos SET status = 'visitado', cobrado_em = $3, tarefa_ids = $2 WHERE id = $1`, [c.id, juntarIds(c, ids), agora]);
          n++; continue;
        }
      }
      const limite = c.tipo === 'urgente' ? new Date(new Date(c.criado).getTime() + 15 * 60000) : instante(c.para, c.tipo === 'visita' ? 17 : 12);
      if (c.status === 'aberto' && agora >= limite) {
        const como = await equipeTratou(c, c.criado);
        if (como) { await fechar(c, 'encerrado', como); continue; }
        const texto = c.tipo === 'urgente'
          ? `🚨 *${c.condo_nome}:* a urgência de ${c.morador || 'um morador'} (“${truncate(c.o_que, 120)}”) está há 15 minutos sem ninguém da equipe assumir. Eu disse no grupo que o plantão foi avisado.`
          : `⏰ *Compromisso vencendo — ${c.condo_nome}*\nCombinamos com os moradores: ${descreve(c, hoje)}.\nAinda não há registro de que foi feito. *Responda à mensagem do compromisso* (ou a esta) com o novo dia ou com o que foi feito. Não escrevi nada aos moradores.`;
        const ids = await mandar(await gruposDaTarefa(c.quem), texto);
        await sendToSuggestionGroup(texto).catch(() => {});
        await q(`UPDATE compromissos SET status = 'cobrado', cobrado_em = $3, tarefa_ids = $2 WHERE id = $1`, [c.id, juntarIds(c, ids), agora]);
        n++;
      } else if (c.status === 'cobrado' && c.cobrado_em && agora.getTime() - new Date(c.cobrado_em).getTime() > 16 * 3600000 && horaBR(agora) >= 8 && horaBR(agora) < 20) {
        const como = await equipeTratou(c, c.criado);
        if (como) { await fechar(c, 'encerrado', como); continue; }
        await sendToSuggestionGroup(`🔴 *${c.condo_nome}:* o compromisso com os moradores (${descreve(c, hoje)}) venceu e a equipe não informou novo dia nem o que foi feito. Os moradores não tiveram retorno.`).catch(() => {});
        await fechar(c, 'vencido', null);
        n++;
      }
    } catch (e) { console.error('[posição] verificação', e.message); }
  }
  return n;
}

// ---------- instruções das leituras: troca as regras antigas ("vou verificar e retornar", "não prometa") pelas do posicionamento ----------
// Os textos originais ficam intactos no código: com !posicao desligar tudo volta a ser como era.
export const TROCAS = [
  [/Se não houver a informação, diga que vai verificar e retornar\./,
    'Se não houver a informação: dúvida comum de condomínio se responde na hora, com a regra geral (dizendo que é a regra geral); dado que só existe neste condomínio, diga o que será consultado e QUANDO você responde (bloco COMPROMISSO).'],
  [/Se faltar dado, a sugestão deve dizer que vai verificar e retornar, ou fazer uma pergunta\./,
    'Se faltar um dado DESTE condomínio, a sugestão diz o que será consultado e quando responde (bloco COMPROMISSO), ou faz uma pergunta.'],
  [/o problema está confirmado e que a equipe responsável já foi avisada para acionar a manutenção, e que a previsão será informada no grupo\./g,
    'o problema está confirmado e dê a POSIÇÃO: quem da Alpha vai ao condomínio e quando (bloco COMPROMISSO). Não prometa dia de empresa nem de técnico.'],
  [/O que você pode afirmar é\s+"registrei a ocorrência e avisei a equipe responsável"\./g,
    'O que você pode prometer é só o que está no bloco COMPROMISSO: a ida de quem é da Alpha, o seu retorno com a resposta, o aviso ao plantão.'],
  [/"Vou verificar e retornar" só quando\s+a informação realmente não existir em lugar nenhum — e, nesse caso, diga exatamente O QUE será verificado\./,
    '"Vou verificar e retornar" não se usa mais: dúvida comum de condomínio se responde agora, com a regra geral; se faltar um dado DESTE condomínio, diga exatamente O QUE será consultado e QUANDO você responde (bloco COMPROMISSO).'],
  [/- Diga o que a Alpha vai fazer e quem \(o responsável do dossiê\), sem prometer dia e hora que não estejam no material\./,
    '- Diga o que a Alpha vai fazer, QUEM e QUANDO, usando o bloco COMPROMISSO (ou um fato do dossiê: alguém da Alpha que já está no condomínio, data já agendada). Fora disso, não invente dia nem hora.'],
  [/\(2\) não promete prazo, visita, serviço, valor nem decisão\s+que dependa da equipe, do síndico ou de terceiros —/,
    '(2) não promete nada além do bloco COMPROMISSO (esse compromisso PODE e deve ser dito, com a pessoa e o dia exatamente como vieram); nada de valor, decisão do síndico, dia de empresa ou de técnico —'],
  [/inadimplência, multa, assunto jurídico, de segurança ou de saúde;/,
    'inadimplência, multa, assunto jurídico, de segurança ou de saúde (dúvida geral sobre regra de condomínio — horário de obra, mudança, animais, reserva de área comum, quórum, o que é da unidade e o que é do condomínio — NÃO é assunto jurídico: pode);'],
  [/agradeça e diga o próximo passo SEM prometer prazo, visita nem valor\./,
    'agradeça e diga o próximo passo; só prometa o que está no bloco COMPROMISSO ou o que já foi combinado na conversa.'],
  [/1º relato\), o problema está CONFIRMADO e é do condomínio: agradeça, diga que com os relatos de <nomes> está confirmado e que a equipe responsável\s+já foi avisada para acionar a manutenção;/,
    '1º relato), o problema está CONFIRMADO e é do condomínio: agradeça, diga que com os relatos de <nomes> está confirmado e dê a POSIÇÃO (bloco COMPROMISSO: quem da Alpha vai e quando; ou urgência, se houver gente sem conseguir entrar ou sair);'],
  [/Não dê diagnóstico técnico e não prometa agendamento, técnico ou visita: afirme só "registrei a ocorrência e avisei a equipe responsável"\./,
    'Não dê diagnóstico técnico e não prometa por terceiros (empresa, técnico). Se já existe compromisso em aberto na lista, mantenha-o em uma frase e não crie outro.'],
];
const CAMPO = `
"compromisso" (campo a mais do JSON, obrigatório): {"tipo": "visita|resposta|urgente|nenhum", "o_que": "o que será visto ou respondido, em até 12 palavras"}.
Diz o que a SUA resposta promete ao morador. "nenhum" quando a resposta resolve na hora, quando ainda é triagem (você pediu um teste ou a confirmação
de outro morador), quando só informa, ou quando só repete um compromisso que já está na lista dos em aberto.`;
export function ajustarInstrucao(texto, { campo = false } = {}) {
  let t = String(texto);
  for (const [de, para] of TROCAS) t = t.replace(de, para);
  return campo ? t + CAMPO : t;
}

export async function textoStatus() {
  await tabela();
  const l = (await q(`SELECT * FROM compromissos WHERE status = ANY($1) OR criado > now() - interval '3 days' ORDER BY id DESC LIMIT 15`, [VIVOS])).rows;
  const hoje = diaBR();
  const rot = { aberto: '🟡 em aberto', cobrado: '🔴 venceu, cobrando a equipe', visitado: '🟠 foi ao condomínio, falta o resultado', cumprido: '✅ cumprido', encerrado: '✅ a equipe assumiu', vencido: '⚫ venceu sem resposta' };
  return `🧭 *Posicionamento:* ${(await ligado()) ? 'ligado' : 'desligado'}.\nUma resposta com quem e quando; sem retornos repetidos sem novidade.\n\n` +
    (l.length ? `*Compromissos com moradores (últimos):*\n${l.map((c) => `• ${c.condo_nome} — ${descreve(c, hoje)} — ${rot[c.status] || c.status}`).join('\n')}` : 'Nenhum compromisso registrado ainda.') +
    `\n\n*!posicao desligar* volta ao padrão anterior · *!direto responsavel Nome do condomínio = Fulano* define quem vai`;
}
