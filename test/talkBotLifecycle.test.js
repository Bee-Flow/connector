// The install/update hook and ordinary boot both run the registration code.
// Only an AppAPI install/update may enable Talk for a new connector build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    closeNow, freePort, until, fakeNextcloud, connectorEnv, forkConnector, request, appApiHeaders,
} = require('./support/connectorProcess');
const { version } = require('../package.json');

test('Talk requires AppAPI initialization, survives restart and stays bound to this installation', async (t) => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-talk-lifecycle-'));
    const nc = await fakeNextcloud();
    const marker = path.join(storage, 'talk-route-init');
    const bot = path.join(storage, 'talk-bot.json');
    const previous = JSON.stringify({ secret: 'existing-bot-secret' });
    fs.writeFileSync(bot, previous);
    t.after(async () => {
        await closeNow(nc.server);
        fs.rmSync(storage, { recursive: true, force: true });
    });

    async function boot(secret, check) {
        const appPort = await freePort();
        const proc = forkConnector(connectorEnv({ secret, appPort, storage, nc, sinkPort: 1 }, {
            APP_VERSION: version,
            BEEFLOW_BOOTSTRAP_RETRY_MS: '0',
        }));
        const headers = { ...appApiHeaders('', secret), 'EX-APP-VERSION': version };
        const deliver = () => request(appPort, 'POST', '/hooks/talk', headers, { type: 'Join' });
        const init = (overrides = {}) => request(appPort, 'POST', '/init', {
            ...headers, 'AA-REQUEST-ID': 'CLI', ...overrides,
        });
        try {
            await until(async () => {
                if (proc.child.exitCode !== null) throw new Error(proc.errorOutput());
                try { return (await request(appPort, 'GET', '/heartbeat')).ok; } catch { return false; }
            }, 'connector heartbeat');
            await check(deliver, init);
            assert.deepEqual(proc.diverted, [], 'no outbound connections beyond local Nextcloud');
        } finally {
            await proc.stop();
        }
    }

    await boot('test-installation', async (deliver, init) => {
        assert.equal((await deliver()).status, 401, 'an image replacement alone cannot enable Talk');
        await init({ 'EX-APP-VERSION': '2.1.1' });
        await init(appApiHeaders('admin', 'test-installation'));
        assert.equal((await deliver()).status, 401, 'old builds and admin sessions cannot initialize Talk');
        assert.equal(fs.existsSync(marker), false);
        assert.equal((await init()).status, 200);
        await until(() => fs.existsSync(marker), 'AppAPI initialization saved');
        assert.equal(fs.statSync(marker).mode & 0o777, 0o600);
        assert.match(fs.readFileSync(marker, 'utf8'), /^[a-f0-9]{64}$/);
        assert.deepEqual((await deliver()).json(), { ignored: 'Join' });
    });
    await boot('test-installation', async (deliver) => {
        assert.equal((await deliver()).status, 200, 'a normal restart needs no new AppAPI update');
    });
    await boot('second-installation', async (deliver) => {
        assert.equal((await deliver()).status, 401, 'another installation cannot reuse a copied volume');
    });
    fs.writeFileSync(marker, 'truncated');
    await boot('test-installation', async (deliver) => {
        assert.equal((await deliver()).status, 401, 'a corrupt record fails closed');
    });
    assert.equal(fs.readFileSync(bot, 'utf8'), previous);
    assert.equal(nc.count('/talk_bot'), 0, 'no bot registration until a server is chosen');
});
