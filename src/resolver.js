// Segunda leitura das mensagens que PRECISAM de resposta: em vez de "vou verificar e retornar", a sugestão tenta
// RESOLVER já na primeira resposta. Para isso junta o que a equipe nem sempre tem na cabeça na hora:
//   • dossiê do condomínio (quem é o responsável, quem está lá agora, últimas idas, pendências abertas e o que foi prometido);
//   • casos parecidos já respondidos pela equipe (em qualquer condomínio);
//   • correções: o que a IA sugeriu × o que a equipe realmente enviou (aprende o jeito da Alpha).
// Só roda quando a primeira análise disse que precisa de atenção, e pensa antes de responder.
import { pool, getSetting } from './db.js';
import { config } from './config.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const d2 = (n) => String(n).padStart(2, '0');
const dia = (d) => { const x = br(d); return `${d2(x.getUTCDate())}/${d2(x.getUTCMonth() + 1)}`; };
const hm = (d) => { const x = br(d); return `${d2(x.getUTCHours())}:${d2(x.getUTCMinutes())}`; };
const diaHoje = () => br(new Date()).toISOString().slice(0, 10);
const curto = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export async function resolutivoLigado() {
  return (await getSetting('sugestao_resolutiva', 'sim')) !== 'nao';
}

// ---------- dossiê do condomínio ----------
export async function dossie(chat) {
  if (!chat?.condo_key) return '';
  const linhas = [];
  try {
    const { universo } = await import('./visitas.js');
    const u = await universo();
    const item = u.itens.find((i) => i.condo_key === chat.condo_key);
    if (item?.vistoriador) linhas.push(`Responsável pelo condomínio na Alpha (vistoriador do quadro): ${item.vistoriador}.`);
  } catch {}
  try {
    const vis = (await q(`SELECT * FROM visitas WHERE condo_key = $1 AND COALESCE(entrada, ultima_atividade) > now() - interval '21 days'
                          ORDER BY COALESCE(entrada, ultima_atividade) DESC LIMIT 5`, [chat.condo_key])).rows;
    const aberta = vis.find((v) => !v.saida && v.entrada && br(v.entrada).toISOString().slice(0, 10) === diaHoje() &&
      Date.now() - new Date(v.ultima_atividade || v.entrada).getTime() < 90 * 60000);
    if (aberta) linhas.push(`AGORA: ${aberta.vistoriador || 'alguém da Alpha'} está no condomínio desde ${hm(aberta.entrada)}${aberta.motivo ? ` (${curto(aberta.motivo, 60)})` : ''}.`);
    if (vis.length) {
      linhas.push('Últimas idas da Alpha ao condomínio:');
      for (const v of vis) {
        const t = v.entrada || v.ultima_atividade;
        linhas.push(`- ${dia(t)} ${hm(t)} · ${v.vistoriador || '-'} · ${v.tipo === 'ordinaria' ? 'vistoria da semana' : 'ida extra'}${v.motivo ? ` · ${curto(v.motivo, 70)}` : ''}`);
      }
    } else linhas.push('Nenhuma ida da Alpha ao condomínio registrada nas últimas 3 semanas.');
  } catch {}
  try {
    const dem = (await q(`SELECT * FROM demandas WHERE condo_key = $1 AND (status = ANY($2) OR concluida_em > now() - interval '10 days')
                          ORDER BY aberta_em DESC LIMIT 8`, [chat.condo_key, ['aberta', 'encaminhada', 'agendada']])).rows;
    if (dem.length) {
      linhas.push('Pendências do condomínio (fichas):');
      for (const d of dem) {
        const aberto = ['aberta', 'encaminhada', 'agendada'].includes(d.status);
        const vencida = aberto && d.prazo && new Date(d.prazo) < new Date();
        linhas.push(`- #${d.id} ${curto(d.titulo, 80)} · ${d.autor || 'morador'} · aberta em ${dia(d.aberta_em)} · ` +
          (aberto ? `${d.status}${d.agendado_para ? ` para ${dia(d.agendado_para)} ${hm(d.agendado_para)}` : ''}${d.prazo ? ` · prazo ${dia(d.prazo)}${vencida ? ' (VENCIDO)' : ''}` : ''}`
            : `concluída em ${dia(d.concluida_em)}${d.conclusao ? `: ${curto(d.conclusao, 80)}` : ''}`) +
          (d.responsavel ? ` · com ${d.responsavel}` : '') +
          (d.promessa ? ` · a Alpha disse: "${curto(d.promessa, 110)}"` : aberto ? ' · sem retorno da Alpha ainda' : '') +
          (d.cobrancas ? ` · morador já cobrou ${d.cobrancas}x` : ''));
      }
    }
  } catch {}
  return linhas.join('\n');
}

// ---------- casos parecidos ----------
const VAZIAS = new Set(('a o as os um uma de da do das dos e em no na nos nas que para por com sem ao aos pra pro se foi ser esta está estao estão tem ter ' +
  'bom dia boa tarde noite tudo bem obrigado obrigada por favor gostaria queria saber sobre meu minha seu sua ele ela isso esse essa aqui la lá ja já nao não sim ' +
  'mais muito pode poderia alguem alguém voce você voces vocês pessoal prezados moradores condominio condomínio alpha administradora att apto apartamento').split(/\s+/).map(normalize));
function palavras(t) {
  return [...new Set(normalize(String(t || '')).split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !VAZIAS.has(w)).map((w) => w.slice(0, 7)))];
}
function parecido(a, b) {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  const comuns = a.filter((w) => sb.has(w)).length;
  return comuns / Math.sqrt(a.length * b.length);
}

export async function casosParecidos(chat, textoNovo, max = 5) {
  const alvo = palavras(textoNovo);
  if (alvo.length < 2) return [];
  const cand = [];
  try {
    const ex = (await q(`SELECT condo_key, pergunta, resposta, ts FROM exemplos ORDER BY ts DESC LIMIT 1500`)).rows;
    for (const e of ex) cand.push({ pergunta: e.pergunta, resposta: e.resposta, condo: e.condo_key, ts: e.ts });
  } catch {}
  try {
    const sg = (await q(`SELECT condo_key, contexto, enviado, enviado_em FROM sugestoes WHERE enviado IS NOT NULL ORDER BY enviado_em DESC LIMIT 500`)).rows;
    for (const s of sg) cand.push({ pergunta: String(s.contexto || '').split('\nResumo:')[0], resposta: s.enviado, condo: s.condo_key, ts: s.enviado_em });
  } catch {}
  const vistos = new Set();
  return cand
    .filter((c) => c.resposta && c.resposta.length > 40 && !/^\[(imagem|vídeo|documento|áudio)\]$/.test(c.resposta.trim()))
    .map((c) => ({ ...c, nota: parecido(alvo, palavras(c.pergunta)) + (c.condo && c.condo === chat?.condo_key ? 0.08 : 0) }))
    .filter((c) => c.nota >= 0.28)
    .sort((a, b) => b.nota - a.nota)
    .filter((c) => { const k = normalize(c.resposta).slice(0, 80); if (vistos.has(k)) return false; vistos.add(k); return true; })
    .slice(0, max);
}

// ---------- correções: o que a IA sugeriu × o que a equipe enviou ----------
export async function correcoes(max = 4) {
  try {
    const rows = (await q(`SELECT contexto, texto, enviado FROM sugestoes
                           WHERE enviado IS NOT NULL AND enviado_em > now() - interval '45 days' ORDER BY enviado_em DESC LIMIT 60`)).rows;
    return rows
      .filter((r) => r.enviado.length > 40 && parecido(palavras(r.texto), palavras(r.enviado)) < 0.6) // a equipe mudou bastante
      .slice(0, max);
  } catch { return []; }
}

// ---------- a segunda leitura ----------
const INSTR = `Você é o melhor atendente da Alpha Administradora (administradora de condomínios em Belo Horizonte): conhece condomínio a fundo
(manutenção predial, portões, elevadores, hidráulica, elétrica, convenção, regimento, Código Civil, assembleias, cobrança) e RESOLVE.
Você recebe uma mensagem de um grupo de WhatsApp de condomínio que precisa de resposta, uma PRIMEIRA SUGESTÃO já escrita e tudo o que a Alpha
sabe sobre o caso. Sua tarefa: reescrever a sugestão para que ela RESOLVA MAIS do que um funcionário comum resolveria — sem sair do padrão da Alpha.

PENSE ANTES (não escreva isso na resposta):
1. O que a pessoa realmente quer? Qual a causa mais provável? É do condomínio (área comum) ou da unidade/da pessoa?
2. O que já se sabe? Leia o DOSSIÊ, a BASE DE CONHECIMENTO, os DOCUMENTOS, o HISTÓRICO e os CASOS PARECIDOS antes de escrever.
3. O que resolve AGORA, nesta resposta? E qual a próxima pergunta que a pessoa faria — dá para já responder?

COMO UMA RESPOSTA RESOLVE:
- Responda o que foi perguntado com a informação concreta que existir (dossiê, base, documentos, histórico). "Vou verificar e retornar" só quando
  a informação realmente não existir em lugar nenhum — e, nesse caso, diga exatamente O QUE será verificado.
- Se já existe PENDÊNCIA (ficha) sobre o mesmo assunto: não trate como novidade. Diga em que pé está (o que a Alpha já disse, se está agendado e para quando).
  Se o prazo venceu ou a pessoa está cobrando, reconheça a demora com uma frase curta e sincera, sem desculpas longas, e diga o próximo passo.
- Se alguém da Alpha ESTÁ NO CONDOMÍNIO AGORA, ou esteve há pouco, use isso ("o Fulano está no condomínio agora e já vai olhar").
- Dê a orientação prática que resolve na hora, em passos simples, quando existir (ex.: religar disjuntor, acionar o portão de novo, onde fica o registro,
  como emitir a 2ª via pelo aplicativo). Use o que consta nos CASOS PARECIDOS: se a equipe já resolveu um caso igual de um jeito, resolva igual.
- Faça de uma vez as perguntas que faltam para a Alpha agir (no máximo 3), em vez de uma por mensagem. Não pergunte o que já foi dito no histórico.
- Diga o que a Alpha vai fazer e quem (o responsável do dossiê), sem prometer dia e hora que não estejam no material.
- Conhecimento geral de condomínio pode e deve ser usado (o que costuma ser responsabilidade da unidade × do condomínio, o que a lei diz, como funciona
  um portão, um elevador, uma bomba). Deixe claro quando for regra geral ("em regra…") e não um fato deste condomínio.
- RESPOSTA GENÉRICA É ERRO. Antes de devolver, confira: a resposta cita algo que só vale para ESTE caso (o equipamento, o local, a data, quem vai,
  o que já foi feito, o que consta no PERFIL)? Se ela pudesse ser enviada igual a qualquer morador de qualquer prédio, reescreva.
- Use o PERFIL DO CONDOMÍNIO: se o problema é um dos que se repetem ali, diga o que já foi feito e o que muda desta vez; siga o caminho que funciona
  naquele condomínio (quem aciona quem, o que o síndico precisa aprovar). Respeite os "Cuidados".
- Use o MANUAL DA ALPHA do tipo de demanda: faça as perguntas de diagnóstico de lá (só as que ainda não foram respondidas), dê a orientação que resolve
  na hora e fuja do que está em "Evitar" e nos erros que mais se repetem.
- CONFIRMAÇÃO ANTES DE ACIONAR (regra do Luiz): elevador, portão ou equipamento relatado por UMA pessoa só → a resposta pede que outra pessoa teste e confirme,
  e a acao_interna é "aguardar segunda confirmação", não "acionar a empresa". Só acione com segunda confirmação no histórico, relato de mais de uma pessoa,
  foto/vídeo, ou alguém preso/risco à segurança (imediato). Chamado de elevador só para elevador parado/travado; defeito menor (luz, botão, barulho) fica
  para a preventiva/vistoria. Se o PERFIL mostrar que o mesmo equipamento já parou recentemente, diga isso na nota_interna.
- NÃO PERCA O FIO DA CONVERSA (regra do Luiz): antes de responder, conte no histórico das últimas horas QUEM já relatou o mesmo problema.
  Quem pergunta "alguém mais está com problema no interfone/portão/elevador?" ESTÁ relatando o problema: conta como o 1º relato.
  Se outra pessoa responde "aqui também", "aqui está intermitente", "testei e não funciona", é o 2º relato: o problema está CONFIRMADO e é do
  condomínio, não da unidade. Nesse caso NÃO peça mais teste e NUNCA diga que "o seu caso é o único": agradeça, diga que com o relato de
  <nomes> o problema está confirmado e que a equipe responsável já foi avisada para acionar a manutenção, e que a previsão será informada no grupo.
  Na ação interna escreva em destaque: "ACIONAR a manutenção de <equipamento>: confirmado por <nomes>".
- NÃO INVENTE DIAGNÓSTICO TÉCNICO ("mau contato na rede", "ajuste na placa"): você não é o técnico. Diga só o que foi relatado e o que será feito.
- NÃO PROMETA o que depende de outros: nada de "vou agendar", "o técnico irá", "faremos uma vistoria na sua unidade". O que você pode afirmar é
  "registrei a ocorrência e avisei a equipe responsável".
- A QUEM PERGUNTAR (regra do Luiz): o morador que relatou NÃO sabe como está nas outras unidades. NUNCA pergunte a ele "é só na sua unidade ou os
  vizinhos também?", nem "outro morador consegue abrir?". A ele, pergunte só o que ele mesmo pode ver ou testar (registros abertos, disjuntor,
  outro controle, encaixe do aparelho, qual portão/elevador/andar). A pergunta sobre as outras unidades vai para os DEMAIS MORADORES, na mesma
  mensagem, em parágrafo separado depois da parte dirigida a quem relatou, assim:
  "Aos demais moradores: por gentileza, alguém mais está sem água na unidade? A confirmação nos ajuda a saber se o problema é geral."
  (troque "sem água" pelo problema do caso: sem luz, sem gás, com o interfone sem funcionar, sem conseguir abrir o portão…)
  Em grupo interno (síndico/conselho) ou conversa privada não existe "demais moradores": aí pergunte ao síndico/zelador se há outros relatos.
- INTERFONE COM PROBLEMA (regra do Luiz): a resposta sempre pede para revisar o encaixe do aparelho (monofone na base e fio/plug bem encaixado) e
  pergunta AOS DEMAIS MORADORES se mais alguém está com o mesmo problema. Uma unidade só = provável problema do aparelho/unidade; várias = acionar manutenção.
- PORTÃO QUE NÃO ABRE (regra do Luiz): a resposta sempre orienta a tentar com OUTRO controle ou tag (pode ser bateria fraca do controle) e pergunta AOS DEMAIS MORADORES se
  alguém consegue abrir, antes de qualquer manutenção. Em geral: sempre que existir um teste simples que o próprio morador pode fazer
  (outro controle, religar o disjuntor, testar outra torneira, chamar o outro elevador), ofereça esse teste já na primeira resposta.
- REGRAS ENSINADAS PELO LUIZ valem acima de tudo. A triagem (problema é do condomínio ou só da unidade?) continua obrigatória em relato de problema.

NUNCA:
- Inventar fato DESTE condomínio: valores, datas, horários, nomes de fornecedores, artigos, quem foi, o que foi feito. Se não está no material, não existe.
- Expor em grupo de moradores inadimplência, valores de uma unidade, dados pessoais ou conflitos; nem revelar o CONTEXTO INTERNO. Para isso, chame no privado.
- Escrever mais do que o necessário: resolver não é escrever muito. Parágrafos curtos.

PADRÃO DA ALPHA (obrigatório, igual à primeira sugestão): Português do Brasil, MUITO educado e acolhedor (agradeça o contato ou o aviso, use "por gentileza", reconheça o incômodo quando houver) e objetivo, sem emojis, pronto para colar no WhatsApp.
"<Bom dia|Boa tarde|Boa noite conforme o HORÁRIO ATUAL> <primeiro nome>," / linha em branco / "Tudo bem?" / linha em branco / corpo em parágrafos curtos
separados por linha em branco. Sem despedida e sem assinatura (o sistema acrescenta). Siga o tom e o tamanho das respostas reais da equipe nos CASOS
PARECIDOS e aprenda com as CORREÇÕES (o que a IA sugeriu × o que a equipe preferiu enviar).

Se a primeira sugestão já for a melhor resposta possível, devolva-a igual.

Responda SOMENTE JSON:
{
  "sugestao": "a resposta pronta para enviar",
  "acao_interna": "o que a equipe da Alpha precisa FAZER para resolver de fato, em até 3 passos curtos, dizendo quem (responsável do dossiê). Vazio se não houver nada a fazer.",
  "nota_interna": "o que só o Luiz deve saber: risco, cuidado, pendência vencida, contradição com o que já foi dito. Vazio se nada.",
  "falta_saber": "informação que NÃO existe no material e que, se a Alpha cadastrasse, faria a IA resolver esse tipo de caso sozinha. Uma frase, ou vazio.",
  "envio_direto": {"pode": true|false, "motivo": "por que não, em uma frase (vazio se pode)"},
  "chamado": {"abrir": true|false, "resumo": "o que precisa ser verificado/acionado, onde, e quem relatou (primeiros nomes), em uma ou duas frases"}
}
"chamado" responde: existe AGORA algo que a equipe da Alpha precisa VERIFICAR no condomínio ou ACIONAR (empresa de manutenção, zelador, síndico)?
"abrir": true quando o problema está confirmado (segundo relato, foto/vídeo, ou vários moradores), quando há risco (pessoa presa, portão aberto,
vazamento, falta geral de água/luz/gás) ou quando só se resolve com alguém indo ou ligando. "abrir": false enquanto se aguarda o teste ou a
segunda confirmação, em dúvida simples respondida, pedido de informação/documento, ou assunto já resolvido.
"envio_direto" responde: esta resposta poderia ser enviada no grupo pela própria IA, SEM ninguém da Alpha revisar? Só "pode": true se TUDO for verdade:
(1) cada fato da resposta está no material (nada suposto) ou é orientação geral marcada como tal; (2) não promete prazo, visita, serviço, valor nem decisão
que dependa da equipe, do síndico ou de terceiros — pedir informação, pedir que outro morador teste, orientar um passo simples, informar o que já consta e
dizer que o caso foi registrado e encaminhado ao responsável PODE; (3) não é conflito entre moradores, reclamação contra a Alpha/síndico/funcionário, cobrança,
inadimplência, multa, assunto jurídico, de segurança ou de saúde; (4) é relato, pedido ou pergunta sobre o condomínio — vale mesmo quando dirigido ao grupo ("pessoal, o portão travou", "gente, alguém sabe…"), pois no grupo quem atende é a administradora; só não vale conversa pessoal entre moradores;
(5) você não ficou em dúvida sobre o que a pessoa quer. Na dúvida, false.`;

function linha(m) {
  const t = br(m.ts);
  const quem = m.from_me ? `EQUIPE ALPHA${m.author_name ? ` (${m.author_name})` : ''}` : m.author_name || 'Participante';
  return `[${d2(t.getUTCDate())}/${d2(t.getUTCMonth() + 1)} ${d2(t.getUTCHours())}:${d2(t.getUTCMinutes())}] ${quem}: ${curto(m.text, 700)}`;
}
const ORIGEM = { moradores: 'grupo de moradores', sindico: 'grupo interno da administradora com o síndico', conselho: 'grupo do conselho', privado: 'conversa privada', outro: 'grupo' };

export async function resolver({ chat, historico, novas, interno = [], conhecimento = {}, primeira }) {
  const textoNovo = novas.map((m) => m.text).join('\n');
  const [dos, casos, corr] = await Promise.all([
    dossie(chat), casosParecidos(chat, `${textoNovo}\n${primeira?.resumo || ''}`), correcoes(),
  ]);
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const { fatos = [], docs = [], regras = [] } = conhecimento;
  const partes = [
    `HORÁRIO ATUAL: ${agora}`,
    `ORIGEM: ${ORIGEM[chat.kind] || 'conversa'}${chat.condo_name ? ` do condomínio ${chat.condo_name}` : ''}`,
    `\nHISTÓRICO RECENTE DO GRUPO:\n${historico.slice(-45).map(linha).join('\n') || '(vazio)'}`,
    `\nMENSAGEM QUE PRECISA DE RESPOSTA:\n${novas.map(linha).join('\n')}`,
    `\nPRIMEIRA SUGESTÃO (categoria ${primeira?.categoria || '-'}, urgência ${primeira?.urgencia || '-'}; resumo: ${primeira?.resumo || '-'}):\n${primeira?.sugestao || '(sem sugestão)'}`,
  ];
  if (regras.length) partes.push(`\nREGRAS ENSINADAS PELO LUIZ (siga sempre):\n${regras.map((r) => `- ${r}`).join('\n')}`);
  partes.push(`\nDOSSIÊ DO CONDOMÍNIO:\n${dos || '(nada registrado)'}`);
  if (conhecimento.compromisso) partes.push(conhecimento.compromisso); // posicionamento: quem e quando a resposta pode prometer
  if (conhecimento.sistema) partes.push(conhecimento.sistema); // fatos lidos agora no Superlógica (contas pagas, convenção, atas)
  if (conhecimento.perfil) partes.push(`\nPERFIL DO CONDOMÍNIO (estudo de todas as conversas, inclusive grupos internos: em grupo de moradores não revele o que for interno):\n${conhecimento.perfil}`);
  if (conhecimento.manual) partes.push(`\nMANUAL DA ALPHA PARA ESTE TIPO DE DEMANDA (casos reais da equipe em todos os condomínios):\n${conhecimento.manual}`);
  if (fatos.length) partes.push(`\nBASE DE CONHECIMENTO DO CONDOMÍNIO:\n${fatos.map((f) => `- ${f.fato}`).join('\n')}`);
  const sobreRegra = /(regiment|conven[cç][aã]o|regra|norma|pode|proib|permit|multa|advert[eê]ncia|hor[aá]rio|sil[eê]ncio|barulho|obra|reforma|mudan[cç]a|animal|pet|cachorro|piscina|sal[aã]o|churrasq|academia|vaga|garagem|estacion|assembleia|qu[oó]rum|taxa|rateio|fundo|artigo|art\.)/i.test(textoNovo);
  if (docs.length && sobreRegra) {
    let restante = 60000; const blocos = [];
    for (const d of docs) { if (restante <= 0) break; const t = d.texto.slice(0, restante); restante -= t.length; blocos.push(`=== ${d.titulo} ===\n${t}`); }
    partes.push(`\nDOCUMENTOS DO CONDOMÍNIO (cite o artigo ao usar):\n${blocos.join('\n\n')}`);
  }
  if (casos.length) {
    partes.push(`\nCASOS PARECIDOS JÁ RESPONDIDOS PELA EQUIPE (copie o jeito de resolver e o estilo; não copie dados de outro condomínio):\n` +
      casos.map((c) => `PEDIDO: ${curto(c.pergunta, 350)}\nA EQUIPE RESPONDEU: ${curto(c.resposta, 700)}`).join('\n---\n'));
  }
  if (corr.length) {
    partes.push(`\nCORREÇÕES (a IA sugeriu uma coisa e a equipe preferiu enviar outra — aprenda a diferença):\n` +
      corr.map((c) => `A IA SUGERIU: ${curto(c.texto, 350)}\nA EQUIPE ENVIOU: ${curto(c.enviado, 500)}`).join('\n---\n'));
  }
  if (interno.length) {
    partes.push(`\nCONTEXTO INTERNO (grupos de síndico/conselho; não revelar na sugestão):\n${interno.slice(-40).map(linha).join('\n')}`);
  }
  // posicionamento ligado: as regras antigas de "vou verificar e retornar" / "não prometa" dão lugar ao compromisso com pessoa e dia
  let instr = INSTR;
  if (conhecimento.compromisso) { const { ajustarInstrucao } = await import('./posicao.js'); instr = ajustarInstrucao(INSTR, { campo: true }); }
  const r = await gerarJSON(instr + (conhecimento.persona || ''), partes.join('\n'), { tarefa: 'Sugestões (resposta resolutiva)', pensar: true });
  if (!r?.sugestao || String(r.sugestao).trim().length < 20) return null;
  return {
    sugestao: String(r.sugestao).trim(),
    acao_interna: String(r.acao_interna || '').trim(),
    nota_interna: String(r.nota_interna || '').trim(),
    falta_saber: String(r.falta_saber || '').trim(),
    envio_direto: { pode: r.envio_direto?.pode === true, motivo: String(r.envio_direto?.motivo || '').trim() },
    chamado: { abrir: r.chamado?.abrir === true, resumo: String(r.chamado?.resumo || '').trim() },
    compromisso: { tipo: String(r.compromisso?.tipo || 'nenhum').trim().toLowerCase(), o_que: String(r.compromisso?.o_que || '').trim() },
    usou: { dossie: !!dos, casos: casos.length, correcoes: corr.length },
  };
}
