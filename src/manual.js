// ESTUDO GERAL DAS CONVERSAS (pedido do Luiz em 12/12/2026): a IA lê TUDO o que está guardado de cada condomínio
// (moradores, síndico, conselho e equipe da Alpha) e tira disso duas coisas que passam a entrar em toda análise:
//   1) PERFIL do condomínio: o que existe lá, quem faz o quê, problemas que se repetem, como a Alpha costuma resolver ali,
//      cuidados e o que está em aberto;
//   2) MANUAL DE ATENDIMENTO DA ALPHA: por tipo de demanda (portão, elevador, água, vazamento, boleto…), como a equipe
//      resolve de verdade, que perguntas funcionam, o que gera reclamação e o tom das melhores respostas.
// Também devolve ao Luiz as falhas de atendimento e as informações que faltam cadastrar.
// Roda uma vez depois do deploy (histórico inteiro), toda madrugada (só as mensagens novas) e com !estudar.
import { pool, getSetting, setSetting, listCondos } from './db.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';
import { daAlpha } from './demandas.js';
import { sendToSuggestionGroup } from './util.js';

const q = (sql, p) => pool.query(sql, p);
const curto = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const lista = (x, max = 12, n = 260) => (Array.isArray(x) ? x : []).map((i) => curto(typeof i === 'string' ? i : JSON.stringify(i), n)).filter(Boolean).slice(0, max);

export const TIPOS = {
  portao: /(port[aã]o|garagem|controle remoto|motor do port|cancela)/i,
  acesso: /(tag|biometria|digital|interfone|fechadura|chave|senha|c[aâ]mera|cftv|port(aria|eiro))/i,
  elevador: /elevador/i,
  agua: /(sem [aá]gua|falta d?e? ?[aá]gua|caixa d.?[aá]gua|bomba|copasa|hidr[oô]metro|press[aã]o da [aá]gua)/i,
  vazamento: /(vazamento|vazando|infiltra|umidade|goteira|mofo|entup|esgoto|caixa de gordura)/i,
  energia: /(sem luz|sem energia|falta de (luz|energia)|disjuntor|cemig|l[aâ]mpada|ilumina|curto)/i,
  gas: /(g[aá]s\b|medidor de g[aá]s)/i,
  limpeza: /(limpeza|lixo|lixeira|sujeira|faxina|zelador|jardin|dedetiza|barata|rato|pombo)/i,
  barulho: /(barulho|ru[ií]do|som alto|festa|sil[eê]ncio|obra|reforma|furadeira|mudan[cç]a)/i,
  convivencia: /(vaga|estacion|cachorro|animal|\bpet\b|fezes|fuma|cigarro|vizinh|regimento|multa|advert[eê]ncia)/i,
  financeiro: /(boleto|2.? via|segunda via|taxa|rateio|cobran[cç]a|pagamento|venc|fundo de reserva|presta[cç][aã]o de contas|balancete|inadimpl)/i,
  assembleia: /(assembleia|edital|convoca|vota[cç][aã]o|ata\b|procura[cç][aã]o|elei[cç][aã]o|s[ií]ndico)/i,
  reserva: /(reserv|sal[aã]o de festa|churrasq|piscina|academia|playground|quadra|espa[cç]o gourmet)/i,
  entregas: /(encomenda|entrega|correio|correspond[eê]ncia|pacote)/i,
};
export function tiposDoTexto(t) {
  return Object.entries(TIPOS).filter(([, re]) => re.test(String(t || ''))).map(([k]) => k);
}

export async function initManual() {
  await q(`
    CREATE TABLE IF NOT EXISTS perfis (
      condo_key     TEXT PRIMARY KEY,
      texto         TEXT NOT NULL,
      msgs          INT DEFAULT 0,
      ultima_msg    TIMESTAMPTZ,
      atualizado_em TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS casos (
      id        SERIAL PRIMARY KEY,
      condo_key TEXT NOT NULL,
      tipo      TEXT,
      pedido    TEXT,
      feito     TEXT,
      resposta  TEXT,
      resultado TEXT,
      licao     TEXT,
      criado_em TIMESTAMPTZ DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_casos_tipo ON casos (tipo);
    CREATE TABLE IF NOT EXISTS achados (
      id        SERIAL PRIMARY KEY,
      condo_key TEXT NOT NULL,
      classe    TEXT NOT NULL,   -- falha | lacuna
      texto     TEXT NOT NULL,
      criado_em TIMESTAMPTZ DEFAULT now()
    );
    ALTER TABLE perfis ADD COLUMN IF NOT EXISTS dados JSONB;
  `);
}

// ---------- 1) leitura completa de um condomínio ----------
const INSTR_CONDO = `Você é o gerente de atendimento mais experiente de uma administradora de condomínios (Alpha Administradora, Belo Horizonte).
Você vai ler TODAS as conversas guardadas de UM condomínio: grupo de moradores, grupo interno com o síndico, conselho e o que a
EQUIPE ALPHA escreveu. Leia como quem quer assumir esse condomínio amanhã e atender melhor do que a equipe atende hoje.

Extraia SOMENTE o que está nas conversas. Não invente. Seja ESPECÍFICO: nada de frase que serviria para qualquer prédio
("moradores reclamam de manutenção" é inútil; "o portão da garagem do bloco B trava quando chove; a Alpha chamou a empresa em 03/12
e o problema voltou em 09/12" é útil). Cite datas (dd/mm) quando houver.

NÃO registre: inadimplência ou débitos de unidade, dados pessoais (telefone, CPF, saúde, vida particular), brigas pessoais.
Pessoas só pelo PAPEL (síndico, subsíndico, zelador, porteiro, conselheiro) e primeiro nome; fornecedores pelo serviço e empresa.

Responda SOMENTE JSON:
{
 "perfil": {
   "estrutura": ["o que o prédio tem e como funciona: blocos, elevadores, portões, portaria (24h? remota?), áreas comuns, bombas, gás, medição individual…"],
   "pessoas_e_fornecedores": ["papel + primeiro nome; empresa + serviço; quem decide o quê"],
   "problemas_recorrentes": ["problema que aparece mais de uma vez, com datas e o que já foi tentado"],
   "como_a_alpha_resolve_aqui": ["o caminho real que funciona NESTE condomínio: quem aciona quem, o que o síndico exige aprovar, prazos que costumam valer"],
   "regras_e_combinados": ["regra, horário, procedimento ou decisão citada nas conversas"],
   "cuidados": ["assunto sensível, morador/tema que costuma gerar atrito (sem dado pessoal), promessa antiga não cumprida, tom que funciona"],
   "em_aberto": ["assunto ainda sem solução na última mensagem lida, com a data do último movimento"]
 },
 "casos": [
   {"tipo": "portao|acesso|elevador|agua|vazamento|energia|gas|limpeza|barulho|convivencia|financeiro|assembleia|reserva|entregas|outro",
    "pedido": "o que foi pedido/relatado, em uma frase",
    "feito": "o que a Alpha perguntou e fez, na ordem, e quem (primeiro nome)",
    "resposta": "a melhor resposta REAL da equipe nesse caso, copiada (até 400 caracteres); vazio se a equipe não respondeu",
    "resultado": "resolvido|em_andamento|sem_resposta|reclamacao",
    "licao": "o que fez dar certo, ou o que faltou para resolver na primeira resposta"}
 ],
 "falhas": ["falha de atendimento da Alpha com data: demora, resposta genérica, promessa sem retorno, pergunta repetida, morador que cobrou de novo"],
 "lacunas": ["informação que moradores perguntaram e a Alpha não tinha pronta (e que, cadastrada, resolveria na hora)"]
}
Até 15 casos, os mais instrutivos. Listas vazias quando não houver nada — não preencha por preencher.`;

function linhaMsg(m) {
  const t = new Date(new Date(m.ts).getTime() - 3 * 3600 * 1000);
  const d2 = (n) => String(n).padStart(2, '0');
  const quem = daAlpha(m) ? `EQUIPE ALPHA (${(m.author_name || 'Alpha').split(' ')[0]})` : (m.author_name || 'Morador').split(' ')[0];
  return `[${d2(t.getUTCDate())}/${d2(t.getUTCMonth() + 1)} ${d2(t.getUTCHours())}:${d2(t.getUTCMinutes())}] (${m.chat_kind}) ${quem}: ${curto(m.text, 500)}`;
}

function textoPerfil(p = {}) {
  const sec = [
    ['Estrutura', p.estrutura], ['Pessoas e fornecedores', p.pessoas_e_fornecedores], ['Problemas que se repetem', p.problemas_recorrentes],
    ['Como a Alpha resolve aqui', p.como_a_alpha_resolve_aqui], ['Regras e combinados', p.regras_e_combinados],
    ['Cuidados', p.cuidados], ['Em aberto', p.em_aberto],
  ];
  return sec.map(([t, v]) => [t, lista(v)]).filter(([, v]) => v.length).map(([t, v]) => `${t}:\n${v.map((x) => `- ${x}`).join('\n')}`).join('\n');
}

const vazio = () => ({ estrutura: [], pessoas_e_fornecedores: [], problemas_recorrentes: [], como_a_alpha_resolve_aqui: [], regras_e_combinados: [], cuidados: [], em_aberto: [] });
const CAMPOS = Object.keys(vazio());
const POR_PARTE = 150000; // caracteres de conversa por leitura

// LEITURA CONTÍNUA: na primeira vez lê TODO o histórico guardado, em partes, da mais antiga para a mais nova; depois só o que
// chegou desde a última leitura. Cada parte recebe o perfil atual e devolve o perfil atualizado, então nada deixa de ser lido
// e o perfil acumula o histórico inteiro do condomínio (mesmo depois de anos).
export async function estudarCondo(c, { forcar = false, minNovas = 20 } = {}) {
  let ant = (await q(`SELECT * FROM perfis WHERE condo_key = $1`, [c.condo_key])).rows[0];
  if (forcar) {
    ant = null;
    await q(`DELETE FROM casos WHERE condo_key = $1`, [c.condo_key]);
    await q(`DELETE FROM achados WHERE condo_key = $1`, [c.condo_key]);
  }
  let desde = ant?.ultima_msg || new Date(0);
  const total = (await q(
    `SELECT COUNT(*)::int n FROM messages m JOIN chats ch ON ch.jid = m.chat_jid
     WHERE ch.condo_key = $1 AND ch.kind IN ('moradores','sindico','conselho') AND m.ts > $2 AND LENGTH(m.text) > 3 AND m.text NOT LIKE '!%'`, [c.condo_key, desde])).rows[0].n;
  // sem perfil: precisa de um mínimo de conversa; com perfil: espera juntar algumas mensagens novas (ou 7 dias)
  const velho = ant && Date.now() - new Date(ant.atualizado_em).getTime() > 7 * 86400000;
  if (!ant && total < 15) return { pulado: 'poucas mensagens' };
  if (ant && (total < minNovas && !(velho && total >= 3))) return { pulado: 'sem conversa nova' };

  let perfil = { ...vazio(), ...(ant?.dados || {}) };
  const tot = { msgs: 0, casos: 0, falhas: 0, lacunas: 0, partes: 0 };
  for (let parte = 0; parte < 40; parte++) {
    const msgs = (await q(
      `SELECT m.ts, m.text, m.author_name, m.from_me, ch.kind AS chat_kind FROM messages m JOIN chats ch ON ch.jid = m.chat_jid
       WHERE ch.condo_key = $1 AND ch.kind IN ('moradores','sindico','conselho') AND m.ts > $2 AND LENGTH(m.text) > 3 AND m.text NOT LIKE '!%'
       ORDER BY m.ts LIMIT 3000`, [c.condo_key, desde])).rows;
    if (!msgs.length) break;
    const linhas = []; let tam = 0, ultima = null;
    for (const m of msgs) { const l = linhaMsg(m); if (linhas.length && tam + l.length > POR_PARTE) break; linhas.push(l); tam += l.length; ultima = m.ts; }
    const temPerfil = CAMPOS.some((k) => perfil[k]?.length);
    const r = await gerarJSON(INSTR_CONDO,
      `CONDOMÍNIO: ${c.condo_name}\n\n` +
      (temPerfil ? `PERFIL ATUAL (feito com as conversas ANTERIORES; devolva em "perfil" o perfil COMPLETO atualizado: mantenha o que continua valendo, ` +
        `corrija o que mudou, tire de "em_aberto" o que foi resolvido, junte itens repetidos; até 12 itens por lista, os mais úteis):\n${JSON.stringify(perfil)}\n\n` : '') +
      `CONVERSAS ${temPerfil ? 'NOVAS ' : ''}(${linhas.length} mensagens, da mais antiga para a mais nova):\n${linhas.join('\n')}`,
      { tarefa: 'Estudo geral das conversas', pensar: true });
    if (!r || typeof r !== 'object') return { erro: 'sem resposta' };
    if (r.perfil && typeof r.perfil === 'object') { const n = vazio(); for (const k of CAMPOS) n[k] = lista(r.perfil[k]); perfil = n; }
    tot.msgs += linhas.length; tot.partes++;
    desde = ultima;
    await q(`INSERT INTO perfis (condo_key, texto, dados, msgs, ultima_msg, atualizado_em) VALUES ($1,$2,$3,$4,$5,now())
             ON CONFLICT (condo_key) DO UPDATE SET texto = EXCLUDED.texto, dados = EXCLUDED.dados, msgs = ${forcar && parte === 0 ? '' : 'perfis.msgs + '}EXCLUDED.msgs,
               ultima_msg = EXCLUDED.ultima_msg, atualizado_em = now()`,
      [c.condo_key, textoPerfil(perfil), JSON.stringify(perfil), linhas.length, ultima]);
    const casos = (Array.isArray(r.casos) ? r.casos : []).filter((x) => x && x.pedido).slice(0, 15);
    for (const x of casos) {
      await q(`INSERT INTO casos (condo_key, tipo, pedido, feito, resposta, resultado, licao) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [c.condo_key, normalize(x.tipo || 'outro').replace(/[^a-z]/g, '') || 'outro', curto(x.pedido, 300), curto(x.feito, 500), String(x.resposta || '').slice(0, 600), normalize(x.resultado || '').replace(/[^a-z]/g, ''), curto(x.licao, 300)]);
    }
    const falhas = lista(r.falhas, 8), lacunas = lista(r.lacunas, 8);
    for (const f of falhas) await q(`INSERT INTO achados (condo_key, classe, texto) VALUES ($1,'falha',$2)`, [c.condo_key, f]);
    for (const f of lacunas) await q(`INSERT INTO achados (condo_key, classe, texto) VALUES ($1,'lacuna',$2)`, [c.condo_key, f]);
    tot.casos += casos.length; tot.falhas += falhas.length; tot.lacunas += lacunas.length;
    if (linhas.length === msgs.length && msgs.length < 3000) break; // leu até o fim
  }
  // guarda os mais recentes: 80 casos e 60 achados por condomínio
  await q(`DELETE FROM casos WHERE condo_key = $1 AND id NOT IN (SELECT id FROM casos WHERE condo_key = $1 ORDER BY id DESC LIMIT 80)`, [c.condo_key]);
  await q(`DELETE FROM achados WHERE condo_key = $1 AND id NOT IN (SELECT id FROM achados WHERE condo_key = $1 ORDER BY id DESC LIMIT 60)`, [c.condo_key]);
  return tot;
}

// ---------- 2) manual da Alpha (junta os casos de todos os condomínios) ----------
const INSTR_MANUAL = `Você é o gerente de atendimento da Alpha Administradora (condomínios, Belo Horizonte). Recebe CASOS REAIS tirados das conversas de
todos os condomínios (o que foi pedido, o que a equipe fez, a melhor resposta real, o resultado e a lição), as FALHAS de atendimento
e exemplos do TOM de um funcionário apontado pelo dono como referência de educação.
Escreva o MANUAL DE ATENDIMENTO que uma IA vai seguir para responder melhor que a equipe. Ele precisa ser CONCRETO e tirado dos casos:
proibido conselho genérico ("seja cordial", "verifique a situação"). Cada linha deve mudar o que se escreve na resposta.

Para cada TIPO de demanda que tenha casos:
- "diagnostico": as 2 a 4 perguntas que, nos casos reais, separaram problema da unidade × do condomínio ou apontaram a causa;
- "resolve_na_hora": orientações que resolveram sem visita (o que pedir para o morador fazer), quando existirem nos casos;
- "caminho": o que a Alpha faz de fato depois (quem aciona, o que depende do síndico, o que costuma demorar);
- "dizer": como a melhor resposta real foi construída (o que ela informa e em que ordem), em 1 ou 2 frases;
- "evitar": o que nos casos gerou cobrança de novo ou reclamação.
"tom": 5 a 8 linhas descrevendo o jeito de escrever do funcionário de referência (como cumprimenta, como reconhece o problema,
como dá prazo, como fecha), com expressões reais dele entre aspas. Só o que aparece nos exemplos.
"erros_gerais": os 5 a 8 erros de atendimento mais repetidos nas FALHAS, do mais grave ao menos grave, cada um com a correção.

Responda SOMENTE JSON:
{"tipos": {"portao": {"diagnostico": ["..."], "resolve_na_hora": ["..."], "caminho": ["..."], "dizer": "...", "evitar": ["..."]}},
 "tom": ["..."], "erros_gerais": ["..."]}`;

export async function montarManual() {
  const casos = (await q(`SELECT * FROM casos ORDER BY (resultado = 'resolvido') DESC, id DESC`)).rows;
  if (casos.length < 5) return null;
  const porTipo = new Map();
  for (const c of casos) { const l = porTipo.get(c.tipo) || []; if (l.length < 40) l.push(c); porTipo.set(c.tipo, l); }
  const blocos = [...porTipo.entries()].map(([t, l]) => `### ${t} (${l.length} casos)\n` + l.map((c) =>
    `- PEDIDO: ${c.pedido} | FEITO: ${curto(c.feito, 260)} | RESPOSTA REAL: ${curto(c.resposta, 300) || '(sem resposta)'} | RESULTADO: ${c.resultado} | LIÇÃO: ${c.licao}`).join('\n'));
  const falhas = (await q(`SELECT texto FROM achados WHERE classe = 'falha' ORDER BY id DESC LIMIT 150`)).rows.map((x) => `- ${x.texto}`);
  const ref = await getSetting('tom_referencia', 'Leandro');
  const tom = (await q(
    `SELECT m.text FROM messages m JOIN chats ch ON ch.jid = m.chat_jid
     WHERE ch.kind = 'moradores' AND m.author_name ILIKE $1 AND LENGTH(m.text) BETWEEN 80 AND 900 AND m.text NOT LIKE '[%'
     ORDER BY m.ts DESC LIMIT 40`, [`${ref}%`])).rows.map((x) => `• ${curto(x.text, 600)}`);
  const r = await gerarJSON(INSTR_MANUAL,
    `CASOS REAIS POR TIPO:\n${blocos.join('\n\n')}\n\nFALHAS DE ATENDIMENTO:\n${falhas.join('\n') || '(nenhuma)'}\n\n` +
    `MENSAGENS DO FUNCIONÁRIO DE REFERÊNCIA (${ref}):\n${tom.join('\n') || '(nenhuma mensagem guardada)'}`,
    { tarefa: 'Estudo geral das conversas', pensar: true });
  if (!r?.tipos) return null;
  const m = { tipos: {}, tom: lista(r.tom, 8, 300), erros_gerais: lista(r.erros_gerais, 8, 300), referencia: ref, feito_em: new Date().toISOString(), casos: casos.length };
  for (const [t, v] of Object.entries(r.tipos)) {
    m.tipos[normalize(t).replace(/[^a-z]/g, '')] = {
      diagnostico: lista(v?.diagnostico, 4), resolve_na_hora: lista(v?.resolve_na_hora, 5), caminho: lista(v?.caminho, 5),
      dizer: curto(v?.dizer, 400), evitar: lista(v?.evitar, 5),
    };
  }
  await setSetting('manual_atendimento', JSON.stringify(m));
  return m;
}

export async function getManual() {
  try { return JSON.parse(await getSetting('manual_atendimento', 'null')); } catch { return null; }
}

function textoTipo(nome, v) {
  const l = [`[${nome}]`];
  if (v.diagnostico?.length) l.push(`Perguntas que apontam a causa: ${v.diagnostico.join(' | ')}`);
  if (v.resolve_na_hora?.length) l.push(`Resolve na hora: ${v.resolve_na_hora.join(' | ')}`);
  if (v.caminho?.length) l.push(`Caminho na Alpha: ${v.caminho.join(' | ')}`);
  if (v.dizer) l.push(`Como a melhor resposta é construída: ${v.dizer}`);
  if (v.evitar?.length) l.push(`Evitar: ${v.evitar.join(' | ')}`);
  return l.join('\n');
}

// O que entra na análise de uma mensagem: perfil do condomínio + a parte do manual do(s) tipo(s) da mensagem + tom + erros gerais
export async function contextoEstudo(condoKey, texto) {
  const out = { perfil: '', manual: '' };
  try {
    if ((await getSetting('estudo_geral', 'sim')) === 'nao') return out;
    if (condoKey) out.perfil = (await q(`SELECT texto FROM perfis WHERE condo_key = $1`, [condoKey])).rows[0]?.texto || '';
    const m = await getManual();
    if (m) {
      const partes = [];
      for (const t of tiposDoTexto(texto).slice(0, 3)) if (m.tipos?.[t]) partes.push(textoTipo(t, m.tipos[t]));
      if (m.erros_gerais?.length) partes.push(`Erros de atendimento que mais se repetem na Alpha (não repita):\n${m.erros_gerais.map((x) => `- ${x}`).join('\n')}`);
      if (m.tom?.length && (await getSetting('tom_referencia_ligado', 'sim')) !== 'nao') {
        partes.push(`Tom de referência (jeito do ${m.referencia || 'funcionário de referência'}; mantenha o formato padrão da Alpha):\n${m.tom.map((x) => `- ${x}`).join('\n')}`);
      }
      out.manual = partes.join('\n\n');
    }
  } catch (e) { console.error('[estudo geral] contexto:', e.message); }
  return out;
}

// ---------- rodada completa ----------
let rodando = false;
export const estudando = () => rodando;
export async function estudarTudo({ forcar = false, avisar = true, apenas = null, minNovas = 20 } = {}) {
  if (rodando) return { ocupado: true };
  rodando = true;
  const tot = { condos: 0, pulados: 0, erros: 0, msgs: 0, casos: 0 };
  try {
    const condos = (await listCondos()).filter((c) => !apenas || apenas.includes(c.condo_key));
    for (const c of condos) {
      try {
        const r = await estudarCondo(c, { forcar, minNovas });
        if (r.pulado) tot.pulados++;
        else if (r.erro) tot.erros++;
        else { tot.condos++; tot.msgs += r.msgs; tot.casos += r.casos; console.log(`[estudo geral] ${c.condo_name}: ${r.msgs} msgs, ${r.casos} casos, ${r.falhas} falhas, ${r.lacunas} lacunas`); }
      } catch (e) { tot.erros++; console.error(`[estudo geral] ${c.condo_name}:`, e.message); }
    }
    let m = null;
    if (tot.condos) m = await montarManual().catch((e) => { console.error('[estudo geral] manual:', e.message); return null; });
    if (avisar && tot.condos) await sendToSuggestionGroup(await relatorio(tot, m));
    return { ...tot, manual: !!m };
  } finally { rodando = false; }
}

async function relatorio(tot, m) {
  const tipos = (await q(`SELECT tipo, COUNT(*)::int n, COUNT(*) FILTER (WHERE resultado = 'resolvido')::int ok,
                          COUNT(*) FILTER (WHERE resultado IN ('semresposta','reclamacao'))::int ruim
                          FROM casos GROUP BY tipo ORDER BY n DESC LIMIT 8`)).rows;
  const nomes = new Map((await listCondos()).map((c) => [c.condo_key, c.condo_name]));
  const falhas = (await q(`SELECT condo_key, texto FROM achados WHERE classe = 'falha' ORDER BY id DESC LIMIT 6`)).rows;
  const lac = (await q(`SELECT condo_key, texto FROM achados WHERE classe = 'lacuna' ORDER BY id DESC LIMIT 6`)).rows;
  return `🧠 *Estudo geral das conversas concluído*\n\n` +
    `Li ${tot.msgs} mensagens de ${tot.condos} condomínio(s) (moradores, síndico, conselho e equipe) e separei ${tot.casos} casos reais. Daqui para frente leio as mensagens novas toda madrugada e atualizo sozinho.` +
    `${tot.pulados ? ` ${tot.pulados} sem conversa suficiente ou sem novidade.` : ''}${tot.erros ? ` ${tot.erros} com erro (tento de novo na próxima).` : ''}\n\n` +
    (tipos.length ? `*O que mais chega* (casos · resolvidos · sem resposta/reclamação)\n${tipos.map((t) => `• ${t.tipo}: ${t.n} · ${t.ok} · ${t.ruim}`).join('\n')}\n\n` : '') +
    (m?.erros_gerais?.length ? `*Erros de atendimento que mais se repetem*\n${m.erros_gerais.slice(0, 5).map((x) => `• ${x}`).join('\n')}\n\n` : '') +
    (falhas.length ? `*Exemplos de falha*\n${falhas.map((f) => `• ${nomes.get(f.condo_key) || f.condo_key}: ${curto(f.texto, 170)}`).join('\n')}\n\n` : '') +
    (lac.length ? `*Informação que falta cadastrar* (moradores perguntam e a Alpha não tem pronta)\n${lac.map((f) => `• ${nomes.get(f.condo_key) || f.condo_key}: ${curto(f.texto, 170)}`).join('\n')}\n\n` : '') +
    `A partir de agora cada sugestão usa o perfil do condomínio e o manual tirado desses casos.\n` +
    `Ver: !perfil Nome · !manual · !manual portão · !achados Nome`;
}

// toda madrugada (03h de Brasília): lê o que chegou de novo em cada condomínio e refaz o manual
export async function rodarEstudoSemanal() {
  const x = new Date(Date.now() - 3 * 3600 * 1000);
  if (x.getUTCHours() !== 3) return;
  const chave = x.toISOString().slice(0, 10);
  if ((await getSetting('estudo_geral_dia')) === chave) return;
  await setSetting('estudo_geral_dia', chave);
  await estudarTudo({ avisar: false });
}

// uma vez depois do deploy de 12/12/2026: lê todo o histórico guardado, do começo
export async function estudoInicial() {
  if (await getSetting('estudo_geral_inicial_v2')) return;
  await setSetting('estudo_geral_inicial_v2', new Date().toISOString());
  await estudarTudo({ forcar: true });
}

export async function textoManual(tipo) {
  const m = await getManual();
  if (!m) return 'Ainda não há manual: o estudo geral não terminou. Mande !estudar para rodar agora.';
  const t = normalize(tipo || '').replace(/[^a-z]/g, '');
  if (t) {
    const k = Object.keys(m.tipos).find((x) => x.startsWith(t) || t.startsWith(x)) || tiposDoTexto(tipo)[0];
    return k && m.tipos[k] ? `*Manual — ${k}*\n\n${textoTipo(k, m.tipos[k]).split('\n').slice(1).join('\n\n')}` : `Não há casos de "${tipo}". Tipos: ${Object.keys(m.tipos).join(', ')}`;
  }
  return `*Manual de atendimento* (${m.casos} casos, ${new Date(m.feito_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })})\n\n` +
    `Tipos: ${Object.keys(m.tipos).join(', ')}\nDetalhe: !manual portão\n\n` +
    (m.erros_gerais.length ? `*Erros que mais se repetem*\n${m.erros_gerais.map((x) => `• ${x}`).join('\n')}\n\n` : '') +
    (m.tom.length ? `*Tom de referência (${m.referencia})*\n${m.tom.map((x) => `• ${x}`).join('\n')}` : '');
}
