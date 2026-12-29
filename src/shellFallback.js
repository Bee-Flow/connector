'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { withNonceRoom } = require('./htmlPadding');

const publicDir = path.join(__dirname, '..', 'public');

/** A bundled or mounted build must have a readable, non-empty entry point. */
function hasLocalShell(directory = publicDir) {
    const index = path.join(directory, 'index.html');
    try {
        fs.accessSync(index, fs.constants.R_OK);
        const file = fs.statSync(index);
        return file.isFile() && file.size > 0;
    } catch {
        return false;
    }
}

/** Standard image bundle or administrator-mounted embed build.
 * @param {string} directory
 */
function shellFallback(directory) {
    const router = express.Router();
    const index = path.join(directory, 'index.html');
    router.get(['/', '/index.html'], (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        fs.readFile(index, 'utf8', (error, html) => {
            if (!error && html) {
                res.type('html').send(req.path === '/index.html' ? withNonceRoom(html) : html);
                return;
            }
            // No remote scripts, cookies, user data or reflected query strings.
            res.status(503).set('Retry-After', '15').type('html').send(
                '<!doctype html><html lang="en"><meta charset="utf-8"><title>Bee Flow</title>' +
                '<meta name="viewport" content="width=device-width, initial-scale=1">' +
                '<main><h1>Bee Flow could not open</h1><p>Try again in a moment. If the problem continues, ' +
                'ask your administrator to check the Bee Flow web app URL.</p>' +
                '<a href="">Try again</a></main></html>'
            );
        });
    });
    // A missing script must never receive index.html.
    router.use(express.static(directory, { index: false, redirect: false, dotfiles: 'deny' }));
    router.use((_req, res) => { res.set('Cache-Control', 'no-store').status(404).end(); });
    return router;
}

module.exports = { shellFallback, hasLocalShell, publicDir };
