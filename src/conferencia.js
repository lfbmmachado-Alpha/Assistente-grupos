// CONFERÊNCIA DA RESOLUÇÃO (pedido do Luiz, 29/12/2026).
// A apuração só dá um chamado como RESOLVIDO quando a ENTREGA FINAL aconteceu e há prova disso nas mensagens — e também não deixa
// aberto o que a equipe já entregou. É uma segunda leitura, ocorrência por ocorrência, com a linha do tempo completa, as visitas da
// equipe e as últimas mensagens do grupo. Os critérios saíram da revisão dos 423 chamados apurados de 21 a 29/12 e das correções do gestor.
// Grava só nas colunas ver_* de aud_ocorrencias (ambiente da apuração): a leitura pelos eventos continua guardada, nada é apagado, e a
// correção do gestor (!apuracao corrigir) vale sobre as duas. Não altera fichas, prompts nem respostas da Ana, e não escreve em grupo algum.
// Desligar: !apuracao conferencia desligar
import { pool } from './db.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';
import { fmtC, rotulo, AUTOMATICA } from './auditoria.js';
import { daAlpha } from './demandas.js';
import { dados, marcarEquipe, INICIO } from './apuracao.js';

const q = (sql, p) => pool.query(sql, p);
const DIA = 86400000;
const limpo = (s, n = 220) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const DECISOES = ['resolvida', 'pendente', 'sem_atuacao', 'duvida'];
const TIPOS = ['servico', 'conduta', 'informacao', 'pontual', 'fora_alcada', 'aviso', 'decisao'];
const DEPENDE = ['alpha', 'terceiros', 'aprovacao', 'morador'];
const FINAIS = ['Resolvida', 'Sem necessidade de atuação'];
const POR_CHAMADA = 8;      // ocorrências por chamada à IA
const CONDOS_POR_CHAMADA = 4; // condomínios diferentes na mesma chamada, no máximo
const EM_PARALELO = 3;      // chamadas simultâneas
const PONTUAL_PASSOU = 36 * 3600 * 1000; // situação de momento sem ninguém voltar ao assunto: considera que passou depois de 36 horas

export const INSTR_CONF = `Você é o conferente final da apuração de pendências da Alpha Administradora (administradora de condomínios).
Recebe OCORRÊNCIAS de um ou mais condomínios (cada condomínio no seu bloco), cada uma com a linha do tempo real (mensagens do grupo de WhatsApp
ligadas a ela, em ordem), as visitas da equipe ao prédio e as últimas mensagens do grupo daquele condomínio.
Para cada ocorrência decida UMA coisa: a ENTREGA FINAL já aconteceu?
Pense como um síndico profissional experiente e justo: nem burocrata que exige confirmação formal de tudo, nem apressado que dá baixa em promessa.
As etiquetas entre colchetes ([resolucao], [compromisso]…) e a "situação pela leitura automática" vêm de uma leitura anterior e PODEM ESTAR
ERRADAS: decida pelo TEXTO das mensagens.

PASSO 1 — ENTREGA FINAL: o que precisa existir para o morador não ter mais o problema. Depende do TIPO do chamado:
 a) "servico": conserto, troca, instalação, compra de item, limpeza, dedetização, jardinagem, obra, cadastro ou configuração, entrega de objeto.
    Entrega final = serviço EXECUTADO, item INSTALADO e funcionando, objeto ENTREGUE.
    NÃO resolvem (são etapas): comprou ou autorizou a compra; pediu, recebeu ou enviou orçamento; acionou, agendou ou aguarda técnico, prestador,
    peça ou material; fez vistoria e identificou o que precisa; "vou verificar", "vou providenciar", "na próxima visita"; reparo provisório com o
    definitivo pendente; serviço "em andamento" sem notícia de conclusão.
 b) "conduta": comportamento ou rotina de PESSOAS (funcionária da limpeza que deixou a porta aberta, plantas sem rega, barulho, carro ou objeto em
    lugar indevido, lixo fora do dia, prestador que veio sem agendar). Entrega final = a equipe ORIENTOU, NOTIFICOU ou CONVERSOU com quem causa o
    problema, ou enviou o comunicado aos moradores. Feito isso está resolvida, mesmo que a equipe diga "vamos acompanhar" e sem esperar confirmação
    do morador: se acontecer de novo, será outro chamado. Só PROMETER que vai falar ou cobrar ainda não resolve.
    Como separar de "servico": se há algo físico para fazer AGORA (lixo acumulado para recolher, sujeira para limpar, entulho para tirar), é
    serviço e só resolve quando foi feito; se o problema é o comportamento dali para a frente (fechar a porta, cumprir o horário, regar na
    rotina, não estacionar ali), é conduta e resolve com a orientação dada.
 c) "informacao": dúvida, pedido de informação, de documento, de 2ª via ou de andamento. Entrega final = resposta DADA ou documento ENVIADO (no
    grupo, ou a equipe dizendo que enviou no privado). "Vou verificar e retorno" não resolve. Pergunta sobre o andamento de algo que depende de
    terceiros (advogado, construtora, concessionária) está resolvida quando a equipe informou o andamento ou encaminhou o que lhe cabia.
 d) "pontual": situação de momento que acaba sozinha (mudança em curso, portão ou porta aberta naquele momento, carro parado naquela hora, pessoa
    presa ou trancada, barulho daquele dia, falta de luz ou de água da concessionária, encomenda). Entrega final = a situação PASSOU: alguém
    confirmou, OU já se passaram 2 dias ou mais sem ninguém voltar ao assunto, OU a equipe esteve no condomínio depois. Atenção: defeito que
    continua existindo (portão que falha, vazamento, infiltração, lâmpada queimada, interfone mudo) NÃO é pontual: silêncio não conserta defeito.
 e) "fora_alcada": não cabe ao condomínio nem à administradora (problema interno de UMA unidade; equipamento individual do apartamento — no
    condomínio Renascença o portão de garagem é individual de cada apartamento; serviço público; vizinho ou comércio externo; assunto entre
    moradores). Use "sem_atuacao" (ou "resolvida" quando a equipe atuou e esclareceu).
 f) "aviso": comunicado ou serviço de rotina que a própria equipe anunciou, sem reclamação de morador. Só informativo e já enviado →
    "sem_atuacao". Serviço de rotina com data (jardinagem, dedetização, limpeza de caixa, manutenção do elevador): "resolvida" quando a equipe
    informou a execução, ou quando a data anunciada já passou há 2 dias ou mais sem reclamação; se a data ainda não chegou, "pendente" com
    depende_de "terceiros". Item recolhido para devolver depois (extintores para recarga): "pendente" até a devolução.
 g) "decisao": depende de aprovação (orçamento a aprovar, enquete, assembleia, síndico). "pendente" com depende_de "aprovacao" até decidirem.
    Mera sugestão de melhoria entre moradores, sem pedido concreto à administração → "sem_atuacao".

PASSO 2 — PROVA. Procure nas mensagens a prova da entrega final. Vale: a equipe dizendo que fez, concluiu, instalou, trocou, enviou, orientou ou
conversou; foto ou vídeo do serviço pronto; morador confirmando que o problema acabou; morador dizendo que resolveu sozinho ou que foi engano.
NÃO vale: agradecimento do morador a uma promessa ou a uma resposta ("obrigada", "ok, aguardo"); vistoria genérica ("portão ok") quando a
ocorrência é sobre outro item; ausência de novas reclamações em defeito que continua existindo.
Copie em "evidencia" o trecho LITERAL da mensagem (até 120 caracteres, sem alterar nada) e em "msg" o [id] dessa mensagem. A prova deve vir da
linha do tempo da própria ocorrência ou das últimas mensagens do grupo do MESMO condomínio. Sem prova da entrega final, NÃO é "resolvida".

PASSO 3 — DECISÃO:
 "resolvida"   = a entrega final aconteceu (com prova) ou, no tipo pontual, a situação passou;
 "pendente"    = ainda falta a entrega final. Informe "falta" = a próxima providência concreta, começando por verbo ("Instalar o ombrelone já
                 comprado", "Confirmar a visita do técnico da fechadura") e depende_de = "alpha" (a equipe precisa agir), "terceiros" (técnico,
                 fornecedor, peça a chegar, concessionária, prefeitura), "aprovacao" (síndico, moradores, assembleia, orçamento a aprovar) ou
                 "morador" (o morador ficou de fazer ou enviar algo);
 "sem_atuacao" = não exige, ou não exige mais, nada da gestão: fora da alçada, só informativo, assunto entre moradores, engano;
 "duvida"      = as mensagens não permitem decidir (a equipe disse que trataria no privado ou por telefone; mensagem incompleta; só imagem sem
                 texto). Diga em "motivo" o que falta saber. Prefira "duvida" a chutar.

EQUILÍBRIO — os dois erros são igualmente graves. Casos reais desta carteira:
 FECHAR CEDO DEMAIS (não faça):
 - "Falta de ombrelone": equipe pesquisou opções e a compra foi autorizada (ou o item foi comprado), mas não está instalado → pendente, falta instalar.
 - "Lâmpadas da garagem": kit comprado, aguardando chegar → pendente, depende de terceiros.
 - "Caixa de correspondência": comprada, aguardando entrega para instalar → pendente.
 - "Porta de vidro travada": vistoria feita, precisa de profissional para a fechadura → pendente.
 - "Baratas, pedido de dedetização": "vou contatar a conservadora" → pendente.
 - "Portão lento e com ruído": "registramos e vamos verificar" e a moradora agradece → pendente (agradecer promessa não é prova).
 - "Orçamento do elevador": "estamos cobrando a empresa" → pendente, depende de terceiros.
 - "Entulho no pátio": equipe assumiu encaminhar a caçamba e verificar a programação → pendente.
 - "Agendar assembleia": "estamos alinhando a agenda, provavelmente em janeiro" → pendente até a data ser marcada e informada.
 - "Lâmpadas trocadas, falta testar o sensor à noite" → pendente: com vários itens, só resolve quando TODOS foram entregues.
 DEIXAR ABERTO SEM NECESSIDADE (não faça):
 - "Porta dos fundos aberta depois da limpeza": equipe contatou a empresa de limpeza e orientou a conferir os portões → resolvida (conduta).
 - "Plantas sem rega": pedido enviado à conservadora sobre a rotina de rega → resolvida (conduta).
 - "Barulho do salão do vizinho": funcionário conversou com o morador e alinhou o contato com o síndico vizinho → resolvida (conduta).
 - "Objetos nas vagas" ou "descarte irregular de lixo": comunicado enviado aos moradores → resolvida (conduta).
 - "Cobrança de taxa extra": a equipe explicou o histórico e o período da cobrança → resolvida (informação).
 - "Andamento da ação judicial e procuração": a equipe respondeu e encaminhou a procuração; o resto é com o advogado → resolvida (informação).
 - "Ajuda com o portão durante a mudança", dias atrás, e a equipe já esteve no prédio depois → resolvida (pontual).
 - "Portão da garagem aberto" naquele dia e ninguém voltou ao assunto → resolvida (pontual).
 - "Resistência do chuveiro queimando": só numa unidade, os demais dizem que nunca tiveram → sem_atuacao (interno da unidade).
 - "Encomenda esquecida" que a própria moradora disse ser assunto interno → sem_atuacao.
 - "Veneno para rato": comprado E aplicado → resolvida (o serviço foi executado).
 - "Água acumulada na garagem": funcionário foi ao local, não encontrou água e informou no grupo → resolvida (verificou e respondeu).
 OUTRAS REGRAS:
 - Reclamação ou cobrança de morador DEPOIS da suposta resolução derruba a resolução: decida "pendente".
 - Se outra ocorrência ABERTA do mesmo condomínio trata do mesmo problema (ex.: "fechadura da porta de vidro" aguardando técnico), a mais antiga
   também não está resolvida.
 - As "últimas mensagens do grupo" servem de contexto: se trouxerem a prova ou uma nova cobrança sobre a ocorrência, use (cite o [id]).
 - Decida só pelo que está escrito. Não invente fatos, nomes nem datas.

Responda SOMENTE JSON, com um item para CADA ocorrência recebida:
{"itens":[{"id":0,"tipo":"servico|conduta|informacao|pontual|fora_alcada|aviso|decisao","entrega_final":"","decisao":"resolvida|pendente|sem_atuacao|duvida","msg":"","evidencia":"","falta":"","depende_de":"alpha|terceiros|aprovacao|morador","motivo":"1 frase curta"}]}`;

async function referenciasDoGestor(execId) {
  const r = (await q(`SELECT condo_nome, titulo, man_classe, man_nota FROM aud_ocorrencias WHERE exec = $1 AND man_em IS NOT NULL AND man_classe IS NOT NULL AND man_nota IS NOT NULL ORDER BY man_em DESC LIMIT 20`, [execId])).rows;
  if (!r.length) return '';
  return '\n\nDECISÕES RECENTES DO GESTOR (referência de critério para casos parecidos; não copie cegamente):\n' +
    r.map((x) => `- "${x.titulo}" (${x.condo_nome}) → ${x.man_classe}. Motivo: ${x.man_nota}`).join('\n');
}

const dm = (d) => fmtC(d).slice(0, 5);
const quemEv = (e) => (e.de === 'morador' ? `MORADOR (${e.autor || '?'})` : e.de === 'ia' ? 'ASSISTENTE VIRTUAL (Ana)' : `EQUIPE ALPHA (${e.autor || 'Equipe'})`);

// monta a entrada de um lote (ocorrências de um ou mais condomínios, cada condomínio no seu bloco) e devolve também o que foi mostrado,
// para as travas do código (prova ao pé da letra, cobrança depois da prova, providência assumida pela equipe)
async function montar(ex, lote, antes, porId) {
  const ids = lote.map((o) => o.id);
  const evs = (await q(`SELECT e.id, e.ocorrencia, e.msg_id, e.quando, e.autor, e.de, e.tipo, e.texto, e.msg_texto, e.evidencia, m.text AS texto_msg
    FROM aud_eventos e LEFT JOIN messages m ON m.id = e.msg_id WHERE e.exec = $1 AND e.ocorrencia = ANY($2) ORDER BY e.quando, e.id`, [ex.id, ids])).rows;
  const textos = new Map();           // msg_id → { texto, quando }
  const linhasDe = new Map();         // ocorrência → linhas
  const cobrancas = new Map();        // ocorrência → datas de cobrança/reforço de morador
  const assumiu = new Set();          // ocorrências em que a equipe assumiu providência (compromisso, técnico, agendamento, execução)
  const provaLeitura = new Map();     // ocorrência → trecho de prova já validado pela leitura (evento de resolução)
  const recentesDe = new Map();       // condomínio → ids das últimas mensagens do grupo mostradas
  const vistos = new Map();
  for (const e of evs) {
    const chave = `${e.ocorrencia}|${e.msg_id}`;
    if (e.de !== 'morador' && ['compromisso', 'encaminhamento_terceiro', 'agendamento', 'execucao', 'aguarda_aprovacao'].includes(e.tipo)) assumiu.add(e.ocorrencia);
    if (['resolucao', 'confirmacao_morador'].includes(e.tipo) && e.evidencia) provaLeitura.set(e.ocorrencia, { trecho: e.evidencia, quando: e.quando });
    if (['cobranca', 'reforco'].includes(e.tipo) && e.de === 'morador') { if (!cobrancas.has(e.ocorrencia)) cobrancas.set(e.ocorrencia, []); cobrancas.get(e.ocorrencia).push(new Date(e.quando)); }
    if (vistos.has(chave)) { vistos.get(chave).tipos.push(e.tipo); continue; }
    const texto = limpo(e.texto_msg || e.msg_texto || e.texto, 500);
    const linha = { id: e.msg_id, quando: e.quando, quem: quemEv(e), tipos: [e.tipo], texto };
    vistos.set(chave, linha);
    textos.set(String(e.msg_id), { texto, quando: e.quando });
    if (!linhasDe.has(e.ocorrencia)) linhasDe.set(e.ocorrencia, []);
    linhasDe.get(e.ocorrencia).push(linha);
  }
  const bloco = (o) => {
    const i = porId.get(o.id);
    let l = linhasDe.get(o.id) || [];
    if (l.length > 40) l = [...l.slice(0, 5), { id: '…', quando: l[5].quando, quem: '', tipos: ['…'], texto: `(${l.length - 40} mensagens do meio omitidas)` }, ...l.slice(-35)];
    return `=== id=${o.id} · aberta ${fmtC(o.aberta_em)} por ${o.aberta_pela_equipe ? 'iniciativa da EQUIPE' : 'MORADOR'}${o.aberta_por ? ` (${o.aberta_por})` : ''} · situação pela leitura automática: ${i?.leitura || i?.classe || '?'}` +
      `${i?.corrigida ? ` · decisão do gestor: ${i.classe} (${limpo(i.justificativa.replace(/^Corrigido pelo gestor:?\s*/, ''), 120) || 'sem nota'})` : ''}\ntítulo: ${o.titulo}\njá feito (leitura): ${o.ja_realizado || '—'} · falta (leitura): ${o.proxima_acao || '—'}\nlinha do tempo:\n` +
      (l.length ? l.map((x) => `[${x.id}] ${fmtC(x.quando)} ${x.quem} [${[...new Set(x.tipos)].join(', ')}]: ${x.texto}`).join('\n') : '(sem mensagens ligadas)');
  };
  const partes = [];
  for (const condoKey of [...new Set(lote.map((o) => o.condo_key))]) {
    const doCondo = lote.filter((o) => o.condo_key === condoKey);
    let visitas = '';
    try {
      visitas = (await q(`SELECT entrada, vistoriador FROM visitas WHERE condo_key = $1 AND entrada >= $2 ORDER BY entrada LIMIT 30`, [condoKey, INICIO])).rows
        .map((v) => `${dm(v.entrada)} ${v.vistoriador || ''}`.trim()).join('; ');
    } catch { /* sem a tabela de visitas a conferência segue só com as mensagens */ }
    let recentes = [];
    try {
      const chats = (await q(`SELECT jid FROM chats WHERE condo_key = $1 AND kind IN ('moradores','sindico','conselho')`, [condoKey])).rows.map((r) => r.jid);
      const desde = new Date(Math.max(INICIO.getTime(), Date.now() - 3 * DIA));
      recentes = (await q(`SELECT id, ts, author_jid, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts DESC LIMIT 30`, [chats, desde])).rows
        .filter((m) => !textos.has(String(m.id))).reverse();
      await marcarEquipe(recentes);
      recentes = recentes.filter((m) => !(daAlpha(m) && AUTOMATICA.test(m.text)));
      for (const m of recentes) textos.set(String(m.id), { texto: limpo(m.text, 500), quando: m.ts });
    } catch (e) { console.error('[conferência] mensagens recentes', e.message); recentes = []; }
    recentesDe.set(condoKey, recentes.map((m) => String(m.id)));
    const outras = antes.itens.filter((i) => i.condo_key === condoKey && !ids.includes(i.id) && !FINAIS.includes(i.classe)).slice(0, 20);
    partes.push(`##### CONDOMÍNIO: ${doCondo[0].condo_nome}\nVisitas da equipe a este condomínio desde 21/12: ${visitas || 'nenhuma registrada'}.\n\nOCORRÊNCIAS PARA CONFERIR:\n` +
      doCondo.map(bloco).join('\n\n') +
      `\n\nOUTRAS OCORRÊNCIAS ABERTAS DESTE CONDOMÍNIO (só para comparar; não decida sobre elas):\n${outras.length ? outras.map((i) => `id=${i.id} [${i.classe}] ${i.problema}`).join('\n') : '(nenhuma)'}` +
      `\n\nÚLTIMAS MENSAGENS DO GRUPO DESTE CONDOMÍNIO (contexto; podem tratar de outros assuntos):\n${recentes.length ? recentes.map((m) => `[${m.id}] ${fmtC(m.ts)} ${rotulo(m)}: ${limpo(m.text, 200)}`).join('\n') : '(nada nos últimos dias)'}`);
  }
  const entrada = `Agora: ${fmtC(new Date())}. ${partes.length > 1 ? `São ${partes.length} condomínios diferentes: não misture as conversas de um com as do outro.` : ''}\n\n${partes.join('\n\n')}`;
  return { entrada, textos, linhasDe, cobrancas, assumiu, provaLeitura, recentesDe };
}

// Confere a prova: o trecho citado precisa existir, ao pé da letra, na mensagem citada, na linha do tempo da PRÓPRIA ocorrência ou nas
// últimas mensagens do grupo. Trecho que só aparece na conversa de outra ocorrência não vale (a não ser que a IA cite aquela mensagem).
// Tolera corte ou pequeno erro de cópia: bastam 5 palavras seguidas iguais (ou o trecho inteiro, se for curto).
function provar(x, textos, linhas, recentesIds) {
  const ev = normalize(limpo(x.evidencia, 160));
  if (ev.length < 4) return null;
  const pal = ev.split(' ');
  const janelas = pal.length <= 5 ? [ev] : pal.slice(0, pal.length - 4).map((_, k) => pal.slice(k, k + 5).join(' '));
  const tem = (id) => { const t = textos.get(String(id)); if (!t) return null; const n = normalize(t.texto); return janelas.some((j) => n.includes(j)) ? t : null; };
  if (x.msg && tem(x.msg)) return tem(x.msg);
  for (const l of linhas || []) if (tem(l.id)) return tem(l.id);
  for (const id of recentesIds || []) if (tem(id)) return tem(id);
  return null;
}

// Confere as ocorrências. Sem opções: só as que mudaram (mensagem nova ou nunca conferidas). { tudo: true }: todas. { ids: [...] }: só essas.
// Quem chama já segura a trava da apuração (ver conferir/recalibrar/atualizar em apuracao.js).
export async function executar({ ex, tudo = false, ids = null } = {}) {
  const antes = await dados();
  const vazio = { conferidas: 0, chamadas: 0, falhas: 0, reabertas: [], resolvidas: [], semAtuacao: [], duvidas: [] };
  if (!antes) return vazio;
  const porId = new Map(antes.itens.map((i) => [i.id, i]));
  const ocs = (await q(`SELECT o.*, (SELECT MAX(e.id) FROM aud_eventos e WHERE e.exec = o.exec AND e.ocorrencia = o.id) AS max_ev FROM aud_ocorrencias o
    WHERE o.exec = $1 AND COALESCE(o.necessidade, 'sim') <> 'nao' AND COALESCE(o.tipo, 'demanda') <> 'descartada' AND o.status <> 'cancelado_improcedente' ORDER BY o.id`, [ex.id])).rows;
  const agora = Date.now();
  const alvo = ocs.filter((o) => {
    const i = porId.get(o.id);
    if (!i || !o.max_ev) return false;
    if (i.corrigida && FINAIS.includes(i.classe)) return false;                       // decisão final do gestor não se confere
    if (ids) return ids.includes(o.id);
    if (tudo) return true;
    if (!o.ver_em || (o.ver_ult_ev || 0) < o.max_ev) return true;                     // nunca conferida, ou chegou mensagem nova
    // situação de momento ou serviço de rotina anunciado, ainda abertos: reconfere uma vez por dia (o tempo passa, a equipe visita)
    return ['pontual', 'aviso'].includes(o.ver_tipo) && o.ver_decisao === 'pendente' && agora - new Date(o.ver_em).getTime() > 20 * 3600 * 1000;
  });
  if (!alvo.length) return vazio;
  // lotes de até 8 ocorrências: cada condomínio fica junto; condomínios com poucas ocorrências dividem a mesma chamada (até 4 por chamada)
  const porCondo = new Map();
  for (const o of alvo) { if (!porCondo.has(o.condo_key)) porCondo.set(o.condo_key, []); porCondo.get(o.condo_key).push(o); }
  const lotes = [];
  let atual = [], condosNoLote = 0;
  for (const g of [...porCondo.values()].sort((a, b) => b.length - a.length)) {
    for (let i = 0; i < g.length; i += POR_CHAMADA) {
      const parte = g.slice(i, i + POR_CHAMADA);
      if (atual.length && (atual.length + parte.length > POR_CHAMADA || condosNoLote >= CONDOS_POR_CHAMADA)) { lotes.push(atual); atual = []; condosNoLote = 0; }
      atual.push(...parte); condosNoLote++;
    }
  }
  if (atual.length) lotes.push(atual);
  const refs = await referenciasDoGestor(ex.id);
  let chamadas = 0, falhas = 0;
  const feitas = new Set();
  const conferirLote = async (lote) => {
    const { entrada, textos, linhasDe, cobrancas, assumiu, provaLeitura, recentesDe } = await montar(ex, lote, antes, porId);
    const r = await gerarJSON(INSTR_CONF + refs, entrada, { tarefa: 'Apuração: conferência da resolução', pensar: true });
    chamadas++;
    for (const x of r?.itens || []) {
      const o = lote.find((y) => y.id === Number(x?.id));
      if (!o || !DECISOES.includes(x.decisao) || feitas.has(o.id)) continue;
      let dec = x.decisao;
      const tipo = TIPOS.includes(x.tipo) ? x.tipo : null;
      let motivo = limpo(x.motivo);
      let falta = limpo(x.falta, 200);
      let prova = provar(x, textos, linhasDe.get(o.id), recentesDe.get(o.condo_key));
      let trecho = prova ? limpo(x.evidencia, 160) : '';
      const cobr = cobrancas.get(o.id) || [];
      if (dec === 'resolvida') {
        // a leitura das mensagens já tinha um trecho validado de resolução e a conferência concorda: vale essa prova
        if (!prova && provaLeitura.has(o.id)) { prova = { quando: provaLeitura.get(o.id).quando }; trecho = limpo(provaLeitura.get(o.id).trecho, 160); }
        const idade = agora - new Date(o.aberta_em).getTime();
        const semProvaPorTempo = (tipo === 'pontual' && !assumiu.has(o.id)) || (tipo === 'aviso' && o.aberta_pela_equipe); // só o que passa sozinho
        if (prova && cobr.some((d) => d > new Date(prova.quando))) { dec = 'pendente'; falta = falta || 'Dar retorno ao morador que voltou a cobrar'; motivo = `Morador voltou a cobrar depois. ${motivo}`.trim(); }
        else if (!prova && semProvaPorTempo && idade < PONTUAL_PASSOU) { dec = 'pendente'; falta = falta || 'Confirmar se a situação já passou'; } // recente: reconfere amanhã
        else if (!prova && !semProvaPorTempo) { dec = 'duvida'; motivo = `Sem prova da entrega final nas mensagens. ${motivo}`.trim(); }
      } else if (dec === 'sem_atuacao') {
        // dispensar sem prova só o que é fora da alçada, aviso ou sugestão; e nunca com morador cobrando sem resposta
        const ultEquipe = (linhasDe.get(o.id) || []).filter((l) => /^EQUIPE/.test(l.quem)).map((l) => new Date(l.quando)).pop();
        if (!['fora_alcada', 'aviso', 'decisao', 'pontual'].includes(tipo) || cobr.some((d) => !ultEquipe || d > ultEquipe)) { dec = 'duvida'; motivo = `Dispensa sem base clara. ${motivo}`.trim(); }
      }
      if (dec === 'pendente' && !falta) falta = 'Concluir e informar no grupo';
      await q(`UPDATE aud_ocorrencias SET ver_decisao = $2, ver_tipo = $3, ver_entrega = $4, ver_evidencia = $5, ver_falta = $6, ver_depende = $7, ver_motivo = $8, ver_em = now(), ver_ult_ev = $9 WHERE id = $1`,
        [o.id, dec, tipo, limpo(x.entrega_final, 200) || null, dec === 'resolvida' && trecho ? trecho : null, dec === 'pendente' ? falta : null,
          dec === 'pendente' ? (DEPENDE.includes(x.depende_de) ? x.depende_de : 'alpha') : null, limpo(motivo) || null, o.max_ev]);
      feitas.add(o.id);
    }
  };
  const fila = [...lotes];
  const trabalhador = async () => {
    while (fila.length) {
      const lote = fila.shift();
      try { await conferirLote(lote); } catch (e) { falhas++; console.error('[conferência]', [...new Set(lote.map((o) => o.condo_nome))].join(', '), e.message); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(EM_PARALELO, lotes.length) }, trabalhador));
  // o que mudou (antes × depois), para o gestor conferir
  const depois = await dados();
  const res = { ...vazio, conferidas: feitas.size, chamadas, falhas, reabertas: [], resolvidas: [], semAtuacao: [], duvidas: [] };
  for (const i of depois?.itens || []) {
    if (!feitas.has(i.id)) continue;
    const a = porId.get(i.id);
    const linha = { id: i.id, condominio: i.condominio, problema: i.problema, carteira: i.carteira, de: a?.classe || '', para: i.classe, falta: i.falta, motivo: i.justificativa };
    if (i.conf === 'duvida') res.duvidas.push(linha);
    else if (a?.classe === i.classe) continue;
    else if (i.classe === 'Resolvida') res.resolvidas.push(linha);
    else if (i.classe === 'Sem necessidade de atuação') res.semAtuacao.push(linha);
    else if (a?.classe === 'Resolvida') res.reabertas.push(linha);
  }
  return res;
}

// texto curto do resultado (grupo de sugestões e resposta de comando)
export function resumoTexto(r, { max = 20 } = {}) {
  const lin = (x, extra) => `• *${x.id}* ${x.condominio} — ${limpo(x.problema, 70)}${extra ? `\n   ↳ ${limpo(extra, 110)}` : ''}`;
  const bloco = (titulo, l, f) => (l.length ? `\n${titulo} (${l.length}):\n${l.slice(0, max).map((x) => lin(x, f(x))).join('\n')}${l.length > max ? `\n… e mais ${l.length - max} (veja na aba Apuração)` : ''}\n` : '');
  return `Conferidas: ${r.conferidas} ocorrência(s)${r.falhas ? ` · ${r.falhas} lote(s) falharam e serão conferidos na próxima leitura` : ''}.\n` +
    bloco('↩️ *Voltaram a pendente* — só tinham uma etapa feita', r.reabertas, (x) => `falta: ${x.falta}`) +
    bloco('✅ *Passaram a resolvidas* — a equipe já tinha entregue', r.resolvidas, (x) => x.motivo.replace(/^Resolvida na conferência: /, '')) +
    bloco('⚪ *Sem necessidade de atuação*', r.semAtuacao, (x) => x.motivo.replace(/^Sem atuação \(conferência\): /, '')) +
    bloco('❓ *Para você validar* — as mensagens não deixam decidir', r.duvidas, (x) => x.motivo.replace(/^Validar: /, ''));
}
