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

export async function dadosOperacionais(pergunta = '') {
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
