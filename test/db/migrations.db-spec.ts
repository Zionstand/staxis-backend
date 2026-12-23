import { execFileSync } from 'node:child_process';

it('builds exactly the schema in schema.prisma from the migrations', () => {
  // Exit code 2 (which throws here) means schema.prisma was changed without a
  // matching migration.
  expect(() =>
    execFileSync(
      'pnpm',
      [
        'exec',
        'prisma',
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      { stdio: 'pipe', env: process.env },
    ),
  ).not.toThrow();
}, 60_000);
