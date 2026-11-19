// Local Core-only package boundary check. This checks source/package agreement,
// not authorship, published immutability, or external macOS acceptance.
import {strict as assert} from 'node:assert';
import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const payload = [
  ['agentgate.mjs', 'agentgate.mjs'],
  ['LICENSE', 'LICENSE'],
  ['README.md', 'docs/CORE_ONLY_PREVIEW.md'],
  ['examples/pass.json', 'examples/pass.json'],
  ['examples/fail.json', 'examples/fail.json'],
];

export function assertCorePayloadIntegrity({sourceRoot, installedRoot, expectedManifest,
  readmeSource = 'docs/CORE_ONLY_PREVIEW.md'}) {
  assert.ok(['docs/CORE_ONLY_PREVIEW.md', 'docs/CORE_ONLY_RELEASE_README.md'].includes(readmeSource),
    'Unsupported Core-only README source');
  // The tarball's exact file allowlist is checked separately before install.
  // Compare every installed payload to its independent source, not to a
  // second copy taken from the same installed package.
  for (const [installed, source] of payload) {
    const expectedSource = installed === 'README.md' ? readmeSource : source;
    const file = join(installedRoot, installed);
    assert.ok(lstatSync(file).isFile(), `Core-only payload is not a regular file: ${installed}`);
    assert.ok(readFileSync(file).equals(readFileSync(join(sourceRoot, expectedSource))),
      `Core-only installed payload differs from source: ${installed}`);
  }
  assert.ok(lstatSync(join(installedRoot, 'agentgate.mjs')).mode & 0o111,
    'Core-only installed entrypoint is not executable');
  const manifestPath = join(installedRoot, 'package.json');
  assert.ok(lstatSync(manifestPath).isFile(), 'Core-only manifest is not a regular file');
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')), expectedManifest,
    'Core-only installed manifest differs from the reviewed local preview');
}
