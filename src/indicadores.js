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
  const emAberto = reais.filter((i) => ACAO.includes(i.classe)); // agora, de qualquer data
  const nomes = [...new Set([...abertos, ...resolvidos, ...emAberto].map((i) => i.carteira || 'Sem responsável'))];
  const porProfissional = nomes.map((nome) => {
    const meu = (l) => l.filter((i) => (i.carteira || 'Sem responsável') === nome).length;
    return { nome, abertos: meu(abertos), resolvidos: meu(resolvidos), emAberto: meu(emAberto) };
  }).sort((a, b) => b.abertos - a.abertos || b.emAberto - a.emAberto || a.nome.localeCompare(b.nome));
  return {
    abertos: abertos.length, resolvidos: resolvidos.length, emAbertoAgora: emAberto.length,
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
    `Abertos: *${r.abertos}*${pct}\nResolvidos no período: *${r.resolvidos}*\nPrecisando de ação agora (de qualquer data): *${r.emAbertoAgora}*\n` +
    (r.abertos ? `\nDos ${r.abertos} abertos: ${r.dosAbertos.resolvidos} resolvidos · ${r.dosAbertos.acao} precisando de ação · ${r.dosAbertos.andamento} em andamento\n` : '') +
    (r.porProfissional.length ? `\n*Por profissional* (abertos · resolvidos · precisando de ação agora)\n${r.porProfissional.map((p) => `• ${p.nome}: ${p.abertos} · ${p.resolvidos} · ${p.emAberto}`).join('\n')}\n` : '') +
    `\n*Mais abriram:* ${lista(r.condosAbriram)}\n*Mais resolveram:* ${lista(r.condosResolveram)}\n*Mais pendentes agora:* ${lista(r.condosEmAberto)}\n` +
    '\n_Chamado = pedido que exigia atuação da Alpha. Profissional = responsável pela carteira. Outros períodos: !chamados hoje · ontem · semana passada · mês · tudo_';
}

async function itensDaApuracao() { const AP = await import('./apuracao.js'); const d = await AP.dados(); return d?.itens || null; }

export async function textoIndicadores(arg = '') {
  const a = String(arg || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const id = /hoje/.test(a) ? 'hoje' : /ontem/.test(a) ? 'ontem' : /passada|anterior/.test(a) ? 'passada' : /mes/.test(a) ? 'mes' : /tudo|geral|inicio|total/.test(a) ? 'tudo' : 'semana';
  const itens = await itensDaApuracao();
  if (!itens) return 'A apuração de pendências ainda não começou: sem ela não há chamados para contar.';
  const j = janela(id);
  return texto(calcular(itens, j), j);
}

// Mesmos números para a conversa do gestor no grupo de sugestões ("quantos chamados abertos essa semana?", "quem mais resolveu?")
export async function blocoConversa() {
  const itens = await itensDaApuracao();
  if (!itens?.length) return '';
  const linha = (id, detalhe) => {
    const j = janela(id); const r = calcular(itens, j);
    return `  ${j.nome}: ${r.abertos} aberto(s), ${r.resolvidos} resolvido(s) no período` + (r.abertos ? `; dos abertos, ${r.dosAbertos.resolvidos} já resolvidos, ${r.dosAbertos.acao} precisando de ação, ${r.dosAbertos.andamento} em andamento` : '') +
      (detalhe ? `\n    por profissional (abertos/resolvidos/precisando de ação agora): ${r.porProfissional.map((p) => `${p.nome} ${p.abertos}/${p.resolvidos}/${p.emAberto}`).join('; ') || '—'}` +
        `\n    condomínios que mais abriram: ${lista(r.condosAbriram, 8)}\n    condomínios que mais resolveram: ${lista(r.condosResolveram, 8)}` : '');
  };
  const agora = calcular(itens, janela('tudo'));
  return 'CHAMADOS (apuração de pendências, desde 21/12/2026) — use ESTA seção para "quantos chamados foram abertos/resolvidos", "por profissional", "qual condomínio abriu/resolveu mais".\n' +
    '"Chamado" = pedido que exigia atuação da Alpha. "Resolvido no período" conta pela data da resolução. "Profissional" = responsável pela carteira. Diga o período com as datas abaixo.\n' +
    `${linha('hoje')}\n${linha('ontem')}\n${linha('semana', true)}\n${linha('passada', true)}\n${linha('mes')}\n${linha('tudo', true)}\n` +
    `  Precisando de ação AGORA (de qualquer data): ${agora.emAbertoAgora}; condomínios com mais pendências agora: ${lista(agora.condosEmAberto, 8)}.\n`;
}
