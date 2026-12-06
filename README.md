# FinanceGameinator

A mobile-first, Portuguese-language property-trading board game inspired by Banco Imobiliario. React + TypeScript on the web; NestJS + Socket.IO + SQLite on the server.

## Run locally

Requires Node.js 24 or newer and npm. Node 24.3 reports `node:sqlite` as experimental; this implementation is tested on that version.

```sh
npm install
npm run dev
```

Open http://localhost:5173. Vite proxies `/api` and `/socket.io` to NestJS on port 3001. If 5173 is occupied, Vite prints its next available port. To play from phones or other computers, see [Play on the same local network](#play-on-the-same-local-network). A mobile WebView can load the same URL. Clipboard copying may require HTTPS on mobile; the code remains visible.

1. Choose **Criar sala**, enter a player name and a password (4-64 characters), then save the recovery code shown after the room is created.
2. The server generates a six-character room code. Share the room code and password with friends; keep your personal recovery code private.
3. In another browser/device, choose **Entrar na sala** and supply a name, code, and password.
4. Choose a unique token color. The host selects a JSON-configured board and can start with 2-8 connected players.
5. Take turns rolling server-generated dice, move around the circular board, buy and develop properties, make owner-approved offers on properties and special cards, draw from Achievement or Unexpected spaces, or use the random-draw space to pull from both categories, pay rent, handle loans or bankruptcy, and resolve holiday and jail spaces. Special cards stay in the Cards tab until used or traded. After resolving the landing, the active player can take other actions or explicitly finish their turn. Account and property details are available in the bottom navigation.

In **Properties**, eligible undeveloped properties can be mortgaged for 50% of their original price while retaining ownership. Mortgaged property collects no rent. Player-to-player sales can use any agreed price covering the mortgage: the bank receives the original payout plus 20% interest, and the seller receives the entire remainder. The buyer sees a server-calculated breakdown before confirming the offer. Direct bank sales pay 75% gross; for mortgaged property, the original mortgage payout and interest are deducted first. For a 100,000 property, the bank pays 15,000 now (75,000 minus 50,000 minus 10,000). The player sees these deductions before confirming. Building sales remain at 50% of construction cost.

Room identity is stored in `sessionStorage`: refreshes/reconnections restore the same player. A different browser or device provides an independent player. Each player receives a private saved-game recovery code when creating or joining; choose **Continuar jogo salvo** on the home screen to reclaim that exact seat, even after the game has started. Recovery rotates the session token and disconnects the old session. Keep the recovery code outside the browser; it is shown once, can be replaced from the room header while signed in, and cannot be recovered if both it and the browser session are lost. Alternatively, **Entrar na sala** can reclaim a seat in a started room with the same room code, password, and original player name. Because the room password is shared, the recovery code is the stronger seat-specific credential; use it if names are duplicated.

Room and game snapshots have no automatic expiry: they remain available across browser closures and server restarts while the same SQLite database is retained. Months-later resumption therefore requires keeping `DATABASE_PATH` on durable storage and backing up that database. An owner leaving explicitly closes and deletes the room for everyone; deleting or losing the database also deletes saved games. Closing a non-owner tab only disconnects it; in a waiting room its offline seat must reconnect before the host can start.

## Play on the same local network

One computer (the host) runs the server; every player opens the game in a browser on a phone, tablet, or computer connected to the same Wi-Fi/router. The game state lives only in the host's SQLite database, so the host must stay on and connected during the game.

1. **Start the server on the host.** Either mode works; both already listen on all network interfaces (`0.0.0.0`).
   - Development: `npm run dev` — players use port **5173** (or the port Vite prints if 5173 is taken).
   - Recommended for a game night: `npm run build`, then `npm start` — players use port **3001** (or `PORT`). This is a single process serving the web app, API, and sockets, without hot reload.
2. **Find the host's LAN IP address.** Use the IPv4 address of the adapter connected to the router (Wi-Fi or Ethernet), usually `192.168.x.x`, `10.x.x.x`, or `172.16.x.x`–`172.31.x.x`. Ignore `127.0.0.1`, `169.254.x.x`, and virtual adapters (WSL, Hyper-V, Docker, VirtualBox, VPN).
   - Windows: run `ipconfig` and read **IPv4 Address** under *Wireless LAN adapter Wi-Fi* or *Ethernet adapter*. In PowerShell: `Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.PrefixOrigin -in 'Dhcp','Manual' } | Select-Object InterfaceAlias, IPAddress`.
   - macOS: `ipconfig getifaddr en0` (Wi-Fi on most Macs; try `en1` if empty).
   - Linux: `hostname -I` or `ip -4 addr show`.
   - In development mode, Vite also prints the address directly as `➜  Network: http://192.168.x.x:5173/`.
3. **Allow incoming connections through the firewall.**
   - Windows: when the first `node` run shows the Windows Defender Firewall prompt, allow access on **Private networks**. The host's Wi-Fi must be set to *Private* (Settings > Network & internet > Wi-Fi > your network > Network profile type). If you missed the prompt, run in an administrator PowerShell:
     ```powershell
     New-NetFirewallRule -DisplayName "FinanceGameinator" -Direction Inbound -Protocol TCP -LocalPort 3001,5173 -Action Allow -Profile Private
     ```
     Remove it later with `Remove-NetFirewallRule -DisplayName "FinanceGameinator"`.
   - macOS: allow incoming connections for `node` when prompted, or under System Settings > Network > Firewall > Options.
   - Linux with ufw: `sudo ufw allow 3001/tcp` and/or `sudo ufw allow 5173/tcp`.
4. **Check from the host first.** Open `http://HOST_IP:PORT` (for example `http://192.168.0.15:3001`) in the host's own browser. If it loads there but not on the phone, the firewall or network is blocking it.
5. **Players join.** On each device on the same network, open `http://HOST_IP:PORT`. The host creates the room and shares the room code and password; the others choose **Entrar na sala**. Use `http://`, not `https://`, and include the port.

Troubleshooting:

- Guest networks and some public/office Wi-Fi isolate clients from each other ("AP/client isolation"); use the main home network or the host's phone hotspot.
- Turn off VPNs on the host and the players' devices, and make sure phones are on Wi-Fi rather than mobile data.
- The router may assign a different IP after a restart; check step 2 again. A DHCP reservation on the router keeps it fixed.
- Copy buttons may not work over plain HTTP on mobile; type the room code and recovery code manually.

This setup is for a trusted local network only: do not forward these ports on the router or expose the development server to the internet.

## Build and serve

```sh
npm run build
npm start
```

Open http://localhost:3001. NestJS serves the compiled React app with SPA route fallback as well as the API and sockets on one origin. For production, terminate HTTPS at a reverse proxy that supports Socket.IO/WebSocket upgrades. Run one server process with a persistent database volume. Do not use multiple server replicas with this presence model.

Optional server environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | HTTP/socket port |
| `DATABASE_PATH` | `data/finance-gameinator.sqlite` | SQLite file, relative to server working directory |

The default file is `apps/server/data/finance-gameinator.sqlite`, not an in-memory mock. Passwords use salted scrypt hashes. Reconnect tokens and saved-game recovery codes are random bearer secrets; only their SHA-256 hashes are stored in SQLite. Neither is included in public room snapshots. Protect and back up the database, and do not publish it. HTTP room creation/join/recovery, connections, and socket commands are rate limited locally.

## Verify

```sh
npm test
npm run typecheck
npm run build
```

Tests run actual NestJS HTTP and Socket.IO clients, covering invalid input/passwords, creation, joining, presence, unique colors, owner-selected boards, authoritative dice, owner authorization, disconnect/reconnect, multi-tab identity, starting, leaving, and on-disk lobby/game persistence after restart. Deterministic game-rule tests cover config validation, circular movement, start bonuses, purchases and ownership conflicts, rent by development level, card draws and transfers, special-card use/trading, even house/hotel construction, sale proceeds, debt and purchase financing, jail/bail escalation, transaction idempotency, loan repayment, bankruptcy transfers, and victory. No AWS commands or cloud services are needed.

## Scope and layout

- `apps/web`: responsive home, lobby, saved-game recovery, game board, turn/actions, wallet, bank, investments, wellbeing goals, special cards, and properties screens.
- `apps/server`: authoritative room/game rules, SQLite storage, JSON board loader, REST, and sockets.
- `apps/server/boards`: one JSON file per board. Add supported spaces and property data here; restart the server to load a new board.
- `docs/decisions/game-rules.md`: initial rules and explicit assumptions.
- `legacy/finance_gameinator` and `legacy/ServerSide`: original Flutter/.NET implementations, preserved as reference.
- `docs/decisions/project intiation.md`: architecture and scope decisions.

Windows denied moving two hidden `.vs` cache directories; the original `ServerSide` path still contains those caches and generated `obj` remnants. All application source was relocated to `legacy/ServerSide`. Close tools using the old solution before moving the remaining caches; they were left untouched rather than forcibly deleted.

Game snapshots are persisted in SQLite and restored after server restart, including card deck order, discards, inventory, and offers. Saved-game discovery is by the player's private recovery code, not by listing all rooms or creating a permanent account. Multi-property trades, loan-default collection, and flexible liquidation of developed property are not implemented yet; see [docs/TODO.md](docs/TODO.md) and [docs/decisions/game-rules.md](docs/decisions/game-rules.md).