/**
 * Setup endpoints — let the NC admin pick "Bee Flow Cloud" vs a self-hosted
 * server through a small built-in HTML page. No build step, no SPA bundle —
 * just a plain page served from this file so the picker works even before
 * the main SPA can reach a backend.
 *
 * Routes:
 *   GET  /setup           → setup.html
 *   GET  /setup/status    → current target + reachability hints
 *   POST /setup           → choose the Bee Flow server (first choice or a switch) and connect to it
 *   POST /setup/test      → ping a candidate URL, return reachability summary
 *   GET  /setup/discover  → Bee Flow servers that answer at a fixed list of nearby addresses
 *
 * All routes are admin-gated through AppAPI (same as /init). They do NOT
 * mint any tokens — at most they update the connector's effective config.
 *
 * Every route here is additionally rate-limited and, where it changes state for
 * the whole organisation, re-checks Nextcloud admin membership rather than
 * trusting info.xml's access_level alone — Nextcloud's guidance is that an app
 * verifies authorisation itself even where the framework appears to have done
 * it (developer_manual/prologue/security.html).
 */

const express = require('express');
const path = require('path');
const fs = require('fs');

const crypto = require('crypto');
const config = require('./config');
const setupConfig = require('./setupConfig');
const bootstrap = require('./bootstrap'); // for re-bootstrap on URL change
const auth = require('./auth');
const rateLimit = require('./rateLimit');
const { assertAllowedUrl, parseAllowedUrl } = require('./remoteHost');
const { ncTlsMode, pinStore } = require('./ncTls'); // NC TLS posture for diagnostics, and its pins
const { shellBaseUrl, needsWebUrl } = require('./embedTarget');
const { hasLocalShell } = require('./shellFallback');
const ncProxy = require('./ncProxy');
const webhookListeners = require('./webhookListeners'); // push-trigger state for diagnostics
const automationEventsWebhook = require('./automationEventsWebhook');
const log = require('./log'); // callback-signature health for diagnostics
const { errMessage, errCode, asError } = require('./errors');
const { NOT_CHOSEN_CODE, NOT_CHOSEN_MESSAGE, envLock } = require('./serverChoice');
const { probe } = require('./serverProbe');
const { discover } = require('./serverDiscovery');
const l10n = require('./l10n');
const { SETUP_TEXTS, CONNECT_ERRORS, CATEGORY_TO_CONNECT_ERROR, SELF_HOSTING_DOCS_URL } = require('./setupTexts');

/**
 * What POST /diagnose answers: this connector's view next to the Bee Flow server's.
 * @typedef {object} DiagnoseResult
 * @property {{ apiBaseUrl: string | null, organizationId: string | null, ncInstanceId: string | null, hasTenantKey: boolean, tenantKeyFingerprint: string | null, liveNcInstanceId?: string }} local
 * @property {({ status: number, raw?: string, tenantKey?: { fingerprint?: string, exists?: boolean } } & Record<string, unknown>) | null} saas
 * @property {string | null} match
 * @property {string | null} error
 */

const router = express.Router();

/**
 * The JSON body of a setup request. Every field is optional text the admin typed (or nothing at
 * all, when the body did not parse), so a route reads one and checks it before use.
 * @param {import('express').Request} req
 * @returns {{ mode?: string, apiBaseUrl?: string, embedBaseUrl?: string | null, confirmWebApp?: { api: string, web: string }, publicNcUrl?: string, pairingCode?: string, code?: string, spki?: string }}
 */
function bodyOf(req) {
    return req.body || {};
}

const HTML_PATH = path.join(__dirname, 'setup.html');
const REQUEST_TIMEOUT_MS = 5_000;

/** @typedef {import('./setupTexts').ConnectErrorCode} ConnectErrorCode */

/**
 * The language of the administrator's Nextcloud account (auth.js reads it with
 * the user lookup); English when unknown.
 * @param {import('express').Request} req
 */
function languageOf(req) {
    return l10n.normaliseLanguage(req.beeflow?.user?.language);
}

/**
 * @param {import('express').Request} req
 * @param {ConnectErrorCode} code
 * @returns {{ code: ConnectErrorCode, error: string }}
 */
function connectError(req, code) {
    return { code, error: l10n.t(languageOf(req), CONNECT_ERRORS[code]) };
}

/**
 * A failed probe as the named failure the page shows.
 * @param {import('./serverProbe').ProbeResult} result
 * @returns {ConnectErrorCode}
 */
function probeFailure(result) {
    return result.reason === 'certificate' ? 'certificate_not_trusted' : 'server_unreachable';
}

/**
 * Guard for the routes that reconfigure or re-bind the whole organisation.
 *
 * info.xml already declares these ADMIN, and AppAPI enforces that — but this is
 * the check that survives an info.xml edit, a route pattern that stops matching
 * after a rename, or an AppAPI version whose enforcement differs. The uid and
 * its group membership both come from Nextcloud (auth.js → OCS), not from the
 * request body.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function requireNcAdmin(req, res, next) {
    const user = req.beeflow?.user;
    if (!user?.uid) {
        return res.status(401).json({
            ok: false, code: 'no_user',
            error: 'Could not identify your Nextcloud account. Refresh and try again.',
        });
    }
    if (!user.isNcAdmin) {
        log.warn(`[Setup] denied ${req.method} ${req.originalUrl} for non-admin uid=${log.ref(user.uid)}`);
        return res.status(403).json({
            ok: false, code: 'not_admin',
            error: 'Only a Nextcloud administrator can change the Bee Flow connection.',
        });
    }
    return next();
}

/**
 * Guard for the two certificate routes. A changed Nextcloud certificate that
 * the pin refuses (#403) breaks the user lookup requireNcAdmin depends on, so
 * auth.js lets these routes through without an admin claim in exactly that
 * case. They are ADMIN routes in info.xml: AppAPI checked the admin before it
 * forwarded the request, and the shared secret proves the request came
 * through AppAPI. Every other case is the usual check.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function requirePinRecovery(req, res, next) {
    if (req.beeflow?.ncTlsPinRecovery) {
        log.warn(`[Setup] ${req.method} ${req.originalUrl} for uid=${log.ref(req.beeflow.user.uid)} while Nextcloud's certificate is refused; relying on AppAPI's admin check`);
        return next();
    }
    return requireNcAdmin(req, res, next);
}

/**
 * Guard for the routes that act on the chosen Bee Flow server (re-bind, rotate,
 * verify, diagnose). While no server is chosen they have nothing to act on, and
 * a pending or error file left on disk is not acted on either: 409, before any
 * file is read and before any request is made. No normal page load makes these
 * calls in that state.
 * @param {import('express').Request} _req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function requireServerChosen(_req, res, next) {
    if (config.apiBaseUrl) return next();
    return res.status(409).json({ ok: false, code: NOT_CHOSEN_CODE, error: NOT_CHOSEN_MESSAGE });
}

/**
 * GET /setup/status while no server is chosen, asked by somebody who is not a
 * Nextcloud administrator: a plain 200 that says they cannot configure, and
 * nothing else. The first-run page shows its notice on that answer.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function firstRunStatusForNonAdmin(req, res, next) {
    const user = req.beeflow?.user;
    if (!config.apiBaseUrl && user?.uid && !user.isNcAdmin) return res.json({ canConfigure: false });
    return next();
}

/**
 * GET /setup/diagnostics asked by somebody who is not a Nextcloud
 * administrator: a plain 200 that says they cannot configure, and nothing
 * else. The embedded app asks this route for every user whose sign-in did not
 * succeed, so the route is open to signed-in users in info.xml and the
 * administrator check is made here; the diagnosis itself is for
 * administrators only.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function diagnosticsForNonAdmin(req, res, next) {
    const user = req.beeflow?.user;
    if (user?.uid && !user.isNcAdmin) return res.json({ canConfigure: false });
    return next();
}

// Budgets. Generous enough that a real admin clicking around never sees one,
// tight enough that the emailed 6-digit code cannot be walked and that the
// re-bootstrap actions cannot be used to hammer the Bee Flow server.
const limits = {
    // The one endpoint with a guessable secret behind it. The Bee Flow server
    // caps attempts too; this stops the connector being used to parallelise
    // them from a single Nextcloud account.
    verify: rateLimit.limit('setup-verify-code', {
        limit: 10, windowMs: 10 * 60_000,
        message: 'Too many verification attempts. Wait a few minutes and try again.',
    }),
    // Sending mail on demand — the abuse case is mailbox flooding.
    sendCode: rateLimit.limit('setup-send-code', {
        limit: 5, windowMs: 15 * 60_000,
        message: 'Too many code requests. Wait a few minutes before asking for another.',
    }),
    // Outbound probes of an admin-supplied URL.
    probe: rateLimit.limit('setup-probe', { limit: 20, windowMs: 60_000 }),
    // Anything that re-bootstraps against the Bee Flow server.
    rebind: rateLimit.limit('setup-rebind', { limit: 10, windowMs: 10 * 60_000 }),
};

/**
 * The instance id Nextcloud publishes at `baseUrl`, null when it publishes none.
 * @param {string} baseUrl
 * @returns {Promise<string | null>}
 */
async function instanceIdOf(baseUrl) {
    const res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/ocs/v2.php/cloud/capabilities?format=json`, {
        headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'follow', // a public NC URL behind a http→https redirect is normal
    });
    // Redirects are followed here (unlike the /api/health probe) because a
    // public Nextcloud URL legitimately sits behind one — so re-check where we
    // actually landed, or the allow-list only covers the first hop.
    try {
        parseAllowedUrl(res.url, { label: 'capabilities URL' });
    } catch (err) {
        throw new Error(`redirected somewhere this connector will not follow: ${errMessage(err)}`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = /** @type {{ ocs?: { data?: { capabilities?: { theming?: { instanceid?: string }, core?: { instanceid?: string } } } } } | null} */ (await res.json())?.ocs?.data;
    // Only the id Nextcloud itself publishes. bootstrap.js can synthesise a
    // host-derived fallback, which by construction differs between the internal
    // and public URL and would make every check a false mismatch.
    return data?.capabilities?.theming?.instanceid || data?.capabilities?.core?.instanceid || null;
}

/**
 * Does `candidateUrl` answer as THIS Nextcloud?
 *
 * The ExApp analogue of `OCP\Security\ITrustedDomainHelper::isTrustedUrl()`:
 * a PHP app asks the server whether a URL is one of its own trusted domains,
 * and an ExApp has to ask the instance directly. Nextcloud publishes a stable
 * per-instance id in its unauthenticated capabilities payload, so comparing
 * that against the one we already talk to answers the question exactly.
 *
 * @param {string} candidateUrl
 * @returns {Promise<{result: 'match'|'mismatch'|'unknown'|'unreachable', detail?: string}>}
 *          'unknown' when either side publishes no instance id — the check
 *          abstains rather than guessing, because the caller treats a mismatch
 *          as a hard rejection.
 */
async function pointsAtThisNextcloud(candidateUrl) {
    /** @type {string | null} */
    let mine;
    try {
        mine = await instanceIdOf(config.nextcloudUrl);
    } catch (err) {
        return { result: 'unknown', detail: `could not read this Nextcloud's instance id: ${errMessage(err)}` };
    }
    if (!mine) return { result: 'unknown', detail: 'this Nextcloud publishes no instance id' };

    /** @type {string | null} */
    let theirs;
    try {
        theirs = await instanceIdOf(candidateUrl);
    } catch (err) {
        return { result: 'unreachable', detail: errMessage(err) };
    }
    if (!theirs) return { result: 'unknown', detail: 'the candidate URL publishes no instance id' };
    return theirs === mine ? { result: 'match' } : { result: 'mismatch' };
}

router.get('/', (req, res) => {
    if (!fs.existsSync(HTML_PATH)) {
        return res.status(500).type('text/plain').send('setup.html missing — connector packaging error');
    }
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.basename(HTML_PATH), { root: __dirname });
});

router.get('/status', firstRunStatusForNonAdmin, requireNcAdmin, (req, res) => {
    const stored = setupConfig.get();
    const lang = languageOf(req);
    /** @param {Record<string, string>} texts */
    const localised = (texts) => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, l10n.t(lang, text)]));
    res.json({
        canConfigure: true,
        envOverridden: config.apiBaseUrlLocked,
        // The install-time value when it fixes the server; a value that fixes
        // nothing (blank, not a server address) is not reported as one.
        envApiBaseUrl: config.apiBaseUrlLocked ? (process.env.BEEFLOW_API_BASE_URL || null) : null,
        // null: no Bee Flow server is chosen yet.
        active: config.apiBaseUrl,
        // Is a Bee Flow server chosen, and where the choice came from
        // (serverChoice.js: env-lock, binding, legacy-binding, picker,
        // legacy-env-key, none).
        configured: !!config.apiBaseUrl,
        source: config.apiBaseUrl ? config.serverSource : 'none',
        // The install-time value is the literal Cloud address, which by itself
        // is not a choice. The page says so while no server is chosen.
        legacyCloudEnv: envLock(process.env.BEEFLOW_API_BASE_URL).legacyCloud,
        selfHostingDocsUrl: SELF_HOSTING_DOCS_URL,
        texts: { ...localised(SETUP_TEXTS), errors: localised(CONNECT_ERRORS) },
        chosen: stored,
        cloudUrl: setupConfig.CLOUD_URL,
        defaults: {
            cloud: setupConfig.CLOUD_URL,
            selfHostedHint: 'http://bee-flow-server:3001',
            selfHostedLan: 'http://server.example.lan:3001',
        },
        // Public NC URL used by the SaaS for callbacks. Surfacing the
        // resolved value plus origin lets the picker UI decide what to
        // show: the env-fixed value is read-only; otherwise the field is
        // editable and we display the last-saved picker entry.
        publicNcUrl: {
            // Fixed at install time only by a value the connector uses: one
            // that is not a URL is ignored (config.js) and the field is free.
            envOverridden: config.nextcloudPublicUrlLocked,
            envValue: config.nextcloudPublicUrlLocked ? process.env.BEEFLOW_NC_PUBLIC_URL || null : null,
            chosen: stored?.publicNcUrl || null,
            active: config.nextcloudPublicUrl || null,
            internalNcUrl: config.nextcloudUrl,
        },
        // Where the embedded app's shell comes from right now (null: the
        // optional local shell), see embedTarget.js.
        embed: {
            local: hasLocalShell(),
            lockedUrl: config.embedBaseUrlLocked ? config.embedBaseUrl : null,
            cloudUrl: setupConfig.CLOUD_EMBED_URL,
            envOverridden: config.embedBaseUrlLocked,
            chosen: stored?.embedBaseUrl || null,
            active: shellBaseUrl(),
        },
    });
});

// Diagnostics — bootstrap state + actionable remediation for the SPA's
// error overlay and `app_api:app:heartbeat` operators. For administrators
// only, checked here: the response includes the active server URL and the
// raw error message, both of which can leak internal-network shape. Anybody
// else gets the one-line answer of diagnosticsForNonAdmin.
//
// `state` is one of: server_not_chosen, ok (a tenant key is held),
// awaiting_email_verification, awaiting_admin_approval, failed, initialising.
router.get('/diagnostics', diagnosticsForNonAdmin, requireNcAdmin, (req, res) => {
    /** @type {ReturnType<typeof bootstrap.getPendingState>} */
    let pending = null;
    /** @type {ReturnType<typeof bootstrap.getLastErrorState>} */
    let lastError = null;
    try {
        pending = bootstrap.getPendingState?.() || null;
        lastError = bootstrap.getLastErrorState?.() || null;
    } catch (_) { /* tolerate */ }

    const hasTenantKey = !!config.tenantKey;
    let state = 'ok';
    if (!config.apiBaseUrl) state = NOT_CHOSEN_CODE;
    else if (!hasTenantKey && pending && pending.status === 'awaiting_email_verification') state = 'awaiting_email_verification';
    else if (!hasTenantKey && pending && pending.status === 'pending') state = 'awaiting_admin_approval';
    else if (!hasTenantKey && lastError && lastError.status === 'failed') state = 'failed';
    else if (!hasTenantKey) state = 'initialising';

    // Nextcloud TLS posture. When the connector had to relax verification for
    // the NC origin (self-signed / internal-CA cert), warn that on an AIO/HaRP
    // deployment the embedded app will not load until HaRP and Nextcloud's own
    // PHP also trust the certificate — the connector can only fix its own hop.
    const ncTls = {
        mode: ncTlsMode, // 'default' | 'insecure' | 'ca'
        warning: ncTlsMode === 'insecure'
            ? 'Nextcloud uses a self-signed or internal-CA certificate. The connector trusts it automatically, but on a Nextcloud AIO + HaRP deployment the embedded app will stay blank until HaRP and Nextcloud itself also trust this certificate. For local testing run the connector repo helper scripts/aio-trust-local-cert.sh; in production use a valid (publicly-trusted) certificate.'
            : null,
    };

    const named = lastError && state === 'failed' ? CATEGORY_TO_CONNECT_ERROR[lastError.category] : undefined;
    const rejected = bootstrap.getRejectedSwitch();
    const rejectedNamed = rejected ? CATEGORY_TO_CONNECT_ERROR[rejected.category] : undefined;

    res.json({
        state,
        hasTenantKey,
        apiBaseUrl: config.apiBaseUrl,
        organizationId: config.organizationId || null,
        organizationName: config.organizationName || null,
        // The failure as the setup page names it, in the administrator's
        // language; null when it has no name (lastError carries the detail).
        connectError: named ? connectError(req, named) : null,
        ncInstanceId: config.ncInstanceId || null,
        ncTls,
        // Push triggers: whether the webhook rows are registered, and the
        // deliveries Nextcloud made since this connector process started
        // (`since`). Kept in memory, so a restart begins again; `registered`
        // with no delivery after an event in Nextcloud points at Nextcloud's
        // background jobs or its log (`Webhook(<id>) call failed`). A delivery
        // counts when it arrives, whatever the connector then answers;
        // `forwarded` counts the events the Bee Flow server accepted, and
        // `lastForwardedAt` is when it last did.
        webhooks: { registered: webhookListeners.isRegistered(), ...automationEventsWebhook.deliveryStats() },
        // Callback-signature health. Repeated rejections mean the Bee Flow
        // server and this host disagree about the tenant key or the clock —
        // and under HaRP a run of them gets the SaaS's egress IP banned
        // (~10 4xx within 300s), which takes out file access and user sync
        // tenant-wide. Surfaced so an admin sees the cause, not just the
        // symptom.
        callbackSignatures: (() => {
            const s = ncProxy.sigFailureStats();
            return {
                ...s,
                warning: s.consecutive >= 5
                    ? 'The Bee Flow server\'s calls back into Nextcloud are being rejected. Check that this host\'s clock is in sync (NTP) and that the tenant key has not been rotated on only one side — under HaRP a sustained run of these also gets the Bee Flow server\'s IP temporarily banned.'
                    : null,
            };
        })(),
        // Non-sensitive details for the in-app verification screen. The pendingId
        // is deliberately NOT exposed — the browser only ever sends the code to
        // the connector-owned /setup/verify-email-code route, which uses the
        // connector's own stored pending state.
        verification: (pending && pending.status === 'awaiting_email_verification') ? {
            maskedEmail: pending.maskedEmail || null,
            expiresAt: pending.expiresAt || null,
            organizationName: pending.organizationName || null,
            emailSent: pending.emailSent !== false,
        } : null,
        pending: (pending && pending.status === 'pending') ? {
            pendingId: pending.pendingId,
            expiresAt: pending.expiresAt,
        } : null,
        lastError: lastError ? {
            category: lastError.category,
            phase: lastError.phase,
            error: lastError.error,
            remediation: bootstrap.remediationShown(lastError),
            lastAttemptAt: lastError.lastAttemptAt,
            nextRetryAt: lastError.nextRetryAt,
        } : null,
        // A switch to another server that did not happen: that server and why.
        // lastError above is always about apiBaseUrl, the server in use.
        // `connectError` is that failure as the setup page names it.
        rejectedSwitch: rejected
            ? { ...rejected, connectError: rejectedNamed ? connectError(req, rejectedNamed) : null }
            : null,
    });
});

router.post('/test', requireNcAdmin, limits.probe, express.json(), async (req, res) => {
    const url = String(bodyOf(req).apiBaseUrl || '').trim();
    if (!url) return res.status(400).json({ error: 'apiBaseUrl required' });
    const result = await probe(url);
    res.json(result);
});

// Is a Bee Flow server running next to this Nextcloud? A suggestion for the
// setup page while no server is chosen: a fixed list of nearby addresses is
// asked for /api/health, nothing is chosen or saved (serverDiscovery.js).
router.get('/discover', requireNcAdmin, limits.probe, async (_req, res) => {
    res.json({ found: await discover() });
});

// Admin-supplied public NC URL — used by the SaaS to call back into NC
// for ownership verification + runtime callbacks. Only needed when NC
// is behind NAT and BEEFLOW_NC_PUBLIC_URL wasn't set at deploy time.
// Empty body clears the override and falls back to NEXTCLOUD_URL.
router.post('/public-nc-url', requireNcAdmin, limits.rebind, express.json(), async (req, res) => {
    // An install-time value fixes the address: it is not changed from here.
    if (config.nextcloudPublicUrlLocked) {
        return res.status(409).json({
            ok: false, code: 'env_locked',
            error: 'The public Nextcloud URL is fixed at install time (BEEFLOW_NC_PUBLIC_URL) and cannot be changed here.',
        });
    }
    const url = String(bodyOf(req).publicNcUrl || '').trim();
    if (url) {
        try {
            await assertAllowedUrl(url, { label: 'Public Nextcloud URL' });
        } catch (err) {
            return res.status(400).json({ error: errMessage(err), code: errCode(err) });
        }
        // Trusted-domain check — the ExApp analogue of ITrustedDomainHelper.
        // This URL is handed to the Bee Flow server as the address to call back
        // on, so a typo here does not fail closed: it points another party's
        // Bee Flow callbacks, carrying this organisation's identity, at a host
        // the admin does not control. Confirm it really is this Nextcloud.
        const verdict = await pointsAtThisNextcloud(url);
        if (verdict.result === 'mismatch') {
            return res.status(400).json({
                code: 'not_this_nextcloud',
                error: 'That URL answers as a different Nextcloud instance. '
                    + 'Enter the public address of THIS Nextcloud.',
            });
        }
        if (verdict.result === 'unreachable') {
            // Expected for a NAT/tunnel setup that is not up yet — this field
            // exists for exactly that case, so warn rather than refuse.
            log.warn(`[Setup] public NC URL ${url} is not reachable from the connector `
                + `(${verdict.detail}) — saving it unverified.`);
        }
    }
    let saved;
    try {
        saved = setupConfig.savePublicNcUrl(url || null);
    } catch (err) {
        return res.status(400).json({ error: errMessage(err) });
    }
    config.nextcloudPublicUrl = saved.publicNcUrl || null;

    // The webhook rows carry this URL: move them to it now (in place, the old
    // rows would otherwise keep firing), whether or not the re-bootstrap below
    // succeeds. A successful re-bootstrap refreshes them again with its key.
    require('./webhookListeners').ensureWebhookListeners().catch((/** @type {unknown} */ err) => {
        log.warn(`[Setup] webhook rows not moved to the new public URL: ${errMessage(err)}`);
    });

    // Drop the cached tenant key + retry bootstrap with the new public URL
    // so the admin sees a clear success/new error within ~5s instead of
    // restarting the container manually. While no server is chosen the URL is
    // only saved: it is used when an administrator chooses one.
    if (config.apiBaseUrl && typeof bootstrap.invalidateAndRebootstrap === 'function') {
        bootstrap.invalidateAndRebootstrap().catch(err => {
            log.warn('[Setup] public NC URL re-bootstrap failed (non-fatal):', errMessage(err));
        });
    }

    res.json({ saved: { publicNcUrl: saved.publicNcUrl || null } });
});

// Pairing codes look like XXXX-XXXX.
const PAIRING_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

// Choose the Bee Flow server: the first choice of an install that has none, or
// a switch to another one.
//
// A first choice is the moment this Nextcloud introduces itself to a Bee Flow
// server, so the address is probed first (a bare GET of /api/health) and
// nothing is saved or sent when no server answers there. Once the probe
// passes the choice is saved and stays, also when connecting then fails: the
// install is on that server without a key, the failure is shown with its
// remedy (a pairing code, a public Nextcloud URL), and the administrator
// finishes from there.
//
// A switch away from a working server keeps its safety net: when the new
// server does not bind, key, server and saved choice go back to the old one.
router.post('/', requireNcAdmin, limits.rebind, express.json(), async (req, res) => {
    // An install-time value fixes the server: it is not changed from here.
    if (config.apiBaseUrlLocked) {
        return res.status(409).json({
            ok: false, code: 'env_locked',
            error: 'The Bee Flow server is fixed at install time (BEEFLOW_API_BASE_URL) and cannot be changed here.',
        });
    }
    let { mode, apiBaseUrl, embedBaseUrl } = bodyOf(req);
    if (mode === 'cloud') { apiBaseUrl = setupConfig.CLOUD_URL; embedBaseUrl = null; }
    // The web app URL of a self-hosted server (optional): where the embedded
    // app's shell is loaded from while that server is the live one (#401).
    const webUrl = typeof embedBaseUrl === 'string' ? embedBaseUrl.trim() : '';

    // Optional: bind to an existing organisation in the same step.
    const pairingCode = String(bodyOf(req).pairingCode || '').toUpperCase().trim();
    if (pairingCode && !PAIRING_CODE_RE.test(pairingCode)) {
        return res.status(400).json({
            ok: false, code: 'invalid_pairing_code',
            error: 'Pairing codes look like XXXX-XXXX (8 letters or digits, one dash).',
        });
    }
    if (!mode || !setupConfig.VALID_MODES.includes(mode)) {
        return res.status(400).json({ ok: false, code: 'invalid_mode', error: 'Choose Bee Flow Cloud or a self-hosted server.' });
    }

    // DNS-level check before we persist and start signing requests to it.
    // setupConfig.save() re-runs the synchronous half of this; here we can also
    // resolve the name, which is what catches a hostname pointing at metadata.
    if (mode !== 'cloud') {
        try {
            await assertAllowedUrl(apiBaseUrl, { label: 'Bee Flow server URL' });
            if (webUrl) await assertAllowedUrl(webUrl, { label: 'Web app URL' });
        } catch (err) {
            return res.status(400).json({ error: errMessage(err), code: errCode(err) });
        }
    }

    // Older clients may omit the field. Only a deliberate empty string
    // switches a connected installation back to the local shell.
    const stored = setupConfig.get();
    const sameServer = !!(config.apiBaseUrl && apiBaseUrl && setupConfig.sameAddress(config.apiBaseUrl, apiBaseUrl));
    const selectedWebUrl = sameServer && stored?.apiBaseUrl === config.apiBaseUrl && typeof embedBaseUrl !== 'string'
        ? stored?.embedBaseUrl : webUrl;
    // Confirmation belongs to these two exact inputs only. An old checkbox
    // or a request for a different server cannot authorise this pairing.
    const confirmation = bodyOf(req).confirmWebApp;
    if (apiBaseUrl && setupConfig.reusesWebApp(apiBaseUrl, selectedWebUrl)
        && (confirmation?.api !== apiBaseUrl || confirmation?.web !== selectedWebUrl)) {
        return res.status(409).json({
            ok: false, code: 'web_app_confirmation_required',
            error: 'Confirm the web app and server addresses together on the connector setup page.',
        });
    }
    if (!selectedWebUrl && needsWebUrl(String(apiBaseUrl))) {
        return res.status(400).json({
            ok: false, code: 'missing_web_url',
            error: 'Enter the web app URL or mount the static web app at /app/public in the slim connector.',
        });
    }

    const firstChoice = !config.apiBaseUrl;
    /** @type {import('./serverProbe').ProbeResult | null} */
    let probeRes = null;
    if (firstChoice) {
        probeRes = await probe(String(apiBaseUrl).trim().replace(/\/+$/, ''));
        if (!probeRes.ok) {
            log.info(`[Setup] first choice not saved: no Bee Flow server answered at ${probeRes.url} (${probeRes.error})`);
            return res.status(502).json({ ok: false, ...connectError(req, probeFailure(probeRes)), detail: probeRes.error, probe: probeRes });
        }
    }

    // Editing the shell of a connected server must not replace its key,
    // organisation or pending work. A pairing code explicitly requests a bind.
    const pending = bootstrap.getPendingState()?.status;
    const keepBinding = sameServer && !pairingCode &&
        (!!config.tenantKey || pending === 'awaiting_email_verification' || pending === 'pending');
    const previousChoice = setupConfig.get();
    let saved;
    try {
        saved = setupConfig.save({
            mode, apiBaseUrl: keepBinding ? config.apiBaseUrl : apiBaseUrl, embedBaseUrl: selectedWebUrl || null,
            manualForm: require('./declarativeSettings').lastReadForm(),
        });
    } catch (err) {
        return res.status(400).json({ error: errMessage(err) });
    }
    const startedAt = new Date().toISOString();

    if (keepBinding) {
        return res.json({ saved, probe: null, probeError: null, firstChoice, startedAt, restartRequired: false });
    }

    // Switch the live process (the API proxy reads config.apiBaseUrl per
    // request) and bootstrap against the chosen server in the background, so
    // the admin can keep clicking; the page follows the outcome through
    // GET /setup/diagnostics. A failed switch puts everything back, the saved
    // choice included, so the next restart does not move to a server the
    // connector has no key for. A first choice has nothing to go back to and
    // stays (bootstrap.invalidateAndRebootstrap), and so does its saved choice.
    bootstrap.invalidateAndRebootstrap({ apiBaseUrl: saved.apiBaseUrl, ...(pairingCode ? { pairingCode } : {}) }).catch(err => {
        if (config.apiBaseUrl === saved.apiBaseUrl) {
            log.warn(`[Setup] ${saved.apiBaseUrl} is chosen; connecting to it failed: ${errMessage(err)}`);
            return;
        }
        log.warn(`[Setup] switch to ${saved.apiBaseUrl} failed, staying on ${config.apiBaseUrl}: ${errMessage(err)}`);
        try { setupConfig.restoreApiChoice(previousChoice); } catch (e) {
            log.warn(`[Setup] could not restore the saved server choice: ${errMessage(e)}`);
        }
    });

    if (!probeRes) probeRes = await probe(saved.apiBaseUrl).catch(() => null);
    res.json({
        saved,
        probe: probeRes,
        // What the page shows right away when the server of a switch does not answer.
        probeError: probeRes && !probeRes.ok ? connectError(req, probeFailure(probeRes)) : null,
        firstChoice,
        // Outcomes recorded from this moment on belong to this choice.
        startedAt,
        restartRequired: false,
    });
});

// First 16 hex chars of sha256(tenant key): enough for an admin to tell two
// keys apart, never the key itself.
function tenantKeyFingerprint() {
    if (!config.tenantKey) return null;
    return crypto.createHash('sha256').update(String(config.tenantKey)).digest('hex').slice(0, 16);
}

// A failed re-bootstrap, answered to the NC admin who pressed the button.
/**
 * @param {import('express').Response} res
 * @param {unknown} caught
 * @param {string} action
 * @param {string} uid
 * @param {string} remediation
 */
function rebindFailed(res, caught, action, uid, remediation) {
    const err = asError(caught);
    log.warn(`[Setup] ${action} FAILED for uid=${log.ref(uid)}: ${err.message}`);
    // The message is a diagnostic for that admin (bootstrap.js writes them
    // for a person); setup.html shows it as is.
    res.status(502).json({
        ok: false,
        // eslint-disable-next-line no-restricted-syntax
        error: err.message,
        remediation: err.remediation || remediation,
    });
}

// The Nextcloud certificate pins of the self-signed TLS mode (#403): what is
// pinned per host and which changed certificate is waiting for an admin.
router.get('/nc-certificate', requirePinRecovery, (_req, res) => {
    if (ncTlsMode !== 'insecure') return res.json({ mode: ncTlsMode, pins: {}, pending: {} });
    res.json({ mode: ncTlsMode, ...pinStore().snapshot() });
});

// Accept a renewed Nextcloud certificate. The body names the new key (as the
// page and the connector log show it), so a confirmation can only ever accept
// the certificate the admin looked at.
router.post('/accept-nc-certificate', requirePinRecovery, limits.rebind, express.json(), (req, res) => {
    const { spki: raw } = bodyOf(req);
    const spki = typeof raw === 'string' ? raw.trim() : '';
    if (!/^sha256\/[A-Za-z0-9+/]{43}=$/.test(spki)) {
        return res.status(400).json({ ok: false, error: 'Name the certificate key to accept (sha256/…).' });
    }
    if (ncTlsMode !== 'insecure') {
        return res.status(409).json({ ok: false, error: 'Nextcloud\'s certificate is not pinned: it verifies normally.' });
    }
    const hosts = pinStore().accept(spki);
    if (!hosts.length) {
        return res.status(404).json({ ok: false, error: 'No changed Nextcloud certificate with that key is waiting.' });
    }
    log.info(`[Setup] Nextcloud certificate ${spki} accepted for ${hosts.join(', ')} by uid=${log.ref(req.beeflow?.user?.uid || 'unknown')}`);
    res.json({ ok: true, accepted: hosts, spki });
});

// Rotate the per-install tenant key: the Bee Flow server issues a new key
// and the old one stops working, for when the current key is suspected
// leaked. The org binding survives. Synchronous, so the "Rotate tenant key"
// button on the /setup page shows the outcome in one click. It used to
// re-bootstrap, which always got the SAME key back, and reported it as new.
router.post('/rotate-tenant-key', requireNcAdmin, requireServerChosen, limits.rebind, express.json(), async (req, res) => {
    const uid = req.beeflow?.user?.uid || 'unknown';
    log.info(`[Setup] tenant-key rotation requested by uid=${log.ref(uid)}`);
    try {
        const { previousFingerprint, fingerprint } = await bootstrap.rotateTenantKey();
        log.info(`[Setup] tenant-key rotated by uid=${log.ref(uid)} — org ${config.organizationId}`);
        res.json({
            ok: true,
            organizationId: config.organizationId,
            previousTenantKeyFingerprint: previousFingerprint,
            tenantKeyFingerprint: fingerprint,
        });
    } catch (err) {
        rebindFailed(res, err, `tenant-key rotation`, uid, 'The current key is unchanged. Check the connector logs for the Bee Flow server response, then retry.');
    }
});

// Clear the connector's cached organisation binding and re-bootstrap from
// scratch. Unlike "rotate" (which keeps the same org and just mints a new key),
// this is the recovery action when the cached org is stale — e.g. the Bee Flow
// organisation was deleted/recreated on the server side and the connector is
// still holding a tenant key for an org that no longer exists (every SaaS call
// then 401s). invalidateAndRebootstrap() deletes tenant-key.json +
// pending-bootstrap.json, clears the in-memory binding, and re-bootstraps: if
// the org still exists it re-binds to it, otherwise it provisions a fresh one.
// Rollback to the previous key happens automatically if the re-bootstrap fails.
router.post('/clear-cache', requireNcAdmin, requireServerChosen, limits.rebind, express.json(), async (req, res) => {
    const uid = req.beeflow?.user?.uid || 'unknown';
    log.info(`[Setup] organisation cache clear requested by uid=${log.ref(uid)}`);
    try {
        await bootstrap.invalidateAndRebootstrap();
        log.info(`[Setup] organisation cache cleared by uid=${log.ref(uid)} — org ${config.organizationId}`);
        res.json({
            ok: true,
            // The server wants the emailed code before it binds: the embedded
            // app now shows the code screen.
            verificationPending: !config.tenantKey,
            organizationId: config.organizationId,
            organizationName: config.organizationName,
            tenantKeyFingerprint: tenantKeyFingerprint(),
        });
    } catch (err) {
        rebindFailed(res, err, `organisation cache clear`, uid, 'Check the connector logs for the Bee Flow server response, then retry.');
    }
});

// Bind this Nextcloud install to an existing Bee Flow organisation by
// redeeming a one-shot pairing code minted in the Bee Flow admin UI, from the
// setup page: no install-time value and no restart needed.
router.post('/apply-pairing-code', requireNcAdmin, requireServerChosen, limits.verify, express.json(), async (req, res) => {
    const uid = req.beeflow?.user?.uid || 'unknown';
    const raw = String(bodyOf(req).pairingCode || '').toUpperCase().trim();
    if (!PAIRING_CODE_RE.test(raw)) {
        return res.status(400).json({
            ok: false,
            error: 'Invalid pairing code format',
            remediation: 'Pairing codes look like XXXX-XXXX (8 letters/digits, one dash).',
        });
    }
    log.info(`[Setup] pairing code applied by uid=${log.ref(uid)} (${raw.slice(0, 4)}***)`);
    try {
        await bootstrap.invalidateAndRebootstrap({ pairingCode: raw });
        log.info(`[Setup] pairing code redeemed by uid=${log.ref(uid)} — org ${config.organizationId}`);
        res.json({
            ok: true,
            organizationId: config.organizationId,
            tenantKeyFingerprint: tenantKeyFingerprint(),
        });
    } catch (err) {
        rebindFailed(res, err, `pairing code redemption`, uid, 'The pairing code may be expired or already redeemed. Generate a new one in your Bee Flow admin panel and try again.');
    }
});

// Confirm the emailed verification code, entered by the admin in the embedded
// Bee Flow view. Connector-owned (works before a tenant key exists) and reached
// only through NC's AppAPI proxy, so the caller is an authenticated NC user.
//
// Three things gate it, not one: the caller must be a Nextcloud admin (the code
// is only ever sent to an admin mailbox, so nothing legitimate is lost, and it
// stops any user on the instance from walking the code space), the connector
// rate-limits attempts, and the Bee Flow server attempt-caps the code itself.
// Nextcloud's manual asks for exactly this shape — a limiter in front of an
// operation with a guessable secret, answering 429 when the budget is spent.
router.post('/verify-email-code', requireNcAdmin, requireServerChosen, limits.verify, express.json(), async (req, res) => {
    const code = String(bodyOf(req).code || '').trim();
    if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ ok: false, code: 'invalid_code', error: 'Enter the 6-digit code from the email.' });
    }
    const uid = req.beeflow?.user?.uid || 'unknown';
    try {
        const result = await bootstrap.submitVerificationCode(code);
        log.info(`[Setup] email verification confirmed by uid=${log.ref(uid)} — org ${result.organizationId}`);
        return res.json({ ok: true, organizationId: result.organizationId, organizationName: result.organizationName });
    } catch (caught) {
        const err = asError(caught);
        const status = err.code === 'no_pending' ? 409
            : err.status === 410 ? 410
            : err.status === 429 ? 429
            : err.status === 404 ? 404
            : (err.status && err.status >= 500) || err.code === 'saas_unreachable' || err.code === 'saas_cert_untrusted' ? 502
            : 400;
        return res.status(status).json({
            ok: false,
            code: err.code || 'verify_failed',
            error: err.message,
            ...(typeof err.attemptsLeft === 'number' ? { attemptsLeft: err.attemptsLeft } : {}),
        });
    }
});

// Send (or re-send) the verification code to the admin actually doing the setup
// — the current NC user in the embedded view. Re-points the pending binding at
// them so the code reaches the right person and they become the org admin on
// success. NC-authenticated via AppAPI; gated to NC admins with an email.
router.post('/request-verification-code', requireServerChosen, limits.sendCode, express.json(), async (req, res) => {
    const current = req.beeflow?.user;
    if (!current?.uid) {
        return res.status(401).json({ ok: false, code: 'no_user', error: 'Could not identify your Nextcloud account. Refresh and try again.' });
    }
    if (!current.email) {
        return res.status(400).json({ ok: false, code: 'no_email', error: 'Your Nextcloud account has no email address. Add one in Nextcloud (Settings → Users) to finish setup.' });
    }
    const admin = await bootstrap.isNcAdmin(current.uid);
    if (!admin) {
        return res.status(403).json({ ok: false, code: 'not_admin', error: 'Only a Nextcloud admin can finish connecting Bee Flow.' });
    }
    try {
        const result = await bootstrap.requestVerificationCode({ uid: current.uid, email: current.email, displayName: current.displayName });
        return res.json({ ok: true, maskedEmail: result.maskedEmail, expiresAt: result.expiresAt, emailSent: result.emailSent });
    } catch (caught) {
        const err = asError(caught);
        const status = err.code === 'no_pending' ? 409
            : err.code === 'email_not_in_org' || err.status === 403 ? 403
            : err.status === 410 ? 410
            : err.status === 429 ? 429
            : err.code === 'saas_unreachable' || err.code === 'saas_cert_untrusted' || (err.status && err.status >= 500) ? 502
            : 400;
        return res.status(status).json({ ok: false, code: err.code || 'request_failed', error: err.message });
    }
});

// Re-send the verification code to the same admin mailbox. Admin-gated and
// rate-limited: without both, any user on the instance could make the Bee Flow
// server mail the admin on demand.
router.post('/resend-email-code', requireNcAdmin, requireServerChosen, limits.sendCode, express.json(), async (req, res) => {
    try {
        const result = await bootstrap.resendVerificationCode();
        return res.json({ ok: true, maskedEmail: result.maskedEmail, expiresAt: result.expiresAt, emailSent: result.emailSent });
    } catch (caught) {
        const err = asError(caught);
        const status = err.code === 'no_pending' ? 409
            : err.status === 410 ? 410
            : err.status === 429 ? 429
            : 502;
        return res.status(status).json({ ok: false, code: err.code || 'resend_failed', error: err.message });
    }
});

// One-shot diagnostic: ask the SaaS what it has stored for *this* NC
// instance and cross-check with our local cached tenant key. Use this when
// /api/* returns "no matching tenant key" so we can pinpoint whether the
// SaaS has no key, has an unrelated key, or has the right key but the
// signature verification is failing for some other reason (clock skew,
// encryption key rotation on the server pod, …).
router.post('/diagnose', requireNcAdmin, requireServerChosen, limits.probe, express.json(), async (_req, res) => {
    /** @type {DiagnoseResult} */
    const out = {
        local: {
            apiBaseUrl: config.apiBaseUrl,
            organizationId: config.organizationId || null,
            ncInstanceId: config.ncInstanceId || null,
            hasTenantKey: !!config.tenantKey,
            tenantKeyFingerprint: config.tenantKey
                ? crypto.createHash('sha256').update(config.tenantKey).digest('hex').slice(0, 16)
                : null,
        },
        saas: null,
        match: null,
        error: null,
    };

    let caps;
    try {
        caps = await bootstrap.fetchCapabilities();
    } catch (e) {
        out.error = `Could not read NC capabilities: ${errMessage(e)}`;
        return res.status(200).json(out);
    }
    out.local.liveNcInstanceId = caps.instanceId;

    // Sign a throw-away JWT with the local tenant key so the SaaS can tell
    // us whether verification actually succeeds against the key it has on
    // file. This is the smoking-gun check.
    let testToken = null;
    if (config.tenantKey) {
        try {
            testToken = auth.mintSaasJwt({
                uid: 'diag-probe',
                email: 'diag-probe@example.invalid',
                displayName: 'diag-probe',
                isNcAdmin: false,
            });
        } catch (_) { /* tolerate — diag still useful without a token */ }
    }

    const ncBase = config.nextcloudPublicUrl || config.nextcloudUrl;
    const target = `${config.apiBaseUrl}/auth/connector/diagnose`;
    let saasRes;
    try {
        saasRes = await fetch(target, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Beeflow-Source': 'nextcloud-connector',
                'X-Beeflow-NC-Instance-Id': caps.instanceId,
                'X-Beeflow-NC-Base-Url': ncBase,
            },
            body: JSON.stringify(testToken ? { testToken } : {}),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (e) {
        out.error = `SaaS diagnose unreachable: ${errMessage(e)}`;
        return res.status(200).json(out);
    }
    const text = await saasRes.text();
    /** @type {Record<string, unknown>} */
    let body;
    try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 500) }; }
    out.saas = { status: saasRes.status, ...body };

    // Compare fingerprints when both sides have one.
    if (out.local.tenantKeyFingerprint && out.saas?.tenantKey?.fingerprint) {
        out.match = out.local.tenantKeyFingerprint === out.saas.tenantKey.fingerprint
            ? 'fingerprints_match'
            : 'fingerprint_mismatch — local and SaaS hold different keys for this org';
    } else if (!out.local.tenantKeyFingerprint) {
        out.match = 'local has no cached tenant key — bootstrap has not completed';
    } else if (!out.saas?.tenantKey?.exists) {
        out.match = 'SaaS has no tenant key for this org — bootstrap never reached persist step';
    }

    return res.json(out);
});

module.exports = router;
