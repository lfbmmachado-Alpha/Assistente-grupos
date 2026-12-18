// AUDITORIA POR OCORRÊNCIA (ambiente separado, só consulta).
// Reprocessa as mensagens já guardadas e monta OCORRÊNCIAS do condomínio (um problema = uma ocorrência, mesmo com vários moradores
// reclamando), com cada evento ligado à mensagem, ao autor e ao horário reais. Grava SOMENTE em tabelas próprias (prefixo aud_).
// Não lê nem altera prompts da Ana, não escreve em `demandas`, não envia nada a grupos de condomínio e só roda por comando de gestor.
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
}

// ---------- regras fixas (não dependem da IA) ----------
// resposta automática de ausência/férias/saudação: não é atendimento
export const AUTOMATICA = /(nosso atendimento ocorre|estou em per[ií]odo de f[eé]rias|n[aã]o estou dispon[ií]vel para atendimento|sua mensagem foi recebida e ser[aá] respondida|como posso ajudar\?\s*🕗)/i;
// quem escreveu de verdade: no número compartilhado ("Alpha Administradora") vale a assinatura no fim da mensagem
export function autorReal(m) {
  if (!daAlpha(m)) return String(m.author_name || 'Morador').trim().split(/\s+/)[0] || 'Morador';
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
  for (const a of [+m[1], ano, ano + 1]) {
    const d = new Date(Date.UTC(a, +m[2] - 1, +m[3], m[4] ? +m[4] : 18, m[5] ? +m[5] : 0) + OFFSET);
    if (d.getTime() >= r - 3600000 && d.getTime() <= r + 365 * DIA) return d;
  }
  return null;
}
function proximoDiaUtil18(d) {
  const x = br(d);
  do { x.setUTCDate(x.getUTCDate() + 1); } while ([0, 6].includes(x.getUTCDay()));
  x.setUTCHours(18, 0, 0, 0);
  return new Date(x.getTime() + OFFSET);
}
const DA_EQUIPE = ['abertura_equipe', 'resposta', 'compromisso', 'encaminhamento_terceiro', 'agendamento', 'atualizacao', 'resolucao', 'descarte'];
const DO_MORADOR = ['abertura', 'reforco', 'cobranca', 'confirmacao_morador'];
const EM_ANDAMENTO = /\b(sendo\s+\w+(ad|id)[oa]s?|realizando|em andamento|t[eé]cnico no local|profissional no local|iniciando|come[cç]ando|vou\s+\w+r\b|ir[aá]\s+\w+r\b)/i;
const CONCLUIDO = /(conclu[ií]d|finaliz|resolvid|funcionando|normalizad|substitu[ií]d[oa]|trocad[oa]|consertad|reparad|instalad[oa]\b(?!\s+novamente)|realizad[oa]|feit[oa]\b|entregue|religad|ajustad|solucion)/i;
// "bomba sendo instalada", "realizando a substituição": é notícia de andamento, não resolução
export function tipoEfetivo(tipo, texto) {
  if (tipo !== 'resolucao') return tipo;
  const t = String(texto || '');
  return EM_ANDAMENTO.test(t) && !CONCLUIDO.test(t.replace(/sendo\s+\w+/gi, '')) ? 'atualizacao' : tipo;
}
// mensagens da própria IA (Ana) não são de funcionário
export const daIA = (m) => /assistente virtual|\(ia\)/i.test(m.author_name || '');
// estado da ocorrência = consequência dos eventos em ordem (a IA não escolhe o status)
export function estadoPorEventos(evs) {
  let st = 'aberta';
  for (const e of [...evs].sort((a, b) => new Date(a.quando) - new Date(b.quando))) {
    if (['abertura', 'reforco', 'cobranca'].includes(e.tipo)) { if (st === 'resolvida' || st === 'descartada') st = e.tipo === 'abertura' ? st : 'aberta'; }
    else if (['abertura_equipe', 'resposta', 'compromisso', 'atualizacao'].includes(e.tipo)) { if (st === 'aberta') st = 'respondida'; }
    else if (e.tipo === 'encaminhamento_terceiro') st = 'aguardando_terceiro';
    else if (e.tipo === 'agendamento') st = 'agendada';
    else if (e.tipo === 'resolucao' || e.tipo === 'confirmacao_morador') st = 'resolvida';
    else if (e.tipo === 'descarte') st = 'descartada';
  }
  return st;
}

// ---------- IA (instrução própria desta auditoria; as instruções da Ana não são usadas nem alteradas) ----------
const INSTR_AUD = `Você audita o atendimento da Alpha Administradora (administradora de condomínios) no grupo de WhatsApp de UM condomínio.
Recebe as OCORRÊNCIAS já abertas deste condomínio e um trecho de MENSAGENS em ordem, cada uma com [id], data completa, quem escreveu
(MORADOR ou EQUIPE ALPHA, com o nome) e o texto.

OCORRÊNCIA = um PROBLEMA ou PEDIDO do condomínio que precisa de ação da Alpha (portão que não fecha, elevador parado, vazamento, pedido de
orçamento, dúvida financeira, 2ª via, reclamação de limpeza). A ocorrência é do PROBLEMA, não da pessoa:
- vários moradores falando do MESMO problema = UMA ocorrência (os demais entram como evento "reforco");
- o mesmo problema que já está na lista de ocorrências abertas NÃO vira ocorrência nova: gere eventos nela;
- problemas diferentes na mesma mensagem = ocorrências diferentes.
NÃO é ocorrência (tipo "aviso", ou simplesmente ignore): mensagem de morador PARA OS VIZINHOS, sem pedir nada à administradora
("esqueceram a porta aberta, já fechei", "tem um carro na minha vaga, quem colocou pode tirar?", "coloquei o lixo para dentro",
"os entregadores estão jogando as encomendas no chão", "que saudade da decoração de Natal"), conversa ou opinião entre moradores,
sugestão sem pedido, agradecimento, cumprimento, comunicado da Alpha que não nasce de um problema, rotina de vistoria
("elevador ok", "iluminação ok", "estou no condomínio", "estou saindo").
É ocorrência mesmo sem citar a Alpha: defeito ou falta em equipamento ou serviço COMUM (portão, elevador, interfone, bomba, água, gás, luz
da área comum, vazamento, alarme), porque exige providência da administradora.
TAREFA ASSUMIDA PELA EQUIPE: quando a própria EQUIPE ALPHA levanta um problema ou assume um serviço sem ninguém ter pedido ("vou entrar em
contato com a empresa do elevador para trocar o telefone", "o botão do elevador está com falha, vou solicitar o reparo"), crie a ocorrência com
o evento "abertura_equipe" nessa mensagem (e "compromisso" na mesma mensagem, se ela promete agir).

EVENTOS: para cada mensagem que mexe numa ocorrência, um evento com o [id] da mensagem:
- do MORADOR: "abertura" (primeira mensagem do problema), "reforco" (outra pessoa relata o mesmo problema), "cobranca" (alguém cobra retorno
  de algo já pedido), "confirmacao_morador" (morador confirma que foi resolvido: "já arrumaram", "voltou a funcionar", "resolvido, obrigado").
- da EQUIPE ALPHA: "resposta" (respondeu/explicou), "compromisso" (assumiu fazer algo: "vou verificar", "vou providenciar", "vou solicitar",
  "vou agendar", "retorno em seguida", "na próxima visita providencio"), "encaminhamento_terceiro" (acionou ou depende de técnico, empresa,
  seguradora, concessionária, síndico, assembleia, orçamento de fornecedor), "agendamento" (marcou data para serviço ou visita),
  "atualizacao" (deu notícia do andamento, inclusive serviço EM ANDAMENTO: "técnico no local", "realizando a troca", "bomba sendo instalada"),
  "resolucao" (informou que o problema FOI resolvido ou o serviço FOI concluído: "portão funcionando", "torneira substituída", "serviço concluído"),
  "descarte" (não é com a administradora ou perdeu o sentido), "abertura_equipe" (ver TAREFA ASSUMIDA PELA EQUIPE).
  "compromisso" exige promessa de AÇÃO FUTURA. Explicar, esclarecer ou informar o que já foi feito é "resposta", não "compromisso".
Uma mensagem pode gerar mais de um evento (ex.: "compromisso" e "encaminhamento_terceiro"; ou eventos em ocorrências diferentes).
RESPOSTA COLETIVA: mensagem da EQUIPE ALPHA para o grupo todo ("Prezados moradores", "Pessoal"), sem marcar nem citar quem pediu, VALE como
evento da ocorrência quando trata do MESMO problema. O que decide é o assunto, não a quem foi dirigida.
RESOLUÇÃO COLETIVA: quando a equipe informa que um problema foi resolvido, gere "resolucao" em TODAS as ocorrências abertas daquele mesmo problema.
MESMO ASSUNTO é obrigatório: "Edital fixado" não resolve "decoração de Natal"; "vistoria realizada", "elevador ok" ou "portão ok" só são
"resolucao" se a ocorrência é exatamente sobre aquele item E a mensagem mostra que foi verificado/consertado. Na dúvida, NÃO gere o evento.
"Vou verificar e retorno" é "compromisso", nunca "resolucao".
"prazo": só quando a mensagem diz quando ("amanhã", "até sexta", "dia 17 às 14h"). Calcule a partir da DATA DA PRÓPRIA MENSAGEM e devolva
AAAA-MM-DD HH:MM com o ANO correto (o da data da mensagem; se a data cair antes da mensagem, é o ano seguinte). Sem data dita: deixe "".

Para cada ocorrência tocada (nova ou existente), informe em "estado": proxima_acao = a providência concreta que AINDA falta ("técnico do portão
ainda não veio: confirmar a visita", "dar retorno ao morador sobre o orçamento"); "" se nada falta. info_insuficiente = true quando as
mensagens não permitem saber o que foi pedido ou o que aconteceu.
Nunca invente: evento sem mensagem correspondente não existe. "resumo" de cada evento: até 140 caracteres, fiel à mensagem.

Responda SOMENTE JSON:
{"ocorrencias":[{"ref":"n1","titulo":"","categoria":"manutenção|segurança|limpeza|financeiro|documento|obra|convivência|administrativo|outro","urgencia":"urgente|alta|normal|baixa","tipo":"demanda|aviso"}],
 "eventos":[{"oc":"n1 ou id numérico","msg_id":"","tipo":"","resumo":"","prazo":""}],
 "estado":[{"oc":"n1 ou id","proxima_acao":"","info_insuficiente":false}]}`;

const LOTE = 120;
async function condominios() {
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

async function processarCondo(exec, c, desde) {
  const msgs = (await q(`SELECT id, ts, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts`,
    [c.chats, desde])).rows.filter((m) => !(daAlpha(m) && AUTOMATICA.test(m.text)));
  let chamadas = 0, falhas = 0;
  for (let i = 0; i < msgs.length; i += LOTE) {
    const lote = msgs.slice(i, i + LOTE);
    const limite = new Date(new Date(lote[0].ts).getTime() - 3 * DIA);
    const abertas = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND condo_key = $2 AND tipo = 'demanda'
      AND (status NOT IN ('resolvida','descartada') OR resolvida_em > $3) ORDER BY id`, [exec, c.condo_key, limite])).rows;
    const entrada = `Condomínio: ${c.nome}.\n\nOCORRÊNCIAS ABERTAS:\n` +
      (abertas.length ? abertas.map((o) => `id=${o.id} [${o.status}] aberta ${fmtC(o.aberta_em)} por ${o.aberta_por || '?'}: ${o.titulo}${o.proxima_acao ? ` · falta: ${o.proxima_acao}` : ''}`).join('\n') : '(nenhuma)') +
      `\n\nMENSAGENS:\n${lote.map((m) => `[${m.id}] ${fmtC(m.ts)} ${daAlpha(m) ? `EQUIPE ALPHA (${autorReal(m)})` : `MORADOR (${autorReal(m)})`}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')}`;
    let r = null;
    try { r = await gerarJSON(INSTR_AUD, entrada, { tarefa: 'Auditoria gerencial (reprocessamento)', pensar: true }); chamadas++; } catch (e) { console.error('[auditoria]', c.nome, e.message); }
    if (!r) { falhas++; continue; }
    await gravarLote(exec, c, lote, abertas, r);
    await new Promise((ok) => setTimeout(ok, 400)); // devagar, para não disputar com o atendimento
  }
  return { mensagens: msgs.length, chamadas, falhas };
}

async function gravarLote(exec, c, lote, abertas, r) {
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
    if (equipe && daIA(m)) continue; // o que a Ana escreveu não conta como atendimento de funcionário
    e.tipo = tipoEfetivo(e.tipo, m.text);
    // quem pode gerar o quê: evento de equipe só com mensagem da equipe; evento de morador só com mensagem de morador
    if (equipe !== DA_EQUIPE.includes(e.tipo)) continue;
    let ocId = existentes.get(String(e.oc)) || criadas.get(String(e.oc));
    if (!ocId && novas.has(String(e.oc))) {
      const n = novas.get(String(e.oc));
      // ocorrência nasce da primeira mensagem ligada a ela (autor e horário reais)
      const ins = await q(`INSERT INTO aud_ocorrencias (exec, condo_key, condo_nome, titulo, categoria, urgencia, tipo, aberta_em, aberta_por, responsavel)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [exec, c.condo_key, c.nome, String(n.titulo).slice(0, 120), categoriaPadrao(n.categoria), ['urgente', 'alta', 'normal', 'baixa'].includes(n.urgencia) ? n.urgencia : 'normal',
        n.tipo === 'aviso' ? 'aviso' : 'demanda', m.ts, autorReal(m), c.responsavel]);
      ocId = ins.rows[0].id; criadas.set(String(e.oc), ocId);
    }
    if (!ocId) continue;
    const rep = await q(`SELECT 1 FROM aud_eventos WHERE exec = $1 AND ocorrencia = $2 AND msg_id = $3 AND tipo = $4`, [exec, ocId, String(m.id), e.tipo]);
    if (rep.rows.length) continue;
    await q(`INSERT INTO aud_eventos (exec, ocorrencia, msg_id, quando, autor, de, tipo, texto, prazo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [exec, ocId, String(m.id), m.ts, autorReal(m), equipe ? 'equipe' : 'morador', e.tipo, String(e.resumo || '').slice(0, 200), prazoValido(e.prazo, m.ts)]);
    tocadas.add(ocId);
  }
  const estados = new Map((r.estado || []).filter((x) => x).map((x) => [existentes.get(String(x.oc)) || criadas.get(String(x.oc)), x]));
  for (const id of tocadas) await recalcular(exec, id, estados.get(id));
}

// recalcula a ocorrência a partir dos eventos gravados (status, 1ª resposta, resolução, compromissos, quem deve agir)
async function recalcular(exec, id, est) {
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1 AND ocorrencia = $2 ORDER BY quando, id`, [exec, id])).rows;
  if (!evs.length) return;
  const status = estadoPorEventos(evs);
  const prim = evs.find((e) => e.de === 'equipe' && e.tipo !== 'abertura_equipe') || evs.find((e) => e.de === 'equipe');
  const res = [...evs].reverse().find((e) => e.tipo === 'resolucao' || e.tipo === 'confirmacao_morador');
  const resEquipe = [...evs].reverse().find((e) => e.tipo === 'resolucao');
  // compromisso cumprido = a equipe voltou depois com notícia, agendamento, acionamento de terceiro ou resolução
  for (const cp of evs.filter((e) => e.tipo === 'compromisso')) {
    const depois = evs.find((e) => e.de === 'equipe' && new Date(e.quando) > new Date(cp.quando) && ['atualizacao', 'agendamento', 'encaminhamento_terceiro', 'resolucao'].includes(e.tipo));
    await q(`UPDATE aud_eventos SET cumprido_em = $2, cumprido_msg = $3 WHERE id = $1`, [cp.id, depois ? depois.quando : null, depois ? depois.msg_id : null]);
  }
  const reclamantes = [...new Set(evs.filter((e) => e.de === 'morador' && ['abertura', 'reforco', 'cobranca'].includes(e.tipo)).map((e) => e.autor))];
  const ultEquipe = [...evs].reverse().find((e) => e.de === 'equipe');
  const ultComp = [...evs].reverse().find((e) => e.tipo === 'compromisso');
  const o = (await q(`SELECT * FROM aud_ocorrencias WHERE id = $1`, [id])).rows[0];
  const aberta = !['resolvida', 'descartada'].includes(status);
  const acaoDe = !aberta ? null : status === 'aguardando_terceiro' || status === 'agendada' ? `${ultEquipe?.autor || o.responsavel || 'Equipe'} (acompanhar terceiro)` : (ultComp?.autor || ultEquipe?.autor || o.responsavel || 'Sem responsável');
  await q(`UPDATE aud_ocorrencias SET status = $2, primeira_resposta_em = $3, respondido_por = $4, resolvida_em = $5, resolvido_por = $6, reclamantes = $7,
      cobrancas = $8, proxima_acao = CASE WHEN $9 THEN COALESCE($10, proxima_acao) ELSE NULL END, info_insuficiente = COALESCE($11, info_insuficiente), acao_de = $12, desde = $13 WHERE id = $1`,
  [id, status, prim?.quando || null, prim?.autor || null, status === 'resolvida' ? res?.quando : null, status === 'resolvida' ? (resEquipe?.autor || res?.autor) : null, reclamantes,
    evs.filter((e) => e.tipo === 'cobranca').length, aberta, est?.proxima_acao ? String(est.proxima_acao).slice(0, 200) : null,
    typeof est?.info_insuficiente === 'boolean' ? est.info_insuficiente : null, acaoDe, aberta ? (ultEquipe?.quando || evs[0].quando) : null]);
}

// ---------- execução (em segundo plano; retoma se o serviço reiniciar) ----------
let rodando = false;
export async function backup() {
  const x = br(new Date());
  const nome = `demandas_bkp_${x.getUTCFullYear()}${p2(x.getUTCMonth() + 1)}${p2(x.getUTCDate())}_${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}`;
  await q(`CREATE TABLE ${nome} AS TABLE demandas`);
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
    let ex = (await q(`SELECT * FROM aud_execucoes WHERE estado = 'rodando' AND iniciada > now() - interval '24 hours' ORDER BY id DESC LIMIT 1`)).rows[0];
    if (!ex) ex = (await q(`INSERT INTO aud_execucoes (dias) VALUES ($1) RETURNING *`, [dias])).rows[0];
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
async function ultimaExec() { return (await q(`SELECT * FROM aud_execucoes WHERE estado = 'concluida' ORDER BY id DESC LIMIT 1`)).rows[0] || null; }
export async function situacaoExec() {
  await initAuditoria();
  const r = (await q(`SELECT * FROM aud_execucoes ORDER BY id DESC LIMIT 1`)).rows[0] || null;
  let bk = null; try { bk = JSON.parse(await getSetting('aud_ultimo_backup', 'null')); } catch {}
  return { exec: r, rodando, backup: bk };
}
// apaga SOMENTE os dados desta auditoria (tabelas aud_); nunca toca em demandas ou mensagens
export async function limpar() { await initAuditoria(); await q('TRUNCATE aud_eventos, aud_ocorrencias, aud_execucoes RESTART IDENTITY'); }

// ---------- relatórios ----------
const CLASSES = ['Não atendida', 'Atendida, não atualizada', 'Resolvida, não encerrada', 'Duplicada', 'Aguarda terceiros', 'Aguarda retorno do funcionário', 'Aberta indevidamente', 'Informações insuficientes'];
const mediana = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const hm = (min) => (min == null ? '—' : min < 90 ? `${Math.round(min)} min` : `${(min / 60).toFixed(1)} h`);

export async function relatorio() {
  const ex = await ultimaExec();
  if (!ex) return null;
  const desde = new Date(new Date(ex.iniciada).getTime() - ex.dias * DIA);
  const fim = new Date(ex.terminada || ex.iniciada);
  const ocs = (await q(`SELECT * FROM aud_ocorrencias WHERE exec = $1 ORDER BY id`, [ex.id])).rows;
  const evs = (await q(`SELECT * FROM aud_eventos WHERE exec = $1 ORDER BY quando, id`, [ex.id])).rows;
  const fichas = (await q(`SELECT * FROM demandas WHERE aberta_em > $1 AND aberta_em <= $2 ORDER BY id`, [desde, fim])).rows;
  const ocPorId = new Map(ocs.map((o) => [o.id, o]));
  const ocPorMsg = new Map();
  for (const e of evs) if (!ocPorMsg.has(e.msg_id)) ocPorMsg.set(e.msg_id, e.ocorrencia);
  const dem = ocs.filter((o) => o.tipo === 'demanda');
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

  // 1) fichas históricas abertas, todas, classificadas (nada é alterado nelas)
  const abertasHist = fichas.filter((f) => ['aberta', 'encaminhada', 'agendada'].includes(f.status));
  const jaVista = new Set();
  const classif = abertasHist.map((f) => {
    const ocId = acharOc(f);
    const o = ocId ? ocPorId.get(ocId) : null;
    let classe, motivo;
    if (!o) { classe = 'Informações insuficientes'; motivo = (f.msg_ids || []).length ? 'não foi possível relacionar a ficha a uma ocorrência do reprocessamento (conferir à mão)' : 'ficha sem mensagem de origem'; }
    else if (o.tipo === 'aviso' || o.status === 'descartada') { classe = 'Aberta indevidamente'; motivo = o.tipo === 'aviso' ? 'aviso ou conversa, sem pedido à Alpha' : 'descartada pela equipe'; }
    else if (jaVista.has(o.id)) { classe = 'Duplicada'; motivo = `mesmo problema da ocorrência ${o.id}: ${o.titulo}`; }
    else if (o.info_insuficiente) { classe = 'Informações insuficientes'; motivo = 'as mensagens não permitem concluir'; }
    else if (o.status === 'resolvida') { classe = 'Resolvida, não encerrada'; motivo = `resolvida em ${iso(o.resolvida_em)} por ${o.resolvido_por || '?'}`; }
    else if (o.status === 'aguardando_terceiro' || o.status === 'agendada') { classe = 'Aguarda terceiros'; motivo = o.proxima_acao || 'depende de técnico, empresa ou agendamento'; }
    else if (o.status === 'respondida') {
      if (f.status === 'aberta' || !f.primeira_resposta_em) { classe = 'Atendida, não atualizada'; motivo = `respondida em ${iso(o.primeira_resposta_em)} por ${o.respondido_por || '?'}`; }
      else { classe = 'Aguarda retorno do funcionário'; motivo = o.proxima_acao || 'respondida, sem conclusão'; }
    } else { classe = 'Não atendida'; motivo = 'nenhuma mensagem da equipe sobre o assunto'; }
    if (o && o.tipo === 'demanda') jaVista.add(o.id);
    return { Ficha: f.id, Condomínio: f.condo_nome, Funcionário: f.responsavel || 'Sem responsável', Título: f.titulo, 'Aberta em': iso(f.aberta_em), 'Status atual da ficha': f.status,
      Classificação: classe, Motivo: motivo, 'Ocorrência (auditoria)': o ? o.id : '', 'Quem respondeu': o?.respondido_por || '', 'Providência que falta': o && !['resolvida', 'descartada'].includes(o.status) ? (o.proxima_acao || '') : '' };
  });
  const tabela = (chave) => {
    const m = new Map();
    for (const l of classif) { const k = l[chave]; if (!m.has(k)) m.set(k, Object.fromEntries([[chave, k], ['Fichas abertas', 0], ...CLASSES.map((c) => [c, 0])])); const x = m.get(k); x['Fichas abertas']++; x[l.Classificação]++; }
    return [...m.values()].sort((a, b) => b['Fichas abertas'] - a['Fichas abertas']);
  };

  // 2) pendências acionáveis: o que falta, por quem, desde quando
  const acionaveis = dem.filter((o) => !['resolvida', 'descartada'].includes(o.status)).map((o) => ({
    Condomínio: o.condo_nome, Problema: o.titulo, Urgência: o.urgencia, Situação: o.status, 'Providência que falta': o.proxima_acao || (o.status === 'aberta' ? 'dar a primeira resposta' : 'dar retorno ou concluir'),
    'Por quem': o.acao_de || o.responsavel || 'Sem responsável', 'Responsável do quadro': o.responsavel || '', 'Desde quando': iso(o.desde || o.aberta_em),
    'Dias parado': Math.floor((fim - new Date(o.desde || o.aberta_em)) / DIA), 'Aberta em': iso(o.aberta_em), Reclamantes: (o.reclamantes || []).length, Cobranças: o.cobrancas, Ocorrência: o.id,
  })).sort((a, b) => b['Dias parado'] - a['Dias parado']);

  // 3) compromissos assumidos e cumprimento
  const compromissos = evs.filter((e) => e.tipo === 'compromisso' && !/^(assistente|ana)$/i.test(e.autor || '')).map((e) => {
    const o = ocPorId.get(e.ocorrencia) || {};
    const limite = e.prazo || proximoDiaUtil18(e.quando);
    const sit = e.cumprido_em ? (new Date(e.cumprido_em) <= new Date(limite) ? 'Cumprido no prazo' : 'Cumprido com atraso')
      : (['resolvida', 'descartada'].includes(o.status) ? 'Encerrado sem retorno registrado' : (fim > new Date(limite) ? 'Vencido, sem retorno' : 'No prazo'));
    return { Funcionário: e.autor, Condomínio: o.condo_nome, Problema: o.titulo, 'Assumido em': iso(e.quando), Compromisso: e.texto, 'Prazo dito': e.prazo ? iso(e.prazo) : '(não informado: conta 1 dia útil)',
      'Retorno em': iso(e.cumprido_em), Situação: sit, Ocorrência: e.ocorrencia, Mensagem: e.msg_id };
  });

  // 4) comparativo antes × depois
  const respMin = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 60000 : null);
  const antes = {
    total: fichas.filter((f) => f.status !== 'descartada').length, abertas: abertasHist.length, concluidas: fichas.filter((f) => f.status === 'concluida').length,
    semResp: abertasHist.filter((f) => !f.primeira_resposta_em).length, med: mediana(fichas.map((f) => respMin(f.aberta_em, f.primeira_resposta_em)).filter((x) => x != null && x >= 0)),
    datasErradas: fichas.filter((f) => (f.prazo && new Date(f.prazo) < new Date(f.aberta_em)) || (f.agendado_para && new Date(f.agendado_para) < new Date(f.aberta_em) - DIA)).length,
    equipe: fichas.filter((f) => f.respondido_por === 'Equipe').length, semNome: fichas.filter((f) => f.primeira_resposta_em && !f.respondido_por).length,
  };
  const abertasNovas = dem.filter((o) => !['resolvida', 'descartada'].includes(o.status));
  const depois = {
    total: dem.filter((o) => o.status !== 'descartada').length, abertas: abertasNovas.length, concluidas: dem.filter((o) => o.status === 'resolvida').length,
    semResp: abertasNovas.filter((o) => !o.primeira_resposta_em).length, med: mediana(dem.map((o) => respMin(o.aberta_em, o.primeira_resposta_em)).filter((x) => x != null && x >= 0)),
    datasErradas: evs.filter((e) => e.prazo && new Date(e.prazo) < new Date(e.quando) - 3600000).length,
    equipe: dem.filter((o) => o.respondido_por === 'Equipe').length, semNome: dem.filter((o) => o.primeira_resposta_em && !o.respondido_por).length,
  };
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');
  const comparativo = [
    ['Indicador', 'Antes (fichas atuais)', 'Depois (ocorrências reprocessadas)'],
    ['Demandas no período', antes.total, depois.total],
    ['Abertas', antes.abertas, depois.abertas],
    ['Concluídas', `${antes.concluidas} (${pct(antes.concluidas, antes.total)})`, `${depois.concluidas} (${pct(depois.concluidas, depois.total)})`],
    ['Abertas sem nenhuma resposta', antes.semResp, depois.semResp],
    ['1ª resposta (mediana)', hm(antes.med), hm(depois.med)],
    ['Datas de prazo/agendamento inválidas', antes.datasErradas, depois.datasErradas],
    ['1ª resposta atribuída a "Equipe"', antes.equipe, depois.equipe],
    ['Fichas abertas classificadas como duplicadas', '', classif.filter((l) => l.Classificação === 'Duplicada').length],
    ['Compromissos identificados', '(não registrado)', compromissos.length],
    ['Compromissos vencidos sem retorno', '(não registrado)', compromissos.filter((x) => x.Situação === 'Vencido, sem retorno').length],
    ['Avisos/conversas que não são demanda', '', ocs.filter((o) => o.tipo === 'aviso').length],
  ];
  return { ex, desde, fim, comparativo, classif, porFuncionario: tabela('Funcionário'), porCondominio: tabela('Condomínio'), acionaveis, compromissos, ocs, evs,
    totais: Object.fromEntries(CLASSES.map((c) => [c, classif.filter((l) => l.Classificação === c).length])) };
}

export async function planilha() {
  const r = await relatorio();
  if (!r) return null;
  const wb = XLSX.utils.book_new();
  const aoa = (n, d) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(d), n);
  const js = (n, d) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.length ? d : [{ Aviso: 'sem dados' }]), n);
  aoa('Leia-me', [
    ['Auditoria por ocorrência — ambiente separado'], [`Período: ${iso(r.desde)} a ${iso(r.fim)} · execução ${r.ex.id}`], [''],
    ['Este arquivo vem de um reprocessamento à parte. Nenhuma ficha, prompt ou regra da Ana foi alterado.'],
    ['Ocorrência = um problema do condomínio. Vários moradores sobre o mesmo problema contam uma vez.'],
    ['Cada evento aponta a mensagem, o autor e o horário reais. Datas inválidas são recusadas.'],
    ['A classificação das fichas abertas é uma PROPOSTA para sua validação. Nada é encerrado automaticamente.'],
    ['Uso restrito aos gestores. Nomes de moradores aparecem só pelo primeiro nome.'], [''],
    ['Classificação', 'Fichas abertas'], ...Object.entries(r.totais)]);
  aoa('Comparativo', r.comparativo);
  js('Auditoria por funcionário', r.porFuncionario);
  js('Auditoria por condomínio', r.porCondominio);
  js('Fichas abertas classificadas', r.classif);
  js('Pendências acionáveis', r.acionaveis);
  js('Compromissos', r.compromissos);
  js('Ocorrências', r.ocs.map((o) => ({ Ocorrência: o.id, Condomínio: o.condo_nome, Problema: o.titulo, Categoria: o.categoria, Urgência: o.urgencia, Tipo: o.tipo, Situação: o.status,
    'Aberta em': iso(o.aberta_em), 'Aberta por': o.aberta_por, Reclamantes: (o.reclamantes || []).join(', '), 'Responsável do quadro': o.responsavel || '', '1ª resposta em': iso(o.primeira_resposta_em),
    'Quem respondeu': o.respondido_por || '', 'Resolvida em': iso(o.resolvida_em), 'Quem resolveu': o.resolvido_por || '', Cobranças: o.cobrancas, 'Providência que falta': o.proxima_acao || '' })));
  js('Eventos', r.evs.map((e) => ({ Ocorrência: e.ocorrencia, Quando: iso(e.quando), Autor: e.autor, De: e.de, Evento: e.tipo, Resumo: e.texto, 'Prazo dito': iso(e.prazo), Mensagem: e.msg_id })));
  const x = br(new Date());
  return { base64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }), fileName: `Auditoria_ocorrencias_${p2(x.getUTCDate())}-${p2(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}.xlsx`, r };
}

export function textoResumo(r) {
  const c = r.comparativo;
  return `📊 *Auditoria por ocorrência* (ambiente separado, ${iso(r.desde).slice(0, 10)} a ${iso(r.fim).slice(0, 10)})\n\n` +
    `*Antes → depois*\n${c.slice(1, 8).map((l) => `• ${l[0]}: ${l[1]} → ${l[2]}`).join('\n')}\n\n` +
    `*Fichas abertas hoje (${r.classif.length}), classificadas*\n${Object.entries(r.totais).map(([k, v]) => `• ${k}: ${v}`).join('\n')}\n\n` +
    `*Compromissos:* ${r.compromissos.length} · vencidos sem retorno: ${r.compromissos.filter((x) => x.Situação === 'Vencido, sem retorno').length}\n` +
    `*Pendências acionáveis:* ${r.acionaveis.length}\n\nNada foi alterado nas fichas. O arquivo traz o detalhe por funcionário e por condomínio.`;
}
