// INDICADORES DE CHAMADOS (pedido do Luiz, 30/12/2026): números para decisão.
// Quantos chamados foram abertos, quantos foram resolvidos, no geral e por profissional, e quais condomínios mais abriram e mais resolveram.
// Fonte: a apuração de pendências (começou em 21/12/2026). Só contagem, sem nota para ninguém. Restrito aos gestores, como a apuração.
//  - "Chamado" = pedido ou reclamação que exigia atuação da Alpha (ficam de fora os registros "sem necessidade de atuação" e "informações insuficientes").
//  - "Aberto no período" = a data de abertura cai no período.
//  - "Resolvido no período" = está como Resolvida e a data da resolução cai no período, tenha sido aberto quando for.
//  - "Profissional" = responsável pela carteira do condomínio.
import { semana } from './visitas.js';

const OFFSET = 3 * 3600 * 1000;
export const ACAO = ['Atendimento necessário', 'Providência pendente da Alpha', 'Retorno pendente ao morador'];
export const FORA = ['Sem necessidade de atuação', 'Informações insuficientes'];
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const dm = (d) => { const x = br(d); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}`; };
const INICIO = new Date('2026-12-21T03:00:00Z'); // 21/12/2026, 0h de Brasília

// data em que o chamado foi resolvido (para os que estão como Resolvida)
export const resolvidoEm = (i) => (i.classe === 'Resolvida' ? (i.resolvida_em || i.corrigido_em || i.desde || null) : null);
const dentro = (d, j) => { if (!d) return false; const t = new Date(d); return t >= j.ini && t < j.fim; };
const conta = (l, campo) => Object.entries(l.reduce((m, i) => { const k = i[campo] || '—'; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

export function janela(id = 'semana', agora = new Date()) {
  const x = br(agora);
  const hoje0 = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) + OFFSET);
  const amanha = new Date(hoje0.getTime() + 86400000);
  if (id === 'hoje') return { id, nome: `hoje (${dm(hoje0)})`, ini: hoje0, fim: amanha };
  if (id === 'ontem') return { id, nome: `ontem (${dm(new Date(hoje0 - 86400000))})`, ini: new Date(hoje0 - 86400000), fim: hoje0 };
  if (id === 'passada') { const s = semana(-1, agora); return { id, nome: `semana passada (${dm(s.inicio)} a ${dm(new Date(s.fim - 86400000))})`, ini: s.inicio, fim: s.fim }; }
  if (id === 'mes') { const ini = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 1) + OFFSET); return { id, nome: `este mês (desde ${dm(ini)})`, ini, fim: amanha }; }
  if (id === 'tudo') return { id, nome: 'desde o início da apuração (21/12)', ini: INICIO, fim: amanha };
  const s = semana(0, agora);
  return { id: 'semana', nome: `esta semana (${dm(s.inicio)} a ${dm(new Date(s.fim - 86400000))})`, ini: s.inicio, fim: s.fim };
}

// Conta os chamados de um período. Função pura: dá para conferir com dados montados à mão.
export function calcular(itens, j) {
  const reais = (itens || []).filter((i) => !FORA.includes(i.classe));
  const abertos = reais.filter((i) => dentro(i.aberta_em, j));
  const resolvidos = reais.filter((i) => dentro(resolvidoEm(i), j));
  const emAberto = reais.filter((i) => ACAO.includes(i.classe)); // precisando de ação agora, de qualquer data
  const pendentes = reais.filter((i) => i.classe !== 'Resolvida'); // tudo que ainda não foi resolvido (precisando de ação + em andamento)
  const nomes = [...new Set([...abertos, ...resolvidos, ...pendentes].map((i) => i.carteira || 'Sem responsável'))];
  const porProfissional = nomes.map((nome) => {
    const meu = (l) => l.filter((i) => (i.carteira || 'Sem responsável') === nome).length;
    return { nome, abertos: meu(abertos), resolvidos: meu(resolvidos), emAberto: meu(emAberto), pendentes: meu(pendentes) };
  }).sort((a, b) => b.abertos - a.abertos || b.pendentes - a.pendentes || a.nome.localeCompare(b.nome));
  return {
    abertos: abertos.length, resolvidos: resolvidos.length, emAbertoAgora: emAberto.length,
    pendentesAgora: pendentes.length, andamentoAgora: pendentes.length - emAberto.length, condosPendentes: conta(pendentes, 'condominio'),
    semAtuacao: (itens || []).filter((i) => FORA.includes(i.classe) && dentro(i.aberta_em, j)).length,
    dosAbertos: { resolvidos: abertos.filter((i) => i.classe === 'Resolvida').length, acao: abertos.filter((i) => ACAO.includes(i.classe)).length,
      andamento: abertos.filter((i) => i.classe !== 'Resolvida' && !ACAO.includes(i.classe)).length },
    porProfissional, condosAbriram: conta(abertos, 'condominio'), condosResolveram: conta(resolvidos, 'condominio'), condosEmAberto: conta(emAberto, 'condominio'),
  };
}

const lista = (l, n = 5) => (l.length ? l.slice(0, n).map(([k, v]) => `${k} ${v}`).join(', ') : 'nenhum');

// Resposta do comando !chamados: objetiva, cabe em uma tela
export function texto(r, j) {
  const pct = r.abertos ? ` (${Math.round((r.dosAbertos.resolvidos / r.abertos) * 100)}% já resolvidos)` : '';
  return `📊 *Chamados — ${j.nome}*\n\n` +
    `Abertos no período: *${r.abertos}*${pct}\nResolvidos no período: *${r.resolvidos}*\nPendentes agora (de qualquer data): *${r.pendentesAgora}* (${r.emAbertoAgora} precisando de ação · ${r.andamentoAgora} em andamento)\n` +
    (r.abertos ? `\nDos ${r.abertos} abertos: ${r.dosAbertos.resolvidos} resolvidos · ${r.dosAbertos.acao} precisando de ação · ${r.dosAbertos.andamento} em andamento\n` : '') +
    (r.porProfissional.length ? `\n*Por profissional* (abertos · resolvidos · pendentes agora)\n${r.porProfissional.map((p) => `• ${p.nome}: ${p.abertos} · ${p.resolvidos} · ${p.pendentes}`).join('\n')}\n` : '') +
    `\n*Mais abriram:* ${lista(r.condosAbriram)}\n*Mais resolveram:* ${lista(r.condosResolveram)}\n*Mais pendentes agora:* ${lista(r.condosPendentes)}\n` +
    '\n_Chamado = pedido que exigia atuação da Alpha. Profissional = responsável pela carteira. Pode perguntar em texto normal: "quantos chamados para o Carlos?", "qual condomínio abriu mais chamado ontem?"_';
}

async function itensDaApuracao() { const AP = await import('./apuracao.js'); const d = await AP.dados(); return d?.itens || null; }

// ---------- Pergunta em texto normal ("Quantos chamados abertos para o Carlos?", 30/12/2026) ----------
// As perguntas de contagem e de "quem/qual mais" são respondidas direto pela conta, sem passar pelo modelo: o número sai exato e na hora.
// Só responde quando entendeu a pergunta inteira; qualquer palavra fora do vocabulário abaixo devolve null e a conversa segue para o modelo.
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const GENERICAS = new Set(['condominio', 'cond', 'edificio', 'ed', 'residencial', 'res', 'do', 'da', 'de', 'dos', 'das', 'e']);
const tem = (a, trecho) => !!trecho && (` ${a} `).includes(` ${trecho} `);
const CONHECIDAS = new Set(('quantos quantas quanto qual quais que quem numero total chamado chamados pendencia pendencias foram foi sao esta estao tem temos teve tiveram ha houve existem existe ficaram ficou ' +
  'aberto abertos aberta abertas abriu abriram abrimos resolvido resolvidos resolvida resolvidas resolveu resolveram resolvemos fechado fechados fechou fecharam concluido concluidos pendente pendentes ' +
  'em no na nos nas de do da dos das o a os as e para pro pra pelo pela por com ao aos um uma mais ja ainda agora ate desde inicio tudo todo todos geral ' +
  'hoje ontem semana mes passada passado anterior ultima ultimo essa esse esta este nessa nesse nesta neste dessa desse desta deste ' +
  'condominio condominios cond edificio residencial predio predios profissional profissionais funcionario funcionarios vistoriador vistoriadores colaborador colaboradores responsavel equipe time carteira ' +
  'alpha ana me diga fala mostre mostra ver quero saber preciso favor periodo dia').split(' '));

export function periodoDe(a) {
  if (/\bmes (passado|anterior)\b|\bultimo mes\b/.test(a)) return 'antes';
  if (/\bate (hoje|agora)\b/.test(a)) return 'tudo';
  if (/\bhoje\b/.test(a)) return 'hoje';
  if (/\bontem\b/.test(a)) return 'ontem';
  if (/\bsemana (passada|anterior)\b|\bultima semana\b|\bpassada\b|\banterior\b/.test(a)) return 'passada';
  if (/\bsemana\b/.test(a)) return 'semana';
  if (/\bmes\b/.test(a)) return 'mes';
  if (/\btudo\b|\bdesde o inicio\b|\bno total\b|\bao todo\b/.test(a)) return 'tudo';
  return 'semana';
}

// Quem ou qual condomínio a pergunta cita (nomes que existem nos chamados)
export function alvos(a, itens) {
  const profs = [...new Set(itens.map((i) => i.carteira).filter((c) => c && c !== 'Sem responsável'))];
  const condos = [...new Set(itens.map((i) => i.condominio).filter(Boolean))];
  let profissionais = [], pLen = 0, pTrecho = '';
  for (const p of profs) {
    const n = norm(p); const primeiro = n.split(' ')[0];
    const t = tem(a, n) ? n : (primeiro.length >= 3 && tem(a, primeiro) ? primeiro : '');
    if (!t) continue;
    if (t.length > pLen) { profissionais = [p]; pLen = t.length; pTrecho = t; } else if (t.length === pLen) profissionais.push(p);
  }
  // condomínio: pelo nome inteiro (sem "condomínio", "edifício"…) ou por uma palavra que só um condomínio tem
  const dist = (c) => norm(c).split(' ').filter((w) => !GENERICAS.has(w));
  let condominio = null, cLen = 0, cTrecho = '';
  for (const c of condos) { const d = dist(c).join(' '); if (d.length >= 4 && tem(a, d) && d.length > cLen) { condominio = c; cLen = d.length; cTrecho = d; } }
  if (!condominio) {
    const dono = new Map();
    for (const c of condos) for (const w of new Set(dist(c))) if (w.length >= 4) dono.set(w, dono.has(w) ? null : c);
    const achados = [...new Set(a.split(' ').filter((w) => dono.get(w) && w !== pTrecho).map((w) => dono.get(w)))];
    if (achados.length === 1) { condominio = achados[0]; cTrecho = a.split(' ').filter((w) => dono.get(w) === condominio).join(' '); }
  } else if (profissionais.length && tem(cTrecho, pTrecho)) { profissionais = []; pTrecho = ''; } // "Carlos Chagas" é o condomínio, não o Carlos
  return { profissionais, condominio, trechos: `${pTrecho} ${cTrecho}`.trim() };
}

const filtrar = (itens, al) => itens.filter((i) => (!al.profissionais.length || al.profissionais.includes(i.carteira)) && (!al.condominio || i.condominio === al.condominio));
const titulo = (al) => [al.profissionais.join(' e '), al.condominio].filter(Boolean).join(' · ');

// Contagem em três linhas: no período e como está agora
export function textoContagem(itens, al, j) {
  const meus = filtrar(itens, al); const r = calcular(meus, j);
  const dono = al.condominio && !al.profissionais.length ? meus.find((i) => i.carteira)?.carteira : '';
  return `📊 *${titulo(al) || 'Chamados'}* — ${j.nome}\n` +
    `Abertos no período: *${r.abertos}* · Resolvidos: *${r.resolvidos}*\n` +
    `Pendentes agora: *${r.pendentesAgora}*` + (r.pendentesAgora ? ` (${r.emAbertoAgora} precisando de ação · ${r.andamentoAgora} em andamento)` : '') +
    (r.pendentesAgora && !al.condominio ? `\nOnde: ${lista(r.condosPendentes, 6)}` : '') +
    (dono ? `\nResponsável: ${dono}` : '');
}

// "Qual condomínio abriu mais chamado?", "quem resolveu mais?"
export function textoRanking(itens, al, j, a) {
  const r = calcular(filtrar(itens, al), j);
  const porGente = /\b(quem|profissional|profissionais|funcionario|funcionarios|vistoriador|vistoriadores|colaborador|colaboradores|responsavel)\b/.test(a) && !/\b(condominio|condominios|predio|predios)\b/.test(a);
  const medida = /resolv|fech|conclu/.test(a) ? 'resolvidos' : /pendent|em aberto/.test(a) ? 'pendentes' : 'abertos';
  const rot = { abertos: 'abriram chamados', resolvidos: 'resolveram', pendentes: 'têm pendências agora' }[medida];
  const de = titulo(al) ? ` (${titulo(al)})` : '';
  const quando = medida === 'pendentes' ? 'agora' : j.nome;
  let l;
  if (porGente) l = r.porProfissional.filter((p) => p.nome !== 'Sem responsável' && p[medida] > 0).sort((x, y) => y[medida] - x[medida] || x.nome.localeCompare(y.nome)).map((p) => [p.nome, p[medida]]);
  else l = { abertos: r.condosAbriram, resolvidos: r.condosResolveram, pendentes: r.condosPendentes }[medida];
  return `📊 *${porGente ? 'Quem mais' : 'Condomínios que mais'} ${rot}*${de} — ${quando}\n${l.length ? l.slice(0, 5).map(([k, v]) => `${k} ${v}`).join(' · ') : 'Nenhum no período.'}`;
}

// Devolve a resposta pronta, ou null quando a pergunta não é de contagem de chamados (aí a conversa normal responde)
export async function respostaDireta(pergunta, opc = {}) {
  const a = norm(pergunta);
  if (!/\bchamad|\bpendenc/.test(a)) return null;
  if (/\bpor ?que\b|\bpq\b|\bmenos\b/.test(a)) return null;
  const itens = opc.itens || await itensDaApuracao();
  if (!itens?.length) return null;
  const al = alvos(a, itens);
  const nomes = new Set(al.trechos.split(' ').filter(Boolean));
  if (a.split(' ').some((w) => w.length >= 3 && !CONHECIDAS.has(w) && !nomes.has(w))) return null; // sobrou palavra que eu não entendi: não chuto
  const ranking = /\bmais\b/.test(a) && (/\b(qual|quais|quem)\b/.test(a) || /\bque (condominio|predio|profissional|funcionario|vistoriador|colaborador)/.test(a));
  const contagem = /\bchamad/.test(a) && (/\bquant[oa]s?\b|\bnumero\b|\btotal\b/.test(a) || al.profissionais.length || al.condominio);
  if (!ranking && !contagem) return null;
  const id = periodoDe(a);
  if (id === 'antes') return '📊 Só há chamados contados a partir de 21/12/2026, quando a apuração começou.';
  const j = janela(id);
  return ranking ? textoRanking(itens, al, j, a) : textoContagem(itens, al, j);
}

// Comando !chamados: sem nome, o quadro completo do período; com nome de profissional ou condomínio, a contagem dele
export async function textoIndicadores(arg = '', opc = {}) {
  const a = norm(arg);
  const itens = opc.itens || await itensDaApuracao();
  if (!itens) return 'A apuração de pendências ainda não começou: sem ela não há chamados para contar.';
  const al = alvos(a, itens);
  const j = janela(/\b(geral|total|inicio)\b/.test(a) ? 'tudo' : periodoDe(a));
  if (al.profissionais.length || al.condominio) return textoContagem(itens, al, j);
  return texto(calcular(itens, j), j);
}

// Mesmos números para a conversa do gestor no grupo de sugestões ("quantos chamados abertos essa semana?", "quem mais resolveu?")
export async function blocoConversa() {
  const itens = await itensDaApuracao();
  if (!itens?.length) return '';
  const linha = (id, detalhe) => {
    const j = janela(id); const r = calcular(itens, j);
    return `  ${j.nome}: ${r.abertos} aberto(s), ${r.resolvidos} resolvido(s) no período` + (r.abertos ? `; dos abertos, ${r.dosAbertos.resolvidos} já resolvidos, ${r.dosAbertos.acao} precisando de ação, ${r.dosAbertos.andamento} em andamento` : '') +
      `\n    por profissional: ${r.porProfissional.map((p) => `${p.nome} ${p.abertos} aberto(s) e ${p.resolvidos} resolvido(s) no período`).join('; ') || '—'}` +
      (detalhe ? `\n    condomínios que mais abriram: ${lista(r.condosAbriram, 8)}\n    condomínios que mais resolveram: ${lista(r.condosResolveram, 8)}` : '');
  };
  const agora = calcular(itens, janela('tudo'));
  return 'CHAMADOS (apuração de pendências, desde 21/12/2026) — use ESTA seção para "quantos chamados foram abertos/resolvidos", "por profissional", "qual condomínio abriu/resolveu mais".\n' +
    '"Chamado" = pedido que exigia atuação da Alpha. "Resolvido no período" conta pela data da resolução. "Profissional" = responsável pela carteira. Diga o período com as datas abaixo.\n' +
    `${linha('hoje')}\n${linha('ontem')}\n${linha('semana', true)}\n${linha('passada', true)}\n${linha('mes')}\n${linha('tudo', true)}\n` +
    `  PENDENTES AGORA (ainda não resolvidos, de qualquer data): ${agora.pendentesAgora}, sendo ${agora.emAbertoAgora} precisando de ação e ${agora.andamentoAgora} em andamento.\n` +
    `    por profissional: ${agora.porProfissional.filter((p) => p.pendentes).map((p) => `${p.nome} ${p.pendentes} (${p.emAberto} precisando de ação)`).join('; ') || '—'}\n` +
    `    condomínios com mais pendências agora: ${lista(agora.condosPendentes, 8)}.\n` +
    '  "Chamados abertos para Fulano" = diga os abertos no período E os pendentes agora dele.\n';
}
