# Protocolo do servidor — Caderno de Batalha

Comunicação por **WebSocket**, mensagens em **JSON** com campo `type`.
O servidor é autoritativo em: dano, vida/regeneração, eliminações, placar,
timer (10 min), meta (20 eliminações), mapa/rodízio, respawn (3s) e bots.
O movimento dos humanos é validado de forma leve (limites do mapa e
velocidade máxima, sem teleporte).

Endereço: `wss://SEU-SERVIDOR` (em teste local: `ws://localhost:3000`).
Rota HTTP `GET /health` responde `{"ok":true,...}` para a hospedagem
conferir se o servidor está no ar.

## Cliente → Servidor

| type | campos | o que faz |
|---|---|---|
| `create` | `name` | Cria sala, gera código de 4 letras. Quem cria é o host. |
| `join` | `code`, `name` | Entra numa sala pelo código. Se a partida já roda com bots, assume o lugar de um bot. |
| `start` | — | Host inicia a partida. Bots completam até 8 jogadores. |
| `state` | `x,y,z,yaw,pitch,crouch,weapon` | Posição/rotação do jogador (enviar ~10–20x/s). |
| `shoot` | `weapon`, `targetId`, `zone` (`head`/`torso`/`limb`), `pellets` (escopeta) | Avisa o tiro e quem acertou. Servidor confere cadência e distância e aplica o dano oficial. Sem `targetId` = tiro no vazio (só efeito). |
| `throw` | `kind` (`grenade`/`flash`), `vx,vy,vz` | Arremessa granada ou bomba de luz. 2 de cada por vida. Servidor simula o voo e a explosão. |
| `ping` | `t` | Medir latência; servidor responde `pong` com o mesmo `t`. |

## Servidor → Cliente

| type | campos | quando |
|---|---|---|
| `welcome` | `id`, `code` | Ao criar/entrar: seu id e o código da sala. |
| `room` | `code`, `hostId`, `phase` (`lobby`/`playing`/`ended`), `map`, `players[]` | Lista da sala mudou. |
| `started` | `map`, `goal` (20), `seconds` (600), `players[]` | Partida começou (ou você entrou no meio). |
| `snapshot` | `timeLeft`, `players[]` | 10x/s durante a partida: posição, vida, placar de todos. |
| `shot` | `byId`, `weapon`, `hit` | Alguém atirou (para som/efeito). |
| `hit` | `targetId`, `byId`, `damage`, `zone`, `weapon`, `hp` | Dano aplicado pelo servidor. |
| `kill` | `killerId`, `victimId`, `weapon`, `headshot`, `scores[]` | Eliminação (kill feed + placar). |
| `respawn` | `id`, `x`, `z` | Jogador renasceu num canto longe dos adversários. |
| `thrown` | `kind`, `byId` | Granada/flash arremessada. |
| `explosion` | `kind`, `x,y,z`, `byId` | Explosão/clarão no ponto. |
| `blind` | `duration` (ms), `x`, `z` | Você foi cegado pela bomba de luz (cliente reduz se estiver de costas). |
| `playerLeft` | `id`, `name` | Alguém saiu; bot assume o lugar, host passa pro próximo humano. |
| `matchEnd` | `winnerId` (ou `tie`), `scores[]`, `nextMap`, `rematchIn` (5) | Fim: 20 eliminações ou tempo esgotado. Revanche automática em 5s no próximo mapa. |
| `pong` | `t`, `serverTime` | Resposta ao `ping`. |
| `error` | `message` | Erro em pt-BR (sala não encontrada, sala cheia, sem granadas etc.). |

## Objeto jogador (`players[]`)

```json
{
  "id": "p1", "name": "Diego", "bot": false, "color": "#2e86de",
  "x": 0, "y": 0, "z": 0, "yaw": 0, "pitch": 0,
  "crouch": false, "weapon": "caneta",
  "hp": 100, "alive": true, "kills": 0, "deaths": 0,
  "grenades": 2, "flashes": 2
}
```

## Regras aplicadas no servidor

- **Dano por zona:** caneta e sniper — cabeça 100 (fatal), tronco 50,
  braços/pernas 25. Metralhadora (20 tiros/s) — 20/10/5. Escopeta —
  34/20/10 por projétil (até 6), perdendo força com a distância.
- **Cadência máxima** por arma é conferida no servidor (tiro rápido demais
  é ignorado).
- **Regeneração:** 4s sem levar dano → +20 de vida por segundo, até 100.
- **Respawn:** 3s após morrer, num canto longe dos adversários, vida e
  bombas restauradas.
- **Granada:** dano em área (perto elimina, longe machuca pouco).
  **Flash:** cegueira de até ~3s conforme a distância.
- **Bots no servidor:** completam até 8, assumem o lugar de quem cair,
  buscam cobertura com vida baixa, agacham pra regenerar, avançam e atiram
  com precisão que cai com a distância. Ficam cegos com flash.
- **Host saiu:** o próximo humano vira host e a partida continua
  (vantagem do servidor sobre o modo direto entre aparelhos).
- **Mapas em rodízio:** Pátio da Escola → Quadra Coberta → Biblioteca →
  Telhado. A revanche de 5s já entra no mapa seguinte.
