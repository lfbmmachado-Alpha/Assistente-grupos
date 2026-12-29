// AUDITORIA POR OCORRÊNCIA (ambiente separado, só consulta) — versão 2 (critérios do Luiz de 18/12/2026).
// Reprocessa as mensagens já guardadas e monta OCORRÊNCIAS do condomínio (um problema = uma ocorrência, mesmo com vários moradores
// reclamando), com cada evento ligado à mensagem, ao autor e ao horário reais. Grava SOMENTE em tabelas próprias (prefixo aud_).
// Não lê nem altera prompts da Ana, não escreve em `demandas`, `messages` ou configurações de atendimento, não envia nada a grupos de
// condomínio e só roda por comando de gestor. Cada reprocessamento é uma EXECUÇÃO nova; as anteriores ficam guardadas para comparação.
import XLSX from 'xlsx';
import { pool, getSetting, setSetting } from './db.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';
import { universo } from './visitas.js';
import { nomeEquipe, daAlpha } from './demandas.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const p2 = (n) => String(n).padStart(2, '0');
// data COMPLETA, com ano (a falta do ano fazia a IA devolver 2020/2025)
export const fmtC = (d) => { const x = br(d); return `${p2(x.getUTCDate())}/${p2(x.getUTCMonth() + 1)}/${x.getUTCFullYear()} ${p2(x.getUTCHours())}:${p2(x.getUTCMinutes())}`; };
const iso = (d) => (d ? br(d).toISOString().slice(0, 16).replace('T', ' ') : '');
const DIA = 86400000;
const mascarar = (t) => String(t || '')
  .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]').replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ]')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail]').replace(/(?:\+?55\s?)?\(?\b\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}\b/g, '[telefone]');

export async function initAuditoria() {
  await q(`CREATE TABLE IF NOT EXISTS aud_execucoes (id SERIAL PRIMARY KEY, iniciada TIMESTAMPTZ DEFAULT now(), terminada TIMESTAMPTZ,
    dias INT, estado TEXT DEFAULT 'rodando', feitos JSONB DEFAULT '[]'::jsonb, resumo JSONB DEFAULT '{}'::jsonb)`);
  await q(`CREATE TABLE IF NOT EXISTS aud_ocorrencias (id SERIAL PRIMARY KEY, exec INT, condo_key TEXT, condo_nome TEXT, titulo TEXT, categoria TEXT,
    urgencia TEXT, tipo TEXT DEFAULT 'demanda', aberta_em TIMESTAMPTZ, aberta_por TEXT, reclamantes TEXT[] DEFAULT '{}', status TEXT DEFAULT 'aberta',
    responsavel TEXT, primeira_resposta_em TIMESTAMPTZ, respondido_por TEXT, resolvida_em TIMESTAMPTZ, resolvido_por TEXT,
    proxima_acao TEXT, acao_de TEXT, desde TIMESTAMPTZ, cobrancas INT DEFAULT 0, info_insuficiente BOOLEAN DEFAULT FALSE)`);
  await q(`CREATE TABLE IF NOT EXISTS aud_eventos (id SERIAL PRIMARY KEY, exec INT, ocorrencia INT, msg_id TEXT, quando TIMESTAMPTZ, autor TEXT, de TEXT,
    tipo TEXT, texto TEXT, prazo TIMESTAMPTZ, cumprido_em TIMESTAMPTZ, cumprido_msg TEXT)`);
  await q(`CREATE INDEX IF NOT EXISTS idx_aud_ev ON aud_eventos (exec, ocorrencia)`);
  // versão 2: só ACRESCENTA colunas nas tabelas da própria auditoria (a execução anterior continua guardada)
  for (const c of ['versao INT DEFAULT 1']) await q(`ALTER TABLE aud_execucoes ADD COLUMN IF NOT EXISTS ${c}`);
  for (const c of ['origem TEXT', 'necessidade TEXT', 'justificativa TEXT', 'aberta_pela_equipe BOOLEAN DEFAULT FALSE', 'validar TEXT', 'ia_respondeu_em TIMESTAMPTZ', 'reforcos INT DEFAULT 0', 'reaberta BOOLEAN DEFAULT FALSE'])
    await q(`ALTER TABLE aud_ocorrencias ADD COLUMN IF NOT EXISTS ${c}`);
  for (const c of ['natureza TEXT', 'evidencia TEXT', 'msg_texto TEXT']) await q(`ALTER TABLE aud_eventos ADD COLUMN IF NOT EXISTS ${c}`);
  // apuração contínua (21/12/2026): leitura pelo contexto
  for (const c of ['ja_realizado TEXT', 'retorno_morador BOOLEAN', 'res_contexto TEXT', 'res_contexto_em TIMESTAMPTZ', 'confianca TEXT', 'gravidade TEXT',
    'area TEXT', 'man_area TEXT', 'pedido TEXT', 'man_pedido TEXT', 'man_falta TEXT', 'assembleia TEXT', 'man_assembleia TEXT', 'man_classe TEXT', 'man_gravidade TEXT', 'man_nota TEXT', 'man_em TIMESTAMPTZ']) // man_* = correção feita pelo gestor (vale sobre a leitura da IA)
    await q(`ALTER TABLE aud_ocorrencias ADD COLUMN IF NOT EXISTS ${c}`);
  // conferência da resolução (29/12/2026): ver_* = segunda leitura, "a entrega final aconteceu?" (ver conferencia.js). Só acrescenta colunas.
  for (const c of ['ver_decisao TEXT', 'ver_tipo TEXT', 'ver_entrega TEXT', 'ver_evidencia TEXT', 'ver_falta TEXT', 'ver_depende TEXT', 'ver_motivo TEXT', 'ver_em TIMESTAMPTZ', 'ver_ult_ev INT'])
    await q(`ALTER TABLE aud_ocorrencias ADD COLUMN IF NOT EXISTS ${c}`);
}

// ---------- regras fixas (não dependem da IA) ----------
// resposta automática de ausência/férias/saudação: não é atendimento
export const AUTOMATICA = /(nosso atendimento ocorre|estou em per[ií]odo de f[eé]rias|n[aã]o estou dispon[ií]vel para atendimento|sua mensagem foi recebida e ser[aá] respondida|como posso ajudar\?\s*🕗)/i;
// mensagens da própria IA (Ana) não são de funcionário: indicadores separados
export const daIA = (m) => /assistente virtual|\(ia\)/i.test(m.author_name || '');
// quem escreveu de verdade: no número compartilhado ("Alpha Administradora") vale a assinatura no fim da mensagem
export function autorReal(m) {
  if (!daAlpha(m)) return String(m.author_name || 'Morador').trim().split(/\s+/)[0] || 'Morador';
  if (daIA(m)) return 'Ana (IA)';
  const n = nomeEquipe(m.author_name);
  if (n !== 'Equipe' && !/^(alpha|administradora|atendimento)$/i.test(n)) return n;
  const fim = String(m.text || '').trim().slice(-160);
  const a = fim.match(/\bAtt\b[\s:.,;-]*([A-ZÀ-Ú][a-zà-ú]+)/) || fim.match(/\n\s*([A-ZÀ-Ú][a-zà-ú]+)(?:\s+[A-ZÀ-Ú][a-zà-ú]+)?\s*\n?\s*\*?Alpha\s+(?:Administradora|Condom)/);
  return a ? a[1] : 'Equipe';
}
const CATS = ['manutenção', 'segurança', 'limpeza', 'financeiro', 'documento', 'obra', 'convivência', 'administrativo', 'outro'];
export function categoriaPadrao(c) { const k = normalize(c || ''); return CATS.find((x) => normalize(x) === k) || 'outro'; }
// prazo dito pela IA só vale se fizer sentido: não antes da mensagem e no máximo um ano depois
export function prazoValido(s, ref) {
  const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const r = new Date(ref).getTime();
  const ano = br(ref).getUTCFullYear();
  // ano devolvido errado (2020, 2025…): tenta o mesmo dia no ano da mensagem e no seguinte antes de desistir
  // sem hora (ou 00:00, que é "só a data"): vale o fim do expediente, 18h
  const semHora = !m[4] || (+m[4] === 0 && +m[5] === 0);
  const montar = (a, h, mi) => new Date(Date.UTC(a, +m[2] - 1, +m[3], h, mi) + OFFSET);
  const anos = +m[1] === ano ? [ano] : [+m[1], ano, ano + 1]; // só troca o ano quando a IA devolveu um ano diferente do da mensagem
  for (const a of anos) {
    let d = semHora ? montar(a, 18, 0) : montar(a, +m[4], +m[5]);
    // "ainda hoje" dito depois das 18h: até o fim do mesmo dia
    if (semHora && d.getTime() < r && montar(a, 23, 59).getTime() >= r) d = montar(a, 23, 59);
    if (d.getTime() >= r - 3600000 && d.getTime() <= r + 365 * DIA) return d;
  }
  // virada de ano legítima: data de janeiro dita em dezembro
  if (+m[1] === ano) { const d = semHora ? montar(ano + 1, 18, 0) : montar(ano + 1, +m[4], +m[5]); if (d.getTime() >= r && d.getTime() <= r + 60 * DIA) return d; }
  return null;
}
// prazo INTERNO da empresa para compromisso sem data dita: 18h do dia útil seguinte (parâmetro provisório, a definir pelo gestor)
export function proximoDiaUtil18(d) {
  const x = br(d);
  do { x.setUTCDate(x.getUTCDate() + 1); } while ([0, 6].includes(x.getUTCDay()));
  x.setUTCHours(18, 0, 0, 0);
  return new Date(x.getTime() + OFFSET);
}
const DA_EQUIPE = ['abertura_equipe', 'resposta', 'intencao', 'compromisso', 'encaminhamento', 'encaminhamento_terceiro', 'aguarda_aprovacao', 'agendamento', 'execucao', 'atualizacao', 'resolucao', 'descarte'];
const DO_MORADOR = ['abertura', 'reforco', 'cobranca', 'confirmacao_morador'];
const RETORNO = ['atualizacao', 'agendamento', 'encaminhamento', 'encaminhamento_terceiro', 'aguarda_aprovacao', 'execucao', 'resolucao'];
const EM_ANDAMENTO = /\b(sendo\s+\w+(ad|id)[oa]s?|realizando|em andamento|t[eé]cnico no local|profissional no local|iniciando|come[cç]ando|vou\s+\w+r\b|ir[aá]\s+\w+r\b)/i;
const CONCLUIDO = /(conclu[ií]d|finaliz|resolvid|funcionando|normalizad|substitu[ií]d[oa]|trocad[oa]|consertad|reparad|instalad[oa]\b(?!\s+novamente)|realizad[oa]|feit[oa]\b|entregue|religad|ajustad|solucion)/i;
// "bomba sendo instalada", "realizando a substituição": é execução em andamento, não resolução
export function tipoEfetivo(tipo, texto) {
  if (tipo !== 'resolucao') return tipo;
  const t = String(texto || '');
  return EM_ANDAMENTO.test(t) && !CONCLUIDO.test(t.replace(/sendo\s+\w+/gi, '')) ? 'execucao' : tipo;
}
export const STATUS = { sem_atendimento: 'Sem atendimento', atendimento_iniciado: 'Atendimento iniciado', em_analise: 'Em análise', encaminhado: 'Encaminhado', agendado: 'Agendado',
  em_execucao: 'Em execução', aguardando_terceiros: 'Aguardando terceiros', aguardando_aprovacao: 'Aguardando aprovação', resolvido: 'Resolvido',
  informacao_insuficiente: 'Informação insuficiente', cancelado_improcedente: 'Cancelado ou improcedente' };
export const FECHADOS = ['resolvido', 'cancelado_improcedente', 'resolvida', 'descartada'];
const POR_EVENTO = { encaminhamento: 'encaminhado', encaminhamento_terceiro: 'aguardando_terceiros', aguarda_aprovacao: 'aguardando_aprovacao', agendamento: 'agendado', execucao: 'em_execucao',
  resolucao: 'resolvido', confirmacao_morador: 'resolvido', descarte: 'cancelado_improcedente' };
// estado da ocorrência = consequência dos eventos em ordem (a IA não escolhe o status).
// Encaminhar, agendar ou começar a executar NÃO resolve: só "resolucao" (da equipe) ou "confirmacao_morador".
export function estadoPorEventos(evs) {
  let st = 'sem_atendimento', reaberta = false;
  for (const e of [...evs].sort((a, b) => new Date(a.quando) - new Date(b.quando))) {
    if (['reforco', 'cobranca'].includes(e.tipo)) { if (st === 'resolvido' || st === 'cancelado_improcedente') { st = 'atendimento_iniciado'; reaberta = true; } }
    else if (e.tipo === 'resposta' || e.tipo === 'abertura_equipe' || e.tipo === 'atualizacao') { if (st === 'sem_atendimento') st = 'atendimento_iniciado'; }
    else if (e.tipo === 'intencao' || e.tipo === 'compromisso') { if (st === 'sem_atendimento' || st === 'atendimento_iniciado') st = 'em_analise'; }
    else if (POR_EVENTO[e.tipo]) st = POR_EVENTO[e.tipo];
  }
  return { status: st, reaberta };
}

// ---------- IA (instrução própria desta auditoria; as instruções da Ana não são usadas nem alteradas) ----------
export const INSTR_AUD = `Você audita a gestão condominial da Alpha Administradora (administradora de condomínios) no grupo de WhatsApp de UM condomínio.
Recebe as OCORRÊNCIAS já abertas deste condomínio e um trecho de MENSAGENS em ordem, cada uma com [id], data completa, quem escreveu
(MORADOR, EQUIPE ALPHA com o nome, ou ASSISTENTE VIRTUAL) e o texto.

OCORRÊNCIA = um PROBLEMA ou PEDIDO do condomínio. A ocorrência é do PROBLEMA, não da pessoa:
- vários moradores falando do MESMO problema = UMA ocorrência (os demais entram como evento "reforco");
- o mesmo problema que já está na lista de ocorrências abertas NÃO vira ocorrência nova: gere eventos nela;
- problemas diferentes na mesma mensagem = ocorrências diferentes.

CRITÉRIO PRINCIPAL: a situação exige ATUAÇÃO DA GESTÃO CONDOMINIAL? Analise o contexto completo da conversa.
NÃO descarte só porque a conversa é entre moradores ou porque ninguém pediu nada expressamente à Alpha. Podem ser demandas legítimas, mesmo sem
pedido expresso: estacionamento irregular, segurança, equipamentos, manutenção, descumprimento de normas (barulho, lixo, animais, uso indevido),
áreas comuns, limpeza, cobranças e documentos. Para toda ocorrência informe:
  necessidade = "sim" (exige atuação da gestão), "duvida" (pode exigir; precisa de validação humana) ou "nao" (não exige: conversa social,
  agradecimento, oferta de serviço, assunto particular entre vizinhos já resolvido por eles mesmos, informação sem problema);
  justificativa = 1 frase dizendo por quê (obrigatória; cite o que na conversa leva a essa conclusão).
Registre também as de necessidade "nao" que pareçam um problema (para constarem como descartadas com justificativa). Ignore apenas cumprimentos,
agradecimentos soltos e a rotina de vistoria ("elevador ok", "iluminação ok", "estou no condomínio", "estou saindo").

ORIGEM da ocorrência:
- "reclamacao_morador": nasceu de mensagem de morador/síndico;
- quando a própria EQUIPE ALPHA levanta o assunto sem ninguém ter pedido, crie a ocorrência com o evento "abertura_equipe" e classifique:
  "preventiva" (a equipe identificou um problema antes de qualquer reclamação), "vistoria" (providência decorrente de vistoria no local),
  "manutencao_programada" (serviço periódico ou já programado: dedetização, limpeza de caixa d'água, jardinagem, manutenção de elevador),
  "obrigacao_administrativa" (assembleia, edital, boleto, prestação de contas, seguro, laudo, documento).
  VERIFIQUE A ORIGEM: se algum morador já tinha reclamado do mesmo problema (nas mensagens ou na lista de ocorrências), NÃO é preventiva:
  use a ocorrência do morador. Comunicado da Alpha que apenas informa, sem problema nem tarefa, não é ocorrência.

EVENTOS: para cada mensagem que mexe numa ocorrência, um evento com o [id] da mensagem:
- do MORADOR: "abertura" (primeira mensagem do problema), "reforco" (outra pessoa relata o mesmo problema), "cobranca" (alguém cobra retorno
  de algo já pedido), "confirmacao_morador" (morador confirma que foi resolvido: "já arrumaram", "voltou a funcionar", "resolvido, obrigado").
- da EQUIPE ALPHA (ou do ASSISTENTE VIRTUAL):
  "resposta": respondeu sem assumir tarefa. Informe natureza = "informacao" (deu um dado), "explicacao" (explicou causa/regra) ou "orientacao" (disse o que o morador deve fazer);
  "intencao": manifestou intenção vaga, sem ação definida ("vamos ver isso", "vou tentar", "podemos avaliar");
  "compromisso": ASSUMIU uma ação concreta e futura ("vou verificar", "vou providenciar", "vou solicitar o técnico", "vou agendar", "retorno amanhã",
     "na próxima visita providencio"). Explicar, esclarecer ou contar o que já foi feito NÃO é compromisso;
  "encaminhamento": passou para outro setor ou colega da Alpha (financeiro, vistoriador, supervisor);
  "encaminhamento_terceiro": acionou ou depende de técnico, empresa, seguradora, concessionária, conservadora, fornecedor;
  "aguarda_aprovacao": depende de aprovação do síndico, do conselho, da assembleia ou de orçamento a aprovar pelos moradores;
  "agendamento": marcou data para serviço ou visita;
  "execucao": serviço EM ANDAMENTO ("técnico no local", "realizando a troca", "bomba sendo instalada");
  "atualizacao": deu notícia do andamento sem mudar a situação;
  "resolucao": informou que o problema FOI resolvido ou o serviço FOI concluído;
  "descarte": não procede ou não é com a administradora;
  "abertura_equipe": ver ORIGEM.
Uma mensagem pode gerar mais de um evento (ex.: "compromisso" e "encaminhamento_terceiro"; ou eventos em ocorrências diferentes).
RESPOSTA COLETIVA: mensagem da equipe para o grupo todo ("Prezados moradores", "Pessoal"), sem marcar nem citar quem pediu, VALE como evento da
ocorrência quando trata do MESMO problema. O que decide é o assunto, não a quem foi dirigida.
RESOLUÇÃO COLETIVA: quando a equipe informa que um problema foi resolvido, gere "resolucao" em TODAS as ocorrências abertas daquele mesmo problema.
RESOLUÇÃO EXIGE EVIDÊNCIA COMPATÍVEL COM O PROBLEMA ORIGINAL: em todo evento "resolucao" ou "confirmacao_morador" informe evidencia = o trecho
LITERAL da mensagem (copiado, até 120 caracteres) que mostra que AQUELE problema foi resolvido. "Edital fixado" não resolve "decoração de Natal";
"vistoria realizada", "elevador ok" ou "portão ok" só resolvem se a ocorrência é exatamente sobre aquele item. Encaminhar, agendar ou começar a
executar NÃO é resolução. Na dúvida, NÃO gere "resolucao".
"prazo": só quando a mensagem diz quando ("amanhã", "até sexta", "dia 17 às 14h"). Calcule a partir da DATA DA PRÓPRIA MENSAGEM e devolva
AAAA-MM-DD HH:MM com o ANO correto (o da data da mensagem; se a data cair antes da mensagem, é o ano seguinte). Sem data dita: deixe "".

Para cada ocorrência tocada (nova ou existente), informe em "estado": proxima_acao = a providência concreta que AINDA falta ("técnico do portão
ainda não veio: confirmar a visita", "dar retorno ao morador sobre o orçamento"); "" se nada falta. info_insuficiente = true quando as
mensagens não permitem saber o que foi pedido ou o que aconteceu.
Nunca invente: evento sem mensagem correspondente não existe. "resumo" de cada evento: até 140 caracteres, fiel à mensagem.

Responda SOMENTE JSON:
{"ocorrencias":[{"ref":"n1","titulo":"","categoria":"manutenção|segurança|limpeza|financeiro|documento|obra|convivência|administrativo|outro","urgencia":"urgente|alta|normal|baixa","origem":"reclamacao_morador|preventiva|vistoria|manutencao_programada|obrigacao_administrativa","necessidade":"sim|duvida|nao","justificativa":""}],
 "eventos":[{"oc":"n1 ou id numérico","msg_id":"","tipo":"","natureza":"","resumo":"","evidencia":"","prazo":""}],
 "estado":[{"oc":"n1 ou id","proxima_acao":"","info_insuficiente":false}]}`;

const LOTE = 120;
// mensagem da equipe que se dirige a uma pessoa: "Sra. Marise, bom dia", "Boa tarde, Rosalene!", "Senhor Felipe,", "Oi Alexandre"
export const RESPONDE_PESSOA = /^\W*(?:(?:bom dia|boa tarde|boa noite|ol[aá]|oi)[\s,!.]*)?(?:sr\.?a?\.?|sra\.?|senhora?|seu|dona|d\.)\s+[A-ZÀ-Ú@]|^\W*(?:bom dia|boa tarde|boa noite|ol[aá]|oi)[\s,!.]+(?!pessoal|prezad|morador|a todos|todos|senhores|gente|vizinh)[A-ZÀ-Ú][a-zà-ú]{2,}\s*[,!]/i;
const ORIGENS = ['reclamacao_morador', 'preventiva', 'vistoria', 'manutencao_programada', 'obrigacao_administrativa'];
export async function condominios() {
  const { itens } = await universo();
  const chats = (await q(`SELECT jid, condo_key, condo_name FROM chats WHERE condo_key IS NOT NULL AND kind IN ('moradores','sindico','conselho')`)).rows;
  const m = new Map();
  for (const c of chats) {
    if (!m.has(c.condo_key)) m.set(c.condo_key, { condo_key: c.condo_key, nome: c.condo_name, responsavel: null, chats: [] });
    m.get(c.condo_key).chats.push(c.jid);
  }
  for (const i of itens || []) if (i.condo_key && m.has(i.condo_key)) { m.get(i.condo_key).responsavel = i.vistoriador || null; m.get(i.condo_key).nome = i.nome || m.get(i.condo_key).nome; }
  return [...m.values()];
}
export const rotulo = (m) => (!daAlpha(m) ? `MORADOR (${autorReal(m)})` : daIA(m) ? 'ASSISTENTE VIRTUAL (Ana)' : `EQUIPE ALPHA (${autorReal(m)})`);

async function processarCondo(exec, c, desde) {
  const msgs = (await q(`SELECT id, ts, author_name, from_me, text, quoted_id FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts`,
    [c.chats, desde])).rows.filter((m) => !(daAlpha(m) && AUTOMATICA.test(m.text)));
  let chamadas = 0, falhas = 0;
  for (let i = 0; i < msgs.length; i += LOTE) {
    const lote = msgs.slice(i, i + LOTE);
    const limite = new Date(new Date(lote[0].ts).getTime() - 3 * DIA);
    const abertas = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND condo_key = $2 AND COALESCE(necessidade, 'sim') <> 'nao'
      AND (NOT (status = ANY($4)) OR resolvida_em > $3) ORDER BY id`, [exec, c.condo_key, limite, FECHADOS])).rows;
    const entrada = `Condomínio: ${c.nome}.\n\nOCORRÊNCIAS ABERTAS:\n` +
      (abertas.length ? abertas.map((o) => `id=${o.id} [${STATUS[o.status] || o.status}] aberta ${fmtC(o.aberta_em)} por ${o.aberta_por || '?'}: ${o.titulo}${o.proxima_acao ? ` · falta: ${o.proxima_acao}` : ''}`).join('\n') : '(nenhuma)') +
      `\n\nMENSAGENS:\n${lote.map((m) => `[${m.id}] ${fmtC(m.ts)} ${rotulo(m)}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')}`;
    let r = null;
    try { r = await gerarJSON(INSTR_AUD, entrada, { tarefa: 'Auditoria gerencial (reprocessamento)', pensar: true }); chamadas++; } catch (e) { console.error('[auditoria]', c.nome, e.message); }
    if (!r) { falhas++; continue; }
    await gravarLote(exec, c, lote, abertas, r);
    await new Promise((ok) => setTimeout(ok, 400)); // devagar, para não disputar com o atendimento
  }
  return { mensagens: msgs.length, chamadas, falhas };
}

export async function gravarLote(exec, c, lote, abertas, r) {
  const porId = new Map(lote.map((m) => [String(m.id), m]));
  const existentes = new Map(abertas.map((o) => [String(o.id), o.id]));
  const novas = new Map((r.ocorrencias || []).filter((o) => o && o.ref && o.titulo).map((o) => [String(o.ref), o]));
  const criadas = new Map();
  const tocadas = new Set();
  const evs = (r.eventos || []).filter((e) => e && porId.has(String(e.msg_id)) && [...DA_EQUIPE, ...DO_MORADOR].includes(e.tipo))
    .sort((a, b) => new Date(porId.get(String(a.msg_id)).ts) - new Date(porId.get(String(b.msg_id)).ts));
  for (const e of evs) {
    const m = porId.get(String(e.msg_id));
    const equipe = daAlpha(m);
    // quem pode gerar o quê: evento de equipe só com mensagem da equipe; evento de morador só com mensagem de morador
    if (equipe !== DA_EQUIPE.includes(e.tipo)) continue;
    const ia = equipe && daIA(m);
    const tipo = tipoEfetivo(e.tipo, m.text);
    let ocId = existentes.get(String(e.oc)) || criadas.get(String(e.oc));
    if (!ocId && novas.has(String(e.oc))) {
      const n = novas.get(String(e.oc));
      // ocorrência nasce da primeira mensagem ligada a ela (autor e horário reais); a origem é conferida pelo autor dessa mensagem
      // conferência da origem: se a mensagem da equipe responde a alguém (cita uma mensagem ou se dirige a uma pessoa), houve pedido antes:
      // não é iniciativa da equipe, mesmo que o pedido original não esteja neste trecho
      const respondeAlguem = equipe && (!!m.quoted_id || RESPONDE_PESSOA.test(String(m.text || '').trim()));
      const pelaEquipe = equipe && !ia && !respondeAlguem;
      if (respondeAlguem && !ia) n.justificativa = `${n.justificativa || ''} [origem conferida: a equipe responde a um pedido anterior não localizado no trecho]`.trim();
      const origem = !pelaEquipe ? 'reclamacao_morador' : (ORIGENS.includes(n.origem) && n.origem !== 'reclamacao_morador' ? n.origem : 'preventiva');
      const nec = ['sim', 'duvida', 'nao'].includes(n.necessidade) ? n.necessidade : 'duvida';
      const ins = await q(`INSERT INTO aud_ocorrencias (exec, condo_key, condo_nome, titulo, categoria, urgencia, tipo, aberta_em, aberta_por, responsavel, origem, necessidade, justificativa, aberta_pela_equipe, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'sem_atendimento') RETURNING id`,
      [exec, c.condo_key, c.nome, String(n.titulo).slice(0, 120), categoriaPadrao(n.categoria), ['urgente', 'alta', 'normal', 'baixa'].includes(n.urgencia) ? n.urgencia : 'normal',
        nec === 'nao' ? 'descartada' : 'demanda', m.ts, autorReal(m), c.responsavel, origem, nec, String(n.justificativa || '').slice(0, 300), pelaEquipe]);
      ocId = ins.rows[0].id; criadas.set(String(e.oc), ocId);
    }
    if (!ocId) continue;
    const rep = await q(`SELECT 1 FROM aud_eventos WHERE exec = $1 AND ocorrencia = $2 AND msg_id = $3 AND tipo = $4`, [exec, ocId, String(m.id), tipo]);
    if (rep.rows.length) continue;
    // evidência da resolução: precisa ser trecho que existe na mensagem
    let evid = String(e.evidencia || '').trim().slice(0, 160);
    if (evid && !normalize(String(m.text)).includes(normalize(evid).slice(0, 40))) evid = '';
    await q(`INSERT INTO aud_eventos (exec, ocorrencia, msg_id, quando, autor, de, tipo, texto, prazo, natureza, evidencia, msg_texto) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [exec, ocId, String(m.id), m.ts, autorReal(m), !equipe ? 'morador' : ia ? 'ia' : 'equipe', tipo, String(e.resumo || '').slice(0, 200), prazoValido(e.prazo, m.ts),
        tipo === 'resposta' && ['informacao', 'explicacao', 'orientacao'].includes(e.natureza) ? e.natureza : null, evid || null, mascarar(String(m.text).replace(/\s+/g, ' ').slice(0, 320))]);
    tocadas.add(ocId);
  }
  const estados = new Map((r.estado || []).filter((x) => x).map((x) => [existentes.get(String(x.oc)) || criadas.get(String(x.oc)), x]));
  for (const id of tocadas) await recalcular(exec, id, estados.get(id), lote[lote.length - 1].ts);
  for (const [id, est] of estados) if (id && !tocadas.has(id)) await recalcular(exec, id, est, lote[lote.length - 1].ts);
}

// recalcula a ocorrência a partir dos eventos gravados (status, 1ª resposta, resolução, compromissos, quem deve agir)
export async function recalcular(exec, id, est, agoraLote) {
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1 AND ocorrencia = $2 ORDER BY quando, id`, [exec, id])).rows;
  if (!evs.length) return;
  const o = (await q(`SELECT * FROM aud_ocorrencias WHERE id = $1`, [id])).rows[0];
  let { status, reaberta } = estadoPorEventos(evs);
  // leitura pelo contexto (apuração contínua): a IA pode dizer que o assunto se resolveu sem mensagem formal, ou que não é da gestão
  const txt = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
  if (txt(est?.sem_atuacao) && o.necessidade !== 'nao') {
    await q(`UPDATE aud_ocorrencias SET necessidade = 'nao', tipo = 'descartada', justificativa = $2 WHERE id = $1`, [id, txt(est.sem_atuacao)]);
    o.necessidade = 'nao';
  }
  let resCtx = o.res_contexto, resCtxEm = o.res_contexto_em;
  if (txt(est?.resolvida_pelo_contexto)) { resCtx = txt(est.resolvida_pelo_contexto); resCtxEm = agoraLote || evs[evs.length - 1].quando; }
  // nova reclamação depois da resolução pelo contexto desfaz essa leitura
  if (resCtx && evs.some((e) => e.de === 'morador' && ['reforco', 'cobranca'].includes(e.tipo) && new Date(e.quando) > new Date(resCtxEm))) { resCtx = null; resCtxEm = null; }
  const porContexto = !!resCtx && status !== 'resolvido' && status !== 'cancelado_improcedente';
  if (porContexto) status = 'resolvido';
  const info = typeof est?.info_insuficiente === 'boolean' ? est.info_insuficiente : o.info_insuficiente;
  if (info && !FECHADOS.includes(status)) status = 'informacao_insuficiente';
  // 1ª resposta de FUNCIONÁRIO (a da Ana é contada à parte); a mensagem em que a equipe abriu a tarefa não é "resposta"
  const prim = evs.find((e) => e.de === 'equipe' && e.tipo !== 'abertura_equipe');
  const primIA = evs.find((e) => e.de === 'ia');
  const res = [...evs].reverse().find((e) => e.tipo === 'resolucao' || e.tipo === 'confirmacao_morador');
  const resEquipe = [...evs].reverse().find((e) => e.tipo === 'resolucao');
  // compromisso cumprido = a equipe voltou depois com notícia, agendamento, encaminhamento, execução ou resolução
  for (const cp of evs.filter((e) => e.tipo === 'compromisso')) {
    const depois = evs.find((e) => e.de !== 'morador' && new Date(e.quando) > new Date(cp.quando) && RETORNO.includes(e.tipo));
    await q(`UPDATE aud_eventos SET cumprido_em = $2, cumprido_msg = $3 WHERE id = $1`, [cp.id, depois ? depois.quando : null, depois ? depois.msg_id : null]);
  }
  const reclamantes = [...new Set(evs.filter((e) => e.de === 'morador' && ['abertura', 'reforco', 'cobranca'].includes(e.tipo)).map((e) => e.autor))];
  const ultEquipe = [...evs].reverse().find((e) => e.de === 'equipe');
  const ultComp = [...evs].reverse().find((e) => e.tipo === 'compromisso' && e.de === 'equipe');
  const aberta = !FECHADOS.includes(status);
  const terceiro = ['aguardando_terceiros', 'aguardando_aprovacao', 'agendado'].includes(status);
  const acaoDe = !aberta ? null : terceiro ? `${ultEquipe?.autor || o.responsavel || 'Equipe'} (acompanhar)` : (ultComp?.autor || ultEquipe?.autor || o.responsavel || 'Sem responsável');
  // pontos que pedem validação humana
  const val = [];
  if (o.necessidade === 'duvida') val.push('dúvida se exige atuação da gestão');
  if (porContexto) val.push('resolvida pelo contexto, sem mensagem formal: ' + resCtx);
  else if (status === 'resolvido' && !res?.evidencia) val.push('resolução sem trecho de evidência na mensagem');
  if (est?.confianca === 'baixa') val.push('baixa confiança da leitura');
  if (status === 'informacao_insuficiente') val.push('informações insuficientes');
  await q(`UPDATE aud_ocorrencias SET status = $2, primeira_resposta_em = $3, respondido_por = $4, resolvida_em = $5, resolvido_por = $6, reclamantes = $7,
      cobrancas = $8, proxima_acao = CASE WHEN $9 THEN COALESCE($10, proxima_acao) ELSE NULL END, info_insuficiente = $11, acao_de = $12, desde = $13,
      validar = $14, ia_respondeu_em = $15, reforcos = $16, reaberta = $17, res_contexto = $18, res_contexto_em = $19,
      ja_realizado = COALESCE($20, ja_realizado), retorno_morador = COALESCE($21, retorno_morador), confianca = COALESCE($22, confianca), gravidade = COALESCE($23, gravidade), area = COALESCE($24, area), pedido = COALESCE($25, pedido), assembleia = COALESCE($26, assembleia) WHERE id = $1`,
  [id, status, prim?.quando || null, prim?.autor || null, status === 'resolvido' ? (porContexto ? resCtxEm : res?.quando) : null, status === 'resolvido' ? (porContexto ? 'contexto' : (resEquipe?.autor || res?.autor)) : null, reclamantes,
    evs.filter((e) => e.tipo === 'cobranca').length, aberta, est?.proxima_acao ? String(est.proxima_acao).slice(0, 200) : null, !!info, acaoDe,
    aberta ? (ultEquipe?.quando || evs[0].quando) : null, val.join('; ') || null, primIA?.quando || null, evs.filter((e) => e.tipo === 'reforco').length, reaberta,
    resCtx, resCtxEm, txt(est?.ja_realizado), typeof est?.retorno_morador === 'boolean' ? est.retorno_morador : null,
    ['alta', 'media', 'baixa'].includes(est?.confianca) ? est.confianca : null, ['alta', 'media', 'baixa'].includes(est?.gravidade) ? est.gravidade : null,
    ['administrativo', 'operacional'].includes(est?.area) ? est.area : null, ['chamado', 'duvida'].includes(est?.pedido) ? est.pedido : null, txt(est?.assembleia)]);
}

// ---------- execução (em segundo plano; retoma se o serviço reiniciar) ----------
let rodando = false;
export async function backup() {
  const x = br(new Date());
  const nome = `demandas_bkp_${x.getUTCFullYear()}${p2(x.getUTCMonth() + 1)}${p2(x.getUTCDate())}_${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}`;
  await q(`CREATE TABLE IF NOT EXISTS ${nome} AS TABLE demandas`);
  const n = (await q(`SELECT COUNT(*)::int AS n FROM ${nome}`)).rows[0].n;
  await setSetting('aud_ultimo_backup', JSON.stringify({ nome, n, em: new Date().toISOString() }));
  return { nome, n };
}
export async function reprocessar({ dias = 30, avisar = async () => {} } = {}) {
  if (rodando) return { ocupado: true };
  rodando = true;
  try {
    await initAuditoria();
    dias = Math.max(3, Math.min(60, Number(dias) || 30));
    // só retoma execução interrompida da MESMA versão; execuções concluídas nunca são sobrescritas
    let ex = (await q(`SELECT * FROM aud_execucoes WHERE estado = 'rodando' AND versao = 2 AND iniciada > now() - interval '24 hours' ORDER BY id DESC LIMIT 1`)).rows[0];
    if (!ex) ex = (await q(`INSERT INTO aud_execucoes (dias, versao) VALUES ($1, 2) RETURNING *`, [dias])).rows[0];
    const desde = new Date(new Date(ex.iniciada).getTime() - ex.dias * DIA).toISOString();
    const feitos = new Set(ex.feitos || []);
    const lista = await condominios();
    const tot = { mensagens: 0, chamadas: 0, falhas: 0 };
    let k = 0;
    for (const c of lista) {
      k++;
      if (feitos.has(c.condo_key)) continue;
      const r = await processarCondo(ex.id, c, desde);
      for (const x of Object.keys(tot)) tot[x] += r[x];
      feitos.add(c.condo_key);
      await q(`UPDATE aud_execucoes SET feitos = $2 WHERE id = $1`, [ex.id, JSON.stringify([...feitos])]);
      if (k % 25 === 0) await avisar(`⏳ Auditoria: ${k} de ${lista.length} condomínios reprocessados…`);
    }
    await q(`UPDATE aud_execucoes SET estado = 'concluida', terminada = now(), resumo = $2 WHERE id = $1`, [ex.id, JSON.stringify(tot)]);
    return { exec: ex.id, condominios: lista.length, ...tot };
  } finally { rodando = false; }
}
async function execucoesConcluidas() { return (await q(`SELECT * FROM aud_execucoes WHERE estado = 'concluida' ORDER BY id`)).rows; }
export async function situacaoExec() {
  await initAuditoria();
  const todas = (await q(`SELECT id, estado, versao, iniciada, terminada FROM aud_execucoes ORDER BY id`)).rows;
  let bk = null; try { bk = JSON.parse(await getSetting('aud_ultimo_backup', 'null')); } catch {}
  return { exec: todas[todas.length - 1] || null, todas, rodando, backup: bk };
}
// Apaga SOMENTE dados experimentais da auditoria (tabelas aud_), e só de execuções que NÃO são as duas mais recentes concluídas.
// Nunca toca em demandas, messages, chats, settings de atendimento, carteira ou qualquer outro dado de produção.
export async function limpar() {
  await initAuditoria();
  const manter = [...(await execucoesConcluidas()).slice(-2).map((e) => e.id), ...(await q(`SELECT id FROM aud_execucoes WHERE estado = 'continua'`)).rows.map((e) => e.id)];
  const r = await q(`DELETE FROM aud_execucoes WHERE NOT (id = ANY($1)) RETURNING id`, [manter]);
  const ids = r.rows.map((x) => x.id);
  if (ids.length) { await q(`DELETE FROM aud_eventos WHERE exec = ANY($1)`, [ids]); await q(`DELETE FROM aud_ocorrencias WHERE exec = ANY($1)`, [ids]); }
  return { apagadas: ids, mantidas: manter };
}

// ---------- relatórios ----------
const CLASSES = ['Não atendida', 'Atendida, não atualizada', 'Resolvida, não encerrada', 'Duplicada', 'Aguarda terceiros', 'Aguarda retorno do funcionário', 'Aberta indevidamente', 'Informações insuficientes'];
const mediana = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const hm = (min) => (min == null ? '—' : min < 90 ? `${Math.round(min)} min` : `${(min / 60).toFixed(1)} h`);
const respMin = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 60000 : null);
const pct = (a, b) => (b ? Math.round((100 * a) / b) : '');
const ORIGEM_NOME = { reclamacao_morador: 'Reclamação de morador', preventiva: 'Problema identificado preventivamente', vistoria: 'Providência decorrente de vistoria',
  manutencao_programada: 'Manutenção programada', obrigacao_administrativa: 'Obrigação administrativa' };
const ehResolvida = (o) => ['resolvido', 'resolvida'].includes(o.status);
const ehDescartada = (o) => o.necessidade === 'nao' || o.tipo === 'aviso' || o.tipo === 'descartada' || ['cancelado_improcedente', 'descartada'].includes(o.status);
const ehSem = (o) => ['sem_atendimento', 'aberta'].includes(o.status);

// indicadores de uma execução (serve para a 1ª e para a 2ª versão)
async function indicadoresExec(ex) {
  const ocs = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1`, [ex.id])).rows;
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1`, [ex.id])).rows;
  const val = ocs.filter((o) => !ehDescartada(o));
  const ab = val.filter((o) => !ehResolvida(o));
  const fim = new Date(ex.terminada || ex.iniciada);
  const ocPorId = new Map(ocs.map((o) => [o.id, o]));
  const comp = evs.filter((e) => e.tipo === 'compromisso' && e.de !== 'ia' && !/^(assistente|ana)/i.test(e.autor || ''));
  const venc = comp.filter((e) => !e.cumprido_em && !ehResolvida(ocPorId.get(e.ocorrencia) || {}) && fim > new Date(e.prazo || proximoDiaUtil18(e.quando)));
  return { total: val.length, abertas: ab.length, resolvidas: val.filter(ehResolvida).length, sem: ab.filter(ehSem).length,
    med: mediana(val.filter((o) => !o.aberta_pela_equipe).map((o) => respMin(o.aberta_em, o.primeira_resposta_em)).filter((x) => x != null && x >= 0)),
    datas: evs.filter((e) => e.prazo && new Date(e.prazo) < new Date(e.quando) - 3600000).length, equipe: val.filter((o) => o.respondido_por === 'Equipe').length,
    comp: comp.length, venc: venc.length, desc: ocs.filter(ehDescartada).length, pelaEquipe: val.filter((o) => o.aberta_pela_equipe).length };
}

export async function relatorio() {
  const execs = await execucoesConcluidas();
  const ex = execs[execs.length - 1];
  if (!ex) return null;
  const anterior = execs.length > 1 ? execs[execs.length - 2] : null;
  const desde = new Date(new Date(ex.iniciada).getTime() - ex.dias * DIA);
  const fim = new Date(ex.terminada || ex.iniciada);
  const ocs = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 ORDER BY id`, [ex.id])).rows;
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1 ORDER BY quando, id`, [ex.id])).rows;
  const fichas = (await q(`SELECT * FROM demandas WHERE aberta_em > $1 AND aberta_em <= $2 ORDER BY id`, [desde, fim])).rows;
  const ocPorId = new Map(ocs.map((o) => [o.id, o]));
  const ocPorMsg = new Map();
  for (const e of evs) if (!ocPorMsg.has(e.msg_id)) ocPorMsg.set(e.msg_id, e.ocorrencia);
  const validas = ocs.filter((o) => !ehDescartada(o));
  const descartadas = ocs.filter(ehDescartada);
  const linhaOc = (o) => ({ id_ocorrencia: o.id, condominio: o.condo_nome, condo_key: o.condo_key, carteira: o.responsavel || 'Sem responsável', problema: o.titulo, categoria: o.categoria, urgencia: o.urgencia,
    origem: ORIGEM_NOME[o.origem] || o.origem || '', aberta_pela_equipe: o.aberta_pela_equipe ? 'sim' : 'não', necessidade_gestao: o.necessidade || '', justificativa: o.justificativa || '',
    status: STATUS[o.status] || o.status, aberta_em: iso(o.aberta_em), aberta_por: o.aberta_por || '', reclamantes: (o.reclamantes || []).length, reforcos: o.reforcos || 0, cobrancas: o.cobrancas || 0,
    primeira_resposta_em: iso(o.primeira_resposta_em), respondido_por: o.respondido_por || '', min_ate_1a_resposta: respMin(o.aberta_em, o.primeira_resposta_em) == null ? '' : Math.round(respMin(o.aberta_em, o.primeira_resposta_em)),
    ana_respondeu_em: iso(o.ia_respondeu_em), resolvida_em: iso(o.resolvida_em), resolvido_por: o.resolvido_por || '', horas_ate_resolver: o.resolvida_em ? Math.round(respMin(o.aberta_em, o.resolvida_em) / 6) / 10 : '',
    reaberta: o.reaberta ? 'sim' : 'não', providencia_que_falta: o.proxima_acao || '', por_quem: o.acao_de || '', desde: iso(o.desde), validar: o.validar || '' });

  // relação ficha antiga ↔ ocorrência: mesma mensagem; senão mesmo condomínio, mesmo autor, até 60 min
  const idsFichas = [...new Set(fichas.flatMap((f) => (f.msg_ids || []).map(String)))];
  const msgFicha = new Map((idsFichas.length ? (await q(`SELECT id, ts, author_name, from_me, text FROM messages WHERE id = ANY($1)`, [idsFichas])).rows : []).map((m) => [String(m.id), m]));
  const evCondo = new Map();
  for (const e of evs) { const o = ocPorId.get(e.ocorrencia); if (!o) continue; if (!evCondo.has(o.condo_key)) evCondo.set(o.condo_key, []); evCondo.get(o.condo_key).push(e); }
  const acharOc = (f) => {
    const direto = (f.msg_ids || []).map((i) => ocPorMsg.get(String(i))).find(Boolean);
    if (direto) return direto;
    const m = (f.msg_ids || []).map((i) => msgFicha.get(String(i))).find(Boolean);
    if (!m) return null;
    const quem = normalize(autorReal(m));
    const perto = (evCondo.get(f.condo_key) || []).filter((e) => Math.abs(new Date(e.quando) - new Date(m.ts)) <= 3600000 && normalize(e.autor || '') === quem);
    perto.sort((a, b) => Math.abs(new Date(a.quando) - new Date(m.ts)) - Math.abs(new Date(b.quando) - new Date(m.ts)));
    return perto.length ? perto[0].ocorrencia : null;
  };
  // fichas históricas abertas, todas, classificadas (nada é alterado nelas)
  const abertasHist = fichas.filter((f) => ['aberta', 'encaminhada', 'agendada'].includes(f.status));
  const jaVista = new Set();
  const classif = abertasHist.map((f) => {
    const o = ocPorId.get(acharOc(f)) || null;
    let classe, motivo;
    if (!o) { classe = 'Informações insuficientes'; motivo = (f.msg_ids || []).length ? 'não foi possível relacionar a ficha a uma ocorrência do reprocessamento (conferir à mão)' : 'ficha sem mensagem de origem'; }
    else if (ehDescartada(o)) { classe = 'Aberta indevidamente'; motivo = o.justificativa || 'não exige atuação da gestão'; }
    else if (jaVista.has(o.id)) { classe = 'Duplicada'; motivo = `mesmo problema da ocorrência ${o.id}: ${o.titulo}`; }
    else if (o.status === 'informacao_insuficiente') { classe = 'Informações insuficientes'; motivo = 'as mensagens não permitem concluir'; }
    else if (ehResolvida(o)) { classe = 'Resolvida, não encerrada'; motivo = `resolvida em ${iso(o.resolvida_em)} por ${o.resolvido_por || '?'}`; }
    else if (['aguardando_terceiros', 'aguardando_aprovacao', 'agendado'].includes(o.status)) { classe = 'Aguarda terceiros'; motivo = `${STATUS[o.status]}: ${o.proxima_acao || ''}`; }
    else if (ehSem(o)) { classe = 'Não atendida'; motivo = 'nenhuma mensagem da equipe sobre o assunto'; }
    else if (f.status === 'aberta' || !f.primeira_resposta_em) { classe = 'Atendida, não atualizada'; motivo = `${STATUS[o.status]}; 1ª resposta em ${iso(o.primeira_resposta_em || o.ia_respondeu_em)} por ${o.respondido_por || (o.ia_respondeu_em ? 'Ana (IA)' : '?')}`; }
    else { classe = 'Aguarda retorno do funcionário'; motivo = `${STATUS[o.status]}: ${o.proxima_acao || 'sem conclusão'}`; }
    if (o && !ehDescartada(o)) jaVista.add(o.id);
    return { id_ficha: f.id, condominio: f.condo_nome, carteira: f.responsavel || 'Sem responsável', titulo: f.titulo, aberta_em: iso(f.aberta_em), status_atual_da_ficha: f.status,
      classificacao: classe, motivo, id_ocorrencia: o ? o.id : '', status_na_auditoria: o ? (STATUS[o.status] || o.status) : '', providencia_que_falta: o && !FECHADOS.includes(o.status) ? (o.proxima_acao || '') : '' };
  });
  const tabelaFichas = (chave) => {
    const m = new Map();
    for (const l of classif) { const k = l[chave]; if (!m.has(k)) m.set(k, Object.fromEntries([[chave, k], ['fichas_abertas', 0], ...CLASSES.map((c) => [c, 0])])); const x = m.get(k); x.fichas_abertas++; x[l.classificacao]++; }
    return [...m.values()].sort((a, b) => b.fichas_abertas - a.fichas_abertas);
  };

  // pendências efetivas: exigem atuação, não resolvidas, com informação suficiente
  const efetivas = validas.filter((o) => o.necessidade !== 'duvida' && !FECHADOS.includes(o.status) && o.status !== 'informacao_insuficiente').map((o) => ({
    id_ocorrencia: o.id, condominio: o.condo_nome, carteira: o.responsavel || 'Sem responsável', problema: o.titulo, urgencia: o.urgencia, status: STATUS[o.status] || o.status, origem: ORIGEM_NOME[o.origem] || '',
    providencia_que_falta: o.proxima_acao || (o.status === 'sem_atendimento' ? 'dar a primeira resposta' : 'dar retorno ou concluir'), por_quem: o.acao_de || o.responsavel || 'Sem responsável',
    desde: iso(o.desde || o.aberta_em), dias_parado: Math.floor((fim - new Date(o.desde || o.aberta_em)) / DIA),
    conferir: Math.floor((fim - new Date(o.desde || o.aberta_em)) / DIA) >= 10 && ['em_execucao', 'agendado', 'aguardando_terceiros'].includes(o.status) ? 'parada há 10 dias ou mais: pode ter sido resolvida sem aviso no grupo' : '', aberta_em: iso(o.aberta_em), reclamantes: (o.reclamantes || []).length, cobrancas: o.cobrancas || 0,
  })).sort((a, b) => b.dias_parado - a.dias_parado);

  // compromissos (só de funcionários; os da Ana vão para a aba dela)
  const linhaComp = (e) => {
    const o = ocPorId.get(e.ocorrencia) || {};
    const limite = e.prazo || proximoDiaUtil18(e.quando);
    const sit = e.cumprido_em ? (new Date(e.cumprido_em) <= new Date(limite) ? 'Cumprido no prazo' : 'Cumprido com atraso')
      : (FECHADOS.includes(o.status) ? 'Encerrado sem retorno registrado' : (fim > new Date(limite) ? 'Vencido, sem retorno' : 'No prazo'));
    return { funcionario: e.autor, condominio: o.condo_nome, carteira: o.responsavel || '', problema: o.titulo, assumido_em: iso(e.quando), compromisso: e.texto, tipo_de_prazo: e.prazo ? 'expresso' : 'interno (1 dia útil)',
      prazo: iso(limite), retorno_em: iso(e.cumprido_em), situacao: sit, id_ocorrencia: e.ocorrencia, id_mensagem: e.msg_id, mensagem: e.msg_texto || '' };
  };
  const compromissos = evs.filter((e) => e.tipo === 'compromisso' && e.de === 'equipe').map(linhaComp);

  // indicadores (sem nota e sem remuneração: só contagens e tempos)
  const grupo = (lista, chave) => { const m = new Map(); for (const x of lista) { const k = chave(x) || 'Sem responsável'; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  const medOuVazio = (v, f = (x) => Math.round(x)) => (v == null ? '' : f(v));
  const indCarteira = (rotuloCol, mapa) => [...mapa.entries()].map(([k, l]) => {
    const ab = l.filter((o) => !FECHADOS.includes(o.status));
    return { [rotuloCol]: k, ocorrencias_validas: l.length, de_moradores: l.filter((o) => !o.aberta_pela_equipe).length, abertas_pela_equipe: l.filter((o) => o.aberta_pela_equipe).length,
      resolvidas: l.filter(ehResolvida).length, pct_resolvidas: pct(l.filter(ehResolvida).length, l.length), abertas: ab.length, sem_atendimento: ab.filter(ehSem).length,
      aguardando_terceiros_ou_aprovacao: ab.filter((o) => ['aguardando_terceiros', 'aguardando_aprovacao', 'agendado'].includes(o.status)).length,
      mediana_min_1a_resposta: medOuVazio(mediana(l.filter((o) => !o.aberta_pela_equipe).map((o) => respMin(o.aberta_em, o.primeira_resposta_em)).filter((x) => x != null && x >= 0))),
      mediana_horas_resolucao: medOuVazio(mediana(l.filter(ehResolvida).map((o) => respMin(o.aberta_em, o.resolvida_em)).filter((x) => x != null && x >= 0)), (x) => Math.round(x / 6) / 10),
      cobrancas_de_moradores: l.reduce((s, o) => s + (o.cobrancas || 0), 0), reaberturas: l.filter((o) => o.reaberta).length, a_validar: l.filter((o) => o.validar).length };
  }).sort((a, b) => b.ocorrencias_validas - a.ocorrencias_validas);
  const porCarteira = indCarteira('carteira', grupo(validas, (o) => o.responsavel));
  const porCondominio = indCarteira('condominio', grupo(validas, (o) => o.condo_nome)).map((l) => ({ ...l, carteira: (validas.find((o) => o.condo_nome === l.condominio) || {}).responsavel || '' }));
  const pessoas = [...new Set(evs.filter((e) => e.de === 'equipe').map((e) => e.autor))];
  const individuais = pessoas.map((p) => {
    const meus = evs.filter((e) => e.de === 'equipe' && e.autor === p);
    const cp = compromissos.filter((c) => c.funcionario === p);
    const prim = validas.filter((o) => !o.aberta_pela_equipe && o.respondido_por === p); // resposta a reclamação; tarefa aberta pelo próprio funcionário não conta
    const abri = validas.filter((o) => o.aberta_pela_equipe && o.aberta_por === p);
    return { funcionario: p, ocorrencias_em_que_atuou: new Set(meus.map((e) => e.ocorrencia)).size, primeiras_respostas: prim.length,
      mediana_min_1a_resposta: medOuVazio(mediana(prim.map((o) => respMin(o.aberta_em, o.primeira_resposta_em)).filter((x) => x != null && x >= 0))),
      resolucoes_informadas: meus.filter((e) => e.tipo === 'resolucao').length, atualizacoes_dadas: meus.filter((e) => e.tipo === 'atualizacao' || e.tipo === 'execucao').length,
      respostas_sem_tarefa: meus.filter((e) => e.tipo === 'resposta').length, intencoes: meus.filter((e) => e.tipo === 'intencao').length,
      compromissos: cp.length, com_prazo_expresso: cp.filter((c) => c.tipo_de_prazo === 'expresso').length, cumpridos_no_prazo: cp.filter((c) => c.situacao === 'Cumprido no prazo').length,
      cumpridos_com_atraso: cp.filter((c) => c.situacao === 'Cumprido com atraso').length, vencidos_sem_retorno: cp.filter((c) => c.situacao === 'Vencido, sem retorno').length,
      ocorrencias_abertas_por_iniciativa: abri.length };
  }).sort((a, b) => b.ocorrencias_em_que_atuou - a.ocorrencias_em_que_atuou);
  const preventiva = pessoas.map((p) => {
    const abri = validas.filter((o) => o.aberta_pela_equipe && o.aberta_por === p);
    const n = (og) => abri.filter((o) => o.origem === og).length;
    return { funcionario: p, abertas_por_iniciativa: abri.length, problemas_identificados_preventivamente: n('preventiva'), providencias_de_vistoria: n('vistoria'), manutencoes_programadas: n('manutencao_programada'),
      obrigacoes_administrativas: n('obrigacao_administrativa'), resolvidas_das_preventivas_e_vistoria: abri.filter((o) => ['preventiva', 'vistoria'].includes(o.origem) && ehResolvida(o)).length,
      primeiras_respostas_a_reclamacoes: validas.filter((o) => !o.aberta_pela_equipe && o.respondido_por === p).length };
  }).filter((l) => l.abertas_por_iniciativa || l.primeiras_respostas_a_reclamacoes)
    .sort((a, b) => b.problemas_identificados_preventivamente + b.providencias_de_vistoria - a.problemas_identificados_preventivamente - a.providencias_de_vistoria);

  // Ana (IA): indicadores à parte
  const evIA = evs.filter((e) => e.de === 'ia');
  const ocIA = [...new Set(evIA.map((e) => e.ocorrencia))].map((i) => ocPorId.get(i)).filter(Boolean);
  const ana = [['indicador', 'valor'], ['Mensagens da Ana ligadas a ocorrências', evIA.length], ['Ocorrências em que a Ana atuou', ocIA.length],
    ['Ocorrências em que a Ana respondeu antes de qualquer funcionário', ocIA.filter((o) => !o.primeira_resposta_em || new Date(o.ia_respondeu_em) < new Date(o.primeira_resposta_em)).length],
    ['Tempo até a resposta da Ana (mediana)', hm(mediana(ocIA.map((o) => respMin(o.aberta_em, o.ia_respondeu_em)).filter((x) => x != null && x >= 0)))],
    ['Ocorrências com a Ana que depois tiveram funcionário', ocIA.filter((o) => o.primeira_resposta_em).length],
    ['Ocorrências com a Ana já resolvidas', ocIA.filter(ehResolvida).length], ['Compromissos escritos pela Ana (não contam para funcionários)', evIA.filter((e) => e.tipo === 'compromisso').length],
    ...Object.entries(evIA.reduce((m, e) => { m[e.tipo] = (m[e.tipo] || 0) + 1; return m; }, {})).map(([k, v]) => [`Eventos da Ana: ${k}`, v])];

  // comparativo das três versões
  const v0 = { total: fichas.filter((f) => f.status !== 'descartada').length, abertas: abertasHist.length, resolvidas: fichas.filter((f) => f.status === 'concluida').length,
    sem: abertasHist.filter((f) => !f.primeira_resposta_em).length, med: mediana(fichas.map((f) => respMin(f.aberta_em, f.primeira_resposta_em)).filter((x) => x != null && x >= 0)),
    datas: fichas.filter((f) => (f.prazo && new Date(f.prazo) < new Date(f.aberta_em)) || (f.agendado_para && new Date(f.agendado_para) < new Date(f.aberta_em) - DIA)).length,
    equipe: fichas.filter((f) => f.respondido_por === 'Equipe').length };
  const v1 = anterior ? await indicadoresExec(anterior) : null;
  const v2 = await indicadoresExec(ex);
  const c3 = (rot, a, b, c) => [rot, a, v1 ? b : '(sem execução anterior)', c];
  const comparativo = [
    ['indicador', 'v0_fichas_atuais', `v1_auditoria_execucao_${anterior ? anterior.id : '-'}`, `v2_auditoria_execucao_${ex.id}`],
    c3('Demandas / ocorrências válidas', v0.total, v1?.total, v2.total), c3('Abertas', v0.abertas, v1?.abertas, v2.abertas),
    c3('Resolvidas', v0.resolvidas, v1?.resolvidas, v2.resolvidas), c3('% resolvidas', pct(v0.resolvidas, v0.total), v1 ? pct(v1.resolvidas, v1.total) : '', pct(v2.resolvidas, v2.total)),
    c3('Abertas sem nenhum atendimento', v0.sem, v1?.sem, v2.sem), c3('1ª resposta de funcionário (mediana)', hm(v0.med), hm(v1?.med), hm(v2.med)),
    c3('Datas de prazo/agendamento inválidas', v0.datas, v1?.datas, v2.datas), c3('1ª resposta atribuída a "Equipe"', v0.equipe, v1?.equipe, v2.equipe),
    c3('Compromissos de funcionários', '(não registrado)', v1?.comp, v2.comp), c3('Compromissos vencidos sem retorno', '(não registrado)', v1?.venc, v2.venc),
    c3('Descartadas (não exigem atuação)', '', v1?.desc, v2.desc), c3('Ocorrências abertas pela própria equipe', '(misturadas)', v1?.pelaEquipe, v2.pelaEquipe),
    c3('Com dúvida ou a validar', '', '', ocs.filter((o) => o.validar).length)];

  const ultimoRes = (o) => [...evs].reverse().find((x) => x.ocorrencia === o.id && (x.tipo === 'resolucao' || x.tipo === 'confirmacao_morador')) || {};
  return { ex, anterior, desde, fim, comparativo, classif, fichasPorCarteira: tabelaFichas('carteira'), efetivas, compromissos, individuais, preventiva, porCarteira, porCondominio, ana,
    validas: validas.map(linhaOc), descartadas: descartadas.map(linhaOc), insuficientes: validas.filter((o) => o.status === 'informacao_insuficiente').map(linhaOc),
    aValidar: ocs.filter((o) => o.validar).map(linhaOc),
    resolvidas: validas.filter(ehResolvida).map((o) => { const e = ultimoRes(o); return { ...linhaOc(o), evidencia_da_resolucao: e.evidencia || '', mensagem_da_resolucao: e.msg_texto || '', id_mensagem_resolucao: e.msg_id || '' }; }),
    eventos: evs.map((e) => ({ id_ocorrencia: e.ocorrencia, quando: iso(e.quando), autor: e.autor, de: e.de, evento: e.tipo, natureza: e.natureza || '', resumo: e.texto, evidencia: e.evidencia || '',
      prazo_dito: iso(e.prazo), id_mensagem: e.msg_id, mensagem: e.msg_texto || '' })),
    totais: Object.fromEntries(CLASSES.map((c) => [c, classif.filter((l) => l.classificacao === c).length])),
    porStatus: Object.entries(STATUS).map(([k, n]) => [n, validas.filter((o) => o.status === k).length]) };
}

export async function planilha() {
  const r = await relatorio();
  if (!r) return null;
  const wb = XLSX.utils.book_new();
  const aoa = (n, d) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(d), n);
  const js = (n, d) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.length ? d : [{ aviso: 'sem dados' }]), n);
  aoa('Leia-me', [
    ['Auditoria por ocorrência — ambiente separado (versão 2)'], [`Período: ${iso(r.desde)} a ${iso(r.fim)} · execução ${r.ex.id}${r.anterior ? ` · execução anterior guardada: ${r.anterior.id}` : ''}`], [''],
    ['Reprocessamento à parte. Nenhuma ficha, mensagem, prompt, configuração ou regra da Ana foi alterado.'],
    ['Ocorrência = um problema do condomínio. Critério: exige atuação da gestão condominial, com ou sem pedido expresso à Alpha.'],
    ['Encaminhar, agendar ou iniciar a execução não é resolver. Resolução precisa de trecho de evidência na própria mensagem.'],
    ['Compromisso = ação concreta e futura assumida. Prazo "expresso" foi dito na mensagem; "interno" = 18h do dia útil seguinte (parâmetro provisório).'],
    ['A Ana não é funcionária: tem aba própria. Não há notas nem remuneração neste arquivo: só contagens e tempos.'],
    ['Abas "A validar" e "Informações insuficientes" pedem conferência humana antes de qualquer conclusão.'],
    ['Colunas com nomes fixos e identificadores (id_ocorrencia, id_mensagem, condo_key) para integração com o Dashboard de Qualidade e Retenção.'],
    ['Uso restrito aos gestores. Moradores só pelo primeiro nome; telefones, e-mails e CPF mascarados.'], [''],
    ['Situação das ocorrências válidas', 'quantidade'], ...r.porStatus, [''], ['Fichas atuais abertas, classificadas', 'quantidade'], ...Object.entries(r.totais)]);
  aoa('Comparativo 3 versões', r.comparativo);
  js('Ocorrências válidas', r.validas);
  js('Descartadas e justificativas', r.descartadas);
  js('Informações insuficientes', r.insuficientes);
  js('A validar', r.aValidar);
  js('Gestão preventiva', r.preventiva);
  js('Compromissos', r.compromissos);
  js('Compromissos prazo expresso', r.compromissos.filter((c) => c.tipo_de_prazo === 'expresso'));
  js('Pendências efetivas', r.efetivas);
  js('Resolvidas', r.resolvidas);
  js('Indicadores individuais', r.individuais);
  js('Indicadores por carteira', r.porCarteira);
  js('Indicadores por condomínio', r.porCondominio);
  aoa('Indicadores da Ana', r.ana);
  js('Fichas atuais classificadas', r.classif);
  js('Fichas atuais por carteira', r.fichasPorCarteira);
  js('Eventos', r.eventos);
  const x = br(new Date());
  return { base64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }), fileName: `Auditoria_ocorrencias_v2_${p2(x.getUTCDate())}-${p2(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}.xlsx`, r };
}

export function textoResumo(r) {
  const c = r.comparativo;
  return `📊 *Auditoria por ocorrência — versão 2* (ambiente separado, ${iso(r.desde).slice(0, 10)} a ${iso(r.fim).slice(0, 10)})\n\n` +
    `*Fichas atuais → 1ª auditoria → 2ª auditoria*\n${c.slice(1, 7).map((l) => `• ${l[0]}: ${l[1]} → ${l[2]} → ${l[3]}`).join('\n')}\n\n` +
    `*Situação das ocorrências válidas*\n${r.porStatus.filter((x) => x[1]).map(([k, v]) => `• ${k}: ${v}`).join('\n')}\n\n` +
    `*Pendências efetivas:* ${r.efetivas.length} · *Compromissos:* ${r.compromissos.length} (prazo expresso: ${r.compromissos.filter((x) => x.tipo_de_prazo === 'expresso').length})\n` +
    `*Descartadas com justificativa:* ${r.descartadas.length} · *A validar por você:* ${r.aValidar.length}\n\nNada foi alterado nas fichas. Sem notas e sem remuneração: só contagens e tempos.`;
}
