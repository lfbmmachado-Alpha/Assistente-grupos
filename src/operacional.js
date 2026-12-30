// Números da operação para a conversa do grupo de sugestões ("quantas vistorias o Carlos fez?", "quantas horas?",
// "quantas idas extras?", "como estão as leituras?", "quem está deixando morador no vácuo?").
import { pool } from './db.js';
import { normalize } from './groups.js';
import { universo, semana } from './visitas.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const dm = (d) => { const x = br(d); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}`; };
const hm = (d) => { const x = br(d); return `${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`; };
const dia = (d) => br(d).toISOString().slice(0, 10);
const horas = (min) => `${Math.floor(min / 60)}h${String(Math.round(min % 60)).padStart(2, '0')}`;

function periodos() {
  const s0 = semana(0), s1 = semana(-1);
  const x = br(new Date());
  const iniMes = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 1) + OFFSET);
  const iniMesAnt = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() - 1, 1) + OFFSET);
  return [
    { id: 'semana', nome: `esta semana (${dm(s0.inicio)} a ${dm(new Date(s0.fim - 86400000))})`, ini: s0.inicio, fim: s0.fim },
    { id: 'passada', nome: `semana passada (${dm(s1.inicio)} a ${dm(new Date(s1.fim - 86400000))})`, ini: s1.inicio, fim: s1.fim },
    { id: 'mes', nome: `este mês (desde ${dm(iniMes)})`, ini: iniMes, fim: new Date(Date.now() + 86400000) },
    { id: 'mesant', nome: `mês passado (${dm(iniMesAnt)} a ${dm(new Date(iniMes - 86400000))})`, ini: iniMesAnt, fim: iniMes },
  ];
}

// resumo por pessoa (quem FOI ao condomínio) num período
function resumo(vis) {
  const por = new Map();
  for (const v of vis) {
    const p = (v.vistoriador || 'Equipe').split(' ')[0];
    const x = por.get(p) || { vistorias: 0, extras: 0, min: 0, minEst: 0, semHora: 0, dias: new Map(), condos: new Set() };
    if (v.tipo === 'ordinaria') x.vistorias++; else x.extras++;
    x.condos.add(v.condo_nome);
    if (v.entrada && v.saida && v.origem !== 'lista') {
      const m = Math.max(0, (new Date(v.saida) - new Date(v.entrada)) / 60000);
      x.min += m;
      if (v.saida_estimada) x.minEst += m;
      const d = dia(v.entrada);
      const j = x.dias.get(d) || { ini: v.entrada, fim: v.saida };
      if (new Date(v.entrada) < new Date(j.ini)) j.ini = v.entrada;
      if (new Date(v.saida) > new Date(j.fim)) j.fim = v.saida;
      x.dias.set(d, j);
    } else x.semHora++;
    por.set(p, x);
  }
  return por;
}

// Quanto cada CONDOMÍNIO consome do time: tempo dentro do prédio, idas (as extras são o que foge da rotina) e volume de pedidos no WhatsApp.
async function porCondominio(ps, vis, itens, ref) {
  const resp = new Map(itens.filter((i) => i.condo_key).map((i) => [i.condo_key, i.vistoriador]));
  const curto = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const blocos = ['TEMPO E DEMANDA POR CONDOMÍNIO — use ESTA seção quando a pergunta for sobre CONDOMÍNIOS ("qual condomínio toma mais tempo", "qual dá mais trabalho",\n' +
    '"onde vamos mais", "quais têm mais ida extra", "qual tem mais pedido"). A lista já vem em ordem: 1º o que mais consumiu tempo do time dentro do prédio.\n' +
    '"tempo no prédio" = soma das permanências com entrada e saída registradas ("*" = parte com saída estimada); "ida extra" = ida além da vistoria da semana;\n' +
    '"msgs de moradores" = mensagens de moradores e síndico nos grupos do condomínio; "respostas da equipe" = mensagens da Alpha nesses grupos; "fichas" = pendências abertas no período.'];
  for (const p of [ps[2], ps[0], ps[3]]) { // este mês, esta semana, mês passado
    const por = new Map();
    const de = (k, nome) => { if (!por.has(k)) por.set(k, { nome, vist: 0, extra: 0, min: 0, est: 0, semHora: 0, pessoas: new Set(), motivos: [], msgs: 0, equipe: 0, fichas: 0 }); const x = por.get(k); if (nome && !x.nome) x.nome = nome; return x; };
    for (const v of vis.filter((v) => ref(v) >= p.ini && ref(v) < p.fim)) {
      const x = de(v.condo_key, v.condo_nome);
      if (v.tipo === 'ordinaria') x.vist++; else { x.extra++; if (v.motivo && !/^vistoria$/i.test(v.motivo.trim())) x.motivos.push(curto(v.motivo, 45)); }
      if (v.vistoriador) x.pessoas.add(v.vistoriador.split(' ')[0]);
      if (v.entrada && v.saida && v.origem !== 'lista') { const m = Math.max(0, (new Date(v.saida) - new Date(v.entrada)) / 60000); x.min += m; if (v.saida_estimada) x.est += m; } else x.semHora++;
    }
    try {
      const r = (await q(`SELECT c.condo_key, MAX(c.condo_name) AS nome, COUNT(*) FILTER (WHERE NOT m.from_me)::int AS msgs,
                                 COUNT(*) FILTER (WHERE m.from_me AND COALESCE(m.author_name,'') <> 'Assistente virtual (IA)')::int AS equipe
                          FROM messages m JOIN chats c ON c.jid = m.chat_jid
                          WHERE c.condo_key IS NOT NULL AND c.kind IN ('moradores','sindico','conselho') AND m.ts >= $1 AND m.ts < $2 GROUP BY c.condo_key`, [p.ini, p.fim])).rows;
      for (const m of r) { const x = de(m.condo_key, m.nome); x.msgs = m.msgs; x.equipe = m.equipe; }
    } catch {}
    try {
      const r = (await q(`SELECT condo_key, MAX(condo_nome) AS nome, COUNT(*)::int AS n FROM demandas WHERE aberta_em >= $1 AND aberta_em < $2 AND condo_key IS NOT NULL GROUP BY condo_key`, [p.ini, p.fim])).rows;
      for (const d of r) de(d.condo_key, d.nome).fichas = d.n;
    } catch {}
    const lista = [...por.entries()].map(([k, x]) => ({ k, ...x })).filter((x) => x.nome)
      .sort((a, b) => b.min - a.min || (b.vist + b.extra) - (a.vist + a.extra) || b.msgs - a.msgs);
    if (!lista.length) { blocos.push(`\n${p.nome.toUpperCase()}: sem dados por condomínio.`); continue; }
    const totMin = lista.reduce((t, x) => t + x.min, 0);
    const corte = p.id === 'mes' ? 40 : 15;
    blocos.push(`\n${p.nome.toUpperCase()} — ${lista.length} condomínio(s) com atividade; tempo total do time dentro dos prédios: ${horas(totMin)}. Do que mais consumiu tempo para o que menos:\n` +
      lista.slice(0, corte).map((x, i) =>
        `  ${i + 1}º ${x.nome} (responsável: ${resp.get(x.k) || '—'}): ${horas(x.min)} no prédio${x.est ? ` (${horas(x.est)}*)` : ''}${totMin ? `, ${Math.round((x.min / totMin) * 100)}% do tempo do time` : ''}; ` +
        `${x.vist + x.extra} ida(s) = ${x.vist} vistoria(s) + ${x.extra} extra(s)${x.semHora ? ` (${x.semHora} sem horário)` : ''}; foram: ${[...x.pessoas].join(', ') || '—'}; ` +
        `${x.msgs} msgs de moradores, ${x.equipe} respostas da equipe, ${x.fichas} ficha(s)` +
        (x.motivos.length ? `; motivos das extras: ${[...new Set(x.motivos)].slice(-3).join(' | ')}` : '')).join('\n') +
      (lista.length > corte ? `\n  … e mais ${lista.length - corte} com menos tempo.` : ''));
    // outras duas ordens prontas: a IA não precisa reordenar de cabeça
    const top = (f, rot) => { const l = [...lista].sort((a, b) => f(b) - f(a)).filter((x) => f(x) > 0).slice(0, 8); return l.length ? `  Mais ${rot}: ${l.map((x) => `${x.nome} (${f(x)})`).join(', ')}` : ''; };
    blocos.push([top((x) => x.extra, 'idas extras'), top((x) => x.msgs, 'mensagens de moradores'), top((x) => x.fichas, 'fichas abertas')].filter(Boolean).join('\n'));
  }
  return blocos.join('\n') + '\n';
}

export async function dadosOperacionais(pergunta = '', opc = {}) {
  const ps = periodos();
  const { itens, vistoriadores } = await universo();
  const minIni = ps.reduce((a, p) => (p.ini < a ? p.ini : a), new Date());
  const vis = (await q(`SELECT * FROM visitas WHERE COALESCE(entrada, saida, ultima_atividade) >= $1 ORDER BY COALESCE(entrada, saida, ultima_atividade)`, [minIni])).rows;
  const ref = (v) => new Date(v.entrada || v.saida || v.ultima_atividade);
  const partes = [];

  // 0) HOJE e ONTEM, ida por ida. Sem isto a pergunta "quantas vistorias hoje?" dependia das listas por pessoa, que cortavam as idas mais recentes.
  {
    const hojeS = dia(new Date());
    const ontemS = dia(new Date(Date.now() - 86400000));
    const linha = (v) => {
      const faixa = v.origem === 'lista' || !v.entrada ? 'sem horário' : `${hm(v.entrada)}–${v.saida ? hm(v.saida) + (v.saida_estimada ? '*' : '') : 'em andamento'}`;
      return `  ${(v.vistoriador || 'Equipe').split(' ')[0]} · ${v.condo_nome} · ${v.tipo === 'ordinaria' ? 'vistoria da semana' : 'ida extra (o condomínio já tinha vistoria nesta semana)'} · ${faixa}${v.motivo && !/^vistoria$/i.test(v.motivo.trim()) ? ` · ${v.motivo}` : ''}`;
    };
    for (const [rot, d] of [['HOJE', hojeS], ['ONTEM', ontemS]]) {
      const l = vis.filter((v) => dia(ref(v)) === d);
      const nv = l.filter((v) => v.tipo === 'ordinaria').length;
      partes.push(`IDAS A CONDOMÍNIOS ${rot} (${DIAS[br(new Date(d + 'T12:00:00Z')).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}): ` +
        (l.length ? `TOTAL = ${l.length} ida(s): ${nv} vistoria(s) da semana + ${l.length - nv} ida(s) extra(s). Liste TODAS ao responder sobre ${rot.toLowerCase()}, dizendo o condomínio e quem foi:\n${l.map(linha).join('\n')}` : 'nenhuma ida registrada'));
    }
    partes.push('Ao responder "quantas vistorias hoje/ontem": toda ida ao condomínio é trabalho feito. Informe o total de idas e separe vistoria da semana de ida extra; nunca responda "nenhuma" se houver idas extras.\n');
  }
  // 0b) POR CONDOMÍNIO. Faltava: "qual condomínio demanda mais tempo do time?" foi respondido com nomes de vistoriadores (29/12/2026),
  // porque o tempo só existia somado por pessoa.
  try { partes.push(await porCondominio(ps, vis, itens, ref)); } catch (e) { console.error('[operacional] por condomínio', e.message); }

  // 0c) CHAMADOS: abertos e resolvidos por período, por profissional e por condomínio (30/12/2026). Só para gestor, como a apuração.
  if (opc.gestor) { try { const c = await (await import('./indicadores.js')).blocoConversa(); if (c) partes.push(c); } catch (e) { console.error('[operacional] chamados', e.message); } }

  // 1) vistorias e idas por pessoa, nos 4 períodos
  partes.push('VISTORIAS E IDAS POR PESSOA (quem foi ao condomínio). "horas em condomínio" = soma do tempo dentro dos condomínios; ' +
    '"jornada em campo" = da 1ª entrada à última saída de cada dia, somada; "*" = parte com saída estimada (10 min após a última mensagem).');
  for (const p of ps) {
    const r = resumo(vis.filter((v) => ref(v) >= p.ini && ref(v) < p.fim));
    if (!r.size) { partes.push(`- ${p.nome}: nenhuma ida registrada`); continue; }
    // totais já somados aqui: a IA não deve somar de cabeça (errava o total da semana)
    const tv = [...r.values()].reduce((t, x) => t + x.vistorias, 0), te = [...r.values()].reduce((t, x) => t + x.extras, 0);
    partes.push(`- ${p.nome}: TOTAL DA EQUIPE = ${tv} vistoria(s) da semana + ${te} ida(s) extra(s) = ${tv + te} idas (use estes totais, não some de novo)`);
    partes.push(`- ${p.nome}:\n` + [...r.entries()].sort((a, b) => (b[1].vistorias + b[1].extras) - (a[1].vistorias + a[1].extras)).map(([n, x]) => {
      const jornada = [...x.dias.values()].reduce((t, j) => t + Math.max(0, (new Date(j.fim) - new Date(j.ini)) / 60000), 0);
      return `  ${n}: ${x.vistorias} vistoria(s) da semana + ${x.extras} ida(s) extra(s) = ${x.vistorias + x.extras} idas em ${x.condos.size} condomínio(s); ` +
        `${horas(x.min)} em condomínio${x.minEst ? ` (${horas(x.minEst)}*)` : ''}; jornada em campo ${horas(jornada)} em ${x.dias.size} dia(s)` +
        `${x.semHora ? `; ${x.semHora} ida(s) sem horário` : ''}`;
    }).join('\n'));
  }

  // 2) cobertura do quadro nesta semana (por responsável do condomínio)
  const s0 = ps[0];
  const ordSemana = new Set(vis.filter((v) => ref(v) >= s0.ini && ref(v) < s0.fim && v.tipo === 'ordinaria').map((v) => v.condo_key));
  partes.push('\nQUADRO DE VISTORIAS DESTA SEMANA (por responsável do condomínio, qualquer pessoa da Alpha pode ter ido):\n' +
    vistoriadores.filter(Boolean).map((n) => {
      const meus = itens.filter((i) => i.vistoriador === n);
      const ok = meus.filter((i) => i.condo_key && ordSemana.has(i.condo_key));
      const pend = meus.filter((i) => !(i.condo_key && ordSemana.has(i.condo_key))).map((i) => i.nome);
      return `  ${n}: ${ok.length}/${meus.length} vistoriados; faltam: ${pend.join(', ') || 'nenhum'}`;
    }).join('\n'));

  // 3) lista detalhada das idas (semana atual e passada) das pessoas citadas na pergunta (ou de todos, se ninguém citado)
  const nomes = [...new Set(vis.map((v) => (v.vistoriador || '').split(' ')[0]).filter(Boolean))];
  const pn = normalize(pergunta);
  const citados = nomes.filter((n) => new RegExp(`\\b${normalize(n)}\\b`).test(pn));
  const alvo = citados.length ? citados : nomes;
  const limite = citados.length ? 80 : 25;
  for (const p of ps.slice(0, 2)) {
    for (const n of alvo) {
      const l = vis.filter((v) => ref(v) >= p.ini && ref(v) < p.fim && (v.vistoriador || '').split(' ')[0] === n);
      if (!l.length) continue;
      // as mais recentes primeiro na escolha: o corte nunca pode esconder as idas de hoje
      partes.push(`\nIDAS DE ${n.toUpperCase()} — ${p.nome}:\n` + l.slice(-limite).map((v) => {
        const r0 = ref(v);
        const faixa = v.origem === 'lista' || !v.entrada ? 'sem horário' : `${hm(v.entrada)}–${v.saida ? hm(v.saida) + (v.saida_estimada ? '*' : '') : 'em andamento'}`;
        return `  ${DIAS[br(r0).getUTCDay()]} ${dm(r0)} ${v.condo_nome} · ${v.tipo === 'ordinaria' ? 'vistoria' : 'ida extra'} · ${faixa}${v.motivo && !/^vistoria$/i.test(v.motivo.trim()) ? ` · ${v.motivo}` : ''}`;
      }).join('\n') + (l.length > limite ? `\n  … e mais ${l.length - limite} anteriores, não listadas` : ''));
    }
  }

  // 4) leituras do mês
  try {
    const { painelLeituras } = await import('./leituras.js');
    const L = await painelLeituras();
    partes.push(`\nLEITURAS DO MÊS ${L.mes}: ${L.feitas}/${L.total} feitas\n` + L.pessoas.map((p) =>
      `  ${p.nome}: ${p.feitas}/${p.total} feitas${p.feitasLista?.length ? ` (${p.feitasLista.map((f) => `${f.nome} ${f.data}${f.quem ? ` por ${f.quem}` : ''}`).join('; ')})` : ''}` +
      `${p.atrasadas.length ? `; ATRASADAS: ${p.atrasadas.join(', ')}` : ''}${p.semana.length ? `; nesta semana: ${p.semana.join(', ')}` : ''}${p.depois.length ? `; depois: ${p.depois.join(', ')}` : ''}`).join('\n'));
  } catch {}

  // 5) atendimento e pendências (últimos 30 dias)
  try {
    const { analise } = await import('./atendimento.js');
    const A = await analise(30);
    if (A.total) {
      const h = (x) => (x == null ? '—' : `${x.toFixed(1)}h úteis`);
      partes.push(`\nATENDIMENTO NOS GRUPOS (últimos 30 dias, pedidos que precisam de retorno da Alpha): ${A.total} pedidos, ` +
        `${Math.round(A.pctRespondidas * 100)}% respondidos, 1ª resposta média ${h(A.tempoMedio)}, ${A.semResposta} no vácuo agora, ${A.cobrancas} cobranças\n` +
        A.porResp.map((r) => `  ${r.nome}: ${r.recebidas} pedidos, ${Math.round(r.pctRespondidas * 100)}% respondidos, média ${h(r.tempoMedio)}, ${r.semResposta} no vácuo, ${r.atrasadas} atrasadas, ${r.cobrancas} cobranças`).join('\n') +
        (A.vacuo.length ? `\n  No vácuo agora: ${A.vacuo.slice(0, 12).map((v) => `#${v.id} ${v.condominio} (${v.responsavel}): ${v.titulo}, esperando ${v.esperando.toFixed(1)}h úteis`).join('; ')}` : '') +
        `\n  Quem respondeu: ${A.porQuem.map((p) => `${p.nome} ${p.respostas}`).join(', ')}`);
    }
  } catch {}
  return partes.join('\n');
}
