import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { io, Socket } from 'socket.io-client';
import { createApplication } from '../src/app';
import { BoardsService } from '../src/boards.service';
import { RoomView, RoomsService } from '../src/rooms.service';

type Session = { token: string; playerId: string; room: RoomView; recoveryKey?: string };
const action = (socket: Socket, event: string, payload: Record<string, unknown> = {}) => socket.timeout(2500).emitWithAck(event, payload);
const update = (socket: Socket, predicate: (room: RoomView) => boolean) => new Promise<RoomView>((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('room:update', listener); reject(new Error('Room update timed out')); }, 4000);
    const listener = (room: RoomView) => { if (predicate(room)) { clearTimeout(timer); socket.off('room:update', listener); resolve(room); } };
    socket.on('room:update', listener);
});

test('mortgages synchronize over sockets, quote authoritative terms, and survive reconnects', async () => {
    const app = await createApplication(':memory:');
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    const rooms = app.get(RoomsService);
    const owner = rooms.create({ name: 'Owner', password: 'safe-pass' });
    const guest = rooms.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
    const host = io(url, { auth: { code: owner.room.code, token: owner.token }, transports: ['websocket'], forceNew: true });
    const visitor = io(url, { auth: { code: owner.room.code, token: guest.token }, transports: ['websocket'], forceNew: true });
    try {
        await update(visitor, room => room.players.every(player => player.online));
        rooms.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');
        const game = rooms.view(owner.room.code).game!;
        game.phase = 'awaitingAction'; game.propertyOwners.paulista = owner.playerId;
        const database = (rooms as unknown as { db: DatabaseSync }).db;
        database.prepare('UPDATE rooms SET game_json = ? WHERE code = ?').run(JSON.stringify(game), owner.room.code);
        const synchronized = update(visitor, room => Boolean(room.game?.mortgages.paulista));
        const result = await action(host, 'game:mortgage-property', { propertyId: 'paulista', operationId: 'socket-mortgage' });
        assert.equal(result.ok, true);
        assert.equal((await synchronized).game?.mortgages.paulista.settlement, 48000);
        const retry = await action(host, 'game:mortgage-property', { propertyId: 'paulista', operationId: 'socket-mortgage' });
        assert.equal(retry.room.game.players[0].balance, result.room.game.players[0].balance);
        assert.equal(retry.room.game.transactions.filter((transaction: { type: string }) => transaction.type === 'mortgage').length, 1);
        const quote = await fetch(`${url}/api/rooms/property-terms`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: owner.room.code, token: guest.token, propertyId: 'paulista', amount: 300000 }) });
        const terms = await quote.json() as { payout: number; interest: number; settlement: number; sellerProceeds: number; bankSalePrice: number; bankSaleNet: number };
        assert.equal(quote.status, 201);
        assert.equal(terms.payout, 40000); assert.equal(terms.interest, 8000);
        assert.equal(terms.settlement, 48000); assert.equal(terms.sellerProceeds, 252000);
        assert.equal(terms.bankSalePrice, 60000); assert.equal(terms.bankSaleNet, 12000);
        visitor.disconnect();
        const reconnected = update(visitor, room => room.players.some(player => player.id === guest.playerId && player.online));
        visitor.connect();
        assert.deepEqual((await reconnected).game?.mortgages, result.room.game.mortgages);
        const cleared = update(visitor, room => !room.game?.propertyOwners.paulista && !room.game?.mortgages.paulista);
        const sold = await action(host, 'game:sell-property', { propertyId: 'paulista' });
        assert.equal(sold.ok, true);
        assert.equal(sold.room.game.players[0].balance, result.room.game.players[0].balance + 12000);
        assert.equal((await cleared).game?.mortgages.paulista, undefined);
        const repeatedSale = await action(host, 'game:sell-property', { propertyId: 'paulista' });
        assert.equal(repeatedSale.ok, false);
    } finally { host.disconnect(); visitor.disconnect(); await app.close(); }
});

test('real HTTP + sockets: passwords, presence, authorization, reconnect, start and leave', async () => {
    const app = await createApplication(':memory:');
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    const sockets: Socket[] = [];
    const post = async (path: string, body: unknown) => fetch(`${url}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const connect = (session: Session) => {
        const socket = io(url, { auth: { code: session.room.code, token: session.token }, transports: ['websocket'], forceNew: true });
        sockets.push(socket);
        return socket;
    };
    try {
        assert.equal((await post('rooms', { name: 'A', password: '1234' })).status, 400);
        const owner = await (await post('rooms', { name: 'Owner', password: 'safe-pass' })).json() as Session;
        assert.match(owner.room.code, /^[A-Z2-9]{6}$/);
        assert.match(owner.recoveryKey ?? '', /^[A-Z2-9]{6}-(?:[A-F0-9]{4}-){9}[A-F0-9]{4}$/);
        assert.equal(owner.room.players[0].color, '#e98570');
        assert.ok((await (await fetch(`${url}/api/boards`)).json() as unknown[]).length > 0);
        const investmentTerms = await (await post('investment-terms', { boardId: 'classic', productId: 'liquid-note', principal: 100000, termCycles: 2 })).json() as { interestAmount: number; maturityAmount: number; rateBpsPerCycle: number };
        assert.deepEqual(investmentTerms, { principal: 100000, interestAmount: 3000, maturityAmount: 103000, rateBpsPerCycle: 150, termCycles: 2, interestMethod: 'simple' });
        assert.equal((await post('investment-terms', { boardId: 'classic', productId: 'liquid-note', principal: 100000, termCycles: 3 })).status, 400);
        assert.equal(JSON.stringify(owner.room).includes('password'), false);
        assert.equal((await post('rooms/join', { name: 'Guest', password: 'wrong', code: owner.room.code })).status, 403);
        assert.equal((await post('rooms/join', { name: 'Guest', password: 'safe-pass', code: 'AAAAAA' })).status, 404);
        const host = connect(owner);
        await update(host, room => room.players[0].online);
        assert.equal((await action(host, 'room:start')).ok, false);
        const guest = await (await post('rooms/join', { name: 'Guest', password: 'safe-pass', code: owner.room.code.toLowerCase() })).json() as Session;
        assert.notEqual(guest.room.players.find(player => player.id === guest.playerId)?.color, owner.room.players[0].color);
        const bothOnline = update(host, room => room.players.length === 2 && room.players.every(player => player.online));
        const visitor = connect(guest);
        await bothOnline;
        assert.equal((await action(visitor, 'room:start')).ok, false);
        const chosenColor = await action(host, 'room:color', { color: '#76955f' });
        assert.equal(chosenColor.ok, true);
        assert.equal(chosenColor.room.players.find(player => player.id === owner.playerId)?.color, '#76955f');
        const takenColor = await action(visitor, 'room:color', { color: '#76955f' });
        assert.equal(takenColor.ok, false);
        const invalidBoard = await action(host, 'room:start', { boardId: '../missing' });
        assert.equal(invalidBoard.ok, false);
        const offline = update(host, room => room.players.some(player => player.id === guest.playerId && !player.online));
        visitor.disconnect();
        await offline;
        assert.equal((await action(host, 'room:start')).ok, false);
        const reconnected = update(host, room => room.players.length === 2 && room.players.every(player => player.online));
        visitor.connect();
        await reconnected;
        const secondTab = connect(guest);
        await update(secondTab, room => room.players.every(player => player.online));
        secondTab.disconnect();
        assert.equal((await action(visitor, 'room:sync')).room.players.length, 2);
        const started = update(visitor, room => room.status === 'started');
        const startResponse = await action(host, 'room:start', { boardId: 'classic' });
        assert.equal(startResponse.ok, true);
        assert.equal(startResponse.room.game.boardId, 'classic');
        assert.equal(startResponse.room.game.players[0].color, '#76955f');
        assert.equal(startResponse.room.game.events[0].type, 'gameStarted');
        await started;
        const unauthorizedBuild = await action(host, 'game:build', { propertyId: 'paulista', building: 'house' });
        assert.equal(unauthorizedBuild.ok, false);
        assert.equal((await action(host, 'room:sync')).room.game.transactions.length, 0);
        const prematureFinish = await action(host, 'game:finish-turn');
        assert.equal(prematureFinish.ok, false);
        const gameRoll = await action(host, 'game:roll', { dice: [6, 6], balance: 999999 });
        assert.equal(gameRoll.ok, true);
        assert.ok(gameRoll.room.game.lastRoll.every(die => die >= 1 && die <= 6));
        assert.notEqual(gameRoll.room.game.players.find(player => player.id === guest.playerId)?.balance, 999999);
        assert.equal((await post('rooms/join', { name: 'Late', password: 'safe-pass', code: owner.room.code })).status, 409);
        const cannotLeave = await action(visitor, 'room:leave');
        assert.equal(cannotLeave.ok, false);
        assert.equal(cannotLeave.error, 'Nao e possivel sair de uma partida em andamento.');
        const ownerRevoked = new Promise<void>(resolve => host.once('session:error', () => resolve()));
        const recoveredOwner = await (await post('rooms/recover', { recoveryKey: owner.recoveryKey })).json() as Session;
        assert.equal(recoveredOwner.playerId, owner.playerId);
        assert.equal(recoveredOwner.room.status, 'started');
        assert.notEqual(recoveredOwner.token, owner.token);
        await ownerRevoked;
        assert.equal(host.connected, false);
        assert.equal((await post('rooms/join', { name: 'Unknown', password: 'safe-pass', code: owner.room.code })).status, 409);
        const rejoinedOwner = await (await post('rooms/join', { name: 'Owner', password: 'safe-pass', code: owner.room.code })).json() as Session;
        assert.equal(rejoinedOwner.playerId, owner.playerId);
        assert.equal(rejoinedOwner.room.status, 'started');
        assert.notEqual(rejoinedOwner.token, recoveredOwner.token);
        assert.equal(rejoinedOwner.recoveryKey, undefined);
        assert.equal((await post('rooms/recover', { recoveryKey: owner.recoveryKey })).status, 201);
        const impostor = io(url, { auth: { code: owner.room.code, token: owner.token }, transports: ['websocket'], forceNew: true });
        sockets.push(impostor);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Expected rejection')), 2500);
            impostor.on('session:error', () => { clearTimeout(timer); resolve(); });
        });
    } finally { for (const socket of sockets) socket.disconnect(); await app.close(); }
});

test('SQLite persists membership and hashed secrets; restart resets presence', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-'));
    const path = join(directory, 'rooms.sqlite');
    const original = new RoomsService(path, new BoardsService());
    const session = original.create({ name: 'Owner', password: 'safe-pass' });
    original.connect({ code: session.room.code, playerId: session.playerId }, 'socket');
    assert.equal(original.view(session.room.code).players[0].online, true);
    original.onModuleDestroy();
    const restored = new RoomsService(path, new BoardsService());
    try {
        assert.equal(restored.authenticate(session.room.code, session.token).playerId, session.playerId);
        assert.equal(restored.view(session.room.code).players[0].online, false);
        assert.throws(() => restored.authenticate(session.room.code, '0'.repeat(64)));
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});

test('saved-game recovery restores the same seat months later and invalidates the old session token', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-recovery-'));
    const path = join(directory, 'rooms.sqlite');
    const original = new RoomsService(path, new BoardsService());
    const owner = original.create({ name: 'Owner', password: 'safe-pass' });
    const guest = original.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
    original.connect({ code: owner.room.code, playerId: owner.playerId }, 'owner-socket');
    original.connect({ code: owner.room.code, playerId: guest.playerId }, 'guest-socket');
    original.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');
    const before = original.gameAction({ code: owner.room.code, playerId: owner.playerId }, 'game:roll');
    assert.equal(JSON.stringify(owner.room).includes(owner.recoveryKey), false);
    original.onModuleDestroy();

    const restored = new RoomsService(path, new BoardsService());
    try {
        assert.throws(() => restored.recover({ recoveryKey: `${owner.room.code}-0000` }), /invalido/);
        const recovered = restored.recover({ recoveryKey: owner.recoveryKey });
        assert.equal(recovered.playerId, owner.playerId);
        assert.notEqual(recovered.token, owner.token);
        assert.equal(recovered.room.status, 'started');
        assert.deepEqual(recovered.room.game?.lastRoll, before.game?.lastRoll);
        assert.equal(recovered.room.game?.currentPlayerId, before.game?.currentPlayerId);
        assert.equal(restored.authenticate(owner.room.code, recovered.token).playerId, owner.playerId);
        assert.throws(() => restored.authenticate(owner.room.code, owner.token), /invalida/);

        const replacement = restored.issueRecoveryKey({ code: owner.room.code, token: recovered.token, rotate: true }).recoveryKey;
        assert.ok(replacement);
        assert.notEqual(replacement, owner.recoveryKey);
        assert.throws(() => restored.recover({ recoveryKey: owner.recoveryKey }), /invalido/);
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});

test('only the host holds saved-game codes and issues seat codes for each player', () => {
    const rooms = new RoomsService(':memory:', new BoardsService());
    try {
        const owner = rooms.create({ name: 'Owner', password: 'safe-pass' });
        const guest = rooms.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
        const other = rooms.join({ name: 'Other', password: 'safe-pass', code: owner.room.code });
        assert.ok(owner.recoveryKey);
        assert.equal('recoveryKey' in guest, false);
        assert.throws(() => rooms.issueRecoveryKey({ code: owner.room.code, token: guest.token, playerId: guest.playerId, rotate: true }), /anfitriao/);
        assert.throws(() => rooms.issueRecoveryKey({ code: owner.room.code, token: owner.token, playerId: 'missing', rotate: true }), /nao encontrado/);
        rooms.connect({ code: owner.room.code, playerId: owner.playerId }, 'owner-socket');
        rooms.connect({ code: owner.room.code, playerId: guest.playerId }, 'guest-socket');
        rooms.connect({ code: owner.room.code, playerId: other.playerId }, 'other-socket');
        rooms.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');

        const guestKey = rooms.issueRecoveryKey({ code: owner.room.code, token: owner.token, playerId: guest.playerId, rotate: true }).recoveryKey!;
        const seated = rooms.recover({ recoveryKey: guestKey });
        assert.equal(seated.playerId, guest.playerId);
        assert.equal('recoveryKey' in seated, false);
        assert.throws(() => rooms.authenticate(owner.room.code, guest.token), /invalida/);
        assert.equal(rooms.recover({ recoveryKey: guestKey }).playerId, guest.playerId);
        assert.equal(rooms.recover({ recoveryKey: owner.recoveryKey }).playerId, owner.playerId);
        assert.equal(rooms.recover({ recoveryKey: owner.recoveryKey }).playerId, owner.playerId);

        const restoredOwner = rooms.recover({ recoveryKey: owner.recoveryKey });
        const replacement = rooms.issueRecoveryKey({ code: owner.room.code, token: restoredOwner.token, playerId: guest.playerId, rotate: true }).recoveryKey!;
        assert.throws(() => rooms.recover({ recoveryKey: guestKey }), /invalido/);
        assert.equal(rooms.recover({ recoveryKey: replacement }).playerId, guest.playerId);
        assert.equal(rooms.recover({ recoveryKey: owner.recoveryKey }).playerId, owner.playerId);
    } finally { rooms.onModuleDestroy(); }
});

test('legacy SQLite player tables migrate recovery support without losing existing seats', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-recovery-migration-'));
    const path = join(directory, 'rooms.sqlite');
    const legacy = new DatabaseSync(path);
    const token = 'a'.repeat(64);
    legacy.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE rooms (code TEXT PRIMARY KEY, owner_id TEXT NOT NULL, password_hash TEXT NOT NULL, salt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', created_at TEXT NOT NULL, game_json TEXT);
        CREATE TABLE players (id TEXT PRIMARY KEY, room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, online INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL);
    `);
    legacy.prepare('INSERT INTO rooms(code, owner_id, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)').run('ABC234', 'legacy-player', 'unused', 'unused', new Date().toISOString());
    legacy.prepare('INSERT INTO players(id, room_code, name, token_hash, joined_at) VALUES (?, ?, ?, ?, ?)').run('legacy-player', 'ABC234', 'Legacy', createHash('sha256').update(token).digest('hex'), new Date().toISOString());
    legacy.close();

    const restored = new RoomsService(path, new BoardsService());
    try {
        const recoveryKey = restored.issueRecoveryKey({ code: 'ABC234', token }).recoveryKey!;
        const recovered = restored.recover({ recoveryKey });
        assert.equal(recovered.playerId, 'legacy-player');
        assert.equal(recovered.room.players[0].name, 'Legacy');
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});

test('SQLite restores the selected board, game snapshot, player colors, and balance after restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-game-'));
    const path = join(directory, 'rooms.sqlite');
    const original = new RoomsService(path, new BoardsService());
    const owner = original.create({ name: 'Owner', password: 'safe-pass' });
    const guest = original.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
    original.connect({ code: owner.room.code, playerId: owner.playerId }, 'owner-socket');
    original.connect({ code: owner.room.code, playerId: guest.playerId }, 'guest-socket');
    original.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');
    const before = original.gameAction({ code: owner.room.code, playerId: owner.playerId }, 'game:roll');
    const database = (original as unknown as { db: DatabaseSync }).db;
    const game = structuredClone(before.game!);
    game.phase = 'awaitingAction'; game.pendingAction = null; game.pendingPayments = [];
    game.currentPlayerId = owner.playerId; game.propertyOwners.paulista = owner.playerId;
    database.prepare('UPDATE rooms SET game_json = ? WHERE code = ?').run(JSON.stringify(game), owner.room.code);
    const mortgaged = original.gameAction({ code: owner.room.code, playerId: owner.playerId }, 'game:mortgage-property', { propertyId: 'paulista', operationId: 'persist-mortgage' });
    const cardSnapshot = structuredClone(mortgaged.game!);
    cardSnapshot.achievementDeck = ['tax-refund'];
    cardSnapshot.achievementDiscard = ['career-bonus'];
    cardSnapshot.unexpectedDeck = ['car-repair'];
    cardSnapshot.unexpectedDiscard = ['family-support'];
    cardSnapshot.specialCards = [{ instanceId: 'persist-card', cardId: 'habeas-corpus', ownerId: owner.playerId }];
    cardSnapshot.pendingCardOffer = { id: 'persist-card-offer', cardInstanceId: 'persist-card', sellerId: owner.playerId, buyerId: guest.playerId, amount: 5000 };
    database.prepare('UPDATE rooms SET game_json = ? WHERE code = ?').run(JSON.stringify(cardSnapshot), owner.room.code);
    original.onModuleDestroy();

    const restored = new RoomsService(path, new BoardsService());
    try {
        const room = restored.view(owner.room.code);
        assert.equal(room.status, 'started');
        assert.equal(room.game?.boardId, 'classic');
        assert.deepEqual(room.game?.lastRoll, before.game?.lastRoll);
        assert.deepEqual(room.game?.players.map(player => player.balance), mortgaged.game?.players.map(player => player.balance));
        assert.deepEqual(room.game?.mortgages, mortgaged.game?.mortgages);
        assert.equal(room.game?.mortgages.paulista.payout, 40000);
        assert.equal(room.game?.propertyOwners.paulista, owner.playerId);
        assert.deepEqual(room.game?.achievementDeck, ['tax-refund']);
        assert.deepEqual(room.game?.achievementDiscard, ['career-bonus']);
        assert.deepEqual(room.game?.unexpectedDeck, ['car-repair']);
        assert.deepEqual(room.game?.unexpectedDiscard, ['family-support']);
        assert.deepEqual(room.game?.specialCards, [{ instanceId: 'persist-card', cardId: 'habeas-corpus', ownerId: owner.playerId }]);
        assert.deepEqual(room.game?.pendingCardOffer, { id: 'persist-card-offer', cardInstanceId: 'persist-card', sellerId: owner.playerId, buyerId: guest.playerId, amount: 5000 });
        assert.deepEqual(room.players.map(player => player.online), [false, false]);
        assert.notEqual(room.players[0].color, room.players[1].color);
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});

test('SQLite restores emergency-fund balances and active fixed-income investments', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-education-'));
    const path = join(directory, 'rooms.sqlite');
    const original = new RoomsService(path, new BoardsService());
    const owner = original.create({ name: 'Owner', password: 'safe-pass' });
    const guest = original.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
    original.connect({ code: owner.room.code, playerId: owner.playerId }, 'owner-socket');
    original.connect({ code: owner.room.code, playerId: guest.playerId }, 'guest-socket');
    original.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');
    original.gameAction({ code: owner.room.code, playerId: owner.playerId }, 'game:emergency-fund-deposit', { amount: 10000, operationId: 'persist-fund' });

    const database = (original as unknown as { db: DatabaseSync }).db;
    const row = database.prepare('SELECT game_json FROM rooms WHERE code = ?').get(owner.room.code) as { game_json: string };
    const game = JSON.parse(row.game_json) as Record<string, unknown>;
    game.phase = 'awaitingAction';
    database.prepare('UPDATE rooms SET game_json = ? WHERE code = ?').run(JSON.stringify(game), owner.room.code);
    const invested = original.gameAction({ code: owner.room.code, playerId: owner.playerId }, 'game:investment-create', { productId: 'liquid-note', principal: 50000, termCycles: 2, operationId: 'persist-investment' });
    original.onModuleDestroy();

    const restored = new RoomsService(path, new BoardsService());
    try {
        const snapshot = restored.view(owner.room.code).game!;
        assert.equal(snapshot.players[0].emergencyFundBalance, 10000);
        assert.equal(snapshot.players[0].emergencyFundInterestTotal, 0);
        assert.equal(snapshot.players[0].balance, 240000);
        assert.equal(snapshot.investments.length, 1);
        assert.equal(snapshot.investments[0].principal, 50000);
        assert.equal(snapshot.investments[0].estimatedMaturityAmount, 51500);
        assert.equal(snapshot.investments[0].status, 'active');
        assert.equal(snapshot.players[0].qualityOfLife.personalDevelopment, 43);
        assert.equal(snapshot.players[0].completedGoals.includes('start-investing'), true);
        assert.equal(snapshot.players[0].leisureEventCount, 0);
        assert.equal(snapshot.players[0].qualityOfLifeProcessedEventSequence, snapshot.events.at(-1)?.sequence);
        assert.equal(invested.game?.investments[0].id, snapshot.investments[0].id);
        assert.deepEqual(snapshot.transactions.map(transaction => transaction.type), ['emergencyFundDeposit', 'investmentCreated']);
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});

test('legacy snapshots migrate empty education accounts without retroactive cycle interest', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-gameinator-legacy-education-'));
    const path = join(directory, 'rooms.sqlite');
    const original = new RoomsService(path, new BoardsService());
    const owner = original.create({ name: 'Owner', password: 'safe-pass' });
    const guest = original.join({ name: 'Guest', password: 'safe-pass', code: owner.room.code });
    original.connect({ code: owner.room.code, playerId: owner.playerId }, 'owner-socket');
    original.connect({ code: owner.room.code, playerId: guest.playerId }, 'guest-socket');
    original.start({ code: owner.room.code, playerId: owner.playerId }, 'classic');
    const database = (original as unknown as { db: DatabaseSync }).db;
    const row = database.prepare('SELECT game_json FROM rooms WHERE code = ?').get(owner.room.code) as { game_json: string };
    const legacy = JSON.parse(row.game_json) as any;
    for (const player of legacy.players) {
        delete player.emergencyFundBalance;
        delete player.emergencyFundInterestPrevious;
        delete player.emergencyFundInterestTotal;
        delete player.emergencyFundLastProcessedCycle;
    }
    delete legacy.investments;
    delete legacy.mortgages;
    delete legacy.startCrossings;
    database.prepare('UPDATE rooms SET game_json = ? WHERE code = ?').run(JSON.stringify(legacy), owner.room.code);
    original.onModuleDestroy();

    const restored = new RoomsService(path, new BoardsService());
    try {
        const game = restored.view(owner.room.code).game!;
        const ownerState = game.players.find(player => player.id === owner.playerId)!;
        assert.equal(ownerState.emergencyFundBalance, 0);
        assert.equal(ownerState.emergencyFundInterestPrevious, 0);
        assert.equal(ownerState.emergencyFundInterestTotal, 0);
        assert.equal(ownerState.emergencyFundLastProcessedCycle, 0);
        assert.deepEqual(game.investments, []);
        assert.deepEqual(game.mortgages, {});
        assert.deepEqual(game.startCrossings, {});
        assert.equal(guest.room.code, owner.room.code);
    } finally { restored.onModuleDestroy(); rmSync(directory, { recursive: true }); }
});