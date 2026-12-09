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

### Render (grátis)
1. Suba este repositório no GitHub.
2. No Render: **New + → Blueprint** → selecione o repositório (usa o `render.yaml`).
3. Preencha `SPTRANS_TOKEN` quando pedir. Pronto.

> No plano free o serviço "dorme" sem uso; a primeira consulta depois disso leva ~30 s.

### Docker (Fly.io, Railway, Cloud Run, VPS…)
```bash
docker build -t bustracker .
```

```bash
docker run -p 3000:3000 -e SPTRANS_TOKEN=seu_token bustracker
```

Qualquer plataforma que rode Docker ou Node funciona: só defina `SPTRANS_TOKEN` (e `PORT`, se a plataforma exigir).
Health check: `GET /healthz`.
