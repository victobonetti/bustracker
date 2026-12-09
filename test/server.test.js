// Testa o servidor contra um Olho Vivo falso (não precisa de token nem de rede).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
      const termo = u.searchParams.get('termosBusca');
      const sl = Number(u.searchParams.get('sentido'));
      if (termo === '8000-10') return send([{ cl: 33000 + sl, lc: false, lt: '8000', tl: 10, sl, tp: 'PCA. RAMOS', ts: 'LAPA' }]);
      if (termo === '7000-10') return send([{ cl: 44000 + sl, lc: false, lt: '7000', tl: 10, sl, tp: 'X', ts: 'Y' }]);
      return send([]);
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
  // GTFS mínimo: 8000-10 com dois sentidos (destinos como no GTFS real)
  const arq = join(mkdtempSync(join(tmpdir(), 'bt-')), 'linhas.json');
  writeFileSync(arq, JSON.stringify({
    gerado: 'teste',
    linhas: {
      '8000-10': [
        { destino: 'Pça. Ramos De Azevedo', tracado: '~ylnC~pl{Gn}@n}@', paradas: ['2', '1'] },
        { destino: 'Term. Lapa', tracado: '~ylnC~pl{Go}@o}@', paradas: ['1', '2', '3'] },
      ],
    },
    paradas: {
      1: [-23.51, -46.61, 'A', 'Rua A'],
      2: [-23.52, -46.62, 'B', 'Rua B'],
      3: [-23.53, -46.63, 'C', 'Rua C'],
    },
  }));
  process.env.GTFS_ARQUIVO = arq;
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
  // sentido 2 vai para o terminal secundário (ts = LAPA)
  assert.deepEqual(d.linha, { id: 33002, codigo: '8000-10', sentido: 2, origem: 'PCA. RAMOS', destino: 'LAPA', circular: false });
  assert.equal(d.onibus.length, 1);
  assert.deepEqual(d.paradas.map((p) => p.nome), ['A', 'B', 'C']);
  assert.equal(d.paradas[1].chegadas.length, 1);
  assert.equal(d.paradas[1].chegadas[0].prefixo, '11001');
  assert.equal(d.paradas[1].chegadas[0].horario, '14:40');
  assert.equal(typeof d.paradas[1].chegadas[0].minutos, 'number');
  // próxima parada do ônibus vem da previsão
  assert.equal(d.onibus[0].proxima.parada, 'B');
  assert.equal(d.onibus[0].proxima.horario, '14:40');
  assert.ok(d.agora);
  assert.equal(d.rota.length, 2);
  assert.ok(Math.abs(d.rota[0][0] + 23.5) < 0.01);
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
  const { ordenarParadas } = await import('../lib/onibus.js');
  const reta = Array.from({ length: 12 }, (_, i) => ({ id: i, lat: -23.5, lon: -46.70 + i * 0.005 }));
  const embaralhada = [5, 0, 9, 2, 11, 7, 1, 4, 10, 3, 8, 6].map((i) => reta[i]);
  const ids = ordenarParadas(embaralhada).map((p) => p.id);
  const esperado = reta.map((p) => p.id);
  assert.ok(String(ids) === String(esperado) || String(ids) === String([...esperado].reverse()), ids.join());
});

test('linha fora do GTFS usa as paradas da Olho Vivo, em ordem', async () => {
  const d = await (await fetch(`${base}/api/onibus?codigo=7000-10&sentido=1`)).json();
  assert.equal(d.rota, null);
  assert.deepEqual(d.paradas.map((p) => p.nome), ['A', 'B']);
  assert.equal(d.paradas[1].chegadas[0].horario, '14:40');
});

test('modo leve: sem traçado, só previsões', async () => {
  const d = await (await fetch(`${base}/api/onibus?codigo=8000-10&sentido=2&leve=1`)).json();
  assert.equal(d.rota, undefined);
  assert.deepEqual(d.paradas.map((p) => p.id), [2]);
  assert.equal(d.onibus.length, 1);
});

test('minutos até um horário de São Paulo', async () => {
  const { minutosAte } = await import('../lib/onibus.js');
  const agora = new Date('2026-12-09T12:00:00Z'); // 09:00 em São Paulo
  assert.equal(minutosAte('09:07', agora), 7);
  assert.equal(minutosAte('08:59', agora), 0); // já passou: 0
  assert.equal(minutosAte('xx', agora), null);
  assert.equal(minutosAte('00:05', new Date('2026-12-10T02:58:00Z')), 7); // 23:58 -> 00:05
});

test('sentido do GTFS escolhido pelas paradas em comum com a Olho Vivo', async () => {
  const { sentidoGtfs } = await import('../lib/onibus.js');
  const sentidos = [{ destino: 'Centro', paradas: ['1', '2'] }, { destino: 'Bairro', paradas: ['3', '4'] }];
  // paradas em comum vencem o nome do destino
  assert.equal(sentidoGtfs(sentidos, 'CENTRO', 1, new Set(['3', '4'])).destino, 'Bairro');
  // sem paradas em comum, usa o destino
  assert.equal(sentidoGtfs(sentidos, 'BAIRRO', 1, new Set()).destino, 'Bairro');
});
