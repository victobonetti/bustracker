# bustracker — Requisitos

> Digito o código do ônibus e o sentido, e vejo onde ele está. Simples assim.

## Escopo
Web app minimalista e **mobile first** que consulta a API **Olho Vivo** (SPTrans) e mostra,
em um mapa, a rota de uma linha de ônibus de São Paulo e a posição dos veículos em tempo real.

Fora do escopo: contas de usuário, favoritos, planejamento de viagem, outras cidades.

## Requisitos funcionais

| ID | Requisito |
|----|-----------|
| RF01 | O usuário informa a linha pelo **código** (`8000-10`, ou só `8000`) ou pelo **nome** (`lapa`, `pça ramos`), com **autopreencher**: sugestões das 1.311 linhas do GTFS enquanto digita (sem acento, por prefixo de palavra). |
| RF02 | O usuário escolhe o **sentido** pelo destino ("→ Term. Lapa" / "→ Pça. Ramos"); linhas circulares têm um só. |
| RF03 | O sistema mostra a **rota real** da linha no mapa (traçado das ruas, do GTFS da SPTrans). Sem GTFS, liga as paradas na ordem. |
| RF04 | O sistema mostra **todas as paradas** do sentido, em ordem; ao tocar numa parada, exibe nome, endereço e as próximas chegadas previstas (até 3), **em minutos** ("em 4 min") e horário. |
| RF05 | O sistema mostra a **posição de cada ônibus** em circulação; ao tocar, exibe prefixo, acessibilidade, idade da posição e a **próxima parada com o tempo previsto**. |
| RF05a | Cada ônibus tem uma **seta com a direção** em que está indo (sentido do traçado no ponto onde ele está; fora da rota, pelo deslocamento). |
| RF05b | Os ônibus **andam pela rua entre as atualizações**: a posição é estimada ao longo do traçado com a velocidade média dos últimos 3 min × 0,6 (calibrado com dados reais: erro ~28% menor que ficar parado no último reporte). |
| RF05c | **Previsão de chegada em todas as paradas**: usa a da SPTrans quando existe; senão estima pela distância do ônibus até a parada ao longo da rua ÷ velocidade atual da linha (tirada das próprias previsões da SPTrans; marcada com "~"). Conferido contra a SPTrans: erro mediano de ~1 min (6450-10, 178L-10) a ~3,6 min (875A-10, rota longa). |
| RF05d | **Sua parada**: ao tocar numa parada, ela fica fixa no cartão com os próximos 3 ônibus, atualizando ao vivo; botão "Parada mais próxima de mim" (geolocalização). Fica no endereço (`#8000-10/1/<parada>`). |
| RF06 | O sistema mostra um resumo: `linha → destino`, quantidade de ônibus e horário da atualização. |
| RF07 | Posições e previsões são **atualizadas a cada 10 s** (só os dados que mudam, sem reenviar traçado), e ao voltar para a aba. Cada ônibus reporta a cada ~45 s; o servidor guarda cache de 5 s (posições) e 10 s (previsões). |
| RF08 | Trocar o sentido refaz a consulta sem precisar apertar o botão. |
| RF09 | A consulta fica no endereço (`/#8000-10/1`): dá para recarregar, favoritar ou compartilhar. |
| RF10 | Mensagens claras para linha inexistente, código inválido e falha de conexão. |

## Requisitos não funcionais

| ID | Requisito |
|----|-----------|
| RNF01 | **Mobile first**: layout pensado para celular (≥ 320 px); em telas ≥ 720 px os painéis viram uma coluna compacta. |
| RNF02 | Alvos de toque ≥ 44 px; campo com fonte 16 px (sem zoom no iOS); respeita *safe areas* (notch). |
| RNF03 | Minimalista: uma tela, um campo, um seletor, um botão. Mapa em tons de cinza para destacar a rota. |
| RNF04 | O **token da SPTrans fica só no servidor** (variável `SPTRANS_TOKEN`), nunca no navegador nem no repositório. |
| RNF05 | O servidor faz a autenticação (cookie) e **reautentica sozinho** quando a sessão expira. |
| RNF06 | Zero dependências de runtime (Node ≥ 20.12); front-end sem build (HTML/CSS/JS + Leaflet via CDN com SRI). |
| RNF07 | Instalável na tela inicial (manifest PWA). |
| RNF08 | Pronto para deploy: Vercel (`vercel.json`, função `api/onibus.js`, região São Paulo), `Dockerfile`, `render.yaml`, `/healthz`, porta via `PORT`. |
| RNF09 | Validação de entrada no servidor e proteção contra *path traversal* nos arquivos estáticos. |
| RNF10 | Testes automatizados com uma API Olho Vivo falsa (`npm test`), sem rede nem token. |
| RNF11 | Dados estáticos (traçados e paradas) pré-processados do GTFS em `data/linhas.json` (~3,7 MB, carregado uma vez na memória); atualização com `npm run gtfs`. |

## Arquitetura

```
Navegador (public/)  ──GET /api/onibus?codigo=8000-10&sentido=1──▶  lib/onibus.js  ──▶  API Olho Vivo v2.1
      Leaflet + OSM                                      (proxy + token + GTFS)
                                      servido por server.js (local/Docker) ou api/onibus.js (Vercel)
```

A API Olho Vivo não aceita CORS e exige cookie de sessão, por isso o servidor intermediário é obrigatório.

Endpoints da Olho Vivo usados:

| Endpoint | Para quê |
|----------|----------|
| `POST /Login/Autenticar?token=` | sessão (cookie `apiCredentials`) |
| `GET /Linha/BuscarLinhaSentido?termosBusca=&sentido=` | achar a linha (`cl`) no sentido escolhido |
| `GET /Posicao/Linha?codigoLinha=` | ônibus em circulação |
| `GET /Parada/BuscarParadasPorLinha?codigoLinha=` | paradas → traçado da rota |
| `GET /Previsao/Linha?codigoLinha=` | previsão de chegada por parada |

### Dados estáticos (GTFS)
A Olho Vivo não fornece o traçado das ruas e devolve só parte das paradas, fora de ordem.
O traçado e a lista completa de paradas vêm do GTFS da SPTrans, pré-processado por `scripts/gtfs.js`
(traçado simplificado com Douglas-Peucker, ~4 m de tolerância, e codificado como polyline).
Os códigos de parada do GTFS são os mesmos da Olho Vivo, então as previsões encaixam direto.

### Comportamentos da API descobertos na prática
- **Sentido:** ao contrário da documentação, o sentido 1 vai **para** o terminal principal (`tp`) e o 2 para o secundário (`ts`).
  Conferido comparando as paradas com previsão de cada sentido com as viagens do GTFS (8000-10, 875A-10, 6450-10, 178L-10, N205-11).
  O sentido do GTFS é escolhido pelas paradas em comum com a Olho Vivo; se não houver, pelo destino (`trip_headsign`).
- **Paradas:** `BuscarParadasPorLinha` devolve só algumas paradas e fora de ordem (usado apenas como alternativa ao GTFS).
- **Chave nova:** demora horas para ser liberada; até lá `Login/Autenticar` responde `false`.
- **HTTPS:** o login exige `Content-Length` (sem ele, erro 411).
