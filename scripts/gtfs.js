// Gera data/linhas.json a partir do GTFS da SPTrans (traçado real + todas as paradas em ordem).
// Uso: node scripts/gtfs.js <pasta-do-gtfs-descompactado>
// O GTFS é baixado (com login) em https://www.sptrans.com.br/desenvolvedores/
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const pasta = process.argv[2];
if (!pasta) {
  console.error('uso: node scripts/gtfs.js <pasta-do-gtfs>');
  process.exit(1);
}
const SAIDA = new URL('../data/linhas.json', import.meta.url);
const SAIDA_BUSCA = new URL('../public/linhas.json', import.meta.url); // autopreencher no app
const TOLERANCIA = 0.00004; // ~4 m: simplificação do traçado

// CSV com aspas (o GTFS da SPTrans usa vírgulas dentro de campos entre aspas)
function campos(linha) {
  const out = [];
  let cur = '', aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (aspas) {
      if (c === '"' && linha[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') aspas = false;
      else cur += c;
    } else if (c === '"') aspas = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

async function ler(arquivo, cada) {
  const rl = createInterface({ input: createReadStream(join(pasta, arquivo)), crlfDelay: Infinity });
  let cab = null;
  for await (const bruta of rl) {
    const linha = bruta.replace(/^﻿/, '');
    if (!linha.trim()) continue;
    const v = campos(linha);
    if (!cab) { cab = v; continue; }
    const o = {};
    cab.forEach((k, i) => (o[k] = v[i]));
    cada(o);
  }
}

// Douglas-Peucker
function simplificar(pts, tol) {
  if (pts.length < 3) return pts;
  const manter = new Uint8Array(pts.length);
  manter[0] = manter[pts.length - 1] = 1;
  const pilha = [[0, pts.length - 1]];
  while (pilha.length) {
    const [a, b] = pilha.pop();
    const [ay, ax] = pts[a], [by, bx] = pts[b];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [py, px] = pts[i];
      let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol) { manter[idx] = 1; pilha.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => manter[i]);
}

// Polyline codificada (formato do Google, precisão 1e-5): compacta e fácil de decodificar
function codificar(pts) {
  let s = '', plat = 0, plon = 0;
  const num = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    s += String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of pts) {
    const a = Math.round(lat * 1e5), b = Math.round(lon * 1e5);
    num(a - plat); num(b - plon);
    plat = a; plon = b;
  }
  return s;
}

const viagens = new Map(); // trip_id -> { rota, destino, shape }
await ler('trips.txt', (t) => viagens.set(t.trip_id, { rota: t.route_id, direcao: Number(t.direction_id) || 0, destino: t.trip_headsign, shape: t.shape_id, paradas: [] }));

const rotas = new Map(); // só ônibus (route_type 3): metrô e CPTM não estão na Olho Vivo
await ler('routes.txt', (r) => { if (r.route_type === '3') rotas.set(r.route_id, r.route_long_name.trim()); });

const shapesUsados = new Set([...viagens.values()].map((v) => v.shape));
const shapes = new Map();
await ler('shapes.txt', (p) => {
  if (!shapesUsados.has(p.shape_id)) return;
  if (!shapes.has(p.shape_id)) shapes.set(p.shape_id, []);
  shapes.get(p.shape_id).push([+p.shape_pt_sequence, +p.shape_pt_lat, +p.shape_pt_lon]);
});

await ler('stop_times.txt', (st) => {
  const v = viagens.get(st.trip_id);
  if (v) v.paradas.push([+st.stop_sequence, st.stop_id]);
});

const usadas = new Set();
for (const v of viagens.values()) v.paradas.sort((a, b) => a[0] - b[0]).forEach(([, id]) => usadas.add(id));

const paradas = {};
await ler('stops.txt', (s) => {
  if (!usadas.has(s.stop_id)) return;
  const endereco = (s.stop_desc || '').split(/\s*Ref\.?:/i)[0].trim();
  paradas[s.stop_id] = [+(+s.stop_lat).toFixed(6), +(+s.stop_lon).toFixed(6), s.stop_name.trim(), endereco];
});

const linhas = {};
let pontosAntes = 0, pontosDepois = 0;
for (const v of viagens.values()) {
  const pts = (shapes.get(v.shape) || []).sort((a, b) => a[0] - b[0]).map(([, la, lo]) => [la, lo]);
  const simples = simplificar(pts, TOLERANCIA);
  pontosAntes += pts.length; pontosDepois += simples.length;
  (linhas[v.rota] ||= []).push({
    direcao: v.direcao,
    destino: v.destino,
    tracado: codificar(simples),
    paradas: v.paradas.map(([, id]) => id).filter((id) => paradas[id]),
  });
}

// sentidos em ordem de direction_id: o 0 corresponde ao sentido 1 da Olho Vivo (conferido em várias linhas)
for (const lista of Object.values(linhas)) lista.sort((a, b) => a.direcao - b.direcao);

// [código, nome, destino do sentido 1, destino do sentido 2]
const busca = [...rotas]
  .filter(([id]) => linhas[id])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([id, nome]) => [id, nome, ...linhas[id].map((s) => s.destino)]);
writeFileSync(SAIDA_BUSCA, JSON.stringify(busca));
console.log(`${busca.length} linhas de ônibus na busca`);

writeFileSync(SAIDA, JSON.stringify({ gerado: new Date().toISOString().slice(0, 10), linhas, paradas }));
console.log(`${Object.keys(linhas).length} linhas, ${viagens.size} sentidos, ${Object.keys(paradas).length} paradas`);
console.log(`traçado: ${pontosAntes} → ${pontosDepois} pontos`);
