const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

let consumer = createRequire(path.join(__dirname, '..', 'package.json'));
for (const name of [
  'jest',
  '@jest/core',
  '@jest/transform',
  'babel-plugin-istanbul',
  '@istanbuljs/load-nyc-config',
]) {
  consumer = createRequire(consumer.resolve(`${name}/package.json`));
}
const { loadNycConfig } = consumer('./index.js');

async function withConfig(files, check) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'staxis-nyc-'));
  try {
    writeFileSync(path.join(cwd, 'package.json'), '{"name":"nyc-fixture"}');
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(path.join(cwd, name), source);
    }
    await check(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('NYC configuration uses the maintained YAML v4 parser without sprintf-js', () => {
  const yamlConsumer = createRequire(consumer.resolve('js-yaml/package.json'));
  assert.match(yamlConsumer('./package.json').version, /^4\./);
  assert.throws(() => yamlConsumer.resolve('sprintf-js'), {
    code: 'MODULE_NOT_FOUND',
  });
});

test('NYC still loads YAML, aliases, extended configs and exclusion lists', async () => {
  await withConfig(
    {
      'base.yml': 'all: true\nexclude:\n  - "generated/**"\n',
      '.nycrc.yml':
        'extends: ./base.yml\nextension: &extensions\n  - .ts\nrequire: *extensions\ninclude: "src/**/*.ts"\nreporter:\n  - text\n  - lcov\n',
    },
    async (cwd) => {
      const config = await loadNycConfig({ cwd });
      assert.equal(config.all, true);
      assert.deepEqual(config.extension, ['.ts']);
      assert.deepEqual(config.require, ['.ts']);
      assert.deepEqual(config.include, ['src/**/*.ts']);
      assert.deepEqual(config.exclude, ['generated/**']);
      assert.deepEqual(config.reporter, ['text', 'lcov']);
    },
  );
});

test('NYC rejects obsolete executable JavaScript YAML tags', async () => {
  await withConfig(
    { '.nycrc.yml': 'include: !!js/regexp /src/\n' },
    async (cwd) => {
      await assert.rejects(loadNycConfig({ cwd }), /unknown tag/);
    },
  );
});
