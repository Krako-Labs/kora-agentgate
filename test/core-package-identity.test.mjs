import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const guide = () => readFileSync(new URL('../docs/CORE_ONLY_INDEPENDENT_TESTER_CHECKLIST.md', import.meta.url), 'utf8');
const sourceFiles = [
  ['agentgate.mjs','agentgate.mjs'],
  ['LICENSE','LICENSE'],
  ['docs/CORE_ONLY_RELEASE_README.md','README.md'],
  ['examples/pass.json','examples/pass.json'],
  ['examples/fail.json','examples/fail.json'],
];
const run = (cmd,args,options={}) => {
  const r=spawnSync(cmd,args,{encoding:'utf8',timeout:45000,maxBuffer:2*1024*1024,...options});
  assert.ifError(r.error); assert.equal(r.signal,null);return r;
};

test('synthetic unpublished Core-only package identity rejects altered docs, examples and dependency injection',t => {
  const scratch=mkdtempSync(join(tmpdir(),'agentgate core identity é -'));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const stage=join(scratch,'stage'), src=join(scratch,'source');
  mkdirSync(stage);mkdirSync(src);
  const base=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  const manifest={name:base.name,version:base.version,private:false,type:'module',
    description:'SYNTHETIC UNPUBLISHED IDENTITY FIXTURE — NOT A RELEASE',
    bin:{agentgate:'./agentgate.mjs'},
    files:['agentgate.mjs','README.md','LICENSE','examples/pass.json','examples/fail.json'],
    engines:base.engines,license:base.license,repository:base.repository};
  writeFileSync(join(stage,'package.json'),JSON.stringify(manifest,null,2)+'\n');
  for(const [from,to] of sourceFiles){
    mkdirSync(dirname(join(stage,to)),{recursive:true});
    mkdirSync(dirname(join(src,from)),{recursive:true});
    copyFileSync(join(repo,from),join(stage,to));
    copyFileSync(join(repo,from),join(src,from));
  }
  chmodSync(join(stage,'agentgate.mjs'),0o755);
  const packed=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',scratch],{cwd:stage});
  assert.equal(packed.status,0,packed.stderr);
  const tarball=join(scratch,packed.stdout.trim().split('\n').at(-1));
  const root=join(scratch,'consumer');mkdirSync(root);
  writeFileSync(join(root,'package.json'),'{"name":"synthetic-identity-consumer","private":true}\n');
  const install=run('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-save','--prefix',root,tarball],{cwd:root});
  assert.equal(install.status,0,install.stderr);
  // Mimic a clean checkout (no user data is used). This is NOT a real published SHA.
  for(const [from] of [...sourceFiles,['package.json','package.json']]){
    const dest=join(root,'source',from);mkdirSync(dirname(dest),{recursive:true});copyFileSync(join(from==='package.json'?repo:src,from),dest);
  }
  const block=guide().match(/## Pin source and exact package[\s\S]*?\n```sh\n([\s\S]*?)\n```\n([\s\S]*?)\n```sh\n([\s\S]*?)\n```/);
  assert.ok(block,'Core-only guide pin section must have two shell blocks');
  const check=()=>run('/bin/sh',['-c','set -eu\n'+block[3]],{
    cwd:root, env:{...process.env,ROOT:root,ARTIFACT_PATH:tarball}
  });
  const expectedFiles='package/LICENSE\npackage/README.md\npackage/agentgate.mjs\npackage/examples/fail.json\npackage/examples/pass.json\npackage/package.json\n';
  // A correct unpublished fixture passes the PACKAGE identity gate only.
  const clean=check();assert.equal(clean.status,0,clean.stderr+'\n'+clean.stdout);
  assert.equal(readFileSync(join(root,'actual-files.txt'),'utf8'),expectedFiles);
  // The guide re-installs the tarball on each run. Modify the independent
  // source reference to simulate a shipped payload that differs from Git.
  const sourceFor={
    'README.md':'docs/CORE_ONLY_RELEASE_README.md',
    'LICENSE':'LICENSE',
    'examples/pass.json':'examples/pass.json',
    'examples/fail.json':'examples/fail.json',
  };
  for(const [entry,sourcePath] of Object.entries(sourceFor)){
    const target=join(root,'source',sourcePath);
    const original=readFileSync(target,'utf8');
    writeFileSync(target,original+'\nSYNTHETIC ALTERED SOURCE BYTES\n');
    const bad=check();
    assert.notEqual(bad.status,0,`${entry}: changed payload was accepted`);
    assert.match(bad.stderr,/source bytes mismatch|payload mismatch/i,
      `${entry}: failure must identify a source mismatch`);
    writeFileSync(target,original);
  }
  // A future public candidate must not accidentally ship the private-preview
  // README even if its manifest says private:false and every other file matches.
  copyFileSync(join(repo,'docs/CORE_ONLY_PREVIEW.md'),join(stage,'README.md'));
  const mixedDir=join(scratch,'mixed-readme');mkdirSync(mixedDir);
  const packedMixed=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',mixedDir],{cwd:stage});
  assert.equal(packedMixed.status,0,packedMixed.stderr);
  const mismatched=run('/bin/sh',['-c','set -eu\n'+block[3]],{
    cwd:root,env:{...process.env,ROOT:root,ARTIFACT_PATH:join(mixedDir,packedMixed.stdout.trim())}
  });
  assert.notEqual(mismatched.status,0,'private preview README was accepted as publishable documentation');
  assert.match(mismatched.stderr,/source bytes mismatch: README\.md/);
  copyFileSync(join(repo,'docs/CORE_ONLY_RELEASE_README.md'),join(stage,'README.md'));
  // Unpublished synthetic archive with an extra, unwanted manifest field.
  // The dependency object is empty so no actual package is downloaded.
  const newStage=JSON.parse(readFileSync(join(stage,'package.json'),'utf8'));
  newStage.dependencies={};
  writeFileSync(join(stage,'package.json'),JSON.stringify(newStage,null,2)+'\n');
  const alteredDir=join(scratch,'altered');mkdirSync(alteredDir);
  const packedBad=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',alteredDir],{cwd:stage});
  assert.equal(packedBad.status,0,packedBad.stderr);
  const alteredArtifact=join(alteredDir,packedBad.stdout.trim());
  const alteredRoot=join(scratch,'consumer-altered');mkdirSync(alteredRoot);
  writeFileSync(join(alteredRoot,'package.json'),'{"name":"synthetic-identity-consumer-2","private":true}\n');
  for(const [from] of [...sourceFiles,['package.json','package.json']]){
    const dest=join(alteredRoot,'source',from);mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(repo,from),dest);
  }
  const bad=run('/bin/sh',['-c','set -eu\n'+block[3]],{
    cwd:alteredRoot,env:{...process.env,ROOT:alteredRoot,ARTIFACT_PATH:alteredArtifact}
  });
  assert.notEqual(bad.status,0,'unreviewed manifest dependency field accepted');
  assert.match(bad.stderr,/dependency|manifest/i);
  const after=check();assert.equal(after.status,0,after.stderr);
});
