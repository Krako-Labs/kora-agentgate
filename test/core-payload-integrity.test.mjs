import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertCorePayloadIntegrity} from '../scripts/core-payload-integrity.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const entries = [
  ['agentgate.mjs','agentgate.mjs'], ['LICENSE','LICENSE'],
  ['README.md','docs/CORE_ONLY_PREVIEW.md'],
  ['examples/pass.json','examples/pass.json'], ['examples/fail.json','examples/fail.json'],
];

test('local package check rejects altered payload, unexpected manifest, non-executable CLI and symlinks', t => {
  const root=mkdtempSync(join(tmpdir(),'agentgate core integrity é -'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const installed=join(root,'installed');mkdirSync(installed);
  const source=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  const expectedManifest={name:source.name,version:source.version,private:true,type:'module',
    description:'Run declared checks and record evidence; local core-only preview',
    bin:{agentgate:'./agentgate.mjs'},
    files:['agentgate.mjs','README.md','LICENSE','examples/pass.json','examples/fail.json'],
    engines:source.engines,license:source.license,repository:source.repository};
  for(const [dest,from] of entries){
    mkdirSync(dirname(join(installed,dest)),{recursive:true});
    copyFileSync(join(repo,from),join(installed,dest));
  }
  chmodSync(join(installed,'agentgate.mjs'),0o755);
  writeFileSync(join(installed,'package.json'),JSON.stringify(expectedManifest,null,2)+'\n');
  const check=()=>assertCorePayloadIntegrity({sourceRoot:repo,installedRoot:installed,expectedManifest});
  assert.doesNotThrow(check);
  // The local preview and release README are never interchangeable.
  const releaseReadme = 'docs/CORE_ONLY_RELEASE_README.md';
  const installedReadme = join(installed, 'README.md');
  copyFileSync(join(repo, releaseReadme), installedReadme);
  assert.doesNotThrow(() => assertCorePayloadIntegrity({sourceRoot:repo,
    installedRoot:installed, expectedManifest, readmeSource:releaseReadme}));
  assert.throws(check, /installed payload differs from source: README.md/);
  assert.throws(() => assertCorePayloadIntegrity({sourceRoot:repo,
    installedRoot:installed, expectedManifest, readmeSource:'unknown-source'}),
    /Unsupported Core-only README source/);
  copyFileSync(join(repo, 'docs/CORE_ONLY_PREVIEW.md'), installedReadme);
  assert.doesNotThrow(check);

  for(const [dest,from] of entries){
    const target=join(installed,dest);
    const original=readFileSync(target);
    writeFileSync(target,Buffer.concat([original,Buffer.from('\nSYNTHETIC TAMPER\n')]));
    assert.throws(check,new RegExp('installed payload differs from source: '+dest.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
    copyFileSync(join(repo,from),target);
    if(dest==='agentgate.mjs')chmodSync(target,0o755);
    assert.doesNotThrow(check);
  }

  const manifest=join(installed,'package.json');
  writeFileSync(manifest,JSON.stringify({...expectedManifest, scripts:{prepare:'echo no'}},null,2));
  assert.throws(check,/manifest differs/);
  writeFileSync(manifest,JSON.stringify(expectedManifest,null,2)+'\n');
  chmodSync(join(installed,'agentgate.mjs'),0o644);
  assert.equal(Boolean(lstatSync(join(installed,'agentgate.mjs')).mode&0o111),false);
  assert.throws(check,/not executable/);
  chmodSync(join(installed,'agentgate.mjs'),0o755);

  const readme=join(installed,'README.md');rmSync(readme);
  symlinkSync(join(repo,'docs','CORE_ONLY_PREVIEW.md'),readme);
  assert.throws(check,/not a regular file: README.md/);
});
