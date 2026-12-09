// bustracker — front-end. Digite a linha, escolha o sentido, veja os ônibus.
(() => {
  const ATUALIZA_MS = 15000;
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

  let atual = null;   // { codigo, sentido }
  let timer = null;
  let enquadrado = false;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');

  function mostrar(titulo, detalhe = '', erro = false) {
    $('#titulo').textContent = titulo;
    $('#detalhe').textContent = detalhe;
    info.classList.toggle('erro', erro);
    info.hidden = false;
  }

  function desenharRota(paradas, rota) {
    camadaRota.clearLayers();
    const pts = rota?.length ? rota : paradas.map((p) => [p.lat, p.lon]);
    if (pts.length > 1) L.polyline(pts, { color: '#111', weight: 4, opacity: 0.55 }).addTo(camadaRota);
    for (const p of paradas) {
      const chegadas = p.chegadas.length
        ? p.chegadas.map((c) => `${esc(c.horario)} <small>· ${esc(c.prefixo)}</small>`).join('<br>')
        : '<small>sem previsão</small>';
      L.circleMarker([p.lat, p.lon], { radius: 4, color: '#111', weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindPopup(`<b>${esc(p.nome || 'Parada')}</b><small>${esc(p.endereco)}</small><br>${chegadas}`)
        .addTo(camadaRota);
    }
  }

  function desenharOnibus(onibus) {
    camadaOnibus.clearLayers();
    const icone = L.divIcon({ className: '', html: '<div class="onibus">●</div>', iconSize: [26, 26], iconAnchor: [13, 13] });
    for (const o of onibus) {
      L.marker([o.lat, o.lon], { icon: icone, zIndexOffset: 1000 })
        .bindPopup(`<b>Ônibus ${esc(o.prefixo)}</b><small>${o.acessivel ? 'acessível · ' : ''}visto às ${hora(o.visto)}</small>`)
        .addTo(camadaOnibus);
    }
  }

  async function carregar(primeira) {
    if (!atual) return;
    const { codigo, sentido } = atual;
    if (primeira) {
      mostrar(`Buscando ${codigo}…`);
      form.querySelector('button').disabled = true;
    }
    try {
      const res = await fetch(`/api/onibus?codigo=${encodeURIComponent(codigo)}&sentido=${sentido}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.erro || 'Erro ao consultar.');
      if (atual?.codigo !== codigo || atual?.sentido !== sentido) return; // trocou no meio

      if (primeira) desenharRota(d.paradas, d.rota);
      desenharOnibus(d.onibus);

      const n = d.onibus.length;
      mostrar(
        `${d.linha.codigo} → ${d.linha.destino}`,
        `${n === 0 ? 'Nenhum ônibus agora' : n === 1 ? '1 ônibus' : `${n} ônibus`} · atualizado ${d.atualizado || hora(new Date())}`
      );

      if (!enquadrado) {
        const camadas = [...camadaRota.getLayers(), ...camadaOnibus.getLayers()];
        if (camadas.length) {
          const pad = window.innerWidth < 720 ? [24, 24] : [40, 40];
          mapa.fitBounds(L.featureGroup(camadas).getBounds(), { paddingTopLeft: [pad[0], 90], paddingBottomRight: [pad[1], 110] });
          enquadrado = true;
        }
      }
    } catch (e) {
      if (primeira) { camadaRota.clearLayers(); camadaOnibus.clearLayers(); }
      mostrar(e.message || 'Sem conexão.', 'Tente novamente.', true);
    } finally {
      form.querySelector('button').disabled = false;
    }
  }

  function iniciar(codigo, sentido) {
    atual = { codigo: codigo.toUpperCase(), sentido };
    enquadrado = false;
    history.replaceState(null, '', `#${atual.codigo}/${sentido}`);
    clearInterval(timer);
    carregar(true);
    timer = setInterval(() => document.visibilityState === 'visible' && carregar(false), ATUALIZA_MS);
  }

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const codigo = campo.value.trim();
    if (!codigo) return;
    campo.blur(); // fecha o teclado no celular
    iniciar(codigo, form.sentido.value);
  });

  // trocar o sentido refaz a busca se já houver linha
  form.querySelectorAll('input[name=sentido]').forEach((r) =>
    r.addEventListener('change', () => campo.value.trim() && form.requestSubmit())
  );

  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && carregar(false));

  // restaura a última consulta (#8000-10/1)
  const [c, s] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (c) {
    campo.value = c;
    form.sentido.value = s === '2' ? '2' : '1';
    iniciar(c, form.sentido.value);
  } else {
    campo.focus();
  }
})();
