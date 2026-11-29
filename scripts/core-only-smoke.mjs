#!/usr/bin/env node
// Reproducible local core-only package trial. Intentionally private and disposable.
// Does not publish, tag, commit, or provide external reviewer validation.
import {strict as assert} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertCorePayloadIntegrity} from './core-payload-integrity.mjs';
import {inspectSource} from './source-provenance.mjs';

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
const run=(exe,args,{cwd=consumer,timeout=30000,killSignal='SIGTERM'}={})=>{
  const r=spawnSync(exe,args,{cwd,timeout,killSignal,encoding:'utf8',maxBuffer:2*1024*1024});
  assert.ifError(r.error);
  assert.equal(r.signal,null,`${exe} signaled ${r.signal}`);
  return r;
};
const pass=(name,truth)=>{assert.ok(truth,name);passes.push(name);};
try{
  // Report the pre-pack local source observation; it is not an immutable
  // published identity or an atomic snapshot of the working tree.
  const provenance=inspectSource(repo);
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
  // Run the literal installation command from the packed release README.
  // Check both the successful checksum path and fail-closed checksum paths in
  // fresh disposable projects. This does not simulate an approved publication.
  if(releaseShapeDryRun){
    const readArchivedReadme=run('tar',['-xOzf',tarball,'package/README.md'],{cwd:stage});
    assert.equal(readArchivedReadme.status,0,readArchivedReadme.stderr);
    const bundledReadme=readArchivedReadme.stdout;
    const installSection=bundledReadme.split('## Install the approved package')[1]?.split('## Verify your project')[0];
    const template=installSection?.match(/```sh\n([\s\S]*?)\n```/)?.[1];
    assert.ok(template,'Release README must have a copyable shell install command');
    const sha=createHash('sha256').update(readFileSync(tarball)).digest('hex');
    const shellInstall=(expectedSha)=>template
      .replace('/absolute/path/to/approved-agentgate-core.tgz',tarball)
      .replace('REPLACE_WITH_OFFICIALLY_PUBLISHED_64_CHARACTER_SHA256',expectedSha);
    const tryInstall=(label,expectedSha)=>{
      const dest=join(scratch,`install-readme-${label}`);
      mkdirSync(dest);
      writeFileSync(join(dest,'package.json'),JSON.stringify({name:`readme-${label}`,version:'1.0.0',private:true})+'\n');
      const result=spawnSync('/bin/sh',['-c',shellInstall(expectedSha)],{
        cwd:dest,timeout:45000,encoding:'utf8',maxBuffer:2*1024*1024,
        env:{...process.env,npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false'},
      });
      assert.ifError(result.error);
      assert.equal(result.signal,null,`README install ${label} signaled ${result.signal}`);
      return {result,installedCli:existsSync(join(dest,'node_modules','.bin','agentgate'))};
    };
    const wrong=tryInstall('wrong-sha','0'.repeat(64));
    pass('readme-install-wrong-checksum-blocks',wrong.result.status!==0 && !wrong.installedCli &&
      /installation blocked/i.test(wrong.result.stderr));
    const missing=tryInstall('unfilled-sha','REPLACE_WITH_OFFICIALLY_PUBLISHED_64_CHARACTER_SHA256');
    pass('readme-install-unfilled-checksum-blocks',missing.result.status!==0 &&
      !missing.installedCli && /installation blocked/i.test(missing.result.stderr));
    const approved=tryInstall('correct-sha',sha);
    pass('readme-install-valid-checksum-in-spaced-unicode-location',approved.result.status===0 &&
      approved.installedCli && /Usage: agentgate verify/.test(approved.result.stdout));
  }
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
  // Repeat the source-level FIFO regression against the installed package on
  // the supported POSIX CI matrix. Seed an earlier success to catch stale
  // evidence, then exercise both the aliased CLI input and direct Hook input.
  const fifo=join(consumer,'contract.fifo');
  const fifoAlias=join(consumer,'fifo-alias.json');
  const fifoAudit=join(consumer,'fifo-audit.json');
  const seed=run(cli,['verify','--contract',join(root,'examples/pass.json'),'--evidence',fifoAudit]);
  assert.equal(seed.status,0,seed.stderr);
  const before=JSON.parse(readFileSync(fifoAudit,'utf8'));
  assert.equal(before.status,'VERIFIED');
  assert.equal(before.id,JSON.parse(seed.stdout).id);
  const made=run('mkfifo',[fifo],{timeout:5000});
  assert.equal(made.status,0,made.stderr);
  symlinkSync(fifo,fifoAlias);
  const fifoArgs=path=>['verify','--contract',path,'--evidence',fifoAudit];
  // No writer is opened. Bound even a regressed executable; SIGKILL applies
  // only to this disposable CLI process if it fails to return.
  const fifoDeadline={timeout:5000,killSignal:'SIGKILL'};
  const rejectedFifo=run(cli,fifoArgs(fifoAlias),fifoDeadline);
  assert.equal(rejectedFifo.status,2,rejectedFifo.stderr);
  const currentFifo=JSON.parse(rejectedFifo.stdout);
  const savedFifo=JSON.parse(readFileSync(fifoAudit,'utf8'));
  pass('installed-fifo-alias-replaces-stale-success',currentFifo.status==='UNKNOWN' &&
    currentFifo.evidenceWriteSucceeded===true && /regular file/.test(currentFifo.reason??'') &&
    !!currentFifo.id && currentFifo.id!==before.id && savedFifo.id===currentFifo.id &&
    savedFifo.status==='UNKNOWN' && Array.isArray(savedFifo.checks) && savedFifo.checks.length===0);
  const fifoHook=run(cli,[...fifoArgs(fifo),'--claude-hook'],fifoDeadline);
  assert.equal(fifoHook.status,0,fifoHook.stderr);
  const fifoDecision=JSON.parse(fifoHook.stdout);
  const savedHook=JSON.parse(readFileSync(fifoAudit,'utf8'));
  pass('installed-fifo-stop-hook-blocks-with-fresh-audit',fifoDecision.decision==='block' &&
    /contract unavailable/.test(fifoDecision.reason??'') && savedHook.status==='UNKNOWN' &&
    !!savedHook.id && savedHook.id!==before.id && savedHook.id!==savedFifo.id &&
    Array.isArray(savedHook.checks) && savedHook.checks.length===0);
  // Exercise stale-success protection in the installed CORE-ONLY archive,
  // not just in the combined developer package or source-level tests.
  const staleDir=join(consumer,'readonly-evidence');
  mkdirSync(staleDir);
  const staleEvidence=join(staleDir,'latest.json');
  const firstAudit=run(cli,['verify','--contract',join(root,'examples/pass.json'),'--evidence',staleEvidence]);
  assert.equal(firstAudit.status,0,firstAudit.stderr);
  const oldBytes=readFileSync(staleEvidence,'utf8');
  const oldId=JSON.parse(oldBytes).id;
  chmodSync(staleDir,0o555);
  try{
    const rejected=run(cli,['verify','--contract',join(root,'examples/pass.json'),'--evidence',staleEvidence]);
    assert.equal(rejected.status,2,'Installed Core-only CLI must fail closed when evidence cannot update');
    const report=JSON.parse(rejected.stdout);
    pass('stale-verified-evidence-never-accepted',report.status==='UNKNOWN' &&
      report.evidenceWriteSucceeded===false && report.id!==oldId &&
      /stale|previous evidence/i.test(report.evidenceError??'') &&
      readFileSync(staleEvidence,'utf8')===oldBytes);
    const hook=run(cli,['verify','--contract',join(root,'examples/pass.json'),
      '--evidence',staleEvidence,'--claude-hook']);
    const decision=JSON.parse(hook.stdout);
    pass('stale-evidence-stop-hook-blocks',hook.status===0 &&
      decision.decision==='block' && /stale|previous evidence/i.test(decision.reason??'') &&
      readFileSync(staleEvidence,'utf8')===oldBytes);
  }finally{chmodSync(staleDir,0o755);}
  // A first user declares a real project test, breaks the implementation,
  // observes fresh FAILED evidence and Hook blocking, then repairs the code.
  // Keep this separate from the examples shipped inside the package.
  const app=join(consumer,'calculator.cjs');
  const appTest=join(consumer,'calculator.test.cjs');
  const contract=join(consumer,'.agentgate.json');
  const audit=join(consumer,'evidence','latest.json');
  // The public-shaped installed README must provide a usable Claude settings
  // example. Exercise its literal command from a path with spaces and Unicode.
  let documentedHook;
  if(releaseShapeDryRun){
    const installedReadme=readFileSync(join(root,'README.md'),'utf8');
    const section=installedReadme.split('## Use a Claude Code Stop hook')[1]?.split('## Read the result')[0];
    const snippet=section?.match(/```json\n([\s\S]*?)\n```/)?.[1];
    assert.ok(snippet,'Core-only release README has no copyable JSON Stop hook settings');
    const settings=JSON.parse(snippet);
    const command=settings?.hooks?.Stop?.[0]?.hooks?.[0]?.command;
    assert.equal(typeof command,'string','README Stop hook must declare a command');
    assert.match(command,/--claude-hook/);
    assert.match(command,/\"\/ABSOLUTE\/PATH\/TO\/PROJECT/);
    documentedHook=command.replaceAll('/ABSOLUTE/PATH/TO/PROJECT',consumer);
    settings.hooks.Stop[0].hooks[0].command=documentedHook;
    mkdirSync(join(consumer,'.claude'));
    writeFileSync(join(consumer,'.claude','settings.json'),JSON.stringify(settings,null,2)+'\n');
  }
  const runDocumentedHook=()=>{
    const saved=JSON.parse(readFileSync(join(consumer,'.claude','settings.json'),'utf8'));
    assert.equal(saved.hooks.Stop[0].hooks[0].command,documentedHook);
    const result=run('/bin/sh',['-c',saved.hooks.Stop[0].hooks[0].command]);
    assert.equal(result.status,0,result.stderr);
    return {output:JSON.parse(result.stdout),stored:JSON.parse(readFileSync(audit,'utf8'))};
  };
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
  const documentedPass=releaseShapeDryRun ? runDocumentedHook() : undefined;
  writeFileSync(app,'module.exports.sum=(a,b)=>a-b;\n');
  const independentFail=run('npm',['test']);
  const broken=verifyProject();
  const documentedFail=releaseShapeDryRun ? runDocumentedHook() : undefined;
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
  if(releaseShapeDryRun){
    pass('documented-claude-hook-passes-in-spaced-unicode-project',
      Object.keys(documentedPass.output).length===0 &&
      documentedPass.stored.status==='VERIFIED' &&
      documentedPass.stored.id!==first.stored.id);
    pass('documented-claude-hook-blocks-real-failure',
      documentedFail.output.decision==='block' &&
      /project-tests \(exit 1\)/.test(documentedFail.output.reason??'') &&
      documentedFail.stored.status==='FAILED' &&
      documentedFail.stored.id!==broken.stored.id);
  }
  const report={result:'PASS',evidenceClass:'synthetic-local-core-only',platform:process.platform,checks:passes,
    passed:passes.length,failed:0,packageSha256:createHash('sha256').update(readFileSync(tarball)).digest('hex'),
    private:!releaseShapeDryRun,releaseShapeDryRun,readmeSource,coreOnly:true,
    nodeVersion:process.version,...provenance,
    sourceTreeIsImmutable:false,externalMacOSValidation:false,sufficientForRelease:false};
  console.log(JSON.stringify(report,null,2));
}catch(error){
  console.error(`CORE-ONLY TEST FAILED: ${error.message}`);
  process.exitCode=1;
}finally{rmSync(scratch,{recursive:true,force:true});}
