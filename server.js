// bustracker — servidor local / Docker: arquivos estáticos + /api/onibus.
// Sem dependências. Node >= 20.12. Na Vercel, o mesmo endpoint roda em api/onibus.js.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(); } catch { /* sem .env: usa variáveis do ambiente */ }

const { apiOnibus } = await import('./lib/onibus.js'); // depois do .env

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');

// ---------- HTTP ----------
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function json(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(corpo));
}

async function estatico(res, pathname) {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const arquivo = join(PUBLIC, rel);
  if (!arquivo.startsWith(PUBLIC)) return json(res, 403, { erro: 'Proibido' });
  try {
    const dados = await readFile(arquivo);
    res.writeHead(200, {
      'content-type': TIPOS[extname(arquivo)] || 'application/octet-stream',
      'cache-control': extname(arquivo) === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(dados);
  } catch {
    json(res, 404, { erro: 'Não encontrado' });
  }
}

export const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (url.pathname === '/api/onibus') return apiOnibus(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { erro: 'Método não permitido' });
    return estatico(res, url.pathname);
  } catch (e) {
    console.error('[bustracker]', e.message);
    return json(res, e.status || 500, { erro: e.status ? e.message : 'Erro interno.' });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  servidor.listen(PORT, () => console.log(`[bustracker] http://localhost:${PORT}`));
}
