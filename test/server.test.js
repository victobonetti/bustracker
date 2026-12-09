// Testa o servidor contra um Olho Vivo falso (não precisa de token nem de rede).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

let falso, app, base;
let logins = 0, expirar = false;

before(async () => {
  falso = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (b, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (u.pathname === '/Login/Autenticar') {
      logins++;
      res.setHeader('set-cookie', 'apiCredentials=abc; path=/; HttpOnly');
      return send(u.searchParams.get('token') === 'tok');
    }
    if (req.headers.cookie !== 'apiCredentials=abc') return send({ Message: 'Authorization has been denied' }, 401);
    if (u.pathname === '/Linha/BuscarLinhaSentido') {
      if (u.searchParams.get('termosBusca') !== '8000-10') return send([]);
      const sl = Number(u.searchParams.get('sentido'));
      return send([{ cl: 33000 + sl, lc: false, lt: '8000', tl: 10, sl, tp: 'PCA. RAMOS', ts: 'LAPA' }]);
    }
    if (u.pathname === '/Posicao/Linha' && expirar) { expirar = false; return send(false); }
    if (u.pathname === '/Posicao/Linha') return send({ hr: '14:32', vs: [{ p: 11001, a: true, ta: '2026-12-07T17:31:50Z', py: -23.5, px: -46.6 }] });
    if (u.pathname === '/Parada/BuscarParadasPorLinha') return send([
      { cp: 1, np: 'A', ed: 'Rua A', py: -23.51, px: -46.61 },
      { cp: 2, np: 'B', ed: 'Rua B', py: -23.52, px: -46.62 },
    ]);
    if (u.pathname === '/Previsao/Linha') return send({ hr: '14:32', ps: [{ cp: 2, vs: [{ p: 11001, t: '14:40' }] }] });
    send({}, 404);
  }).listen(0);
  await new Promise((r) => falso.once('listening', r));
  process.env.OLHOVIVO_BASE = `http://127.0.0.1:${falso.address().port}`;
  process.env.SPTRANS_TOKEN = 'tok';
  const { servidor } = await import('../server.js');
  app = servidor.listen(0);
  await new Promise((r) => app.once('listening', r));
  base = `http://127.0.0.1:${app.address().port}`;
});

after(() => { falso.close(); app.close(); });

test('consulta linha e sentido', async () => {
  const r = await fetch(`${base}/api/onibus?codigo=8000-10&sentido=2`);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.deepEqual(d.linha, { id: 33002, codigo: '8000-10', sentido: 2, origem: 'LAPA', destino: 'PCA. RAMOS', circular: false });
  assert.equal(d.onibus.length, 1);
  assert.equal(d.paradas.length, 2);
  assert.deepEqual(d.paradas[1].chegadas, [{ prefixo: 11001, horario: '14:40' }]);
});

test('linha inexistente → 404', async () => {
  const r = await fetch(`${base}/api/onibus?codigo=9999-99&sentido=1`);
  assert.equal(r.status, 404);
});

test('código inválido → 400', async () => {
  const r = await fetch(`${base}/api/onibus?codigo=${encodeURIComponent('<x>')}`);
  assert.equal(r.status, 400);
});

test('serve o app e bloqueia path traversal', async () => {
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.notEqual((await fetch(`${base}/..%2fserver.js`)).status, 200);
});

test('sessão expirada em silêncio (false) → reautentica e repete', async () => {
  const antes = logins;
  expirar = true;
  const r = await fetch(`${base}/api/onibus?codigo=8000-10&sentido=1`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).onibus.length, 1);
  assert.equal(logins, antes + 1);
});

test('ordena paradas embaralhadas no trajeto', async () => {
  const { ordenarParadas } = await import('../server.js');
  const reta = Array.from({ length: 12 }, (_, i) => ({ id: i, lat: -23.5, lon: -46.70 + i * 0.005 }));
  const embaralhada = [5, 0, 9, 2, 11, 7, 1, 4, 10, 3, 8, 6].map((i) => reta[i]);
  const ids = ordenarParadas(embaralhada).map((p) => p.id);
  const esperado = reta.map((p) => p.id);
  assert.ok(String(ids) === String(esperado) || String(ids) === String([...esperado].reverse()), ids.join());
});
