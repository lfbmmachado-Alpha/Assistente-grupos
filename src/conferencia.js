// CONFERÊNCIA DA RESOLUÇÃO (pedido do Luiz, 29/12/2026).
// A apuração só dá um chamado como RESOLVIDO quando a ENTREGA FINAL aconteceu e há prova disso nas mensagens — e também não deixa
// aberto o que a equipe já entregou. É uma segunda leitura, ocorrência por ocorrência, com a linha do tempo completa, as visitas da
// equipe e as últimas mensagens do grupo. Os critérios saíram da revisão dos 423 chamados apurados de 21 a 29/12 e das correções do gestor.
// Grava só nas colunas ver_* de aud_ocorrencias (ambiente da apuração): a leitura pelos eventos continua guardada, nada é apagado, e a
// correção do gestor (!apuracao corrigir) vale sobre as duas. Não altera fichas, prompts nem respostas da Ana, e não escreve em grupo algum.
// Desligar: !apuracao conferencia desligar
import { pool } from './db.js';
import { gerarJSON } from './gemini.js';
import { normalize } from './groups.js';
import { fmtC, rotulo, AUTOMATICA } from './auditoria.js';
import { daAlpha } from './demandas.js';
import { dados, marcarEquipe, INICIO } from './apuracao.js';

const q = (sql, p) => pool.query(sql, p);
const DIA = 86400000;
const limpo = (s, n = 220) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const DECISOES = ['resolvida', 'pendente', 'sem_atuacao', 'duvida'];
const TIPOS = ['servico', 'conduta', 'informacao', 'pontual', 'fora_alcada', 'aviso', 'decisao'];
const DEPENDE = ['alpha', 'terceiros', 'aprovacao', 'morador'];
const FINAIS = ['Resolvida', 'Sem necessidade de atuação'];
const POR_CHAMADA = 8;      // ocorrências por chamada à IA
const CONDOS_POR_CHAMADA = 4; // condomínios diferentes na mesma chamada, no máximo
const EM_PARALELO = 3;      // chamadas simultâneas
const PONTUAL_PASSOU = 36 * 3600 * 1000; // situação de momento sem ninguém voltar ao assunto: considera que passou depois de 36 horas

// A PROVA TEM DE FALAR DE COISA FEITA (lição da 1ª passada de 29/12: "vou repassar", "vou entrar em contato", "estou conversando para averiguar",
// "está agendada" e "muito obrigado" foram aceitos como prova). Frase no futuro, em andamento ou de etapa intermediária não prova entrega.
// Quando a trava recusa, a decisão vira "dúvida" (não muda a classe; só marca para validar) ou "pendente" se a leitura já estava em aberto.
const rx = (lista) => new RegExp('(' + lista.join('|') + ')', 'i');
// serviço: palavras de coisa executada (formas no passado; "concluir", "finalizar", "trocar" no infinitivo não contam)
const FEITO_S = rx(['conclu[ií]d', 'concluiu', 'conclu[ií]mos', 'finalizad', 'finalizou', 'finalizamos', 'finalizei', 'resolvid', 'resolveu', 'solucionad', 'solucionou', 'funcionando', 'normalizad', 'normalizou',
  'restabelecid', 'restabeleceu', 'substitu[ií]d', 'substituiu', 'trocad[oa]s?\\b', 'trocou', 'troquei', 'trocamos', 'trocaram', 'consertad', 'consertou', 'consertaram', 'reparad', 'arrumad', 'arrumou', 'arrumaram',
  'instalad[oa]s?\\b', 'instalou', 'instalamos', 'instalaram', 'realizad[oa]s?\\b', 'realizou', 'realizamos', 'realizei', 'efetuad[oa]s?\\b', 'executad', 'feit[oa]s?\\b', 'fiz\\b', 'fizemos', 'fizeram',
  'entregue', 'entreguei', 'entregamos', 'religad', 'ajustad', 'ajustou', 'ajustei', 'regulad', 'colad[oa]', 'pintad', 'limp[oa]s?\\b', 'limpou', 'limpamos', 'limparam', 'lavad',
  'retirad[oa]s?\\b', 'retirou', 'retirei', 'retiramos', 'retiraram', 'removid', 'recolhid', 'recolhemos', 'recolheu', 'aplicad', 'aplicou', 'apliquei', 'aplicamos', 'cadastrad', 'cadastrei', 'cadastramos',
  'configurad', 'liberad[oa]', 'liberou', 'liberamos', 'abert[oa]\\b', 'abriu', 'fechad[oa]', 'fechou', 'voltou', 'parou', 'passou', 'pronto', 'tudo certo', 'ok\\b', 'devolvid', 'reposto', 'abastecid',
  'consegui\\b', 'conseguimos', 'conseguiu', 'inclu[ií]d', 'adicionad', 'localizad', 'encontrad', 'achou', 'achei', 'verificad[oa]s?\\b', 'verifiquei', 'verificamos', 'constatad', 'constatou', 'constatei', 'constatamos',
  'enviad[oa]s?\\b', 'enviei', 'enviamos', 'enviou', 'seguem?\\b', 'em anexo', 'n[aã]o h[aá]', 'sem (sinal|vazamento|ind[ií]cio|falha|problema|defeito)', 'j[aá] (est[aá]|est[aã]o|foi|foram|temos|tem\\b)', 'era (o|a|s[oó]|apenas)', 'engano',
  'conectad', 'reconectad', 'recolocad', 'recoloquei', 'coloquei', 'colocad[oa]s?\\b', 'desobstru', 'desentup', 'lubrific', 'testad', 'testei', 'testamos', 'reinici', 'apertad', 'apertei', 'fixad', 'vedad', 'podad', 'dedetizad',
  'recarregad', 'terminad', 'terminou', 'terminamos', 'terminei', 'consertei', 'arrumei', 'instalei', 'resolvi\\b', 'liguei', 'religuei', 'desliguei', 'regulei', 'aproveitei', 'pront[oa]s?\\b',
  'estive\\b', 'estivemos', 'esteve\\b', 'encontrei', 'encontramos', 'encontrou', 'nenhum ind[ií]cio', 'n[aã]o apresent(ou|a) (falha|problema|defeito)']);
// conduta e decisão: palavras de orientação dada, aviso enviado, conversa feita, coisa aprovada
const FEITO_C = rx(['orientad[oa]s?\\b', 'orientei', 'orientamos', 'orientou', 'notificad', 'notifiquei', 'notificamos', 'advertid', 'conversei', 'conversamos', 'conversou', 'falei', 'falamos', 'falou',
  'avisad', 'avisei', 'avisamos', 'comunicad', 'comunicamos', 'solicitad', 'solicitei', 'solicitamos', 'solicitou', 'contatei', 'contatamos', 'entrei em contato', 'entramos em contato', 'cobrei', 'cobramos',
  'pedi\\b', 'pedimos', 'informad', 'informei', 'informamos', 'informou', 'repassad[oa]', 'repassei', 'repassamos', 'repassou', 'encaminhad', 'encaminhei', 'encaminhamos', 'encaminhou', 'esclarecid', 'esclareci',
  'respondid', 'agradecer', 'aprovad', 'definid', 'decidid', 'alinhad[oa]', 'alinhei', 'alinhamos', 'refor[cç]ad', 'reforcei', 'refor[cç]amos',
  // o próprio aviso ou a própria orientação aos moradores é a entrega, na conduta
  'prezad[oa]s', 'gentileza', 'por favor', 'pe[cç]o\\b', 'solicito\\b', 'solicitem', 'orientem', 'n[aã]o liber', 'lembramos', 'refor[cç]o\\b', 'informo\\b', 'comunico\\b', 'aten[cç][aã]o', '[eé] proibid', 'n[aã]o [eé] permitid']);
// conclusão física inequívoca: quando aparece, uma menção a etapa ("técnico acionado e portão consertado") não atrapalha
const FORTE = rx(['instalad', 'instalou', 'instalamos', 'instalaram', 'trocad', 'trocou', 'troquei', 'trocamos', 'trocaram', 'substitu[ií]d', 'substituiu', 'consertad', 'consertou', 'consertaram', 'reparad',
  'arrumad', 'arrumou', 'funcionando', 'conclu[ií]d', 'concluiu', 'finalizad', 'finalizou', 'entregue', 'entreguei', 'resolvid', 'resolveu', 'normalizad', 'normalizou', 'restabelecid', 'limp[oa]s?\\b', 'limpou',
  'limpamos', 'retirad', 'retirou', 'retiramos', 'aplicad', 'aplicou', 'apliquei', 'cadastrad', 'liberad', 'voltou', 'parou', 'religad']);
const PROMESSA = /\b(vou|irei|iremos|vamos|ir[aá]|ir[aã]o|estarei|estaremos|pretendo|pretendemos|preciso|precisamos)\s+\w+|\bestou\s+(conversando|verificando|averiguando|cobrando|tentando|aguardando|providenciando|vendo|na loja|indo)|\bestamos\s+(conversando|verificando|averiguando|cobrando|tentando|aguardando|providenciando|vendo|alinhando)|\b(agendad[oa]s?|marcad[oa]s?|previst[oa]s?|programad[oa]s?|reagendad[oa]s?)\b|\bser[aã]o?\b|\bem andamento\b|\baguardando\b|\bassim que\b|\bna pr[oó]xima\b|\beu mesmo retiro\b/i;
// etapas de serviço que parecem "feito" mas não são a entrega: comprar, orçar, acionar, abrir chamado
const ETAPA = /\b(or[cç]amentos?|compra\s+(foi\s+)?(autorizada|aprovada|feita|realizada|efetuada)|comprad[oa]s?|comprei|compramos|comprou|encomendad[oa]s?|pedido\s+(feito|realizado)|acionad[oa]s?|acionei|acionamos|chamado\s+aberto|protocolo|a caminho)\b/i;
const CONDICIONAL = /(^|[.,;!?]\s*)(se|caso)\s+(a\s+sra|o\s+sr|voc[eê]s?|j[aá]|algu[eé]m|houver|tiver|for|n[aã]o)\b/i;
const VOU_VERIFICAR = /\b(vou|irei|vamos|iremos)\s+(verificar|ver|checar|averiguar|consultar|confirmar|levantar|retornar|te retornar|dar retorno|perguntar|olhar)\b/i;
const SO_AGRADECE = /^\W*(muito\s+)?(obrigad[oa]|ok\b|valeu|grat[oa]|perfeito|[oó]timo|agrade[cç]o|show|blz|beleza)/i;
const MIDIA = /^\W*\[(imagem|v[ií]deo|foto|figurinha)\]/i;
// devolve por que o trecho não serve de prova da entrega final ('' = serve)
export function provaFraca(trecho, { tipo, daEquipe, textoMsg }) {
  const t = String(trecho || '');
  if (daEquipe && MIDIA.test(String(textoMsg || t))) return '';            // foto ou vídeo do serviço mandado pela equipe
  const feitoS = FEITO_S.test(t), feito = feitoS || FEITO_C.test(t), promessa = PROMESSA.test(t);
  if (tipo === 'informacao') return VOU_VERIFICAR.test(t) && !feito ? 'a mensagem citada promete verificar, não responde' : ''; // em dúvida, resposta no futuro ainda é resposta
  if (promessa && (!feito || CONDICIONAL.test(t))) return 'a mensagem citada fala do que ainda vai ser feito, não do que foi feito';
  if (!daEquipe) return SO_AGRADECE.test(t) && !feito ? 'agradecimento do morador não prova que o problema acabou' : '';
  if (tipo === 'servico') {
    if (ETAPA.test(t) && !FORTE.test(t)) return 'a mensagem citada fala de uma etapa (compra, orçamento, técnico acionado), não da entrega';
    if (!feitoS) return 'a mensagem citada não diz que o serviço foi feito';
  }
  if (['conduta', 'decisao'].includes(tipo) && !feito) return tipo === 'conduta' ? 'a mensagem citada não diz que a orientação foi dada' : 'a mensagem citada não diz que foi decidido';
  return '';
}
const PALAVRAS_FRACAS = new Set(['condominio', 'unidade', 'apartamento', 'morador', 'moradora', 'moradores', 'problema', 'solicitacao', 'pedido', 'sobre', 'falta', 'falha', 'defeito', 'servico', 'manutencao', 'verificacao', 'bloco', 'predio']);
const palavrasDe = (titulo) => new Set(normalize(titulo).split(' ').filter((w) => w.length >= 5 && !PALAVRAS_FRACAS.has(w)));
// ocorrência parecida (2 palavras fortes do título em comum) do mesmo condomínio, aberta DEPOIS e ainda aberta: sinal de que não acabou
function parecidaAbertaDepois(o, itens) {
  const p = palavrasDe(o.titulo);
  return itens.find((i) => i.condo_key === o.condo_key && i.id !== o.id && !FINAIS.includes(i.classe) && new Date(i.aberta_em) > new Date(o.aberta_em)
    && [...palavrasDe(i.problema)].filter((w) => p.has(w)).length >= 2) || null;
}

export const INSTR_CONF = `Você é o conferente final da apuração de pendências da Alpha Administradora (administradora de condomínios).
Recebe OCORRÊNCIAS de um ou mais condomínios (cada condomínio no seu bloco), cada uma com a linha do tempo real (mensagens do grupo de WhatsApp
ligadas a ela, em ordem), as visitas da equipe ao prédio e as últimas mensagens do grupo daquele condomínio.
Para cada ocorrência decida UMA coisa: a ENTREGA FINAL já aconteceu?
Pense como um síndico profissional experiente e justo: nem burocrata que exige confirmação formal de tudo, nem apressado que dá baixa em promessa.
As etiquetas entre colchetes ([resolucao], [compromisso]…) e a "situação pela leitura automática" vêm de uma leitura anterior e PODEM ESTAR
ERRADAS: decida pelo TEXTO das mensagens.

PASSO 1 — ENTREGA FINAL: o que precisa existir para o morador não ter mais o problema. Depende do TIPO do chamado:
 a) "servico": conserto, troca, instalação, compra de item, limpeza, dedetização, jardinagem, obra, cadastro ou configuração, entrega de objeto.
    Entrega final = serviço EXECUTADO, item INSTALADO e funcionando, objeto ENTREGUE.
    NÃO resolvem (são etapas): comprou ou autorizou a compra; pediu, recebeu ou enviou orçamento; acionou, agendou ou aguarda técnico, prestador,
    peça ou material; fez vistoria e identificou o que precisa; "vou verificar", "vou providenciar", "na próxima visita"; reparo provisório com o
    definitivo pendente; serviço "em andamento" sem notícia de conclusão.
 b) "conduta": comportamento ou rotina de PESSOAS (funcionária da limpeza que deixou a porta aberta, plantas sem rega, barulho, carro ou objeto em
    lugar indevido, lixo fora do dia, prestador que veio sem agendar). Entrega final = a equipe ORIENTOU, NOTIFICOU ou CONVERSOU com quem causa o
    problema, ou enviou o comunicado aos moradores. Feito isso está resolvida, mesmo que a equipe diga "vamos acompanhar" e sem esperar confirmação
    do morador: se acontecer de novo, será outro chamado. Só PROMETER que vai falar ou cobrar ainda não resolve.
    Como separar de "servico": se há algo físico para fazer AGORA (lixo acumulado para recolher, sujeira para limpar, entulho para tirar), é
    serviço e só resolve quando foi feito; se o problema é o comportamento dali para a frente (fechar a porta, cumprir o horário, regar na
    rotina, não estacionar ali), é conduta e resolve com a orientação dada.
 c) "informacao": dúvida, pedido de informação, de documento, de 2ª via ou de andamento. Entrega final = resposta DADA ou documento ENVIADO (no
    grupo, ou a equipe dizendo que enviou no privado). "Vou verificar e retorno" não resolve. Pergunta sobre o andamento de algo que depende de
    terceiros (advogado, construtora, concessionária) está resolvida quando a equipe informou o andamento ou encaminhou o que lhe cabia.
 d) "pontual": situação de momento que acaba sozinha (mudança em curso, portão ou porta aberta naquele momento, carro parado naquela hora, pessoa
    presa ou trancada, barulho daquele dia, falta de luz ou de água da concessionária, encomenda). Entrega final = a situação PASSOU: alguém
    confirmou, OU já se passaram 2 dias ou mais sem ninguém voltar ao assunto, OU a equipe esteve no condomínio depois.
    Também é pontual o que SE DESFAZ SOZINHO quando o serviço termina, mesmo sem ninguém avisar no grupo: registro de água fechado para uma
    manutenção, elevador ou portão desligado para manutenção, capa de proteção do elevador durante mudança. Passados 2 dias sem reclamação,
    está resolvido: se a água continuasse fechada ou a capa no elevador, alguém teria reclamado.
    Atenção: defeito que continua existindo (portão que falha, vazamento, infiltração, lâmpada queimada, interfone mudo) e item que ainda
    precisa ser comprado, instalado ou consertado NÃO são pontuais: silêncio não conserta defeito nem instala nada.
 e) "fora_alcada": não cabe ao condomínio nem à administradora (problema interno de UMA unidade; equipamento individual do apartamento — no
    condomínio Renascença o portão de garagem é individual de cada apartamento; serviço público; vizinho ou comércio externo; assunto entre
    moradores). Use "sem_atuacao" (ou "resolvida" quando a equipe atuou e esclareceu).
 f) "aviso": comunicado ou serviço de rotina que a própria equipe anunciou, sem reclamação de morador. Só informativo e já enviado →
    "sem_atuacao". Serviço de rotina com data (jardinagem, dedetização, limpeza de caixa, manutenção do elevador): "resolvida" quando a equipe
    informou a execução, ou quando a data anunciada já passou há 2 dias ou mais sem reclamação; se a data ainda não chegou, "pendente" com
    depende_de "terceiros". Item recolhido para devolver depois (extintores para recarga): "pendente" até a devolução.
 g) "decisao": depende de aprovação (orçamento a aprovar, enquete, assembleia, síndico). "pendente" com depende_de "aprovacao" até decidirem.
    Mera sugestão de melhoria entre moradores, sem pedido concreto à administração → "sem_atuacao".

PASSO 2 — PROVA. Procure nas mensagens a prova da entrega final. Vale: a equipe dizendo que fez, concluiu, instalou, trocou, enviou, orientou ou
conversou; foto ou vídeo do serviço pronto; morador confirmando que o problema acabou; morador dizendo que resolveu sozinho ou que foi engano.
A PROVA TEM DE ESTAR NO PASSADO: "orientei", "conversamos", "já foi repassado", "enviamos", "trocado", "instalado", "consertado", "limpo".
Foto ou vídeo mandado PELA EQUIPE logo depois de dizer que estava executando o serviço também vale (você não vê a imagem: aceite, a menos
que alguém reclame depois).
NÃO vale: frase no FUTURO ou EM ANDAMENTO — "vou repassar", "vou entrar em contato", "vou verificar e cobrar", "estou conversando para
averiguar", "está agendado", "técnico atuando", "estou na loja para comprar" — isso é promessa ou etapa: decisão "pendente".
NÃO vale: agradecimento a uma promessa ou resposta ("obrigada", "ok, aguardo", "muito obrigado pela ajuda"); vistoria genérica ("portão ok")
quando a ocorrência é sobre outro item; ausência de novas reclamações em defeito que continua existindo.
Copie em "evidencia" o trecho LITERAL da mensagem (até 120 caracteres, sem alterar nada) e em "msg" o [id] dessa mensagem. A prova deve vir da
linha do tempo da própria ocorrência ou das últimas mensagens do grupo do MESMO condomínio. Sem prova da entrega final, NÃO é "resolvida".

PASSO 3 — DECISÃO:
 "resolvida"   = a entrega final aconteceu (com prova) ou, no tipo pontual, a situação passou;
 "pendente"    = ainda falta a entrega final. Informe "falta" = a próxima providência concreta, começando por verbo ("Instalar o ombrelone já
                 comprado", "Confirmar a visita do técnico da fechadura") e depende_de = "alpha" (a equipe precisa agir), "terceiros" (técnico,
                 fornecedor, peça a chegar, concessionária, prefeitura), "aprovacao" (síndico, moradores, assembleia, orçamento a aprovar) ou
                 "morador" (o morador ficou de fazer ou enviar algo);
 "sem_atuacao" = não exige, ou não exige mais, nada da gestão: fora da alçada, só informativo, assunto entre moradores, engano;
 "duvida"      = as mensagens não permitem decidir (a equipe disse que trataria no privado ou por telefone; mensagem incompleta; só imagem sem
                 texto). Diga em "motivo" o que falta saber. Prefira "duvida" a chutar.

EQUILÍBRIO — os dois erros são igualmente graves. Casos reais desta carteira:
 FECHAR CEDO DEMAIS (não faça):
 - "Falta de ombrelone": equipe pesquisou opções e a compra foi autorizada (ou o item foi comprado), mas não está instalado → pendente, falta instalar.
 - "Lâmpadas da garagem": kit comprado, aguardando chegar → pendente, depende de terceiros.
 - "Caixa de correspondência": comprada, aguardando entrega para instalar → pendente.
 - "Porta de vidro travada": vistoria feita, precisa de profissional para a fechadura → pendente.
 - "Baratas, pedido de dedetização": "vou contatar a conservadora" → pendente.
 - "Portão lento e com ruído": "registramos e vamos verificar" e a moradora agradece → pendente (agradecer promessa não é prova).
 - "Orçamento do elevador": "estamos cobrando a empresa" → pendente, depende de terceiros.
 - "Entulho no pátio": equipe assumiu encaminhar a caçamba e verificar a programação → pendente.
 - "Agendar assembleia": "estamos alinhando a agenda, provavelmente em janeiro" → pendente até a data ser marcada e informada.
 - "Lâmpadas trocadas, falta testar o sensor à noite" → pendente: com vários itens, só resolve quando TODOS foram entregues.
 - "Plantas sem rega": "vou repassar à coordenação" → pendente (prometeu repassar; ainda não repassou).
 - "Lixo fora do horário": "vou entrar em contato com a conservadora" → pendente. "Limpeza deficiente": "vou verificar e cobrar" → pendente.
 - "Barulho de festas": "estou conversando com a síndica para averiguar" → pendente (ainda está apurando).
 - "Serviço no telhado": acesso liberado e telhadeiro trabalhando → pendente até a equipe dizer que terminou.
 - "Limpeza do jardim": "a próxima jardinagem está agendada para dia 6" → pendente, depende de terceiros (agendar não é executar).
 - "Luzes de sinalização": a única notícia é "portão verificado ok" e há cobrança nova sobre a sinalização → pendente (a prova é de outro item).
 DEIXAR ABERTO SEM NECESSIDADE (não faça):
 - "Porta dos fundos aberta depois da limpeza": equipe contatou a empresa de limpeza e orientou a conferir os portões → resolvida (conduta).
 - "Plantas sem rega": pedido enviado à conservadora sobre a rotina de rega → resolvida (conduta).
 - "Barulho do salão do vizinho": funcionário conversou com o morador e alinhou o contato com o síndico vizinho → resolvida (conduta).
 - "Objetos nas vagas" ou "descarte irregular de lixo": comunicado enviado aos moradores → resolvida (conduta).
 - "Cobrança de taxa extra": a equipe explicou o histórico e o período da cobrança → resolvida (informação).
 - "Andamento da ação judicial e procuração": a equipe respondeu e encaminhou a procuração; o resto é com o advogado → resolvida (informação).
 - "Ajuda com o portão durante a mudança", dias atrás, e a equipe já esteve no prédio depois → resolvida (pontual).
 - "Portão da garagem aberto" naquele dia e ninguém voltou ao assunto → resolvida (pontual).
 - "Manutenção numa unidade com fechamento do registro de água": a equipe avisou, fechou o registro e disse que voltaria para abrir; dias
   depois ninguém reclamou de falta d'água → resolvida (pontual: resolve-se naturalmente, mesmo sem aviso no grupo).
 - "Retirar a capa do elevador depois da mudança": o funcionário, no local, disse que retiraria; dias depois ninguém voltou ao assunto →
   resolvida (pontual).
 - "Resistência do chuveiro queimando": só numa unidade, os demais dizem que nunca tiveram → sem_atuacao (interno da unidade).
 - "Encomenda esquecida" que a própria moradora disse ser assunto interno → sem_atuacao.
 - "Veneno para rato": resolvida só com a mensagem de que foi APLICADO; "estou na loja para comprar" é etapa → pendente.
 - "Água acumulada na garagem": funcionário foi ao local, não encontrou água e informou no grupo → resolvida (verificou e respondeu).
 OUTRAS REGRAS:
 - Reclamação ou cobrança de morador DEPOIS da suposta resolução derruba a resolução: decida "pendente".
 - Se outra ocorrência ABERTA do mesmo condomínio trata do mesmo problema (ex.: "fechadura da porta de vidro" aguardando técnico), a mais antiga
   também não está resolvida.
 - As "últimas mensagens do grupo" servem de contexto: se trouxerem a prova ou uma nova cobrança sobre a ocorrência, use (cite o [id]).
 - Decida só pelo que está escrito. Não invente fatos, nomes nem datas.

Responda SOMENTE JSON, com um item para CADA ocorrência recebida:
{"itens":[{"id":0,"tipo":"servico|conduta|informacao|pontual|fora_alcada|aviso|decisao","entrega_final":"","decisao":"resolvida|pendente|sem_atuacao|duvida","msg":"","evidencia":"","falta":"","depende_de":"alpha|terceiros|aprovacao|morador","motivo":"1 frase curta"}]}`;

async function referenciasDoGestor(execId) {
  const r = (await q(`SELECT condo_nome, titulo, man_classe, man_nota FROM aud_ocorrencias WHERE exec = $1 AND man_em IS NOT NULL AND man_classe IS NOT NULL AND man_nota IS NOT NULL ORDER BY man_em DESC LIMIT 20`, [execId])).rows;
  if (!r.length) return '';
  return '\n\nDECISÕES RECENTES DO GESTOR (referência de critério para casos parecidos; não copie cegamente):\n' +
    r.map((x) => `- "${x.titulo}" (${x.condo_nome}) → ${x.man_classe}. Motivo: ${x.man_nota}`).join('\n');
}

const dm = (d) => fmtC(d).slice(0, 5);
const quemEv = (e) => (e.de === 'morador' ? `MORADOR (${e.autor || '?'})` : e.de === 'ia' ? 'ASSISTENTE VIRTUAL (Ana)' : `EQUIPE ALPHA (${e.autor || 'Equipe'})`);

// monta a entrada de um lote (ocorrências de um ou mais condomínios, cada condomínio no seu bloco) e devolve também o que foi mostrado,
// para as travas do código (prova ao pé da letra, cobrança depois da prova, providência assumida pela equipe)
async function montar(ex, lote, antes, porId) {
  const ids = lote.map((o) => o.id);
  const evs = (await q(`SELECT e.id, e.ocorrencia, e.msg_id, e.quando, e.autor, e.de, e.tipo, e.texto, e.msg_texto, e.evidencia, m.text AS texto_msg
    FROM aud_eventos e LEFT JOIN messages m ON m.id = e.msg_id WHERE e.exec = $1 AND e.ocorrencia = ANY($2) ORDER BY e.quando, e.id`, [ex.id, ids])).rows;
  const textos = new Map();           // msg_id → { texto, quando }
  const linhasDe = new Map();         // ocorrência → linhas
  const cobrancas = new Map();        // ocorrência → datas de cobrança/reforço de morador
  const assumiu = new Set();          // ocorrências em que a equipe assumiu providência (compromisso, técnico, agendamento, execução)
  const provaLeitura = new Map();     // ocorrência → trecho de prova já validado pela leitura (evento de resolução)
  const resolucoes = new Map();       // ocorrência → datas dos eventos de resolução/confirmação
  const midiaEquipe = new Set();      // ocorrências em que a equipe mandou foto ou vídeo como execução/resolução do serviço
  const recentesDe = new Map();       // condomínio → ids das últimas mensagens do grupo mostradas
  const vistos = new Map();
  for (const e of evs) {
    const chave = `${e.ocorrencia}|${e.msg_id}`;
    if (e.de !== 'morador' && ['compromisso', 'encaminhamento_terceiro', 'agendamento', 'execucao', 'aguarda_aprovacao'].includes(e.tipo)) assumiu.add(e.ocorrencia);
    if (e.de === 'equipe' && ['resolucao', 'execucao', 'atualizacao'].includes(e.tipo) && MIDIA.test(String(e.texto_msg || e.msg_texto || ''))) midiaEquipe.add(e.ocorrencia);
    if (['resolucao', 'confirmacao_morador'].includes(e.tipo)) {
      if (!resolucoes.has(e.ocorrencia)) resolucoes.set(e.ocorrencia, []);
      resolucoes.get(e.ocorrencia).push(new Date(e.quando));
      if (e.evidencia) provaLeitura.set(e.ocorrencia, { trecho: e.evidencia, quando: e.quando, daEquipe: e.de !== 'morador', texto: limpo(e.texto_msg || e.msg_texto || e.texto, 500) });
    }
    if (['cobranca', 'reforco'].includes(e.tipo) && e.de === 'morador') { if (!cobrancas.has(e.ocorrencia)) cobrancas.set(e.ocorrencia, []); cobrancas.get(e.ocorrencia).push(new Date(e.quando)); }
    if (vistos.has(chave)) { vistos.get(chave).tipos.push(e.tipo); continue; }
    const texto = limpo(e.texto_msg || e.msg_texto || e.texto, 500);
    const linha = { id: e.msg_id, quando: e.quando, quem: quemEv(e), tipos: [e.tipo], texto };
    vistos.set(chave, linha);
    textos.set(String(e.msg_id), { texto, quando: e.quando, daEquipe: e.de !== 'morador' });
    if (!linhasDe.has(e.ocorrencia)) linhasDe.set(e.ocorrencia, []);
    linhasDe.get(e.ocorrencia).push(linha);
  }
  const bloco = (o) => {
    const i = porId.get(o.id);
    let l = linhasDe.get(o.id) || [];
    if (l.length > 40) l = [...l.slice(0, 5), { id: '…', quando: l[5].quando, quem: '', tipos: ['…'], texto: `(${l.length - 40} mensagens do meio omitidas)` }, ...l.slice(-35)];
    return `=== id=${o.id} · aberta ${fmtC(o.aberta_em)} por ${o.aberta_pela_equipe ? 'iniciativa da EQUIPE' : 'MORADOR'}${o.aberta_por ? ` (${o.aberta_por})` : ''} · situação pela leitura automática: ${i?.leitura || i?.classe || '?'}` +
      `${i?.corrigida ? ` · decisão do gestor: ${i.classe} (${limpo(i.justificativa.replace(/^Corrigido pelo gestor:?\s*/, ''), 120) || 'sem nota'})` : ''}\ntítulo: ${o.titulo}\njá feito (leitura): ${o.ja_realizado || '—'} · falta (leitura): ${o.proxima_acao || '—'}\nlinha do tempo:\n` +
      (l.length ? l.map((x) => `[${x.id}] ${fmtC(x.quando)} ${x.quem} [${[...new Set(x.tipos)].join(', ')}]: ${x.texto}`).join('\n') : '(sem mensagens ligadas)');
  };
  const partes = [];
  for (const condoKey of [...new Set(lote.map((o) => o.condo_key))]) {
    const doCondo = lote.filter((o) => o.condo_key === condoKey);
    let visitas = '';
    try {
      visitas = (await q(`SELECT entrada, vistoriador FROM visitas WHERE condo_key = $1 AND entrada >= $2 ORDER BY entrada LIMIT 30`, [condoKey, INICIO])).rows
        .map((v) => `${dm(v.entrada)} ${v.vistoriador || ''}`.trim()).join('; ');
    } catch { /* sem a tabela de visitas a conferência segue só com as mensagens */ }
    let recentes = [];
    try {
      const chats = (await q(`SELECT jid FROM chats WHERE condo_key = $1 AND kind IN ('moradores','sindico','conselho')`, [condoKey])).rows.map((r) => r.jid);
      const desde = new Date(Math.max(INICIO.getTime(), Date.now() - 3 * DIA));
      recentes = (await q(`SELECT id, ts, author_jid, author_name, from_me, text FROM messages WHERE chat_jid = ANY($1) AND ts > $2 AND LENGTH(COALESCE(text,'')) > 0 ORDER BY ts DESC LIMIT 30`, [chats, desde])).rows
        .filter((m) => !textos.has(String(m.id))).reverse();
      await marcarEquipe(recentes);
      recentes = recentes.filter((m) => !(daAlpha(m) && AUTOMATICA.test(m.text)));
      for (const m of recentes) textos.set(String(m.id), { texto: limpo(m.text, 500), quando: m.ts, daEquipe: daAlpha(m) });
    } catch (e) { console.error('[conferência] mensagens recentes', e.message); recentes = []; }
    recentesDe.set(condoKey, recentes.map((m) => String(m.id)));
    const outras = antes.itens.filter((i) => i.condo_key === condoKey && !ids.includes(i.id) && !FINAIS.includes(i.classe)).slice(0, 20);
    partes.push(`##### CONDOMÍNIO: ${doCondo[0].condo_nome}\nVisitas da equipe a este condomínio desde 21/12: ${visitas || 'nenhuma registrada'}.\n\nOCORRÊNCIAS PARA CONFERIR:\n` +
      doCondo.map(bloco).join('\n\n') +
      `\n\nOUTRAS OCORRÊNCIAS ABERTAS DESTE CONDOMÍNIO (só para comparar; não decida sobre elas):\n${outras.length ? outras.map((i) => `id=${i.id} [${i.classe}] ${i.problema}`).join('\n') : '(nenhuma)'}` +
      `\n\nÚLTIMAS MENSAGENS DO GRUPO DESTE CONDOMÍNIO (contexto; podem tratar de outros assuntos):\n${recentes.length ? recentes.map((m) => `[${m.id}] ${fmtC(m.ts)} ${rotulo(m)}: ${limpo(m.text, 200)}`).join('\n') : '(nada nos últimos dias)'}`);
  }
  const entrada = `Agora: ${fmtC(new Date())}. ${partes.length > 1 ? `São ${partes.length} condomínios diferentes: não misture as conversas de um com as do outro.` : ''}\n\n${partes.join('\n\n')}`;
  return { entrada, textos, linhasDe, cobrancas, assumiu, provaLeitura, resolucoes, midiaEquipe, recentesDe };
}

// Confere a prova: o trecho citado precisa existir, ao pé da letra, na mensagem citada, na linha do tempo da PRÓPRIA ocorrência ou nas
// últimas mensagens do grupo. Trecho que só aparece na conversa de outra ocorrência não vale (a não ser que a IA cite aquela mensagem).
// Tolera corte ou pequeno erro de cópia: bastam 5 palavras seguidas iguais (ou o trecho inteiro, se for curto).
function provar(x, textos, linhas, recentesIds) {
  const ev = normalize(limpo(x.evidencia, 160));
  if (ev.length < 4) return null;
  const pal = ev.split(' ');
  const janelas = pal.length <= 5 ? [ev] : pal.slice(0, pal.length - 4).map((_, k) => pal.slice(k, k + 5).join(' '));
  const tem = (id) => { const t = textos.get(String(id)); if (!t) return null; const n = normalize(t.texto); return janelas.some((j) => n.includes(j)) ? { quando: t.quando, daEquipe: t.daEquipe, texto: t.texto } : null; };
  if (x.msg && tem(x.msg)) return tem(x.msg);
  for (const l of linhas || []) if (tem(l.id)) return tem(l.id);
  for (const id of recentesIds || []) if (tem(id)) return tem(id);
  return null;
}

// Confere as ocorrências. Sem opções: só as que mudaram (mensagem nova ou nunca conferidas). { tudo: true }: todas. { ids: [...] }: só essas.
// Quem chama já segura a trava da apuração (ver conferir/recalibrar/atualizar em apuracao.js).
export async function executar({ ex, tudo = false, ids = null } = {}) {
  const antes = await dados();
  const vazio = { conferidas: 0, chamadas: 0, falhas: 0, reabertas: [], resolvidas: [], semAtuacao: [], duvidas: [] };
  if (!antes) return vazio;
  const porId = new Map(antes.itens.map((i) => [i.id, i]));
  const ocs = (await q(`SELECT o.*, (SELECT MAX(e.id) FROM aud_eventos e WHERE e.exec = o.exec AND e.ocorrencia = o.id) AS max_ev FROM aud_ocorrencias o
    WHERE o.exec = $1 AND COALESCE(o.necessidade, 'sim') <> 'nao' AND COALESCE(o.tipo, 'demanda') <> 'descartada' AND o.status <> 'cancelado_improcedente' ORDER BY o.id`, [ex.id])).rows;
  const agora = Date.now();
  const alvo = ocs.filter((o) => {
    const i = porId.get(o.id);
    if (!i || !o.max_ev) return false;
    if (i.corrigida && FINAIS.includes(i.classe)) return false;                       // decisão final do gestor não se confere
    if (ids) return ids.includes(o.id);
    if (tudo) return true;
    if (!o.ver_em || (o.ver_ult_ev || 0) < o.max_ev) return true;                     // nunca conferida, ou chegou mensagem nova
    // situação de momento ou serviço de rotina anunciado, ainda abertos: reconfere uma vez por dia (o tempo passa, a equipe visita)
    return ['pontual', 'aviso'].includes(o.ver_tipo) && o.ver_decisao === 'pendente' && agora - new Date(o.ver_em).getTime() > 20 * 3600 * 1000;
  });
  if (!alvo.length) return vazio;
  // lotes de até 8 ocorrências: cada condomínio fica junto; condomínios com poucas ocorrências dividem a mesma chamada (até 4 por chamada)
  const porCondo = new Map();
  for (const o of alvo) { if (!porCondo.has(o.condo_key)) porCondo.set(o.condo_key, []); porCondo.get(o.condo_key).push(o); }
  const lotes = [];
  let atual = [], condosNoLote = 0;
  for (const g of [...porCondo.values()].sort((a, b) => b.length - a.length)) {
    for (let i = 0; i < g.length; i += POR_CHAMADA) {
      const parte = g.slice(i, i + POR_CHAMADA);
      if (atual.length && (atual.length + parte.length > POR_CHAMADA || condosNoLote >= CONDOS_POR_CHAMADA)) { lotes.push(atual); atual = []; condosNoLote = 0; }
      atual.push(...parte); condosNoLote++;
    }
  }
  if (atual.length) lotes.push(atual);
  const refs = await referenciasDoGestor(ex.id);
  let chamadas = 0, falhas = 0;
  const feitas = new Set();
  const conferirLote = async (lote) => {
    const { entrada, textos, linhasDe, cobrancas, assumiu, provaLeitura, resolucoes, midiaEquipe, recentesDe } = await montar(ex, lote, antes, porId);
    const r = await gerarJSON(INSTR_CONF + refs, entrada, { tarefa: 'Apuração: conferência da resolução', pensar: true });
    chamadas++;
    for (const x of r?.itens || []) {
      const o = lote.find((y) => y.id === Number(x?.id));
      if (!o || !DECISOES.includes(x.decisao) || feitas.has(o.id)) continue;
      let dec = x.decisao;
      const tipo = TIPOS.includes(x.tipo) ? x.tipo : null;
      let motivo = limpo(x.motivo);
      let falta = limpo(x.falta, 200);
      let prova = provar(x, textos, linhasDe.get(o.id), recentesDe.get(o.condo_key));
      let trecho = prova ? limpo(x.evidencia, 160) : '';
      const cobr = cobrancas.get(o.id) || [];
      const jaFechada = FINAIS.includes(porId.get(o.id)?.leitura); // a leitura pelos eventos já dava como encerrada
      if (dec === 'resolvida') {
        // a leitura das mensagens já tinha um trecho validado de resolução e a conferência concorda: vale essa prova
        if (!prova && provaLeitura.has(o.id)) { const pl = provaLeitura.get(o.id); prova = { quando: pl.quando, daEquipe: pl.daEquipe, texto: pl.texto }; trecho = limpo(pl.trecho, 160); }
        const idade = agora - new Date(o.aberta_em).getTime();
        const semProvaPorTempo = (tipo === 'pontual' && !assumiu.has(o.id)) || (tipo === 'aviso' && o.aberta_pela_equipe); // só o que passa sozinho
        // cobrança depois da prova só derruba se ninguém resolveu nem confirmou depois dela
        const cobrDepois = prova ? cobr.filter((d) => d > new Date(prova.quando)) : [];
        const ultCobr = cobrDepois.length ? new Date(Math.max(...cobrDepois.map((d) => d.getTime()))) : null;
        let fraca = prova && !semProvaPorTempo ? provaFraca(trecho, { tipo, daEquipe: prova.daEquipe, textoMsg: prova.texto }) : '';
        // o trecho escolhido agora não serve, mas a leitura já tinha um trecho literal de resolução que serve: vale esse
        if (fraca && provaLeitura.has(o.id)) { const pl = provaLeitura.get(o.id); if (!provaFraca(pl.trecho, { tipo, daEquipe: pl.daEquipe, textoMsg: pl.texto })) { fraca = ''; prova = { quando: pl.quando, daEquipe: pl.daEquipe, texto: pl.texto }; trecho = limpo(pl.trecho, 160); } }
        const parecida = parecidaAbertaDepois(o, antes.itens);
        // conta também a resolução pelo contexto que a leitura registrou (ela já desfaz essa leitura quando há reclamação depois)
        const resolvs = [...(resolucoes.get(o.id) || []), ...(o.res_contexto_em ? [new Date(o.res_contexto_em)] : [])];
        if (ultCobr && !resolvs.some((d) => d > ultCobr)) { dec = 'pendente'; falta = falta || 'Dar retorno ao morador que voltou a cobrar'; motivo = `Morador voltou a cobrar depois. ${motivo}`.trim(); }
        else if (!prova && semProvaPorTempo && idade < PONTUAL_PASSOU) { dec = 'pendente'; falta = falta || 'Confirmar se a situação já passou'; } // recente: reconfere amanhã
        else if (!prova && !semProvaPorTempo) { dec = 'duvida'; motivo = `Sem prova da entrega final nas mensagens. ${motivo}`.trim(); }
        else if (fraca) {
          // prova que não fala de coisa feita: se já estava encerrada pela leitura, só marca para validar; se estava aberta, continua aberta
          if (jaFechada) { dec = 'duvida'; motivo = `Prova fraca (${fraca}): “${trecho}”. ${motivo}`.trim(); }
          else { dec = 'pendente'; motivo = `Ainda não há prova de que foi feito (${fraca}).`; } // sem "falta" própria: vale a que a leitura já tinha
          trecho = '';
        } else if (parecida) { dec = 'duvida'; motivo = `Há ocorrência parecida aberta depois (${parecida.id}: ${limpo(parecida.problema, 60)}). ${motivo}`.trim(); trecho = ''; }
      } else if (dec === 'pendente' && jaFechada && midiaEquipe.has(o.id) && !cobr.some((d) => (resolucoes.get(o.id) || []).every((r) => d > r))) {
        // a leitura deu como resolvida por foto ou vídeo da equipe e ninguém reclamou depois: a IA não vê a imagem, então não reabre sozinha
        dec = 'duvida'; motivo = `A equipe mandou foto ou vídeo do serviço e a conferência não vê a imagem. ${motivo}`.trim();
      } else if (dec === 'sem_atuacao') {
        // dispensar sem prova só o que é fora da alçada, aviso ou sugestão; e nunca com morador cobrando sem resposta
        const ultEquipe = (linhasDe.get(o.id) || []).filter((l) => /^EQUIPE/.test(l.quem)).map((l) => new Date(l.quando)).pop();
        if (!['fora_alcada', 'aviso', 'decisao', 'pontual'].includes(tipo) || cobr.some((d) => !ultEquipe || d > ultEquipe)) { dec = 'duvida'; motivo = `Dispensa sem base clara. ${motivo}`.trim(); }
      }
      if (!motivo) motivo = dec === 'pendente' ? (falta ? `Ainda falta: ${falta}` : 'A entrega final ainda não aconteceu.') : dec === 'resolvida' ? 'Entrega final confirmada nas mensagens.' : '';
      await q(`UPDATE aud_ocorrencias SET ver_decisao = $2, ver_tipo = $3, ver_entrega = $4, ver_evidencia = $5, ver_falta = $6, ver_depende = $7, ver_motivo = $8, ver_em = now(), ver_ult_ev = $9 WHERE id = $1`,
        [o.id, dec, tipo, limpo(x.entrega_final, 200) || null, dec === 'resolvida' && trecho ? trecho : null, dec === 'pendente' && falta ? falta : null,
          dec === 'pendente' ? (DEPENDE.includes(x.depende_de) ? x.depende_de : 'alpha') : null, limpo(motivo) || null, o.max_ev]);
      feitas.add(o.id);
    }
  };
  const fila = [...lotes];
  const trabalhador = async () => {
    while (fila.length) {
      const lote = fila.shift();
      try { await conferirLote(lote); } catch (e) { falhas++; console.error('[conferência]', [...new Set(lote.map((o) => o.condo_nome))].join(', '), e.message); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(EM_PARALELO, lotes.length) }, trabalhador));
  // o que mudou (antes × depois), para o gestor conferir
  const depois = await dados();
  const res = { ...vazio, conferidas: feitas.size, chamadas, falhas, reabertas: [], resolvidas: [], semAtuacao: [], duvidas: [] };
  for (const i of depois?.itens || []) {
    if (!feitas.has(i.id)) continue;
    const a = porId.get(i.id);
    const linha = { id: i.id, condominio: i.condominio, problema: i.problema, carteira: i.carteira, de: a?.classe || '', para: i.classe, falta: i.falta, motivo: i.justificativa };
    if (i.conf === 'duvida') { if (i.classe !== 'Informações insuficientes') res.duvidas.push(linha); }
    else if (a?.classe === i.classe) continue;
    else if (i.classe === 'Resolvida') res.resolvidas.push(linha);
    else if (i.classe === 'Sem necessidade de atuação') res.semAtuacao.push(linha);
    else if (a?.classe === 'Resolvida') res.reabertas.push(linha);
  }
  return res;
}

// texto curto do resultado (grupo de sugestões e resposta de comando)
export function resumoTexto(r, { max = 20 } = {}) {
  const lin = (x, extra) => `• *${x.id}* ${x.condominio} — ${limpo(x.problema, 70)}${extra ? `\n   ↳ ${limpo(extra, 110)}` : ''}`;
  const bloco = (titulo, l, f) => (l.length ? `\n${titulo} (${l.length}):\n${l.slice(0, max).map((x) => lin(x, f(x))).join('\n')}${l.length > max ? `\n… e mais ${l.length - max} (veja na aba Apuração)` : ''}\n` : '');
  return `Conferidas: ${r.conferidas} ocorrência(s)${r.falhas ? ` · ${r.falhas} lote(s) falharam e serão conferidos na próxima leitura` : ''}.\n` +
    bloco('↩️ *Voltaram a pendente* — só tinham uma etapa feita', r.reabertas, (x) => `falta: ${x.falta}`) +
    bloco('✅ *Passaram a resolvidas* — a equipe já tinha entregue', r.resolvidas, (x) => x.motivo.replace(/^Resolvida na conferência: /, '')) +
    bloco('⚪ *Sem necessidade de atuação*', r.semAtuacao, (x) => x.motivo.replace(/^Sem atuação \(conferência\): /, '')) +
    bloco('❓ *Para você validar* — as mensagens não deixam decidir', r.duvidas, (x) => x.motivo.replace(/^Validar: /, ''));
}
