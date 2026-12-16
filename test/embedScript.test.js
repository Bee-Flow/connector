/**
 * The embed script Nextcloud injects into its ExApp page.
 *
 * It builds the iframe that hosts the Bee Flow SPA. Its height used to be
 * `calc(100vh - 50px)` — a hardcoded guess at how much chrome sits above
 * #content. Whatever that guess gets wrong is paid at the BOTTOM of the frame,
 * which is where the chat composer lives: measured against real Nextcloud shells
 * the frame overshot its slot by 4-44px (the body gap in NC 28+, a taller header
 * under browser zoom, an app-navigation row), clipping the input box out of view.
 * Users report that as "I can't send a message".
 */
process.env.APP_SECRET = process.env.APP_SECRET || 'test-secret';
process.env.NEXTCLOUD_URL = process.env.NEXTCLOUD_URL || 'http://nextcloud.invalid';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Read the served script out of the source rather than booting the whole app
// (server.js binds a port and kicks off bootstrap on require).
const SERVER_JS = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
const embedRoute = SERVER_JS.slice(
    SERVER_JS.indexOf("app.get(['/js/embed'"),
    SERVER_JS.indexOf('const publicDir'),
);

test('the iframe height is measured, not a hardcoded viewport guess', () => {
    assert.ok(
        !/height:\s*calc\(100vh\s*-\s*\d+px\)/.test(embedRoute),
        'hardcoding the chrome height clips the composer whenever the guess is wrong',
    );
    assert.match(embedRoute, /getBoundingClientRect\(\)\.top/,
        'the frame must measure its own offset');
    assert.match(embedRoute, /window\.innerHeight\s*-\s*top/,
        'height must be derived from the measured offset');
});

test('the height is recomputed when the viewport changes', () => {
    assert.match(embedRoute, /addEventListener\('resize'/);
    assert.match(embedRoute, /addEventListener\('orientationchange'/);
});

test('the height is recomputed after Nextcloud settles its own chrome', () => {
    assert.ok(
        /ResizeObserver/.test(embedRoute) || /setTimeout\(\s*fit/.test(embedRoute),
        'NC renders its app menu/banners after our script runs, so one measurement is not enough',
    );
});

test('a degenerate measurement cannot collapse the frame', () => {
    assert.match(embedRoute, /Math\.max\(\s*\d+/,
        'a mid-layout read can land past the viewport; clamp to a usable minimum');
});

test('the iframe points at a connector-owned route and keeps clipboard access', () => {
    // The target became deployment-dependent (AppAPI proxy vs HaRP /exapps/ —
    // see the per-mode tests at the bottom of this file); what must not drift
    // is that both targets are ours and that clipboard access survives.
    assert.match(embedRoute, /const framePath = process\.env\.HP_SHARED_KEY/);
    assert.match(embedRoute, /clipboard-read; clipboard-write/);
});

// Executable check of the sizing logic itself: run the generated script against
// a minimal DOM and assert the frame ends exactly at the viewport bottom for a
// range of Nextcloud chrome heights — including the ones the old constant got
// wrong.
test('the computed height fits the frame to its slot for any chrome height', () => {
    const body = embedRoute.slice(embedRoute.indexOf('(function()'), embedRoute.lastIndexOf('})();') + 5);
    const script = body.replace(/\$\{config\.appId\}/g, 'bee_flow');

    for (const chromeTop of [50, 54, 58, 94, 120]) {
        const viewportHeight = 1115;
        const iframe = { style: { cssText: '', height: '' }, getBoundingClientRect: () => ({ top: chromeTop }) };
        const listeners = {};
        const sandbox = {
            document: {
                getElementById: () => ({ innerHTML: '', appendChild() {} }),
                createElement: () => iframe,
            },
            OC: { generateUrl: (p) => p },
            window: {
                innerHeight: viewportHeight,
                addEventListener: (evt, fn) => { listeners[evt] = fn; },
            },
            setTimeout: () => {},
            ResizeObserver: undefined,
        };
        new Function('document', 'OC', 'window', 'setTimeout', 'ResizeObserver', script)(
            sandbox.document, sandbox.OC, sandbox.window, sandbox.setTimeout, sandbox.ResizeObserver,
        );

        const height = parseInt(iframe.style.height, 10);
        assert.equal(
            chromeTop + height, viewportHeight,
            `chrome ${chromeTop}px: frame ends at ${chromeTop + height}, viewport is ${viewportHeight} — `
            + 'the composer is clipped by the difference',
        );
    }
});

// ── Deployment-aware frame target ───────────────────────────────────────────
// AppAPI's PHP proxy passes every byte through PHP-FPM with no timeout
// (ExAppProxyController: Guzzle + fpassthru, RequestOptions::TIMEOUT => 0), so
// one open SSE chat stream holds one worker for its whole lifetime and enough
// concurrent chats exhaust the pool — taking Nextcloud, not just Bee Flow,
// down. HaRP's /exapps/ route reaches this container directly, so streams
// never enter the pool. HP_SHARED_KEY is the mode signal AppAPI injects, and
// the same one server.js keys its unix-socket bind on.

test('HaRP deployments frame the direct /exapps/ route', () => {
    assert.match(embedRoute, /HP_SHARED_KEY/,
        'the frame target must depend on the deployment mode');
    assert.match(embedRoute, /`\/exapps\/\$\{config\.appId\}\/`/,
        'HaRP mode must bypass the PHP proxy — that is the whole point of adopting HaRP');
});

test('non-HaRP deployments keep the AppAPI proxy route, and name index.html', () => {
    assert.match(embedRoute, /`\/apps\/app_api\/proxy\/\$\{config\.appId\}\/index\.html`/,
        'Docker-Socket-Proxy installs have no /exapps/ route — they must keep the proxy path. '
        + 'It must end in index.html: AppAPI injects Nextcloud\'s CSP nonce only into responses whose '
        + 'path has an .html extension (pathinfo(...) === \'html\'), and without the nonce Nextcloud\'s '
        + 'CSP blocks the shell\'s inline import map and theme bootstrap — in the embed only.');
});

test('the frame target is still resolved through OC.generateUrl', () => {
    // Nextcloud may live under a subdirectory; a hardcoded absolute path
    // would 404 on every such install.
    assert.match(embedRoute, /OC\.generateUrl\('\$\{framePath\}'\)/);
});

// ── App buttons: the Files entry lands on this page with a token ────────────

function runEmbed(pathname) {
    const body = embedRoute.slice(embedRoute.indexOf('(function()'), embedRoute.lastIndexOf('})();') + 5);
    const script = body.replace(/\$\{config\.appId\}/g, 'bee_flow').replace(/\$\{framePath\}/g, '/frame/');
    const iframe = { style: { cssText: '', height: '' }, getBoundingClientRect: () => ({ top: 50 }) };
    const sandbox = {
        document: { getElementById: () => ({ innerHTML: '', appendChild() {} }), createElement: () => iframe },
        OC: { generateUrl: (p) => p },
        window: { innerHeight: 900, addEventListener() {}, location: pathname === undefined ? undefined : { pathname } },
    };
    new Function('document', 'OC', 'window', 'setTimeout', 'ResizeObserver', script)(
        sandbox.document, sandbox.OC, sandbox.window, () => {}, undefined,
    );
    return iframe.src;
}

test('the Bee Flow page frames the SPA, whatever path it was reached on', () => {
    assert.equal(runEmbed('/index.php/apps/app_api/embedded/bee_flow/main'), '/frame/');
    // An old "Start a Bee Flow automation…" landing no longer hands anything on.
    assert.equal(runEmbed('/index.php/apps/app_api/embedded/bee_flow/main/app-buttons/eyJ2IjoxfQ'), '/frame/');
    assert.equal(runEmbed(undefined), '/frame/');
});

// ── Deep link: ?path=/app/... on the Nextcloud page reaches the SPA as ?ncPath= ──

function frameFor(search, lang) {
    const body = embedRoute.slice(embedRoute.indexOf('(function()'), embedRoute.lastIndexOf('})();') + 5);
    const script = body.replace(/\$\{config\.appId\}/g, 'bee_flow').replace(/\$\{framePath\}/g, '/frame/');
    const iframe = { dataset: {}, style: { cssText: '', height: '' }, getBoundingClientRect: () => ({ top: 50 }) };
    new Function('document', 'OC', 'window', 'setTimeout', 'ResizeObserver', script)(
        { getElementById: () => ({ innerHTML: '', appendChild() {} }), createElement: () => iframe, ...(lang === undefined ? {} : { documentElement: { lang } }) },
        { generateUrl: (p) => p },
        { innerHeight: 900, location: { search }, addEventListener() {} },
        () => {}, undefined,
    );
    return iframe;
}

function frameSrcFor(search, lang) {
    return frameFor(search, lang).src;
}

test('a Files selection stays on the iframe element, out of the web app request', () => {
    for (const ids of ['1', '12,34,567', Array(20).fill('9876543210123456789').join(',')]) {
        const frame = frameFor('?fileIds=' + encodeURIComponent(ids), 'nl-NL');
        assert.equal(frame.dataset.ncFileIds, ids);
        assert.equal(frame.referrerPolicy, 'no-referrer');
        assert.equal(frame.title, 'Bee Flow');
        assert.equal(frame.src, '/frame/#ncLang=nl');
    }
});

test('a Files selection must be one bounded list of positive decimal IDs and never accompany a deep link', () => {
    for (const ids of ['', '0', '01', '-1', '1,,3', '2%0A', 'path.txt', '1&fileIds=2', '1&path=/app/agents',
        '12345678901234567890', Array(21).fill('1').join(',')]) {
        assert.equal(frameFor('?fileIds=' + ids).dataset.ncFileIds, undefined, ids);
    }
});

test('a valid in-app path is handed to the frame as ncPath', () => {
    assert.equal(
        frameSrcFor('?path=' + encodeURIComponent('/app/projects/p_1')),
        '/frame/?ncPath=' + encodeURIComponent('/app/projects/p_1'),
    );
});

test('anything but a relative in-app path is dropped', () => {
    for (const bad of ['https://evil.example/app/x', '//evil.example', '/app/../admin', '/app//x', '/other', 'javascript:alert(1)']) {
        assert.equal(frameSrcFor('?path=' + encodeURIComponent(bad)), '/frame/', bad);
    }
    assert.equal(frameSrcFor(''), '/frame/');
});

// ── Language: the one this person set in Nextcloud starts the web app, and stays in the browser ──

test('the language of the Nextcloud page is handed to the frame after the #', () => {
    assert.equal(frameSrcFor('', 'nl'), '/frame/#ncLang=nl');
    assert.equal(frameSrcFor('', 'de-DE'), '/frame/#ncLang=de');
    assert.equal(frameSrcFor('', 'pt_BR'), '/frame/#ncLang=pt');
    assert.equal(
        frameSrcFor('?path=' + encodeURIComponent('/app/cowork'), 'nl'),
        '/frame/?ncPath=' + encodeURIComponent('/app/cowork') + '#ncLang=nl',
    );
});

test('a page without a usable language hands none on', () => {
    for (const none of [undefined, '', 'x', 'nl"><script>', '12']) {
        assert.equal(frameSrcFor('', none), '/frame/', String(none));
    }
});
