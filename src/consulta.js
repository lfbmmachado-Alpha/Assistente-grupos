// Perguntas do Luiz sobre um condomínio: responde com base nas conversas, na base de conhecimento e nos documentos.
import { pool } from './db.js';
import { gerarJSON, gerarTexto } from './gemini.js';
import { dadosOperacionais } from './operacional.js';
import { fatosDo, docsDo } from './knowledge.js';

const q = (sql, params) => pool.query(sql, params);

const INSTR = `Você é o assistente interno de Luiz Felipe, da Alpha Condomínios. Ele vai te fazer perguntas sobre um condomínio
para saber o que está acontecendo. Responda com base SOMENTE no material fornecido (conversas dos grupos, base de conhecimento e documentos).
- Seja direto e organizado, em português do Brasil, formatado para WhatsApp (use *negrito* e listas com •, sem tabelas).
- Cite datas e quem disse quando for relevante ("em 28/10 o síndico pediu...").
- Aponte pendências, cobranças sem resposta, reclamações repetidas e o clima do grupo quando fizer sentido.
- Se a informação não estiver no material, diga claramente que ainda não sabe e o que seria preciso para saber.
- Pode incluir dados internos (é só para o Luiz).
Responda SOMENTE com JSON: {"resposta": "..."}`;

const ORIGEM = { moradores: 'moradores', sindico: 'síndico', conselho: 'conselho', privado: 'privado' };

export async function perguntar(condo, pergunta, dias = 30) {
  const msgs = (await q(
    `SELECT m.*, c.kind AS chat_kind FROM messages m JOIN chats c ON c.jid = m.chat_jid
     WHERE c.condo_key = $1 AND m.ts > now() - ($2 || ' days')::interval ORDER BY m.ts DESC LIMIT 1500`,
    [condo.condo_key, String(dias)]
  )).rows.reverse();
  const fatos = await fatosDo(condo.condo_key);
  const docs = await docsDo(condo.condo_key);
  const linhas = msgs.map((m) => {
    const quando = new Date(m.ts).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const quem = m.from_me ? `EQUIPE ALPHA (${m.author_name || ''})` : m.author_name || 'Participante';
    return `[${quando}] (${ORIGEM[m.chat_kind] || m.chat_kind}) ${quem}: ${m.text}`;
  });
  const hoje = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  const entrada =
    `HOJE: ${hoje}\nCONDOMÍNIO: ${condo.condo_name}\n\nPERGUNTA DO LUIZ: ${pergunta}\n\n` +
    `BASE DE CONHECIMENTO:\n${fatos.map((f) => `- ${f.fato}`).join('\n') || '(vazia)'}\n\n` +
    (docs.length ? `DOCUMENTOS:\n${docs.map((d) => `=== ${d.titulo} ===\n${d.texto.slice(0, 60000)}`).join('\n\n')}\n\n` : '') +
    `CONVERSAS DOS ÚLTIMOS ${dias} DIAS (${msgs.length} mensagens):\n${linhas.join('\n') || '(nenhuma)'}`;
  const r = await gerarJSON(INSTR, entrada, { tarefa: 'Perguntas (!perguntar)' });
  return { resposta: r?.resposta || 'Não consegui montar a resposta.', mensagens: msgs.length };
}

// ---------- conversa livre no grupo de sugestões ----------
import { listCondos, getSetting, setSetting } from './db.js';
import { normalize } from './groups.js';

const INSTR_CONVERSA = `Você é o assistente interno de Luiz Felipe, da Alpha Condomínios (administradora em Belo Horizonte).
Você acompanha os grupos de WhatsApp dos condomínios e conversa com o Luiz sobre eles, como um gerente que leu tudo.
Responda com base SOMENTE no material fornecido: DADOS DA OPERAÇÃO (vistorias, idas, horas, leituras, atendimento),
conversas recentes, base de conhecimento e pendências.
- RESPONDA O QUE FOI PERGUNTADO (regra do Luiz). Antes de escrever, identifique SOBRE O QUE é a pergunta: um CONDOMÍNIO, uma PESSOA da equipe,
  um morador ou um assunto. A resposta tem de ser sobre isso. "Qual condomínio…?" se responde com NOMES DE CONDOMÍNIOS; "quem…?" com nomes de pessoas.
  Nunca responda uma pergunta sobre condomínios com números de vistoriadores, nem o contrário.
  A PRIMEIRA frase já é a resposta, com o nome e o número ("O condomínio que mais tomou tempo do time neste mês foi o X: 9h40 no prédio em 11 idas.").
  Depois, os 5 primeiros em lista e, em duas ou três linhas, O PORQUÊ (o que puxa o tempo: idas extras e seus motivos, volume de pedidos, quem vai)
  e o que você faria a respeito. Releia antes de enviar: a primeira frase responde literalmente à pergunta? A frase faz sentido?
- "Quantos chamados foram abertos ou resolvidos (hoje, ontem, essa semana)?", "por profissional", "qual condomínio abriu ou resolveu mais?" se respondem
  com a seção CHAMADOS: o número primeiro e, se pedirem, a lista curta. Não confunda com vistorias nem com mensagens. Se a seção CHAMADOS não estiver
  nos dados, diga que esses números são restritos aos gestores e que o comando é !chamados.
- Perguntas sobre CONDOMÍNIOS e esforço do time ("qual condomínio demanda mais tempo", "qual dá mais trabalho", "onde vamos mais",
  "quais têm mais ida extra ou mais pedido") se respondem com a seção TEMPO E DEMANDA POR CONDOMÍNIO dos dados. "Tempo" é o tempo no prédio;
  quando ajudar, mostre também as idas extras e as mensagens, que são trabalho que o relógio não mede. Se o período não foi dito, use este mês.
- Se a medida pedida não existir nos dados, diga isso em UMA frase e responda com a medida mais próxima, dizendo qual é. Não troque a pergunta por outra.
- Quando houver um bloco CONSULTA AO SISTEMA DA ALPHA (contas pagas, convenção ou atas lidas agora no Superlógica), a resposta parte dele e é OBJETIVA
  (pedido do Luiz): no máximo 4 linhas, a conclusão primeiro e depois o fato que a explica, só com os meses e valores que respondem à pergunta
  (ex.: "O valor mensal não mudou. Novembro teve dois pagamentos porque setembro ficou sem pagamento."). Não liste lançamentos, não conte o ano inteiro
  e não invente o motivo do que aconteceu. Detalhe só se ele pedir.
- Perguntas sobre a EQUIPE ("quantas vistorias o Carlos fez?", "quantas horas?", "quantas idas extras?", "quem está mais atrasado?",
  "como estão as leituras do Nathan?") se respondem com os DADOS DA OPERAÇÃO: dê os números (vistorias, idas extras, total de idas,
  horas em condomínio, jornada em campo, dias em campo, condomínios visitados, % do quadro, leituras, pedidos no vácuo), diga o período
  e, se ajudar, liste as idas (dia, condomínio, horário). Se o período não foi dito, use esta semana e mencione a semana passada para comparar.
  Para o total da equipe use a linha "TOTAL DA EQUIPE" dos dados; nunca some os números das pessoas de cabeça (o total e a lista por pessoa têm que fechar).
  Avise quando parte das horas é estimada (*) ou quando há idas sem horário. Não diga que não tem a informação se ela está nos dados.
- Português do Brasil, direto, formatado para WhatsApp (*negrito* com UM asterisco de cada lado, nunca dois; listas com •, sem tabelas). Seja objetivo; detalhe quando pedirem.
- Para perguntas comparativas ("qual está mais delicado?", "onde há mais reclamação?"), compare os condomínios e explique o porquê
  com fatos concretos (o que foi dito, quando, quem), em ordem de gravidade.
- Considere como sinais de atenção: cobranças sem resposta, reclamações repetidas, tom irritado, problemas de segurança,
  vazamentos, elevador, obras atrasadas, conflitos, menção a trocar de administradora, vistoria atrasada.
- Se o material não for suficiente (ex.: grupos com poucas mensagens), diga isso claramente e não invente.
- Use o HISTÓRICO DA CONVERSA para entender perguntas de continuação ("e o segundo?", "detalha esse").
Responda direto com o texto da resposta (sem JSON).`;

async function getConversa() {
  try { return JSON.parse(await getSetting('conversa', '[]')); } catch { return []; }
}

// Condomínios citados no texto (todas as palavras do nome aparecem)
function citados(texto, condos) {
  const palavras = new Set(normalize(texto).split(' '));
  return condos
    .filter((c) => { const p = c.condo_key.split(' ').filter(Boolean); return p.join('').length >= 3 && p.every((x) => palavras.has(x)); })
    .sort((a, b) => b.condo_key.length - a.condo_key.length);
}

const SINAIS = /(ningu[eé]m (responde|resolve|retorn)|absurdo|descaso|reclama|urgente|vazament|infiltra|elevador|port[aã]o|insatisf|cobran|demora|aguardando|sem resposta|trocar de administradora|advogad|procon|risco|perigo|quebrad|parad)/i;

async function panorama(condos, dias) {
  const keys = condos.map((c) => c.condo_key);
  const msgs = (await q(
    `SELECT m.text, m.ts, m.author_name, m.from_me, m.status, m.summary, c.condo_key, c.kind FROM messages m JOIN chats c ON c.jid = m.chat_jid
     WHERE c.condo_key = ANY($1) AND m.ts > now() - ($2 || ' days')::interval ORDER BY m.ts DESC LIMIT 20000`,
    [keys, String(dias)]
  )).rows;
  const fatos = (await q(`SELECT condo_key, fato FROM fatos WHERE condo_key = ANY($1) ORDER BY atualizado_em DESC`, [keys])).rows;
  const visitas = (await q(
    `SELECT condo_key, MAX(COALESCE(entrada, saida, ultima_atividade)) AS ultima FROM visitas
     WHERE condo_key = ANY($1) AND tipo = 'ordinaria' GROUP BY condo_key`, [keys]
  ).catch(() => ({ rows: [] }))).rows;

  const fmt = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const um = condos.length === 1;
  // pontua cada condomínio: pendências e mensagens com sinais de problema pesam mais
  const info = condos.map((c) => {
    const ms = msgs.filter((m) => m.condo_key === c.condo_key);
    const pend = new Set(ms.filter((m) => m.status === 'pendente').map((m) => m.summary || m.text)).size;
    const sinais = ms.filter((m) => !m.from_me && SINAIS.test(m.text || '')).length;
    return { c, ms, pend, sinais, nota: pend * 3 + sinais * 2 + Math.min(ms.length, 50) / 10 };
  }).sort((a, b) => b.nota - a.nota);
  const detalhados = um ? info : info.slice(0, 15);
  const resumidos = um ? [] : info.slice(15);

  const blocos = [];
  for (const x of detalhados) {
    const ms = x.ms.slice(0, um ? 400 : 45).reverse();
    const fs = fatos.filter((f) => f.condo_key === x.c.condo_key).slice(0, um ? 80 : 12);
    const vis = visitas.find((v) => v.condo_key === x.c.condo_key);
    blocos.push(
      `##### ${x.c.condo_name}\n` +
      `Mensagens no período: ${x.ms.length} · Pendências sem resposta: ${x.pend} · Mensagens com sinal de problema: ${x.sinais} · Última vistoria: ${vis?.ultima ? fmt(vis.ultima) : 'sem registro'}\n` +
      (fs.length ? `Base:\n${fs.map((f) => `- ${f.fato}`).join('\n')}\n` : '') +
      (ms.length ? `Conversas:\n${ms.map((m) => `[${fmt(m.ts)}] (${m.kind}) ${m.from_me || /alpha\s+(administradora|condom[ií]nios)/i.test(m.text || '') ? `EQUIPE ALPHA (${m.author_name || ''})` : m.author_name || 'Participante'}: ${String(m.text).replace(/\s+/g, ' ').slice(0, um ? 350 : 180)}`).join('\n')}` : 'Conversas: (nenhuma no período)')
    );
  }
  if (resumidos.length) {
    blocos.push(`##### Demais condomínios (menos sinais de atenção; só números)\n` +
      resumidos.map((x) => `- ${x.c.condo_name}: ${x.ms.length} msgs · ${x.pend} pendências · ${x.sinais} sinais`).join('\n'));
  }
  return blocos.join('\n\n');
}

// ---------- busca no histórico inteiro de um condomínio ("me traga as últimas brigas no grupo X") ----------
// Lê TODAS as mensagens guardadas do condomínio. Se couber em uma leitura, vai direto; se não, lê em partes separando
// só os trechos que interessam à pergunta, e a resposta final é montada em cima desses trechos.
const INSTR_TRECHOS = `Você ajuda numa busca em conversas de WhatsApp de um condomínio. Recebe a PERGUNTA do dono da administradora e uma PARTE das conversas.
Separe TUDO o que interessa para responder a pergunta nesta parte: copie as mensagens relevantes como estão (com data, hora, grupo e autor),
em ordem, incluindo as mensagens em volta que dão contexto (quem começou, quem respondeu, como terminou). Entenda a pergunta pelo sentido,
não por palavra: "briga" inclui discussão, troca de acusações, ironia, ameaça, reclamação exaltada; "problema" inclui o que não foi resolvido.
Se nada interessar nesta parte, devolva lista vazia. Responda SOMENTE JSON: {"trechos": ["[dd/mm hh:mm] (grupo) Autor: texto", "..."]}`;

async function buscaProfunda(condo, pergunta) {
  const fmt = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const msgs = (await q(
    `SELECT m.ts, m.text, m.author_name, m.from_me, c.kind FROM messages m JOIN chats c ON c.jid = m.chat_jid
     WHERE c.condo_key = $1 AND LENGTH(m.text) > 1 AND m.text NOT LIKE '!%' ORDER BY m.ts DESC LIMIT 30000`, [condo.condo_key])).rows.reverse();
  if (!msgs.length) return { material: 'Conversas: (nenhuma guardada)', n: 0 };
  const linhas = msgs.map((m) => `[${fmt(m.ts)}] (${m.kind}) ${m.from_me || /alpha\s+(administradora|condom[ií]nios)/i.test(m.text || '') ? `EQUIPE ALPHA (${m.author_name || ''})` : m.author_name || 'Participante'}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 600)}`);
  const cab = `Período guardado: ${fmt(msgs[0].ts)} a ${fmt(msgs[msgs.length - 1].ts)} · ${msgs.length} mensagens (todas foram lidas)`;
  const LIM = 300000;
  if (linhas.reduce((t, l) => t + l.length + 1, 0) <= LIM) return { material: `${cab}\nConversas completas:\n${linhas.join('\n')}`, n: msgs.length };
  // histórico grande: partes de ~200 mil caracteres, da mais nova para a mais antiga (até 12 partes)
  const partes = []; let atual = [], tam = 0;
  for (let i = linhas.length - 1; i >= 0; i--) {
    if (tam + linhas[i].length > 200000) { partes.push(atual.reverse()); atual = []; tam = 0; if (partes.length >= 12) break; }
    atual.push(linhas[i]); tam += linhas[i].length + 1;
  }
  if (atual.length && partes.length < 12) partes.push(atual.reverse());
  const lidas = partes.reduce((t, p) => t + p.length, 0);
  const achados = [];
  for (const p of partes) {
    try {
      const r = await gerarJSON(INSTR_TRECHOS, `PERGUNTA: ${pergunta}\n\nCONDOMÍNIO: ${condo.condo_name}\n\nPARTE DAS CONVERSAS:\n${p.join('\n')}`, { leve: true, tarefa: 'Busca nas conversas' });
      achados.unshift((Array.isArray(r?.trechos) ? r.trechos : []).map((t) => String(t).slice(0, 700)));
    } catch (e) { console.error('[busca]', e.message); }
  }
  let trechos = achados.flat();
  let total = 0; const cabem = [];
  for (let i = trechos.length - 1; i >= 0; i--) { total += trechos[i].length; if (total > LIM) break; cabem.unshift(trechos[i]); }
  return {
    material: `${lidas < msgs.length ? `Período guardado: ${fmt(msgs[0].ts)} a ${fmt(msgs[msgs.length - 1].ts)} · li as ${lidas} mensagens mais recentes de ${msgs.length}` : cab}\n` +
      `Trechos das conversas que interessam à pergunta (${cabem.length}; o resto do histórico foi lido e não tinha relação):\n${cabem.join('\n') || '(nenhum trecho relacionado encontrado)'}`,
    n: lidas,
  };
}

export async function conversar(texto, opc = {}) {
  const condos = await listCondos();
  const alvo = citados(texto, condos);
  const escopo = alvo.length === 1 ? alvo : condos;
  const dias = alvo.length === 1 ? 30 : 14;
  const historico = await getConversa();
  const hoje = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  let material, perfil = '';
  if (alvo.length === 1) {
    material = (await buscaProfunda(alvo[0], texto)).material;
    perfil = (await q(`SELECT texto FROM perfis WHERE condo_key = $1`, [alvo[0].condo_key]).catch(() => ({ rows: [] }))).rows[0]?.texto || '';
    const fs = await fatosDo(alvo[0].condo_key);
    if (fs.length) material = `Base:\n${fs.slice(0, 80).map((f) => `- ${f.fato}`).join('\n')}\n\n${material}`;
    if (perfil) material = `Perfil do condomínio (estudo contínuo das conversas):\n${perfil}\n\n${material}`;
  } else material = await panorama(escopo, dias);
  // contas pagas, convenção ou atas de UM condomínio: pergunta ao condo-bot (que lê o Superlógica)
  let sistema = null;
  // "Josina Pinto Coelho" também casa com um condomínio chamado só "Josina": vale o nome mais completo quando os outros cabem dentro dele
  const maior = alvo.slice().sort((a, b) => (b.condo_name || '').length - (a.condo_name || '').length)[0];
  const unico = alvo.length === 1 ? alvo[0] : (maior && alvo.every((c) => (maior.condo_name || '').toLowerCase().includes((c.condo_name || '').toLowerCase())) ? maior : null);
  if (unico) { try { sistema = await (await import('./sistema.js')).paraConversa(texto, unico); } catch (e) { console.error('[sistema]', e.message); } }
  const entrada =
    `AGORA: ${hoje}\n` +
    `ESCOPO: ${escopo.length === 1 ? `condomínio ${escopo[0].condo_name} (todo o histórico guardado)` : `${escopo.length} condomínios acompanhados (últimos ${dias} dias)`}\n\n` +
    (historico.length ? `HISTÓRICO DA CONVERSA:\n${historico.map((h) => `LUIZ: ${h.p}\nVOCÊ: ${h.r}`).join('\n\n')}\n\n` : '') +
    `PERGUNTA DO LUIZ: ${texto}\n\n` +
    (sistema?.ok ? `${(await import('./sistema.js')).blocoConversa(sistema)}\n\n` : '') +
    `DADOS DA OPERAÇÃO:\n${await dadosOperacionais(texto, { gestor: !!opc.gestor }).catch((e) => `(indisponível: ${e.message})`)}\n\n` +
    `MATERIAL DOS GRUPOS:\n${material}`;

  let resposta = await gerarTexto(INSTR_CONVERSA + (alvo.length === 1 ? `
- BUSCA EM UM CONDOMÍNIO: o material abaixo é o histórico guardado do condomínio (inteiro, ou os trechos ligados à pergunta). Responda como quem leu tudo:
  traga os episódios do mais recente para o mais antigo, cada um com data, quem participou (primeiro nome e papel), o que foi dito (cite frases curtas
  entre aspas), como terminou e se a Alpha se posicionou. Diga o período coberto. Se não houver nada sobre o que foi perguntado, diga isso.` : ''), entrada);
  // WhatsApp: negrito é com um asterisco; "**" aparece como asterisco solto na tela
  resposta = String(resposta || '').replace(/\*{2,}/g, '*');
  if (sistema) {
    const { NOME } = await import('./sistema.js');
    resposta += sistema.ok ? `\n\n📚 _Consultei o sistema (${NOME[sistema.tipo]} — ${sistema.condominio})._` : `\n\n📚 _Tentei consultar o sistema (${NOME[sistema.tipo] || sistema.tipo}) e não consegui: ${sistema.erro}._`;
  }
  await setSetting('conversa', JSON.stringify([...historico, { p: texto.slice(0, 500), r: resposta.slice(0, 1500) }].slice(-6)));
  return { resposta, escopo: escopo.length === 1 ? escopo[0].condo_name : null, total: escopo.length };
}

// resposta dada fora do modelo (contagem de chamados) também entra no histórico, para a pergunta de continuação fazer sentido
export async function registrarConversa(p, r) {
  await setSetting('conversa', JSON.stringify([...(await getConversa()), { p: String(p).slice(0, 500), r: String(r).slice(0, 1500) }].slice(-6)));
}

export async function limparConversa() {
  await setSetting('conversa', '[]');
}
