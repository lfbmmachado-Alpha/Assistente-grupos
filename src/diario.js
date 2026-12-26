// Mensagens diárias de VISTORIAS no grupo de cada colaborador (COND. CARLOS, Condominios Kesse…):
//   08:00 (seg–sex): o que falta vistoriar na semana · 18:00 (seg–sex): o que foi feito no dia.
// 18:00 também vai um resumo geral da equipe no grupo "Falando com a Cheru" (configurável: !diario grupo = Nome).
import { pool, getSetting, setSetting } from './db.js';
import { sendText } from './evolution.js';
import { normalize } from './groups.js';
import { universo, semana, hora } from './visitas.js';

const q = (sql, p) => pool.query(sql, p);
const OFFSET = 3 * 3600 * 1000;
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const br = (d) => new Date(new Date(d).getTime() - OFFSET);
const dm = (d) => { const x = br(d); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}`; };
const ds = (d) => DIAS[br(d).getUTCDay()];

// grupo do colaborador: o ligado à mão nas leituras, ou o grupo chamado "COND. <NOME>" / "Condominios <Nome>"
export async function gruposPessoas(nomes) {
  let manual = {};
  try { manual = JSON.parse(await getSetting('leituras_grupos', '{}')); } catch {}
  const chats = (await q(`SELECT jid, name, kind FROM chats WHERE jid LIKE '%@g.us'`)).rows;
  const m = {};
  for (const p of nomes) {
    const k = normalize(p);
    if (manual[k]) { m[k] = { jid: manual[k].jid, nome: manual[k].nome }; continue; }
    const g = chats.find((c) => new RegExp(`^cond(ominios?)?\\s+${k}$`).test(normalize(c.name || '')));
    if (!g) continue;
    m[k] = { jid: g.jid, nome: g.name };
    if (g.kind !== 'interno') await q(`UPDATE chats SET kind = 'interno', condo_key = NULL, condo_name = NULL, manual = TRUE WHERE jid = $1`, [g.jid]);
  }
  return m;
}

// situação da semana e do dia, por colaborador (responsável do condomínio no quadro)
export async function dadosDia() {
  const { inicio, fim } = semana(0);
  const { itens, vistoriadores } = await universo();
  const vis = (await q(`SELECT * FROM visitas WHERE COALESCE(entrada, saida, ultima_atividade) >= $1 AND COALESCE(entrada, saida, ultima_atividade) < $2
                        ORDER BY COALESCE(entrada, saida, ultima_atividade)`, [inicio, fim])).rows;
  const hoje = dm(new Date());
  const ref = (v) => v.entrada || v.saida || v.ultima_atividade;
  const feitos = new Set(vis.filter((v) => v.tipo === 'ordinaria').map((v) => v.condo_key));
  const pessoas = vistoriadores.filter((n) => n && !/^sem /i.test(n)).map((nome) => {
    const meus = itens.filter((i) => i.vistoriador === nome);
    const chaves = new Set(meus.map((i) => i.condo_key).filter(Boolean));
    const nomeDe = (k) => meus.find((i) => i.condo_key === k)?.nome || k;
    const doDia = vis.filter((v) => chaves.has(v.condo_key) && dm(ref(v)) === hoje);
    const faixa = (v) => {
      if (v.origem === 'lista' || !v.entrada) return 'horário não informado';
      const s = v.saida ? `${hora(v.saida)}${v.saida_estimada ? '*' : ''}` : 'em andamento';
      return `${hora(v.entrada)} às ${s}`;
    };
    const quemFoi = (v) => (v.vistoriador && normalize(v.vistoriador) !== normalize(nome) ? ` · ${v.vistoriador}` : '');
    return {
      nome,
      total: meus.length,
      feitas: meus.filter((i) => i.condo_key && feitos.has(i.condo_key)).length,
      pendentes: meus.filter((i) => !(i.condo_key && feitos.has(i.condo_key))).map((i) => i.nome),
      hoje: doDia.filter((v) => v.tipo === 'ordinaria').map((v) => ({ nome: nomeDe(v.condo_key), linha: `• ${nomeDe(v.condo_key)} — ${faixa(v)}${quemFoi(v)}`, est: !!v.saida_estimada })),
      extras: doDia.filter((v) => v.tipo !== 'ordinaria').map((v) => ({ linha: `• ${nomeDe(v.condo_key)} — ${faixa(v)}${v.motivo ? ` · ${v.motivo}` : ''}${quemFoi(v)}`, est: !!v.saida_estimada })),
    };
  });
  return { inicio, fimSemana: new Date(fim.getTime() - 86400000), pessoas }; // semana mostrada de domingo a sábado
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

export function textoManha(p, d) {
  const faltam = p.total - p.feitas;
  return `☀️ *Bom dia, ${p.nome}!*\n` +
    `Vistorias da semana (${dm(d.inicio)} a ${dm(d.fimSemana)}): ✅ *${p.feitas} de ${p.total}* feitas · ${faltam ? `faltam ${faltam}` : 'todas feitas 🎉'}\n\n` +
    (faltam ? `📅 *Ainda falta vistoriar*\n${p.pendentes.join(' · ')}\n\n` +
      `_Ao chegar no condomínio, avise no grupo dele (foto ou "cheguei") que a IA registra entrada e saída._\n\n` : '') +
    `Bom trabalho hoje! 💪`;
}

export function textoTarde(p) {
  const agora = new Date();
  const faltam = p.total - p.feitas;
  const semana = `📊 *Semana:* ${p.feitas} de ${p.total} (${pct(p.feitas, p.total)}%) · ${faltam ? `faltam ${faltam}` : 'todas feitas 🎉'}`;
  const pend = faltam ? `\n\n📅 *Ainda falta vistoriar (${p.pendentes.length})*\n${[...p.pendentes].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR')).join(' · ')}` : '';
  if (!p.hoje.length && !p.extras.length) {
    return `🌙 *Resumo do dia — ${p.nome}* · ${ds(agora)} ${dm(agora)}\n\nHoje não registramos nenhuma vistoria sua.\n\n${semana}${pend}`;
  }
  const est = [...p.hoje, ...p.extras].some((x) => x.est);
  return `🌙 *Resumo do dia — ${p.nome}* · ${ds(agora)} ${dm(agora)}\n\n` +
    (p.hoje.length ? `✅ *Vistorias de hoje (${p.hoje.length})*\n${p.hoje.map((x) => x.linha).join('\n')}\n\n` : '') +
    (p.extras.length ? `➕ *Idas extras de hoje (${p.extras.length})*\n${p.extras.map((x) => x.linha).join('\n')}\n\n` : '') +
    `${semana}${pend}\n\nObrigado pelo dia! 👏` +
    (est ? `\n_* saída estimada (10 min após a última mensagem)_` : '');
}

// Resumo geral (Falando com a Cheru): as idas do dia por CONDOMÍNIO (ordem alfabética), com quem foi e o horário
export async function textoGeral(d) {
  const agora = new Date();
  const hoje = new Date(Date.UTC(br(agora).getUTCFullYear(), br(agora).getUTCMonth(), br(agora).getUTCDate()) + OFFSET);
  const amanha = new Date(hoje.getTime() + 86400000);
  let leit = 0;
  try { leit = (await q(`SELECT COUNT(*)::int AS n FROM leituras WHERE criado_em >= $1 AND origem = 'grupo'`, [hoje])).rows[0].n; } catch {}
  const { itens } = await universo();
  const nomeDe = (v) => itens.find((i) => i.condo_key === v.condo_key)?.nome || v.condo_nome || v.condo_key;
  const vis = (await q(`SELECT * FROM visitas WHERE COALESCE(entrada, saida, ultima_atividade) >= $1 AND COALESCE(entrada, saida, ultima_atividade) < $2`,
    [hoje, amanha])).rows;
  const faixa = (v) => (v.origem === 'lista' || !v.entrada ? 'horário não informado'
    : `${hora(v.entrada)} às ${v.saida ? `${hora(v.saida)}${v.saida_estimada ? '*' : ''}` : 'em andamento'}`);
  const quem = (v) => (v.vistoriador || 'Equipe').split(' ')[0];
  const t0 = (v) => new Date(v.entrada || v.saida || v.ultima_atividade).getTime();
  const vist = vis.filter((v) => v.tipo === 'ordinaria');
  const extras = vis.filter((v) => v.tipo !== 'ordinaria');
  // por quem REALIZOU: cada pessoa com a lista de condomínios do dia, na ordem em que foi
  const pessoas = [...new Set(vis.map(quem))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const blocos = pessoas.map((p) => {
    const v = vist.filter((x) => quem(x) === p).sort((a, b) => t0(a) - t0(b));
    const e = extras.filter((x) => quem(x) === p).sort((a, b) => t0(a) - t0(b));
    return `👷 *${p}* — ${v.length} vistoria(s)${e.length ? ` + ${e.length} ida(s) extra(s)` : ''}\n` +
      v.map((x) => `• ${nomeDe(x)} — ${faixa(x)}`).join('\n') + (v.length && e.length ? '\n' : '') +
      e.map((x) => `➕ ${nomeDe(x)} — ${faixa(x)}${x.motivo ? ` · ${x.motivo}` : ''}`).join('\n');
  });
  const tot = d.pessoas.reduce((t, p) => t + p.total, 0), feitas = d.pessoas.reduce((t, p) => t + p.feitas, 0);
  const est = vis.some((v) => v.saida_estimada);
  return `📋 *Resumo do dia — equipe* · ${ds(agora)} ${dm(agora)}\n` +
    `✅ Vistorias hoje: *${vist.length}* · ➕ idas extras: ${extras.length} · 📏 leituras registradas: ${leit}\n\n` +
    (blocos.length ? `${blocos.join('\n\n')}\n\n` : 'Nenhuma ida registrada hoje.\n\n') +
    `📊 *Semana:* ${feitas} de ${tot} (${pct(feitas, tot)}%) · faltam ${tot - feitas}` +
    faltando(d) +
    (est ? `\n_* saída estimada (10 min após a última mensagem)_` : '');
}

// quais condomínios ainda não tiveram a vistoria da semana, por responsável
function faltando(d) {
  const com = d.pessoas.filter((p) => p.pendentes.length).sort((a, b) => b.pendentes.length - a.pendentes.length);
  if (!com.length) return '\n\n🎉 Todos os condomínios da semana já foram vistoriados.';
  const ord = (l) => [...l].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR'));
  return `\n\n📅 *Falta vistoriar nesta semana (${com.reduce((t, p) => t + p.pendentes.length, 0)})*\n` +
    com.map((p) => `👤 *${p.nome}* (${p.pendentes.length}): ${ord(p.pendentes).join(' · ')}`).join('\n');
}

export async function grupoGeral() {
  const nome = await getSetting('diario_grupo_geral', 'Falando com a Cheru');
  const chats = (await q(`SELECT jid, name, kind FROM chats WHERE jid LIKE '%@g.us'`)).rows;
  const alvo = normalize(nome);
  const g = chats.find((c) => normalize(c.name || '') === alvo) || chats.find((c) => normalize(c.name || '').includes(alvo));
  if (g && g.kind !== 'interno') await q(`UPDATE chats SET kind = 'interno', condo_key = NULL, condo_name = NULL, manual = TRUE WHERE jid = $1`, [g.jid]);
  return g || null;
}

export async function enviarGeral() {
  const g = await grupoGeral();
  if (!g) return null;
  await sendText(g.jid, await textoGeral(await dadosDia()));
  return g.name;
}

export async function enviarDiario(tipo, { so = null } = {}) {
  const d = await dadosDia();
  const grupos = await gruposPessoas(d.pessoas.map((p) => p.nome));
  let n = 0;
  for (const p of d.pessoas) {
    if (so && normalize(so) !== normalize(p.nome)) continue;
    const g = grupos[normalize(p.nome)];
    if (!g) continue;
    await sendText(g.jid, tipo === 'manha' ? textoManha(p, d) : textoTarde(p));
    n++;
  }
  if (tipo === 'tarde' && !so) {
    const g = await grupoGeral();
    if (g) { await sendText(g.jid, await textoGeral(d)); n++; }
  }
  return n;
}

// SEXTA-FEIRA, de hora em hora: quais condomínios ainda faltam vistoriar na semana — lista geral no grupo geral (12h às 17h) e,
// vistoriador por vistoriador, a lista de cada um no grupo dele (14h, 15h, 16h e 17h). Às 18h não repete: os resumos do dia já trazem a lista.
// De segunda a quinta não há lembrete de hora em hora: a lista vai só no resumo do fim do dia, no grupo geral. Desligar: !diario faltando desligar
export function textoFaltando(d) {
  const agora = new Date();
  const tot = d.pessoas.reduce((t, p) => t + p.total, 0), feitas = d.pessoas.reduce((t, p) => t + p.feitas, 0);
  return `⏰ *Vistorias da semana — ${hora(agora)}* · ${ds(agora)} ${dm(agora)}\n` +
    `✅ ${feitas} de ${tot} (${pct(feitas, tot)}%) · faltam *${tot - feitas}*` + faltando(d);
}
// lembrete de um vistoriador: só os condomínios dele que ainda faltam
export function textoFaltandoPessoa(p) {
  const agora = new Date();
  const ord = [...p.pendentes].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR'));
  return `⏰ *${p.nome}, vistorias da semana — ${hora(agora)}*\n` +
    `✅ ${p.feitas} de ${p.total} (${pct(p.feitas, p.total)}%) · faltam *${p.pendentes.length}*\n\n` +
    `📅 *Ainda falta vistoriar*\n${ord.map((n) => `• ${n}`).join('\n')}`;
}
// Envia a lista geral no grupo geral e, vistoriador por vistoriador, a lista de cada um no grupo dele (só quem ainda tem pendência).
export async function enviarFaltando({ individuais = true, so = null, geral = true } = {}) {
  const d = await dadosDia();
  // so = ['Kesse', 'Carlos'] → reenvia só no grupo dessas pessoas (sem o grupo geral)
  const alvo = so && so.length ? so.map((x) => normalize(x)) : null;
  const g = alvo || !geral ? null : await grupoGeral();
  if (g) await sendText(g.jid, textoFaltando(d));
  let n = 0;
  if (individuais) {
    const grupos = await gruposPessoas(d.pessoas.map((p) => p.nome));
    for (const p of d.pessoas) {
      const gp = grupos[normalize(p.nome)];
      if (alvo && !alvo.includes(normalize(p.nome))) continue;
      if (!gp || !p.pendentes.length) continue;
      await sendText(gp.jid, textoFaltandoPessoa(p));
      n++;
    }
  }
  if (alvo) return n ? `${n} vistoriador(es)` : '';
  return g ? `${g.name}${individuais ? ` + ${n} vistoriador(es)` : ''}` : (n ? `${n} vistoriador(es)` : null);
}

export async function rodarDiario() {
  const x = br(new Date());
  const dow = x.getUTCDay();
  if (dow < 1 || dow > 5) return; // segunda a sexta
  const min = x.getUTCHours() * 60 + x.getUTCMinutes();
  const dia = x.toISOString().slice(0, 10);
  const [hm, mm] = (await getSetting('diario_hora_manha', '08:00')).split(':').map(Number);
  const [ht, mt] = (await getSetting('diario_hora_tarde', '18:00')).split(':').map(Number);
  if (min >= hm * 60 + mm && min < 12 * 60 && !(await getSetting(`diario_m_${dia}`))) {
    await setSetting(`diario_m_${dia}`, '1');
    console.log(`[diário] manhã: ${await enviarDiario('manha')} grupo(s)`);
  }
  // lembrete de hora em hora do que falta (12h, 13h, ... até a hora anterior ao resumo do fim do dia)
  const h = x.getUTCHours();
  if (dow === 5 && h >= 12 && h * 60 < ht * 60 + mt && x.getUTCMinutes() < 10 && (await getSetting('diario_faltando', 'sim')) !== 'nao' && (await getSetting('diario_f_ultimo')) !== `${dia}-${h}`) {
    await setSetting('diario_f_ultimo', `${dia}-${h}`);
    // grupo geral: 12h às 17h · grupo de cada vistoriador: só 14h, 15h, 16h e 17h
    console.log(`[diário] faltando ${h}h: ${await enviarFaltando({ individuais: h >= 14 })}`);
  }
  if (min >= ht * 60 + mt && !(await getSetting(`diario_t_${dia}`))) {
    await setSetting(`diario_t_${dia}`, '1');
    console.log(`[diário] fim do dia: ${await enviarDiario('tarde')} grupo(s)`);
  }
}
