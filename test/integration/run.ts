import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const extensionDevelopmentPath = resolve(__dirname, '../../..');
  const cache = resolve(extensionDevelopmentPath, '.vscode-test');
  await mkdir(cache, { recursive: true });
  const profile = await mkdtemp(resolve(cache, 'profile-'));
  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath: resolve(__dirname, 'suite.js'),
      version: process.env.VSCODE_TEST_VERSION ?? 'stable',
      vscodeExecutablePath: process.argv[2] ?? process.env.VSCODE_EXECUTABLE_PATH,
      launchArgs: [
        resolve(extensionDevelopmentPath, 'test/fixtures/workspace'),
        `--user-data-dir=${profile}`,
        `--extensions-dir=${resolve(profile, 'extensions')}`,
        '--disable-gpu',
        '--disable-extension=vscode.git',
        '--locale=en',
      ],
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
