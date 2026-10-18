const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/sh.exe' : '/bin/sh';

for (const exitCode of [0, 1]) {
  test(`startup ${exitCode ? 'stops on schema failure' : 'starts after safe schema synchronization'}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staxis-entrypoint-'));
    try {
      fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'bin'));
      fs.copyFileSync(path.join(__dirname, '../entrypoint.sh'), path.join(dir, 'entrypoint.sh'));
      fs.writeFileSync(path.join(dir, 'node_modules/.bin/prisma'), '#!/bin/sh\nprintf "%s\\n" "$*" >> calls\nexit "$TEST_SCHEMA_EXIT"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(dir, 'bin/node'), '#!/bin/sh\nprintf "node %s\\n" "$*" >> calls\n', { mode: 0o755 });
      const run = spawnSync(shell, ['-c', 'PATH="$PWD/bin:$PATH"; export PATH; exec sh ./entrypoint.sh'], {
        cwd: dir, env: { ...process.env, TEST_SCHEMA_EXIT: String(exitCode) }, encoding: 'utf8', timeout: 10000,
      });
      assert.ifError(run.error);
      assert.equal(run.status, exitCode, run.stderr);
      const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split(/\r?\n/);
      assert.equal(calls[0], 'db push', 'schema synchronization must never accept data loss');
      assert.deepEqual(calls.slice(1), exitCode ? [] : ['node dist/src/main']);
    } finally {
      // mkdtemp supplied this exact child of the OS temporary directory.
      if (path.dirname(dir) !== os.tmpdir()) throw new Error('Unexpected fixture directory');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
