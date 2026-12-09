// Núcleo do bustracker: cliente da API Olho Vivo + dados do GTFS.
// Usado pelo servidor local (server.js) e pela função da Vercel (api/onibus.js).
import { readFileSync } from 'node:fs';

const TOKEN = (process.env.SPTRANS_TOKEN || '').replace(/[\s"']/g, ''); // tira lixo de copiar/colar
const RENOVA_MS = 10 * 60 * 1000; // a sessão expira em silêncio: renova antes
const BASE = process.env.OLHOVIVO_BASE || 'https://api.olhovivo.sptrans.com.br/v2.1';

// Traçado real e paradas em ordem, extraídos do GTFS (scripts/gtfs.js). Opcional.
let GTFS = { linhas: {}, paradas: {} };
try {
  GTFS = JSON.parse(readFileSync(process.env.GTFS_ARQUIVO || new URL('../data/linhas.json', import.meta.url)));
  console.log(`[bustracker] GTFS de ${GTFS.gerado}: ${Object.keys(GTFS.linhas).length} linhas`);
} catch {
  console.warn('[bustracker] data/linhas.json ausente — rotas aproximadas pelas paradas da Olho Vivo.');
}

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
async function buscarLinha(termo, sentido) {
  const linhas = await ov(`/Linha/BuscarLinhaSentido?termosBusca=${encodeURIComponent(termo)}&sentido=${sentido}`);
  if (!Array.isArray(linhas) || linhas.length === 0) return null;
  const exata = linhas.find((l) => `${l.lt}-${l.tl}`.toUpperCase() === termo);
  if (exata) return exata;
  // só o número (ex.: "8000"): prefere a linha base (-10)
  const mesmoNumero = linhas.filter((l) => String(l.lt).toUpperCase() === termo);
  return mesmoNumero.find((l) => l.tl === 10) || mesmoNumero[0] || linhas[0];
}

// A Olho Vivo devolve as paradas fora de ordem. Reconstrói o trajeto:
// começa numa ponta, vai sempre para a parada mais próxima e desfaz cruzamentos (2-opt).
export function ordenarParadas(paradas) {
  const n = paradas.length;
  if (n < 3) return paradas;
  const k = Math.cos((paradas[0].lat * Math.PI) / 180);
  const d = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * k);

  // ponta: parada mais distante de qualquer outra (extremo do trajeto)
  let inicio = paradas[0];
  for (let i = 0; i < 2; i++) inicio = paradas.reduce((m, p) => (d(inicio, p) > d(inicio, m) ? p : m));

  const restantes = new Set(paradas);
  const rota = [inicio];
  restantes.delete(inicio);
  while (restantes.size) {
    const ult = rota[rota.length - 1];
    let prox = null;
    for (const p of restantes) if (!prox || d(ult, p) < d(ult, prox)) prox = p;
    rota.push(prox);
    restantes.delete(prox);
  }

  for (let melhorou = true, voltas = 0; melhorou && voltas < 50; voltas++) {
    melhorou = false;
    for (let i = 0; i < n - 2; i++) {
      for (let j = i + 2; j < n; j++) {
        const antes = d(rota[i], rota[i + 1]) + (j + 1 < n ? d(rota[j], rota[j + 1]) : 0);
        const depois = d(rota[i], rota[j]) + (j + 1 < n ? d(rota[i + 1], rota[j + 1]) : 0);
        if (depois + 1e-12 < antes) {
          rota.splice(i + 1, j - i, ...rota.slice(i + 1, j + 1).reverse());
          melhorou = true;
        }
      }
    }
  }
  return rota;
}

function decodificar(str) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  const num = () => {
    let r = 0, sh = 0, b;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < str.length) { lat += num(); lon += num(); pts.push([lat / 1e5, lon / 1e5]); }
  return pts;
}

const normalizar = (s) =>
  String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) || [];

// Escolhe o sentido do GTFS que corresponde ao sentido da Olho Vivo:
// 1º pelas paradas em comum (códigos iguais nas duas fontes), 2º pelo destino (headsign).
export function sentidoGtfs(sentidos, destino, sl, idsOlhoVivo = new Set()) {
  if (!sentidos?.length) return null;
  if (sentidos.length === 1) return sentidos[0];
  const comuns = sentidos.map((s) => s.paradas.filter((id) => idsOlhoVivo.has(id)).length);
  if (comuns[0] !== comuns[1]) return comuns[0] > comuns[1] ? sentidos[0] : sentidos[1];
  const alvo = new Set(normalizar(destino));
  const nota = sentidos.map((s) => normalizar(s.destino).filter((t) => alvo.has(t)).length);
  if (nota[0] !== nota[1]) return nota[0] > nota[1] ? sentidos[0] : sentidos[1];
  return sentidos[sl === 1 ? 0 : 1];
}

// Cache curto em memória: vários usuários (ou atualizações a cada 10 s) não multiplicam as
// chamadas à SPTrans. Cada ônibus reporta a posição a cada ~45 s, então 5 s não perde nada.
const cache = new Map();
async function guardado(chave, ttlMs, buscar) {
  const c = cache.get(chave);
  if (c && Date.now() - c.em < ttlMs) return c.valor;
  const valor = await buscar();
  cache.set(chave, { em: Date.now(), valor });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return valor;
}
const MIN = 60 * 1000;

// "HH:MM" (horário de São Paulo) -> minutos a partir de agora
const horaSP = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function minutosAte(hhmm, agora = new Date()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m) return null;
  const [h, mi, se] = horaSP.format(agora).split(':').map(Number);
  let diff = Number(m[1]) * 60 + Number(m[2]) - (h * 60 + mi + se / 60);
  if (diff < -720) diff += 1440; // passou da meia-noite
  if (diff > 720) diff -= 1440;
  return Math.max(0, Math.round(diff));
}

export async function consultar(codigo, sentido, { leve = false } = {}) {
  const termo = codigo.trim().toUpperCase();
  const l = await guardado(`linha:${termo}:${sentido}`, 60 * MIN, () => buscarLinha(termo, sentido));
  if (!l) throw httpErro(404, 'Linha não encontrada.');

  // Na prática (conferido com as paradas de cada sentido), o sentido 1 vai PARA o
  // terminal principal (tp) e o 2 para o secundário (ts), ao contrário do que diz a documentação.
  const destino = l.sl === 1 ? l.tp : l.ts;
  const origem = l.sl === 1 ? l.ts : l.tp;

  const [posicao, paradas, previsao] = await Promise.all([
    guardado(`pos:${l.cl}`, 5000, () => ov(`/Posicao/Linha?codigoLinha=${l.cl}`)),
    guardado(`par:${l.cl}`, 60 * MIN, () => ov(`/Parada/BuscarParadasPorLinha?codigoLinha=${l.cl}`).catch(() => [])),
    guardado(`prev:${l.cl}`, 10000, () => ov(`/Previsao/Linha?codigoLinha=${l.cl}`).catch(() => ({ ps: [] }))),
  ]);
  const idsOlhoVivo = new Set([
    ...(Array.isArray(paradas) ? paradas : []).map((p) => String(p.cp)),
    ...(previsao?.ps || []).map((p) => String(p.cp)),
  ]);
  const gtfs = sentidoGtfs(GTFS.linhas[`${l.lt}-${l.tl}`], destino, l.sl, idsOlhoVivo);

  const agora = new Date();
  const nomeParada = new Map();
  const prev = new Map();
  const proxima = new Map(); // prefixo -> { parada, horario, minutos } mais cedo
  for (const p of previsao?.ps || []) {
    const id = String(p.cp);
    nomeParada.set(id, p.np);
    const vs = (p.vs || [])
      .map((v) => ({ prefixo: String(v.p), horario: v.t, minutos: minutosAte(v.t, agora) }))
      .sort((a, b) => (a.minutos ?? 1e9) - (b.minutos ?? 1e9));
    prev.set(id, vs);
    for (const v of vs) {
      const atual = proxima.get(v.prefixo);
      if (!atual || (v.minutos ?? 1e9) < (atual.minutos ?? 1e9)) proxima.set(v.prefixo, { id, horario: v.horario, minutos: v.minutos });
    }
  }
  const chegadas = (id) => (prev.get(String(id)) || []).slice(0, 3);

  const listaParadas = gtfs
    ? gtfs.paradas.map((id) => {
        const [lat, lon, nome, endereco] = GTFS.paradas[id];
        nomeParada.set(id, nome);
        return { id: Number(id), nome, endereco, lat, lon, chegadas: chegadas(id) };
      })
    : ordenarParadas((Array.isArray(paradas) ? paradas : []).map((p) => ({
        id: p.cp, nome: p.np, endereco: p.ed, lat: p.py, lon: p.px, chegadas: chegadas(p.cp),
      })));

  const resposta = {
    linha: { id: l.cl, codigo: `${l.lt}-${l.tl}`, sentido: l.sl, origem, destino, circular: Boolean(l.lc) },
    agora: agora.toISOString(), // relógio do servidor, para o app calcular a idade de cada posição
    atualizado: posicao?.hr || null,
    onibus: (posicao?.vs || []).map((v) => {
      const px = proxima.get(String(v.p));
      return {
        prefixo: String(v.p),
        acessivel: v.a,
        lat: v.py,
        lon: v.px,
        visto: v.ta,
        proxima: px ? { parada: nomeParada.get(px.id) || '', horario: px.horario, minutos: px.minutos } : null,
      };
    }),
  };
  if (leve) {
    // atualização: só o que muda (previsões por parada), sem traçado nem dados fixos das paradas
    resposta.paradas = listaParadas.filter((p) => p.chegadas.length).map((p) => ({ id: p.id, chegadas: p.chegadas }));
  } else {
    resposta.paradas = listaParadas;
    resposta.rota = gtfs ? decodificar(gtfs.tracado) : null;
  }
  return resposta;
}

// ---------- endpoint /api/onibus (Node http e Vercel usam a mesma assinatura) ----------
function json(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(corpo));
}

export async function apiOnibus(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const codigo = (url.searchParams.get('codigo') || '').trim();
    const sentido = url.searchParams.get('sentido') === '2' ? 2 : 1;
    if (!/^[\w-]{1,12}$/.test(codigo)) return json(res, 400, { erro: 'Código de linha inválido.' });
    return json(res, 200, await consultar(codigo, sentido, { leve: url.searchParams.get('leve') === '1' }));
  } catch (e) {
    console.error('[bustracker]', e.message);
    return json(res, e.status || 500, { erro: e.status ? e.message : 'Erro interno.' });
  }
}
