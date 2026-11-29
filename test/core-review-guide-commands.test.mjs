import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const guide = readFileSync(new URL('../docs/CORE_ONLY_INDEPENDENT_TESTER_CHECKLIST.md', import.meta.url), 'utf8');
const section = (start,end) => {
  const a=guide.indexOf('## '+start), b=guide.indexOf('## '+end,a);
  assert.ok(a>=0 && b>a, 'missing guide section '+start);
  return [...guide.slice(a,b).matchAll(/\`\`\`sh\n([\s\S]*?)\n\`\`\`/g)].map(x=>x[1]);
};
const run=(exe,args,options={})=>{
  const r=spawnSync(exe,args,{encoding:'utf8',timeout:45000,maxBuffer:2*1024*1024,...options});
  assert.ifError(r.error);assert.equal(r.signal,null);return r;
};

test('literal review guide CLI commands work locally but cannot approve a private package',t=>{
  const root=mkdtempSync(join(tmpdir(),'agentgate core reviewer é space-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const stage=join(root,'stage');mkdirSync(stage);
  const sourceManifest=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  writeFileSync(join(stage,'package.json'),JSON.stringify({
    name:sourceManifest.name,version:sourceManifest.version,private:true,type:'module',
    description:'Disposable reviewer guide test',bin:{agentgate:'./agentgate.mjs'},
    files:['agentgate.mjs','README.md','LICENSE','examples/pass.json','examples/fail.json'],
    engines:sourceManifest.engines,license:sourceManifest.license
  },null,2)+'\n');
  for(const [from,to] of [['agentgate.mjs','agentgate.mjs'],['LICENSE','LICENSE'],
    ['docs/CORE_ONLY_RELEASE_README.md','README.md'],['examples/pass.json','examples/pass.json'],
    ['examples/fail.json','examples/fail.json']]){
    mkdirSync(dirname(join(stage,to)),{recursive:true});
    copyFileSync(join(repo,from),join(stage,to));
  }
  chmodSync(join(stage,'agentgate.mjs'),0o755);
  const pack=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',root],{cwd:stage});
  assert.equal(pack.status,0,pack.stderr);
  const artifact=join(root,pack.stdout.trim());
  assert.ok(existsSync(artifact));
  const hash=createHash('sha256').update(readFileSync(artifact)).digest('hex');
  const pin=section('Pin source and exact package','Exercise the installed CLI');
  assert.equal(pin.length,2);
  // Never let a future edit of the guide trigger a real git clone in this local-only test.
  assert.match(pin[0],/CANDIDATE_SHA=REPLACE_WITH_APPROVED_40_CHARACTER_COMMIT/);
  const preflightEnd=pin[0].indexOf('\nROOT=');
  assert.ok(preflightEnd>0,'missing preflight boundary before clone');
  const safePreflight=pin[0].slice(0,preflightEnd);
  assert.doesNotMatch(safePreflight,/\bgit\b/,'local checksum fixture must not invoke git');
  const unannounced=run('/bin/sh',['-c','set -eu\n'+safePreflight],{cwd:root});
  assert.notEqual(unannounced.status,0,'missing official release announcement was not rejected');
  // Exercise the literal checksum preflight only; synthetic SHA is not publication evidence.
  const preflightFor=(expected)=>safePreflight
    .replace('REPLACE_WITH_APPROVED_40_CHARACTER_COMMIT','a'.repeat(40))
    .replace('REPLACE_WITH_OFFICIALLY_PUBLISHED_64_CHARACTER_SHA256',expected)
    .replace('/absolute/path/to/approved-agentgate-core.tgz',artifact);
  const correct=run('/bin/sh',['-c',preflightFor(hash)],{cwd:root});
  assert.equal(correct.status,0,correct.stderr+'\n'+correct.stdout);
  const incorrect=run('/bin/sh',['-c',preflightFor('0'.repeat(64))],{cwd:root});
  assert.notEqual(incorrect.status,0,'mismatched artifact checksum passed preflight');


  mkdirSync(join(root,'source'));
  for(const from of ['agentgate.mjs','package.json','LICENSE','docs/CORE_ONLY_RELEASE_README.md','examples/pass.json','examples/fail.json']){
    const dest=join(root,'source',from);mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(repo,from),dest);
  }
  const env={...process.env,ROOT:root,ARTIFACT_PATH:artifact};
  const boundary=run('/bin/sh',['-c','set -eu\n'+pin[1]],{cwd:root,env});
  assert.notEqual(boundary.status,0,'private package passed published package gate');
  assert.match(boundary.stderr,/Core-only package manifest boundary mismatch/);
  assert.ok(existsSync(join(root,'node_modules','.bin','agentgate')));
  assert.equal(readFileSync(join(root,'actual-files.txt'),'utf8'),
    readFileSync(join(root,'expected-files.txt'),'utf8'));

  const exercise=section('Exercise the installed CLI','Review evidence and decide');
  assert.equal(exercise.length,3,'guide must contain CLI checks, real-project trial, and executable stale-audit write-failure trial');
  const cli=run('/bin/sh',['-c','set -eu\n'+exercise[0]],{cwd:root,env});
  assert.equal(cli.status,0,cli.stderr+'\n'+cli.stdout);
  assert.match(cli.stdout,/Installed CLI and fresh evidence outcomes: PASS/);
  assert.match(cli.stdout,/pass=0 fail=1 unknown=2 malformed=2 hook=0/);
  assert.equal(JSON.parse(readFileSync(join(root,'pass-report.json'),'utf8')).id,
    JSON.parse(readFileSync(join(root,'pass-audit.json'),'utf8')).id);
  const project=run('/bin/sh',['-c','set -eu\n'+exercise[1]],{cwd:root,env});
  assert.equal(project.status,0,project.stderr+'\n'+project.stdout);
  assert.match(project.stdout,/Real project pass\/fail\/Hook\/repair and fresh evidence: PASS/);

  const stale=run('/bin/sh',['-c','set -eu\n'+exercise[2]],{cwd:root,env});
  assert.equal(stale.status,0,stale.stderr+'\n'+stale.stdout);
  assert.match(stale.stdout,/Stale audit write failure and Stop Hook block: PASS/);

  const gate=guide.match(/node --input-type=commonjs - "\$ROOT\/core-review\.json" "\$CANDIDATE_SHA" "\$EXPECTED_TARBALL_SHA256" <<'NODE'\n([\s\S]*?)\nNODE/);
  assert.ok(gate,'missing literal report gate');
  const baseline='49b100d7e110753affc05ac3d5ea0fe608097566';
  const local={platform:process.platform,sourceCommit:baseline,sourceTreeClean:false,
    artifactSha256:hash,artifactAllowlistMatches:true,installedManifestPrivate:true,
    installedCoreBinOnly:true,installedAllPayloadBytesMatch:true,installedManifestBoundaryMatches:true,
    installedProtectedLauncherAbsent:true,
    independentExternalMacReviewer:false,reviewerMachineDistinctFromMaintainer:false,
    checks:[],releaseApproved:false};
  const reportPath=join(root,'core-review.json');writeFileSync(reportPath,JSON.stringify(local));
  const result=run(process.execPath,['--input-type=commonjs','-',reportPath,baseline,hash],
    {input:gate[1],cwd:root});
  assert.notEqual(result.status,0,'private local fixture must not be approved');
  assert.match(result.stderr,/Core-only independent acceptance evidence is incomplete or mismatched/);
});

test('literal public-shaped reviewer payload gate accepts exact Core-only release archive, not a publication claim',t=>{
  const root=mkdtempSync(join(tmpdir(),'agentgate release guide é space-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const stage=join(root,'stage');mkdirSync(stage);
  const sourceManifest=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  const manifest={
    name:sourceManifest.name,version:sourceManifest.version,private:false,type:'module',
    description:'Run declared checks and record evidence; synthetic release-shape dry run',
    bin:{agentgate:'./agentgate.mjs'},
    files:['agentgate.mjs','README.md','LICENSE','examples/pass.json','examples/fail.json'],
    engines:sourceManifest.engines,license:sourceManifest.license,repository:sourceManifest.repository,
  };
  writeFileSync(join(stage,'package.json'),JSON.stringify(manifest,null,2)+'\n');
  const source=join(root,'source');mkdirSync(source);
  for(const [from,to] of [['agentgate.mjs','agentgate.mjs'],['LICENSE','LICENSE'],
    ['docs/CORE_ONLY_RELEASE_README.md','README.md'],['examples/pass.json','examples/pass.json'],
    ['examples/fail.json','examples/fail.json']]){
    mkdirSync(dirname(join(stage,to)),{recursive:true});
    copyFileSync(join(repo,from),join(stage,to));
  }
  for(const from of ['agentgate.mjs','package.json','LICENSE','docs/CORE_ONLY_RELEASE_README.md','examples/pass.json','examples/fail.json']){
    const dest=join(source,from);mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(repo,from),dest);
  }
  chmodSync(join(stage,'agentgate.mjs'),0o755);
  const pack=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',root],{cwd:stage});
  assert.equal(pack.status,0,pack.stderr);
  const artifact=join(root,pack.stdout.trim());
  assert.ok(existsSync(artifact));
  const pin=section('Pin source and exact package','Exercise the installed CLI');
  assert.equal(pin.length,2);
  const env={...process.env,ROOT:root,ARTIFACT_PATH:artifact};
  const check=run('/bin/sh',['-c','set -eu\n'+pin[1]],{cwd:root,env});
  assert.equal(check.status,0,check.stderr+'\n'+check.stdout);
  assert.match(check.stdout,/entire installed payload and manifest boundary: PASS/);
  const installed=JSON.parse(readFileSync(join(root,'node_modules','kora-agentgate','package.json'),'utf8'));
  assert.equal(installed.private,false);
  assert.deepEqual(installed.bin,{agentgate:'./agentgate.mjs'});
  assert.equal(readFileSync(join(root,'node_modules','kora-agentgate','README.md'),'utf8'),
    readFileSync(join(repo,'docs/CORE_ONLY_RELEASE_README.md'),'utf8'));
  // The only proof here is local package-shape consistency, not immutable provenance.
  const reviewGate=guide.match(/node --input-type=commonjs - "\$ROOT\/core-review\.json" "\$CANDIDATE_SHA" "\$EXPECTED_TARBALL_SHA256" <<'NODE'\n([\s\S]*?)\nNODE/);
  assert.ok(reviewGate);
  const hash=createHash('sha256').update(readFileSync(artifact)).digest('hex');
  const local={platform:'darwin',sourceCommit:'49b100d7e110753affc05ac3d5ea0fe608097566',
    sourceTreeClean:false,artifactSha256:hash,artifactAllowlistMatches:true,
    installedManifestPrivate:false,installedCoreBinOnly:true,installedAllPayloadBytesMatch:true,
    installedManifestBoundaryMatches:true,installedProtectedLauncherAbsent:true,
    independentExternalMacReviewer:false,reviewerMachineDistinctFromMaintainer:false,
    checks:[],releaseApproved:false};
  const reportFile=join(root,'local-report.json');writeFileSync(reportFile,JSON.stringify(local));
  const denied=run(process.execPath,['--input-type=commonjs','-',reportFile,local.sourceCommit,hash],
    {input:reviewGate[1],cwd:root});
  assert.notEqual(denied.status,0,'local release-shaped package must not pass independent release gate');
});
