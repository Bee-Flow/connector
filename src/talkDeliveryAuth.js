'use strict';

// The manifest limits the browser proxy to administrators for /hooks/talk.
// Even those requests carry a user id. Only AppAPI's internal Talk forward
// should arrive here with a service identity.
//
// An image-only upgrade can advance AppAPI's version without replacing the
// old proxy rules. AppAPI calls /init after installing the routes. Remember
// that call for this installation and build across ordinary restarts. Never
// set this flag from server.js's boot-time registration or from a bot secret.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');
const { HDR, decodeAuthHeader, secretMatches } = require('./auth');
const { writeFileAtomic } = require('./atomicWrite');
const config = require('./config');
const log = require('./log');

const initFile = path.join(config.persistentStorage, 'talk-route-init');
const binding = crypto.createHmac('sha256', config.appSecret)
    .update(JSON.stringify(['talk-route-init', config.appId, version])).digest('hex');
let initialized = false;
let warned = false;
try {
    initialized = fs.readFileSync(initFile, 'utf8') === binding;
} catch { /* Missing or unreadable: wait for AppAPI installation or update. */ }

/** @param {import('express').Request} req */
function isCurrentServiceCall(req) {
    const auth = decodeAuthHeader(req.headers[HDR.auth]);
    return auth?.userId === '' && secretMatches(auth.secret)
        && req.headers[HDR.appId] === config.appId
        && req.headers[HDR.appVersion] === version;
}

/** Called only by the authenticated POST /init handler.
 * @param {import('express').Request} req
 */
async function recordTalkInit(req) {
    if (!isCurrentServiceCall(req)) return;
    initialized = true;
    try {
        await fs.promises.mkdir(config.persistentStorage, { recursive: true });
        await writeFileAtomic(initFile, binding);
    } catch {
        log.warn('[TalkBot] Cannot save AppAPI initialization. Talk will require a new AppAPI update after restart. Check the connector data volume.');
    }
}

/** @param {import('express').Request} req */
function verifyInboundAppApi(req) {
    if (!isCurrentServiceCall(req)) return false;
    if (!initialized && !warned) {
        warned = true;
        log.warn('[TalkBot] Talk delivery is disabled until AppAPI initializes this connector version. Update the app with its matching manifest and keep the data volume.');
    }
    return initialized;
}

module.exports = { recordTalkInit, verifyInboundAppApi };
