// DROPBOX (29/12/2026): acervo dos vídeos "portão no manual". App do tipo "pasta de aplicativos": a IA só enxerga Aplicativos/PORTAO MANUAL.
// Chave e segredo do app ficam nas variáveis do Railway (DROPBOX_APP_KEY / DROPBOX_APP_SECRET); a autorização é feita pelo Luiz
// (!dropbox conectar → link → !dropbox codigo XXXX) e só o token de renovação fica guardado no banco.
import { getSetting, setSetting } from './db.js';

const KEY = () => process.env.DROPBOX_APP_KEY || '';
const SECRET = () => process.env.DROPBOX_APP_SECRET || '';
export const configurado = () => !!(KEY() && SECRET());
export const conectado = async () => configurado() && !!(await getSetting('dropbox_refresh'));
export const linkAutorizacao = () => `https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(KEY())}&response_type=code&token_access_type=offline`;

async function pedirToken(params) {
  const res = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, client_id: KEY(), client_secret: SECRET() }).toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Dropbox recusou (${res.status}): ${j.error_description || j.error || 'sem detalhe'}`);
  return j;
}
export async function trocarCodigo(codigo) {
  const j = await pedirToken({ grant_type: 'authorization_code', code: String(codigo).trim() });
  if (!j.refresh_token) throw new Error('o Dropbox não devolveu o token de renovação');
  await setSetting('dropbox_refresh', j.refresh_token);
  cache = { token: j.access_token, ate: Date.now() + (Number(j.expires_in) || 14400) * 1000 - 300000 };
  return true;
}
let cache = { token: null, ate: 0 };
async function token() {
  if (cache.token && Date.now() < cache.ate) return cache.token;
  const r = await getSetting('dropbox_refresh');
  if (!r) throw new Error('Dropbox ainda não conectado (!dropbox conectar)');
  const j = await pedirToken({ grant_type: 'refresh_token', refresh_token: r });
  cache = { token: j.access_token, ate: Date.now() + (Number(j.expires_in) || 14400) * 1000 - 300000 };
  return cache.token;
}
// o cabeçalho Dropbox-API-Arg só aceita ASCII: acentos vão como \uXXXX
const arg = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
export const nomeArquivo = (nome, ext = 'mp4') => `/${String(nome).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()}.${ext}`;

export async function enviarArquivo(caminho, buffer) {
  const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': arg({ path: caminho, mode: 'overwrite', mute: true }) },
    body: buffer,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`upload no Dropbox falhou (${res.status}): ${j.error_summary || 'sem detalhe'}`);
  return j.path_display || caminho;
}
export async function baixarArquivo(caminho) {
  const res = await fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Dropbox-API-Arg': arg({ path: caminho }) },
  });
  if (!res.ok) throw new Error(`download do Dropbox falhou (${res.status}): ${(await res.text()).slice(0, 120)}`);
  return Buffer.from(await res.arrayBuffer());
}

// lista os arquivos da pasta do app (todas as páginas, com subpastas)
export async function listarArquivos() {
  const chamar = async (url, corpo) => {
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`não consegui listar a pasta do Dropbox (${res.status}): ${j.error_summary || 'sem detalhe'}`);
    return j;
  };
  let j = await chamar('https://api.dropboxapi.com/2/files/list_folder', { path: '', recursive: true, limit: 500 });
  const l = [...(j.entries || [])];
  while (j.has_more) { j = await chamar('https://api.dropboxapi.com/2/files/list_folder/continue', { cursor: j.cursor }); l.push(...(j.entries || [])); }
  return l.filter((e) => e['.tag'] === 'file').map((e) => ({ nome: e.name, caminho: e.path_display, tamanho: e.size }));
}
