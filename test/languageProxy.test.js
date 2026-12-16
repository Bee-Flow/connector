// The Hub consumes the Bee Flow GUI catalogues behind the normal authenticated
// API proxy. Boot the real connector between two local fixtures with netGuard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
    appApiHeaders, closeNow, connectorEnv, fakeNextcloud, forkConnector, freePort, listen, request, until,
} = require('./support/connectorProcess');

test('the embedded Hub receives available languages and GUI strings, including errors, through AppAPI', async t => {
    const secret = 'fixture-language-secret';
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-language-'));
    const nc = await fakeNextcloud();
    const languages = [{ code: 'nl', name: 'Nederlands' }];
    const catalogue = { 'chat_state.greeting_ask': 'Waarmee kan ik helpen?' };
    const seen = [];
    const upstream = http.createServer((req, res) => {
        req.resume();
        res.setHeader('content-type', 'application/json');
        if (!req.url.startsWith('/api/languages/')) return res.end('{}');
        seen.push({ path: req.url, headers: req.headers });
        if (req.url.endsWith('/strings/xx')) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: 'Locale not available' }));
        }
        return res.end(JSON.stringify(req.url.endsWith('/locales') ? languages : catalogue));
    });
    const sinkPort = await listen(upstream);
    const appPort = await freePort();
    const proc = forkConnector(connectorEnv({ secret, appPort, storage, nc, sinkPort }, {
        BEEFLOW_API_BASE_URL: `http://127.0.0.1:${sinkPort}`, BEEFLOW_TENANT_KEY: 'test-tenant-key',
    }));
    t.after(async () => {
        await proc.stop();
        await closeNow(nc.server);
        await closeNow(upstream);
        fs.rmSync(storage, { recursive: true, force: true });
    });
    await until(async () => {
        if (proc.child.exitCode !== null) throw new Error(proc.errorOutput());
        try { return (await request(appPort, 'GET', '/heartbeat')).ok; } catch { return false; }
    }, 'connector heartbeat');

    const get = route => request(appPort, 'GET', route, appApiHeaders('reader', secret));
    assert.equal((await request(appPort, 'GET', '/api/languages/public/strings/nl')).status, 401);
    assert.equal(seen.length, 0);
    for (const audience of ['public', 'user']) {
        const base = `/api/languages/${audience}`;
        assert.deepEqual((await get(base + '/locales')).json(), languages);
        const result = await get(base + '/strings/nl');
        assert.equal(result.status, 200);
        assert.deepEqual(result.json(), catalogue);
        assert.equal(seen.at(-1).path, base + '/strings/nl');
        assert.match(seen.at(-1).headers.authorization, /^Bearer /);
        assert.equal(seen.at(-1).headers['authorization-app-api'], undefined);
    }
    // The Hub uses its built-in English defaults when a locale is unavailable.
    const missing = await get('/api/languages/public/strings/xx');
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.json(), { error: 'Locale not available' });
});
