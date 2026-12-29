const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const express = require('express');
const { shellFallback, hasLocalShell } = require('../src/shellFallback');

test('only the explicit slim build omits the product, the default bundles the offline shell', () => {
    const recipe = fs.readFileSync(path.resolve(__dirname, '../Dockerfile'), 'utf8');
    assert.match(recipe, /^ARG BEEFLOW_SLIM_IMAGE=0$/m);
    assert.match(recipe, /FROM spa-build AS web-0\s+FROM scratch AS web-1\s+WORKDIR \/source\/agent-hub\/dist\s+FROM web-\$\{BEEFLOW_SLIM_IMAGE\} AS web-content/);
    const runtime = recipe.split(' AS runtime')[1];
    assert.match(runtime, /COPY --from=web-content \/source\/agent-hub\/dist \.\/public/);
    assert.match(runtime, /^ENV BEEFLOW_SLIM_IMAGE=\$\{BEEFLOW_SLIM_IMAGE\}$/m);
    assert.doesNotMatch(runtime, /^FROM /m);
    assert.match(runtime, /COPY img\/app.svg/);
});

test('missing embed and optional local build work for HaRP and AppAPI', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-shell-'));
    assert.equal(hasLocalShell(dir), false);
    fs.writeFileSync(path.join(dir, 'index.html'), '');
    assert.equal(hasLocalShell(dir), false);
    const app = express();
    app.use(shellFallback(dir));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await once(server, 'listening');
    const get = name => fetch('http://127.0.0.1:' + server.address().port + name);
    for (const route of ['/', '/index.html']) {
        const response = await get(route + '?ncPath=sample');
        assert.equal(response.status, 503);
        assert.match(response.headers.get('cache-control'), /no-store/);
        const html = await response.text();
        assert.match(html, /Try again/);
        assert.doesNotMatch(html, /sample|<script|https?:/);
    }
    const html = '<script src="assets/demo.js"></script>';
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    assert.equal(hasLocalShell(dir), true);
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets/demo.js'), 'demo');
    assert.equal(await (await get('/')).text(), html);
    assert.ok((await (await get('/index.html')).text()).length > html.length);
    assert.equal(await (await get('/assets/demo.js')).text(), 'demo');
    assert.equal((await get('/assets/missing.js')).status, 404);
});
