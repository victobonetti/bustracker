# bustracker

Onde está o seu ônibus em São Paulo. Digite a linha, escolha o sentido, pronto.

Mobile first · API Olho Vivo (SPTrans) · Leaflet + OpenStreetMap · zero dependências.

Requisitos e arquitetura: [REQUISITOS.md](REQUISITOS.md).

## Token
Crie uma conta e um aplicativo em <https://www.sptrans.com.br/desenvolvedores/> para obter o token da API Olho Vivo.
A chave nova leva algumas horas para ser liberada: até lá o login responde `false`.

## Rodar local
Requer Node 20.12+.

```bash
cp .env.example .env   # e coloque seu SPTRANS_TOKEN
```

```bash
npm start              # http://localhost:3000
```

```bash
npm test               # testes com API falsa, sem token
```

## Atualizar rotas (GTFS)
O traçado e as paradas de cada linha ficam em `data/linhas.json`, gerado a partir do GTFS da SPTrans
(baixado com login na área de desenvolvedores). Para atualizar:

```bash
unzip gtfs.zip -d /tmp/gtfs
```

```bash
npm run gtfs -- /tmp/gtfs
```

## Deploy

### Vercel (recomendado, grátis)
Conectada ao GitHub: cada push publica sozinho. Não "dorme" e roda em São Paulo (`gru1`).

1. Entre em <https://vercel.com> com **Continue with GitHub**.
2. **Add New… → Project** → importe `bustracker`. Não mude nada: o `vercel.json` já configura tudo.
3. Em **Environment Variables**, adicione `SPTRANS_TOKEN` com a sua chave.
4. **Deploy**. O app fica em `https://bustracker-<algo>.vercel.app`.

Como funciona lá: `public/` vira o site estático e `api/onibus.js` vira a função que consulta a Olho Vivo
(com `data/linhas.json` incluído).

### Render
**New + → Blueprint** → selecione o repositório (usa o `render.yaml`) e preencha `SPTRANS_TOKEN`.
No plano free o serviço "dorme" sem uso; a primeira consulta depois disso leva ~30 s.

### Docker (Fly.io, Railway, Cloud Run, VPS…)
```bash
docker build -t bustracker .
```

```bash
docker run -p 3000:3000 -e SPTRANS_TOKEN=seu_token bustracker
```

Health check: `GET /healthz`.

> GitHub Pages sozinho não serve: a Olho Vivo não aceita chamadas do navegador (sem CORS, cookie `SameSite=Lax`)
> e o token precisa ficar no servidor.
