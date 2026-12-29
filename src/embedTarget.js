/**
 * Where the embedded app's SPA shell (index.html + assets) comes from, decided
 * per request so it follows a runtime switch of the Bee Flow server (#401).
 *
 * A switch to self-hosted (the /setup picker or the admin settings form) used
 * to change only the API target, so the shell kept coming from beeflow.nl:
 * the Cloud frontend build running against the customer's own server, and a
 * request to Bee Flow on every page load of a self-hosted install. Now:
 *
 *   1. BEEFLOW_EMBED_BASE_URL naming a host other than Cloud's frontend is the
 *      admin's lock (config.embedBaseUrlLocked) and always wins.
 *   2. While the connector talks to Bee Flow Cloud, the shell comes from
 *      Cloud's frontend.
 *   3. While it talks to a self-hosted server, the shell comes from that
 *      server's web app URL, saved next to the server URL in either picker.
 *      It is used only while that same server is the live one, so a failed
 *      switch can never pair one server's API with another's frontend.
 *   4. A self-hosted server without a web app URL gets the local shell
 *      (bundled or mounted). No request goes to beeflow.nl.
 *
 * Ahead of all four: while no server is chosen there is no shell host at all
 * (null), also with the lock of rule 1.
 */

'use strict';

const setupConfig = require('./setupConfig');

/** @returns {string | null} the shell host, or null for the local fallback */
function shellBaseUrl() {
    // Read per call, not at import: the live config object is the one the
    // pickers write to (and the one a test rebuilds).
    const config = require('./config');
    // No server chosen: no shell host either, whatever BEEFLOW_EMBED_BASE_URL
    // says. Nothing is fetched from a Bee Flow host before the choice.
    if (!config.apiBaseUrl) return null;
    if (config.embedBaseUrlLocked) return config.embedBaseUrl;
    if (config.apiBaseUrl === setupConfig.CLOUD_URL) return setupConfig.CLOUD_EMBED_URL;
    const stored = setupConfig.get();
    if (stored?.embedBaseUrl && stored.apiBaseUrl === config.apiBaseUrl) return stored.embedBaseUrl;
    return null;
}

// Only the explicitly built slim image can lack a local fallback. A first
// install may still start without a server so the admin can use the picker.
/** @param {string} apiBaseUrl */
function needsWebUrl(apiBaseUrl) {
    const config = require('./config');
    return config.slimImage && apiBaseUrl !== setupConfig.CLOUD_URL &&
        !config.embedBaseUrlLocked && !require('./shellFallback').hasLocalShell();
}

function checkShellAtBoot() {
    const config = require('./config');
    if (config.apiBaseUrl && needsWebUrl(config.apiBaseUrl) && !shellBaseUrl()) {
        throw new Error('The slim connector needs BEEFLOW_EMBED_BASE_URL, a saved web app URL for this server or a static build at /app/public. Use the standard image for API-only installations.');
    }
}

module.exports = { shellBaseUrl, needsWebUrl, checkShellAtBoot };
