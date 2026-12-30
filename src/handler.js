import { AUTOMATICA, daIA } from './auditoria.js';
import { config } from './config.js';
import {
  getSetting, setSetting, getChat, upsertChat, saveMessage, linkContact, contactCondo,
  recentMessages, messagesSince, chatsOfCondo, markPending, resolveById, resolveChat, listCondos,
} from './db.js';
import { sentIds, fetchGroupName, getMediaBase64 } from './evolution.js';
import { getMode, getList, sendToSuggestionGroup, truncate, isEquipe, formatarSugestao, digitos } from './util.js';
import { resolver, resolutivoLigado } from './resolver.js';
import { classifyGroup, unificar } from './groups.js';
import { parseMessage } from './parse.js';
import { analisar, transcrever } from './gemini.js';
import { handleCommand } from './commands.js';
import { registrarExemplo, exemplosPara, fatosDo, docsDo } from './knowledge.js';
import { processarVisita, vistoriadorPeloNome, AVISO_VISITA, assinatura } from './visitas.js';
import { situacaoEstudo } from './estudo.js';
import { tratarResposta, perguntarNaoIdentificados, respostaVinculos } from './identificar.js';
import { conversar, registrarConversa } from './consulta.js';
import { talvezRefinar, registrarSugestao, registrarEnviado } from './sugestoes.js';
import { aprenderEquipePelaAssinatura, revisarEmBreve } from './pendencias.js';
import { registrarLista } from './leituras.js';

// ---------- entrada do webhook ----------
export async function handleWebhook(body) {
  if (!body) return;
  const evento = String(body.event || '').toLowerCase().replace(/_/g, '.');

  if (evento === 'connection.update') {
    console.log('[conexão]', JSON.stringify(body.data || {}).slice(0, 200));
    return;
  }
  // edição de mensagem: algumas versões da Evolution mandam como evento próprio
  if (evento !== 'messages.upsert' && evento !== 'messages.edited') return;
  if (body.instance && body.instance !== config.instance) return;

  const itens = Array.isArray(body.data) ? body.data : [body.data];
  for (const d of itens) {
    try {
      await processar(d);
    } catch (e) {
      console.error('[mensagem]', e.message);
    }
  }
}

async function processar(d) {
  const msg = parseMessage(d);
  if (!msg || sentIds.has(msg.id)) return;

  // Mensagem editada: só interessa no grupo de controle de leituras (a lista costuma ser editada
  // para incluir a data da leitura). Nos condomínios a edição não gera sugestão nem ida de novo.
  if (msg.editado) {
    // grupo Portão Manual: legenda do vídeo editada para incluir o nome do condomínio
    if (msg.isGroup && msg.chatJid === (await getSetting('portao_grupo'))) {
      await import('./portao.js').then((P) => P.tratarEdicao(msg)).catch((e) => console.error('[portão]', e.message));
      return;
    }
    if (!msg.fromMe && msg.chatJid === (await getSetting('leituras_grupo_controle'))) {
      if (/\d{1,2}[\/.-]\d{1,2}/.test(msg.text)) await setSetting('leituras_ultima_lista', msg.text).catch(() => {});
      const r = await registrarLista(msg.text).catch((e) => { console.error('[leituras]', e.message); return null; });
      if (r) console.log(`[leituras] lista editada: ${r.linhas} linha(s), ${r.novas} leitura(s) nova(s)`);
    }
    return;
  }

  const suggestionGroup = await getSetting('suggestion_group');

  await aprenderEquipePelaAssinatura(msg).catch(() => {});
  msg.equipe = await isEquipe(msg);

  // Comandos começam com "!". Só a equipe usa; a exceção é o primeiro !aqui (cadastra você).
  if (msg.text.startsWith('!')) {
    const primeiroAqui = !suggestionGroup && msg.isGroup && /^!aqui\b/i.test(msg.text);
    if (msg.equipe || primeiroAqui) {
      if (await handleCommand(msg, suggestionGroup)) return;
    }
  }
  // O grupo de sugestões nunca é analisado; ali só tratamos as respostas às perguntas de identificação
  if (msg.chatJid === suggestionGroup) {
    if (!msg.equipe) {
      // quem está no grupo de sugestões é da equipe Alpha: passa a ser reconhecido (e respondido)
      // (o grupo é só da equipe: toda mensagem dele é respondida, mesmo sem conseguir ler o número)
      const ids = [digitos(msg.authorJid), digitos(msg.authorAlt)].filter(Boolean);
      if (ids.length) {
        let auto = [];
        try { auto = JSON.parse(await getSetting('equipe_auto', '[]')); } catch {}
        await setSetting('equipe_auto', JSON.stringify([...new Set([...auto, ...ids])]));
      }
      msg.equipe = true;
      console.log(`[equipe] ${msg.authorName || ids[0]} reconhecido pelo grupo de sugestões`);
      if (msg.text.startsWith('!') && (await handleCommand(msg, suggestionGroup))) return;
    }
    // Vídeo do portão no manual enviado AQUI pelo gestor (pedido do Luiz, 30/12/2026): vai para o acervo do Dropbox.
    // O nome do condomínio vem na legenda; se faltar, basta responder ao vídeo com o nome. Quem já tem baixa mantém a data.
    try {
      const P = await import('./portao.js');
      const video = P.ehVideo(msg);
      if (video || (msg.quotedId && !msg.text.startsWith('!') && (await P.videoPendente(msg.quotedId)))) {
        if (msg.fromMe) { await new Promise((r) => setTimeout(r, 2000)); if (sentIds.has(msg.id)) return; } // vídeo enviado pelo próprio sistema
        const r = await P.tratarMensagemGrupo(msg, { acervo: true });
        console.log(`[recebida] sugestões (vídeo do portão) → ${r?.tipo || 'erro'}: ${msg.text.slice(0, 60).replace(/\n/g, ' ')}`);
        if (r?.tipo === 'baixa') {
          const nomes = (r.itens || []).map((i) => i.nome).join(', ');
          const { conectado } = await import('./dropbox.js');
          await sendToSuggestionGroup((await conectado())
            ? `✅ *Portão no manual:* recebi o vídeo de *${nomes}*. Estou guardando no Dropbox.`
            : `⚠️ *Portão no manual:* registrei o vídeo de *${nomes}*, mas o Dropbox não está conectado, então ele *não foi guardado*. Mande *!dropbox* para ver como conectar.`);
        } else if (r?.tipo === 'pendente') {
          await P.marcarAvisado(msg.id);
          await sendToSuggestionGroup('❔ *Portão no manual:* não reconheci o condomínio. *Responda a este vídeo* com o nome do condomínio (ou mande de novo com o nome na legenda).');
        } else if (r?.tipo === 'nada' && !video) {
          await sendToSuggestionGroup(`❔ *Portão no manual:* não reconheci nenhum condomínio em "${truncate(msg.text, 60)}". Responda ao vídeo com o nome como está na lista (*!portao* mostra).`);
        }
        return;
      }
    } catch (e) { console.error('[portão] vídeo no grupo de sugestões', e.message); } // falha aqui não pode parar o grupo de sugestões
    if (msg.fromMe) {
      // Mensagem do próprio número da IA: pode ser você digitando no aparelho dela, ou uma resposta do sistema.
      // As do sistema começam com emoji; espera um pouco para o id de envio ser registrado e confere de novo.
      if (!/^[\p{L}\p{N}"'(¿?]/u.test(msg.text.trim())) return;
      await new Promise((r) => setTimeout(r, 2000));
      if (sentIds.has(msg.id)) return;
    }
    try {
      if (msg.audio) {
        // pergunta por áudio: transcreve antes
        const midia = msg.base64 ? { base64: msg.base64, mimetype: msg.audio.mimetype } : await getMediaBase64(msg.key);
        const t = midia?.base64 ? await transcrever(midia.base64, midia.mimetype || msg.audio.mimetype) : '';
        if (!t) return;
        msg.text = t;
        await sendToSuggestionGroup(`🎤 _Entendi:_ ${t}`);
      }
      // resposta (citação) a uma tarefa de compromisso com moradores que veio para cá (urgência, ou sem grupo da equipe): novo dia ou resultado
      if (msg.quotedId) {
        const POS = await import('./posicao.js');
        const c = (await POS.ligado()) ? await POS.tarefaCitada(msg.quotedId).catch(() => null) : null;
        if (c && (await POS.tratarRespostaTarefa(msg, c)) !== 'outro') return;
      }
      // resposta (citação) a uma sugestão: reescreve conforme o pedido e aprende se for preferência geral
      if ((msg.quotedId || msg.quotedText) && (await talvezRefinar(msg))) return;
      if (await tratarResposta(msg)) return;
      if (await respostaVinculos(msg.text)) return;
      // Conversa livre: qualquer mensagem sua (sem "!") vira pergunta para a IA
      if (msg.text.trim().length < 3 || /^\[(imagem|vídeo|documento)\]$/.test(msg.text.trim())) {
        console.log(`[conversa] ignorada (curta ou mídia sem texto): ${msg.text.slice(0, 40)}`);
        return;
      }
      console.log(`[conversa] pergunta: ${msg.text.slice(0, 80)}`);
      // números da apuração (chamados por profissional e por condomínio) só entram na conversa quando quem pergunta é gestor
      const adm = await getList('admins');
      const gestor = msg.fromMe || [msg.authorJid, msg.authorAlt].map((j) => digitos(j)).filter(Boolean).some((i) => adm.includes(i));
      // contagem de chamados ("quantos chamados para o Carlos?", "qual condomínio abriu mais?"): a conta responde na hora, sem passar pelo modelo
      if (gestor) {
        const direta = await (await import('./indicadores.js')).respostaDireta(msg.text).catch((e) => { console.error('[conversa] chamados', e.message); return null; });
        if (direta) { await sendToSuggestionGroup(direta); await registrarConversa(msg.text, direta).catch(() => {}); console.log('[conversa] respondida pela contagem de chamados'); return; }
      }
      await sendToSuggestionGroup('🔎 Analisando…');
      const r = await conversar(msg.text, { gestor });
      console.log(`[conversa] respondida (${r.total} condomínio(s))`);
      await sendToSuggestionGroup(`🤖 ${r.resposta}`);
    } catch (e) {
      console.error('[conversa]', e.message);
      await sendToSuggestionGroup(`❌ Não consegui responder agora: ${e.message}`);
    }
    return;
  }

  const chat = await garantirChat(msg);
  if (!chat) return;

  // Posicionamento: alguém da equipe respondeu (citando) a uma tarefa de compromisso com moradores → novo dia ou resultado.
  // Só vale em grupo interno (grupo do vistoriador, grupo de chamados, grupo de sugestões): é onde as tarefas são enviadas.
  if (msg.isGroup && msg.quotedId && !msg.text.startsWith('!')) {
    try {
      const POS = await import('./posicao.js');
      const c = (await POS.ligado()) ? await POS.tarefaCitada(msg.quotedId) : null;
      if (c) {
        const r = await POS.tratarRespostaTarefa(msg, c);
        console.log(`[recebida] interno "${chat.name || msg.chatJid}" (resposta a compromisso #${c.id}) → ${r}: ${msg.text.slice(0, 60).replace(/\n/g, ' ')}`);
        if (r !== 'outro') return;
      }
    } catch (e) { console.error('[posição] resposta à tarefa', e.message); } // falha aqui nunca pode parar a leitura dos grupos
  }

  // Grupo interno "Portão Manual": vídeo de como colocar o portão no manual → baixa no controle. A IA só lê esse grupo
  // (não é condomínio: não gera sugestão, ida nem pendência, e nada é respondido nele).
  if (msg.isGroup) {
    let P = null, ehPortao = false;
    try { P = await import('./portao.js'); ehPortao = await P.ehGrupoPortao(msg.chatJid, chat); }
    catch (e) { console.error('[portão]', e.message); } // falha aqui nunca pode parar a leitura dos outros grupos
    let ehAcervo = false; try { ehAcervo = !!P && !ehPortao && (await P.ehGrupoAcervo(msg.chatJid)); } catch {}
    if (ehAcervo) { // grupo só do gestor com a IA: vídeos antigos para o acervo (sem cobrança, sem confirmação a vistoriador)
      const r = await P.tratarMensagemGrupo(msg, { acervo: true }).catch((e) => { console.error('[portão] acervo', e.message); return null; });
      console.log(`[recebida] interno (acervo do portão) → ${r?.tipo || 'erro'}: ${msg.text.slice(0, 60).replace(/\n/g, ' ')}`);
      return;
    }
    if (ehPortao) {
      const r = await P.tratarMensagemGrupo(msg).catch((e) => { console.error('[portão]', e.message); return null; });
      console.log(`[recebida] interno "${chat.name || msg.chatJid}" (portão manual) → ${r?.tipo || 'erro'}: ${msg.text.slice(0, 60).replace(/\n/g, ' ')}`);
      return;
    }
  }

  // Grupo de controle de leituras: lê a lista de leituras feitas (não é condomínio, não gera sugestão)
  if (msg.chatJid === (await getSetting('leituras_grupo_controle'))) {
    if (!msg.fromMe) {
      if (/\d{1,2}[\/.-]\d{1,2}/.test(msg.text)) await setSetting('leituras_ultima_lista', msg.text).catch(() => {});
      const r = await registrarLista(msg.text).catch((e) => { console.error('[leituras]', e.message); return null; });
      if (r) console.log(`[leituras] lista recebida: ${r.linhas} linha(s), ${r.novas} leitura(s) nova(s)`);
    }
    return;
  }

  // Grupo de TESTE da resposta direta (!direto teste Nome): quem é da equipe escreve ali fazendo papel de morador,
  // então as mensagens deles são tratadas como de morador (e não contam como vistoria nem como resposta da Alpha).
  const grupoTeste = msg.isGroup && chat.kind === 'moradores' && !!chat.condo_key && !msg.fromMe && !msg.text.startsWith('!') &&
    (await getList('direto_teste')).includes(chat.condo_key);
  if (grupoTeste) msg.equipe = false;

  // Condomínio da conversa
  let condoKey = chat.condo_key;
  if (chat.kind === 'privado' && !condoKey) {
    condoKey = await contactCondo([msg.chatJid, msg.authorJid, msg.authorAlt]);
    if (condoKey) {
      // grava o vínculo no privado, com o nome do condomínio
      const ref = (await chatsOfCondo(condoKey)).find((c) => c.kind !== 'privado');
      await upsertChat({ jid: msg.chatJid, kind: 'privado', condo_key: condoKey, condo_name: ref?.condo_name });
      Object.assign(chat, { condo_key: condoKey, condo_name: ref?.condo_name || chat.condo_name });
    }
  }
  const ok = grupoTeste || (await permitido(chat, condoKey));
  // Controle de vistorias: mensagens da equipe em QUALQUER grupo de condomínio (independe do modo teste)
  // equipe reconhecida, ou nome do WhatsApp igual ao de um vistoriador do quadro (a IA confirma pelo conteúdo)
  // mensagem escrita À MÃO no telefone da Alpha e assinada por um vistoriador do quadro também conta ("Att Samuel *Alpha Administradora*")
  const assinadaPorVistoriador = !!(await vistoriadorPeloNome(assinatura(msg.text) || ''));
  const ehVisita = !grupoTeste && msg.isGroup && (!msg.fromMe || assinadaPorVistoriador) && !!condoKey && chat.kind !== 'outro' &&
    (msg.equipe || assinadaPorVistoriador || AVISO_VISITA.test(msg.text) || !!(await vistoriadorPeloNome(msg.authorName)));
  console.log(`[recebida] ${chat.kind} "${chat.name || msg.chatJid}" condo=${condoKey || '-'} equipe=${msg.equipe} ${ok ? 'MONITORADO' : ehVisita ? 'só vistoria' : 'ignorado'}: ${msg.text.slice(0, 60).replace(/\n/g, ' ')}`);
  // Grupos de condomínio (mesmo fora do teste) sempre têm as mensagens guardadas: a conferência de vistorias precisa delas
  const grupoCondo = msg.isGroup && !!condoKey && ['moradores', 'sindico', 'conselho'].includes(chat.kind) &&
    !(await getList('ignored_condos')).includes(condoKey);
  if (!ok && !ehVisita && !grupoCondo) return; // fora do teste / ignorado

  if (msg.audio) {
    try {
      const midia = msg.base64 ? { base64: msg.base64, mimetype: msg.audio.mimetype } : await getMediaBase64(msg.key);
      if (!midia?.base64) throw new Error('áudio sem conteúdo');
      const texto = await transcrever(midia.base64, midia.mimetype || msg.audio.mimetype);
      if (texto) msg.text = `🎤 (áudio) ${texto}`;
      console.log(`[áudio] transcrito (${msg.audio.segundos}s): ${msg.text.slice(0, 80)}`);
    } catch (e) {
      console.error('[áudio] falha na transcrição:', e.message);
    }
  }

  if (ehVisita) {
    await processarVisita({ ...chat, condo_key: condoKey }, condoKey, msg).catch((e) => console.error('[visita]', e.message));
  }
  // morador diz que o portão não abre → vídeo "portão no manual" do condomínio no grupo da equipe (Sindicância geral)
  if (grupoCondo && !msg.equipe && !msg.fromMe && chat.kind === 'moradores') import('./portao.js').then((P) => P.talvezEnviarVideo(chat, condoKey, msg)).catch((e) => console.error('[portão] envio', e.message));
  if (!ok) {
    if (grupoCondo) await saveMessage({ ...msg, fromMe: msg.equipe, kind: chat.kind }).catch(() => {});
    return;
  }

  const nova = await saveMessage({ ...msg, fromMe: msg.equipe, kind: chat.kind });
  if (!nova) return; // duplicada

  // Quem fala no grupo de moradores fica ligado àquele condomínio (serve para os privados)
  if (chat.kind === 'moradores' && !msg.equipe) {
    await linkContact(msg.authorJid, msg.authorName, condoKey);
    await linkContact(msg.authorAlt, msg.authorName, condoKey);
  }

  const estudo = await situacaoEstudo(condoKey);

  if (msg.equipe) {
    // A resposta da equipe vira exemplo de estilo (antes de fechar a pendência)
    await registrarExemplo({ ...chat, condo_key: condoKey }, msg, { emEstudo: estudo.estudando }).catch((e) => console.error('[aprendizado]', e.message));
    await registrarEnviado(msg.chatJid, msg.text).catch(() => {});
    // A equipe respondeu: fecha a pendência citada, ou todas da conversa privada
    if (msg.quotedId) await resolveById(msg.quotedId);
    if (chat.kind === 'privado') await resolveChat(msg.chatJid);
    else revisarEmBreve(msg.chatJid); // a IA vê quais pendências essa resposta tratou, mesmo sem citação
    cancelarAnalise(msg.chatJid, chat.kind === 'privado');
    return;
  }

  if (estudo.estudando) {
    console.log(`[estudo] "${chat.name}" em estudo até ${estudo.fim.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}: só aprendendo`);
    return;
  }

  // grupos com resposta direta: espera curta (o morador está aguardando no grupo); nos demais, a espera normal
  let espera = config.debounceSeconds;
  try { const { diretoLigado } = await import('./direto.js'); if (await diretoLigado({ ...chat, condo_key: condoKey })) espera = Number(await getSetting('direto_espera', '20')) || 20; } catch {}
  agendarAnalise(msg, { ...chat, condo_key: condoKey }, espera);
  console.log(`[fila] "${chat.name}" análise em ${espera}s`);
}

async function garantirChat(msg) {
  let chat = await getChat(msg.chatJid);
  if (msg.isGroup) {
    if (!chat) {
      const name = await fetchGroupName(msg.chatJid);
      const existentes = (await listCondos()).map((c) => ({ condo_key: c.condo_key, condo_name: c.condo_name }));
      await upsertChat({ jid: msg.chatJid, name, ...unificar(classifyGroup(name), existentes) });
      chat = await getChat(msg.chatJid);
      if (chat?.kind === 'outro') perguntarNaoIdentificados().catch((e) => console.error('[identificar]', e.message));
    }
  } else if (!chat || (!msg.equipe && msg.authorName && chat.name !== msg.authorName)) {
    await upsertChat({ jid: msg.chatJid, name: msg.equipe ? null : msg.authorName, kind: 'privado' });
    chat = await getChat(msg.chatJid);
  }
  return chat;
}

async function permitido(chat, condoKey) {
  if (chat.kind === 'outro' || !condoKey) return false; // grupos fora do padrão e privados sem vínculo
  const ignorados = await getList('ignored_condos');
  if (ignorados.includes(condoKey)) return false;
  if ((await getMode()) === 'teste') {
    const teste = await getList('test_condos');
    return teste.includes(condoKey);
  }
  return true;
}

// ---------- análise com espera (debounce) ----------
// Espera a pessoa parar de escrever e analisa a sequência de mensagens de uma vez.
const pendentesPorChat = new Map(); // chatJid -> { timer, msgs, chat }

function agendarAnalise(msg, chat, espera = config.debounceSeconds) {
  const atual = pendentesPorChat.get(msg.chatJid) || { msgs: [], chat };
  clearTimeout(atual.timer);
  atual.msgs.push(msg);
  atual.chat = chat;
  atual.timer = setTimeout(() => {
    pendentesPorChat.delete(msg.chatJid);
    executarAnalise(atual.chat, atual.msgs).catch((e) => { console.error('[análise]', e.message); desfecho(atual.chat?.jid, 'erro na análise', e.message); });
  }, espera * 1000);
  pendentesPorChat.set(msg.chatJid, atual);
}

function cancelarAnalise(chatJid, cancelar) {
  // No privado, se você já respondeu antes da análise, não precisa notificar
  if (!cancelar) return;
  const atual = pendentesPorChat.get(chatJid);
  if (atual) { clearTimeout(atual.timer); pendentesPorChat.delete(chatJid); }
}

// Pedido do Luiz (29/12/2026): se um colaborador da Alpha está conversando no grupo, a IA não cria resposta "para não ficar no vácuo".
// "Conversando" = mensagem de gente da equipe (não da IA nem aviso automático) nos últimos N minutos antes da mensagem analisada.
export function equipeConversando(msgs, refTs, minutos) {
  if (!(minutos > 0)) return false;
  return msgs.some((m) => {
    const t = new Date(m.ts).getTime();
    return m.from_me && !daIA(m) && !AUTOMATICA.test(m.text || '') && t <= refTs && refTs - t <= minutos * 60000;
  });
}

// Desfecho de cada análise, por grupo: é o que o comando !porque mostra ("por que não veio sugestão?")
const desfecho = (jid, r, d) => { import('./porque.js').then((P) => P.anotar(jid, r, d)).catch(() => {}); return { r, d: d || '' }; };

// opc.semDireto: só gera sugestão (reanálise pedida pelo gestor) — não responde no grupo nem dá retorno de cortesia
export async function executarAnalise(chat, msgs, opc = {}) {
  const ids = new Set(msgs.map((m) => m.id));
  const todas = await recentMessages(chat.jid, config.contextMessages + msgs.length);
  const novas = todas.filter((m) => ids.has(m.id));
  if (!novas.length) return { r: 'sem mensagens para analisar', d: '' };
  const ultimaTs = new Date(novas[novas.length - 1].ts).getTime();

  // Se você já respondeu depois da última mensagem, não notifica
  if (todas.some((m) => m.from_me && new Date(m.ts).getTime() > ultimaTs)) {
    console.log(`[análise] "${chat.name}" → equipe já respondeu, sem aviso`);
    return desfecho(chat.jid, 'a equipe já tinha respondido', '');
  }

  const historico = todas.filter((m) => !ids.has(m.id) && new Date(m.ts).getTime() <= ultimaTs);

  let interno = [];
  if (chat.condo_key && ['moradores', 'privado'].includes(chat.kind)) {
    const internos = (await chatsOfCondo(chat.condo_key)).filter((c) => ['sindico', 'conselho'].includes(c.kind));
    interno = await messagesSince(internos.map((c) => c.jid), config.internalDays * 24, config.internalMessages);
  }

  const regras = await getList('regras_atendimento');
  const conhecimento = chat.condo_key
    ? { fatos: await fatosDo(chat.condo_key), docs: await docsDo(chat.condo_key), exemplos: await exemplosPara(chat.condo_key), regras }
    : { regras };
  // estudo geral das conversas: perfil do condomínio + manual da Alpha para o tipo de demanda
  try {
    const { contextoEstudo } = await import('./manual.js');
    Object.assign(conhecimento, await contextoEstudo(chat.condo_key, novas.map((m) => m.text).join('\n')));
  } catch (e) { console.error('[estudo geral]', e.message); }
  // identidade e jeito de atender (texto único para todas as etapas; !persona desligar volta ao anterior)
  try {
    const { textoPersona } = await import('./persona.js');
    const { diretoLigado } = await import('./direto.js');
    const direto = await diretoLigado(chat);
    conhecimento.persona = await textoPersona({ direto });
    // posicionamento: o que a resposta pode prometer (quem e quando) e o que já está combinado com os moradores
    const { blocoCompromisso } = await import('./posicao.js');
    conhecimento.compromisso = await blocoCompromisso(chat, { direto });
  } catch (e) { console.error('[persona]', e.message); }
  const a = await analisar({ chat, historico, novas, interno, conhecimento });
  console.log(`[análise] "${chat.name}" → ${a?.precisa_atencao ? 'AVISAR' : 'não precisa'} (${a?.categoria || '-'}, ${a?.urgencia || '-'}) ${a?.resumo || ''}`);
  if (!a?.precisa_atencao) {
    // grupos com resposta direta: o morador respondeu à IA ("já resolveu", "obrigada")? ela agradece e fecha o assunto
    if (!opc.semDireto) try {
      const { retornoCortesia } = await import('./direto.js');
      const c = await retornoCortesia(chat, novas, historico);
      if (c.enviado) console.log(`[direto] "${chat.name}" → retorno de cortesia enviado`);
    } catch (e) { console.error('[direto] cortesia', e.message); }
    return a ? desfecho(chat.jid, 'a IA julgou que não precisava de resposta', a.resumo || a.categoria || '') : desfecho(chat.jid, 'erro da IA', 'a IA não devolveu a análise');
  }

  // colaborador da Alpha conduzindo a conversa: mantém o aviso, mas sem sugestão nem resposta da IA
  if (equipeConversando(todas, ultimaTs, Number(await getSetting('conversa_equipe_min', '60')))) {
    a.sugestao = '';
    a.nota_interna = `👤 Colaborador da Alpha já está conversando no grupo: não criei resposta.${a.nota_interna ? ` ${a.nota_interna}` : ''}`;
    console.log(`[análise] "${chat.name}" → equipe conversando, sem resposta sugerida`);
  }

  // Consulta ao sistema (condo-bot → Superlógica): o morador perguntou de um valor/conta ou de uma regra? os fatos entram na 2ª leitura
  if (a.sugestao) {
    try {
      const SIS = await import('./sistema.js');
      const cs = await SIS.paraSugestao(chat, novas);
      if (cs) { a.consulta = cs; if (cs.ok) conhecimento.sistema = SIS.blocoDe(cs); console.log(`[sistema] "${chat.name}" → ${cs.tipo}: ${cs.ok ? 'ok' : cs.erro}`); }
    } catch (e) { console.error('[sistema]', e.message); }
  }

  // Segunda leitura, só para o que precisa de resposta: tenta RESOLVER (dossiê do condomínio, casos parecidos, correções da equipe)
  if (a.sugestao && (await resolutivoLigado())) {
    try {
      const r = await resolver({ chat, historico, novas, interno, conhecimento, primeira: a });
      if (r) {
        a.sugestao = r.sugestao;
        a.acao_interna = r.acao_interna;
        a.falta_saber = r.falta_saber;
        a.envio_direto = r.envio_direto;
        a.chamado = r.chamado;
        a.compromisso = r.compromisso;
        if (r.nota_interna) a.nota_interna = r.nota_interna;
        console.log(`[resolver] "${chat.name}" → dossiê ${r.usou.dossie ? 'sim' : 'não'}, ${r.usou.casos} caso(s) parecido(s), ${r.usou.correcoes} correção(ões)`);
      }
    } catch (e) { console.error('[resolver]', e.message); } // se falhar, fica a primeira sugestão
  }

  // Resposta direta no grupo: só nos condomínios ligados pelo Luiz (!direto) e só quando as travas deixam
  if (!opc.semDireto) try {
    const { tentarRespostaDireta } = await import('./direto.js');
    const d = await tentarRespostaDireta(chat, novas, a);
    // chamado que precisa de verificação: avisa o grupo da equipe (Falando com a Cheru), tenha a IA respondido sozinha ou não
    if (a.chamado?.abrir && !d.compromisso) { // com compromisso novo, a tarefa já foi para o responsável e para o grupo de chamados
      const { avisarChamado } = await import('./direto.js');
      await avisarChamado(chat, { resumo: a.chamado.resumo || a.resumo, acao: a.acao_interna, texto: novas.map((m) => m.text).join(' ') }).catch((e) => console.error('[chamado]', e.message));
    }
    if (d.enviado) { console.log(`[direto] "${chat.name}" → respondido no grupo`); return desfecho(chat.jid, 'a Ana respondeu direto no grupo', a.resumo || ''); }
    if (d.motivo) { a.nota_interna = `⏸️ Não respondi sozinha no grupo: ${d.motivo}.${a.nota_interna ? ` ${a.nota_interna}` : ''}`; console.log(`[direto] "${chat.name}" → segurou: ${d.motivo}`); }
  } catch (e) { console.error('[direto]', e.message); }

  await markPending([...ids], a.resumo || null);
  await notificar(chat, novas, a);
  return desfecho(chat.jid, a.sugestao ? 'sugestão enviada ao grupo de sugestões' : 'aviso enviado sem sugestão de resposta', a.resumo || '');
}

// Posicionamento: a sugestão diz quem vai e quando. O cartão mostra o que ela promete, para ninguém enviar sem poder cumprir.
async function linhaCompromisso(chat, a) {
  try {
    const POS = await import('./posicao.js');
    if (!(await POS.ligado()) || !chat.condo_key) return '';
    if (POS.VAGO.test(a.sugestao)) return '\n\n⚠️ _A sugestão saiu vaga (sem dizer quem cuida e quando). Antes de enviar, troque pelo que vai ser feito e o dia._';
    const hoje = POS.diaBR(), dia = POS.proximoDiaUtil(hoje);
    const abertos = await POS.abertos(chat.condo_key).catch(() => []);
    const c = POS.conferir(a.compromisso, a.sugestao, { hoje, dias: [dia, ...abertos.map((x) => x.para)] });
    if (!c) return '';
    if (!c.diaOk) return `\n\n📌 *Esta resposta promete um dia fora do padrão ("${c.dia}").* Confira antes de enviar.`;
    return `\n\n📌 *Esta resposta promete:* ${POS.fraseCompromisso(c, { quem: await POS.responsavel(chat), dia, hoje })}. Só envie se for cumprir; se o dia ou a pessoa for outro, troque antes de enviar.`;
  } catch { return ''; }
}

const ICONE = { alta: '🔴', media: '🟡', baixa: '🟢' };
const ORIGEM = { moradores: '👥 Moradores', sindico: '🧑‍💼 Síndico', conselho: '📊 Conselho', privado: '💬 Privado' };

async function notificar(chat, novas, a) {
  const hora = new Date(novas[0].ts).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const autor = novas[0].author_name || chat.name || 'Participante';
  const textos = novas.map((m) => m.text).join('\n');
  const condo = chat.condo_name || chat.condo_key || '';

  const cabecalho =
    `${ICONE[a.urgencia] || '⚪'} *${condo}*\n` +
    `${ORIGEM[chat.kind] || ''}${chat.kind === 'privado' ? ` com ${chat.name || 'contato'}` : ''} · ${a.categoria || 'outro'}\n\n` +
    `👤 *${autor}* (${hora}):\n${truncate(textos, 600)}\n\n` +
    `📝 ${a.resumo || ''}` +
    (a.acao_interna ? `\n\n🛠️ *Para resolver:* ${a.acao_interna}` : '') +
    (a.nota_interna ? `\n\n🔎 _${a.nota_interna}_` : '') +
    (a.falta_saber ? `\n\n❓ _Falta eu saber: ${a.falta_saber}_` : '') +
    (a.sugestao ? await linhaCompromisso(chat, a) : '') +
    (a.consulta ? (await import('./sistema.js')).linhaCartao(a.consulta) : '') +
    (a.sugestao ? '\n\n💬 Sugestão na próxima mensagem 👇' : '');

  await sendToSuggestionGroup(cabecalho);
  if (a.sugestao) {
    const enviado = await sendToSuggestionGroup(await formatarSugestao(a.sugestao, chat.condo_key)); // separada para copiar fácil
    await registrarSugestao(enviado?.key?.id, { chat, texto: a.sugestao,
      contexto: `${autor}: ${truncate(textos, 1500)}\nResumo: ${a.resumo || ''}${a.nota_interna ? `\nNota: ${a.nota_interna}` : ''}${a.acao_interna ? `\nPara resolver: ${a.acao_interna}` : ''}` }).catch(() => {});
  }
}
