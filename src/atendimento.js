// Análise de ATENDIMENTO: quanto e quão rápido a equipe responde o que chega nos grupos.
// Base: as fichas de pendência (cada pedido/reclamação que precisa de retorno da Alpha), com a hora da 1ª resposta
// da equipe, quem respondeu e quantas vezes o morador cobrou. Tempo contado em HORAS ÚTEIS (seg–sex, 8h–18h).
import { pool, getSetting, setSetting } from './db.js';
import { sendToSuggestionGroup } from './util.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const ABERTOS = ['aberta', 'encaminhada', 'agendada'];
const INI = 8, FIM = 18; // expediente

export function horasUteis(a, b) {
  let t = new Date(a).getTime() - OFFSET, fim = new Date(b).getTime() - OFFSET;
  if (fim <= t) return 0;
  let min = 0;
  while (t < fim) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    const dia0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const abre = dia0 + INI * 3600000, fecha = dia0 + FIM * 3600000;
    if (dow !== 0 && dow !== 6) {
      const ini = Math.max(t, abre), f = Math.min(fim, fecha);
      if (f > ini) min += (f - ini) / 60000;
    }
    t = dia0 + 86400000;
  }
  return min / 60;
}
const fmtH = (h) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1).replace('.', ',')} h`);
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const fmtD = (d) => { const x = br(d); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')} ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`; };
const media = (v) => (v.length ? v.reduce((t, x) => t + x, 0) / v.length : null);

export async function analise(dias = 30) {
  const rows = (await q(`SELECT * FROM demandas WHERE aberta_em > now() - ($1 || ' days')::interval AND status <> 'descartada'`, [String(dias)])).rows
    // fichas abertas pela própria equipe (tarefa interna) não medem tempo de resposta
    .filter((d) => !(d.primeira_resposta_em && new Date(d.primeira_resposta_em).getTime() === new Date(d.aberta_em).getTime()));
  const agora = new Date();
  const itens = rows.map((d) => {
    const resp = d.primeira_resposta_em ? horasUteis(d.aberta_em, d.primeira_resposta_em) : null;
    const semResposta = ABERTOS.includes(d.status) && !d.primeira_resposta_em;
    const atrasada = ABERTOS.includes(d.status) && (d.status === 'agendada'
      ? d.agendado_para && new Date(d.agendado_para).getTime() + 86400000 < agora.getTime()
      : d.prazo && new Date(d.prazo) < agora);
    return { ...d, resp, semResposta, atrasada, esperando: semResposta ? horasUteis(d.aberta_em, agora) : null,
      solucao: d.status === 'concluida' && d.concluida_em ? (new Date(d.concluida_em) - new Date(d.aberta_em)) / 86400000 : null };
  });
  const agrupar = (chave) => {
    const m = new Map();
    for (const i of itens) { const k = i[chave] || '—'; m.set(k, [...(m.get(k) || []), i]); }
    return [...m.entries()].map(([nome, l]) => {
      const respondidas = l.filter((i) => i.resp != null);
      return {
        nome, recebidas: l.length, respondidas: respondidas.length,
        pctRespondidas: l.length ? respondidas.length / l.length : 0,
        em4h: respondidas.length ? respondidas.filter((i) => i.resp <= 4).length / l.length : 0,
        tempoMedio: media(respondidas.map((i) => i.resp)),
        semResposta: l.filter((i) => i.semResposta).length, atrasadas: l.filter((i) => i.atrasada).length,
        cobrancas: l.reduce((t, i) => t + (i.cobrancas || 0), 0),
        concluidas: l.filter((i) => i.status === 'concluida').length, solucaoMedia: media(l.filter((i) => i.solucao != null).map((i) => i.solucao)),
      };
    });
  };
  const porResp = agrupar('responsavel').sort((a, b) => b.semResposta - a.semResposta || (b.tempoMedio || 0) - (a.tempoMedio || 0));
  const porCondo = agrupar('condo_nome').sort((a, b) => b.semResposta - a.semResposta || b.cobrancas - a.cobrancas || (b.tempoMedio || 0) - (a.tempoMedio || 0));
  // quem respondeu (pessoa da equipe que deu a 1ª resposta)
  const quem = new Map();
  for (const i of itens.filter((x) => x.resp != null)) {
    const k = i.respondido_por || 'Equipe';
    quem.set(k, [...(quem.get(k) || []), i.resp]);
  }
  const porQuem = [...quem.entries()].map(([nome, v]) => ({ nome, respostas: v.length, tempoMedio: media(v) })).sort((a, b) => b.respostas - a.respostas);
  const vacuo = itens.filter((i) => i.semResposta).sort((a, b) => b.esperando - a.esperando)
    .map((i) => ({ id: i.id, condominio: i.condo_nome, responsavel: i.responsavel || '', titulo: i.titulo, autor: i.autor || '',
      urgencia: i.urgencia, aberta: fmtD(i.aberta_em), esperando: i.esperando, cobrancas: i.cobrancas || 0 }));
  const respondidas = itens.filter((i) => i.resp != null);
  return {
    dias, total: itens.length, respondidas: respondidas.length,
    pctRespondidas: itens.length ? respondidas.length / itens.length : 0,
    em4h: itens.length ? respondidas.filter((i) => i.resp <= 4).length / itens.length : 0,
    tempoMedio: media(respondidas.map((i) => i.resp)), semResposta: vacuo.length,
    cobrancas: itens.reduce((t, i) => t + (i.cobrancas || 0), 0),
    porResp, porCondo, porQuem, vacuo,
  };
}

const pct = (x) => `${Math.round(x * 100)}%`;
export async function relatorioAtendimento(dias = 30) {
  const a = await analise(dias);
  if (!a.total) return [`📊 *Atendimento — últimos ${dias} dias*\n\nAinda não há pedidos registrados nesse período. A IA monta as fichas a cada 30 min (ou mande !pendencias analisar).`];
  const cab = `📊 *Atendimento nos grupos — últimos ${dias} dias*\n` +
    `${a.total} pedido(s) de moradores/síndicos · respondidos ${pct(a.pctRespondidas)} · em até 4h úteis ${pct(a.em4h)}\n` +
    `⏱️ 1ª resposta em média: *${fmtH(a.tempoMedio)} úteis*\n` +
    `🕳️ *No vácuo agora: ${a.semResposta}* · 🔁 cobranças de moradores: ${a.cobrancas}`;
  const resp = `👷 *Por responsável*\n` + a.porResp.map((r) =>
    `*${r.nome}* — ${r.recebidas} pedido(s) · respondidos ${pct(r.pctRespondidas)} · média ${fmtH(r.tempoMedio)}` +
    `${r.semResposta ? ` · 🕳️ *${r.semResposta} no vácuo*` : ''}${r.atrasadas ? ` · ⚠️ ${r.atrasadas} atrasada(s)` : ''}${r.cobrancas ? ` · 🔁 ${r.cobrancas}` : ''}`).join('\n');
  const vac = a.vacuo.length ? `🕳️ *No vácuo (sem nenhuma resposta da Alpha)*\n` + a.vacuo.slice(0, 15).map((v) =>
    `• *#${v.id} ${v.condominio}* (${v.responsavel}) — ${v.titulo}\n   ${v.autor ? `${v.autor} · ` : ''}desde ${v.aberta} · esperando ${fmtH(v.esperando)} úteis${v.cobrancas ? ` · cobrou ${v.cobrancas}x` : ''}`).join('\n') +
    (a.vacuo.length > 15 ? `\n_… e mais ${a.vacuo.length - 15} (lista completa na planilha, aba Atendimento)_` : '') : '🎉 Nenhum pedido sem resposta agora.';
  const piores = a.porCondo.filter((c) => c.semResposta || c.cobrancas).slice(0, 8);
  const cond = piores.length ? `🏢 *Condomínios que mais precisam de atenção*\n` + piores.map((c) =>
    `• *${c.nome}* — ${c.semResposta} no vácuo · ${c.cobrancas} cobrança(s) · média ${fmtH(c.tempoMedio)}`).join('\n') : '';
  const quem = a.porQuem.length ? `🙋 *Quem mais respondeu*\n` + a.porQuem.slice(0, 8).map((p) => `• ${p.nome}: ${p.respostas} · média ${fmtH(p.tempoMedio)}`).join('\n') : '';
  return [[cab, resp].join('\n\n'), vac, [cond, quem].filter(Boolean).join('\n\n')].filter(Boolean);
}

// segunda-feira 08:30: análise da semana anterior no grupo de sugestões
export async function rodarAnaliseSemanal() {
  const x = br(new Date());
  if (x.getUTCDay() !== 1 || x.getUTCHours() * 60 + x.getUTCMinutes() < 8 * 60 + 30) return;
  const k = `atend_${x.toISOString().slice(0, 10)}`;
  if (await getSetting(k)) return;
  await setSetting(k, '1');
  try { await (await import('./demandas.js')).reverSemResposta(); } catch (e) { console.error('[atendimento]', e.message); }
  for (const m of await relatorioAtendimento(7)) await sendToSuggestionGroup(m);
}

// planilha: aba Atendimento
export async function planilhaAtendimento(dias = 30) {
  const a = await analise(dias);
  const r1 = (h) => (h == null ? null : Math.round(h * 10) / 10);
  const linha = (x) => ({ ...x, tempoMedio: r1(x.tempoMedio), solucaoMedia: r1(x.solucaoMedia) });
  return { ...a, tempoMedio: r1(a.tempoMedio), porResp: a.porResp.map(linha), porCondo: a.porCondo.map(linha),
    porQuem: a.porQuem.map((p) => ({ ...p, tempoMedio: r1(p.tempoMedio) })), vacuo: a.vacuo.map((v) => ({ ...v, esperando: r1(v.esperando) })) };
}
