# Caderno de Batalha — Servidor local (mesma rede Wi-Fi)

Jogue com amigos na **mesma rede Wi-Fi** sem depender da internet/Render,
**sem burocracia**: um aparelho roda o servidor e mostra um link tipo
`http://192.168.0.10:8080`. O amigo abre esse link no navegador, o jogo
carrega e **reconhece o servidor sozinho** — ninguém digita IP no jogo.
Funciona no PC (Windows/Linux/Mac) ou num celular Android com Termux.

> O servidor local é o mesmo do online (salas de 4 letras, até 8 pessoas,
> bots completando). No local, o lobby fica **aguardando jogadores sem
> limite de tempo** — nunca expira; só fecha quando o host começa ou sai. Salvamento na nuvem/login Google continuam no servidor
> online; no local, o progresso fica salvo no aparelho de cada um.

## Opção 1 — PC (Windows)

1. Instale o **Node.js** (versão 18 ou mais nova): https://nodejs.org
2. Descompacte o zip do servidor numa pasta.
3. Dê **dois cliques em `iniciar-local.bat`** (na primeira vez ele instala
   as dependências sozinho; pode levar um minuto).
4. Se o Windows perguntar sobre o firewall, clique em **Permitir acesso**
   (redes privadas).
5. A janela mostra os endereços, por exemplo:

   ```
   Mesma rede Wi-Fi — amigo abre este link no navegador e já joga:
     http://192.168.0.10:8080   (servidor ws://192.168.0.10:8080)
   ```

6. Abra `http://192.168.0.10:8080` no navegador (o seu e o dos amigos,
   todos no mesmo Wi-Fi): o jogo abre já conectado neste servidor.
   Crie a sala e passe o código de 4 letras pros amigos entrarem.
7. Pra parar: feche a janela ou aperte `Ctrl+C`.

## Opção 2 — PC (Linux/Mac) ou terminal

```bash
cd caderno-de-batalha-servidor
./iniciar-local.sh
```

Ou manualmente: `npm install` (só na primeira vez) e depois `npm start`.
O servidor sobe na porta **8080** e mostra os IPs da rede no terminal.

## Opção 3 — Celular Android (Termux)

1. Instale o **Termux** (de preferência pelo F-Droid, versão atualizada).
2. No Termux, instale o Node:

   ```bash
   pkg update && pkg install nodejs unzip
   ```

3. Baixe o zip do servidor no celular e descompacte:

   ```bash
   cd ~/storage/downloads   # se pedir permissão: termux-setup-storage
   unzip caderno-de-batalha-servidor.zip -d ~/caderno-de-batalha-servidor
   cd ~/caderno-de-batalha-servidor
   ./iniciar-local.sh
   ```

4. O Termux mostra o link `http://192.168.x.x:8080`. Deixe o Termux
   aberto (não feche o app) enquanto joga; se possível, ligue
   "manter tela ligada"/desative a economia de bateria pro Termux.
5. Os outros aparelhos, no mesmo Wi-Fi, abrem esse link no navegador e
   o jogo reconhece o servidor sozinho. O próprio celular que roda o
   servidor também pode jogar abrindo o mesmo link (ou
   `http://localhost:8080`).

## Conferir se está no ar

Abra no navegador de qualquer aparelho da rede:
`http://IP-DO-SERVIDOR:8080/health` — deve responder algo como
`{"ok":true,"jogo":"Caderno de Batalha","salas":0,...,"versao":"1.7.0"}`.

## Problemas comuns

- **Amigo não conecta:** confiram que estão no **mesmo Wi-Fi** (não vale
  dados móveis nem Wi-Fi de convidado isolado). Alguns roteadores têm
  "isolamento de clientes/AP isolation" — se estiver ligado, aparelhos
  não se enxergam; desligue no roteador.
- **Firewall (Windows):** permita o Node.js em redes privadas, ou libere
  a porta 8080.
- **Porta ocupada:** rode com outra porta, ex.: `PORT=9090 npm start`
  (Windows: `set PORT=9090 && npm start`) e o link vira `http://IP:9090`.
- **IP mudou:** o endereço pode mudar ao reconectar no Wi-Fi; o servidor
  sempre mostra o IP atual ao iniciar.
- **Celular servidor dormindo:** tela apagada/economia de bateria pode
  pausar o Termux. Mantenha o app aberto e o celular na tomada.

## Comandos

| O quê | Comando |
|---|---|
| Instalar dependências (1ª vez) | `npm install` |
| Iniciar servidor local (porta 8080) | `npm start` ou `./iniciar-local.sh` / `iniciar-local.bat` |
| Outra porta | `PORT=9090 npm start` |
| Só neste aparelho (não aceita rede) | `HOST=127.0.0.1 npm start` |
| Testes automáticos | `npm test` |
