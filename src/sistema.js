// CONSULTA AO SISTEMA (pedido do Luiz, 30/12/2026): a Ana não entra no Superlógica. Ela pergunta ao condo-bot, que já entra:
// contas pagas (o que explica um valor do boleto), convenção/regimento e atas de assembleia. SOMENTE LEITURA.
//  - Liga só quando a senha combinada está nas variáveis do Railway (CONDOBOT_CHAVE aqui, ANA_CHAVE no condo-bot).
//  - Nas sugestões: quando o morador pergunta de um valor/conta ou de uma regra, o resultado entra no material da resposta.
//    Resposta com dado do sistema NUNCA é enviada sozinha pela Ana: sempre vai como sugestão, com o que foi consultado no cartão.
//  - No grupo de sugestões: perguntas do gestor sobre contas, convenção ou atas de UM condomínio.
//  - Atas ficam fora do automático por padrão (o condo-bot lê ata por ata: leva minutos). !consulta atas ligar muda isso.
import { getSetting, setSetting } from './db.js';
import { normalize } from './groups.js';

const base = () => String(process.env.CONDOBOT_URL || 'https://condo-bot-production.up.railway.app').replace(/\/+$/, '');
const senha = () => String(process.env.CONDOBOT_CHAVE || '').trim();
export const TIPOS = ['contas', 'convencao', 'atas'];
export const NOME = { contas: 'contas pagas', convencao: 'convenção e regimento', atas: 'atas de assembleia' };
export const configurado = () => senha().length >= 20;
export const ligado = async () => configurado() && (await getSetting('consulta_sistema', 'sim')) !== 'nao';
export async function tiposAutomaticos() {
  return String(await getSetting('consulta_tipos', 'contas,convencao')).split(',').map((s) => s.trim()).filter((t) => TIPOS.includes(t));
}

// ---------- a mensagem pede uma consulta? de que tipo? (sem IA: não custa nada decidir) ----------
const PERGUNTA = /\?|\b(por ?qu[eê]|porque|qual|quais|quanto|quando|como|onde|pode|posso|podem|poderia[m]?|gostaria de (saber|entender)|esclarec\w*|explic\w*|inform\w*|d[uú]vida|n[aã]o entendi|absurdo)\b/i;
const CONTAS_FORTE = /\b(boleto|despesas?|presta[cç][aã]o de contas|balancete|demonstrativo|pagament\w*|saltou|subiu|dobrou|aument\w*|mais car[oa]|reajust\w*)\b/i;
const CONTAS = /\b(taxa (de |do )?condom[ií]nio|taxa extra|cota|rateio|fundo de reserva|honor[aá]rios?|valor (do|da|de|cobrado|pago)|cobran[çc]a|cobrad[oa]s?|est[aã]o cobrando|gast\w+|custo|conta de (luz|energia|[aá]gua|g[aá]s))\b/i;
const ATAS = /\b(assembl[eé]ia|atas?|aprovad[oa]s?|deliberad[oa]s?|votad[oa]s?|vota[cç][aã]o)\b/i;
// convenção: ou cita o documento/penalidade, ou pergunta o que é permitido sobre um tema ("pode ter cachorro?", "qual o horário de obra?").
// "Podem olhar o portão da garagem?" é pedido de serviço, não pergunta de regra: esses pedidos saem antes da conferência.
const PEDIDO = /\b(pode[m]?|poderia[m]?|consegue[m]?)\s+(por (favor|gentileza)\s+)?(olhar|ver|verificar|checar|conferir|arrumar|consertar|resolver|mandar|enviar|vir|passar|ajudar|informar|esclarecer|explicar|providenciar|trocar|limpar)\b/gi;
const DOCUMENTO = /\b(conven[cç][aã]o|regimento|regulamento|multa|advert[eê]ncia|qu[oó]rum|procura[cç][aã]o)\b/i;
const REGRA = /\b(normas?|regras?|permitid[oa]s?|proibid[oa]s?|pode|posso|podem|podemos|hor[aá]rios?|limite|[eé] obrigat[oó]rio)\b/i;
const TEMA = /\b(anima(l|is)|cachorros?|gatos?|pets?|obras?|reformas?|mudan[çc]as?|barulho|sil[eê]ncio|vagas?|garagem|sal[aã]o|churrasqueira|inquilin[oa]s?|loca[cç][aã]o|alugar|airbnb|visitantes?|bicicletas?|piscina|academia|festas?|lixo|varanda|fachada)\b/i;
const ehConvencao = (t) => { const s = t.replace(PEDIDO, ' '); return DOCUMENTO.test(s) || (REGRA.test(s) && TEMA.test(s)); };
export function tipoDaPergunta(texto) {
  const t = String(texto || '');
  if (t.replace(/\s+/g, ' ').trim().length < 25 || !PERGUNTA.test(t)) return null;
  if (CONTAS_FORTE.test(t)) return 'contas';   // "o boleto veio mais caro", "a despesa X subiu"
  if (ATAS.test(t)) return 'atas';              // "foi aprovado em assembleia?"
  if (ehConvencao(t)) return 'convencao';       // "qual o valor da multa por barulho?" é regra, não conta paga
  if (CONTAS.test(t)) return 'contas';
  return null;
}

// ---------- contagem do dia e limite (para o custo não fugir) ----------
const dia = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
export async function usoDoDia(d = dia()) { try { return JSON.parse(await getSetting(`consultas_${d}`, '{}')) || {}; } catch { return {}; } }
async function contar(campo) { const d = dia(); const u = await usoDoDia(d); u[campo] = (u[campo] || 0) + 1; await setSetting(`consultas_${d}`, JSON.stringify(u)).catch(() => {}); }
export const limiteDiario = async () => { const n = Number(await getSetting('consulta_limite', '60')); return Number.isFinite(n) && n >= 0 ? n : 60; };
async function limiteAtingido() { const u = await usoDoDia(); return TIPOS.reduce((s, t) => s + (u[`auto_${t}`] || 0), 0) >= (await limiteDiario()); }

// o nome que voltou do Superlógica é mesmo o deste condomínio? (protege contra casar com um nome parecido)
const SOLTAS = new Set(['condominio', 'edificio', 'residencial', 'do', 'da', 'de', 'dos', 'das', 'ed', 'res', 'cond']);
const sig = (s) => normalize(s || '').split(' ').filter((w) => w.length >= 3 && !SOLTAS.has(w));
export function nomesBatem(daAna, doSistema) {
  const a = sig(daAna), b = new Set(sig(doSistema));
  if (!a.length || !b.size) return false;
  const iguais = a.filter((w) => b.has(w)).length;
  return iguais === a.length || iguais >= 2;
}

// ---------- a chamada ----------
const ESPERA = { contas: 45000, convencao: 100000, atas: 300000 };
const guardadas = new Map(); // mesma pergunta do mesmo condomínio (1ª e 2ª leitura, reanálise): não consulta de novo
export async function consultar({ tipo, condominio, pergunta, origem = 'auto' }) {
  if (!configurado()) return { ok: false, erro: 'a consulta ao sistema não está configurada (falta a senha CONDOBOT_CHAVE no Railway)' };
  if (!TIPOS.includes(tipo)) return { ok: false, erro: 'tipo de consulta desconhecido' };
  const k = `${tipo}|${normalize(condominio)}|${normalize(pergunta).slice(0, 200)}`;
  const g = guardadas.get(k);
  if (g && Date.now() - g.ts < 6 * 3600000) return g.r;
  let r;
  try {
    const res = await fetch(`${base()}/painel/integracao/ana`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-chave-ana': senha() },
      body: JSON.stringify({ tipo, condominio, pergunta: String(pergunta).slice(0, 1500) }), signal: AbortSignal.timeout(ESPERA[tipo]),
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) r = { ok: false, erro: 'o condo-bot recusou a senha (CONDOBOT_CHAVE aqui e ANA_CHAVE lá precisam ser iguais)' };
    else if (res.status === 503) r = { ok: false, erro: 'o condo-bot ainda não tem a senha ANA_CHAVE, ou a versão com a consulta ainda não foi publicada lá' };
    else if (res.status === 404) r = { ok: false, erro: 'o condo-bot ainda não tem a consulta (a versão nova não foi publicada lá)' };
    else if (!res.ok) r = { ok: false, erro: String(j.erro || `o condo-bot respondeu erro ${res.status}`).slice(0, 220) };
    else if (j.ok === false) r = { ok: false, erro: String(j.erro || 'condomínio não encontrado no Superlógica').slice(0, 220), motivo: j.motivo };
    else if (!nomesBatem(condominio, j.condominio?.nome)) r = { ok: false, erro: `o Superlógica devolveu outro condomínio ("${j.condominio?.nome || '?'}") para "${condominio}": não usei`, motivo: 'condominio' };
    else r = { ok: true, tipo, condominio: j.condominio?.nome || condominio, texto: String(j.texto || '').slice(0, 7500), vazio: !!j.vazio, contas: Array.isArray(j.contas) ? j.contas.map((c) => ({ conta: c.conta, achados: c.achados || [], porMes: Array.isArray(c.porMes) ? c.porMes : [] })) : [], periodo: j.periodo || null, pagina: j.pagina || null, fontes: j.fontes || [] };
  } catch (e) {
    r = { ok: false, erro: /abort|timeout/i.test(`${e.name} ${e.message}`) ? `o condo-bot não respondeu a tempo (${Math.round(ESPERA[tipo] / 1000)}s)` : `não consegui falar com o condo-bot (${String(e.message).slice(0, 80)})` };
  }
  await contar(r.ok ? `${origem}_${tipo}` : 'falhas');
  if (r.ok) { guardadas.set(k, { ts: Date.now(), r }); if (guardadas.size > 60) guardadas.delete(guardadas.keys().next().value); }
  return r;
}

const COMO_USAR = `COMO USAR ESTA CONSULTA: são FATOS deste condomínio, lidos agora no sistema. Responda a dúvida com eles, em linguagem simples, citando meses,
datas e valores exatamente como estão acima (ex.: "em setembro não houve pagamento; em outubro foi paga a de setembro; em novembro foram pagas as de
outubro e novembro, por isso aparecem R$ 1.200,00"). NÃO invente o motivo do que aconteceu (por que um mês ficou sem pagamento, por que o valor mudou):
se o motivo não estiver nos fatos, diga só o que aconteceu. Não acrescente valor, data ou artigo que não esteja acima. Se os fatos não respondem à
pergunta, diga o que falta e use o compromisso de RESPOSTA. Com estes fatos na mão, NÃO escreva "vou verificar".
RESPOSTA OBJETIVA (pedido do Luiz): depois da saudação, no máximo 3 frases curtas — a conclusão primeiro ("o valor mensal não mudou"), depois o fato que
a explica (só os meses e valores que respondem à dúvida). Não liste lançamentos, não conte o ano inteiro, não acrescente o que não foi perguntado.
Em "envio_direto", "pode" é sempre false: resposta com dado do sistema passa por revisão antes de ir ao grupo.`;
export const blocoDe = (r) => `\nCONSULTA AO SISTEMA DA ALPHA (${NOME[r.tipo]}; condomínio no Superlógica: ${r.condominio}):\n${r.texto}\n\n${COMO_USAR}`;

export const blocoConversa = (r) => `CONSULTA AO SISTEMA DA ALPHA (${NOME[r.tipo]}; condomínio no Superlógica: ${r.condominio}) — fatos lidos agora:\n${r.texto}\n` +
  '(Responda a pergunta a partir destes fatos, de forma OBJETIVA: no máximo 4 linhas, a conclusão primeiro e depois o fato que a explica, só com os meses e valores que respondem à pergunta. Não liste lançamentos nem conte o ano inteiro; detalhe só se o Luiz pedir. Não invente o motivo do que aconteceu.)';

// Resumo curto de uma conta (pedido do Luiz: objetivo, sem informação demais): só os últimos 6 meses
const reais = (v) => `R$ ${(Number(v) || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d),)/g, '.')}`;
export function resumoConta(x) {
  const pm = x.porMes || [];
  const i0 = pm.findIndex((m) => m.qtd > 0);
  if (i0 < 0) return `conta *${x.conta}*: sem pagamento no período`;
  const rec = pm.slice(Math.max(i0, pm.length - 6));
  const sem = rec.filter((m, i) => m.qtd === 0 && i < rec.length - 1).map((m) => m.mes); // o mês corrente ainda pode ser pago
  const mais = rec.filter((m) => m.qtd >= 2).map((m) => `${m.mes} (${m.qtd}, somando ${reais(m.pago)})`);
  const partes = [];
  if (sem.length) partes.push(`sem pagamento em ${sem.join(' e ')}`);
  if (mais.length) partes.push(`mais de um pagamento em ${mais.join(' e ')}`);
  return `conta *${x.conta}*: ${partes.length ? partes.join('; ') : 'um pagamento por mês nos últimos 6 meses'}`;
}

// linha do cartão de sugestão: o que foi consultado, em uma linha, para quem revisa conferir
export function linhaCartao(c) {
  if (!c) return '';
  if (!c.ok) return `\n\n📚 _Tentei consultar o sistema (${NOME[c.tipo] || c.tipo}) e não consegui: ${c.erro}. A sugestão saiu sem esses dados._`;
  const det = c.tipo === 'contas'
    ? (c.contas.length ? c.contas.map(resumoConta).join(' · ') : 'não identifiquei a conta citada; usei a lista geral de contas')
    : c.tipo === 'convencao' ? `convenção/regimento${c.pagina ? `, página ${c.pagina}` : ''}` : `atas${c.fontes.length ? `: ${c.fontes.slice(0, 2).join('; ')}` : ''}`;
  return `\n\n📚 *Consultei o Superlógica* — ${det}. _Confira antes de enviar._`;
}

// Resposta objetiva para o gestor (!consulta): 2 ou 3 frases; o texto completo só com "| detalhe"
const INSTR_OBJETIVA = `Você responde ao gestor de uma administradora de condomínios, no WhatsApp, a partir de fatos lidos agora no sistema financeiro.
Responda a PERGUNTA em no máximo 3 frases curtas: a conclusão primeiro, depois o fato que a explica, só com os meses e valores que respondem à pergunta.
Não liste lançamentos, não conte o ano inteiro, não repita a pergunta, não dê recomendação. Não invente o motivo do que aconteceu: diga só o que os
lançamentos mostram. Se os fatos não respondem à pergunta, diga em uma frase o que falta. Negrito do WhatsApp é com um asterisco de cada lado.`;
export async function respostaObjetiva(r, pergunta) {
  if (r.tipo !== 'contas' || r.vazio) return String(r.texto || '').split('\n').slice(1).join('\n').trim() || r.texto; // convenção e atas já vêm curtas do condo-bot
  try {
    const { gerarTexto } = await import('./gemini.js');
    const t = await gerarTexto(INSTR_OBJETIVA, `PERGUNTA: ${pergunta}\n\nFATOS:\n${r.texto}`, { maxTokens: 2048, tarefa: 'Consulta ao sistema (resposta objetiva)' });
    const limpo = String(t || '').replace(/\*{2,}/g, '*').trim();
    if (limpo.length > 15) return limpo;
  } catch (e) { console.error('[sistema] resposta objetiva', e.message); }
  return r.contas.length ? r.contas.map(resumoConta).join('\n') : r.texto; // IA fora do ar: o resumo de uma linha
}

// ---------- sugestões: a mensagem do morador pede consulta? ----------
export async function paraSugestao(chat, novas) {
  try {
    if (!(await ligado()) || !chat?.condo_key || !['moradores', 'sindico', 'conselho', 'privado'].includes(chat.kind)) return null;
    const texto = (novas || []).filter((m) => !m.from_me).map((m) => m.text).join('\n');
    const tipo = tipoDaPergunta(texto);
    if (!tipo || !(await tiposAutomaticos()).includes(tipo)) return null;
    if (await limiteAtingido()) return { ok: false, tipo, erro: `o limite de ${await limiteDiario()} consultas automáticas por dia foi atingido (!consulta limite N muda)` };
    const r = await consultar({ tipo, condominio: chat.condo_name || chat.condo_key, pergunta: texto });
    return { ...r, tipo };
  } catch (e) { console.error('[sistema]', e.message); return null; }
}

// ---------- grupo de sugestões: pergunta do gestor sobre UM condomínio ----------
export async function paraConversa(texto, condo) {
  try {
    if (!(await ligado()) || !condo?.condo_name) return null;
    const tipo = tipoDaPergunta(texto);
    if (!tipo) return null;
    const r = await consultar({ tipo, condominio: condo.condo_name, pergunta: texto, origem: 'pedido' });
    return { ...r, tipo };
  } catch (e) { console.error('[sistema]', e.message); return null; }
}

export async function textoStatus() {
  const u = await usoDoDia();
  const auto = await tiposAutomaticos();
  const linha = (p) => TIPOS.map((t) => `${NOME[t]} ${u[`${p}_${t}`] || 0}`).join(' · ');
  if (!configurado()) return '📚 *Consulta ao sistema (contas, convenção e atas):* ainda *não configurada*.\nFalta a senha combinada: variável *CONDOBOT_CHAVE* neste serviço e *ANA_CHAVE* no condo-bot, com o mesmo valor (30 caracteres ou mais).';
  return `📚 *Consulta ao sistema:* ${(await ligado()) ? 'ligada' : 'desligada'}\n` +
    `Nas sugestões, automática para: ${auto.length ? auto.map((t) => NOME[t]).join(', ') : 'nada'}${auto.includes('atas') ? '' : ' (atas só quando você pergunta aqui: leva minutos)'}\n` +
    `Hoje — automáticas: ${linha('auto')} · a pedido: ${linha('pedido')} · falhas: ${u.falhas || 0}\n` +
    `Limite de consultas automáticas por dia: ${await limiteDiario()}\n\n` +
    '*!consulta contas Nome | pergunta* (ou convencao, atas) — resposta objetiva; com *| detalhe* no fim, mostra os lançamentos\n' +
    '*!consulta desligar* · *!consulta limite 40* · *!consulta atas ligar* (atas também nas sugestões)';
}
