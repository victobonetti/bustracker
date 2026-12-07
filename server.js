// bustracker — servidor mínimo: proxy autenticado para a API Olho Vivo + arquivos estáticos.
// Sem dependências. Node >= 20.12.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(); } catch { /* sem .env: usa variáveis do ambiente */ }

const PORT = Number(process.env.PORT) || 3000;
const TOKEN = (process.env.SPTRANS_TOKEN || '').replace(/[\s"']/g, ''); // tira lixo de copiar/colar
const RENOVA_MS = 10 * 60 * 1000; // a sessão expira em silêncio: renova antes
const BASE = process.env.OLHOVIVO_BASE || 'https://api.olhovivo.sptrans.com.br/v2.1';
const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');

if (!TOKEN) console.warn('[bustracker] SPTRANS_TOKEN não definido — a API vai recusar as consultas.');

// ---------- Olho Vivo ----------
let cookie = null;
let autenticadoEm = 0;

async function autenticar() {
  const res = await fetch(`${BASE}/Login/Autenticar?token=${encodeURIComponent(TOKEN || '')}`, { method: 'POST', body: '' });
  const ok = (await res.text()).trim() === 'true';
  if (!ok) throw httpErro(502, 'Falha ao autenticar na API Olho Vivo (verifique SPTRANS_TOKEN).');
  cookie = (res.headers.getSetCookie?.() || [])
    .map((c) => c.split(';')[0])
    .join('; ');
  autenticadoEm = Date.now();
}

async function ov(path, tentativa = 0) {
  if (!cookie || Date.now() - autenticadoEm > RENOVA_MS) await autenticar();
  const res = await fetch(`${BASE}${path}`, { headers: { cookie } });
  const dados = res.ok ? await res.json() : null;
  // sessão expirada aparece como 401 ou como um `false` no lugar dos dados
  if ((res.status === 401 || dados === false) && tentativa === 0) {
    cookie = null;
    return ov(path, 1);
  }
  if (!res.ok) throw httpErro(502, `Olho Vivo respondeu ${res.status}.`);
  return dados;
}

function httpErro(status, mensagem) {
  return Object.assign(new Error(mensagem), { status });
}

// "8000-10" ou "8000" -> linha correspondente no sentido pedido
async function buscarLinha(codigo, sentido) {
  const termo = codigo.trim().toUpperCase();
  const linhas = await ov(`/Linha/BuscarLinhaSentido?termosBusca=${encodeURIComponent(termo)}&sentido=${sentido}`);
  if (!Array.isArray(linhas) || linhas.length === 0) return null;
  const exata = linhas.find((l) => `${l.lt}-${l.tl}`.toUpperCase() === termo);
  return exata || linhas.find((l) => String(l.lt).toUpperCase() === termo) || linhas[0];
}

export async function consultar(codigo, sentido) {
  const l = await buscarLinha(codigo, sentido);
  if (!l) throw httpErro(404, 'Linha não encontrada.');

  const [posicao, paradas, previsao] = await Promise.all([
    ov(`/Posicao/Linha?codigoLinha=${l.cl}`),
    ov(`/Parada/BuscarParadasPorLinha?codigoLinha=${l.cl}`).catch(() => []),
    ov(`/Previsao/Linha?codigoLinha=${l.cl}`).catch(() => ({ ps: [] })),
  ]);

  const prev = new Map((previsao?.ps || []).map((p) => [p.cp, p.vs || []]));
  const ida = l.sl === 1;

  return {
    linha: {
      id: l.cl,
      codigo: `${l.lt}-${l.tl}`,
      sentido: l.sl,
      origem: ida ? l.tp : l.ts,
      destino: ida ? l.ts : l.tp,
      circular: Boolean(l.lc),
    },
    atualizado: posicao?.hr || null,
    onibus: (posicao?.vs || []).map((v) => ({
      prefixo: v.p,
      acessivel: v.a,
      lat: v.py,
      lon: v.px,
      visto: v.ta,
    })),
    paradas: (Array.isArray(paradas) ? paradas : []).map((p) => ({
      id: p.cp,
      nome: p.np,
      endereco: p.ed,
      lat: p.py,
      lon: p.px,
      chegadas: (prev.get(p.cp) || []).slice(0, 3).map((v) => ({ prefixo: v.p, horario: v.t })),
    })),
  };
}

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
    if (url.pathname === '/api/onibus') {
      const codigo = (url.searchParams.get('codigo') || '').trim();
      const sentido = url.searchParams.get('sentido') === '2' ? 2 : 1;
      if (!/^[\w-]{1,12}$/.test(codigo)) return json(res, 400, { erro: 'Código de linha inválido.' });
      return json(res, 200, await consultar(codigo, sentido));
    }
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
