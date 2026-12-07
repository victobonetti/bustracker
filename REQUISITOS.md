# bustracker — Requisitos

> Digito o código do ônibus e o sentido, e vejo onde ele está. Simples assim.

## Escopo
Web app minimalista e **mobile first** que consulta a API **Olho Vivo** (SPTrans) e mostra,
em um mapa, a rota de uma linha de ônibus de São Paulo e a posição dos veículos em tempo real.

Fora do escopo: contas de usuário, favoritos, planejamento de viagem, outras cidades.

## Requisitos funcionais

| ID | Requisito |
|----|-----------|
| RF01 | O usuário informa o **código da linha** (ex.: `8000-10`; aceita só o número, ex.: `8000`). |
| RF02 | O usuário escolhe o **sentido**: Ida (1, terminal principal → secundário) ou Volta (2, secundário → principal). |
| RF03 | O sistema mostra a **rota** da linha no mapa, ligando as paradas na ordem. |
| RF04 | O sistema mostra as **paradas**; ao tocar numa parada, exibe nome, endereço e as próximas chegadas previstas (até 3). |
| RF05 | O sistema mostra a **posição de cada ônibus** em circulação; ao tocar, exibe prefixo, acessibilidade e horário da última posição. |
| RF06 | O sistema mostra um resumo: `linha → destino`, quantidade de ônibus e horário da atualização. |
| RF07 | Posições são **atualizadas automaticamente a cada 15 s**, e ao voltar para a aba. |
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
| RNF08 | Pronto para deploy: `Dockerfile`, `render.yaml`, endpoint de saúde `/healthz`, porta via `PORT`. |
| RNF09 | Validação de entrada no servidor e proteção contra *path traversal* nos arquivos estáticos. |
| RNF10 | Testes automatizados com uma API Olho Vivo falsa (`npm test`), sem rede nem token. |

## Arquitetura

```
Navegador (public/)  ──GET /api/onibus?codigo=8000-10&sentido=1──▶  server.js  ──▶  API Olho Vivo v2.1
      Leaflet + OSM                                                (proxy + token)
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

### Limitação conhecida
A Olho Vivo não fornece o traçado exato (shape) das ruas; a rota é desenhada ligando as paradas.
Evolução possível: importar o `shapes.txt` do GTFS da SPTrans.
