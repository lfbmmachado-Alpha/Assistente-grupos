import express from 'express';
import { config } from './config.js';
import { initDb, purgeOld } from './db.js';
import { handleWebhook } from './handler.js';
import { initKnowledge, aprender } from './knowledge.js';
import { initVisitas, alertaSemanal, rodarEnvios, conferenciaAutomatica } from './visitas.js';
import { initLeituras, rodarAvisosLeituras } from './leituras.js';
import { initDemandas, analisarPendencias, rodarPendencias } from './demandas.js';
import { initSugestoes } from './sugestoes.js';
import { rodarAnaliseSemanal } from './atendimento.js';
import { rodarDiario } from './diario.js';
import { revisaoPontual, correcaoLeituras1209, limparEditais1209, limpeza1211, limpeza1212, limpeza1214, trocarResponsaveis1209, reverVacuo1209, quadro1218, quadro1218b, reenviarCobranca1218, reenviarSemana1226, quadro1229, apuracao2h1229, releituraEquipe1229, apuracaoResposta1229, areas1229, leituraPedida1229, apontamentos1229, pauta1229, ametista1229, ajuste1229, ajuste1213, calibrar1229, calibrar1229b, calibrar1229c, calibrar1229d, portao1229, portador1220 } from './revisao.js';
import { initEstudo, verificarEstudos } from './estudo.js';
import { revisarTudo } from './pendencias.js';

const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/', (_req, res) => res.send('assistente-grupos ok'));
// Planilha Google: troca do responsável pela leitura feita na coluna "Responsável" da aba Leituras
app.post('/api/leituras/:token/responsavel', async (req, res) => {
  try {
    const { getSetting } = await import('./db.js');
    const tok = await getSetting('planilha_token');
    if (!tok || req.params.token !== tok) return res.sendStatus(401);
    const { condominio, responsavel } = req.body || {};
    if (!condominio || !responsavel) return res.status(400).json({ erro: 'condominio e responsavel' });
    const { definirResponsavel } = await import('./leituras.js');
    const c = await definirResponsavel(String(condominio), String(responsavel).trim());
    if (!c) return res.status(404).json({ erro: 'condomínio não encontrado' });
    console.log(`[leituras] responsável de ${c.nome} → ${responsavel} (pela planilha)`);
    res.json({ ok: true, condominio: c.nome, responsavel });
  } catch (e) { res.status(500).json({ erro: e.message }); }
});
// Planilha Google: vistorias de uma semana (relatório da semana em PDF). ?offset=0 atual, -1 passada…
app.get('/api/semana/:token', async (req, res) => {
  try {
    const { getSetting } = await import('./db.js');
    const tok = await getSetting('planilha_token');
    if (!tok || req.params.token !== tok) return res.sendStatus(401);
    const { painelVistorias } = await import('./visitas.js');
    res.json(await painelVistorias(Math.max(-52, Math.min(0, Number(req.query.offset) || 0))));
  } catch (e) { res.status(500).json({ erro: e.message }); }
});
// Planilha Google de idas: o Apps Script lê daqui (token próprio, gerado pelo !planilha)
app.get('/api/idas/:token', async (req, res) => {
  try {
    const { getSetting } = await import('./db.js');
    const tok = await getSetting('planilha_token');
    if (!tok || req.params.token !== tok) return res.sendStatus(401);
    const { planilhaIdas } = await import('./visitas.js');
    const { planilhaLeituras } = await import('./leituras.js');
    const { painelLeituras } = await import('./leituras.js');
    const { painelVistorias } = await import('./visitas.js');
    const painel = {
      vistorias: await painelVistorias().catch((e) => { console.error('[painel]', e.message); return null; }),
      leituras: await painelLeituras().catch((e) => { console.error('[painel]', e.message); return null; }),
    };
    const { planilhaPendencias } = await import('./demandas.js');
    const pendencias = await planilhaPendencias().catch((e) => { console.error('[planilha] pendências', e.message); return null; });
    const { planilhaAtendimento } = await import('./atendimento.js');
    const atendimento = await planilhaAtendimento(30).catch((e) => { console.error('[planilha] atendimento', e.message); return null; });
    const apuracao = await import('./apuracao.js').then((P) => P.planilhaApuracao()).catch((e) => { console.error('[planilha] apuração', e.message); return null; });
    const portao = await import('./portao.js').then((P) => P.planilhaPortao()).catch((e) => { console.error('[planilha] portão', e.message); return null; });
    res.json({ atualizado: new Date().toISOString(), idas: await planilhaIdas(), leituras: await planilhaLeituras().catch(() => null), painel, pendencias, atendimento, apuracao, portao });
  } catch (e) { res.status(500).json({ erro: e.message }); }
});

// Aceita /webhook/<token> e /webhook/<token>/<evento> (caso "Webhook by events" esteja ligado)
// Apuração de pendências: página com link privado (token próprio). Só leitura.
app.get('/apuracao/:token', async (req, res) => {
  try {
    const P = await import('./apuracao.js');
    if (!(await P.tokenValido(req.params.token))) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex, nofollow').type('html').send(await P.pagina());
  } catch (e) { res.status(500).send('Erro ao montar a relação.'); console.error('[apuração] página', e.message); }
});
app.post(['/webhook/:token', '/webhook/:token/:event'], (req, res) => {
  if (req.params.token !== config.webhookToken) return res.sendStatus(401);
  res.sendStatus(200); // responde na hora para a Evolution não reenviar
  const body = req.body || {};
  if (req.params.event && !body.event) body.event = req.params.event;
  handleWebhook(body).catch((err) => console.error('[webhook]', err));
});

await initDb();
await initKnowledge();
await initVisitas();
await initLeituras();
await initDemandas();
await initSugestoes();
await initEstudo();
{ const M = await import('./manual.js'); await M.initManual();
  // estudo geral das conversas: histórico inteiro uma vez 6 min depois do deploy; depois, só as mensagens novas, toda madrugada
  setTimeout(() => M.estudoInicial().catch((e) => console.error('[estudo geral]', e.message)), 6 * 60 * 1000);
  setInterval(() => M.rodarEstudoSemanal().catch((e) => console.error('[estudo geral]', e.message)), 10 * 60 * 1000); }

// LGPD: apaga mensagens mais antigas que RETENTION_DAYS, uma vez por dia
purgeOld(config.retentionDays).catch(() => {});
setInterval(() => purgeOld(config.retentionDays).catch((e) => console.error('[limpeza]', e.message)), 24 * 3600 * 1000);

// Aprendizado: extrai fatos novos das conversas a cada 3 horas (primeira rodada 10 min após iniciar)
const rodarAprendizado = () => aprender().catch((e) => console.error('[aprendizado]', e.message));
setTimeout(rodarAprendizado, 10 * 60 * 1000);
setInterval(rodarAprendizado, 3 * 3600 * 1000);

// Vistorias: na sexta às 12h envia os condomínios pendentes da semana
setInterval(() => alertaSemanal().catch((e) => console.error('[visita]', e.message)), 60 * 1000);
// Envios programados (ex.: relatório do Kesse no grupo dele às 19h)
setInterval(() => import('./direto.js').then((D) => D.rodarAcompanhamentos()).catch((e) => console.error('[direto]', e.message)), 60 * 1000);
setInterval(() => import('./direto.js').then((D) => D.rodarInsistencias()).catch((e) => console.error('[direto]', e.message)), 60 * 1000);
// posicionamento: compromissos com moradores (quem vai e quando) — confere o prazo e cobra a equipe, nunca o morador
setInterval(() => import('./posicao.js').then((P) => P.verificarCompromissos()).catch((e) => console.error('[posição]', e.message)), 5 * 60 * 1000);
setInterval(() => rodarEnvios().catch((e) => console.error('[envio]', e.message)), 60 * 1000);
// leituras: aviso da semana (segunda 07:30) e resumo diário (17:30) nos grupos dos líderes
setInterval(() => rodarAvisosLeituras().catch((e) => console.error('[leituras]', e.message)), 60 * 1000);
// Conferência automática das vistorias (18h40 todo dia; segunda 06h a semana anterior)
setInterval(() => conferenciaAutomatica().catch((e) => console.error('[conferência]', e.message)), 5 * 60 * 1000);

// Estudo: libera as sugestões dos condomínios que terminaram o período de estudo
setInterval(() => verificarEstudos().catch((e) => console.error('[estudo]', e.message)), 10 * 60 * 1000);

// Pendências: a cada hora revisa os grupos com pendências e mensagens novas (primeira rodada 2 min após iniciar)
const revisar = () => revisarTudo().catch((e) => console.error('[pendências]', e.message));
setTimeout(revisar, 2 * 60 * 1000);
setInterval(revisar, 60 * 60 * 1000);

// Fichas de pendência (piloto): lê os grupos a cada 30 min; relatório nos grupos COND. às 08:00 (seg–sáb)
const fichas = () => analisarPendencias().catch((e) => console.error('[pendências]', e.message));
setTimeout(fichas, 3 * 60 * 1000);
setInterval(fichas, 30 * 60 * 1000);
setInterval(() => rodarPendencias().catch((e) => console.error('[pendências]', e.message)), 60 * 1000);
// análise de atendimento: toda segunda 08:30 no grupo de sugestões
// vistorias do dia: 08:00 e 18:00 (seg–sex) nos grupos de cada colaborador + resumo geral
setInterval(() => rodarDiario().catch((e) => console.error('[diário]', e.message)), 60 * 1000);
// apuração contínua de pendências (ambiente separado): horários fixos + resumo das 18h no grupo de sugestões
setInterval(() => import('./apuracao.js').then((P) => P.rodarApuracao()).catch((e) => console.error('[apuração]', e.message)), 60 * 1000);
setInterval(() => rodarAnaliseSemanal().catch((e) => console.error('[atendimento]', e.message)), 60 * 1000);
// portão manual: vídeo que ficou sem o nome do condomínio → aviso no grupo de sugestões
setInterval(() => import('./portao.js').then((P) => P.varrerPortao()).catch((e) => console.error('[portão]', e.message)), 60 * 1000);

// revisão pontual das vistorias desta semana (uma vez, 3 min depois de subir)
setTimeout(() => revisaoPontual().catch((e) => console.error('[revisão]', e.message)), 3 * 60 * 1000);
setTimeout(() => correcaoLeituras1209().catch((e) => console.error('[leituras correção]', e.message)), 2 * 60 * 1000);
setTimeout(() => limparEditais1209().catch((e) => console.error('[editais]', e.message)), 150 * 1000);
setTimeout(() => limpeza1211().catch((e) => console.error('[limpeza1211]', e.message)), 200 * 1000);
setTimeout(() => limpeza1214().catch((e) => console.error('[limpeza1214]', e.message)), 180 * 1000);
setTimeout(() => limpeza1212().catch((e) => console.error('[limpeza1212]', e.message)), 220 * 1000);
setTimeout(() => quadro1218().catch((e) => console.error('[quadro1218]', e.message)), 110 * 1000);
setTimeout(() => quadro1218b().catch((e) => console.error('[quadro1218b]', e.message)), 130 * 1000);
setTimeout(() => import('./revisao.js').then((R) => R.iniciarApuracao1221()).catch((e) => console.error('[apuração] início', e.message)), 90 * 1000);
setTimeout(() => import('./revisao.js').then((R) => R.iniciarApuracao1221b()).catch((e) => console.error('[apuração] início b', e.message)), 150 * 1000);
setTimeout(() => portador1220().catch((e) => console.error('[portador1220]', e.message)), 150 * 1000);
setTimeout(() => reenviarCobranca1218().catch((e) => console.error('[reenvio1218]', e.message)), 170 * 1000);
setTimeout(() => reenviarSemana1226().catch((e) => console.error('[reenvio1226]', e.message)), 60 * 1000);
setTimeout(() => quadro1229().catch((e) => console.error('[quadro1229]', e.message)), 90 * 1000);
setTimeout(() => apuracao2h1229().catch((e) => console.error('[apuração 2h]', e.message)), 120 * 1000);
  setTimeout(() => releituraEquipe1229().catch((e) => console.error('[releitura]', e.message)), 90 * 1000);
  setTimeout(() => apuracaoResposta1229().catch((e) => console.error('[leitura resposta]', e.message)), 150 * 1000);
  setTimeout(() => areas1229().catch((e) => console.error('[áreas]', e.message)), 60 * 1000);
  setTimeout(() => leituraPedida1229().catch((e) => console.error('[leitura pedida]', e.message)), 45 * 1000);
  setTimeout(() => apontamentos1229().catch((e) => console.error('[apontamentos]', e.message)), 75 * 1000);
  setTimeout(() => pauta1229().catch((e) => console.error('[pauta]', e.message)), 200 * 1000);
  setTimeout(() => ametista1229().catch((e) => console.error('[ametista]', e.message)), 50 * 1000);
  setTimeout(() => ajuste1229().catch((e) => console.error('[ajuste]', e.message)), 100 * 1000);
  setTimeout(() => ajuste1213().catch((e) => console.error('[ajuste]', e.message)), 130 * 1000);
  setTimeout(() => calibrar1229().catch((e) => console.error('[calibrar]', e.message)), 40 * 1000);
  setTimeout(() => calibrar1229b().catch((e) => console.error('[calibrar b]', e.message)), 45 * 1000);
  setTimeout(() => calibrar1229c().catch((e) => console.error('[calibrar c]', e.message)), 50 * 1000);
  setTimeout(() => calibrar1229d().catch((e) => console.error('[calibrar d]', e.message)), 55 * 1000);
  setTimeout(() => portao1229().catch((e) => console.error('[portão 1229]', e.message)), 35 * 1000);
setTimeout(() => trocarResponsaveis1209().catch((e) => console.error('[quadro]', e.message)), 100 * 1000);
setTimeout(() => reverVacuo1209().catch((e) => console.error('[vácuo]', e.message)), 4 * 60 * 1000);

app.listen(config.port, () => console.log(`assistente-grupos ouvindo na porta ${config.port}`));
