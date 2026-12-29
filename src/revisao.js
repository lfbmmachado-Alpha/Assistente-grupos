// Revisão pontual das vistorias desta semana (pedida pelo Luiz em 04/12/2026), feita uma vez só, sozinha, depois do deploy:
//  1) busca de novo as mensagens de todos os grupos (as fotos com legenda passam a ser reconhecidas como foto);
//  2) aplica as regras novas de detecção às mensagens da semana;
//  3) faz a leitura completa da semana com a IA (verificação geral);
//  4) lança, com o horário informado, as idas da lista do Luiz que ainda faltarem;
//  5) manda o resultado no grupo de sugestões.
import { getSetting, setSetting, listCondos } from './db.js';
import { sendToSuggestionGroup } from './util.js';
import { importarHistorico } from './estudo.js';
import { reprocessarSemana, verificarSemana, compararLista } from './visitas.js';

const LISTA_LUIZ_0412 = `Ana clara dia 2 10:50
Andares dia 3 8:55
Mont alto dia 3 9:38
Rita Maria dia 3 10:36
Leste dia 2 17:18
Beatriz dia 2 11:42
Cecília dia 3 8:37
Di Cavalcanti dia 2 18:55
Dona Conceição dia 3 11:12
Fabiano Cançado dia 2 15:41
Green ville dia 2 14:37
Ipe Amarelo dia 3 9:59
Maria da Conceição dia 2 13:08
Nicolau dia 2 16:03
Maria Cecília dia 2 11:16
Maria do Carmo dia 2 15:23
Maria nilza dia 2 16:30
Piemonte dia 3 11:38
Torino dia 3 10:35
Valmir dia 3 8:55
Ulysses dia 2 16:27`;

export async function revisaoPontual() {
  const chave = 'revisao_vistorias_20261204';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-07T03:00:00Z')) return; // só vale para a semana de 30/11 a 06/12
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup('🔎 *Revisão das vistorias da semana* (30/11 a 06/12) começando: vou reler todos os grupos com as regras novas. Leva alguns minutos…');
  try {
    let importadas = 0;
    for (const c of await listCondos()) {
      try { importadas += (await importarHistorico(c.condo_key)).novas; } catch (e) { console.error('[revisão] histórico', c.condo_name, e.message); }
    }
    const rel = await reprocessarSemana(0);
    const ver = await verificarSemana(0);
    const lista = await compararLista(LISTA_LUIZ_0412, { lancar: true });
    const achadas = ver.achados.map(({ it, v, tipo }) => `• *${it.nome}* — ${v.data} ${v.entrada}${v.saida ? `–${v.saida}` : ''} · ${v.quem || 'equipe'} · ${tipo === 'ordinaria' ? 'vistoria' : 'extra'}`);
    await sendToSuggestionGroup(
      `✅ *Revisão concluída*\n\n` +
      `📥 ${importadas} mensagem(ns) atualizada(s)/recuperada(s) dos grupos\n` +
      `🔁 Regras novas (fotos com legenda, "foi realizada a vistoria"…): *${rel.novas}* ida(s) nova(s)\n` +
      `🔎 Leitura completa da semana: *${ver.achados.length}* ida(s) encontrada(s) em ${ver.conferidos} condomínio(s)` +
      (achadas.length ? `\n\n${achadas.slice(0, 40).join('\n')}` : '') +
      `\n\nA sua lista de 21 idas (2 e 3/12) foi conferida em seguida 👇`);
    for (const m of lista) await sendToSuggestionGroup(m);
    await sendToSuggestionGroup('Veja como ficou a semana: *!vistorias*\nSe alguma ida estiver errada: *!vistorias Nome* → *!visita remover N*');
  } catch (e) {
    console.error('[revisão]', e);
    await sendToSuggestionGroup(`❌ A revisão parou no meio: ${e.message}. Mande *!vistorias verificar* para tentar de novo.`);
  }
}

// Correção pontual das leituras (pedida pelo Luiz em 09/12/2026): na lista do grupo de controle,
// "Ana Clara (Janaína)02/12. Aplicativo" caía no Antares e "Ulysses (Janaína) 02/12. Aplicativo." não era
// reconhecida (a observação depois da data entrava no nome). Registra as duas uma vez, depois do deploy.
export async function correcaoLeituras1209() {
  const chave = 'correcao_leituras_20261209';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-12T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { registrarLista } = await import('./leituras.js');
  const r = await registrarLista('Ulysses (Janaína) 02/12. Aplicativo.\nAna Clara (Janaína)02/12. Aplicativo', { origem: 'lista', avisarFalhas: false });
  await sendToSuggestionGroup(`📏 *Leituras corrigidas:* ${r.novas} registrada(s) da lista do grupo de controle que tinham ficado de fora — ` +
    'Ana Clara Santos e Ulysses Cruz Junior, 02/12 (Janaína). A linha "Ana Clara… Aplicativo" estava sendo confundida com o Antares; já corrigi a leitura da lista.');
}

// Correção pontual (pedida pelo Luiz em 09/12/2026): editais de convocação mandados como imagem pelo
// atendimento estavam virando ida (Lília 07/12 e 09/12, Regina 07/12). Apaga as idas abertas só por
// imagem de documento nos últimos 14 dias e marca o dia como descartado, para a verificação não lançar de novo.
export async function limparEditais1209() {
  const chave = 'limpeza_editais_20261209';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-14T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { pool } = await import('./db.js');
  const { ehDocumento, dataCurta, hora, diaBR } = await import('./visitas.js');
  const vis = (await pool.query(`SELECT * FROM visitas WHERE motivo = 'fotos no grupo' AND entrada > now() - interval '14 days' ORDER BY entrada`)).rows
    .filter((v) => ehDocumento(v.entrada_txt));
  if (!vis.length) return;
  let desc = [];
  try { desc = JSON.parse(await getSetting('visitas_descartadas', '[]')); } catch {}
  for (const v of vis) {
    await pool.query('DELETE FROM visitas WHERE id = $1', [v.id]);
    const k = `${v.condo_key}|${diaBR(v.entrada)}`;
    if (!desc.includes(k)) desc.push(k);
  }
  await setSetting('visitas_descartadas', JSON.stringify(desc.slice(-500)));
  const { ajustarOrdinarias } = await import('./visitas.js');
  await ajustarOrdinarias();
  await sendToSuggestionGroup(`🗑️ *Idas apagadas:* ${vis.length} que eram só edital/comunicado mandado como imagem, não visita:\n` +
    vis.map((v) => `• ${v.condo_nome} — ${dataCurta(v.entrada)} ${hora(v.entrada)} (${v.vistoriador})`).join('\n') +
    '\n\nDaqui para frente, edital, convocação, comunicado ou circular mandado como imagem não conta mais como ida.');
}

// Troca de responsável pedida pelo Luiz em 09/12/2026: Valmir → Nathan, Alphaville → Leandro.
// Muda o quadro (vistorias) e tira qualquer responsável de leitura definido à mão, para a leitura seguir o quadro.
export async function trocarResponsaveis1209() {
  const chave = 'troca_responsaveis_20261209';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-20T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { incluirNaCarteira } = await import('./visitas.js');
  const { normalize } = await import('./groups.js');
  const trocas = [['Valmir', 'Nathan'], ['Alphaville', 'Leandro']];
  const feito = [];
  for (const [condo, pessoa] of trocas) feito.push(`• ${condo} → *${pessoa}* (${await incluirNaCarteira(condo, pessoa) === 'trocado' ? 'trocado' : 'incluído'} no quadro)`);
  let manual = {};
  try { manual = JSON.parse(await getSetting('leituras_responsaveis', '{}')); } catch {}
  for (const [condo] of trocas) delete manual[normalize(condo)];
  await setSetting('leituras_responsaveis', JSON.stringify(manual));
  await sendToSuggestionGroup('🔁 *Quadro atualizado:*\n' + feito.join('\n') +
    '\n\nVale para as vistorias, as leituras, os avisos de cada um e a planilha (atualiza em até 10 minutos).');
}

// Revisão pontual (pedida pelo Luiz em 09/12/2026): muitos pedidos estavam como "sem resposta" porque a equipe respondeu
// de forma geral, sem marcar a mensagem nem citar a pessoa. Confere todos uma vez depois do deploy e avisa o resultado.
export async function reverVacuo1209() {
  const chave = 'rever_vacuo_20261209';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-16T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { reverSemResposta } = await import('./demandas.js');
  const r = await reverSemResposta();
  await sendToSuggestionGroup(`🔎 *Pedidos "sem resposta" conferidos:* ${r.conferidas}\n` +
    `• *${r.corrigidas}* já tinham resposta da equipe (resposta geral, sem marcar a mensagem ou citar a pessoa) e saíram do vácuo\n` +
    `• ${r.restam} continuam sem nenhuma resposta\n\nVeja como ficou com *!atendimento*. Para conferir de novo quando quiser: *!atendimento rever*.`);
}


// 11/12/2026: (1) o edital de Lília e Regina de 07/12 ficou porque o texto do edital tem "no local" e a regra antiga
// lia isso como presença; (2) Ludmila (Ipê Amarelo) não é da Alpha. Roda uma vez depois do deploy.
export async function limpeza1211() {
  const chave = 'limpeza_20261211';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-16T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { pool } = await import('./db.js');
  const { ehDocumento, dataCurta, hora, diaBR, ajustarOrdinarias } = await import('./visitas.js');
  const vis = (await pool.query(`SELECT * FROM visitas WHERE motivo = 'fotos no grupo' AND entrada > now() - interval '14 days' ORDER BY entrada`)).rows
    .filter((v) => ehDocumento(v.entrada_txt));
  let desc = [];
  try { desc = JSON.parse(await getSetting('visitas_descartadas', '[]')); } catch {}
  for (const v of vis) {
    await pool.query('DELETE FROM visitas WHERE id = $1', [v.id]);
    const k = `${v.condo_key}|${diaBR(v.entrada)}`;
    if (!desc.includes(k)) desc.push(k);
  }
  await setSetting('visitas_descartadas', JSON.stringify(desc.slice(-500)));
  const { marcarNaoEquipe } = await import('./util.js');
  const lud = await marcarNaoEquipe('Ludmila');
  await ajustarOrdinarias();
  await sendToSuggestionGroup(`🧹 *Limpeza das vistorias*\n` +
    (vis.length ? `Edital mandado como imagem, que não é visita (apaguei ${vis.length}):\n${vis.map((v) => `• ${v.condo_nome} — ${dataCurta(v.entrada)} ${hora(v.entrada)} (${v.vistoriador})`).join('\n')}\n\n` : 'Nenhum edital sobrando.\n\n') +
    `Ludmila não é da Alpha: ${lud?.apagadas?.length ? `apaguei ${lud.apagadas.length} ida(s) (${lud.apagadas.map((x) => x.condo_nome).join(', ')}) e ` : ''}ela não conta mais como equipe.`);
}

// 12/12/2026: ida 997 (Regina, Carlos mandou só fotos) e ida 992 (Viena D, mensagem de moradora) não eram vistoria.
export async function limpeza1212() {
  const chave = 'limpeza_20261212';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-17T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { pool } = await import('./db.js');
  const { dataCurta, hora, diaBR, ajustarOrdinarias } = await import('./visitas.js');
  const vis = (await pool.query(`DELETE FROM visitas WHERE id = ANY($1) AND motivo = 'fotos no grupo' RETURNING *`, [[997, 992]])).rows;
  let desc = [];
  try { desc = JSON.parse(await getSetting('visitas_descartadas', '[]')); } catch {}
  for (const v of vis) { const k = `${v.condo_key}|${diaBR(v.entrada)}`; if (!desc.includes(k)) desc.push(k); }
  await setSetting('visitas_descartadas', JSON.stringify(desc.slice(-500)));
  const { marcarNaoEquipe } = await import('./util.js');
  await marcarNaoEquipe('Rosilene');
  await ajustarOrdinarias();
  if (vis.length) await sendToSuggestionGroup(`🧹 *Idas apagadas:* só foto/mensagem, sem aviso de que estava no prédio:\n` +
    vis.map((v) => `• ${v.condo_nome} — ${dataCurta(v.entrada)} ${hora(v.entrada)} (${v.vistoriador})`).join('\n') +
    `\n\nRosilene não conta mais como equipe. Daqui para frente foto sem aviso de presença não abre ida (!fotos ligar volta ao jeito antigo).`);
}

// 14/12/2026: Leandro não foi ao Ipê; ele só respondeu a uma moradora e a resposta virou ida. Apaga as idas dele no Ipê de hoje
// que não dizem com todas as letras que ele estava no local (as de lista manual ficam).
export async function limpeza1214() {
  const chave = 'limpeza_20261214';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-18T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { pool } = await import('./db.js');
  const { dataCurta, hora, diaBR, ajustarOrdinarias, PRESENCA_FORTE } = await import('./visitas.js');
  const vis = (await pool.query(
    `SELECT * FROM visitas WHERE vistoriador ILIKE 'Leandro%' AND (condo_nome ILIKE 'Ip%' OR condo_key LIKE 'ipe%') AND origem <> 'lista'
       AND entrada >= '2026-12-14T03:00:00Z' AND entrada < '2026-12-15T03:00:00Z' ORDER BY entrada`)).rows
    .filter((v) => !PRESENCA_FORTE.test(String(v.entrada_txt || '')));
  if (!vis.length) { await sendToSuggestionGroup('🧹 Ipê 14/12: não achei ida do Leandro lançada por resposta a morador (pode já ter sido apagada).'); return; }
  let desc = [];
  try { desc = JSON.parse(await getSetting('visitas_descartadas', '[]')); } catch {}
  for (const v of vis) {
    await pool.query('DELETE FROM visitas WHERE id = $1', [v.id]);
    const k = `${v.condo_key}|${diaBR(v.entrada)}`;
    if (!desc.includes(k)) desc.push(k);
  }
  await setSetting('visitas_descartadas', JSON.stringify(desc.slice(-500)));
  await ajustarOrdinarias();
  await sendToSuggestionGroup(`🧹 *Ida apagada:* resposta a moradora não é ida ao condomínio\n` +
    vis.map((v) => `• ${v.condo_nome} — ${dataCurta(v.entrada)} ${hora(v.entrada)} (${v.vistoriador}): "${String(v.entrada_txt || '').replace(/\s+/g, ' ').slice(0, 140)}"`).join('\n') +
    `\n\nDaqui para frente, resposta a uma pessoa só conta como ida se disser que está ou esteve no local.`);
}

// 18/12/2026 (pedido do Luiz): Maria Eustela deixou de ser cliente (sai do quadro e das leituras; o grupo continua sendo acompanhado);
// Dona Eulinda, Iohana, Jefferson Maria, Ida Cristina e Ulysses passam do Kesse para a Janaína.
export async function quadro1218() {
  const chave = 'quadro_20261218';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-28T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { incluirNaCarteira, removerDaCarteira } = await import('./visitas.js');
  const { normalize } = await import('./groups.js');
  const { melhorCasamento } = await import('./casar.js');
  const { pool, listCondos } = await import('./db.js');
  const q = (t, p) => pool.query(t, p);
  const linhas = [];
  // 1) Maria Eustela sai
  const saiu = 'Maria Eustela';
  const r = await removerDaCarteira(saiu);
  const monit = 'o grupo continua sendo acompanhado';
  try { await q(`UPDATE leituras_cad SET ativo = FALSE WHERE chave LIKE 'maria eustela%'`); } catch {}
  linhas.push(`➖ *${saiu}* ${r.length ? 'saiu do quadro' : 'já não estava no quadro'} (${monit})`);
  // 2) cinco condomínios para a Janaína
  const trocas = ['Dona Eulinda', 'Iohana', 'Jefferson Maria', 'Ida Cristina', 'Ulysses'];
  let manual = {};
  try { manual = JSON.parse(await getSetting('leituras_responsaveis', '{}')); } catch {}
  for (const condo of trocas) {
    const res = await incluirNaCarteira(condo, 'Janaína');
    linhas.push(`🔁 ${condo} → *Janaína* (${res === 'trocado' ? 'trocado' : 'incluído'} no quadro)`);
    for (const k of Object.keys(manual)) if (k === normalize(condo) || k.startsWith(normalize(condo) + ' ')) delete manual[k];
  }
  await setSetting('leituras_responsaveis', JSON.stringify(manual));
  await sendToSuggestionGroup('🔁 *Quadro atualizado (18/12):*\n' + linhas.join('\n') +
    '\n\nVale para as vistorias, as leituras, os avisos e a planilha (atualiza em até 10 minutos). Confira com *!vistoriadores*.');
}

// 18/12/2026, complemento: Maria Eustela continua sendo acompanhado (a IA segue lendo o grupo para aprender);
// Sol também deixou de ser cliente: sai do quadro e das leituras, e o grupo continua monitorado normalmente.
export async function quadro1218b() {
  const chave = 'quadro_20261218b';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-28T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { removerDaCarteira } = await import('./visitas.js');
  const { pool } = await import('./db.js');
  let ign = []; try { ign = JSON.parse(await getSetting('ignored_condos', '[]')); } catch {}
  const tinha = ign.some((k) => /eustela/.test(k));
  if (tinha) await setSetting('ignored_condos', JSON.stringify(ign.filter((k) => !/eustela/.test(k))));
  const r = await removerDaCarteira('Sol');
  try { await pool.query(`UPDATE leituras_cad SET ativo = FALSE WHERE chave = 'sol'`); } catch {}
  await sendToSuggestionGroup('🔁 *Quadro atualizado (18/12, complemento):*\n' +
    `👁️ *Maria Eustela* continua sendo acompanhado${tinha ? ' (monitoramento religado)' : ''}; fora do quadro e das leituras\n` +
    `➖ *Sol* ${r.length ? 'saiu do quadro' : 'já não estava no quadro'} e das leituras; o grupo continua monitorado normalmente`);
}

// 18/12/2026: Luiz pediu para reenviar a cobrança de vistoria no grupo do Kesse e do Carlos (depois da troca do quadro).
export async function reenviarCobranca1218() {
  const chave = 'reenvio_cobranca_20261218';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-18T21:00:00Z')) return; // só hoje, até 18h
  await setSetting(chave, new Date().toISOString());
  const { enviarFaltando } = await import('./diario.js');
  const r = await enviarFaltando({ so: ['Kesse', 'Carlos'] });
  await sendToSuggestionGroup(r ? `📤 Cobrança de vistoria reenviada no grupo do Kesse e do Carlos (${r}).`
    : '⚠️ Não reenviei a cobrança de vistoria para Kesse e Carlos: ou não falta condomínio, ou não achei os grupos "Cond. Kesse" / "Cond. Carlos".');
}

// 20/12/2026: idas gravadas em nome do telefone da Alpha passam para quem assinou as mensagens (últimos 14 dias). Roda uma vez.
export async function portador1220() {
  const chave = 'portador_20261220';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-30T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const { corrigirPortador, ajustarOrdinarias } = await import('./visitas.js');
  const l = await corrigirPortador(14);
  await ajustarOrdinarias().catch(() => {});
  await sendToSuggestionGroup(l.length
    ? `📱 *Telefone da Alpha:* agora vale quem assina a mensagem. Corrigi ${l.length} ida(s) dos últimos 14 dias:\n${l.slice(0, 40).map((x) => `• ${x}`).join('\n')}${l.length > 40 ? `\n… e mais ${l.length - 40}` : ''}`
    : '📱 *Telefone da Alpha:* agora vale quem assina a mensagem. Não encontrei idas antigas para corrigir.');
}


// 21/12/2026: liga a apuração contínua de pendências (aprovada pelo Luiz), faz a primeira leitura do dia e manda o link. Roda uma vez.
export async function iniciarApuracao1221() {
  const chave = 'apuracao_inicio_20261221';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-28T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const P = await import('./apuracao.js');
  await setSetting('apuracao_ligada', 'sim');
  await P.execContinua();
  await sendToSuggestionGroup(`📋 *Apuração de pendências iniciada* (conta a partir de 21/12).\nEstou lendo as mensagens de hoje; em alguns minutos mando o primeiro resumo.\n\nRelação para acompanhar (link privado, não repasse):\n${await P.link()}\n\nComandos: *!apuracao* (resumo) · *!apuracao atualizar* · *!apuracao planilha* · *!apuracao link*`);
  const r = await P.atualizar();
  if (r && !r.ocupado) await sendToSuggestionGroup(await P.textoResumo());
}

// 21/12/2026: a publicação seguinte reiniciou o serviço no meio da primeira leitura da apuração; esta termina a leitura e manda o resumo. Roda uma vez.
export async function iniciarApuracao1221b() {
  const chave = 'apuracao_inicio_20261221b';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-22T03:00:00Z')) return;
  await setSetting(chave, new Date().toISOString());
  const P = await import('./apuracao.js');
  await setSetting('apuracao_ligada', 'sim');
  await P.execContinua();
  const r = await P.atualizar();
  if (r && !r.ocupado) await sendToSuggestionGroup(`${await P.textoResumo()}\n\nNa planilha Controle Sindico a relação fica na aba *Apuração* (atualiza junto com as demais abas).`);
}


// 26/12/2026: semana excepcional (sábado 26/12 a sexta 01/01). Luiz pediu para reenviar, no grupo de cada vistoriador, as vistorias da semana.
export async function reenviarSemana1226() {
  const chave = 'reenvio_semana_20261226';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-27T02:00:00Z')) return; // só hoje, até 23h
  await setSetting(chave, new Date().toISOString());
  const { ajustarOrdinarias } = await import('./visitas.js');
  await ajustarOrdinarias().catch(() => {});
  const { enviarFaltando } = await import('./diario.js');
  const r = await enviarFaltando({ geral: false });
  await sendToSuggestionGroup(r ? `📤 Semana de vistorias de sábado 26/12 a sexta 01/01: lista do que falta reenviada no grupo de cada vistoriador (${r}).`
    : '⚠️ Não reenviei as vistorias da semana: não achei pendência ou não achei os grupos dos vistoriadores.');
}

// 29/12/2026: a Alpha não é mais síndica do Viena D. Sai do quadro de vistorias, das leituras e da apuração; o grupo segue monitorado.
export async function quadro1229() {
  const chave = 'quadro_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2027-01-12T03:00:00Z')) return;
  const { removerDaCarteira } = await import('./visitas.js');
  const { pool } = await import('./db.js');
  const r = await removerDaCarteira('Viena D');
  const l = await pool.query(`UPDATE leituras_cad SET ativo = FALSE WHERE chave = 'viena d' AND ativo`);
  let fora; try { fora = JSON.parse(await getSetting('aud_ex_clientes', '["sol","maria eustela"]')); } catch { fora = ['sol', 'maria eustela']; }
  if (!fora.includes('viena d')) await setSetting('aud_ex_clientes', JSON.stringify([...fora, 'viena d']));
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup('🔁 *Quadro atualizado (29/12):*\n' +
    `➖ *Viena D* ${r.length ? 'saiu do quadro de vistorias' : 'já não estava no quadro de vistorias'}${l.rowCount ? ' e das leituras' : ' (nas leituras já não estava ativo)'}; também saiu da apuração. O grupo continua monitorado.`);
}

// 29/12/2026: Luiz pediu para rodar a aba Apuração agora (uma vez).
export async function apuracaoAgora1229() {
  const chave = 'apuracao_agora_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-29T21:00:00Z')) return; // só hoje, até 18h
  await setSetting(chave, new Date().toISOString());
  const P = await import('./apuracao.js');
  const r = await P.atualizar();
  await sendToSuggestionGroup(r?.ocupado ? '🔄 *Apuração:* já havia uma leitura em andamento; a aba atualiza quando ela terminar.'
    : `🔄 *Apuração rodada agora:* ${r.mensagens} mensagem(ns) novas em ${r.condominios} condomínio(s), ${r.chamadas} consulta(s) à IA${r.falhas ? `, ${r.falhas} falha(s)` : ''}. A aba *Apuração* atualiza em até 10 minutos.`);
}

// 29/12/2026: apuração a cada 2 horas (8h às 20h) e a leitura de agora (repete com segurança: só lê o que é novo).
export async function apuracao2h1229() {
  const chave = 'apuracao_2h_20261229';
  if (await getSetting(chave)) return;
  await setSetting('apuracao_horas', '08:00,10:00,12:00,14:00,16:00,18:00,20:00');
  await setSetting(chave, new Date().toISOString());
  if (new Date() > new Date('2026-12-29T21:00:00Z')) return; // a leitura avulsa só hoje
  const P = await import('./apuracao.js');
  const r = await P.atualizar();
  await sendToSuggestionGroup('⏱️ *Apuração:* agora a cada 2 horas, das 8h às 20h (menos aos domingos).\n' + (r?.ocupado ? 'Já há uma leitura em andamento.'
    : `Leitura de agora: ${r.mensagens} mensagem(ns) nova(s) em ${r.condominios} condomínio(s)${r.falhas ? `, ${r.falhas} falha(s)` : ''}. A aba atualiza em até 10 minutos.`));
}

// 29/12/2026: respostas da equipe sem assinatura (ex.: chamado 1544) estavam sendo lidas como de morador; relê só elas.
export async function releituraEquipe1229() {
  const chave = 'releitura_equipe_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-31T03:00:00Z')) return;
  const P = await import('./apuracao.js');
  const r = await P.relerRespostas();
  if (r?.ocupado) { setTimeout(() => releituraEquipe1229().catch((e) => console.error('[releitura]', e.message)), 3 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup('🔁 *Apuração:* respostas da equipe sem assinatura "Alpha" agora contam como retorno.\n' +
    `Releitura: ${r.respostas} retorno(s) registrado(s), ${r.condominios} condomínio(s) revisto(s)${r.falhas ? `, ${r.falhas} falha(s)` : ''}.` +
    (r.nomes.length ? `\nQuem foi reconhecido agora: ${r.nomes.join(', ')}. Se algum não for da equipe, me avise.` : ''));
}

// 29/12/2026: leitura avulsa depois de a resposta da equipe deixar de esperar os 20 minutos (chamado 1544).
export async function apuracaoResposta1229() {
  const chave = 'apuracao_resposta_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-29T23:00:00Z')) return;
  const P = await import('./apuracao.js');
  const r = await P.atualizar();
  if (r?.ocupado) { setTimeout(() => apuracaoResposta1229().catch((e) => console.error('[leitura resposta]', e.message)), 2 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup('✅ *Apuração:* resposta da equipe agora entra na leitura sem esperar.\n' +
    `Leitura feita: ${r.mensagens} mensagem(ns) nova(s) em ${r.condominios} condomínio(s)${r.falhas ? `, ${r.falhas} falha(s)` : ''}.`);
}

// 29/12/2026: coluna Área (administrativo × operacional) — preenche o que já existia.
export async function areas1229() {
  const chave = 'apuracao_areas_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const r = await P.classificarAreas();
  if (r.faltavam && !r.feitas) return; // IA fora do ar: a próxima leitura tenta de novo
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`🗂️ *Apuração:* coluna *Área* criada (Administrativo ou Operacional). ${r.feitas} de ${r.faltavam} ocorrência(s) classificadas.\nPara trocar: *!apuracao corrigir <número> administrativo* (ou operacional).`);
}

// 29/12/2026 11:27: leitura avulsa pedida pelo Luiz.
export async function leituraPedida1229() {
  const chave = 'apuracao_pedida_20261229_1127';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2026-12-29T18:00:00Z')) return;
  const P = await import('./apuracao.js');
  const r = await P.atualizar();
  if (r?.ocupado) { setTimeout(() => leituraPedida1229().catch((e) => console.error('[leitura pedida]', e.message)), 2 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`🔄 *Apuração:* leitura pedida feita. ${r.mensagens} mensagem(ns) nova(s) em ${r.condominios} condomínio(s)${r.em_espera ? `; ${r.em_espera} de morador aguardando a conversa terminar` : ''}${r.falhas ? `; ${r.falhas} falha(s)` : ''}. A aba atualiza em até 10 minutos.`);
}

// 29/12/2026: apontamentos do Luiz sobre a apuração (vale como correção do gestor) + diagnóstico temporário do 1451 e do Ametista.
export async function apontamentos1229() {
  const chave = 'apontamentos_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  await P.classificarAreas();
  const d = await P.dados();
  const ACAO = ['Atendimento necessário', 'Providência pendente da Alpha', 'Retorno pendente ao morador'];
  // [id, área, pedido, providência, encerramento]
  const lista = [
    [1401, 'operacional', 'chamado', null, 'Resolvida', 'mudança já acabou e o Carlos esteve no condomínio depois'],
    [1405, 'administrativo', 'duvida', 'Administrativo responder a dúvida sobre o fundo de reserva', null],
    [1408, 'operacional', 'chamado', 'Criar carta aos vizinhos e avisar no grupo', null],
    [1444, 'administrativo', 'duvida', 'Chamar no particular e ensinar', null],
    [1450, 'administrativo', 'chamado', 'Enviar e-mail e WhatsApp à construtora e dar ciência ao grupo; atualizar a cada 10 dias', null],
    [1523, 'operacional', 'chamado', null, 'Resolvida', 'situação já passou; no Renascença o portão é individual de cada apartamento'],
    [1529, 'operacional', 'chamado', 'Fazer a verificação', null],
    [1550, 'operacional', null, null, 'Sem necessidade de atuação', 'não é pendência'],
    [1584, 'operacional', 'chamado', null, null],
    [1594, 'administrativo', 'duvida', null, null],
    [1598, 'ambos', 'chamado', null, null],
    [1239, null, 'chamado', 'Fazer o envio pendente', null],
  ];
  let n = 0; const sumidos = [];
  for (const [id, area, pedido, falta, encerra, motivo] of lista) {
    const i = d.itens.find((x) => x.id === id);
    if (!i) { sumidos.push(id); continue; }
    const classe = encerra || (ACAO.includes(i.classe) ? null : 'Providência pendente da Alpha');
    await pool.query(`UPDATE aud_ocorrencias SET man_area = COALESCE($2, man_area), man_pedido = COALESCE($3, man_pedido), man_falta = COALESCE($4, man_falta),
      man_classe = COALESCE($5, man_classe), man_nota = COALESCE($6, man_nota), man_em = CASE WHEN $5::text IS NULL THEN man_em ELSE now() END WHERE id = $1`,
    [id, area, pedido, falta, classe, motivo || null]);
    n++;
  }
  if (d.itens.some((x) => x.id === 1450)) {
    await setSetting('apuracao_lembretes', JSON.stringify([{ oc: 1450, cada: 10, proximo: '2027-01-08', texto: 'AVCB: enviar atualização à construtora (e-mail e WhatsApp) e dar ciência ao grupo do condomínio.' }]));
  }
  // diagnóstico: como o sistema leu as mensagens desses dois momentos
  const { daAlpha } = await import('./demandas.js');
  const trecho = async (nome, de, ate) => (await pool.query(`SELECT m.ts, m.author_name, m.from_me, m.kind, m.text, m.author_jid, m.id FROM messages m JOIN chats c ON c.jid = m.chat_jid WHERE (c.condo_name ILIKE $1 OR c.name ILIKE $1) AND m.ts >= $2 AND m.ts <= $3 ORDER BY m.ts LIMIT 25`, [`%${nome}%`, de, ate])).rows;
  const linhas = async (rows) => { await P.marcarEquipe(rows); return rows.map((m) => `${new Date(m.ts.getTime() - 3 * 3600000).toISOString().slice(5, 16)} «${m.author_name}» ${m.kind} ${daAlpha(m) ? 'EQUIPE' : 'MORADOR'}: ${String(m.text || '(sem texto)').replace(/\s+/g, ' ').slice(0, 90)}`).join(' ‖ '); };
  await setSetting('apuracao_diag', JSON.stringify({ 1451: await linhas(await trecho('mont alto', '2026-12-23T18:00:00Z', '2026-12-23T23:59:00Z')), 1598: await linhas(await trecho('ametista', '2026-12-28T21:00:00Z', '2026-12-29T00:30:00Z')) }));
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`📝 *Apuração:* ${n} apontamento(s) aplicados${sumidos.length ? ` (não achei: ${sumidos.join(', ')})` : ''}. Coluna *Tipo*: chamado ou dúvida, administrativo ou operacional.`);
}

// 29/12/2026 11:41: 1297 e 1292 pendentes; 1291 resolvido e levado à pauta de assembleia; sugestões de pauta para o que já existe.
export async function pauta1229() {
  const chave = 'pauta_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  await apontamentos1229();
  const d = await P.dados();
  for (const id of [1297, 1292]) await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Providência pendente da Alpha', man_nota = 'ainda pendente', man_em = now() WHERE id = $1`, [id]);
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Resolvida', man_nota = 'Carlos conversou; tema levado à pauta de assembleia', man_em = now(), man_assembleia = titulo WHERE id = $1`, [1291]);
  const { gerarJSON } = await import('./gemini.js');
  let n = 0;
  for (let i = 0; i < d.itens.length; i += 60) {
    const lote = d.itens.slice(i, i + 60);
    const r = await gerarJSON('De cada ocorrência de condomínio abaixo, liste SOMENTE as que dependem de deliberação dos condôminos em assembleia (regra de convivência ou de uso de área comum, obra ou gasto extraordinário, taxa extra nova, convenção ou regimento, eleição). Na dúvida, não inclua. Responda só JSON: {"itens":[{"id":1,"assunto":"assunto em poucas palavras"}]}',
      lote.map((x) => `id=${x.id}: ${x.problema}${x.falta ? ` · falta: ${x.falta}` : ''}`).join('\n'), { leve: true, tarefa: 'Apuração: pauta de assembleia' }).catch((e) => { console.error('[pauta]', e.message); return null; });
    for (const x of r?.itens || []) {
      if (!x?.assunto || !lote.some((y) => y.id === Number(x.id))) continue;
      await pool.query(`UPDATE aud_ocorrencias SET assembleia = $2 WHERE id = $1`, [Number(x.id), String(x.assunto).slice(0, 200)]); n++;
    }
  }
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`🏛️ *Apuração:* 1297 e 1292 mantidos pendentes; 1291 resolvido. Nova aba *Pauta Assembleia* (${n} sugestão(ões) da leitura para você conferir).`);
}

// 29/12/2026: abre o chamado do alarme do Ametista (28/12 18:36) e busca as mensagens do 1451 pelos grupos do condomínio.
export async function ametista1229() {
  const chave = 'ametista_1451_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const A = await import('./auditoria.js');
  const { pool } = await import('./db.js');
  const { daAlpha } = await import('./demandas.js');
  const ex = await P.execContinua();
  const cs = await A.condominios();
  const oc = async (id) => (await pool.query(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND id = $2`, [ex.id, id])).rows[0];
  const msgsDe = async (key, de, ate) => (await pool.query(`SELECT id, ts, author_jid, author_name, from_me, kind, text FROM messages WHERE chat_jid = ANY($1) AND ts >= $2 AND ts <= $3 ORDER BY ts LIMIT 25`, [cs.find((c) => c.condo_key === key)?.chats || [], de, ate])).rows;
  let nova = null;
  const am = cs.find((c) => /ametista/i.test(c.nome));
  if (am) {
    const m = (await msgsDe(am.condo_key, '2026-12-28T21:30:00Z', '2026-12-28T21:45:00Z')).find((x) => !daAlpha(x) && /alarme/i.test(x.text || ''));
    if (m) {
      nova = (await pool.query(`INSERT INTO aud_ocorrencias (exec, condo_key, condo_nome, titulo, categoria, urgencia, tipo, aberta_em, aberta_por, responsavel, origem, necessidade, status, area, pedido, man_falta, man_nota, man_classe, man_em)
        VALUES ($1,$2,$3,'Morador com dificuldade no alarme',NULL,'normal','demanda',$4,$5,$6,'reclamacao_morador','sim','sem_atendimento','operacional','chamado','Auxiliar o morador e enviar vídeo ensinando a usar o alarme','aberto a pedido do gestor','Atendimento necessário',now()) RETURNING id`,
      [ex.id, am.condo_key, am.nome, m.ts, String(m.author_name || 'Morador').split(' ')[0], am.responsavel])).rows[0].id;
      await pool.query(`INSERT INTO aud_eventos (exec, ocorrencia, msg_id, quando, autor, de, tipo, texto, msg_texto) VALUES ($1,$2,$3,$4,$5,'morador','abertura','Dificuldade com o alarme',$6)`,
        [ex.id, nova, String(m.id), m.ts, String(m.author_name || 'Morador').split(' ')[0], String(m.text).slice(0, 320)]);
    }
  }
  let diag = '';
  const o = await oc(1451);
  if (o) {
    const rows = await msgsDe(o.condo_key, '2026-12-23T20:00:00Z', '2026-12-23T21:30:00Z');
    await P.marcarEquipe(rows);
    diag = rows.map((m) => `${new Date(m.ts.getTime() - 3 * 3600000).toISOString().slice(11, 16)} «${m.author_name}» ${m.kind} ${daAlpha(m) ? 'EQUIPE' : 'MORADOR'}: ${String(m.text || '(sem texto)').replace(/\s+/g, ' ').slice(0, 70)}`).join(' ‖ ') || 'sem mensagens no período';
  }
  await setSetting('apuracao_diag', JSON.stringify(diag ? { 1451: diag } : {}));
  await setSetting(chave, new Date().toISOString());
  if (nova) await sendToSuggestionGroup(`🚨 *Apuração:* aberta a ocorrência ${nova} · *${am.nome}*: dificuldade com o alarme (28/12 18:36). Falta auxiliar e enviar o vídeo.`);
}

// 29/12/2026 12:00: desfaz retorno "da equipe" que era de morador; conta a resposta do Kesse no 1451; 1387 aguardando a lâmpada.
export async function ajuste1229() {
  const chave = 'ajuste_1200_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const A = await import('./auditoria.js');
  const { pool } = await import('./db.js');
  const { daAlpha } = await import('./demandas.js');
  const ex = await P.execContinua();
  await setSetting('apuracao_diag', '{}');
  const evs = (await pool.query(`SELECT e.id AS ev, e.ocorrencia, m.ts, m.author_jid, m.author_name, m.from_me, m.text FROM aud_eventos e JOIN messages m ON m.id::text = e.msg_id WHERE e.exec = $1 AND e.de = 'equipe'`, [ex.id])).rows;
  await P.marcarEquipe(evs);
  const errados = evs.filter((e) => !daAlpha(e));
  for (const e of errados) await pool.query(`DELETE FROM aud_eventos WHERE id = $1`, [e.ev]);
  const tocar = new Set(errados.map((e) => e.ocorrencia));
  const o = (await pool.query(`SELECT * FROM aud_ocorrencias WHERE exec = $1 AND id = 1451`, [ex.id])).rows[0];
  if (o) {
    const chats = (await A.condominios()).find((c) => c.condo_key === o.condo_key)?.chats || [];
    const m = (await pool.query(`SELECT id, ts, text FROM messages WHERE chat_jid = ANY($1) AND author_name ILIKE 'kesse%' AND ts >= '2026-12-23T20:40:00Z' AND ts < '2026-12-23T20:47:00Z' ORDER BY ts LIMIT 1`, [chats])).rows[0];
    if (m && !(await pool.query(`SELECT 1 FROM aud_eventos WHERE exec = $1 AND ocorrencia = 1451 AND msg_id = $2`, [ex.id, String(m.id)])).rows.length) {
      await pool.query(`INSERT INTO aud_eventos (exec, ocorrencia, msg_id, quando, autor, de, tipo, texto, msg_texto) VALUES ($1,1451,$2,$3,'Kesse','equipe','resposta','Documento encaminhado',$4)`,
        [ex.id, String(m.id), m.ts, String(m.text).replace(/\s+/g, ' ').slice(0, 320)]);
      tocar.add(1451);
    }
  }
  for (const id of tocar) await A.recalcular(ex.id, id, undefined, new Date());
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Aguardando terceiros', man_falta = 'Instalar a lâmpada quando chegar', man_nota = 'esperando a lâmpada chegar', man_em = now() WHERE exec = $1 AND id = 1387`, [ex.id]);
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`🔧 *Apuração:* ${errados.length} retorno(s) de morador que contava como da equipe foram retirados. 1387 aguardando a lâmpada.`);
}

// 29/12/2026 12:13: apontamentos 1594, 1598, 1392 e 1436; aviso do alerta de pendências na vistoria.
export async function ajuste1213() {
  const chave = 'ajuste_1213_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  const ex = await P.execContinua();
  for (const [id, classe, nota] of [[1594, 'Resolvida', 'tratado pela Cherubina'], [1598, 'Em execução regular', 'respondido pela Cherubina no grupo'],
    [1392, 'Resolvida', 'problema interno da unidade; demais condôminos não têm'], [1436, 'Resolvida', 'problema interno, informado pela moradora']]) {
    await pool.query(`UPDATE aud_ocorrencias SET man_classe = $3, man_nota = $4, man_falta = NULL, man_em = now() WHERE exec = $1 AND id = $2`, [ex.id, id, classe, nota]);
  }
  await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup('📌 *Pendências na vistoria:* quando o vistoriador chegar, ele recebe no grupo dele as pendências operacionais daquele condomínio (uma vez por dia). Para desligar: !apuracao alerta desligar\n1594, 1392 e 1436 resolvidos; 1598 em execução.');
}

// 29/12/2026 15:21: "já fez o que resolve = resolvido" (ex.: 1544) aplicado ao que estava em execução.
export async function feitos1229() {
  const chave = 'feitos_20261229';
  if (await getSetting(chave)) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  const { gerarJSON } = await import('./gemini.js');
  const ex = await P.execContinua();
  const d = await P.dados();
  const alvo = d.itens.filter((i) => i.classe === 'Em execução regular' && i.id !== 1544);
  const ids = new Set(d.itens.some((i) => i.id === 1544) ? [1544] : []);
  let falhou = false;
  for (let k = 0; k < alvo.length; k += 30) {
    const lote = alvo.slice(k, k + 30);
    const r = await gerarJSON(`Regra do gestor de uma administradora de condomínios: se a equipe JÁ FEZ o que resolve (orientou o prestador, enviou o que foi pedido, fez o reparo, respondeu a dúvida), a ocorrência está resolvida, sem esperar confirmação do morador e mesmo que diga que vai acompanhar; se o problema voltar, abre-se outra.
NÃO está resolvida se ainda falta algo: promessa não cumprida, visita, orçamento ou envio pendente, terceiro acionado que ainda não executou, só "vamos verificar". Na dúvida, não inclua.
Responda só JSON: {"resolvidas":[1,2]}`, lote.map((i) => `id=${i.id}: ${i.problema} · já feito: ${i.ja_realizado || '(nada registrado)'} · falta: ${i.falta || ''} · ${i.justificativa || ''}`).join('\n'),
    { tarefa: 'Apuração: já resolvido pela equipe', pensar: true }).catch((e) => { console.error('[feitos]', e.message); falhou = true; return null; });
    for (const id of r?.resolvidas || []) if (lote.some((i) => i.id === Number(id))) ids.add(Number(id));
  }
  for (const id of ids) await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Resolvida', man_nota = 'a equipe já fez o que resolve', man_falta = NULL, man_em = now() WHERE exec = $1 AND id = $2`, [ex.id, id]);
  if (!falhou) await setSetting(chave, new Date().toISOString());
  await sendToSuggestionGroup(`✅ *Apuração:* regra "já fez o que resolve = resolvido" aplicada. ${ids.size} ocorrência(s) passaram para Resolvida; ${d.itens.filter((i) => i.classe === 'Em execução regular').length - [...ids].filter((id) => d.itens.find((i) => i.id === id)?.classe === 'Em execução regular').length} seguem em execução porque ainda falta algo.`);
}

// 29/12/2026 15:28: "comprado não é resolvido" (ombrelone do Living). Recalibra a apuração inteira pela ENTREGA FINAL com prova:
// desfaz a revisão em massa das 15h21 (critério amplo demais), registra as decisões do gestor e confere todas as ocorrências.
export async function calibrar1229() {
  const chave = 'calibrar_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2027-01-05T03:00:00Z')) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  const ex = await P.execContinua();
  await setSetting('feitos_20261229', 'aposentado em 29/12: substituído pela conferência da resolução');
  // 1) o que a revisão das 15h21 tiver marcado sai (a conferência decide de novo, com as mensagens e com prova)
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = NULL, man_nota = NULL, man_em = NULL WHERE exec = $1 AND man_nota = 'a equipe já fez o que resolve' AND id <> 1544`, [ex.id]);
  // 2) decisões do gestor de hoje: 1544 resolvido (a empresa de limpeza já foi orientada); 1598 deixa de ficar travado em "em execução"
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Resolvida', man_nota = 'empresa de limpeza já orientada; se repetir, abre novo chamado', man_falta = NULL, man_em = now() WHERE exec = $1 AND id = 1544`, [ex.id]);
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = NULL, man_nota = NULL, man_em = NULL WHERE exec = $1 AND id = 1598 AND man_classe = 'Em execução regular'`, [ex.id]);
  //    os que o gestor disse hoje que AINDA ESTÃO PENDENTES ficam protegidos: a conferência só os fecha se a equipe der notícia depois da fala dele
  const d0 = await P.dados();
  const ACAO = ['Atendimento necessário', 'Providência pendente da Alpha', 'Retorno pendente ao morador'];
  for (const [id, quando] of [[1405, '2026-12-29T14:29:00Z'], [1408, '2026-12-29T14:29:00Z'], [1444, '2026-12-29T14:29:00Z'], [1450, '2026-12-29T14:29:00Z'], [1529, '2026-12-29T14:29:00Z'],
    [1584, '2026-12-29T14:29:00Z'], [1239, '2026-12-29T14:29:00Z'], [1407, '2026-12-29T15:13:00Z']]) {
    const i = d0?.itens.find((x) => x.id === id);
    if (!i || i.corrigida) continue;
    await pool.query(`UPDATE aud_ocorrencias SET man_classe = $3, man_nota = COALESCE(man_nota, 'ainda pendente, segundo o gestor em 29/12'), man_em = $4 WHERE exec = $1 AND id = $2 AND man_classe IS NULL`,
      [ex.id, id, ACAO.includes(i.classe) ? i.classe : 'Providência pendente da Alpha', quando]);
  }
  // 3) conferência completa (segura a trava da apuração; a leitura do horário espera e roda em seguida)
  const r = await P.recalibrar();
  if (r?.ocupado) { setTimeout(() => calibrar1229().catch((e) => console.error('[calibrar]', e.message)), 2 * 60 * 1000); return; }
  if (!r.conferidas && r.falhas) { setTimeout(() => calibrar1229().catch((e) => console.error('[calibrar]', e.message)), 5 * 60 * 1000); return; } // IA fora do ar: tenta de novo
  await setSetting(chave, new Date().toISOString());
  const { resumoTexto } = await import('./conferencia.js');
  await sendToSuggestionGroup(`🔎 *Apuração: conferência da resolução*\nAgora um chamado só fica como resolvido com prova da *entrega final* (comprar, orçar, agendar ou prometer não resolve), e não fica aberto quando a equipe já entregou.\n\n${resumoTexto(r, { max: 25 })}\n` +
    `Os parabéns destas mudanças *não* foram enviados aos vistoriadores.\nPara corrigir alguma: *!apuracao corrigir <número> resolvida* (ou *pendente*). Para conferir uma de novo: *!apuracao conferir <número>*.`);
}

// 29/12/2026 16:10: 2ª passada da conferência. A 1ª aceitou promessa como prova ("vou repassar", "vou entrar em contato", "está agendada").
// Agora a prova precisa falar de coisa FEITA; e cobrança só derruba a resolução se ninguém resolveu depois dela.
export async function calibrar1229b() {
  const chave = 'calibrar_20261229b';
  if (await getSetting(chave)) return;
  if (!(await getSetting('calibrar_20261229'))) return; // a 1ª passada ainda não terminou: ela mesma já usa as travas novas
  if (new Date() > new Date('2027-01-05T03:00:00Z')) return;
  const P = await import('./apuracao.js');
  const r = await P.recalibrar();
  if (r?.ocupado) { setTimeout(() => calibrar1229b().catch((e) => console.error('[calibrar b]', e.message)), 2 * 60 * 1000); return; }
  if (!r.conferidas && r.falhas) { setTimeout(() => calibrar1229b().catch((e) => console.error('[calibrar b]', e.message)), 5 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
  const { resumoTexto } = await import('./conferencia.js');
  await sendToSuggestionGroup(`🔎 *Apuração: conferência, 2ª passada (mais rigorosa)*\nA 1ª passada aceitou promessa como prova ("vou repassar", "vou entrar em contato"). Corrigido: a prova precisa falar de coisa *feita*. O que mudou em relação à 1ª:\n\n${resumoTexto(r, { max: 25 })}\n` +
    `Os parabéns destas mudanças *não* foram enviados aos vistoriadores.\nPara corrigir alguma: *!apuracao corrigir <número> resolvida* (ou *pendente*).`);
}

// 29/12/2026 16:30: ajuste fino das travas de prova (a 2ª passada recusou frases feitas como "Fiação reconectada" e avisos no imperativo).
// Reconfere só as que ficaram em "prova fraca", mais a 1633 e a 1350.
export async function calibrar1229c() {
  const chave = 'calibrar_20261229c';
  if (await getSetting(chave)) return;
  if (!(await getSetting('calibrar_20261229b'))) return; // a 2ª passada ainda não terminou: ela já usa as travas ajustadas
  if (new Date() > new Date('2027-01-05T03:00:00Z')) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  const ex = await P.execContinua();
  const ids = [...new Set([1633, 1350, ...(await pool.query(`SELECT id FROM aud_ocorrencias WHERE exec = $1 AND ver_decisao = 'duvida' AND ver_motivo LIKE 'Prova fraca%'`, [ex.id])).rows.map((x) => x.id)])];
  const antes = (await P.dados()).itens.filter((i) => ids.includes(i.id) && i.validar).length;
  const r = await P.recalibrar({ ids });
  if (r?.ocupado) { setTimeout(() => calibrar1229c().catch((e) => console.error('[calibrar c]', e.message)), 2 * 60 * 1000); return; }
  if (!r.conferidas && r.falhas) { setTimeout(() => calibrar1229c().catch((e) => console.error('[calibrar c]', e.message)), 5 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
  const depois = (await P.dados()).itens.filter((i) => ids.includes(i.id) && i.validar).length;
  await sendToSuggestionGroup(`🔎 *Apuração: ajuste fino da conferência.* Reconferi ${r.conferidas} ocorrência(s) que tinham ficado com "prova fraca" por causa de frases que a trava não reconhecia (ex.: "fiação reconectada"). Precisavam de validação: ${antes}; agora: ${depois}. Nenhum parabéns foi enviado.`);
}

// 29/12/2026 16:40: fecho da recalibragem. 1241 segue o exemplo dado pelo gestor ("pode ser fechado e reaberto sem aviso no grupo");
// 1375 e 1299 são reconferidas com o critério do que se resolve naturalmente e com a correção da trava de cobrança.
export async function calibrar1229d() {
  const chave = 'calibrar_20261229d';
  if (await getSetting(chave)) return;
  if (!(await getSetting('calibrar_20261229c'))) return;
  if (new Date() > new Date('2027-01-05T03:00:00Z')) return;
  const P = await import('./apuracao.js');
  const { pool } = await import('./db.js');
  const ex = await P.execContinua();
  await pool.query(`UPDATE aud_ocorrencias SET man_classe = 'Resolvida', man_nota = 'manutenção com registro fechado: resolve-se naturalmente, mesmo sem aviso no grupo (exemplo dado pelo gestor)', man_em = now() WHERE exec = $1 AND id = 1241 AND man_classe IS NULL`, [ex.id]);
  const r = await P.recalibrar({ ids: [1375, 1299, 1241] });
  if (r?.ocupado) { setTimeout(() => calibrar1229d().catch((e) => console.error('[calibrar d]', e.message)), 2 * 60 * 1000); return; }
  await setSetting(chave, new Date().toISOString());
}

// 29/12/2026 18:24: controle do vídeo "portão no manual". O Luiz adicionou a IA ao grupo Portão Manual e passou os condomínios que já têm
// o vídeo; entram com a data de hoje, como referência. Daqui para a frente a baixa é pelo vídeo no grupo.
export async function portao1229() {
  const chave = 'portao_20261229';
  if (await getSetting(chave)) return;
  if (new Date() > new Date('2027-01-05T03:00:00Z')) return;
  const PM = await import('./portao.js');
  const JA_TEM = ['Antares', 'Augustus', 'Barão de Mauá', 'Cooperar', 'Correia de Almeida', 'Cristiana', 'De Paula Ribeiro', 'Efigênia', 'Eny', 'Flora Bandeira', 'Ipê Amarelo', 'Lilia'];
  const { lista } = await PM.situacao();
  const fora = [];
  for (const nome of JA_TEM) {
    const a = PM.acharNoTexto(nome, lista);
    if (a.length !== 1) fora.push(nome);
    await PM.registrar(a.length === 1 ? a[0].nome : nome, { dia: '2026-12-29', por: null, origem: 'lista inicial (data de referência)' });
  }
  const g = await PM.localizarGrupo();
  await setSetting(chave, new Date().toISOString());
  const d = await PM.planilhaPortao();
  await sendToSuggestionGroup(`🎥 *Controle do vídeo "portão no manual" ligado*\n` +
    `✅ ${d.feitos} de ${d.total} condomínios já têm o vídeo (os ${JA_TEM.length} da sua lista entraram com a data de hoje, 29/12). Faltam ${d.total - d.feitos}.\n\n` +
    (g.grupo ? `📥 Grupo dos vídeos: *${g.grupo.name}*. Vídeo enviado ali com o nome do condomínio na legenda → baixa com o dia e quem enviou. Eu só leio esse grupo, não escrevo nele.\n`
      : `⚠️ Não achei o grupo dos vídeos pelo nome${g.candidatos.length ? ` (candidatos: ${g.candidatos.join(' · ')})` : ''}. Mande aqui: *!portao grupo = Nome exato do grupo*\n`) +
    `🔔 Quando o vistoriador chegar a um condomínio sem vídeo, cobro no grupo dele (uma vez por dia por condomínio).\n` +
    `↩️ No grupo do próprio vistoriador eu confirmo a baixa; se o vídeo vier sem o nome do condomínio, peço o nome a ele. Desligar: *!portao retorno desligar*\n` +
    (fora.length ? `\n❔ Não achei no quadro de vistorias: ${fora.join(', ')} (ficaram registrados com o nome que você mandou).\n` : '') +
    `\nVer a situação: *!portao* · aba *Portão Manual* da planilha · comandos: *!portao ajuda*`);
}
