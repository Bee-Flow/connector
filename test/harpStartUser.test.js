const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// scripts/harp-start.sh does its setup as root and then runs the connector as
// the unprivileged user. These tests run the real script with stub binaries
// on PATH (id, su-exec, chown, node) and look at what it finally executes.

const SCRIPT = path.join(__dirname, '..', 'scripts', 'harp-start.sh');

/** @param {{ uid?: string, env?: Record<string, string> }} [opts] */
function run({ uid = '0', env = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harp-start-'));
    const bin = path.join(dir, 'bin');
    const storage = path.join(dir, 'data');
    const trace = path.join(dir, 'trace');
    fs.mkdirSync(bin);
    /** @param {string} name @param {string} body */
    const stub = (name, body) => {
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    };
    stub('id', `echo ${uid}`);
    stub('node', 'exit 0');
    stub('chown', `echo "chown $*" >> "${trace}"`);
    stub('su-exec', `echo "su-exec $*" >> "${trace}"`);
    stub('app', `echo "app $*" >> "${trace}"`);
    stub('frpc', `echo "frpc $*" >> "${trace}"`);
    stub('chmod', `echo "chmod $*" >> "${trace}"`);
    stub('rm', `echo "rm $*" >> "${trace}"`);
    // The supervisor loop ends after one round: sleep stops the subshell that runs it.
    stub('sleep', 'kill "$PPID"');
    const result = spawnSync('bash', [SCRIPT, 'app', 'src/server.js'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, APP_PERSISTENT_STORAGE: storage, ...env },
        encoding: 'utf8',
    });
    const lines = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : [];
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: result.status, lines, storage };
}

test('as root: the storage goes to the node user and the app runs through su-exec', () => {
    const { status, lines, storage } = run();
    assert.equal(status, 0);
    assert.ok(lines.includes(`chown -R node:node ${storage}`), lines.join('\n'));
    assert.equal(lines.at(-1), 'su-exec node app src/server.js');
    assert.ok(!lines.some(l => l.startsWith('app ')), 'the app must not start as root');
});

test('BEEFLOW_RUN_AS=root keeps the app on root', () => {
    const { lines } = run({ env: { BEEFLOW_RUN_AS: 'root' } });
    assert.deepEqual(lines, ['app src/server.js']);
});

test('already unprivileged: the app starts directly', () => {
    const { lines } = run({ uid: '1000' });
    assert.deepEqual(lines, ['app src/server.js']);
});

test('under HaRP as root: frpc runs as the node user too, and its config is readable by that user only', () => {
    const { status, lines } = run({ env: { HP_SHARED_KEY: 'k', HP_FRP_ADDRESS: 'harp', HP_FRP_PORT: '8782', APP_PORT: '23000', APP_ID: 'bee_flow' } });
    assert.equal(status, 0);
    assert.ok(lines.includes('su-exec node frpc -c /tmp/frpc.toml'), lines.join('\n'));
    assert.ok(!lines.includes('frpc -c /tmp/frpc.toml'), 'frpc does not run as root');
    assert.ok(lines.includes('chmod 600 /tmp/frpc.toml'), lines.join('\n'));
    assert.ok(lines.includes('chown node:node /tmp/frpc.toml'), lines.join('\n'));
    assert.equal(lines.filter((l) => l === 'su-exec node app src/server.js').length, 1);
});

test('under HaRP with BEEFLOW_RUN_AS=root: frpc stays on root', () => {
    const { lines } = run({ env: { BEEFLOW_RUN_AS: 'root', HP_SHARED_KEY: 'k', HP_FRP_ADDRESS: 'harp', HP_FRP_PORT: '8782', APP_PORT: '23000', APP_ID: 'bee_flow' } });
    assert.ok(lines.includes('frpc -c /tmp/frpc.toml'), lines.join('\n'));
});

test('under HaRP as root: a restart removes the old frpc config before writing a new one', () => {
    // The first start hands /tmp/frpc.toml to the node user. On a restart root
    // may not reopen that file: /tmp is sticky and world-writable, and with
    // fs.protected_regular the kernel refuses root an O_CREAT open of a file
    // another user owns there ("Permission denied", a restart loop).
    const { status, lines } = run({ env: { HP_SHARED_KEY: 'k', HP_FRP_ADDRESS: 'harp', HP_FRP_PORT: '8782', APP_PORT: '23000', APP_ID: 'bee_flow' } });
    assert.equal(status, 0);
    const removed = lines.indexOf('rm -f /tmp/frpc.toml');
    assert.ok(removed >= 0, lines.join('\n'));
    assert.ok(removed < lines.indexOf('chmod 600 /tmp/frpc.toml'), lines.join('\n'));
});
