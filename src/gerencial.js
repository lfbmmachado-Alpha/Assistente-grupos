// RETRATO GERENCIAL — ETAPA 0 do projeto de inteligência gerencial (aprovada pelo Luiz em 18/12/2026).
// SÓ CONSULTA: lê as fichas de demanda e as mensagens que já existem e devolve os números. Não grava nada, não chama a IA,
// não muda ficha, prompt nem regra. Serve para conferir se as fichas retratam bem as demandas antes de qualquer etapa seguinte.
// Comando (só no grupo de sugestões): !gerencial [dias]  → resumo na conversa + planilha Excel com as fichas e uma amostra de 20.
import XLSX from 'xlsx';
import { pool } from './db.js';
import { horasUteis } from './atendimento.js';
import { daAlpha } from './demandas.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const IA = 'Assistente virtual (IA)';
const ABERTOS = ['aberta', 'encaminhada', 'agendada', 'cobrada'];
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const d2 = (n) => String(n).padStart(2, '0');
const dh = (d) => { if (!d) return ''; const x = br(d); return `${d2(x.getUTCDate())}/${d2(x.getUTCMonth() + 1)} ${d2(x.getUTCHours())}:${d2(x.getUTCMinutes())}`; };
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const media = (v) => (v.length ? v.reduce((t, x) => t + x, 0) / v.length : null);
const mediana = (v) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const fmtH = (h) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1).replace('.', ',')} h`);

export async function retrato(dias = 30) {
  dias = Math.max(7, Math.min(365, Number(dias) || 30));
  const fichas = (await q(`SELECT * FROM demandas WHERE aberta_em > now() - ($1 || ' days')::interval ORDER BY aberta_em DESC`, [String(dias)])).rows;
  const agora = new Date();
  const itens = fichas.map((d) => {
    const interna = d.primeira_resposta_em && new Date(d.primeira_resposta_em).getTime() === new Date(d.aberta_em).getTime(); // aberta pela própria equipe
    const porIA = d.respondido_por === IA || /assistente virtual/i.test(d.respondido_por || '');
    const resp = d.primeira_resposta_em && !interna ? horasUteis(d.aberta_em, d.primeira_resposta_em) : null;
    const aberta = ABERTOS.includes(d.status);
    const vencida = aberta && (d.status === 'agendada' ? d.agendado_para && new Date(d.agendado_para).getTime() + 86400000 < agora.getTime() : d.prazo && new Date(d.prazo) < agora);
    return { ...d, interna, porIA, resp, aberta, vencida, semResposta: aberta && !d.primeira_resposta_em,
      diasSolucao: d.status === 'concluida' && d.concluida_em ? (new Date(d.concluida_em) - new Date(d.aberta_em)) / 86400000 : null,
      noPrazo: d.status === 'concluida' && d.concluida_em && d.prazo ? new Date(d.concluida_em) <= new Date(d.prazo) : null };
  });
  const validas = itens.filter((i) => i.status !== 'descartada');
  const conta = (lista, chave) => { const m = new Map(); for (const i of lista) { const k = i[chave] || '(sem)'; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const grupo = (lista, chave) => {
    const m = new Map();
    for (const i of lista) { const k = i[chave] || '(sem responsável)'; m.set(k, [...(m.get(k) || []), i]); }
    return [...m.entries()].map(([nome, l]) => {
      const ext = l.filter((i) => !i.interna), resp = ext.filter((i) => i.resp != null && !i.porIA).map((i) => i.resp);
      const conc = l.filter((i) => i.status === 'concluida'), comPrazo = conc.filter((i) => i.noPrazo != null);
      return { nome, recebidas: l.length, abertas_pela_equipe: l.filter((i) => i.interna).length, concluidas: conc.length, pct_concluidas: pct(conc.length, l.length),
        respondidas_por_pessoa: resp.length, resposta_media_h: r1(media(resp)), resposta_mediana_h: r1(mediana(resp)),
        respondidas_em_4h: pct(resp.filter((x) => x <= 4).length, ext.length), primeira_resposta_da_IA: ext.filter((i) => i.porIA).length,
        sem_resposta: l.filter((i) => i.semResposta).length, vencidas: l.filter((i) => i.vencida).length, cobrancas: l.reduce((t, i) => t + (i.cobrancas || 0), 0),
        com_promessa: l.filter((i) => i.promessa).length, concluidas_no_prazo: pct(comPrazo.filter((i) => i.noPrazo).length, comPrazo.length),
        dias_ate_concluir_media: r1(media(conc.filter((i) => i.diasSolucao != null).map((i) => i.diasSolucao))) };
    }).sort((a, b) => b.recebidas - a.recebidas);
  };
  const msgs = (await q(
    `SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE m.from_me AND COALESCE(m.author_name,'') <> $2)::int equipe,
            COUNT(*) FILTER (WHERE m.author_name = $2)::int ia, MIN(m.ts) primeira
     FROM messages m JOIN chats c ON c.jid = m.chat_jid WHERE c.kind IN ('moradores','sindico','conselho') AND m.ts > now() - ($1 || ' days')::interval`, [String(dias), IA])).rows[0];
  const maisAntiga = (await q(`SELECT MIN(aberta_em) m, COUNT(*)::int n FROM demandas`)).rows[0];
  const extAll = validas.filter((i) => !i.interna), respAll = extAll.filter((i) => i.resp != null && !i.porIA).map((i) => i.resp);
  const quem = conta(extAll.filter((i) => i.primeira_resposta_em), 'respondido_por');
  // amostra de 20 para conferência: mistura de situações, sorteada
  const sorteia = (l, n) => [...l].sort(() => Math.random() - 0.5).slice(0, n);
  const amostra = [...sorteia(validas.filter((i) => i.status === 'concluida'), 7), ...sorteia(validas.filter((i) => i.semResposta), 5),
    ...sorteia(validas.filter((i) => i.aberta && !i.semResposta), 5), ...sorteia(itens.filter((i) => i.status === 'descartada'), 3)];
  return { dias, itens, validas, msgs, maisAntiga, quem, amostra,
    geral: { fichas: itens.length, descartadas: itens.length - validas.length, validas: validas.length, internas: validas.filter((i) => i.interna).length,
      concluidas: validas.filter((i) => i.status === 'concluida').length, abertas: validas.filter((i) => i.aberta).length,
      semResposta: validas.filter((i) => i.semResposta).length, vencidas: validas.filter((i) => i.vencida).length,
      cobrancas: validas.reduce((t, i) => t + (i.cobrancas || 0), 0), respMedia: media(respAll), respMediana: mediana(respAll),
      em4h: pct(respAll.filter((x) => x <= 4).length, extAll.length), porIA: extAll.filter((i) => i.porIA).length,
      semResponsavel: validas.filter((i) => !i.responsavel).length, semAutor: validas.filter((i) => !i.autor).length, porMes: Math.round((validas.length / dias) * 30) },
    porStatus: conta(itens, 'status'), porCategoria: conta(validas, 'categoria'), porUrgencia: conta(validas, 'urgencia'),
    porResponsavel: grupo(validas, 'responsavel'), porCondominio: grupo(validas, 'condo_nome') };
}

export async function textoRetrato(dias = 30) {
  const r = await retrato(dias), g = r.geral;
  if (!g.fichas) return { r, texto: `📈 *Retrato gerencial (${r.dias} dias)*\n\nNão há fichas de demanda no período. O módulo de pendências precisa estar analisando os condomínios (!pendencias).` };
  const lista = (l, n = 8) => l.slice(0, n).map(([k, v]) => `${k}: ${v}`).join(' · ');
  const texto = `📈 *Retrato gerencial — últimos ${r.dias} dias* (só consulta, nada foi alterado)\n\n` +
    `*Volume*\n• Fichas de demanda: ${g.validas} (≈ ${g.porMes} por mês)${g.descartadas ? ` + ${g.descartadas} descartadas` : ''}\n` +
    `• Abertas pela própria equipe: ${g.internas}\n• Mensagens nos grupos: ${r.msgs.total} (equipe ${r.msgs.equipe} · IA ${r.msgs.ia})\n` +
    `• Ficha mais antiga do banco: ${r.maisAntiga.m ? dh(r.maisAntiga.m) : '—'} (${r.maisAntiga.n} fichas no total)\n\n` +
    `*Situação*\n• Concluídas: ${g.concluidas} (${pct(g.concluidas, g.validas)}) · em aberto: ${g.abertas}\n` +
    `• Sem resposta: ${g.semResposta} · vencidas: ${g.vencidas} · cobranças de morador: ${g.cobrancas}\n\n` +
    `*Primeira resposta (pessoas, horas úteis)*\n• Média ${fmtH(g.respMedia)} · mediana ${fmtH(g.respMediana)} · em até 4 h: ${g.em4h}\n` +
    `• Primeira resposta dada pela IA: ${g.porIA}\n• Quem mais respondeu primeiro: ${lista(r.quem, 6) || '—'}\n\n` +
    `*Por categoria*\n${lista(r.porCategoria)}\n\n*Por urgência*\n${lista(r.porUrgencia)}\n\n` +
    `*Por responsável* (recebidas · concluídas · sem resposta · vencidas · cobranças)\n` +
    r.porResponsavel.slice(0, 12).map((p) => `• ${p.nome}: ${p.recebidas} · ${p.concluidas} · ${p.sem_resposta} · ${p.vencidas} · ${p.cobrancas}`).join('\n') + '\n\n' +
    `*Qualidade do dado*\n• Fichas sem responsável: ${g.semResponsavel} · sem autor: ${g.semAutor}\n` +
    `• O responsável é o do quadro de vistorias, não necessariamente quem atendeu.\n\n` +
    `A planilha em anexo traz todas as fichas e uma *amostra de ${r.amostra.length}* para você conferir se cada uma retrata bem a demanda.`;
  return { r, texto };
}

export function planilhaRetrato(r) {
  const linha = (i) => ({ Ficha: i.id, Condomínio: i.condo_nome, Título: i.titulo, Detalhe: i.detalhe || '', Categoria: i.categoria || '', Urgência: i.urgencia || '',
    Autor: i.autor || '', Aberta: dh(i.aberta_em), Status: i.status, 'Responsável (quadro)': i.responsavel || '', 'Aberta pela equipe': i.interna ? 'sim' : '',
    '1ª resposta': dh(i.primeira_resposta_em), 'Respondido por': i.respondido_por || '', '1ª resposta (h úteis)': r1(i.resp), Cobranças: i.cobrancas || 0,
    Promessa: i.promessa || '', Prazo: dh(i.prazo), 'Agendado para': dh(i.agendado_para), Concluída: dh(i.concluida_em), Conclusão: i.conclusao || '',
    'Dias até concluir': r1(i.diasSolucao), Vencida: i.vencida ? 'sim' : '', 'Mensagens na ficha': (i.msg_ids || []).length });
  const wb = XLSX.utils.book_new();
  const g = r.geral;
  const resumo = [['Retrato gerencial', `últimos ${r.dias} dias`], ['Gerado em', dh(new Date())], [], ['Fichas válidas', g.validas], ['Descartadas', g.descartadas],
    ['Estimativa por mês', g.porMes], ['Abertas pela equipe', g.internas], ['Concluídas', g.concluidas], ['Em aberto', g.abertas], ['Sem resposta', g.semResposta],
    ['Vencidas', g.vencidas], ['Cobranças', g.cobrancas], ['1ª resposta média (h úteis)', r1(g.respMedia)], ['1ª resposta mediana (h úteis)', r1(g.respMediana)],
    ['Respondidas em até 4 h', g.em4h], ['1ª resposta dada pela IA', g.porIA], ['Sem responsável', g.semResponsavel], [], ['Por status'], ...r.porStatus, [],
    ['Por categoria'], ...r.porCategoria, [], ['Por urgência'], ...r.porUrgencia, [], ['Quem deu a 1ª resposta'], ...r.quem];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumo), 'Resumo');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(r.porResponsavel.length ? r.porResponsavel : [{ Aviso: 'sem dados' }]), 'Por responsável');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(r.porCondominio.length ? r.porCondominio : [{ Aviso: 'sem dados' }]), 'Por condomínio');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(r.amostra.length ? r.amostra.map((i) => ({ ...linha(i), 'Retrata bem a demanda? (sim/não)': '', 'O que está errado': '' })) : [{ Aviso: 'sem fichas' }]), 'Amostra para conferir');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(r.itens.length ? r.itens.map(linha) : [{ Aviso: 'sem fichas' }]), 'Todas as fichas');
  const x = br(new Date());
  return { base64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }), fileName: `Retrato gerencial ${d2(x.getUTCDate())}-${d2(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}.xlsx` };
}

// ---------- exportação para análise (autorizada pelo Luiz em 18/12/2026) ----------
// SÓ CONSULTA: não grava nada, não usa a IA, não altera fichas, prompts nem a Ana. Uma consulta de fichas e uma de mensagens, com teto.
// Dados pessoais: só o primeiro nome do morador; telefones, e-mails e CPF/CNPJ escritos nas mensagens são mascarados.
const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0] || 'Morador';
const mascarar = (t) => String(t || '')
  .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]').replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ]')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail]').replace(/(?:\+?55\s?)?\(?\b\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}\b/g, '[telefone]');

// Filtros: período (dias), funcionário (responsável do quadro OU quem deu a 1ª resposta) e condomínio (parte do nome).
export async function exportar({ dias = 30, funcionario = '', condominio = '' } = {}) {
  dias = Math.max(7, Math.min(120, Number(dias) || 30));
  const iso = (d) => (d ? br(d).toISOString().slice(0, 16).replace('T', ' ') : '');
  const nz = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  let fichas = (await q(`SELECT * FROM demandas WHERE aberta_em > now() - ($1 || ' days')::interval ORDER BY id`, [String(dias)])).rows;
  if (funcionario) fichas = fichas.filter((f) => nz(f.responsavel).startsWith(nz(funcionario)) || nz(f.respondido_por).startsWith(nz(funcionario)));
  if (condominio) fichas = fichas.filter((f) => nz(f.condo_nome).includes(nz(condominio)));
  const condos = [...new Set(fichas.map((f) => f.condo_key).filter(Boolean))];
  // mensagens: só dos condomínios que têm ficha no recorte, do período (+2 dias de folga), em ordem cronológica; teto de 60 mil linhas
  const msgs = condos.length ? (await q(
    `SELECT m.id, m.ts, m.chat_jid, m.author_name, m.from_me, m.text, m.quoted_id, c.kind, c.condo_name, c.condo_key
     FROM messages m JOIN chats c ON c.jid = m.chat_jid
     WHERE c.condo_key = ANY($2) AND c.kind IN ('moradores','sindico','conselho') AND m.ts > now() - (($1::int + 2) || ' days')::interval AND LENGTH(COALESCE(m.text,'')) > 0
     ORDER BY c.condo_key, m.ts LIMIT 60000`, [String(dias), condos])).rows : [];
  const grupoNum = new Map(); // identifica o grupo sem expor o identificador do WhatsApp
  const g = (jid) => { if (!grupoNum.has(jid)) grupoNum.set(jid, grupoNum.size + 1); return grupoNum.get(jid); };
  const fichaDaMsg = new Map();
  for (const f of fichas) for (const id of f.msg_ids || []) fichaDaMsg.set(id, [...(fichaDaMsg.get(id) || []), f.id]);
  const L = (s, n) => String(s || '').slice(0, n);
  const tipo = (m) => (m.author_name === IA ? 'ia' : daAlpha(m) ? 'equipe' : 'morador');
  const abaF = fichas.map((f) => ({ ficha: f.id, condominio: f.condo_nome, grupo: f.chat_jid ? g(f.chat_jid) : '', titulo: f.titulo, detalhe: mascarar(f.detalhe),
    categoria: f.categoria || '', urgencia: f.urgencia || '', autor: primeiroNome(f.autor), aberta_em: iso(f.aberta_em), prazo: iso(f.prazo), status: f.status,
    responsavel_quadro: f.responsavel || '', primeira_resposta_em: iso(f.primeira_resposta_em), respondido_por: f.respondido_por || '', cobrancas: f.cobrancas || 0,
    promessa: mascarar(f.promessa), agendado_para: iso(f.agendado_para), concluida_em: iso(f.concluida_em), conclusao: mascarar(f.conclusao), atualizado_em: iso(f.atualizado_em),
    msg_ids: (f.msg_ids || []).join(' ') }));
  // alterações de status e registros de conclusão, uma linha por evento (o horário é o do processamento, não o da mensagem)
  const abaH = fichas.flatMap((f) => (Array.isArray(f.historico) ? f.historico : []).map((h) => ({ ficha: f.id, condominio: f.condo_nome,
    registrado_em: iso(h.em), evento: h.ev || '', texto: mascarar(L(h.txt, 500)) })));
  const abaM = msgs.map((m) => { const de = tipo(m); return { id: m.id, quando: iso(m.ts), condominio: m.condo_name || '', grupo: g(m.chat_jid), tipo_grupo: m.kind,
    autor: de === 'morador' ? primeiroNome(m.author_name) : (m.author_name || 'Equipe'), de, responde_a: m.quoted_id || '',
    fichas: (fichaDaMsg.get(m.id) || []).join(' '), texto: mascarar(L(m.text, 1500)) }; });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Exportação para análise gerencial (uso restrito aos gestores)'], ['Período', `últimos ${dias} dias`],
    ['Funcionário', funcionario || 'todos'], ['Condomínio', condominio || 'todos'], ['Gerado em', iso(new Date())], ['Fichas', abaF.length], ['Eventos de status', abaH.length],
    ['Mensagens', abaM.length], ['Horários', 'Brasília'], ['Dados pessoais', 'Sem telefones nem identificadores do WhatsApp; morador só pelo primeiro nome; telefone, e-mail, CPF e CNPJ escritos nas mensagens foram mascarados.'],
    ['Como ler', 'Mensagens em ordem cronológica por condomínio. A coluna "fichas" diz a que ficha a mensagem foi ligada; "de" diz se é morador, equipe ou IA; "responde_a" é o id da mensagem citada.']]), 'Leia-me');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaF.length ? abaF : [{ aviso: 'sem fichas' }]), 'Fichas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaH.length ? abaH : [{ aviso: 'sem eventos' }]), 'Status');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abaM.length ? abaM : [{ aviso: 'sem mensagens' }]), 'Mensagens');
  const x = br(new Date());
  return { base64: XLSX.write(wb, { type: 'base64', bookType: 'xlsx', compression: true }), fichas: abaF.length, mensagens: abaM.length, eventos: abaH.length, dias,
    fileName: `Exportacao gerencial ${d2(x.getUTCDate())}-${d2(x.getUTCMonth() + 1)}-${x.getUTCFullYear()}.xlsx` };
}
