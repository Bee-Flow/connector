// #401: a switch to a self-hosted Bee Flow server (the /setup picker or the
// admin settings form) changed only the API target. The embedded app's shell
// kept coming from beeflow.nl: the Cloud frontend against the customer's own
// server, and a request to Bee Flow on every page load. The shell host now
// follows the live server choice, per request.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-connector-embed-'));
process.env.APP_SECRET = 'test-secret';
process.env.NEXTCLOUD_URL = 'http://nc.test';
process.env.BEEFLOW_TENANT_KEY = 'auto';
process.env.BEEFLOW_API_BASE_URL = 'https://server.beeflow.nl'; // the literal Cloud URL: no lock, and no choice
process.env.BEEFLOW_EMBED_BASE_URL = 'https://beeflow.nl'; // likewise no lock
process.env.APP_PERSISTENT_STORAGE = storage;
process.env.BEEFLOW_BOOTSTRAP_RETRY_MS = '0';

const { postAsAdmin, until } = require('./support/setupRequests');
const { installFakeWorld, json, ocs } = require('./support/fakeWorld');
const config = require('../src/config');
const setupConfig = require('../src/setupConfig');
const setupRouter = require('../src/setup');
const declarativeSettings = require('../src/declarativeSettings');
const { shellBaseUrl } = require('../src/embedTarget');
const { buildEmbedProxy } = require('../src/proxy');

// Each test names the server it runs on (onCloud(), or config.apiBaseUrl).
setupConfig.init(storage);
const realFetch = globalThis.fetch;
config.tenantKey = null;
const CLOUD = 'https://server.beeflow.nl';
const SELF = 'http://bee-flow-server.test:3001';

test.after(() => {
    globalThis.fetch = realFetch;
    declarativeSettings.stopPolling();
    require('../src/taskProcessing').stopPolling();
    require('../src/webhookListeners').stopRetry();
    fs.rmSync(storage, { recursive: true, force: true });
});

function onCloud() {
    fs.writeFileSync(path.join(storage, 'tenant-key.json'), JSON.stringify({
        tenantKey: 'cloud-key', organizationId: 'org-cloud', ncInstanceId: 'inst-1', boundApiBaseUrl: CLOUD,
    }));
    fs.rmSync(path.join(storage, 'pending-bootstrap.json'), { force: true });
    config.apiBaseUrl = CLOUD;
    config.tenantKey = 'cloud-key';
    setupConfig.save({ mode: 'cloud', apiBaseUrl: CLOUD });
}

/** A frontend host that records every path it is asked for. */
async function shellHost() {
    const seen = [];
    const srv = http.createServer((req, res) => {
        seen.push(req.url);
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>self-hosted shell</title>');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, seen, url: `http://127.0.0.1:${srv.address().port}` };
}

/** GET a shell path through buildEmbedProxy; `baked` answers when it falls through to /public. */
async function getShell(pathname) {
    const embed = buildEmbedProxy();
    const srv = http.createServer((req, res) => {
        req.__shellNext = () => { res.statusCode = 200; res.end('BAKED'); };
        embed(req, res, req.__shellNext);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
        const res = await realFetch(`http://127.0.0.1:${srv.address().port}${pathname}`);
        return { status: res.status, body: await res.text() };
    } finally {
        srv.close();
    }
}

const postSetup = (body) => postAsAdmin(setupRouter, '/setup', body);

/** A fake world in which the self-hosted server answers the bootstrap with a fresh key. */
function selfHostedBootstraps(t) {
    const world = installFakeWorld({
        servers: { [SELF]: { 'POST /auth/connector/bootstrap': () => ({ tenantKey: 'self-key', organizationId: 'org-self' }) } },
    });
    t.after(() => world.restore());
    return world;
}

test('on Bee Flow Cloud the shell comes from the Cloud frontend', () => {
    onCloud();
    assert.equal(shellBaseUrl(), 'https://beeflow.nl');
});

test('a /setup switch to self-hosted with a web app URL loads the shell from that host', async (t) => {
    onCloud();
    const host = await shellHost();
    t.after(() => host.srv.close());
    selfHostedBootstraps(t);

    const r = await postSetup({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: host.url });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await until(() => config.apiBaseUrl === SELF && config.tenantKey === 'self-key');

    assert.equal(shellBaseUrl(), host.url);
    const shell = await getShell('/index.html');
    assert.equal(shell.status, 200);
    assert.match(shell.body, /self-hosted shell/);
    assert.deepEqual(host.seen, ['/embed/index.html'], 'the shell request reached the chosen web app host');
});

test('self-hosted without a web app URL serves the local fallback, never beeflow.nl', async (t) => {
    onCloud();
    const world = selfHostedBootstraps(t);

    const r = await postSetup({ mode: 'self-hosted', apiBaseUrl: SELF });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await until(() => config.apiBaseUrl === SELF && config.tenantKey === 'self-key');

    assert.equal(shellBaseUrl(), null);
    const shell = await getShell('/');
    assert.equal(shell.body, 'BAKED');
    assert.ok(!world.calls.some((c) => c.url.includes('beeflow.nl')), 'no request went to Bee Flow Cloud');
});

test('a failed switch keeps the old server AND its shell host', async (t) => {
    onCloud();
    const world = installFakeWorld({
        servers: { [SELF]: { 'POST /auth/connector/bootstrap': () => json({ error: 'nope' }, 500) } },
    });
    t.after(() => world.restore());

    const r = await postSetup({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: 'http://web.test' });
    assert.equal(r.status, 200);
    await until(() => setupConfig.get()?.mode === 'cloud');
    assert.equal(config.apiBaseUrl, CLOUD);
    assert.equal(setupConfig.get()?.embedBaseUrl, undefined, 'the web app URL went back with the server choice');
    assert.equal(shellBaseUrl(), 'https://beeflow.nl');
});

test('a web app URL is only used while its own server is the live one', () => {
    onCloud();
    setupConfig.save({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: 'http://web.test' });
    // The saved choice names SELF, but the live process still talks to another
    // self-hosted server (a switch in flight, or one that rolled back).
    config.apiBaseUrl = 'http://other.test:3001';
    assert.equal(shellBaseUrl(), null);
    config.apiBaseUrl = SELF;
    assert.equal(shellBaseUrl(), 'http://web.test');
});

test('an invalid web app URL is refused by /setup', async (t) => {
    const world = installFakeWorld();
    t.after(() => world.restore());
    onCloud();
    const r = await postSetup({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: 'http://169.254.169.254' });
    assert.equal(r.status, 400);
    assert.equal(setupConfig.get()?.mode, 'cloud');
});

test('the admin settings form: a web app URL for the live server applies without a re-bootstrap', async (t) => {
    declarativeSettings.stopPolling();
    config.apiBaseUrl = SELF;
    config.tenantKey = 'self-key';
    setupConfig.save({ mode: 'self-hosted', apiBaseUrl: SELF });
    const world = installFakeWorld({
        nc: (_method, url) => (url.includes('/ex-app/config/get-values') ? ocs([
            { configkey: 'deployment_mode', configvalue: 'self-hosted' },
            { configkey: 'api_base_url', configvalue: SELF },
            { configkey: 'web_app_url', configvalue: 'http://web.test/' },
        ]) : undefined),
    });
    t.after(() => world.restore());

    await declarativeSettings.applyStoredValuesIfChanged();

    assert.equal(setupConfig.get()?.embedBaseUrl, 'http://web.test');
    assert.equal(shellBaseUrl(), 'http://web.test');
    assert.equal(config.tenantKey, 'self-key');
    assert.ok(!world.calls.some((c) => /\/auth\/connector\/bootstrap/.test(c.url)), 'no re-bootstrap for a shell-only change');
});

test('BEEFLOW_EMBED_BASE_URL naming another host stays the admin lock', () => {
    const before = { locked: config.embedBaseUrlLocked, url: config.embedBaseUrl };
    try {
        config.embedBaseUrlLocked = true;
        config.embedBaseUrl = 'https://frontend.example';
        config.apiBaseUrl = SELF;
        assert.equal(shellBaseUrl(), 'https://frontend.example');
    } finally {
        config.embedBaseUrlLocked = before.locked;
        config.embedBaseUrl = before.url;
    }
});

// No Bee Flow server chosen: there is no shell host either. The shell is the
// local copy, and no request goes to any frontend host, not
// even the one BEEFLOW_EMBED_BASE_URL locks.
test('no server chosen: the local fallback, and no shell host is contacted, also with the embed lock', async (t) => {
    const host = await shellHost();
    let connections = 0;
    host.srv.on('connection', () => { connections += 1; });
    t.after(() => host.srv.close());
    const before = {
        apiBaseUrl: config.apiBaseUrl, tenantKey: config.tenantKey,
        locked: config.embedBaseUrlLocked, url: config.embedBaseUrl,
    };
    t.after(() => {
        config.apiBaseUrl = before.apiBaseUrl;
        config.tenantKey = before.tenantKey;
        config.embedBaseUrlLocked = before.locked;
        config.embedBaseUrl = before.url;
    });
    config.apiBaseUrl = null;
    config.tenantKey = null;
    // A saved web app URL of an earlier choice does not count either.
    setupConfig.save({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: host.url });

    for (const locked of [false, true]) {
        config.embedBaseUrlLocked = locked;
        config.embedBaseUrl = locked ? host.url : 'https://beeflow.nl';
        assert.equal(shellBaseUrl(), null, `embed lock ${locked}`);
        for (const p of ['/', '/index.html', '/assets/index-abc.js']) {
            const shell = await getShell(p);
            assert.equal(shell.body, 'BAKED', `${p} with embed lock ${locked}`);
        }
    }
    assert.deepEqual(host.seen, []);
    assert.equal(connections, 0, 'the frontend host got no connection at all');
});

test('slim requires a matching web app before self-hosted setup or boot', async t => {
    onCloud();
    const world = selfHostedBootstraps(t);
    t.mock.method(require('../src/shellFallback'), 'hasLocalShell', () => false);
    const previous = config.slimImage;
    config.slimImage = true;
    t.after(() => { config.slimImage = previous; });
    const { checkShellAtBoot } = require('../src/embedTarget');
    assert.doesNotThrow(checkShellAtBoot, 'Cloud has its own shell');
    const result = await postSetup({ mode: 'self-hosted', apiBaseUrl: SELF });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'missing_web_url');
    assert.equal(config.tenantKey, 'cloud-key');
    assert.deepEqual(world.calls, []);

    config.apiBaseUrl = null;
    assert.doesNotThrow(checkShellAtBoot, 'allow first-run setup');
    config.apiBaseUrl = SELF;
    assert.throws(checkShellAtBoot, /slim connector needs/);
    fs.writeFileSync(path.join(storage, 'setup-config.json'), JSON.stringify({
        mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: 'http://169.254.169.254',
    }));
    assert.equal(setupConfig.init(storage).apiBaseUrl, SELF);
    assert.throws(checkShellAtBoot, /slim connector needs/);
    setupConfig.save({ mode: 'self-hosted', apiBaseUrl: SELF, embedBaseUrl: 'https://web.test' });
    assert.doesNotThrow(checkShellAtBoot);
    config.apiBaseUrl = 'https://different.test';
    assert.throws(checkShellAtBoot, /slim connector needs/);
});
