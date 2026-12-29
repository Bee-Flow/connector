// AppAPI validates the Talk signature and delivers re-encoded JSON directly.
// Use the actual connector middleware and record every outbound call locally.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
const { installWithStorage, CONNECTED } = require('./support/installValues');
const { installFakeWorld, ocs } = require('./support/fakeWorld');
const { listen, close, request, until } = require('./support/connectorProcess');

const storage = installWithStorage('beeflow-talkbot-', CONNECTED);
process.env.APP_VERSION = require('../package.json').version;
const talkBot = require('../src/talkBot');
const config = require('../src/config');
const { recordTalkInit } = require('../src/talkDeliveryAuth');
const { securityHeaders, rejectCrossSiteWrites } = require('../src/security');

const service = (uid = '', secret = config.appSecret) => ({
    'authorization-app-api': Buffer.from(`${uid}:${secret}`).toString('base64'),
    'ex-app-id': config.appId,
    'ex-app-version': config.appVersion,
});

const app = express();
app.use(securityHeaders, rejectCrossSiteWrites, talkBot);
const server = http.createServer(app);
let port;

test.before(async () => {
    config.ncInstanceId = 'nc-instance';
    await recordTalkInit({ headers: service() });
    port = await listen(server);
});
test.after(async () => {
    await close(server);
    fs.rmSync(storage, { recursive: true, force: true });
});

const automation = '/api/automation/events/nextcloud';
const agent = '/api/nextcloud/task-processing/execute';
const message = (actor = 'users/ada', text = 'hello there') => ({
    type: 'Create',
    actor: { id: actor },
    object: { id: '9', name: 'message', content: JSON.stringify({ message: text }) },
    target: { id: 'room1', name: 'General' },
});
const deliver = (body, headers = service()) => request(port, 'POST', talkBot.BOT_ROUTE, headers, body);

function fakeServices(t) {
    const world = installFakeWorld({
        servers: { [config.apiBaseUrl]: {
            [automation]: () => ({ ok: true }),
            [agent]: () => ({ output: 'Hello!' }),
        } },
        nc: (_method, url) => url.includes('/cloud/users/ada') ? ocs({ id: 'ada', language: 'en' }) : undefined,
    });
    t.after(() => world.restore());
    return world.calls;
}

test('rejects user sessions, other installations and incomplete service headers before any outbound call', async (t) => {
    const calls = fakeServices(t);
    const noId = service();
    delete noId['ex-app-id'];
    const noVersion = service();
    delete noVersion['ex-app-version'];
    for (const headers of [
        {}, noId, noVersion, service('ada'), service('admin'), service('', 'other-installation'),
        { ...service(), 'ex-app-id': 'other_app' },
        { ...service(), 'ex-app-version': '2.1.1' },
        { ...service(), 'authorization-app-api': 'invalid' },
    ]) {
        const res = await deliver(message('users/ada', '@Bee Flow hello'), headers);
        assert.equal(res.status, 401);
    }
    assert.equal(calls.length, 0);
});

test('authorization precedes even the bounded JSON parser', async () => {
    const res = await deliver({ text: 'a'.repeat(257 * 1024) }, service('ada'));
    assert.equal(res.status, 401);
});

test('the verified Talk user is shared by the agent and automation, with the current tenant signature', async (t) => {
    talkBot.saveSecret('bot-secret');
    const calls = fakeServices(t);
    const response = await deliver(message('users/ada', '@Bee Flow hello'));
    assert.equal(response.status, 200);
    await until(() => calls.some(c => c.url.endsWith('/bot/room1/message')), 'bot reply');
    const forwarded = calls.filter(c => c.url.startsWith(config.apiBaseUrl));
    assert.deepEqual(forwarded.map(c => new URL(c.url).pathname).sort(), [automation, agent]);
    for (const call of forwarded) {
        const body = JSON.parse(call.body);
        assert.equal(body.ncUid, 'ada');
        assert.equal(call.headers['X-Beeflow-NC-Instance-Id'], config.ncInstanceId);
        const [ts, sig] = call.headers['X-Beeflow-Sig'].split('.');
        const expected = require('node:crypto').createHmac('sha256', config.tenantKey)
            .update([ts, 'POST', new URL(call.url).pathname, call.body].join('\n')).digest('hex');
        assert.equal(sig, expected);
        if (call.url.endsWith(agent)) assert.equal(body.input.conversation_token, 'talk:room1:ada');
        else assert.equal(body.event, 'talk.message.received');
    }
});

test('guest and bot events retain their actor metadata without a user identity or an agent turn', async (t) => {
    const calls = fakeServices(t);
    for (const kind of ['guests', 'bots', 'federated_users']) {
        const res = await deliver(message(`${kind}/ada`, '@Bee Flow hello'));
        assert.equal(res.status, 200);
        const forwarded = JSON.parse(calls.at(-1).body);
        assert.equal(forwarded.ncUid, null);
        assert.equal(forwarded.payload.actorType, kind);
        assert.equal(forwarded.payload.actor, 'ada');
    }
    assert.equal(calls.length, 3);
    assert.ok(calls.every(c => c.url.endsWith(automation)));
});

test('incomplete message, room or actor details cannot reach either channel', async (t) => {
    const calls = fakeServices(t);
    for (const id of ['ada', 'users/', 'users/ ', ['users/ada'], null]) {
        const res = await deliver(message(id, '@Bee Flow hello'));
        assert.deepEqual(res.json(), { ignored: 'Create' });
    }
    const event = message('users/ada', '@Bee Flow hello');
    for (const target of [null, {}, { id: ['room1'] }, { id: ' ' }]) {
        assert.deepEqual((await deliver({ ...event, target })).json(), { ignored: 'Create' });
    }
    for (const id of [null, 0, '0', false, {}, ' ']) {
        const res = await deliver({ ...event, object: { ...event.object, id } });
        assert.deepEqual(res.json(), { ignored: 'Create' });
    }
    assert.equal(calls.length, 0);
});

test('only a typed user is attributed on a reaction', async (t) => {
    const calls = fakeServices(t);
    for (const [id, uid] of [['users/ada', 'ada'], ['guests/ada', null]]) {
        const res = await deliver({ ...message(id), type: 'Like', content: '👍' });
        assert.equal(res.status, 200);
        const forwarded = JSON.parse(calls.at(-1).body);
        assert.equal(forwarded.event, 'talk.reaction.added');
        assert.equal(forwarded.ncUid, uid);
    }
    assert.equal(calls.length, 2);
});

// ── Activity Streams mapping ───────────────────────────────────────────────

test('a chat message maps to talk.message.received with the content unwrapped', () => {
    const mapped = talkBot.mapActivity({
        type: 'Create',
        actor: { type: 'Person', id: 'users/ada-lovelace', name: 'Ada Lovelace' },
        object: {
            type: 'Note',
            id: '1567',
            name: 'message',
            content: JSON.stringify({ message: 'hi {mention-call1} !', parameters: { 'mention-call1': { type: 'call' } } }),
            mediaType: 'text/markdown',
        },
        target: { type: 'Collection', id: 'n3xtc10ud', name: 'world' },
    });
    assert.equal(mapped.event, 'talk.message.received');
    assert.equal(mapped.payload.messageId, '1567');
    assert.equal(mapped.payload.roomToken, 'n3xtc10ud');
    assert.equal(mapped.payload.roomName, 'world');
    // actor.id is "<type>/<id>" — the bare uid is what every other tool wants.
    assert.equal(mapped.payload.actor, 'ada-lovelace');
    assert.equal(mapped.payload.actorName, 'Ada Lovelace');
    assert.equal(mapped.payload.message, 'hi {mention-call1} !');
    assert.equal(mapped.payload.isMarkdown, true);
    assert.ok(mapped.payload.parameters, 'rich-object parameters are preserved for rendering mentions');
});

test('a message whose content is not JSON still produces text', () => {
    const mapped = talkBot.mapActivity({
        type: 'Create',
        actor: { id: 'users/bob' },
        object: { id: '9', name: 'message', content: 'plain text' },
        target: { id: 'tok' },
    });
    assert.equal(mapped.payload.message, 'plain text');
});

test('a reaction maps to talk.reaction.added and carries the emoji', () => {
    const mapped = talkBot.mapActivity({
        type: 'Like',
        actor: { id: 'users/ada-lovelace', name: 'Ada Lovelace' },
        object: { id: '1567', name: 'message' },
        target: { id: 'n3xtc10ud', name: 'world' },
        content: '\u{1F44D}',
    });
    assert.equal(mapped.event, 'talk.reaction.added');
    assert.equal(mapped.payload.reaction, '\u{1F44D}');
    assert.equal(mapped.payload.messageId, '1567');
    assert.equal(mapped.payload.removed, false);
    // Which KIND of attendee reacted decides whether it can ever be a vote:
    // approval-by-emoji only counts a real user, never a guest and never the
    // bot's own seeded reaction coming back at us.
    assert.equal(mapped.payload.actorType, 'users');
});

test('un-reacting reads the Undo envelope, which nests the original Like', () => {
    // Talk's Undo is NOT shaped like a Like (spreed docs/bots.md): `object` is
    // the whole original Like, so the message sits one level deeper and the
    // emoji is object.content. Reading it as a Like — which this connector did
    // — produced a removal with a null messageId and an empty reaction.
    const mapped = talkBot.mapActivity({
        type: 'Undo',
        actor: { id: 'users/ada', name: 'Ada' },
        object: {
            type: 'Like',
            actor: { id: 'users/ada', name: 'Ada' },
            object: { type: 'Note', id: '1567', name: 'message' },
            target: { type: 'Collection', id: 'n3xtc10ud', name: 'world' },
            content: '\u{1F44D}',
        },
        target: { type: 'Collection', id: 'n3xtc10ud', name: 'world' },
    });
    assert.equal(mapped.event, 'talk.reaction.added');
    assert.equal(mapped.payload.removed, true);
    assert.equal(mapped.payload.messageId, '1567');
    assert.equal(mapped.payload.reaction, '\u{1F44D}');
    assert.equal(mapped.payload.roomToken, 'n3xtc10ud');
});

test('a bot’s own reaction is reported as a bot, not as a person', () => {
    const mapped = talkBot.mapActivity({
        type: 'Like',
        actor: { id: 'bots/bot-abc123', name: 'Bee Flow' },
        object: { id: '1567', name: 'message' },
        target: { id: 'tok', name: 'room' },
        content: '\u{1F44D}',
    });
    assert.equal(mapped.payload.actorType, 'bots');
    assert.equal(mapped.payload.actor, 'bot-abc123');
});

test('joins, leaves and system messages produce no trigger', () => {
    assert.equal(talkBot.mapActivity({ type: 'Join', actor: { id: 'bots/bot-x' }, object: { id: 'tok' } }), null);
    assert.equal(talkBot.mapActivity({ type: 'Leave', actor: { id: 'bots/bot-x' }, object: { id: 'tok' } }), null);
    // A system message has object.name set to a system identifier, not "message".
    assert.equal(talkBot.mapActivity({
        type: 'Create', actor: { id: 'users/a' }, object: { id: '1', name: 'call_started' }, target: { id: 't' },
    }), null);
    assert.equal(talkBot.mapActivity(null), null);
    assert.equal(talkBot.mapActivity('nonsense'), null);
});

// A slow forward must never hold up Talk's acknowledgement.
test('the delivery is answered before the forward to Bee Flow finishes', { timeout: 5000 }, async (t) => {
    const { promise, resolve } = Promise.withResolvers();
    const world = installFakeWorld({ servers: { [config.apiBaseUrl]: { [automation]: () => promise } } });
    t.after(() => world.restore());
    try {
        const response = await deliver(message());
        assert.equal(response.status, 200);
        assert.equal(world.count(c => c.url.endsWith(automation)), 1);
    } finally {
        resolve({ ok: true });
    }
});
