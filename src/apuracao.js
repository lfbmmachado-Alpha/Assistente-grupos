// APURAÇÃO CONTÍNUA DE PENDÊNCIAS (pedido do Luiz, 21/12/2026): começa do zero em 21/12 e segue daqui para frente.
// Usa o módulo de auditoria (tabelas aud_, só leitura das mensagens). Não altera fichas, prompts, regras nem respostas da Ana,
// e não escreve em grupo de condomínio: o resumo vai só para o grupo de sugestões e a relação fica numa página com link privado.
// A auditoria acumulada anterior (execuções 1 e 2) continua guardada, sem alteração.
import crypto from 'crypto';
import XLSX from 'xlsx';
import { pool, getSetting, setSetting } from './db.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';
import { daAlpha } from './demandas.js';
import { config } from './config.js';
import { digitos, getList, getVistoriadores } from './util.js';
import { sendToSuggestionGroup } from './util.js';
import { initAuditoria, INSTR_AUD, condominios, rotulo, gravarLote, FECHADOS, STATUS, AUTOMATICA, fmtC, proximoDiaUtil18 } from './auditoria.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000, DIA = 86400000;
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const p2 = (n) => String(n).padStart(2, '0');
const iso = (d) => (d ? br(d).toISOString().slice(0, 16).replace('T', ' ') : '');
const dmh = (d) => { if (!d) return ''; const x = br(d); return `${p2(x.getUTCDate())}/${p2(x.getUTCMonth() + 1)} ${p2(x.getUTCHours())}:${p2(x.getUTCMinutes())}`; };
export const INICIO = new Date(Date.UTC(2026, 11, 21) + OFFSET); // 21/12/2026 00:00 de Brasília

// critérios de leitura validados com a diretoria (casos 563, 569 e 534) — somados à instrução da auditoria, sem tocar na Ana
const AREAS = `administrativo = resolve-se no escritório: boletos, taxas, rateios, cobranças e financeiro, 2ª via, acesso a aplicativo ou site,
   senha e cadastro (inclusive ORIENTAR o condômino), documentos, prestação de contas, contratos, seguro, assembleia, atas, convenção e regimento.
   operacional = depende do prédio ou de quem vai até ele: portão, interfone, elevador, água, luz, vazamento, limpeza, jardinagem, obras,
   manutenção, prestadores no local, vistoria e leitura. Decida por QUEM PRECISA AGIR AGORA.`;

const CRITERIOS = `

LEIA COMO UM SÍNDICO PROFISSIONAL EXPERIENTE, não como um fiscal de formulário. Além das MENSAGENS NOVAS você recebe o CONTEXTO ANTERIOR
(mensagens já analisadas, só para entender a sequência: NÃO gere eventos para elas).
1) SEQUÊNCIA: analise a conversa em ordem, não a mensagem isolada. Se o funcionário diz que vai enviar/verificar algo e a mensagem seguinte
   (dele ou de OUTRO funcionário) entrega exatamente isso, o compromisso está CUMPRIDO: gere o evento de retorno ("atualizacao", "resposta" ou
   "resolucao") nessa mensagem seguinte.
2) RESOLUÇÃO PELO CONTEXTO: não exija mensagem formal de encerramento. Serviço executado e depois confirmado por vistoria ("portão de cima ok"),
   foto/vídeo do serviço pronto, ou morador que confirma que o problema acabou = resolvido. Quando concluir isso SEM uma mensagem que diga "resolvido",
   informe em "estado" resolvida_pelo_contexto = 1 frase com a evidência. Ausência de novas reclamações, SOZINHA, NÃO é resolução.
   Nunca use uma mensagem isolada para invalidar uma resolução que o conjunto da conversa sustenta.
3) RESPONSABILIDADE EFETIVA DA GESTÃO: assunto resolvido entre os próprios moradores em seguida (alguém trancou a grade e o vizinho já explicou
   e se desculpou; carro na vaga e o dono já respondeu), reparo INTERNO de uma unidade, ou pergunta que perdeu o sentido NÃO são demanda:
   use necessidade "nao" ao criar, ou, se a ocorrência já existe, informe em "estado" sem_atuacao = 1 frase com o motivo.
4) PENDÊNCIA É PROVIDÊNCIA CONCRETA. Para cada ocorrência tocada responda em "estado":
   ja_realizado = o que a Alpha já fez (1 frase; "" se nada);
   proxima_acao = o que EFETIVAMENTE falta fazer (1 frase concreta; "" se nada falta);
   retorno_morador = true se algum morador ainda espera uma resposta ou confirmação;
   gravidade = "alta" SOMENTE com risco ou prejuízo CONFIRMADO na conversa (prédio aberto, falta de água geral, elevador parado, pessoa presa,
     vazamento ativo, valor contestado formalmente); "media" para defeito que incomoda mas tem contorno; "baixa" para o resto. O ASSUNTO não
     define a gravidade: "portão" ou "garagem" não é alta por si só. Na dúvida, "media". REVEJA a gravidade (e a própria necessidade) a cada
     mensagem nova: se o morador esclarece que era o controle dele, um objeto colocado no lugar errado ou um engano, rebaixe para "baixa" e,
     se não sobra nada para a gestão fazer, informe sem_atuacao;
   confianca = "alta", "media" ou "baixa" (baixa quando o desfecho depende de algo que não está no grupo: telefone, conversa privada).
   Se o funcionário diz que vai tratar NO PRIVADO/particular, marque info_insuficiente = true e confianca "baixa": não é falha dele.
5) Demanda bem conduzida, com notícias recentes, NÃO é falha por ainda não estar concluída.
No JSON, cada item de "estado" passa a ter:
{"oc":"","proxima_acao":"","info_insuficiente":false,"ja_realizado":"","retorno_morador":false,"gravidade":"media","confianca":"alta","resolvida_pelo_contexto":"","sem_atuacao":"","area":"operacional","pedido":"chamado","assembleia":""}
6) ÁREA de cada ocorrência (informe sempre em "estado"):
   ${AREAS}
7) PEDIDO (informe sempre em "estado"): "duvida" = pergunta ou pedido de informação/orientação; "chamado" = problema ou serviço que exige providência.
8) ASSEMBLEIA: se o assunto depende de deliberação dos condôminos em assembleia (regra de convivência ou de uso de área comum, obra ou gasto
   extraordinário, taxa extra nova, mudança de convenção ou regimento, eleição), informe em "estado" assembleia = assunto em poucas palavras; senão "".
9) CRITÉRIOS DO GESTOR:
   - Morador que só avisa algo ou pede compreensão (ex.: vai fazer mudança) não abre ocorrência; só há atendimento se ele pedir ajuda.
   - Situação pontual que já passou (mudança, portão aberto naquele momento) e depois houve visita da equipe ou nada mais foi dito: informe
     resolvida_pelo_contexto ou sem_atuacao, não deixe como atendimento necessário.
   - RESOLVIDA = ENTREGA FINAL FEITA, nem antes nem depois disso:
     · serviço, conserto, troca, instalação, compra de item, limpeza, dedetização: só quando EXECUTADO, INSTALADO ou ENTREGUE. Comprar ou
       autorizar a compra, pedir orçamento, agendar, acionar técnico, vistoriar ou prometer são ETAPAS: gere "execucao", "agendamento",
       "encaminhamento_terceiro" ou "compromisso", nunca "resolucao" (ex.: ombrelone comprado mas não instalado continua pendente);
     · conduta ou rotina de pessoas (limpeza deixou a porta aberta, plantas sem rega, barulho, objeto em lugar indevido): resolvida quando a
       equipe ORIENTOU ou NOTIFICOU o responsável, ou enviou o comunicado — sem esperar confirmação, mesmo dizendo que vai acompanhar;
     · dúvida, pedido de informação ou de documento: resolvida quando a resposta foi dada ou o documento enviado.
   - Agradecimento do morador a uma promessa ou a uma resposta ("obrigada", "ok, aguardo") NÃO é "confirmacao_morador": só confirma quem diz
     que o problema acabou.
   - Se o MESMO problema acontecer de novo depois de realmente resolvido, abra uma NOVA ocorrência. Mas cobrança de algo prometido e ainda não
     entregue ("e o ombrelone?") é "cobranca" na ocorrência antiga, que continua aberta.
   - Problema só numa unidade (os demais dizem que nunca tiveram, ou o próprio morador informa que é interno) = sem_atuacao.
   - Problema no uso de alarme, portão ou equipamento relatado por morador, mesmo à noite, abre ocorrência: falta auxiliar e orientar.
   - No condomínio Renascença o portão de garagem é INDIVIDUAL de cada apartamento: não é responsabilidade direta do condomínio.`;

const LOTE = 100;
// Quem é da equipe mesmo sem assinar "Alpha": número cadastrado (!aqui, EQUIPE_NUMEROS, vistoriadores), Cherubina ou Kesse.
// A lista aprendida sozinha (equipe_auto) fica de fora: já pegou morador.
export async function marcarEquipe(msgs) {
  const admins = await getList('admins'); const nao = await getList('nao_equipe'); const vist = await getVistoriadores();
  for (const m of msgs) {
    if (daAlpha(m) || /^\s*marco marques/i.test(m.author_name || '')) continue;
    const id = digitos(m.author_jid);
    if (id && nao.includes(id)) continue;
    if ((id && (admins.includes(id) || config.equipe.includes(id) || vist[id])) || /^\s*(cheru|kesse)/i.test(m.author_name || '')) m.da_equipe = true;
  }
  return msgs;
}
async function exClientes() { try { return JSON.parse(await getSetting('aud_ex_clientes', '["sol","maria eustela"]')); } catch { return ['sol', 'maria eustela']; } }

export async function execContinua(criar = true) {
  await initAuditoria();
  let ex = (await q(`SELECT * FROM aud_execucoes WHERE estado = 'continua' ORDER BY id DESC LIMIT 1`)).rows[0];
  if (!ex && criar) ex = (await q(`INSERT INTO aud_execucoes (iniciada, dias, estado, versao, resumo) VALUES ($1, 0, 'continua', 3, '{"cursor":{}}') RETURNING *`, [INICIO])).rows[0];
  return ex || null;
}

async function referenciasDoGestor(execId) {
  const r = (await q(`SELECT condo_nome, titulo, man_classe, man_gravidade, man_nota FROM aud_ocorrencias WHERE exec = $1 AND man_em IS NOT NULL ORDER BY man_em DESC LIMIT 12`, [execId])).rows;
  if (!r.length) return '';
  return '\n\nCORREÇÕES RECENTES DO GESTOR (referência de critério para casos parecidos; não copie cegamente):\n' +
    r.map((x) => `- "${x.titulo}" (${x.condo_nome}) → ${[x.man_classe, x.man_gravidade ? `gravidade ${x.man_gravidade}` : ''].filter(Boolean).join(', ')}${x.man_nota ? `. Motivo: ${x.man_nota}` : ''}`).join('\n');
}

let rodando = false;
// lê só as mensagens novas de cada condomínio e atualiza as ocorrências
export async function atualizar() {
  if (rodando) return { ocupado: true };
  rodando = true;
  try {
    const ex = await execContinua();
    const cursor = { ...((ex.resumo || {}).cursor || {}) };
    const fora = await exClientes();
    const tot = { condominios: 0, mensagens: 0, chamadas: 0, falhas: 0 };
    const refs = await referenciasDoGestor(ex.id);
    const espera = Math.max(0, Number(await getSetting('apuracao_espera_min', '20')) || 0) * 60000;
    const usarConf = (await getSetting('apuracao_conferencia', 'sim')) !== 'nao';
    for (const c of await condominios()) {
      if (fora.some((k) => c.condo_key === k || c.condo_key.startsWith(k + ' '))) continue; // condomínio que saiu da carteira
      const de = new Date(Math.max(INICIO.getTime(), cursor[c.condo_key] ? new Date(cursor[c.condo_key]).getTime() : 0));
      let msgs = (await q(`SELECT id, ts, author_jid, author_name, from_me, text, quoted_id FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts`,
        [c.chats, de])).rows.filter((m) => !(daAlpha(m) && AUTOMATICA.test(m.text)));
      await marcarEquipe(msgs);
      // Conversa ainda acontecendo: não classifica pela metade. Se a última mensagem do grupo tem menos de N minutos (padrão 20),
      // a rajada em curso fica para a próxima leitura, quando o desfecho ("era o meu controle", "já resolveu") já estará na conversa.
      // A espera vale só quando a última mensagem é de morador: resposta da equipe entra na hora.
      if (msgs.length && !daAlpha(msgs[msgs.length - 1]) && Date.now() - new Date(msgs[msgs.length - 1].ts).getTime() < espera) {
        let corte = 0;
        for (let i = msgs.length - 1; i > 0; i--) if (new Date(msgs[i].ts) - new Date(msgs[i - 1].ts) >= espera) { corte = i; break; }
        tot.em_espera = (tot.em_espera || 0) + (msgs.length - corte);
        msgs.length = corte;
      }
      if (!msgs.length) continue;
      tot.condominios++;
      for (let i = 0; i < msgs.length; i += LOTE) {
        const lote = msgs.slice(i, i + LOTE);
        const antes = (await q(`SELECT id, ts, author_jid, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts <= $2 AND ts > $3 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts DESC LIMIT 15`,
          [c.chats, lote[0].ts, new Date(new Date(lote[0].ts).getTime() - 3 * DIA)])).rows.filter((m) => m.id !== lote[0].id).reverse();
        await marcarEquipe(antes);
        const limite = new Date(new Date(lote[0].ts).getTime() - 3 * DIA);
        // abertas = as que ainda esperam a entrega final (pela conferência, quando ela vale; senão pelos eventos) + as fechadas há menos de 3 dias
        const abertas = (await q(`SELECT o.*, (SELECT MAX(e.id) FROM aud_eventos e WHERE e.exec = o.exec AND e.ocorrencia = o.id) AS max_ev FROM aud_ocorrencias o
          WHERE o.exec = $1 AND o.condo_key = $2 AND COALESCE(o.necessidade, 'sim') <> 'nao' ORDER BY o.id`, [ex.id, c.condo_key])).rows
          .map((o) => ({ ...o, sit: situacaoLeitura(o, usarConf) })).filter((o) => o.sit.aberta || (o.sit.em && new Date(o.sit.em) > limite));
        const linha = (m) => `[${m.id}] ${fmtC(m.ts)} ${rotulo(m)}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}`;
        const entrada = `Condomínio: ${c.nome}.\n\nOCORRÊNCIAS ABERTAS:\n` +
          (abertas.length ? abertas.map((o) => `id=${o.id} [${o.sit.rotulo}] aberta ${fmtC(o.aberta_em)} por ${o.aberta_por || '?'}: ${o.titulo}${o.ja_realizado ? ` · já feito: ${o.ja_realizado}` : ''}${o.sit.falta ? ` · falta: ${o.sit.falta}` : ''}`).join('\n') : '(nenhuma)') +
          `\n\nCONTEXTO ANTERIOR (já analisado; não gere eventos):\n${antes.length ? antes.map(linha).join('\n') : '(nada)'}` +
          `\n\nMENSAGENS NOVAS:\n${lote.map(linha).join('\n')}`;
        let r = null;
        try { r = await gerarJSON(INSTR_AUD + CRITERIOS + refs, entrada, { tarefa: 'Apuração de pendências (contínua)', pensar: true }); tot.chamadas++; } catch (e) { console.error('[apuração]', c.nome, e.message); }
        if (!r) { tot.falhas++; break; } // não avança o cursor: tenta de novo na próxima rodada
        await gravarLote(ex.id, c, lote, abertas, r);
        tot.mensagens += lote.length;
        cursor[c.condo_key] = new Date(new Date(lote[lote.length - 1].ts).getTime() + 1).toISOString(); // +1 ms: o banco guarda microssegundos
        await q(`UPDATE aud_execucoes SET resumo = jsonb_set(COALESCE(resumo, '{}'::jsonb), '{cursor}', $2::jsonb), terminada = now() WHERE id = $1`, [ex.id, JSON.stringify(cursor)]);
        await new Promise((ok) => setTimeout(ok, 400));
      }
    }
    await classificarAreas(ex.id);
    // conferência da resolução: só as ocorrências que receberam mensagem nova (e as que nunca foram conferidas)
    if (usarConf) {
      try { const r = await (await import('./conferencia.js')).executar({ ex }); tot.conferidas = r.conferidas; tot.reabertas = r.reabertas.length; tot.resolvidas_conf = r.resolvidas.length; if (r.falhas) tot.falhas_conf = r.falhas; }
      catch (e) { console.error('[conferência]', e.message); }
    }
    await q(`UPDATE aud_execucoes SET terminada = now() WHERE id = $1`, [ex.id]);
    return tot;
  } finally { rodando = false; }
}

// situação de cada ocorrência para a leitura das mensagens novas: a conferência, quando vale (nenhuma mensagem depois dela), fala mais alto
// que os eventos. "Reaberta" continua na lista para as cobranças caírem nela; "resolvida na conferência" sai da lista depois de 3 dias.
function situacaoLeitura(o, usarConf) {
  const v = usarConf && o.ver_em && (o.ver_ult_ev || 0) >= (o.max_ev || 0) ? o.ver_decisao : null;
  const fechada = FECHADOS.includes(o.status);
  if (v === 'pendente' && fechada) return { aberta: true, rotulo: 'Pendente: a entrega final ainda não aconteceu', falta: o.ver_falta || '' };
  if ((v === 'resolvida' || v === 'sem_atuacao') && !fechada) return { aberta: false, em: o.ver_em, rotulo: 'Resolvido', falta: '' };
  return { aberta: !fechada, em: o.resolvida_em, rotulo: STATUS[o.status] || o.status, falta: (v === 'pendente' && o.ver_falta) || o.proxima_acao || '' };
}

// Conferência da resolução a pedido (!apuracao conferir): { tudo: true } confere todas; { ids: [n] } só essas; sem opções, as que mudaram.
export async function conferir(opts = {}) {
  if (rodando) return { ocupado: true };
  rodando = true;
  try { return await (await import('./conferencia.js')).executar({ ...opts, ex: await execContinua() }); }
  finally { rodando = false; }
}
// Recalibragem: confere TODAS de uma vez e acerta a lista dos parabéns para a situação conferida. Não parabeniza em massa o que só mudou de
// classe por causa do critério novo; quem voltou a pendente sai da lista e será parabenizado quando a entrega final acontecer de verdade.
// Com { ids }, reconfere só essas e as acrescenta à lista se ficarem resolvidas (também sem parabéns retroativo).
export async function recalibrar({ ids = null } = {}) {
  if (rodando) return { ocupado: true };
  rodando = true;
  try {
    const r = await (await import('./conferencia.js')).executar({ ex: await execContinua(), ...(ids ? { ids } : { tudo: true }) });
    const d = await dados();
    if (d) {
      const resolvidas = d.itens.filter((i) => i.classe === 'Resolvida').map((i) => i.id);
      let vistas = []; try { vistas = JSON.parse(await getSetting('apuracao_parabenizadas', '[]')) || []; } catch {}
      await setSetting('apuracao_parabenizadas', JSON.stringify(ids ? [...new Set([...vistas, ...resolvidas.filter((id) => ids.includes(id))])] : resolvidas));
    }
    return r;
  } finally { rodando = false; }
}

// Relê o que já tinha sido lido onde havia resposta da equipe tratada como de morador. Só acrescenta retorno da equipe
// em ocorrências que já existem e estão abertas: não cria ocorrência nem mexe nas resolvidas.
export async function relerRespostas() {
  if (rodando) return { ocupado: true };
  rodando = true;
  try {
    const ex = await execContinua();
    const cursor = (ex.resumo || {}).cursor || {};
    const fora = await exClientes();
    const tot = { respostas: 0, condominios: 0, falhas: 0, nomes: new Set() };
    for (const c of await condominios()) {
      if (!cursor[c.condo_key] || fora.some((k) => c.condo_key === k || c.condo_key.startsWith(k + ' '))) continue;
      const msgs = await marcarEquipe((await q(`SELECT id, ts, author_jid, author_name, from_me, text, quoted_id FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND ts < $3 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts`,
        [c.chats, INICIO, cursor[c.condo_key]])).rows);
      const ini = msgs.findIndex((m) => m.da_equipe);
      if (ini < 0) continue;
      const abertas = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND condo_key = $2 AND COALESCE(necessidade, 'sim') <> 'nao' AND NOT (status = ANY($3)) ORDER BY id`, [ex.id, c.condo_key, FECHADOS])).rows;
      if (!abertas.length) continue;
      tot.condominios++;
      const linha = (m) => `[${m.id}] ${fmtC(m.ts)} ${rotulo(m)}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}`;
      for (let i = ini; i < msgs.length; i += LOTE) {
        const lote = msgs.slice(i, i + LOTE);
        const alvo = new Set(lote.filter((m) => m.da_equipe).map((m) => String(m.id)));
        if (!alvo.size) continue;
        const entrada = `Condomínio: ${c.nome}.\n\nOCORRÊNCIAS ABERTAS:\n` + abertas.map((o) => `id=${o.id} [${STATUS[o.status] || o.status}] aberta ${fmtC(o.aberta_em)}: ${o.titulo}`).join('\n') +
          `\n\nMENSAGENS NOVAS:\n${lote.map(linha).join('\n')}`;
        let r = null;
        try { r = await gerarJSON(INSTR_AUD + CRITERIOS, entrada, { tarefa: 'Apuração de pendências (contínua)', pensar: true }); } catch (e) { console.error('[apuração releitura]', c.nome, e.message); }
        if (!r) { tot.falhas++; break; }
        const ids = new Set(abertas.map((o) => String(o.id)));
        const eventos = (r.eventos || []).filter((e) => e && alvo.has(String(e.msg_id)) && ids.has(String(e.oc)));
        const tocadas = new Set(eventos.map((e) => String(e.oc)));
        await gravarLote(ex.id, c, lote, abertas, { ocorrencias: [], eventos, estado: (r.estado || []).filter((x) => x && tocadas.has(String(x.oc))) });
        tot.respostas += eventos.length;
        for (const m of lote) if (alvo.has(String(m.id))) tot.nomes.add(String(m.author_name || 'sem nome').split(' ')[0]);
      }
    }
    await q(`UPDATE aud_execucoes SET terminada = now() WHERE id = $1`, [ex.id]);
    return { ...tot, nomes: [...tot.nomes] };
  } finally { rodando = false; }
}

// preenche a área (administrativo ou operacional) das ocorrências que ainda não têm
export async function classificarAreas(execId) {
  const id = execId || (await execContinua()).id;
  const faltam = (await q(`SELECT id, titulo, proxima_acao, justificativa FROM aud_ocorrencias WHERE exec = $1 AND (area IS NULL OR pedido IS NULL) ORDER BY id`, [id])).rows;
  let feitas = 0;
  for (let i = 0; i < faltam.length; i += 40) {
    const lote = faltam.slice(i, i + 40);
    let r = null;
    try {
      r = await gerarJSON(`Classifique cada ocorrência de uma administradora de condomínios.\nÁREA:\n${AREAS}\nPEDIDO: "duvida" = pergunta ou pedido de informação/orientação; "chamado" = problema ou serviço que exige providência.\nResponda só JSON: {"itens":[{"id":1,"area":"administrativo","pedido":"duvida"}]}`,
        lote.map((o) => `id=${o.id}: ${o.titulo}${o.proxima_acao ? ` · falta: ${o.proxima_acao}` : ''}${o.justificativa ? ` · ${o.justificativa}` : ''}`).join('\n'), { leve: true, tarefa: 'Apuração: área responsável' });
    } catch (e) { console.error('[apuração área]', e.message); }
    for (const x of r?.itens || []) {
      if (!['administrativo', 'operacional'].includes(x?.area) || !lote.some((o) => o.id === Number(x.id))) continue;
      await q(`UPDATE aud_ocorrencias SET area = COALESCE(area, $2), pedido = COALESCE(pedido, $3) WHERE id = $1`, [Number(x.id), x.area, x.pedido === 'duvida' ? 'duvida' : 'chamado']); feitas++;
    }
  }
  return { faltavam: faltam.length, feitas };
}
const nomeArea = (a) => (a === 'administrativo' ? 'Administrativo' : a === 'operacional' ? 'Operacional' : a === 'ambos' ? 'Administrativo / Operacional' : '');
export function nomeTipo(area, pedido) {
  if (!area) return '';
  const d = pedido === 'duvida';
  const s = area === 'ambos' ? (d ? 'administrativa / operacional' : 'administrativo / operacional') : area === 'administrativo' ? (d ? 'administrativa' : 'administrativo') : 'operacional';
  return `${d ? 'Dúvida' : 'Chamado'} ${s}`;
}
// no administrativo a ação não é do vistoriador da carteira; se alguém de fora da carteira já assumiu, o nome aparece junto
function quemAge(o) {
  const quem = o.acao_de || o.responsavel || 'Sem responsável';
  if ((o.man_area || o.area) !== 'administrativo') return quem;
  return !o.acao_de || o.acao_de === o.responsavel || /^(Equipe|Sem responsável)/.test(o.acao_de) ? 'Administrativo' : `Administrativo (${o.acao_de})`;
}

// ---------- classificação gerencial (calculada dos eventos; a IA não escolhe) ----------
export const CLASSES = ['Atendimento necessário', 'Providência pendente da Alpha', 'Retorno pendente ao morador', 'Em execução regular', 'Aguardando terceiros',
  'Aguardando aprovação', 'Resolvida', 'Sem necessidade de atuação', 'Informações insuficientes'];
const ACAO = CLASSES.slice(0, 3);
function diasUteis(a, b) { // dias úteis inteiros entre duas datas
  let n = 0; const x = br(a); const fim = br(b);
  x.setUTCHours(0, 0, 0, 0);
  while (x < fim) { x.setUTCDate(x.getUTCDate() + 1); if (x <= fim && ![0, 6].includes(x.getUTCDay())) n++; }
  return n;
}
export function classificar(o, evs, agora = new Date()) {
  if (o.necessidade === 'nao' || o.tipo === 'descartada' || o.status === 'cancelado_improcedente') return { classe: 'Sem necessidade de atuação', atraso: false, negligenciada: false };
  if (o.status === 'resolvido') return { classe: 'Resolvida', atraso: false, negligenciada: false };
  if (o.status === 'informacao_insuficiente') return { classe: 'Informações insuficientes', atraso: false, negligenciada: false };
  const eq = evs.filter((e) => e.de === 'equipe');
  const ultEq = eq[eq.length - 1];
  const cobrSemResp = evs.filter((e) => e.de === 'morador' && ['cobranca', 'reforco'].includes(e.tipo) && (!ultEq || new Date(e.quando) > new Date(ultEq.quando)));
  const parado = diasUteis(ultEq ? ultEq.quando : o.aberta_em, agora);
  const compVenc = evs.some((e) => e.tipo === 'compromisso' && e.de === 'equipe' && !e.cumprido_em && agora > new Date(e.prazo || proximoDiaUtil18(e.quando)));
  if (o.status === 'sem_atendimento') { const d = diasUteis(o.aberta_em, agora); return { classe: 'Atendimento necessário', atraso: d >= 1, negligenciada: d >= 2 }; }
  if (o.status === 'aguardando_aprovacao') return { classe: 'Aguardando aprovação', atraso: false, negligenciada: parado >= 10 };
  if (o.status === 'aguardando_terceiros' || o.status === 'agendado') {
    // dependência externa com cobrança ativa é andamento regular; sem notícia há muito tempo, o retorno passa a ser da Alpha
    if (parado >= 5 || cobrSemResp.length) return { classe: 'Retorno pendente ao morador', atraso: true, negligenciada: parado >= 7 };
    return { classe: 'Aguardando terceiros', atraso: false, negligenciada: false };
  }
  // atendimento iniciado, em análise, encaminhado, em execução
  const cobrVelha = cobrSemResp.some((e) => diasUteis(e.quando, agora) >= 1);
  if (!compVenc && !cobrVelha && parado <= 3) return { classe: 'Em execução regular', atraso: false, negligenciada: false };
  const retorno = o.retorno_morador === true || cobrSemResp.length > 0;
  return { classe: retorno && !o.proxima_acao ? 'Retorno pendente ao morador' : (retorno && /retorn|respond|inform|confirm|avis/i.test(o.proxima_acao || '') ? 'Retorno pendente ao morador' : 'Providência pendente da Alpha'),
    atraso: compVenc || cobrVelha || parado > 3, negligenciada: (compVenc && cobrSemResp.length > 0) || parado >= 7 };
}

export async function dados() {
  const ex = await execContinua(false);
  if (!ex) return null;
  const agora = new Date();
  const ocs = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 ORDER BY id`, [ex.id])).rows;
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1 ORDER BY quando, id`, [ex.id])).rows;
  const porOc = new Map();
  for (const e of evs) { if (!porOc.has(e.ocorrencia)) porOc.set(e.ocorrencia, []); porOc.get(e.ocorrencia).push(e); }
  const usarConf = (await getSetting('apuracao_conferencia', 'sim')) !== 'nao';
  const itens = ocs.map((o) => {
    const l = porOc.get(o.id) || [];
    let c = classificar(o, l, agora);
    const leitura = c.classe; // o que os eventos dizem, antes da conferência e da correção do gestor
    // CONFERÊNCIA DA RESOLUÇÃO (entrega final com prova): vale enquanto não chega mensagem nova na ocorrência; aí é conferida de novo
    const v = usarConf && o.ver_em && leitura !== 'Sem necessidade de atuação' && (o.ver_ult_ev || 0) >= l.reduce((m, e) => Math.max(m, e.id), 0) ? o : null;
    let conf = '';
    if (v) {
      if (v.ver_decisao === 'resolvida') { c = { classe: 'Resolvida', atraso: false, negligenciada: false }; conf = leitura === 'Resolvida' ? 'confirmada' : 'resolvida'; }
      else if (v.ver_decisao === 'sem_atuacao') {
        if (leitura === 'Resolvida') conf = 'confirmada';
        else { c = { classe: 'Sem necessidade de atuação', atraso: false, negligenciada: false }; conf = 'sem_atuacao'; }
      } else if (v.ver_decisao === 'pendente') {
        conf = leitura === 'Resolvida' ? 'reaberta' : 'pendente';
        // os eventos davam como resolvida (ou sem informação), mas a entrega final não aconteceu: volta a contar prazo pela última notícia da equipe
        if (['Resolvida', 'Informações insuficientes'].includes(leitura)) {
          const semEquipe = !l.some((e) => e.de === 'equipe');
          c = classificar({ ...o, status: semEquipe ? 'sem_atendimento' : ({ terceiros: 'aguardando_terceiros', morador: 'aguardando_terceiros', aprovacao: 'aguardando_aprovacao' }[v.ver_depende] || 'em_execucao') }, l, agora);
        }
      } else if (v.ver_decisao === 'duvida') conf = 'duvida';
    }
    // correção do gestor: vale até um morador voltar a reclamar depois dela (aí a ocorrência reabre para nova leitura)
    const reabriu = o.man_em && l.some((e) => e.de === 'morador' && ['reforco', 'cobranca'].includes(e.tipo) && new Date(e.quando) > new Date(o.man_em));
    const resolveuDepois = !['Resolvida', 'Sem necessidade de atuação'].includes(o.man_classe) && o.status === 'resolvido' && o.resolvida_em && new Date(o.resolvida_em) > new Date(o.man_em);
    const aberto = !['Resolvida', 'Sem necessidade de atuação'].includes(o.man_classe);
    const respondeuDepois = ACAO.includes(o.man_classe) && l.some((e) => e.de === 'equipe' && new Date(e.quando) > new Date(o.man_em));
    const venceu = o.man_classe === 'Em execução regular' && diasUteis(o.man_em, agora) > 3;
    // decisão "em aberto" do gestor também cede quando a equipe dá notícia DEPOIS dela e a conferência acha a prova da entrega final
    const confResolveuDepois = v?.ver_decisao === 'resolvida' && l.some((e) => e.de === 'equipe' && new Date(e.quando) > new Date(o.man_em));
    const manual = o.man_em && !reabriu && !(aberto && (resolveuDepois || respondeuDepois || venceu || confResolveuDepois));
    if (manual && o.man_classe) c = { classe: o.man_classe, atraso: ACAO.includes(o.man_classe) ? c.atraso : false, negligenciada: ACAO.includes(o.man_classe) ? c.negligenciada : false };
    const ult = l[l.length - 1];
    const ultEquipe = [...l].reverse().find((e) => e.de === 'equipe');
    const desde = o.desde || (conf === 'reaberta' && !manual && ultEquipe?.quando) || o.aberta_em;
    const confVale = !!conf && !manual;
    const motivoConf = String(o.ver_motivo || '').trim();
    const prova = o.ver_evidencia ? ` — “${o.ver_evidencia}”` : '';
    const textoConf = !confVale ? '' : ({ confirmada: `Resolvida (conferida): ${motivoConf}${prova}`, resolvida: `Resolvida na conferência: ${motivoConf}${prova}`,
      reaberta: `Reaberta na conferência: ${motivoConf}`, sem_atuacao: `Sem atuação (conferência): ${motivoConf}`, duvida: `Validar: ${motivoConf}` }[conf] || '');
    const faltaConf = confVale && v?.ver_decisao === 'pendente' ? String(v.ver_falta || '').trim() : '';
    const fechada = ['Resolvida', 'Sem necessidade de atuação'].includes(c.classe);
    return { id: o.id, condo_key: o.condo_key, condominio: o.condo_nome, carteira: o.responsavel || 'Sem responsável', problema: o.titulo, classe: c.classe, atraso: c.atraso, negligenciada: c.negligenciada,
      gravidade: (manual && o.man_gravidade) || o.gravidade || (o.urgencia === 'urgente' ? 'alta' : o.urgencia === 'baixa' ? 'baixa' : 'media'),
      ja_realizado: o.ja_realizado || '', falta: fechada ? '' : o.man_falta ? o.man_falta : ACAO.includes(c.classe) ? (faltaConf || o.proxima_acao || (c.classe === 'Atendimento necessário' ? 'Dar a primeira resposta' : 'Dar retorno ou concluir')) : (faltaConf || o.proxima_acao || (conf === 'reaberta' && !manual ? 'Concluir a entrega e informar no grupo' : '')),
      area: nomeTipo(o.man_area || o.area, o.man_pedido || o.pedido),
      pauta: o.man_assembleia === '-' ? '' : (o.man_assembleia || (leitura === 'Sem necessidade de atuação' ? '' : o.assembleia) || ''), // sugestão dispensada pela conferência continua na pauta pauta_origem: o.man_assembleia ? 'Gestor' : 'Sugestão da leitura', por_quem: quemAge(o), retorno_morador: o.retorno_morador === true || c.classe === 'Retorno pendente ao morador' || c.classe === 'Atendimento necessário',
      aberta_em: o.aberta_em, corrigido_em: o.man_em, desde, dias_uteis_parado: diasUteis(desde, agora), reclamantes: (o.reclamantes || []).length, cobrancas: o.cobrancas || 0,
      justificativa: manual ? `Corrigido pelo gestor${o.man_nota ? `: ${o.man_nota}` : ''}` : (textoConf || (o.res_contexto ? `Resolvida pelo contexto: ${o.res_contexto}` : (o.justificativa || ''))),
      confianca: manual ? 'alta' : confVale && !['duvida', 'pendente'].includes(conf) ? 'alta' : (o.confianca || 'media'),
      validar: manual ? '' : confVale ? (conf === 'duvida' ? (motivoConf || 'as mensagens não permitem decidir') : '') : (o.validar || ''), corrigida: !!manual,
      leitura, conf: confVale ? conf : '', conferida: confVale && conf !== 'duvida', entrega_final: confVale ? (o.ver_entrega || '') : '',
      resolvida_em: o.resolvida_em, resolvido_por: o.resolvido_por || '', status: STATUS[o.status] || o.status, origem: o.origem || '',
      ultima: ult ? `${dmh(ult.quando)} ${ult.autor}: ${ult.msg_texto || ult.texto || ''}`.slice(0, 220) : '',
      evidencias: l.slice(-4).map((e) => `${dmh(e.quando)} ${e.autor} [${e.tipo}]`).join(' · ') };
  });
  const cont = Object.fromEntries(CLASSES.map((k) => [k, itens.filter((i) => i.classe === k).length]));
  return { ex, agora, itens, cont, atualizada: ex.terminada, conferencia: usarConf, validar: itens.filter((i) => i.validar || i.confianca === 'baixa').length };
}

// ---------- página (link privado) ----------
async function token() {
  let t = await getSetting('apuracao_token');
  if (!t) { t = crypto.randomBytes(18).toString('hex'); await setSetting('apuracao_token', t); }
  return t;
}
export async function tokenValido(t) { const ok = await getSetting('apuracao_token'); return !!ok && t === ok; }
export async function link() {
  const dom = process.env.RAILWAY_PUBLIC_DOMAIN || process.env.PUBLIC_DOMAIN || '';
  const cam = `/apuracao/${await token()}`;
  return dom ? `https://${dom}${cam}` : cam;
}
const h = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COR = { 'Atendimento necessário': '#c62828', 'Providência pendente da Alpha': '#d84315', 'Retorno pendente ao morador': '#ef6c00', 'Em execução regular': '#1565c0',
  'Aguardando terceiros': '#5e35b1', 'Aguardando aprovação': '#5e35b1', Resolvida: '#2e7d32', 'Sem necessidade de atuação': '#616161', 'Informações insuficientes': '#ad1457' };
export async function pagina() {
  const d = await dados();
  if (!d) return '<p>A apuração ainda não começou.</p>';
  const carteiras = [...new Set(d.itens.map((i) => i.carteira))].sort();
  const ordem = (a, b) => (b.negligenciada - a.negligenciada) || (b.atraso - a.atraso) || ({ alta: 0, media: 1, baixa: 2 }[a.gravidade] - { alta: 0, media: 1, baixa: 2 }[b.gravidade]) || (new Date(a.desde) - new Date(b.desde));
  const cartao = (i) => `<div class="c" data-cart="${h(i.carteira)}" data-classe="${h(i.classe)}">
    <div class="t"><span class="tag" style="background:${COR[i.classe]}">${h(i.classe)}</span>${i.negligenciada ? '<span class="tag r">sem acompanhamento</span>' : i.atraso ? '<span class="tag a">em atraso</span>' : ''}${i.gravidade === 'alta' ? '<span class="tag g">gravidade alta</span>' : ''}${i.validar || i.confianca === 'baixa' ? '<span class="tag v">validar</span>' : ''}</div>
    <div class="p"><b>${h(i.condominio)}</b> · ${h(i.problema)} <span class="m">#${i.id}</span></div>
    ${i.falta ? `<div class="l"><b>Falta:</b> ${h(i.falta)}</div>` : ''}
    <div class="l"><b>Área:</b> ${h(i.area)} · <b>Por quem:</b> ${h(i.por_quem)} · <b>carteira:</b> ${h(i.carteira)} · <b>desde:</b> ${h(dmh(i.desde))} (${i.dias_uteis_parado} dia(s) útil(eis))</div>
    ${i.ja_realizado ? `<div class="l"><b>Já feito:</b> ${h(i.ja_realizado)}</div>` : ''}
    ${i.justificativa ? `<div class="l m">${h(i.justificativa)}</div>` : ''}
    ${i.ultima ? `<div class="l m">Última mensagem: ${h(i.ultima)}</div>` : ''}
    <div class="l m">Moradores: ${i.reclamantes} · cobranças: ${i.cobrancas}${i.retorno_morador ? ' · morador aguarda retorno' : ''} · confiança ${h(i.confianca)}</div></div>`;
  const bloco = (titulo, lista, aberto) => `<details ${aberto ? 'open' : ''}><summary>${h(titulo)} <span class="n">${lista.length}</span></summary>${lista.length ? lista.sort(ordem).map(cartao).join('') : '<p class="m">Nada aqui.</p>'}</details>`;
  const acao = d.itens.filter((i) => ACAO.includes(i.classe));
  const andamento = d.itens.filter((i) => ['Em execução regular', 'Aguardando terceiros', 'Aguardando aprovação'].includes(i.classe));
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Apuração de pendências · Alpha</title><style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f6f8;color:#1f2933;font-size:15px;line-height:1.4}
header{background:#1f4e79;color:#fff;padding:14px 16px}header h1{font-size:18px;margin:0 0 4px}header p{margin:0;font-size:13px;opacity:.9}
main{padding:12px;max-width:900px;margin:0 auto}.k{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:12px}
.k div{background:#fff;border-radius:10px;padding:10px 12px;border-left:5px solid #999}.k b{font-size:22px;display:block}.k span{font-size:12.5px;color:#52606d}
select{width:100%;padding:10px;font-size:15px;border-radius:8px;border:1px solid #cbd2d9;margin-bottom:12px;background:#fff}
details{background:#fff;border-radius:10px;margin-bottom:10px;padding:4px 12px}summary{font-weight:700;padding:10px 0;cursor:pointer;font-size:16px}
.n{background:#e4e7eb;border-radius:999px;padding:1px 9px;font-size:13px;margin-left:6px}
.c{border-top:1px solid #e4e7eb;padding:10px 0}.t{margin-bottom:4px}.tag{color:#fff;border-radius:6px;padding:2px 7px;font-size:11.5px;margin-right:5px;display:inline-block;margin-bottom:3px}
.tag.r{background:#b71c1c}.tag.a{background:#f9a825;color:#1f2933}.tag.g{background:#37474f}.tag.v{background:#ad1457}
.p{font-size:15.5px;margin-bottom:3px}.l{font-size:13.5px;margin-top:2px}.m{color:#66788a}footer{font-size:12px;color:#66788a;padding:8px 16px 24px;max-width:900px;margin:0 auto}
</style></head><body><header><h1>Apuração de pendências</h1><p>Desde 21/12/2026 · atualizada em ${h(dmh(d.atualizada || d.agora))} · uso restrito aos gestores</p></header><main>
<div class="k">${CLASSES.map((k) => `<div style="border-left-color:${COR[k]}"><b>${d.cont[k]}</b><span>${h(k)}</span></div>`).join('')}</div>
<select id="f" onchange="var v=this.value;document.querySelectorAll('.c').forEach(function(e){e.style.display=(!v||e.dataset.cart===v)?'':'none'})"><option value="">Todas as carteiras</option>${carteiras.map((c) => `<option>${h(c)}</option>`).join('')}</select>
${bloco('Precisa de ação', acao, true)}
${bloco('Em andamento regular', andamento, false)}
${bloco('A validar por você', d.itens.filter((i) => (i.validar || i.confianca === 'baixa') && !ACAO.includes(i.classe)), false)}
${bloco('Resolvidas', d.itens.filter((i) => i.classe === 'Resolvida'), false)}
${bloco('Sem necessidade de atuação', d.itens.filter((i) => i.classe === 'Sem necessidade de atuação'), false)}
${bloco('Informações insuficientes', d.itens.filter((i) => i.classe === 'Informações insuficientes'), false)}
</main><footer>Leitura automática das mensagens dos grupos, em ambiente separado. Ligações e conversas privadas não aparecem. As classificações são uma proposta para conferência; não há nota de funcionário. A auditoria acumulada até 18/12 continua guardada à parte.</footer></body></html>`;
}

// ---------- resumo e planilha ----------
export async function textoResumo() {
  const d = await dados();
  if (!d) return 'A apuração ainda não começou.';
  const acao = d.itens.filter((i) => ACAO.includes(i.classe)).sort((a, b) => (b.negligenciada - a.negligenciada) || (b.atraso - a.atraso) || (new Date(a.desde) - new Date(b.desde)));
  const lin = (i) => `• *${i.condominio}*: ${i.problema}\n   ↳ ${i.falta} · ${i.por_quem} · desde ${dmh(i.desde)}${i.negligenciada ? ' · ⚠️ sem acompanhamento' : i.atraso ? ' · em atraso' : ''}`;
  return `📋 *Apuração de pendências* (desde 21/12 · atualizada ${dmh(d.atualizada || d.agora)})\n\n` +
    `🔴 Atendimento necessário: ${d.cont['Atendimento necessário']}\n🟠 Providência pendente da Alpha: ${d.cont['Providência pendente da Alpha']}\n🟡 Retorno pendente ao morador: ${d.cont['Retorno pendente ao morador']}\n` +
    `🔵 Em execução regular: ${d.cont['Em execução regular']} · aguardando terceiros: ${d.cont['Aguardando terceiros']} · aguardando aprovação: ${d.cont['Aguardando aprovação']}\n` +
    `🟢 Resolvidas: ${d.cont.Resolvida} · sem necessidade de atuação: ${d.cont['Sem necessidade de atuação']} · informações insuficientes: ${d.cont['Informações insuficientes']}\n` +
    (acao.length ? `\n*Precisa de ação (${acao.length}):*\n${acao.slice(0, 15).map(lin).join('\n')}${acao.length > 15 ? `\n… e mais ${acao.length - 15} na relação completa` : ''}\n` : '\nNada precisando de ação agora.\n') +
    `\nRelação completa: ${await link()}\n_Proposta para conferência. Sem notas de funcionários._`;
}
export async function planilha() {
  const d = await dados();
  if (!d) return null;
  const wb = XLSX.utils.book_new();
  const lin = (i) => ({ id_ocorrencia: i.id, condominio: i.condominio, carteira: i.carteira, problema: i.problema, classificacao: i.classe, em_atraso: i.atraso ? 'sim' : 'não', sem_acompanhamento: i.negligenciada ? 'sim' : 'não',
    gravidade: i.gravidade, ja_realizado: i.ja_realizado, providencia_pendente: i.falta, area: i.area, responsavel_proxima_acao: i.por_quem, retorno_ao_morador: i.retorno_morador ? 'sim' : 'não', aberta_em: iso(i.aberta_em),
    parada_desde: iso(i.desde), dias_uteis_parado: i.dias_uteis_parado, moradores: i.reclamantes, cobrancas: i.cobrancas, justificativa: i.justificativa, evidencias: i.evidencias, ultima_mensagem: i.ultima,
    confianca: i.confianca, validar: i.validar, situacao_dos_eventos: i.status, conferencia: i.conf, entrega_final: i.entrega_final, resolvida_em: iso(i.resolvida_em), resolvido_por: i.resolvido_por });
  const js = (n, l) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(l.length ? l.map(lin) : [{ aviso: 'sem dados' }]), n);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Apuração de pendências — desde 21/12/2026'], [`Atualizada em ${iso(d.atualizada || d.agora)}`], [''],
    ['Ambiente separado: nenhuma ficha, regra ou resposta da Ana é alterada. Proposta para conferência, sem notas.'], [''], ['Classificação', 'Ocorrências'], ...CLASSES.map((k) => [k, d.cont[k]])]), 'Resumo');
  js('Precisa de ação', d.itens.filter((i) => ACAO.includes(i.classe)));
  js('Em andamento', d.itens.filter((i) => ['Em execução regular', 'Aguardando terceiros', 'Aguardando aprovação'].includes(i.classe)));
  js('Resolvidas', d.itens.filter((i) => i.classe === 'Resolvida'));
  js('Sem atuação e insuficientes', d.itens.filter((i) => ['Sem necessidade de atuação', 'Informações insuficientes'].includes(i.classe)));
  js('A validar', d.itens.filter((i) => i.validar || i.confianca === 'baixa'));
  js('Todas', d.itens);
  const x = br(new Date());
  return { base64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }), fileName: `Apuracao_pendencias_${p2(x.getUTCDate())}-${p2(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}.xlsx` };
}

// ---------- agenda: atualiza em horários fixos (padrão a cada 2 h, das 8h às 20h) e manda o resumo às 18:00, só no grupo de sugestões ----------
// lembretes de acompanhamento pedidos pelo gestor (ex.: a cada 10 dias), só no grupo de sugestões, enquanto a ocorrência estiver aberta
export async function lembretes(agora = new Date()) {
  let l = []; try { l = JSON.parse(await getSetting('apuracao_lembretes', '[]')); } catch {}
  const x = br(agora);
  const hoje = x.toISOString().slice(0, 10);
  if (x.getUTCDay() === 0 || x.getUTCDay() === 6 || x.getUTCHours() < 9 || x.getUTCHours() >= 18) return 0;
  const d = l.some((i) => i.proximo <= hoje) ? await dados() : null;
  if (!d) return 0;
  let n = 0; const fica = [];
  for (const i of l) {
    if (i.proximo > hoje) { fica.push(i); continue; }
    const o = d.itens.find((y) => y.id === i.oc);
    if (!o || ['Resolvida', 'Sem necessidade de atuação'].includes(o.classe)) continue;
    fica.push({ ...i, proximo: new Date(Date.parse(`${hoje}T12:00:00Z`) + i.cada * DIA).toISOString().slice(0, 10) });
    await setSetting('apuracao_lembretes', JSON.stringify([...fica, ...l.slice(l.indexOf(i) + 1)]));
    await sendToSuggestionGroup(`⏰ *Lembrete* (a cada ${i.cada} dias) · ocorrência ${o.id} · *${o.condominio}*\n${i.texto}`); n++;
  }
  await setSetting('apuracao_lembretes', JSON.stringify(fica));
  return n;
}
// parabéns no grupo de cada vistoriador assim que uma demanda operacional é identificada como resolvida (pedido de 29/12)
let parabenizando = false;
export async function parabens(agora = new Date()) {
  const h = br(agora).getUTCHours();
  if (parabenizando || h < 7 || h >= 21 || (await getSetting('apuracao_parabens', 'sim')) === 'nao') return 0;
  parabenizando = true;
  try {
    const d = await dados();
    if (!d) return 0;
    // com a conferência ligada, só parabeniza resolução conferida (prova da entrega final) ou decidida pelo gestor
    const resolvidas = d.itens.filter((i) => i.classe === 'Resolvida' && (!d.conferencia || i.conferida || i.corrigida));
    let vistas = null; try { vistas = JSON.parse(await getSetting('apuracao_parabenizadas', 'null')); } catch {}
    const dia = (x) => (x ? br(x).toISOString().slice(0, 10) : '');
    // primeira vez: o histórico não recebe parabéns, só o que foi resolvido hoje
    const novas = resolvidas.filter((i) => (vistas ? !vistas.includes(i.id) : dia(i.resolvida_em) === dia(agora) || dia(i.corrigido_em) === dia(agora)));
    if (vistas && !novas.length) return 0;
    // grava antes de enviar, para nunca repetir
    await setSetting('apuracao_parabenizadas', JSON.stringify([...new Set([...(vistas || []), ...resolvidas.map((i) => i.id)])]));
    const por = {};
    for (const i of novas) if (/operacional/i.test(i.area) && i.carteira !== 'Sem responsável') (por[i.carteira] ||= []).push(i);
    if (!Object.keys(por).length) return 0;
    const { gruposPessoas } = await import('./diario.js');
    const { sendText } = await import('./evolution.js');
    const grupos = await gruposPessoas(Object.keys(por));
    let n = 0;
    for (const [nome, l] of Object.entries(por)) {
      const g = grupos[normalize(nome)];
      if (!g) continue; // sem grupo próprio: não manda para o geral
      await sendText(g.jid, `👏 *Parabéns, ${nome}!*\n\n${l.length === 1 ? 'Demanda resolvida' : `${l.length} demandas resolvidas`}:\n\n` +
        l.slice(0, 15).map((i) => `✅ *${i.condominio}* — ${i.problema} _(aberta em ${dmh(i.aberta_em).slice(0, 5)})_`).join('\n') +
        `${l.length > 15 ? `\n… e mais ${l.length - 15}` : ''}\n\nÓtimo trabalho!`).catch((e) => console.error('[parabéns]', nome, e.message));
      n++;
    }
    return n;
  } finally { parabenizando = false; }
}
export async function rodarApuracao() {
  if ((await getSetting('apuracao_ligada', 'nao')) !== 'sim') return;
  await lembretes().catch((e) => console.error('[lembretes]', e.message));
  if (!rodando) await parabens().catch((e) => console.error('[parabéns]', e.message));
  const x = br(new Date());
  if ([0].includes(x.getUTCDay()) && (await getSetting('apuracao_domingo', 'nao')) !== 'sim') return;
  const min = x.getUTCHours() * 60 + x.getUTCMinutes();
  const dia = x.toISOString().slice(0, 10);
  const horas = String(await getSetting('apuracao_horas', '08:00,10:00,12:00,14:00,16:00,18:00,20:00')).split(',').map((s) => s.trim()).filter(Boolean);
  for (const hh of horas) {
    const [a, b] = hh.split(':').map(Number);
    const alvo = a * 60 + (b || 0);
    if (min >= alvo && min < alvo + 45 && (await getSetting('apuracao_ult')) !== `${dia} ${hh}`) {
      if (rodando) return; // conferência ou leitura em andamento: tenta de novo no próximo minuto, sem perder o horário
      await setSetting('apuracao_ult', `${dia} ${hh}`);
      const r = await atualizar();
      console.log('[apuração]', hh, JSON.stringify(r));
    }
  }
  if (min >= 18 * 60 && min < 19 * 60 && !rodando && (await getSetting('apuracao_resumo')) !== dia) {
    await setSetting('apuracao_resumo', dia);
    await sendToSuggestionGroup(await textoResumo());
  }
}

// ---------- planilha Google "Controle Sindico": aba Apuração (lida pelo Apps Script junto com as demais abas) ----------
export async function planilhaApuracao() {
  const d = await dados();
  if (!d) return null;
  const ordem = (i) => CLASSES.indexOf(i.classe) * 1000 - (i.negligenciada ? 200 : 0) - (i.atraso ? 100 : 0) - Math.min(i.dias_uteis_parado, 99);
  // organizada por carteira (vistoriador) e, dentro de cada uma, o que precisa de ação primeiro
  const cart = (i) => (i.carteira === 'Sem responsável' ? 'zzz' : normalize(i.carteira));
  const pauta = d.itens.filter((i) => i.pauta).sort((a, b) => a.condominio.localeCompare(b.condominio) || a.id - b.id)
    .map((i) => ({ condominio: i.condominio, carteira: i.carteira, assunto: i.pauta, id: i.id, origem: i.pauta_origem, situacao: i.classe, desde: dmh(i.aberta_em) }));
  return { pauta, desde: '21/12/2026', atualizada: dmh(d.atualizada || d.agora), classes: CLASSES, cont: d.cont,
    itens: d.itens.slice().sort((a, b) => cart(a).localeCompare(cart(b)) || (ordem(a) - ordem(b))).map((i) => ({ id: i.id, condominio: i.condominio, carteira: i.carteira, problema: i.problema, classe: i.classe,
      prazo: i.negligenciada ? 'Sem acompanhamento' : i.atraso ? 'Em atraso' : (ACAO.includes(i.classe) ? 'No prazo' : ''), gravidade: ['Resolvida', 'Sem necessidade de atuação'].includes(i.classe) ? '' : (i.gravidade === 'media' ? 'Média' : i.gravidade === 'alta' ? 'Alta' : 'Baixa'),
      feito: i.ja_realizado, falta: i.falta, area: i.area, quem: i.por_quem, aberto: dmh(i.aberta_em).slice(0, 5), desde: dmh(i.desde), dias: i.dias_uteis_parado, aguarda: i.retorno_morador && !['Resolvida', 'Sem necessidade de atuação'].includes(i.classe) ? 'Sim' : 'Não',
      confianca: i.validar || i.confianca === 'baixa' ? 'Validar' : (i.confianca === 'alta' ? 'Alta' : 'Média'), justificativa: i.justificativa })) };
}

// ---------- correção pelo gestor (WhatsApp: !apuracao corrigir <número> <o quê> [motivo]) ----------
const MAPA = [[/^(sem atuacao|sem necessidade|nao e demanda|nao e da gestao|descartar|improcedente)/, 'Sem necessidade de atuação'], [/^(resolvid[ao]|concluid[ao]|resolveu)/, 'Resolvida'],
  [/^(atendimento necessario|sem atendimento|atender)/, 'Atendimento necessário'], [/^(providencia|pendente da alpha|pendente)/, 'Providência pendente da Alpha'],
  [/^(retorno|retorno pendente|dar retorno)/, 'Retorno pendente ao morador'], [/^(andamento|em execucao|regular|execucao regular)/, 'Em execução regular'],
  [/^(terceiros?|aguardando terceiros?)/, 'Aguardando terceiros'], [/^(aprovacao|aguardando aprovacao)/, 'Aguardando aprovação'], [/^(insuficiente|informacoes insuficientes|sem informacao)/, 'Informações insuficientes']];
export async function corrigir(id, texto) {
  const ex = await execContinua(false);
  if (!ex) return { erro: 'A apuração ainda não começou.' };
  const o = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND id = $2`, [ex.id, Number(id)])).rows[0];
  if (!o) return { erro: `Não achei a ocorrência ${id} na apuração (use o número da coluna # da aba Apuração).` };
  let t = normalize(texto || '').trim();
  if (/^(desfazer|voltar|cancelar correcao)/.test(t)) {
    await q(`UPDATE aud_ocorrencias SET man_classe = NULL, man_gravidade = NULL, man_nota = NULL, man_em = NULL, man_area = NULL, man_pedido = NULL, man_falta = NULL, man_assembleia = NULL WHERE id = $1`, [o.id]);
    return { o, desfeito: true };
  }
  if (/^(fora d[ae] |tirar d[ae] |sem )(pauta|assembleia)/.test(t)) {
    await q(`UPDATE aud_ocorrencias SET man_assembleia = '-' WHERE id = $1`, [o.id]);
    return { o, area: 'fora da pauta de assembleia' };
  }
  if (/^(pauta|assembleia)\b/.test(t)) {
    const assunto = String(texto).trim().replace(/^\S+[\s:,.;-]*/, '').slice(0, 200) || o.titulo;
    await q(`UPDATE aud_ocorrencias SET man_assembleia = $2 WHERE id = $1`, [o.id, assunto]);
    return { o, area: 'na pauta de assembleia' };
  }
  const pm = t.match(/^(duvida|chamado)\b/);
  if (pm) {
    await q(`UPDATE aud_ocorrencias SET man_pedido = $2 WHERE id = $1`, [o.id, pm[1]]);
    return { o, area: pm[1] === 'duvida' ? 'Dúvida' : 'Chamado' };
  }
  const am = t.match(/^(area\s+)?(administrativ[oa]|operacional)\b/);
  if (am) {
    const area = am[2] === 'operacional' ? 'operacional' : 'administrativo';
    await q(`UPDATE aud_ocorrencias SET man_area = $2 WHERE id = $1`, [o.id, area]);
    return { o, area: nomeArea(area) };
  }
  let classe = null, grav = null;
  const g = t.match(/gravidade\s+(alta|media|baixa)/);
  if (g) { grav = g[1]; t = t.replace(g[0], '').trim(); }
  for (const [re, nome] of MAPA) { const m = t.match(re); if (m) { classe = nome; t = t.slice(m[0].length).trim(); break; } }
  if (!classe && !grav) return { erro: 'Não entendi a correção. Exemplos: "gravidade baixa", "sem atuação era o controle dela", "resolvida técnico já veio".' };
  // o motivo é o que sobra do texto original (com acentos), depois das palavras de comando
  const orig = String(texto || '').trim().split(/\s+/);
  const nota = orig.slice(Math.max(0, orig.length - t.split(/\s+/).filter(Boolean).length)).join(' ').replace(/^[\s:,.;-]+/, '').slice(0, 250) || null;
  await q(`UPDATE aud_ocorrencias SET man_classe = COALESCE($2, man_classe), man_gravidade = COALESCE($3, man_gravidade), man_nota = COALESCE($4, man_nota), man_em = now() WHERE id = $1`,
    [o.id, classe, grav, t ? nota : null]);
  return { o, classe, grav, nota: t ? nota : null };
}
