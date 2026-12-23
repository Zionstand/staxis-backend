const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/sh.exe' : '/bin/sh';

const modes = [
  { label: 'default (USE_PRISMA_MIGRATE unset)', env: {}, expectedCmd: 'db push' },
  {
    label: 'USE_PRISMA_MIGRATE=false',
    env: { USE_PRISMA_MIGRATE: 'false' },
    expectedCmd: 'db push',
  },
  {
    label: 'USE_PRISMA_MIGRATE=true',
    env: { USE_PRISMA_MIGRATE: 'true' },
    expectedCmd: 'migrate deploy',
  },
];

for (const mode of modes) {
  for (const exitCode of [0, 1]) {
    test(`[${mode.label}] startup ${exitCode ? 'stops on schema failure' : 'starts after safe schema synchronization'}`, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staxis-entrypoint-'));
      try {
        fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'bin'));
        fs.copyFileSync(path.join(__dirname, '../entrypoint.sh'), path.join(dir, 'entrypoint.sh'));
        fs.writeFileSync(path.join(dir, 'node_modules/.bin/prisma'), '#!/bin/sh\nprintf "%s\\n" "$*" >> calls\nexit "$TEST_SCHEMA_EXIT"\n', { mode: 0o755 });
        fs.writeFileSync(path.join(dir, 'bin/node'), '#!/bin/sh\nprintf "node %s\\n" "$*" >> calls\n', { mode: 0o755 });
        const env = { ...process.env, TEST_SCHEMA_EXIT: String(exitCode), ...mode.env };
        if (!('USE_PRISMA_MIGRATE' in mode.env)) {
          delete env.USE_PRISMA_MIGRATE;
        }
        const run = spawnSync(shell, ['-c', 'PATH="$PWD/bin:$PATH"; export PATH; exec sh ./entrypoint.sh'], {
          cwd: dir, env, encoding: 'utf8', timeout: 10000,
        });
        assert.ifError(run.error);
        assert.equal(run.status, exitCode, run.stderr);
        const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split(/\r?\n/);
        assert.equal(calls[0], mode.expectedCmd, `expected prisma ${mode.expectedCmd}`);
        assert.equal(calls[0].includes('--accept-data-loss'), false, 'schema synchronization must never accept data loss');
        assert.deepEqual(calls.slice(1), exitCode ? [] : ['node dist/src/main']);
      } finally {
        // mkdtemp supplied this exact child of the OS temporary directory.
        if (path.dirname(dir) !== os.tmpdir()) throw new Error('Unexpected fixture directory');
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}
