// bustracker — front-end. Digite a linha, escolha o sentido, veja os ônibus.
(() => {
  const ATUALIZA_MS = 10000;      // cada ônibus reporta a cada ~45 s; 10 s pega cada novidade cedo
  const MAX_PROJECAO_S = 50;      // até quanto tempo após o último reporte estimamos o movimento
  const DIST_ROTA_M = 120;        // mais longe que isso do traçado: ônibus fora da rota
  const VEL_PADRAO = 3.5;         // m/s (~13 km/h, média de ônibus em SP) até medir a real
  // Estimativa de movimento calibrada com dados reais (4 linhas, 400 reportes): velocidade média
  // dos últimos 3 min × 0,6 erra 69 m em média, contra 96 m deixando o ônibus parado no último reporte.
  const JANELA_VEL_MS = 180000;
  const FATOR_VEL = 0.6;
  const SP = [-23.5505, -46.6333];

  const $ = (s) => document.querySelector(s);
  const form = $('#busca');
  const campo = $('#codigo');
  const info = $('#info');

  const mapa = L.map('mapa', { zoomControl: false, attributionControl: true, zoomSnap: 0.25 }).setView(SP, 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap · dados SPTrans',
  }).addTo(mapa);

  const camadaRota = L.layerGroup().addTo(mapa);
  const camadaOnibus = L.layerGroup().addTo(mapa);

  let atual = null;          // { codigo, sentido }
  let timer = null;
  let rota = null;           // { pts: [[lat,lon]], acum: [m], k, total }
  let paradas = new Map();   // id -> { dados, marcador, html }
  let onibus = new Map();    // prefixo -> estado
  let difRelogio = 0;        // relógio do servidor - relógio local (ms)
  let minha = null;          // id da parada acompanhada ("sua parada")
  let catalogo = [];         // [[código, nome, destino sentido 1, destino sentido 2]] para o autopreencher

  const DEBUG = new URLSearchParams(location.search).has('debug');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const agoraServidor = () => Date.now() + difRelogio;

  // ---------- geometria do traçado (metros, aproximação plana local) ----------
  const M_POR_GRAU = 111320;

  function prepararRota(pts) {
    if (!pts || pts.length < 2) return null;
    const k = Math.cos((pts[0][0] * Math.PI) / 180);
    const acum = [0];
    for (let i = 1; i < pts.length; i++) {
      const dy = (pts[i][0] - pts[i - 1][0]) * M_POR_GRAU;
      const dx = (pts[i][1] - pts[i - 1][1]) * M_POR_GRAU * k;
      acum.push(acum[i - 1] + Math.hypot(dx, dy));
    }
    return { pts, acum, k, total: acum[acum.length - 1] };
  }

  // ponto mais próximo no traçado: distância percorrida (s) e afastamento (m)
  function projetar(lat, lon) {
    const { pts, acum, k } = rota;
    let melhor = { s: 0, dist: Infinity };
    for (let i = 0; i < pts.length - 1; i++) {
      const ay = pts[i][0] * M_POR_GRAU, ax = pts[i][1] * M_POR_GRAU * k;
      const by = pts[i + 1][0] * M_POR_GRAU, bx = pts[i + 1][1] * M_POR_GRAU * k;
      const py = lat * M_POR_GRAU, px = lon * M_POR_GRAU * k;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
      const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (dist < melhor.dist) melhor = { s: acum[i] + t * (acum[i + 1] - acum[i]), dist };
    }
    return melhor;
  }

  // posição e rumo (graus, 0 = norte, horário) a uma distância s do início
  function pontoEm(s) {
    const { pts, acum, k, total } = rota;
    s = Math.max(0, Math.min(total, s));
    let lo = 0, hi = acum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (acum[m] <= s) lo = m; else hi = m; }
    const seg = acum[hi] - acum[lo] || 1;
    const t = (s - acum[lo]) / seg;
    const [la, lo1] = pts[lo], [lb, lo2] = pts[hi];
    return {
      lat: la + (lb - la) * t,
      lon: lo1 + (lo2 - lo1) * t,
      rumo: rumoEntre(la, lo1, lb, lo2, k),
    };
  }

  function rumoEntre(la, loa, lb, lob, k = Math.cos((la * Math.PI) / 180)) {
    return (Math.atan2((lob - loa) * k, lb - la) * 180) / Math.PI;
  }

  function distM(a, b) {
    const k = Math.cos((a[0] * Math.PI) / 180);
    return Math.hypot((a[0] - b[0]) * M_POR_GRAU, (a[1] - b[1]) * M_POR_GRAU * k);
  }

  // ---------- textos ----------
  const emMin = (m) => (m == null ? '' : m <= 0 ? 'chegando' : `${m} min`);

  // ---------- previsão de chegada ----------
  // Velocidade da linha agora, tirada das próprias previsões da SPTrans (distância pela rua até
  // a parada ÷ tempo previsto). Calibra sozinha por linha e horário; serve para estimar as paradas
  // que a SPTrans não cobre.
  function velocidadeLinha() {
    const vs = [];
    const agora = agoraServidor();
    for (const p of paradas.values()) {
      if (p.s == null) continue;
      for (const c of p.sp) {
        const e = onibus.get(String(c.prefixo));
        if (!e?.naRota || c.minutos == null || c.minutos < 2) continue;
        const d = p.s - e.s;
        if (d > 200) vs.push(d / (c.minutos * 60 + (agora - e.t) / 1000));
      }
    }
    if (vs.length < 2) {
      for (const e of onibus.values()) if (e.v != null && e.v > 0.3) vs.push(e.v / FATOR_VEL);
    }
    if (!vs.length) return 4.2; // ~15 km/h
    vs.sort((a, b) => a - b);
    return Math.min(15, Math.max(1.5, vs[vs.length >> 1]));
  }

  // próximos ônibus de uma parada: previsão da SPTrans quando há; senão, estimativa própria (~)
  function previsaoParada(p, v = velocidadeLinha()) {
    const lista = [];
    const vistos = new Set();
    for (const c of p.sp) {
      if (c.minutos == null) continue;
      lista.push({ prefixo: String(c.prefixo), minutos: c.minutos, aprox: false });
      vistos.add(String(c.prefixo));
    }
    if (p.s != null) {
      for (const [prefixo, e] of onibus) {
        if (vistos.has(prefixo) || !e.naRota || e.sMostrado == null) continue;
        if (e.s < 150 && (e.v ?? 0) < 0.3) continue; // parado no terminal de saída: horário incerto
        const d = p.s - e.sMostrado;
        if (d < -20) continue; // já passou
        lista.push({ prefixo, minutos: Math.round(Math.max(0, d) / v / 60), aprox: true });
      }
    }
    return lista.sort((a, b) => a.minutos - b.minutos).slice(0, 3);
  }

  const textoPrev = (c) => `${c.aprox ? '~' : ''}${emMin(c.minutos)}`;

  function htmlParada(p, v) {
    const prev = previsaoParada(p, v);
    const lista = prev.length
      ? prev.map((c) => `<span class="eta">${textoPrev(c)}</span> <small>· ${esc(c.prefixo)}</small>`).join('<br>')
      : '<small>sem ônibus a caminho</small>';
    const aprox = prev.some((c) => c.aprox) ? '<br><small>~ estimativa pela posição do ônibus</small>' : '';
    return `<b>${esc(p.dados.nome || 'Parada')}</b><small>${esc(p.dados.endereco)}</small><br>${lista}${aprox}`;
  }

  function htmlOnibus(o) {
    const idade = Math.max(0, Math.round((agoraServidor() - Date.parse(o.visto)) / 1000));
    const prox = o.proxima
      ? `<br>Próxima: ${esc(o.proxima.parada)} · <span class="eta">${emMin(o.proxima.minutos)}</span>`
      : '';
    return `<b>Ônibus ${esc(o.prefixo)}</b><small>${o.acessivel ? 'acessível · ' : ''}posição de ${idade} s atrás</small>${prox}`;
  }

  function mostrar(titulo, detalhe = '', erro = false) {
    $('#titulo').textContent = titulo;
    $('#detalhe').textContent = detalhe;
    info.classList.toggle('erro', erro);
    info.hidden = false;
  }

  // ---------- desenho ----------
  const ESTILO_PARADA = { radius: 4, color: '#111', weight: 2, fillColor: '#fff', fillOpacity: 1 };
  const ESTILO_MINHA = { radius: 8, color: '#fff', weight: 3, fillColor: '#111', fillOpacity: 1 };

  function desenharRota(lista, pts) {
    camadaRota.clearLayers();
    paradas = new Map();
    rota = prepararRota(pts?.length ? pts : lista.map((p) => [p.lat, p.lon]));
    if (rota) L.polyline(rota.pts, { color: '#111', weight: 4, opacity: 0.55 }).addTo(camadaRota);
    for (const d of lista) {
      const id = String(d.id);
      const marcador = L.circleMarker([d.lat, d.lon], ESTILO_PARADA).bindPopup('').addTo(camadaRota);
      marcador.on('click', () => selecionarParada(id));
      paradas.set(id, { dados: d, marcador, html: '', sp: d.chegadas || [], s: rota ? projetar(d.lat, d.lon).s : null });
    }
  }

  // previsões da SPTrans mudam a cada atualização; a estimativa própria depende das posições
  function guardarPrevisoes(lista) {
    const novas = new Map(lista.map((p) => [String(p.id), p.chegadas]));
    for (const [id, p] of paradas) p.sp = novas.get(id) || [];
  }

  function atualizarTextosPrevisao() {
    const v = velocidadeLinha();
    for (const p of paradas.values()) {
      const html = htmlParada(p, v);
      if (html !== p.html) { p.html = html; p.marcador.setPopupContent(html); }
    }
    atualizarMinha(v);
  }

  // ---------- sua parada ----------
  function selecionarParada(id) {
    if (minha && paradas.get(minha)) paradas.get(minha).marcador.setStyle(ESTILO_PARADA);
    minha = id && paradas.has(id) ? id : null;
    if (minha) paradas.get(minha).marcador.setStyle(ESTILO_MINHA).bringToFront();
    if (atual) history.replaceState(null, '', `#${atual.codigo}/${atual.sentido}${minha ? `/${minha}` : ''}`);
    atualizarMinha();
  }

  function atualizarMinha(v = velocidadeLinha()) {
    const p = minha && paradas.get(minha);
    $('#minha').hidden = !p;
    $('#perto').hidden = Boolean(p) || !paradas.size || !('geolocation' in navigator);
    if (!p) return;
    $('#minha-nome').textContent = `Sua parada · ${p.dados.nome}`;
    const prev = previsaoParada(p, v);
    $('#minha-prev').innerHTML = prev.length
      ? prev.map((c) => esc(textoPrev(c))).join(' <small>·</small> ')
      : '<small>Nenhum ônibus a caminho</small>';
  }

  $('#minha-fechar').addEventListener('click', () => selecionarParada(null));

  $('#perto').addEventListener('click', () => {
    const botao = $('#perto');
    botao.textContent = 'Localizando…';
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        botao.textContent = 'Parada mais próxima de mim';
        let melhor = null;
        for (const [id, p] of paradas) {
          const d = distM([coords.latitude, coords.longitude], [p.dados.lat, p.dados.lon]);
          if (!melhor || d < melhor.d) melhor = { id, d };
        }
        if (!melhor) return;
        selecionarParada(melhor.id);
        const p = paradas.get(melhor.id).dados;
        mapa.setView([p.lat, p.lon], Math.max(mapa.getZoom(), 15));
      },
      () => { botao.textContent = 'Sem acesso à localização'; setTimeout(() => (botao.textContent = 'Parada mais próxima de mim'), 2500); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });

  function iconeOnibus() {
    return L.divIcon({
      className: '',
      // círculo com um "bico" na borda apontando para onde o ônibus vai
      html: '<div class="onibus"><svg class="seta" viewBox="0 0 40 40" aria-hidden="true"><path class="bico" d="M20 1 L29.5 15 H10.5 Z"/><circle cx="20" cy="21" r="10.5"/></svg></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20],
    });
  }

  function definirRumo(e, rumo) {
    const el = e.marcador.getElement()?.firstElementChild;
    if (!el) return;
    el.classList.toggle('sem-rumo', rumo == null);
    if (rumo == null) return;
    // ângulo contínuo: de 170° para -170° gira 20°, não 340°
    const anterior = e.rumoDesenhado ?? rumo;
    const alvo = anterior + ((((rumo - anterior) % 360) + 540) % 360) - 180;
    if (e.rumoDesenhado == null || Math.abs(alvo - anterior) > 0.5) {
      el.firstElementChild.style.transform = `rotate(${alvo}deg)`;
      e.rumoDesenhado = alvo;
    }
  }

  // ---------- estado e movimento dos ônibus ----------
  // mediana da velocidade dos ônibus da linha: usada para quem ainda não tem histórico
  function velocidadeTipica() {
    const vs = [...onibus.values()].map((e) => e.v).filter((v) => v != null).sort((a, b) => a - b);
    return vs.length ? vs[vs.length >> 1] : VEL_PADRAO * FATOR_VEL;
  }

  // velocidade média ao longo do traçado nos últimos 3 min, amortecida
  function medirVelocidade(e) {
    const h = e.historico;
    if (h.length < 2 || h[h.length - 1].t - h[0].t < 5000) return null;
    const v = (h[h.length - 1].s - h[0].s) / ((h[h.length - 1].t - h[0].t) / 1000);
    return FATOR_VEL * Math.min(22, Math.max(0, v));
  }

  function atualizarOnibus(lista) {
    const vistos = new Set();
    for (const o of lista) {
      vistos.add(o.prefixo);
      const t = Date.parse(o.visto);
      const proj = rota ? projetar(o.lat, o.lon) : { dist: Infinity };
      const naRota = proj.dist < DIST_ROTA_M;
      let e = onibus.get(o.prefixo);

      if (!e) {
        e = { marcador: L.marker([o.lat, o.lon], { icon: iconeOnibus(), zIndexOffset: 1000 }).bindPopup('').addTo(camadaOnibus) };
        e.sMostrado = naRota ? proj.s : null;
        e.v = null;
        e.historico = [];
        onibus.set(o.prefixo, e);
      }
      if (t > (e.t ?? 0)) {
        if (DEBUG && naRota && e.naRota && e.sMostrado != null) {
          // erro da estimativa animada vs. ficar parado no último reporte
          console.debug('erro', JSON.stringify({ animado: Math.abs(e.sMostrado - proj.s), parado: Math.abs(e.s - proj.s), v: e.v }));
        }
        if (naRota) {
          const ult = e.historico[e.historico.length - 1];
          if (ult && proj.s < ult.s - 30) e.historico = []; // voltou: nova viagem ou ruído
          e.historico.push({ t, s: proj.s });
          e.historico = e.historico.filter((h) => t - h.t <= JANELA_VEL_MS);
          e.v = medirVelocidade(e);
        } else {
          e.historico = [];
          e.v = null;
          if (e.lat != null && distM([e.lat, e.lon], [o.lat, o.lon]) > 15) e.rumoLivre = rumoEntre(e.lat, e.lon, o.lat, o.lon);
        }
      }

      Object.assign(e, { dados: o, t, s: proj.s, naRota, lat: o.lat, lon: o.lon });
      if (naRota && e.sMostrado == null) e.sMostrado = proj.s;
      if (!naRota) {
        e.sMostrado = null;
        e.marcador.setLatLng([o.lat, o.lon]);
        definirRumo(e, e.rumoLivre ?? null);
      }
      e.marcador.setPopupContent(htmlOnibus(o));
    }
    for (const [p, e] of onibus) if (!vistos.has(p)) { camadaOnibus.removeLayer(e.marcador); onibus.delete(p); }
  }

  // anima os ônibus pela rua entre os reportes: estima a posição com a velocidade medida
  let ultimoQuadro = performance.now();
  function animar(agoraQ) {
    const dt = Math.min(1, (agoraQ - ultimoQuadro) / 1000);
    ultimoQuadro = agoraQ;
    if (rota) {
      const vTipica = velocidadeTipica();
      const agora = agoraServidor();
      for (const e of onibus.values()) {
        if (!e.naRota) continue;
        const v = e.v ?? (e.s < 150 || e.s > rota.total - 150 ? 0 : vTipica); // no terminal: parado
        const passou = Math.max(0, Math.min(MAX_PROJECAO_S, (agora - e.t) / 1000));
        const alvo = Math.min(rota.total, e.s + v * passou);
        if (Math.abs(alvo - e.sMostrado) > 1500) e.sMostrado = alvo;        // salto grande: vai direto
        else e.sMostrado += (alvo - e.sMostrado) * (1 - Math.exp(-dt / 0.8)); // aproxima suave
        const p = pontoEm(e.sMostrado);
        const a = pontoEm(e.sMostrado - 25), b = pontoEm(e.sMostrado + 25); // rumo estável nas esquinas
        e.marcador.setLatLng([p.lat, p.lon]);
        definirRumo(e, rumoEntre(a.lat, a.lon, b.lat, b.lon, rota.k));
      }
    }
    requestAnimationFrame(animar);
  }
  requestAnimationFrame(animar);
  if (DEBUG) window.__bt = { onibus: () => onibus, rota: () => rota, paradas: () => paradas, velocidadeLinha: () => velocidadeLinha() };

  // ---------- dados ----------
  async function carregar(primeira) {
    if (!atual) return;
    const { codigo, sentido } = atual;
    const botao = form.querySelector('button');
    if (primeira) { mostrar(`Buscando ${codigo}…`); botao.disabled = true; }
    try {
      const t0 = Date.now();
      const res = await fetch(`/api/onibus?codigo=${encodeURIComponent(codigo)}&sentido=${sentido}${primeira ? '' : '&leve=1'}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.erro || 'Erro ao consultar.');
      if (atual?.codigo !== codigo || atual?.sentido !== sentido) return; // trocou no meio
      if (d.agora) difRelogio = Date.parse(d.agora) - (t0 + Date.now()) / 2;

      if (primeira) {
        camadaOnibus.clearLayers();
        onibus = new Map();
        desenharRota(d.paradas, d.rota);
        if (campo.value.trim().toUpperCase() !== d.linha.codigo) campo.value = d.linha.codigo; // "8000" -> "8000-10"
        rotular(d.linha.codigo);
      } else {
        guardarPrevisoes(d.paradas);
      }
      atualizarOnibus(d.onibus);
      if (primeira && atual.parada) selecionarParada(atual.parada);
      atualizarTextosPrevisao();

      const n = d.onibus.length;
      const doCatalogo = catalogo.find((x) => x[0] === d.linha.codigo)?.[d.linha.sentido + 1];
      mostrar(
        `${d.linha.codigo} → ${doCatalogo || d.linha.destino}`,
        `${n === 0 ? 'Nenhum ônibus agora' : n === 1 ? '1 ônibus' : `${n} ônibus`} · atualizado ${d.atualizado || ''}`
      );

      if (primeira) {
        const camadas = [...camadaRota.getLayers(), ...camadaOnibus.getLayers()];
        if (camadas.length) {
          const lado = window.innerWidth < 720 ? 24 : 40;
          mapa.fitBounds(L.featureGroup(camadas).getBounds(), { paddingTopLeft: [lado, 140], paddingBottomRight: [lado, 120] });
        }
      }
    } catch (e) {
      if (primeira) { camadaRota.clearLayers(); camadaOnibus.clearLayers(); onibus = new Map(); paradas = new Map(); rota = null; }
      mostrar(e.message || 'Sem conexão.', 'Tente novamente.', true);
    } finally {
      botao.disabled = false;
    }
  }

  function iniciar(codigo, sentido, parada = null) {
    atual = { codigo: codigo.toUpperCase(), sentido, parada };
    minha = null;
    history.replaceState(null, '', `#${atual.codigo}/${sentido}${parada ? `/${parada}` : ''}`);
    clearInterval(timer);
    carregar(true);
    timer = setInterval(() => document.visibilityState === 'visible' && carregar(false), ATUALIZA_MS);
  }

  // ---------- autopreencher ----------
  const lista = $('#sugestoes');
  let opcoes = [];
  let destaque = -1;
  const normalizar = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  fetch('/linhas.json').then((r) => r.json()).then((c) => { catalogo = c; rotular(campo.value.trim().toUpperCase()); }).catch(() => {});

  // por código ("8000", "875a") ou por palavras do nome ("lapa", "pca ramos")
  function sugerir(q) {
    const n = normalizar(q).trim();
    if (!n) return [];
    const cod = n.replace(/[\s-]/g, '');
    const palavras = n.match(/[a-z0-9]+/g) || [];
    const porCodigo = [], porNome = [];
    for (const l of catalogo) {
      if (normalizar(l[0]).replace('-', '').startsWith(cod)) porCodigo.push(l);
      else {
        const nome = normalizar(l[1]).match(/[a-z0-9]+/g) || [];
        if (palavras.every((p) => nome.some((w) => w.startsWith(p)))) porNome.push(l);
      }
    }
    return [...porCodigo, ...porNome].slice(0, 8);
  }

  function mostrarSugestoes() {
    opcoes = document.activeElement === campo ? sugerir(campo.value) : [];
    destaque = -1;
    lista.innerHTML = opcoes.map((l, i) => `<li role="option" id="op${i}" data-i="${i}"><b>${esc(l[0])}</b><span>${esc(l[1])}</span></li>`).join('');
    lista.hidden = !opcoes.length;
    campo.setAttribute('aria-expanded', String(!lista.hidden));
  }

  function marcar(i) {
    destaque = i;
    lista.querySelectorAll('li').forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0) { campo.setAttribute('aria-activedescendant', `op${i}`); lista.children[i].scrollIntoView({ block: 'nearest' }); }
  }

  function escolher(l) {
    campo.value = l[0];
    lista.hidden = true;
    rotular(l[0]);
    form.requestSubmit();
  }

  // sentido mostra o destino de cada um ("→ Term. Lapa"); linhas circulares têm um só
  function rotular(codigo) {
    const l = catalogo.find((x) => x[0] === codigo);
    $('#rotulo1').textContent = l?.[2] ? `→ ${l[2]}` : 'Ida';
    $('#rotulo2').textContent = l?.[3] ? `→ ${l[3]}` : 'Volta';
    const so1 = Boolean(l && !l[3]);
    form.querySelector('input[value="2"]').disabled = so1;
    if (so1) form.sentido.value = '1';
  }

  campo.addEventListener('input', () => { rotular(campo.value.trim().toUpperCase()); mostrarSugestoes(); });
  campo.addEventListener('focus', mostrarSugestoes);
  campo.addEventListener('blur', () => setTimeout(() => { lista.hidden = true; campo.setAttribute('aria-expanded', 'false'); }, 150));
  campo.addEventListener('keydown', (ev) => {
    if (lista.hidden) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); marcar(Math.min(opcoes.length - 1, destaque + 1)); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); marcar(Math.max(-1, destaque - 1)); }
    else if (ev.key === 'Enter' && destaque >= 0) { ev.preventDefault(); escolher(opcoes[destaque]); }
    else if (ev.key === 'Escape') lista.hidden = true;
  });
  // pointerdown: não deixa o campo perder o foco; a escolha fica no click, que é consumido pela
  // própria sugestão (escolher no pointerdown fazia o toque "cair" no botão de sentido embaixo)
  lista.addEventListener('pointerdown', (ev) => ev.preventDefault());
  lista.addEventListener('click', (ev) => {
    const li = ev.target.closest('li');
    if (li) escolher(opcoes[Number(li.dataset.i)]);
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    let codigo = campo.value.trim();
    if (!codigo) return;
    // texto sem número (ex.: "lapa") não é código de linha: usa a primeira sugestão
    if (!/\d/.test(codigo)) {
      const s1 = sugerir(codigo)[0];
      if (!s1) return mostrar('Nenhuma linha encontrada.', 'Tente o número ou outro nome.', true);
      codigo = s1[0];
      campo.value = codigo;
      rotular(codigo);
    }
    lista.hidden = true;
    campo.blur(); // fecha o teclado no celular
    iniciar(codigo, form.sentido.value);
  });

  // trocar o sentido refaz a busca se já houver linha
  form.querySelectorAll('input[name=sentido]').forEach((r) =>
    r.addEventListener('change', () => campo.value.trim() && form.requestSubmit())
  );

  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && carregar(false));

  // restaura a última consulta (#8000-10/1 ou #8000-10/1/<parada>)
  const [c, s, par] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (c) {
    campo.value = c;
    form.sentido.value = s === '2' ? '2' : '1';
    iniciar(c, form.sentido.value, par || null);
  } else {
    campo.focus();
  }
})();
