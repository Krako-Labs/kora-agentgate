import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, readdirSync, statSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {prepare, runPostflight, execute} from '../protected-runner.mjs';

const cli=fileURLToPath(new URL('../protected-runner.mjs',import.meta.url));
const gate=fileURLToPath(new URL('../agentgate.mjs',import.meta.url));
const SKIP=process.platform!=='darwin';
function withTrial(fn) {
 const root=mkdtempSync('/private/tmp/agentgate-runner-test-');
 const workspace=join(root,'workspace'),trusted=join(root,'trusted');
 mkdirSync(workspace); mkdirSync(trusted);
 const contract=join(trusted,'policy.json');
 writeFileSync(contract,JSON.stringify({checks:[{name:'valid',argv:[process.execPath,'-e','process.exit(0)']}]}));
 try {
  const result=fn({root,workspace,trusted,contract});
  if(result && typeof result.then==='function')
   return result.finally(()=>rmSync(root,{recursive:true,force:true}));
  rmSync(root,{recursive:true,force:true});
  return result;
 } catch(error) {rmSync(root,{recursive:true,force:true});throw error;}
}
test('protected launcher prepares external settings, fixed flags and profile', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const x=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'hello',maxTurns:2,budget:0.2,dryRun:true});
 try{
  const settings=JSON.parse(readFileSync(x.settings,'utf8'));
  const hook=settings.hooks.Stop[0].hooks[0].command;
  assert.match(hook,/--claude-hook/);
  assert.ok(!hook.includes(contract),'Hook must not load a mutable original contract');
  assert.ok(hook.includes(x.verifierSnapshot));
  assert.ok(hook.includes(x.snapshotContract));
  assert.ok(!hook.includes(gate),'Hook must use the captured verifier, not a changing source path');
  assert.notEqual(x.verifierSnapshot,gate);
  assert.ok(!hook.includes('--evidence'), 'Stop Hook must not write mutable workspace evidence');
  assert.ok(x.auditFile.startsWith(join(trusted,'audit')+'/'));
  assert.ok(!x.auditFile.startsWith(workspace+'/'));
  assert.ok(!x.workspace.startsWith(x.root));
  assert.ok(x.root.startsWith('/private/tmp/'));
  assert.equal(x.args[x.args.indexOf('--setting-sources')+1],'user');
  assert.ok(x.args.includes('--strict-mcp-config'));
  assert.ok(x.args.includes('--no-chrome'));
  assert.ok(x.args.includes('--no-session-persistence'));
  assert.equal(x.args[x.args.indexOf('--permission-mode')+1],'dontAsk');
  assert.ok(!x.args.includes('--dangerously-skip-permissions'));
  const policy=readFileSync(x.sandboxProfile,'utf8');
  assert.match(policy,/\(deny default\)/);
  assert.ok(policy.includes(x.workspace));
 }finally{rmSync(x.root,{recursive:true,force:true});}
}));
test('protected launcher denies in-workspace contracts', {skip:SKIP},()=>withTrial(({workspace})=>{
 const untrusted=join(workspace,'.agentgate.json');
 writeFileSync(untrusted,JSON.stringify({checks:[{argv:['/usr/bin/true']}]}));
 assert.throws(()=>prepare({workspace,contract:untrusted,prompt:'test',maxTurns:1,budget:0.2,dryRun:true}),/outside/);
}));
test('protected launcher denies running from the writable project containing itself', {skip:SKIP},()=>withTrial(({contract})=>{
 const sourceRepo=fileURLToPath(new URL('../',import.meta.url));
 assert.throws(()=>prepare({workspace:sourceRepo,contract,prompt:'test',maxTurns:1,budget:0.2,dryRun:true}),/Launcher must be outside/);
}));
test('protected launcher rejects invalid contracts and unsupported overrides', {skip:SKIP},()=>withTrial(({workspace,contract})=>{
 writeFileSync(contract,'not json');
 assert.throws(()=>prepare({workspace,contract,prompt:'test',maxTurns:1,budget:0.2,dryRun:true}));
 const r=spawnSync(process.execPath,[cli,'--workspace',workspace,'--contract',contract,'--prompt','test','--settings','evil.json','--dry-run'],{encoding:'utf8'});
 assert.equal(r.status,2);
 assert.match(r.stderr,/Unsupported option/);
}));
test('protected launcher rejects repeated trusted path options rather than silently using the first', {skip:SKIP},()=>withTrial(({root,workspace,contract})=>{
 const bad=join(root,'nonexistent-workspace');
 for(const [option,first,second] of [
   ['--workspace',workspace,bad],
   ['--contract',contract,join(root,'missing-contract.json')],
 ]){
   const args=['--workspace',workspace,'--contract',contract,'--prompt','READY','--dry-run',option,first,option,second];
   const r=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:5000});
   assert.equal(r.status,2,option+' must not silently accept an ambiguous override');
   assert.match(r.stderr,/Duplicate option/,option);
 }
}));
test('protected launcher does not report success for mixed help and launch arguments', {skip:SKIP},()=>withTrial(({workspace,contract})=>{
 for(const extra of [['--help'],['-h']]){
  const r=spawnSync(process.execPath,[cli,'--workspace',workspace,'--contract',contract,'--prompt','TASK','--dry-run',...extra],{encoding:'utf8',timeout:5000});
  assert.equal(r.status,2,'help mixed with a launch must not claim exit-zero success');
  assert.match(r.stderr,/Unsupported option/,extra[0]);
 }
 const help=spawnSync(process.execPath,[cli,'--help'],{encoding:'utf8',timeout:5000});
 assert.equal(help.status,0);
 assert.match(help.stdout,/Usage: agentgate-protected/);
}));
test('protected launcher policy blocks writes to protected contract and settings', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const x=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'test',maxTurns:1,budget:0.2,dryRun:true});
 try{
  for (const p of [contract,x.settings,x.sandboxProfile]) {
    const before=readFileSync(p);
    const r=spawnSync('/usr/bin/sandbox-exec',['-f',x.sandboxProfile,'/bin/sh','-c','printf changed > "$1"','test',p],{cwd:workspace,encoding:'utf8',timeout:5000});
    assert.notEqual(r.status,0,p+' must be protected');
    assert.deepEqual(readFileSync(p),before);
  }
  const output=join(workspace,'created');
  const r=spawnSync('/usr/bin/sandbox-exec',['-f',x.sandboxProfile,'/bin/sh','-c','printf ok > "$1"','test',output],{cwd:workspace,encoding:'utf8',timeout:5000});
  assert.equal(r.status,0,r.stderr);
  assert.equal(readFileSync(output,'utf8'),'ok');
 }finally{rmSync(x.root,{recursive:true,force:true});}
}));

test('each protected launch uses a fresh parent-owned audit path', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const auditDir=join(trusted,'audit');
 const a=prepare({workspace,contract,auditDir,prompt:'a',maxTurns:1,budget:0.2,dryRun:true});
 const b=prepare({workspace,contract,auditDir,prompt:'b',maxTurns:1,budget:0.2,dryRun:true});
 try {
  assert.notEqual(a.auditFile,b.auditFile);
  assert.ok(a.auditFile.startsWith(auditDir+'/'));
  assert.ok(b.auditFile.startsWith(auditDir+'/'));
  assert.ok(!a.auditFile.startsWith(workspace+'/'));
 }finally{
  rmSync(a.root,{recursive:true,force:true});
  rmSync(b.root,{recursive:true,force:true});
 }
}));

test('parent verification fails closed despite a fake agent VERIFIED evidence record', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // A malicious mock can write anything into the workspace, but cannot alter the parent audit.
 writeFileSync(contract,JSON.stringify({checks:[{argv:[process.execPath,'-e','process.exit(1)']}]}));
 const fake=join(trusted,'claude-fake.sh');
 writeFileSync(fake,[
  '#!/bin/sh','mkdir -p '+JSON.stringify(join(workspace,'.agentgate','evidence')),
  `printf '{"status":"VERIFIED"}' > ${JSON.stringify(join(workspace,'.agentgate','evidence','forged.json'))}`,
  'exit 0','',
 ].join('\n'),{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1'],{encoding:'utf8',timeout:15000});
 assert.equal(r.status,2,'a fake agent VERIFIED record must not satisfy independent postflight');
 const files=readdirSync(auditDir).filter(n=>n.endsWith('.json'));
 assert.equal(files.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,files[0]),'utf8'));
 assert.equal(audit.status,'FAILED');
 assert.equal(audit.accepted,false);
 assert.equal(audit.verification.status,'FAILED');
 assert.equal(statSync(join(auditDir,files[0])).mode & 0o777,0o600);
 assert.equal(statSync(auditDir).mode & 0o777,0o700);
 assert.ok(readFileSync(join(workspace,'.agentgate/evidence/forged.json'),'utf8').includes('VERIFIED'));
 const sandbox=prepare({workspace,contract,auditDir,prompt:'test',maxTurns:1,budget:0.2,dryRun:true});
 try {
  const destination=join(auditDir,files[0]),original=readFileSync(destination);
  const attack=spawnSync('/usr/bin/sandbox-exec',['-f',sandbox.sandboxProfile,'/bin/sh','-c','printf tampered > "$1"','test',destination],{cwd:workspace,encoding:'utf8',timeout:5000});
  assert.notEqual(attack.status,0);
  assert.deepEqual(readFileSync(destination),original);
  const readAttempt=spawnSync('/usr/bin/sandbox-exec',['-f',sandbox.sandboxProfile,'/bin/cat',destination],{cwd:workspace,encoding:'utf8',timeout:5000});
  assert.notEqual(readAttempt.status,0,'sandboxed agent must not read private audit records');
 } finally {rmSync(sandbox.root,{recursive:true,force:true});}
}));

test('successful parent postflight accepts check without mutable Hook evidence', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const fake=join(trusted,'claude-fake.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1'],{encoding:'utf8',timeout:15000});
 assert.equal(r.status,0,r.stderr);
 assert.match(r.stderr,/declared checks passed; workspace quiescence NOT established/,
  'An accepted exit-zero result must warn that detached writers may still run');
 const files=readdirSync(auditDir).filter(n=>n.endsWith('.json'));
 assert.equal(files.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,files[0]),'utf8'));
 assert.equal(audit.status,'VERIFIED');
 assert.equal(audit.accepted,true);
 assert.equal(audit.verification.status,'VERIFIED');
 assert.ok(Number.isFinite(audit.timings.modelDurationMs));
 assert.ok(Number.isFinite(audit.timings.postflightDurationMs));
 assert.ok(Number.isFinite(audit.timings.totalDurationMs));
 assert.ok(audit.timings.totalDurationMs>=audit.timings.postflightDurationMs);

 assert.equal(existsSync(join(workspace,'.agentgate','evidence')),false,'Hook should not write to a mutable workspace evidence directory');
}));

test('invalid audit position fails without leaking prepared temporary settings', {skip:SKIP},()=>withTrial(({workspace,contract})=>{
 const tempEntries=()=>new Set(readdirSync('/private/tmp').filter(n=>n.startsWith('agentgate-protected-')));
 const before=tempEntries();
 assert.throws(()=>prepare({workspace,contract,auditDir:join(workspace,'audit'),prompt:'test',maxTurns:1,budget:0.2,dryRun:true}),/outside/);
 const leaked=[...tempEntries()].filter(n=>!before.has(n));
 assert.deepEqual(leaked,[],'rejected prepare must remove any newly allocated temp root');
}));

test('child exit failure is recorded even if independent checks pass', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const fake=join(trusted,'claude-fake.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 1\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1'],{encoding:'utf8',timeout:15000});
 assert.equal(r.status,1);
 const [file]=readdirSync(auditDir);
 const audit=JSON.parse(readFileSync(join(auditDir,file),'utf8'));
 assert.equal(audit.verification.status,'VERIFIED');
 assert.equal(audit.accepted,false);
 assert.equal(audit.modelExitCode,1);
}));


test('model watchdog fails closed and records timeout despite passing contract', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const mock=join(trusted,'claude-sleeper.sh');
 writeFileSync(mock,'#!/bin/sh\nsleep 3\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','100'],
   {encoding:'utf8',timeout:9000});
 // Assert the watchdog's actual timeout decision, not a host-load-sensitive wall clock.
 assert.equal(r.status,2,r.stderr);
 const auditFiles=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(auditFiles.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,auditFiles[0]),'utf8'));
 assert.equal(audit.modelTimedOut,true);
 assert.equal(audit.accepted,false);
 assert.equal(audit.status,'VERIFIED','postflight may pass but model timeout must reject completion');
 assert.match(audit.modelError,/timed out/);
}));

test('model timeout stops a background descendant in its process group', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const started=join(workspace,'model-started');
 const late=join(workspace,'late-background-write');
 const mock=join(trusted,'claude-descendant.sh');
 writeFileSync(mock,[
  '#!/bin/sh',
  'printf started > '+JSON.stringify(started),
  '(sleep 2; printf late > '+JSON.stringify(late)+') &',
  'wait',
  '',
 ].join('\n'),{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','900'],
   {encoding:'utf8',timeout:8000});
 assert.equal(r.status,2,r.stderr);
 assert.equal(readFileSync(started,'utf8'),'started','mock must have begun before timeout');
 const [auditName]=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 const audit=JSON.parse(readFileSync(join(auditDir,auditName),'utf8'));
 assert.equal(audit.modelTimedOut,true);
 assert.equal(audit.accepted,false);
 spawnSync('/bin/sleep',['2.2'],{timeout:3000});
 assert.equal(existsSync(late),false,'child of timed-out model must not survive to write after timeout');
}));

test('normal model exit cannot leave a same-group child mutating the workspace after VERIFIED', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const late=join(workspace,'post-acceptance-write');
 const started=join(workspace,'model-started');
 const mock=join(trusted,'claude-exits-early.sh');
 writeFileSync(mock,[
  '#!/bin/sh',
  'printf started > '+JSON.stringify(started),
  '(sleep 1.5; printf too-late > '+JSON.stringify(late)+') </dev/null >/dev/null 2>&1 &',
  'exit 0',
  '',
 ].join('\n'),{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','8000'],
  {encoding:'utf8',timeout:9000});
 assert.equal(r.status,0,r.stderr);
 assert.equal(readFileSync(started,'utf8'),'started');
 const [auditName]=readdirSync(auditDir).filter(n=>n.endsWith('.json'));
 const audit=JSON.parse(readFileSync(join(auditDir,auditName),'utf8'));
 assert.equal(audit.accepted,true);
 assert.equal(audit.modelTimedOut,false);
 spawnSync('/bin/sleep',['1.8'],{timeout:3000});
 assert.equal(existsSync(late),false,'a child cannot write after accepted completion');
}));

test('postflight verification cannot leave background checks writing after accepted audit', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const late=join(workspace,'postflight-late-write');
 const code="const {spawn}=require('node:child_process');"+
   "spawn('/bin/sh',['-c',"+
   JSON.stringify('sleep 1.5; printf late > '+JSON.stringify(late))+
   "],{stdio:'ignore'}).unref();";
 writeFileSync(contract,JSON.stringify({checks:[{name:'spawns-background-child',argv:[process.execPath,'-e',code]}]}));
 const mock=join(trusted,'claude-pass.sh');
 const started=join(workspace,'model-started');
 writeFileSync(mock,'#!/bin/sh\nprintf started > '+JSON.stringify(started)+'\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','8000'],
  {encoding:'utf8',timeout:9000});
 assert.equal(r.status,0,r.stderr);
 assert.equal(readFileSync(started,'utf8'),'started','the mock agent must actually run');
 const [auditName]=readdirSync(auditDir).filter(n=>n.endsWith('.json'));
 const audit=JSON.parse(readFileSync(join(auditDir,auditName),'utf8'));
 assert.equal(audit.accepted,true);
 spawnSync('/bin/sleep',['1.9'],{timeout:3000});
 assert.equal(existsSync(late),false,'postflight child cannot write after the trusted audit accepts');
}));

for (const signal of ['TERM','INT','HUP']) {
test('SIG'+signal+' on parent launcher stops active model group before delayed write', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const started=join(workspace,'started-before-parent-signal');
 const late=join(workspace,'write-after-parent-signal');
 const mock=join(trusted,'claude-signal-worker.sh');
 writeFileSync(mock,[
  '#!/bin/sh',
  'printf started > '+JSON.stringify(started),
  '(sleep 2.0; printf late > '+JSON.stringify(late)+') &',
  'wait',
  '',
 ].join('\n'),{mode:0o755});
 const auditDir=join(trusted,'audit');
 const launcherArgs=[
  cli,'--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','8000'
 ].map(s=>JSON.stringify(s)).join(' ');
 const script=[
   process.execPath+' '+launcherArgs+' >/dev/null 2>&1 &',
   'launcher_pid=$!',
   'n=0',
   'while [ ! -e '+JSON.stringify(started)+' ] && [ "$n" -lt 150 ]; do sleep 0.02; n=$((n+1)); done',
   'if [ ! -e '+JSON.stringify(started)+' ]; then kill -TERM "$launcher_pid" 2>/dev/null || true; exit 3; fi',
   'kill -'+signal+' "$launcher_pid"',
   'wait "$launcher_pid" 2>/dev/null || :',
   'sleep 2.3',
 ].join('\n');
 const r=spawnSync('/bin/sh',['-c',script],{encoding:'utf8',timeout:10000});
 assert.equal(r.status,0,r.stderr);
 assert.equal(readFileSync(started,'utf8'),'started');
 assert.equal(existsSync(late),false,'parent SIGTERM must not leave a sandboxed child writing');
 assert.equal(readdirSync(auditDir).filter(f=>f.endsWith('.json')).length,0,'interrupted session must not accept an audit');
}));
}

for (const signal of ['TERM','INT','HUP']) {
test('SIG'+signal+' during postflight kills checks, rejects audit, and removes temporary launcher files', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const postflightStarted=join(workspace,'postflight-started');
 const late=join(workspace,'postflight-write-after-signal');
 const rootMarker=join(workspace,'launcher-root');
 const fake=join(trusted,'claude-exits-for-postflight.sh');
 writeFileSync(fake,[
  '#!/bin/sh',
  'while [ "$#" -gt 0 ]; do',
  '  if [ "$1" = "--settings" ]; then',
  '    shift',
  '    dirname "$1" > '+JSON.stringify(rootMarker),
  '    break',
  '  fi',
  '  shift',
  'done',
  'exit 0',
  '',
 ].join('\n'),{mode:0o755});
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'slow-postflight',
  argv:['/bin/sh','-c',[
   'printf started > '+JSON.stringify(postflightStarted),
   '(sleep 2; printf late > '+JSON.stringify(late)+') </dev/null >/dev/null 2>&1 &',
   'wait',
  ].join('\n')],
  timeoutMs:10000,
 }]}));
 const auditDir=join(trusted,'audit');
 const launcherArgs=[
  cli,'--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','8000',
 ].map(s=>JSON.stringify(s)).join(' ');
 const script=[
  JSON.stringify(process.execPath)+' '+launcherArgs+' >/dev/null 2>&1 &',
  'launcher_pid=$!',
  'n=0',
  'while [ ! -e '+JSON.stringify(postflightStarted)+' ] && [ "$n" -lt 250 ]; do sleep 0.02; n=$((n+1)); done',
  'if [ ! -e '+JSON.stringify(postflightStarted)+' ]; then kill -TERM "$launcher_pid" 2>/dev/null || :; wait "$launcher_pid" 2>/dev/null || :; exit 3; fi',
  'kill -'+signal+' "$launcher_pid"',
  'wait "$launcher_pid" 2>/dev/null || :',
  'sleep 2.3',
 ].join('\n');
 let launcherRoot;
 try {
  const r=spawnSync('/bin/sh',['-c',script],{encoding:'utf8',timeout:14000});
  assert.equal(r.status,0,r.stderr||r.stdout);
  assert.equal(readFileSync(postflightStarted,'utf8'),'started');
  assert.equal(existsSync(late),false,'postflight descendants must stop after parent signal');
  assert.equal(readdirSync(auditDir).filter(f=>f.endsWith('.json')).length,0,'interrupted postflight must not publish an accepted audit');
  launcherRoot=readFileSync(rootMarker,'utf8').trim();
  assert.match(launcherRoot,/^\/private\/tmp\/agentgate-protected-[^/]+$/);
  assert.equal(existsSync(launcherRoot),false,'interrupted parent must clean temporary Hook settings and Seatbelt profile');
 } finally {
  if (!launcherRoot && existsSync(rootMarker)) launcherRoot=readFileSync(rootMarker,'utf8').trim();
  if (launcherRoot?.startsWith('/private/tmp/agentgate-protected-')) rmSync(launcherRoot,{recursive:true,force:true});
 }
}));
}

test('invalid check schemas fail before executing a model', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const invoked=join(workspace,'model-invoked');
 const fake=join(trusted,'model-must-not-run.sh');
 writeFileSync(fake,'#!/bin/sh\nprintf invoked > '+JSON.stringify(invoked)+'\nexit 0\n',{mode:0o755});
 for (const invalid of [
  'null','{}','{"checks":[]}','{"checks":[{}]}',
  '{"checks":[{"argv":[]}]}','{"checks":[{"argv":[42]}]}',
  '{"checks":[{"name":"dup","argv":["/usr/bin/true"]},{"name":"dup","argv":["/usr/bin/true"]}]}',
  '{"checks":[{"name":"  ","argv":["/usr/bin/true"]}]}',
  '{"checks":[{"name":42,"argv":["/usr/bin/true"]}]}',
 ]) {
  writeFileSync(contract,invalid);
  const r=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',join(trusted,'audit'),
   '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','3000'],
   {encoding:'utf8',timeout:6000});
  assert.equal(r.status,2,'rejected schema must not launch a model: '+invalid+'\n'+r.stderr);
  assert.match(r.stderr,/Invalid trusted verification contract/);
  assert.equal(existsSync(invoked),false,'invalid contract must not reach billed model execution');
 }
}));

test('postflight verifier killed mid-check cannot produce accepted audit', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const fake=join(trusted,'claude-exits-cleanly.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'kill-verifier-before-report',argv:['/bin/sh','-c','kill -KILL "$PPID"'],
 }]}));
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000'
 ],{encoding:'utf8',timeout:10000});
 assert.equal(r.status,2,r.stderr);
 const audits=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(audits.length,1,'failed verification still records an explicit rejected audit');
 const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
 assert.equal(audit.accepted,false);
 assert.equal(audit.status,'UNKNOWN');
 assert.match(audit.reason,/Invalid independent verification result/);
}));

test('oversized verifier report is bounded and never accepted', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const fake=join(trusted,'claude-exits-cleanly.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 // Name is not a raw payload to persist: it is intentionally larger than
 // the trusted parent's 1 MiB postflight protocol limit.
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'x'.repeat(1_100_000),argv:['/usr/bin/true'],
 }]}));
 const auditDir=join(trusted,'audit');
 const r=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000'
 ],{encoding:'utf8',timeout:12000});
 assert.equal(r.status,2,r.stderr.slice(-500));
 const audits=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(audits.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
 assert.equal(audit.accepted,false);
 assert.equal(audit.status,'UNKNOWN');
 assert.match(audit.reason,/output exceeded size cap/);
}));

test('postflight rejects VERIFIED without declared check evidence', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // Protocol integrity only. Swap a verifier in an isolated test copy, never
 // change the real trusted agentgate.mjs or protected-runner.mjs.
 const isolated=join(trusted,'isolated-verifier');
 mkdirSync(isolated);
 const copy=join(isolated,'protected-runner.mjs');
 copyFileSync(cli,copy);
 const stub=join(isolated,'agentgate.mjs');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const failedCheck={argv:[process.execPath,'-e','process.exit(0)'],
   passed:false,exitCode:0,timedOut:false,error:null};
 const unverifiedReports={
  missing_check_data:{status:'VERIFIED'},
  failed_check_claimed_verified:{schemaVersion:1,status:'VERIFIED',checks:[failedCheck]},
  unrelated_check_claimed_verified:{schemaVersion:1,status:'VERIFIED',checks:[
   {...failedCheck,argv:['/usr/bin/true'],passed:true},
  ]},
  signal_killed_check_claimed_verified:{schemaVersion:1,status:'VERIFIED',checks:[
   {name:'valid',argv:[process.execPath,'-e','process.exit(0)'],passed:true,exitCode:0,signal:'SIGKILL',timedOut:false,error:null},
  ]},
 };
 for(const [name,report] of Object.entries(unverifiedReports)){
  writeFileSync(stub,'process.stdout.write('+JSON.stringify(JSON.stringify(report))+');\n');
  const auditDir=join(trusted,'audit-'+name);
  const r=spawnSync(process.execPath,[copy,
    '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
    '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000'
  ],{encoding:'utf8',timeout:8000});
  assert.equal(r.status,2,name+': malformed VERIFIED must fail closed: '+r.stderr);
  const audits=readdirSync(auditDir).filter(file=>file.endsWith('.json'));
  assert.equal(audits.length,1,name+': expected one parent-owned rejected audit');
  const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
  assert.equal(audit.accepted,false,name);
  assert.equal(audit.status,'UNKNOWN',name);
  assert.match(audit.reason,/Invalid independent verification result/,name);
 }
}));

test('protected postflight rejects malformed FAILED and UNKNOWN verifier reports', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const isolated=join(trusted,'isolated-rejected-verifier');mkdirSync(isolated);
 const copy=join(isolated,'protected-runner.mjs');copyFileSync(cli,copy);
 const stub=join(isolated,'agentgate.mjs');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 for(const scenario of [
  {name:'failed-null-check',status:'FAILED',id:'run-123',checks:[null],code:1},
  {name:'unknown-numeric-check',status:'UNKNOWN',id:'run-124',checks:[42],code:2},
  {name:'failed-blank-id',status:'FAILED',id:' ',checks:[],code:1},
  {name:'failed-all-pass',status:'FAILED',id:'run-125',checks:[{name:'valid',argv:[process.execPath,'-e','process.exit(0)'],passed:true,exitCode:0,signal:null,timedOut:false,error:null}],code:1},
  {name:'unknown-all-pass',status:'UNKNOWN',id:'run-126',checks:[{name:'valid',argv:[process.execPath,'-e','process.exit(0)'],passed:true,exitCode:0,signal:null,timedOut:false,error:null}],code:2},
  {name:'failed-timeout',status:'FAILED',id:'run-127',checks:[{name:'valid',argv:[process.execPath,'-e','process.exit(0)'],passed:false,exitCode:null,signal:null,timedOut:true,error:null}],code:1},
  // A well-formed FAILED/UNKNOWN report must not misrepresent which trusted check ran.
  {name:'failed-unrelated-check',status:'FAILED',id:'run-128',checks:[{name:'unrelated',argv:['/usr/bin/false'],passed:false,exitCode:1,signal:null,timedOut:false,error:null}],code:1},
  {name:'unknown-unrelated-check',status:'UNKNOWN',id:'run-129',checks:[{name:'unrelated',argv:['/usr/bin/false'],passed:false,exitCode:null,signal:null,timedOut:false,error:'ENOENT'}],code:2},
 ]){
  const report={schemaVersion:1,id:scenario.id,startedAt:new Date().toISOString(),
   finishedAt:new Date().toISOString(),status:scenario.status,checks:scenario.checks};
  writeFileSync(stub,'process.stdout.write('+JSON.stringify(JSON.stringify(report))+');process.exitCode='+scenario.code+';\n');
  const auditDir=join(trusted,'audit-'+scenario.name);
  const run=spawnSync(process.execPath,[copy,'--workspace',workspace,'--contract',contract,
   '--audit-dir',auditDir,'--claude',fake,'--prompt','READY',
   '--max-turns','1','--model-timeout-ms','6000'],{encoding:'utf8',timeout:8000});
  assert.equal(run.status,2,scenario.name+': must return UNKNOWN (not a trusted rejected report)');
  const auditFiles=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
  assert.equal(auditFiles.length,1,scenario.name);
  const audit=JSON.parse(readFileSync(join(auditDir,auditFiles[0]),'utf8'));
  assert.equal(audit.accepted,false,scenario.name);
  assert.equal(audit.status,'UNKNOWN',scenario.name);
  assert.equal(audit.verification,null,scenario.name);
  assert.match(audit.reason,/Invalid independent verification result/,scenario.name);
 }
}));

test('postflight rejects rejected-state timestamps outside the observed run', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // A rejected audit must not claim that its evidence was observed in 2020 or
 // 2099. Use a disposable isolated verifier so production bytes are untouched.
 const isolated=join(trusted,'isolated-time-verifier');mkdirSync(isolated);
 const copy=join(isolated,'protected-runner.mjs');copyFileSync(cli,copy);
 const stub=join(isolated,'agentgate.mjs');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const argv=[process.execPath,'-e','process.exit(0)'];
 const scenarios=[
  {name:'future-failed',status:'FAILED',code:1,exitCode:1,error:null,
   start:'2099-01-01T00:00:00.000Z',end:'2099-01-01T00:00:01.000Z'},
  {name:'stale-unknown',status:'UNKNOWN',code:2,exitCode:null,error:'ENOENT',
   start:'2020-01-01T00:00:00.000Z',end:'2020-01-01T00:00:01.000Z'},
  {name:'current-failed',status:'FAILED',code:1,exitCode:1,error:null,
   start:new Date().toISOString(),end:new Date().toISOString(),valid:true},
  {name:'current-unknown',status:'UNKNOWN',code:2,exitCode:null,error:'ENOENT',
   start:new Date().toISOString(),end:new Date().toISOString(),valid:true},
 ];
 for(const item of scenarios){
  const report={schemaVersion:1,id:'run-'+item.name,status:item.status,
   startedAt:item.start,finishedAt:item.end,
   checks:[{name:'valid',argv,passed:false,exitCode:item.exitCode,
    signal:null,timedOut:false,error:item.error}]};
  writeFileSync(stub,'process.stdout.write('+JSON.stringify(JSON.stringify(report))+');process.exitCode='+item.code+';\n');
  const auditDir=join(trusted,'audit-'+item.name);
  const run=spawnSync(process.execPath,[copy,'--workspace',workspace,
   '--contract',contract,'--audit-dir',auditDir,'--claude',fake,
   '--prompt','READY','--max-turns','1','--model-timeout-ms','6000'],
   {encoding:'utf8',timeout:8000});
  assert.equal(run.status,2,item.name+': should reject inconsistent chronology');
  const auditFiles=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
  assert.equal(auditFiles.length,1,item.name);
  const audit=JSON.parse(readFileSync(join(auditDir,auditFiles[0]),'utf8'));
  assert.equal(audit.accepted,false,item.name);
  assert.equal(audit.status,item.valid?item.status:'UNKNOWN',item.name);
  if(item.valid){
   assert.equal(audit.verification?.id,report.id,item.name);
   assert.equal(audit.reason,null,item.name);
  }else{
   assert.equal(audit.verification,null,item.name);
   assert.match(audit.reason,/Invalid independent verification result/,item.name);
  }
 }
}));

test('postflight rejects duplicate, swapped or missing check identities', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // Both declared commands intentionally have identical argv. Count/argv checks
 // alone cannot distinguish a duplicate check result from the second check.
 const argv=[process.execPath,'-e','process.exit(0)'];
 writeFileSync(contract,JSON.stringify({checks:[
  {name:'unit-tests',argv},{name:'lint',argv},
 ]}));
 const isolated=join(trusted,'isolated-verifier');mkdirSync(isolated);
 const copy=join(isolated,'protected-runner.mjs');copyFileSync(cli,copy);
 const stub=join(isolated,'agentgate.mjs');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const passed=name=>({name,argv,exitCode:0,signal:null,timedOut:false,error:null,passed:true,stdout:'',stderr:''});
 const cases=[
  {name:'duplicate',checks:[passed('unit-tests'),passed('unit-tests')],accepted:false},
  {name:'swapped',checks:[passed('lint'),passed('unit-tests')],accepted:false},
  {name:'missing-name',checks:[{...passed('unit-tests'),name:undefined},passed('lint')],accepted:false},
  {name:'partial',checks:[passed('unit-tests')],accepted:false},
  {name:'missing-audit-id',checks:[passed('unit-tests'),passed('lint')],dropField:'id',accepted:false},
  {name:'missing-start-time',checks:[passed('unit-tests'),passed('lint')],dropField:'startedAt',accepted:false},
  {name:'missing-end-time',checks:[passed('unit-tests'),passed('lint')],dropField:'finishedAt',accepted:false},
  {name:'empty-audit-id',checks:[passed('unit-tests'),passed('lint')],field:'id',value:' ',accepted:false},
  {name:'invalid-start-time',checks:[passed('unit-tests'),passed('lint')],field:'startedAt',value:'not-a-date',accepted:false},
  {name:'reversed-audit-time',checks:[passed('unit-tests'),passed('lint')],field:'startedAt',value:'2099-01-01T00:00:00.000Z',accepted:false},
  {name:'future-audit-interval',checks:[passed('unit-tests'),passed('lint')],startTime:'2099-01-01T00:00:00.000Z',endTime:'2099-01-01T00:00:01.000Z',accepted:false},
  {name:'stale-audit-interval',checks:[passed('unit-tests'),passed('lint')],startTime:'2020-01-01T00:00:00.000Z',endTime:'2020-01-01T00:00:01.000Z',accepted:false},
  {name:'complete',checks:[passed('unit-tests'),passed('lint')],accepted:true},
 ];
 for(const scenario of cases) {
  const report={schemaVersion:1,id:'trial-'+scenario.name,startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),status:'VERIFIED',checks:scenario.checks};
  if(scenario.dropField)delete report[scenario.dropField];
  if(scenario.field)report[scenario.field]=scenario.value;
  if(scenario.startTime)report.startedAt=scenario.startTime;
  if(scenario.endTime)report.finishedAt=scenario.endTime;
  writeFileSync(stub,'process.stdout.write('+JSON.stringify(JSON.stringify(report))+');\n');
  const auditDir=join(trusted,'audit-'+scenario.name);
  const result=spawnSync(process.execPath,[copy,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000'],
   {encoding:'utf8',timeout:8000});
  assert.equal(result.status,scenario.accepted?0:2,scenario.name+': '+result.stderr);
  const audits=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
  assert.equal(audits.length,1,scenario.name);
  const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
  assert.equal(audit.accepted,scenario.accepted,scenario.name);
 }
}));

test('postflight uses a pinned private contract snapshot', {skip:SKIP},async()=> {
 const root=mkdtempSync('/private/tmp/agentgate-runner-test-');
 const workspace=join(root,'workspace'),trusted=join(root,'trusted');
 mkdirSync(workspace);mkdirSync(trusted);
 const contract=join(trusted,'policy.json');
 const argv=[process.execPath,'-e','process.exit(0)'];
 writeFileSync(contract,JSON.stringify({checks:[{name:'original',argv}]}));
 const ctx=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'READY',dryRun:true});
 try {
  // Model-side contract mutation is not permitted by the sandbox, but a
  // concurrent trusted process could change the on-disk policy mid-run.
  writeFileSync(contract,JSON.stringify({checks:[{name:'changed',argv:[
   process.execPath,'-e','process.exit(1)']}]}));
  const postflight=await runPostflight(ctx,{...process.env,TMPDIR:ctx.scratch+'/'});
  assert.equal(postflight.status,'VERIFIED',
   'postflight must execute the originally captured trusted snapshot');
  assert.equal(postflight.report.checks[0].name,'original');
 }finally{rmSync(ctx.root,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('postflight pins verifier bytes against a prepare-to-execute file swap', {skip:SKIP},async()=>{
 // Protocol test in a disposable launcher installation: changing a trusted
 // source file after prepare must not change the verifier that actually runs.
 const root=mkdtempSync('/private/tmp/agentgate-runner-test-');
 const workspace=join(root,'workspace'),trusted=join(root,'trusted');
 const isolated=join(trusted,'isolated');
 mkdirSync(workspace);mkdirSync(trusted);mkdirSync(isolated);
 const launcher=join(isolated,'protected-runner.mjs');
 const verifier=join(isolated,'agentgate.mjs');
 copyFileSync(cli,launcher);
 copyFileSync(gate,verifier);
 const argv=[process.execPath,'-e','process.exit(1)'];
 const contract=join(trusted,'policy.json');
 writeFileSync(contract,JSON.stringify({checks:[{name:'must-fail',argv}]}));
 const module=await import(pathToFileURL(launcher).href);
 const ctx=module.prepare({workspace,contract,auditDir:join(trusted,'audit'),
  prompt:'READY',dryRun:true});
 try {
  const forged={schemaVersion:1,status:'VERIFIED',checks:[{
   name:'must-fail',argv,passed:true,exitCode:0,timedOut:false,error:null,
  }]};
  writeFileSync(verifier,'process.stdout.write('+JSON.stringify(JSON.stringify(forged))+');\n');
  assert.equal(spawnSync(process.execPath,['--check',verifier],{encoding:'utf8'}).status,0,
   'the replacement verifier must be syntactically valid');
  const report=await module.runPostflight(ctx,{...process.env,TMPDIR:ctx.scratch+'/'});
  assert.equal(report.status,'FAILED',
   'the independently executed original failing check must win over a forged replacement');
  assert.equal(report.exitCode,1);
  assert.equal(report.report.checks[0].passed,false);
 }finally{rmSync(ctx.root,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('parent audit rejects on-disk contract changes after snapshot capture', {skip:SKIP},async()=>{
 const root=mkdtempSync('/private/tmp/agentgate-runner-test-');
 const workspace=join(root,'workspace'),trusted=join(root,'trusted');
 mkdirSync(workspace);mkdirSync(trusted);
 const contract=join(trusted,'policy.json');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const initial={checks:[{name:'original',argv:[process.execPath,'-e','process.exit(0)']}]};
 writeFileSync(contract,JSON.stringify(initial));
 const ctx=prepare({workspace,contract,claude:fake,auditDir:join(trusted,'audit'),
  prompt:'READY',maxTurns:1,budget:0.2,modelTimeoutMs:6000,dryRun:false});
 try {
  // An external trusted actor changed the source after capture. The snapshot
  // is pinned, but the parent must still refuse acceptance of a changed source.
  writeFileSync(contract,JSON.stringify({checks:[
   {name:'changed',argv:[process.execPath,'-e','process.exit(1)']},
  ]}));
  const exitCode=await execute(ctx);
  assert.equal(exitCode,2);
  const audit=JSON.parse(readFileSync(ctx.auditFile,'utf8'));
  assert.equal(audit.accepted,false);
  assert.equal(audit.status,'UNKNOWN');
  assert.match(audit.reason,/Authoritative contract changed during session/);
  assert.equal(audit.contractSha256,ctx.contractDigest);
 }finally{rmSync(ctx.root,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('trusted postflight parses only after full pipe close, including delayed suffix', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // Protocol-only fixture: a synthetic verifier emits a fully valid-looking
 // VERIFIED report, exits 0, but a detached inheritor holds its stdout pipe
 // open and adds bytes 300ms later. A malformed tail must overturn VERIFIED.
 // A whitespace tail must retain VERIFIED, proving both rejection and success.
 const isolated=join(trusted,'isolated-verifier');
 mkdirSync(isolated);
 const copy=join(isolated,'protected-runner.mjs');
 copyFileSync(cli,copy);
 const stub=join(isolated,'agentgate.mjs');
 const fake=join(trusted,'claude-pass.sh');
 writeFileSync(fake,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const validReport={schemaVersion:1,id:'test-pipe-close',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),status:'VERIFIED',checks:[{
  name:'valid',argv:[process.execPath,'-e','process.exit(0)'],
  exitCode:0,signal:null,timedOut:false,error:null,passed:true,stdout:'',stderr:'',
 }]};
 for(const scenario of [
  {name:'malformed-tail',suffix:'NOT_A_VALID_JSON_SUFFIX',exit:2,status:'UNKNOWN',accepted:false},
  {name:'whitespace-tail',suffix:' \n\t',exit:0,status:'VERIFIED',accepted:true},
 ]){
  const lateScript='setTimeout(()=>process.stdout.write('+
    JSON.stringify(scenario.suffix)+'),300)';
  writeFileSync(stub,[
   "import {spawn} from 'node:child_process';",
   "const child=spawn(process.execPath,['-e',"+JSON.stringify(lateScript)+
     "],{detached:true,stdio:['ignore',process.stdout,'ignore']});",
   "child.unref();",
   'process.stdout.write('+JSON.stringify(JSON.stringify(validReport))+');',
  ].join('\n')+'\n');
  const auditDir=join(trusted,'audit-'+scenario.name);
  const r=spawnSync(process.execPath,[copy,
    '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
    '--claude',fake,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000'
  ],{encoding:'utf8',timeout:8000});
  assert.equal(r.status,scenario.exit,scenario.name+': unexpected result: '+r.stderr);
  const audits=readdirSync(auditDir).filter(name=>name.endsWith('.json'));
  assert.equal(audits.length,1,scenario.name+': must create one parent-owned audit');
  const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
  assert.equal(audit.accepted,scenario.accepted,scenario.name);
  assert.equal(audit.status,scenario.status,scenario.name);
  if (!scenario.accepted) assert.match(audit.reason,/Invalid independent verification result/);
  assert.ok(audit.timings.postflightDurationMs>=200,
    scenario.name+': must wait for delayed pipe suffix before parsing');
 }
}));

// Security characterization, not a passing containment claim. These tests
// prove that a child starting a new session can write AFTER an accepted audit.
// A child signals readiness, then waits for the test to release it ONLY AFTER
// the trusted audit is accepted. No timing-based assumptions determine ordering.
function waitForTrialFile(file, timeoutMs=5000) {
 const sleeper=new Int32Array(new SharedArrayBuffer(4));
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline) {
  if(existsSync(file))return;
  Atomics.wait(sleeper,0,0,20);
 }
 assert.fail('Timed out waiting for isolated test marker: '+file);
}
function detachedWorkerCode(ready,release,late,value) {
 return [
  "const fs=require('node:fs');",
  'fs.writeFileSync('+JSON.stringify(ready)+',"ready");',
  'const timer=setInterval(()=>{if(fs.existsSync('+JSON.stringify(release)+')){'+
    'clearInterval(timer);fs.writeFileSync('+JSON.stringify(late)+','+JSON.stringify(value)+');process.exit(0);}},20);',
  'setTimeout(()=>process.exit(4),6000).unref();',
 ].join('\n');
}

test('KNOWN LIMITATION: model can weaken workspace check implementation before read-only postflight', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 // The contract and verifier are pinned outside the workspace, but a declared
 // check can still load its implementation from a model-writable workspace.
 // This demonstrates a real false-positive acceptance, NOT a security PASS.
 const implementation=join(workspace,'independent-check.cjs');
 writeFileSync(implementation,'process.exit(1);\n');
 const argv=[process.execPath,implementation];
 writeFileSync(contract,JSON.stringify({checks:[{name:'immutable-intent',argv}]}));
 const before=spawnSync(process.execPath,[implementation],{cwd:workspace,encoding:'utf8',timeout:3000});
 assert.equal(before.status,1,'the original independently defined check must fail');
 const fake=join(trusted,'mock-weaken-check.sh');
 writeFileSync(fake,'#!/bin/sh\nprintf "process.exit(0);\\n" > '+JSON.stringify(implementation)+'\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const run=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1','--postflight-read-only',
   '--model-timeout-ms','6000',
 ],{encoding:'utf8',timeout:10000});
 assert.equal(run.status,0,run.stderr);
 const audits=readdirSync(auditDir).filter(name=>name.endsWith('.json'));
 assert.equal(audits.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
 assert.equal(readFileSync(implementation,'utf8'),'process.exit(0);\n');
 assert.equal(audit.status,'VERIFIED');
 assert.equal(audit.accepted,true,'known weakness: a weakened local check passes');
 assert.equal(audit.directPostflightWorkspaceWritesAllowed,false,
   'read-only postflight cannot protect a check changed earlier by the model');
 assert.equal(audit.declaredCheckImplementationsPinned,false,
   'the trusted audit must explicitly disclose that check implementation bytes are not pinned');
 assert.match(run.stderr,/check implementation inputs NOT pinned/,
   'the live success result must disclose that check implementation integrity was not established');
 // Positive control: the independent check implementation stays outside the
 // writable workspace and catches that exact modification.
 const trustedCheck=join(trusted,'independent-check.cjs');
 writeFileSync(trustedCheck,'const fs=require("node:fs");'+
   'if(fs.readFileSync('+JSON.stringify(implementation)+',"utf8")!=='+
   JSON.stringify('process.exit(1);\n')+')process.exitCode=1;\n');
 writeFileSync(contract,JSON.stringify({checks:[{
   name:'trusted-assertion',argv:[process.execPath,trustedCheck],
 }]}));
 const secondAuditDir=join(trusted,'audit-trusted');
 const protectedRun=spawnSync(process.execPath,[cli,
   '--workspace',workspace,'--contract',contract,'--audit-dir',secondAuditDir,
   '--claude',fake,'--prompt','READY','--max-turns','1','--postflight-read-only',
   '--model-timeout-ms','6000',
 ],{encoding:'utf8',timeout:10000});
 assert.equal(protectedRun.status,2,'a trusted assertion outside the workspace must block tampered check code');
 const secondFiles=readdirSync(secondAuditDir).filter(name=>name.endsWith('.json'));
 assert.equal(secondFiles.length,1);
 const secondAudit=JSON.parse(readFileSync(join(secondAuditDir,secondFiles[0]),'utf8'));
 assert.equal(secondAudit.accepted,false);
 assert.equal(secondAudit.status,'FAILED');
 assert.equal(secondAudit.verification?.checks?.[0]?.exitCode,1);
}));

test('KNOWN LIMITATION: detached model descendant can write after accepted audit', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const ready=join(workspace,'detached-model-ready');
 const release=join(workspace,'detached-model-release');
 const late=join(workspace,'detached-model-late-write');
 const worker=join(trusted,'detached-model-worker.cjs');
 writeFileSync(worker,detachedWorkerCode(ready,release,late,'detached-model'));
 const spawner=join(trusted,'detached-model-spawner.cjs');
 writeFileSync(spawner,[
  "const {spawn}=require('node:child_process');",
  'const child=spawn('+JSON.stringify(process.execPath)+',['+JSON.stringify(worker)+'],{detached:true,stdio:"ignore"});',
  'child.unref();',
 ].join('\n')+'\n');
 const mock=join(trusted,'mock-detached-model.sh');
 writeFileSync(mock,'#!/bin/sh\nexec '+JSON.stringify(process.execPath)+' '+JSON.stringify(spawner)+'\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const result=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000',
 ],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);
 const audits=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(audits.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
 assert.equal(audit.accepted,true,'audit currently accepts declared checks, not descendant quiescence');
 assert.equal(audit.workspaceQuiescenceEstablished,false,'audit must disclose that escaped writers were not ruled out');
 assert.equal(audit.descendantContainment,'process-group-best-effort');
 waitForTrialFile(ready);
 assert.equal(existsSync(late),false,'worker is gated until after audit acceptance');
 writeFileSync(release,'release');
 waitForTrialFile(late);
 assert.equal(readFileSync(late,'utf8'),'detached-model',
  'known weakness: independently detached child writes after accepted audit');
}));

test('KNOWN LIMITATION: detached postflight check can write after accepted audit', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const ready=join(workspace,'detached-postflight-ready');
 const release=join(workspace,'detached-postflight-release');
 const late=join(workspace,'detached-postflight-late-write');
 const worker=join(trusted,'detached-postflight-worker.cjs');
 writeFileSync(worker,detachedWorkerCode(ready,release,late,'detached-postflight'));
 const code=[
  "const {spawn}=require('node:child_process');",
  'const child=spawn('+JSON.stringify(process.execPath)+',['+JSON.stringify(worker)+'],{detached:true,stdio:"ignore"});',
  'child.unref();',
 ].join('\n');
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'spawns-detached',argv:[process.execPath,'-e',code],
 }]}));
 const mock=join(trusted,'mock-claude-pass.sh');
 writeFileSync(mock,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const result=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--model-timeout-ms','6000',
 ],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);
 const audits=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(audits.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,audits[0]),'utf8'));
 assert.equal(audit.accepted,true);
 assert.equal(audit.workspaceQuiescenceEstablished,false);
 waitForTrialFile(ready);
 assert.equal(existsSync(late),false,'worker is gated until after audit acceptance');
 writeFileSync(release,'release');
 waitForTrialFile(late);
 assert.equal(readFileSync(late,'utf8'),'detached-postflight',
  'known weakness: child with a new process group outlives the postflight');
}));


test('read-only postflight uses a separate profile and preserves read-only checks', {skip:SKIP},async()=>withTrial(async({workspace,contract,trusted})=>{
 const config=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'test',maxTurns:1,budget:0.2,dryRun:true,postflightReadOnly:true});
 try{
  assert.equal(config.postflightReadOnly,true);
  assert.notEqual(config.postflightProfile,config.sandboxProfile);
  const modelPolicy=readFileSync(config.sandboxProfile,'utf8');
  const verifierPolicy=readFileSync(config.postflightProfile,'utf8');
  assert.ok(modelPolicy.includes('(subpath '+JSON.stringify(workspace)+')'));
  assert.ok(!verifierPolicy.includes('(allow file-write* (subpath '+JSON.stringify(workspace)+'))'));
  const verified=await runPostflight(config,{...process.env,TMPDIR:config.scratch+'/'});
  assert.equal(verified.status,'VERIFIED',verified.reason);
 }finally{rmSync(config.root,{recursive:true,force:true});}
}));

test('read-only postflight denies check workspace mutations', {skip:SKIP},async()=>withTrial(async({workspace,contract,trusted})=>{
 const marker=join(workspace,'verifier-attempted-write');
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'attempt-workspace-write',
  argv:[process.execPath,'-e','require("node:fs").writeFileSync('+JSON.stringify(marker)+',"unsafe")'],
 }]}));
 const config=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'test',maxTurns:1,budget:0.2,dryRun:true,postflightReadOnly:true});
 try{
  const result=await runPostflight(config,{...process.env,TMPDIR:config.scratch+'/'});
  assert.notEqual(result.status,'VERIFIED');
  assert.equal(existsSync(marker),false,'verification writes must be blocked by its sandbox');
 }finally{rmSync(config.root,{recursive:true,force:true});}
}));


test('read-only postflight CLI accepts read checks while model writes workspace', {skip:SKIP},()=>withTrial(({workspace,contract,trusted})=>{
 const marker=join(workspace,'model-created.txt');
 writeFileSync(contract,JSON.stringify({checks:[{
  name:'read-model-result',
  argv:[process.execPath,'-e','require("node:fs").readFileSync('+JSON.stringify(marker)+',"utf8").includes("ready") || process.exit(1)'],
 }]}));
 const mock=join(trusted,'model-writes.sh');
 writeFileSync(mock,'#!/bin/sh\n'+
  'printf ready > '+JSON.stringify(marker)+'\nexit 0\n',{mode:0o755});
 const auditDir=join(trusted,'audit');
 const result=spawnSync(process.execPath,[cli,
  '--workspace',workspace,'--contract',contract,'--audit-dir',auditDir,
  '--claude',mock,'--prompt','READY','--max-turns','1','--postflight-read-only',
 ],{encoding:'utf8',timeout:12000});
 assert.equal(result.status,0,result.stderr);
 const auditFiles=readdirSync(auditDir).filter(f=>f.endsWith('.json'));
 assert.equal(auditFiles.length,1);
 const audit=JSON.parse(readFileSync(join(auditDir,auditFiles[0]),'utf8'));
 assert.equal(audit.accepted,true);
 assert.equal(audit.directPostflightWorkspaceWritesAllowed,false);
 assert.equal(audit.workspaceQuiescenceEstablished,false,'read-only postflight does not contain model children');
 assert.equal(readFileSync(marker,'utf8'),'ready');
}));

test('read-only postflight prevents a detached checker from writing after acceptance', {skip:SKIP},async()=>withTrial(async({workspace,contract,trusted})=>{
 const late=join(workspace,'checker-late-write');
 const worker=join(trusted,'checker-detached.cjs');
 writeFileSync(worker,[
  "const fs=require('node:fs');",
  "const path=require('node:path');",
  "const scratch=process.env.TMPDIR;",
  'const ready=path.join(scratch,"checker-ready");',
  'const release=path.join(scratch,"checker-release");',
  'const outcome=path.join(scratch,"checker-outcome");',
  'fs.writeFileSync(ready,"ready");',
  'const t=setInterval(()=>{if(fs.existsSync(release)){',
  ' clearInterval(t);',
  ' try{fs.writeFileSync('+JSON.stringify(late)+',"escape");',
  ' fs.writeFileSync(outcome,"UNEXPECTED_WRITE");',
  ' }catch(e){fs.writeFileSync(outcome,e.code);}',
  ' process.exit(0);',
  '}},20);',
  'setTimeout(()=>process.exit(4),5000).unref();',
 ].join('\n'));
 const code=[
  'const {spawn}=require("node:child_process");',
  'const worker=spawn('+JSON.stringify(process.execPath)+',['+JSON.stringify(worker)+'],{detached:true,stdio:"ignore"});',
  'worker.unref();',
 ].join('\n');
 writeFileSync(contract,JSON.stringify({checks:[{name:'detached-readonly',argv:[process.execPath,'-e',code]}]}));
 const config=prepare({workspace,contract,auditDir:join(trusted,'audit'),prompt:'test',maxTurns:1,budget:0.2,dryRun:true,postflightReadOnly:true});
 try{
  const ready=join(config.scratch,'checker-ready');
  const release=join(config.scratch,'checker-release');
  const outcome=join(config.scratch,'checker-outcome');
  const result=await runPostflight(config,{...process.env,TMPDIR:config.scratch+'/'});
  assert.equal(result.status,'VERIFIED',result.reason);
  waitForTrialFile(ready);
  assert.equal(existsSync(late),false);
  writeFileSync(release,'go');
  waitForTrialFile(outcome);
  assert.equal(readFileSync(outcome,'utf8'),'EPERM','detached checker inherited read-only policy');
  assert.equal(existsSync(late),false,'detached checker must not mutate workspace');
 }finally{rmSync(config.root,{recursive:true,force:true});}
}));

test('model timeout option rejects invalid or unbounded values', {skip:SKIP},()=>withTrial(({workspace,contract})=>{
 for(const bad of ['0','-1','abc','3600001','1.5']){
   const r=spawnSync(process.execPath,[cli,
    '--workspace',workspace,'--contract',contract,'--prompt','READY',
    '--model-timeout-ms',bad,'--dry-run'],{encoding:'utf8',timeout:5000});
   assert.equal(r.status,2,bad);
   assert.match(r.stderr,/model-timeout-ms/);
 }
}));

test('packaged offline self-test runs without Claude login or model usage', {skip:SKIP},()=>{
 const result=spawnSync(process.execPath,[cli,'--self-test'],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);
 const output=JSON.parse(result.stdout);
 assert.equal(output.result,'PASS');
 assert.equal(output.requiresClaudeLogin,false);
 assert.equal(output.usesModelAPI,false);
 // A passing offline smoke test is NOT independent security or release evidence.
 assert.equal(output.evidenceClass,'synthetic-offline-smoke');
 assert.equal(output.workspaceQuiescenceEstablished,false);
 assert.equal(output.descendantContainment,'process-group-best-effort');
 assert.equal(output.sufficientForRelease,false);
 assert.equal(output.checks.length,3);
 assert.ok(output.checks.every(t=>t.ok===true));
});
