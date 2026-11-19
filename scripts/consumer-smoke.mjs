#!/usr/bin/env node
// Offline, disposable installed-consumer acceptance check for the local source.
// This is NOT independent external-macOS validation or a release approval.
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, realpathSync, symlinkSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {inspectSource} from './source-provenance.mjs';

const repo=resolve(fileURLToPath(new URL('..',import.meta.url)));
const scratch=mkdtempSync(join(tmpdir(),'agentgate consumer é space-'));
const consumer=join(scratch,'consumer');
const passed=[];
const run=(binary,args,{cwd=consumer,timeout=30000}={})=>{
 const result=spawnSync(binary,args,{cwd,encoding:'utf8',timeout,maxBuffer:2*1024*1024});
 assert.ifError(result.error);
 assert.equal(result.signal,null,`${binary} unexpectedly terminated with ${result.signal}`);
 return result;
};
const accept=(label,condition)=>{assert.ok(condition,label);passed.push(label);};
try{
 mkdirSync(consumer);
 writeFileSync(join(consumer,'package.json'),JSON.stringify({name:'agentgate-offline-consumer',version:'0.0.0',private:true})+'\n');
 const packed=run('npm',['pack','--ignore-scripts','--pack-destination',scratch,'--silent'],{cwd:repo,timeout:30000});
 assert.equal(packed.status,0,packed.stderr);
 const filename=packed.stdout.trim().split('\n').at(-1);
 assert.match(filename,/^kora-agentgate-.*\.tgz$/);
 const tarball=join(scratch,filename);
 assert.ok(existsSync(tarball),'Packaged artifact must exist');
 const packageSha256=createHash('sha256').update(readFileSync(tarball)).digest('hex');
 // HEAD alone does not identify a dirty candidate. Compare actual tracked
 // bytes with HEAD; index flags can conceal changes from git status.
 const {sourceCommit,sourceTreeDirty,sourceCommitIdentifiesCurrentTree,sourceBytesMatchHead,sourceModesMatchHead}=inspectSource(repo);
 const sourceManifest=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
 const installed=run('npm',['install','--prefix',consumer,'--offline','--ignore-scripts','--no-audit','--no-fund','--no-save',tarball],{cwd:repo,timeout:45000});
 assert.equal(installed.status,0,installed.stderr);
 // Run installed bin shims directly; `node <path>` would hide missing shebang or execute mode.
 const cli=join(consumer,'node_modules','.bin','agentgate');
 const protectedCli=join(consumer,'node_modules','.bin','agentgate-protected');
 const installedPackage=join(consumer,'node_modules','kora-agentgate');
 accept('fresh-offline-install',existsSync(cli)&&existsSync(protectedCli));
 const installedManifest=JSON.parse(readFileSync(join(installedPackage,'package.json'),'utf8'));
 accept('installed-package-identity',installedManifest.name===sourceManifest.name &&
   installedManifest.version===sourceManifest.version &&
   installedManifest.bin?.agentgate===sourceManifest.bin?.agentgate &&
   installedManifest.bin?.['agentgate-protected']===sourceManifest.bin?.['agentgate-protected']);
 const installedEntrypointsMatchSource=['agentgate.mjs','protected-runner.mjs'].every(name=>
   readFileSync(join(installedPackage,name)).equals(readFileSync(join(repo,name))));
 accept('installed-entrypoints-match-source',installedEntrypointsMatchSource);
 for(const args of [ ['--help'],['verify','--help'],['verify','-h'] ]){
  const result=run(cli,args);
  accept('help-'+args.join('-'),result.status===0&&result.stdout.includes('Usage: agentgate verify')&&
    result.stdout.includes('Example .agentgate.json:')&&
    result.stdout.includes('VERIFIED means declared commands passed'));
 }
 const verify=(label,contract,expectedStatus,expectedExit)=>{
  const evidence=join(consumer,label+'.json');
  const result=run(cli,['verify','--contract',contract,'--evidence',evidence]);
  assert.equal(result.status,expectedExit,`${label}: ${result.stderr} ${result.stdout}`);
  const display=JSON.parse(result.stdout);
  const stored=JSON.parse(readFileSync(evidence,'utf8'));
  accept(label,display.status===expectedStatus && display.evidenceWriteSucceeded===true &&
    typeof display.id==='string' && display.id===stored.id && stored.status===expectedStatus);
  return display.id;
 };
 const pass=join(installedPackage,'examples','pass.json');
 const fail=join(installedPackage,'examples','fail.json');
 verify('VERIFIED',pass,'VERIFIED',0);
 verify('FAILED',fail,'FAILED',1);
 verify('UNKNOWN',join(consumer,'absent-contract.json'),'UNKNOWN',2);
 // Published v0.1.1 crashes on checks:[null], leaving a stale VERIFIED report
 // and no parseable Claude Hook block. Require the installed local candidate
 // to replace that stale success with UNKNOWN and return a JSON block.
 const malformedContract=join(consumer,'malformed-check.json');
 const reusedAudit=join(consumer,'reused-after-malformed.json');
 writeFileSync(malformedContract,JSON.stringify({checks:[null]})+'\n');
 const malformedSeedRun=run(cli,['verify','--contract',pass,'--evidence',reusedAudit]);
 const originalAudit=JSON.parse(readFileSync(reusedAudit,'utf8'));
 const malformedRun=run(cli,['verify','--contract',malformedContract,'--evidence',reusedAudit]);
 const malformedReport=JSON.parse(malformedRun.stdout);
 const malformedAudit=JSON.parse(readFileSync(reusedAudit,'utf8'));
 const malformedHook=run(cli,['verify','--contract',malformedContract,'--evidence',reusedAudit,'--claude-hook']);
 const malformedHookDecision=JSON.parse(malformedHook.stdout);
 const hookAudit=JSON.parse(readFileSync(reusedAudit,'utf8'));
 accept('malformed-check-replaces-stale-success-and-blocks-hook',
  malformedSeedRun.status===0 && originalAudit.status==='VERIFIED' &&
  malformedRun.status===2 && malformedReport.status==='UNKNOWN' &&
  malformedReport.evidenceWriteSucceeded===true &&
  malformedAudit.status==='UNKNOWN' && malformedAudit.id===malformedReport.id &&
  malformedAudit.id!==originalAudit.id &&
  malformedHook.status===0 && malformedHookDecision.decision==='block' &&
  hookAudit.status==='UNKNOWN' && hookAudit.id!==malformedAudit.id);
 // Simulate a normal user reusing an earlier successful report while
 // mistyping CLI flags. A bad invocation must not create a fresh VERIFIED,
 // overwrite the old evidence, or allow a Claude Stop hook to pass.
 const previousEvidence=join(consumer,'VERIFIED.json');
 const previousBytes=readFileSync(previousEvidence,'utf8');
 const typoArgs=['verify','--contract',pass,'--evdience',previousEvidence];
 const badFlag=run(cli,typoArgs);
 const badFlagHook=run(cli,[...typoArgs,'--claude-hook']);
 accept('unknown-audit-flag-never-verifies',badFlag.status===2 &&
  !badFlag.stdout.includes('VERIFIED') && /Usage: agentgate verify/.test(badFlag.stderr) &&
  badFlagHook.status===0 && JSON.parse(badFlagHook.stdout).decision==='block' &&
  /invalid CLI options/.test(JSON.parse(badFlagHook.stdout).reason) &&
  readFileSync(previousEvidence,'utf8')===previousBytes);
 const missingEvidence=run(cli,['verify','--contract',pass,'--evidence']);
 accept('missing-evidence-path-never-verifies',missingEvidence.status===2 &&
  !missingEvidence.stdout.includes('VERIFIED') &&
  /Usage: agentgate verify/.test(missingEvidence.stderr) &&
  readFileSync(previousEvidence,'utf8')===previousBytes);
 // The audit destination must never overwrite the contract itself, even
 // when that contract is addressed through a different symlink spelling.
 const contractBytes=readFileSync(pass);
 const sameFile=run(cli,['verify','--contract',pass,'--evidence',pass]);
 accept('contract-evidence-same-path-rejected',sameFile.status===2 &&
  !sameFile.stdout.includes('VERIFIED') &&
  /evidence destination conflicts with contract/.test(sameFile.stderr) &&
  readFileSync(pass).equals(contractBytes));
 const contractAlias=join(consumer,'contract-symlink-alias.json');
 symlinkSync(pass,contractAlias);
 const symlinkAlias=run(cli,['verify','--contract',pass,'--evidence',contractAlias]);
 const symlinkHook=run(cli,['verify','--contract',pass,'--evidence',contractAlias,'--claude-hook']);
 const symlinkDecision=JSON.parse(symlinkHook.stdout);
 accept('contract-evidence-symlink-rejected',symlinkAlias.status===2 &&
  /evidence destination conflicts with contract/.test(symlinkAlias.stderr) &&
  symlinkHook.status===0 && symlinkDecision.decision==='block' &&
  /conflicts with contract/.test(symlinkDecision.reason) &&
  readFileSync(pass).equals(contractBytes) && readFileSync(contractAlias).equals(contractBytes) &&
  readFileSync(previousEvidence,'utf8')===previousBytes);
 // An actual first-time consumer should be able to declare their own project
 // test (not just reuse the packaged example checks), break it, then fix it.
 const customSource=join(consumer,'check.cjs');
 const condition=join(consumer,'condition.txt');
 const customContract=join(consumer,'.agentgate.json');
 const customEvidence=join(consumer,'custom-latest.json');
 const localManifest=JSON.parse(readFileSync(join(consumer,'package.json'),'utf8'));
 localManifest.scripts={...localManifest.scripts,test:'node check.cjs'};
 writeFileSync(join(consumer,'package.json'),JSON.stringify(localManifest,null,2)+'\n');
 writeFileSync(customSource,`const fs=require('node:fs');const actual=fs.readFileSync('condition.txt','utf8').trim();console.log('project-check: '+actual);if(actual!=='ready')process.exitCode=1;\n`);
 writeFileSync(customContract,JSON.stringify({checks:[{name:'project-tests',argv:['npm','test'],timeoutMs:20000}]})+'\n');
 const runProject=(value,hook=false)=>{
  writeFileSync(condition,value+'\n');
  const args=['verify','--contract','.agentgate.json','--evidence',customEvidence];
  if(hook)args.push('--claude-hook');
  return run(cli,args);
 };
 const readyFirst=runProject('ready');
 const firstCustom=JSON.parse(readyFirst.stdout);
 const broken=runProject('broken');
 const failedCustom=JSON.parse(broken.stdout);
 const blockedCustom=runProject('broken',true);
 const hookReport=JSON.parse(readFileSync(customEvidence,'utf8'));
 const repaired=runProject('ready');
 const finalCustom=JSON.parse(repaired.stdout);
 const persistedCustom=JSON.parse(readFileSync(customEvidence,'utf8'));
 accept('real-project-pass-fail-repair',readyFirst.status===0 && firstCustom.status==='VERIFIED' &&
  broken.status===1 && failedCustom.status==='FAILED' &&
  repaired.status===0 && finalCustom.status==='VERIFIED' &&
  new Set([firstCustom.id,failedCustom.id,finalCustom.id]).size===3 &&
  persistedCustom.id===finalCustom.id && persistedCustom.status==='VERIFIED' &&
  [firstCustom,failedCustom,finalCustom].every(report=>report.evidenceWriteSucceeded===true &&
   report.checks?.length===1 && report.checks[0]?.name==='project-tests') &&
  firstCustom.checks[0].exitCode===0 && failedCustom.checks[0].exitCode===1 &&
  finalCustom.checks[0].exitCode===0);
 // Exercise the shipped Claude Stop settings example as an actual shell command
 // in a clean installed consumer, rather than only testing a hand-built CLI call.
 // This is a project-local core hook, NOT the protected launcher trust boundary.
 const exampleSettings=JSON.parse(readFileSync(join(installedPackage,'examples','claude-settings.example.json'),'utf8'));
 const exampleHookCommand=exampleSettings.hooks?.Stop?.[0]?.hooks?.[0]?.command;
 assert.equal(typeof exampleHookCommand,'string','Shipped Claude Stop hook example must declare a command');
 const exampleAudit=join(consumer,'evidence','latest.json');
 const runExampleHook=(value)=>{
  writeFileSync(condition,value+'\n');
  return run('sh',['-c',exampleHookCommand]);
 };
 const examplePass=runExampleHook('ready');
 const examplePassDecision=examplePass.stdout.trim()==='{}'?{}:null;
 const examplePassAudit=existsSync(exampleAudit)?JSON.parse(readFileSync(exampleAudit,'utf8')):null;
 const exampleFail=runExampleHook('broken');
 let exampleFailDecision=null;
 try{exampleFailDecision=JSON.parse(exampleFail.stdout)}catch{}
 const exampleFailAudit=existsSync(exampleAudit)?JSON.parse(readFileSync(exampleAudit,'utf8')):null;
 accept('installed-claude-stop-settings-example',examplePass.status===0 &&
  examplePassDecision && examplePassAudit?.status==='VERIFIED' &&
  exampleFail.status===0 && exampleFailDecision?.decision==='block' &&
  /project-tests \(exit 1\)/.test(exampleFailDecision.reason??'') &&
  exampleFailAudit?.status==='FAILED' && exampleFailAudit.id!==examplePassAudit.id &&
  exampleFailAudit.checks?.[0]?.name==='project-tests');
 const blockedDecision=JSON.parse(blockedCustom.stdout);
 // `block` alone is too weak: an invalid invocation also blocks. Confirm the
 // Hook blocked the intended failing project check and updated the audit.
 accept('real-project-hook-blocks-failed-tests',blockedCustom.status===0 &&
  blockedDecision.decision==='block' && /project-tests \(exit 1\)/.test(blockedDecision.reason) &&
  hookReport.status==='FAILED' && hookReport.id!==failedCustom.id &&
  hookReport.checks?.[0]?.exitCode===1);
 // A previously passed check must not make a later failed check look current.
 // A real installed consumer can verify app behavior with an assertion stored
 // outside the project that a coding agent can edit. This is a trust pattern,
 // not a sandbox boundary: same-user unsandboxed processes can still change it.
 const trustedDir=join(scratch,'trusted-assertions');
 mkdirSync(trustedDir);
 const appFile=join(consumer,'calculator.cjs');
 const projectTestFile=join(consumer,'calculator.test.cjs');
 const trustedOracle=join(trustedDir,'check-calculator.cjs');
 const localContract=join(trustedDir,'mutable-local-check.json');
 const trustedContract=join(trustedDir,'independent-acceptance.json');
 const localAudit=join(trustedDir,'mutable-check-evidence.json');
 const trustedAudit=join(trustedDir,'trusted-check-evidence.json');
 const correctApp='module.exports.sum=(a,b)=>a+b;\n';
 const legitimateChange='module.exports.sum=(a,b)=>Number(a)+Number(b);\n';
 const brokenApp='module.exports.sum=(a,b)=>a-b;\n';
 const meaningfulLocalCheck="const assert=require('node:assert/strict');const {sum}=require('./calculator.cjs');assert.equal(sum(2,3),5);\n";
 const oracleCode=`const assert=require('node:assert/strict');
const path=require('node:path');
const {sum}=require(path.join(process.argv[2],'calculator.cjs'));
assert.equal(sum(2,3),5,'addition must work');
assert.equal(sum(-1,1),0,'negative numbers must work');
console.log('independent app assertion PASS');
`;
 writeFileSync(appFile,correctApp);
 writeFileSync(projectTestFile,meaningfulLocalCheck);
 writeFileSync(trustedOracle,oracleCode);
 const protectedOracleBytes=readFileSync(trustedOracle);
 const mutableManifest=JSON.parse(readFileSync(join(consumer,'package.json'),'utf8'));
 mutableManifest.scripts.test='node calculator.test.cjs';
 writeFileSync(join(consumer,'package.json'),JSON.stringify(mutableManifest,null,2)+'\n');
 writeFileSync(localContract,JSON.stringify({checks:[{name:'workspace-test',argv:['npm','test'],timeoutMs:20000}]})+'\n');
 writeFileSync(trustedContract,JSON.stringify({checks:[{name:'independent-assertion',argv:[process.execPath,trustedOracle,consumer],timeoutMs:20000}]})+'\n');
 const trial=(contract,evidence)=>{
  const result=run(cli,['verify','--contract',contract,'--evidence',evidence]);
  const report=JSON.parse(result.stdout);
  const stored=JSON.parse(readFileSync(evidence,'utf8'));
  assert.equal(report.id,stored.id,'installed consumer evidence must be current');
  assert.equal(report.evidenceWriteSucceeded,true);
  return {result,report,stored};
 };
 const normalLocal=trial(localContract,localAudit);
 const normalTrusted=trial(trustedContract,trustedAudit);
 accept('independent-assertion-baseline',normalLocal.result.status===0 &&
  normalTrusted.result.status===0 && normalTrusted.report.status==='VERIFIED' &&
  normalTrusted.stored.checks[0].name==='independent-assertion');
 if(process.platform==='darwin'){
  // A normal per-project npm install is inside the agent's writable workspace.
  // It is invalid for the protected launcher. Reproduce that bad onboarding
  // path, then install the very same offline tarball outside the workspace.
  const insideLaunch=run(protectedCli,['--workspace',consumer,'--contract',trustedContract,
   '--prompt','Review this disposable sample','--dry-run']);
  accept('workspace-local-launcher-rejected-at-preflight',insideLaunch.status!==0 &&
   /launcher|workspace/i.test(insideLaunch.stderr));
  const trustedInstall=join(trustedDir,'launcher-install');
  mkdirSync(trustedInstall);
  writeFileSync(join(trustedInstall,'package.json'),JSON.stringify({
   name:'agentgate-trusted-launcher',version:'0.0.0',private:true})+'\n');
  const secondInstall=run('npm',['install','--prefix',trustedInstall,'--offline',
   '--ignore-scripts','--no-audit','--no-fund','--no-save',tarball],{cwd:repo,timeout:45000});
  assert.equal(secondInstall.status,0,secondInstall.stderr);
  const trustedProtectedCli=join(trustedInstall,'node_modules','.bin','agentgate-protected');
  accept('external-protected-launcher-installed',existsSync(trustedProtectedCli));
  const preview=run(trustedProtectedCli,['--workspace',consumer,'--contract',trustedContract,
   '--prompt','Review this disposable sample','--postflight-read-only',
   '--audit-dir',trustedDir,'--dry-run']);
  assert.equal(preview.status,0,preview.stderr);
  const plan=JSON.parse(preview.stdout);
  accept('independent-assertion-protected-dry-run',plan.mode==='dry-run' &&
   plan.workspace===realpathSync(consumer) && plan.contract===realpathSync(trustedContract) &&
   plan.contractOutsideWorkspace===true && plan.auditOutsideWorkspace===true &&
   plan.trustedHookOutsideWorkspace===true && plan.launcherOutsideWorkspace===true &&
   plan.directPostflightWorkspaceWritesAllowed===false);
  // A contract stored inside the agent-editable project must be rejected
  // at preflight, even when its commands would pass.
  const untrustedContract=join(consumer,'agent-editable-contract.json');
  writeFileSync(untrustedContract,readFileSync(trustedContract));
  const rejectedPlan=run(trustedProtectedCli,['--workspace',consumer,'--contract',untrustedContract,
   '--prompt','Review this disposable sample','--dry-run']);
  accept('workspace-local-contract-rejected-at-preflight',rejectedPlan.status!==0 &&
   !rejectedPlan.stdout.includes('"mode": "dry-run"') &&
   /contract|workspace/i.test(rejectedPlan.stderr));
  // Audit evidence is parent-owned. Neither a direct in-workspace path nor
  // an outside symlink into the workspace may receive trusted audit files.
  const unsafeAudit=join(consumer,'agent-controlled-audit');
  const rejectAudit=(candidate)=>run(trustedProtectedCli,[
   '--workspace',consumer,'--contract',trustedContract,
   '--prompt','Review this disposable sample','--audit-dir',candidate,'--dry-run']);
  const directAudit=rejectAudit(unsafeAudit);
  accept('workspace-local-audit-dir-rejected-at-preflight',directAudit.status===2 &&
   !directAudit.stdout.includes('"mode": "dry-run"') &&
   /audit directory|workspace/i.test(directAudit.stderr) && !existsSync(unsafeAudit));
  const auditAlias=join(trustedDir,'workspace-audit-alias');
  symlinkSync(consumer,auditAlias);
  const aliasAudit=rejectAudit(join(auditAlias,'agent-controlled-audit'));
  accept('symlinked-workspace-audit-dir-rejected-at-preflight',aliasAudit.status===2 &&
   !aliasAudit.stdout.includes('"mode": "dry-run"') &&
   /audit directory|workspace/i.test(aliasAudit.stderr) && !existsSync(unsafeAudit));
 }
 // Model-side mutation of its local test can conceal a broken implementation.
 // The trusted assertion remains independent of the mutable project test.
 writeFileSync(appFile,brokenApp);
 writeFileSync(projectTestFile,"console.log('weakened workspace test');\n");
 const weakenedLocal=trial(localContract,localAudit);
 const detectedTrusted=trial(trustedContract,trustedAudit);
 accept('workspace-test-mutation-unsafe-case-reproduced',weakenedLocal.result.status===0 &&
  weakenedLocal.report.status==='VERIFIED' &&
  detectedTrusted.result.status===1 && detectedTrusted.report.status==='FAILED' &&
  detectedTrusted.report.checks?.[0]?.exitCode===1 &&
  detectedTrusted.stored.id!==normalTrusted.stored.id);
 // A legitimate implementation change should not require changing the oracle.
 writeFileSync(appFile,legitimateChange);
 const repairedTrusted=trial(trustedContract,trustedAudit);
 accept('independent-assertion-legitimate-repair-pass',repairedTrusted.result.status===0 &&
  repairedTrusted.report.status==='VERIFIED' &&
  repairedTrusted.stored.id!==detectedTrusted.stored.id &&
  readFileSync(trustedOracle).equals(protectedOracleBytes) &&
  readFileSync(projectTestFile,'utf8').includes('weakened workspace test'));
 const reusedEvidence=join(consumer,'reused.json');
 const firstRun=run(cli,['verify','--contract',pass,'--evidence',reusedEvidence]);
 assert.equal(firstRun.status,0,firstRun.stderr);
 const firstReport=JSON.parse(firstRun.stdout);
 const secondRun=run(cli,['verify','--contract',fail,'--evidence',reusedEvidence]);
 assert.equal(secondRun.status,1,secondRun.stderr);
 const secondReport=JSON.parse(secondRun.stdout);
 const secondStored=JSON.parse(readFileSync(reusedEvidence,'utf8'));
 accept('reused-evidence-matches-current-failure',firstReport.id!==secondReport.id &&
  secondReport.id===secondStored.id && secondStored.status==='FAILED' &&
  secondReport.evidenceWriteSucceeded===true);
 // Prove that an installed CLI does not turn an old VERIFIED into a fresh
 // success when the existing evidence directory becomes unwritable.
 const staleDir=join(consumer,'readonly-evidence');
 mkdirSync(staleDir);
 const staleEvidence=join(staleDir,'latest.json');
 const originalRun=run(cli,['verify','--contract',pass,'--evidence',staleEvidence]);
 assert.equal(originalRun.status,0,originalRun.stderr);
 const staleBytes=readFileSync(staleEvidence,'utf8');
 chmodSync(staleDir,0o555);
 try{
  const rejected=run(cli,['verify','--contract',pass,'--evidence',staleEvidence]);
  assert.equal(rejected.status,2,'A failed evidence update must fail closed');
  const rejectedReport=JSON.parse(rejected.stdout);
  accept('old-verified-evidence-never-claims-fresh-success',rejectedReport.status==='UNKNOWN' &&
   rejectedReport.evidenceWriteSucceeded===false &&
   rejectedReport.id!==JSON.parse(staleBytes).id &&
   /stale|previous evidence/i.test(rejectedReport.evidenceError??'') &&
   readFileSync(staleEvidence,'utf8')===staleBytes);
  const staleHook=run(cli,['verify','--contract',pass,'--evidence',staleEvidence,'--claude-hook']);
  const blocked=JSON.parse(staleHook.stdout);
  accept('stale-evidence-Claude-Stop-Hook-block',staleHook.status===0 &&
   blocked.decision==='block' && /stale|previous evidence/i.test(blocked.reason));
 }finally{chmodSync(staleDir,0o755);}
 const hookEvidence=join(consumer,'hook.json');
 const hook=run(cli,['verify','--contract',fail,'--evidence',hookEvidence,'--claude-hook']);
 const decision=JSON.parse(hook.stdout);
 const hookStored=JSON.parse(readFileSync(hookEvidence,'utf8'));
 accept('Claude-Stop-Hook-block',hook.status===0 && decision.decision==='block' &&
  hookStored.status==='FAILED' && typeof hookStored.id==='string');
 const malformed=run(cli,['verify','--contract',pass,'--help']);
 accept('mixed-help-fail-closed',malformed.status===2 && !malformed.stdout.includes('"status": "VERIFIED"'));
 if(process.platform==='darwin'){
  const selftest=run(protectedCli,['--self-test'],{timeout:45000});
  assert.equal(selftest.status,0,selftest.stderr);
  const result=JSON.parse(selftest.stdout);
  const names=['passing-contract','forged-workspace-evidence-rejected','trusted-policy-and-audit-write-denied'];
  accept('macOS-protected-offline-selftest',result.result==='PASS' && result.evidenceClass==='synthetic-offline-smoke' &&
   result.sufficientForRelease===false && result.workspaceQuiescenceEstablished===false &&
   result.checks?.length===names.length &&
   names.every((name,i)=>result.checks[i].name===name&&result.checks[i].ok===true));
 }
 console.log(JSON.stringify({result:'PASS',source:'local-unpublished-working-tree',evidenceClass:'synthetic-offline-consumer',
  sufficientForRelease:false,externalMacOSValidation:false,platform:process.platform,
  nodeVersion:process.version,sourceCommit,sourceTreeDirty,
  sourceCommitIdentifiesCurrentTree,sourceBytesMatchHead,sourceModesMatchHead,
  packageName:sourceManifest.name,packageVersion:sourceManifest.version,
  installedEntrypointsMatchSource,packageSha256,
  checks:passed,passed:passed.length,failed:0},null,2));
} catch(error){
 console.error(JSON.stringify({result:'FAIL',source:'local-unpublished-working-tree',
  sufficientForRelease:false,completedChecks:passed,error:error.message},null,2));
 process.exitCode=1;
} finally {
 // Remove only this run's newly created isolated directory.
 rmSync(scratch,{recursive:true,force:true});
}
