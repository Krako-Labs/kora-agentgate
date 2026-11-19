#!/usr/bin/env node
// Reproducible local core-only package trial. Intentionally private and disposable.
// Does not publish, tag, commit, or provide external reviewer validation.
import {strict as assert} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertCorePayloadIntegrity} from './core-payload-integrity.mjs';

const repo=resolve(fileURLToPath(new URL('..',import.meta.url)));
const releaseShapeDryRun=process.argv.length===3 && process.argv[2]==='--release-shape-dry-run';
if(!(process.argv.length===2 || releaseShapeDryRun)){
  console.error('Unsupported core package mode (only --release-shape-dry-run is accepted)');
  process.exit(2);
}
const readmeSource=releaseShapeDryRun ? 'docs/CORE_ONLY_RELEASE_README.md' : 'docs/CORE_ONLY_PREVIEW.md';
const scratch=mkdtempSync(join(tmpdir(),'agentgate core é local-'));
const stage=join(scratch,'core-stage');
const consumer=join(scratch,'first-user');
const passes=[];
const run=(exe,args,{cwd=consumer,timeout=30000}={})=>{
  const r=spawnSync(exe,args,{cwd,timeout,encoding:'utf8',maxBuffer:2*1024*1024});
  assert.ifError(r.error);
  assert.equal(r.signal,null,`${exe} signaled ${r.signal}`);
  return r;
};
const pass=(name,truth)=>{assert.ok(truth,name);passes.push(name);};
try{
  mkdirSync(stage);mkdirSync(consumer);
  const source=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
  assert.equal(source.bin?.agentgate,'./agentgate.mjs');
  // No caller-supplied executable file lists or package scripts. This is an
  // explicit allowlist rather than a post-hoc deletion of security-preview code.
  const core={
    name:source.name,version:source.version,private:!releaseShapeDryRun,type:'module',
    description:releaseShapeDryRun
      ? 'Run declared checks and record evidence; synthetic release-shape dry run'
      : 'Run declared checks and record evidence; local core-only preview',
    bin:{agentgate:'./agentgate.mjs'},
    files:['agentgate.mjs','README.md','LICENSE','examples/pass.json','examples/fail.json'],
    engines:source.engines,license:source.license,repository:source.repository,
  };
  writeFileSync(join(stage,'package.json'),JSON.stringify(core,null,2)+'\n');
  const copy=(from,to)=>{
    const dest=join(stage,to);mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(repo,from),dest);
  };
  copy('agentgate.mjs','agentgate.mjs');
  chmodSync(join(stage,'agentgate.mjs'),0o755);
  copy('LICENSE','LICENSE');
  copy(readmeSource,'README.md');
  copy('examples/pass.json','examples/pass.json');
  copy('examples/fail.json','examples/fail.json');
  const packed=run('npm',['pack','--offline','--ignore-scripts','--silent','--pack-destination',scratch],{cwd:stage});
  assert.equal(packed.status,0,packed.stderr);
  const tarball=join(scratch,packed.stdout.trim().split('\n').at(-1));
  assert.ok(existsSync(tarball));
  const list=run('tar',['-tzf',tarball],{cwd:stage});
  assert.equal(list.status,0,list.stderr);
  const files=list.stdout.trim().split('\n').sort();
  const expected=['package/LICENSE','package/README.md','package/agentgate.mjs','package/examples/fail.json','package/examples/pass.json','package/package.json'].sort();
  pass('tarball-exact-allowlist',JSON.stringify(files)===JSON.stringify(expected));
  const installed=run('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-save','--prefix',consumer,tarball],{cwd:stage,timeout:45000});
  assert.equal(installed.status,0,installed.stderr);
  const root=join(consumer,'node_modules',source.name);
  const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  pass('core-bin-only-and-matched-privacy',manifest.private===!releaseShapeDryRun && Object.keys(manifest.bin).length===1 && manifest.bin.agentgate==='./agentgate.mjs');
  pass('protected-launcher-absent',!existsSync(join(root,'protected-runner.mjs')) && !existsSync(join(consumer,'node_modules','.bin','agentgate-protected')));
  assertCorePayloadIntegrity({sourceRoot:repo, installedRoot:root, expectedManifest:core, readmeSource});
  pass('installed-all-source-bytes-manifest-and-mode-match',true);
  const cli=join(consumer,'node_modules','.bin','agentgate');
  const help=run(cli,['--help']);
  pass('installed-help',help.status===0 && help.stdout.includes('Usage: agentgate verify'));
  const execute=(label,contract,expected,exit,hook=false)=>{
    const audit=join(consumer,label+'.json');
    const args=['verify','--contract',contract,'--evidence',audit];
    if(hook)args.push('--claude-hook');
    const r=run(cli,args);
    assert.equal(r.status,exit,`${label}: ${r.stderr} ${r.stdout}`);
    const result=JSON.parse(r.stdout);
    const persisted=JSON.parse(readFileSync(audit,'utf8'));
    if(hook)pass(label,result.decision==='block' && persisted.status===expected && persisted.id);
    else pass(label,result.status===expected && result.id===persisted.id && persisted.status===expected && result.evidenceWriteSucceeded===true);
  };
  execute('pass',join(root,'examples/pass.json'),'VERIFIED',0);
  execute('fail',join(root,'examples/fail.json'),'FAILED',1);
  execute('missing-contract',join(consumer,'missing.json'),'UNKNOWN',2);
  const malformed=join(consumer,'malformed.json');
  writeFileSync(malformed,'{"checks":[null]}\n');
  execute('malformed-contract',malformed,'UNKNOWN',2);
  execute('stop-hook-block',join(root,'examples/fail.json'),'FAILED',0,true);
  // A first user declares a real project test, breaks the implementation,
  // observes fresh FAILED evidence and Hook blocking, then repairs the code.
  // Keep this separate from the examples shipped inside the package.
  const app=join(consumer,'calculator.cjs');
  const appTest=join(consumer,'calculator.test.cjs');
  const contract=join(consumer,'.agentgate.json');
  const audit=join(consumer,'evidence','latest.json');
  const good='module.exports.sum=(a,b)=>a+b;\n';
  const repaired='module.exports.sum=(a,b)=>Number(a)+Number(b);\n';
  writeFileSync(join(consumer,'package.json'),JSON.stringify({
    name:'agentgate-first-user-fixture',private:true,scripts:{test:'node calculator.test.cjs'}
  },null,2)+'\n');
  writeFileSync(appTest,`const assert=require('node:assert/strict');
const {sum}=require('./calculator.cjs');
assert.equal(sum(2,3),5);assert.equal(sum(-1,1),0);console.log('project checks passed');\n`);
  writeFileSync(contract,JSON.stringify({checks:[{
    name:'project-tests',argv:['npm','test'],timeoutMs:20000
  }]},null,2)+'\n');
  const verifyProject=(hook=false)=>{
    const args=['verify','--contract','.agentgate.json','--evidence',audit];
    if(hook)args.push('--claude-hook');
    const result=run(cli,args);
    return {result,output:JSON.parse(result.stdout),stored:JSON.parse(readFileSync(audit,'utf8'))};
  };
  writeFileSync(app,good);
  const independentPass=run('npm',['test']);
  const first=verifyProject();
  writeFileSync(app,'module.exports.sum=(a,b)=>a-b;\n');
  const independentFail=run('npm',['test']);
  const broken=verifyProject();
  const blocked=verifyProject(true);
  writeFileSync(app,repaired);
  const independentRepair=run('npm',['test']);
  const fixed=verifyProject();
  pass('first-user-real-project-tests',independentPass.status===0 &&
    independentFail.status!==0 && independentRepair.status===0);
  pass('first-user-pass-fail-repair',first.result.status===0 && first.output.status==='VERIFIED' &&
    broken.result.status===1 && broken.output.status==='FAILED' &&
    fixed.result.status===0 && fixed.output.status==='VERIFIED' &&
    new Set([first.output.id,broken.output.id,blocked.stored.id,fixed.output.id]).size===4 &&
    [first,broken,fixed].every(x=>x.output.id===x.stored.id &&
      x.output.evidenceWriteSucceeded===true && x.stored.status===x.output.status &&
      x.stored.checks?.[0]?.name==='project-tests') &&
    first.stored.checks[0].exitCode===0 && broken.stored.checks[0].exitCode===1 &&
    fixed.stored.checks[0].exitCode===0 &&
    JSON.stringify(fixed.stored.checks[0].argv)===JSON.stringify(['npm','test']));
  pass('first-user-stop-hook-fails-closed',blocked.result.status===0 &&
    blocked.output.decision==='block' &&
    /project-tests \(exit 1\)/.test(blocked.output.reason??'') &&
    blocked.stored.status==='FAILED' && blocked.stored.id!==broken.stored.id &&
    fixed.stored.id!==blocked.stored.id);
  const report={result:'PASS',evidenceClass:'synthetic-local-core-only',platform:process.platform,checks:passes,
    passed:passes.length,failed:0,packageSha256:createHash('sha256').update(readFileSync(tarball)).digest('hex'),
    private:!releaseShapeDryRun,releaseShapeDryRun,readmeSource,coreOnly:true,
    sourceTreeIsImmutable:false,externalMacOSValidation:false,sufficientForRelease:false};
  console.log(JSON.stringify(report,null,2));
}catch(error){
  console.error(`CORE-ONLY TEST FAILED: ${error.message}`);
  process.exitCode=1;
}finally{rmSync(scratch,{recursive:true,force:true});}
