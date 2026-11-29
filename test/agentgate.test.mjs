import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {check} from '../agentgate.mjs';
import {mkdtempSync,writeFileSync,rmSync,copyFileSync,readFileSync,symlinkSync,lstatSync,mkdirSync,readdirSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cliPath=fileURLToPath(new URL('../agentgate.mjs',import.meta.url));
test('pass -> VERIFIED',async()=>assert.equal((await check('examples/pass.json')).status,'VERIFIED'));
test('failure -> FAILED',async()=>assert.equal((await check('examples/fail.json')).status,'FAILED'));
test('missing contract -> UNKNOWN',async()=>assert.equal((await check('examples/missing.json')).status,'UNKNOWN'));
test('missing executable -> UNKNOWN',async()=>{const r=await check('examples/missing-command.json');assert.equal(r.status,'UNKNOWN')});


// A FIFO is not a JSON contract. Waiting for its writer would hang a Stop
// Hook before any declared check timeout can apply.
test('non-regular contract and its alias fail closed without a FIFO writer', {skip:process.platform==='win32',timeout:15000},()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-contract-fifo-'));
 try{
  const fifo=join(directory,'contract.fifo'),alias=join(directory,'alias.json');
  const mkfifo=spawnSync('mkfifo',[fifo],{encoding:'utf8',timeout:2000});
  assert.ifError(mkfifo.error);assert.equal(mkfifo.status,0,mkfifo.stderr);
  symlinkSync(fifo,alias);
  for(const path of [fifo,alias]){
   const audit=join(directory,'latest.json');
   const args=['verify','--contract',path,'--evidence',audit];
   const run=spawnSync(process.execPath,[cliPath,...args],{encoding:'utf8',timeout:2500,killSignal:'SIGKILL'});
   assert.ifError(run.error);assert.equal(run.status,2,run.stderr);
   const report=JSON.parse(run.stdout),saved=JSON.parse(readFileSync(audit,'utf8'));
   assert.equal(report.status,'UNKNOWN');assert.match(report.reason,/regular file/);
   assert.equal(report.evidenceWriteSucceeded,true);assert.equal(saved.id,report.id);
   assert.deepEqual(saved.checks,[]);
   const hook=spawnSync(process.execPath,[cliPath,...args,'--claude-hook'],{encoding:'utf8',timeout:2500,killSignal:'SIGKILL'});
   assert.ifError(hook.error);assert.equal(hook.status,0,hook.stderr);
   assert.equal(JSON.parse(hook.stdout).decision,'block');
   const current=JSON.parse(readFileSync(audit,'utf8'));
   assert.equal(current.status,'UNKNOWN');assert.notEqual(current.id,report.id);
  }
  const file=join(directory,'regular.json'),regularAlias=join(directory,'regular-alias.json');
  writeFileSync(file,JSON.stringify({checks:[{name:'pass',argv:[process.execPath,'-e','process.exit(0)']}]}));
  symlinkSync(file,regularAlias);
  const good=spawnSync(process.execPath,[cliPath,'verify','--contract',regularAlias],{encoding:'utf8',timeout:2500,killSignal:'SIGKILL'});
  assert.ifError(good.error);assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).status,'VERIFIED');
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('evidence marks silently truncated stdout and stderr without losing tail data',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-truncation-receipt-'));
 try{
  const file=join(directory,'contract.json');
  writeFileSync(file,JSON.stringify({checks:[
   {name:'large-output',argv:[process.execPath,'-e',`process.stdout.write('A'.repeat(17001));process.stderr.write('B'.repeat(18001));`]},
   {name:'small-output',argv:[process.execPath,'-e',`process.stdout.write('ok');process.stderr.write('note');`]},
   {name:'unicode-tail',argv:[process.execPath,'-e',`process.stdout.write('🚀'.repeat(8001)+'X');`]}
  ]}));
  const report=await check(file);
  assert.equal(report.status,'VERIFIED');
  assert.deepEqual(report.checks.map(c=>c.stdoutTruncated),[true,false,true]);
  assert.deepEqual(report.checks.map(c=>c.stderrTruncated),[true,false,false]);
  assert.equal(report.checks[0].stdout,'A'.repeat(16000));
  assert.equal(report.checks[0].stderr,'B'.repeat(16000));
  assert.equal(report.checks[1].stdout,'ok');
  assert.equal(report.checks[1].stderr,'note');
  assert.ok(report.checks[2].stdout.length<=16000);
  assert.ok(report.checks[2].stdout.startsWith('🚀'),'Keep complete Unicode scalar values at the truncation boundary');
  assert.ok(report.checks[2].stdout.endsWith('X'));
 }finally{rmSync(directory,{recursive:true,force:true});}
});
test('timeout -> UNKNOWN',async()=>{const r=await check('examples/timeout.json');assert.equal(r.status,'UNKNOWN')});

// The timeout result must not leave a directly spawned check running after a
// best-effort stop. This tests ONLY the direct child, not detached descendants.
test('timeout stops a direct check that ignores SIGTERM', {skip:process.platform==='win32',timeout:10000},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-stubborn-direct-child-'));
 let pid;
 try{
  const pidFile=join(directory,'check.pid'),contract=join(directory,'contract.json');
  const script=`const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);`;
  writeFileSync(contract,JSON.stringify({checks:[{name:'stubborn',argv:[process.execPath,'-e',script,pidFile],timeoutMs:600}]}));
  const report=await check(contract);
  pid=Number(readFileSync(pidFile,'utf8'));
  assert.equal(report.status,'UNKNOWN');
  assert.equal(report.checks[0].timedOut,true);
  let alive=true;
  try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')alive=false;else throw e}
  assert.equal(alive,false,'Direct child must be reaped after a timeout even when SIGTERM is ignored');
 }finally{
  if(pid){try{process.kill(pid,'SIGKILL')}catch{}}
  rmSync(directory,{recursive:true,force:true});
 }
});

// A signal means the declared check did not complete normally. It is not a
// deterministic test failure and must not be classified as FAILED.
test('signal-terminated check is UNKNOWN, with an explicit signal in evidence', {skip:process.platform==='win32'},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-signal-aborted-'));
 try{
  const contract=join(directory,'contract.json'),evidence=join(directory,'latest.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'interrupted',argv:[process.execPath,'-e',`process.kill(process.pid,'SIGTERM')`],timeoutMs:2000}]}));
  const result=await check(contract);
  assert.equal(result.status,'UNKNOWN','An interrupted check cannot be a known FAILED assertion');
  assert.equal(result.checks[0].signal,'SIGTERM');
  assert.equal(result.checks[0].passed,false);
  const cli=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{encoding:'utf8',timeout:6000});
  assert.equal(cli.status,2,'CLI must return UNKNOWN, not FAILED, after a signal');
  const consoleReport=JSON.parse(cli.stdout),saved=JSON.parse(readFileSync(evidence,'utf8'));
  assert.equal(consoleReport.status,'UNKNOWN');
  assert.equal(saved.status,'UNKNOWN');
  assert.equal(saved.id,consoleReport.id);
  assert.equal(saved.checks[0].signal,'SIGTERM');
  const hook=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--claude-hook'],{encoding:'utf8',timeout:6000});
  assert.equal(hook.status,0);
  assert.equal(JSON.parse(hook.stdout).decision,'block');
  assert.match(JSON.parse(hook.stdout).reason,/interrupted \(signal SIGTERM\)/);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('invalid contract shapes fail closed with UNKNOWN rather than an uncaught exception',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-contract-shape-'));
 try{
  const pass={name:'test',argv:[process.execPath,'-e','process.exit(0)']};
  const invalidCases=[
   ['null contract',null],
   ['missing checks',{}],
   ['null check',{checks:[null]}],
   ['primitive check',{checks:['bad']}],
   ['empty name',{checks:[{...pass,name:''}]}],
   ['non-string name',{checks:[{...pass,name:42}]}],
   ['repeated check name',{checks:[pass,{...pass}]}],
   ['repeated derived name',{checks:[{argv:pass.argv},{argv:pass.argv}]}],
  ];
  for(const [label,contract] of invalidCases){
   const file=join(directory,label.replaceAll(' ','-')+'.json');
   writeFileSync(file,JSON.stringify(contract));
   const result=await check(file);
   assert.equal(result.status,'UNKNOWN',label);
   assert.match(result.reason,/invalid/i,label);
   assert.deepEqual(result.checks,[],label);
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('preflight UNKNOWN reports keep a complete unique audit envelope',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-unknown-envelope-'));
 try{
  const file=join(directory,'contract.json');
  for(const input of [null,{checks:[null]},{checks:[{name:'same',argv:['ok']},{name:'same',argv:['ok']}]}]){
   writeFileSync(file,JSON.stringify(input));
   const a=await check(file),b=await check(file);
   for(const report of [a,b]){
    assert.equal(report.status,'UNKNOWN');
    assert.equal(report.schemaVersion,1);
    assert.match(report.id,/^[0-9a-f-]{36}$/i);
    assert.ok(!Number.isNaN(Date.parse(report.startedAt)));
    assert.ok(!Number.isNaN(Date.parse(report.finishedAt)));
    assert.deepEqual(report.checks,[]);
   }
   assert.notEqual(a.id,b.id,'An UNKNOWN run must have a fresh audit identity');
  }
  const missing=await check(join(directory,'missing.json'));
  assert.equal(missing.status,'UNKNOWN');
  assert.equal(missing.schemaVersion,1);
  assert.ok(missing.id && missing.finishedAt);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('reused evidence path replaces older VERIFIED with a distinguishable UNKNOWN',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-stale-evidence-'));
 try{
  const contract=join(directory,'contract.json'),evidence=join(directory,'evidence','latest.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)']}]}));
  const first=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:6000});
  assert.equal(first.status,0,first.stderr);
  const verified=JSON.parse(readFileSync(evidence,'utf8'));
  assert.equal(verified.status,'VERIFIED');
  writeFileSync(contract,JSON.stringify({checks:[null]}));
  const second=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:6000});
  assert.equal(second.status,2,second.stderr);
  const unknown=JSON.parse(readFileSync(evidence,'utf8'));
  assert.equal(unknown.status,'UNKNOWN');
  assert.equal(unknown.schemaVersion,1);
  assert.match(unknown.id,/^[0-9a-f-]{36}$/i);
  assert.notEqual(unknown.id,verified.id);
  assert.ok(unknown.finishedAt);
  assert.equal(JSON.parse(second.stdout).id,unknown.id,'CLI and saved audit must identify the same run');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('invalid contract through Claude Stop hook returns an explicit block decision',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-hook-invalid-'));
 try{
  const file=join(directory,'bad.json');
  writeFileSync(file,JSON.stringify({checks:[null]}));
  const run=spawnSync(process.execPath,[cliPath,'verify','--contract',file,'--claude-hook'],{encoding:'utf8',timeout:5000});
  assert.equal(run.status,0,'Hook protocol uses exit zero with JSON decision');
  assert.equal(JSON.parse(run.stdout).decision,'block');
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('core verifier waits for a delayed stdout tail before recording VERIFIED evidence',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-stdout-tail-'));
 try{
  // The main check process exits immediately; its detached child inherits stdout.
  // A trusted check's output is incomplete until that pipe is fully closed.
  const tail='setTimeout(()=>{process.stdout.write("TAIL\\n");},180)';
  const script='const {spawn}=require("node:child_process");'+
    'spawn(process.execPath,["-e",'+JSON.stringify(tail)+'],{stdio:["ignore","inherit","ignore"],detached:true}).unref();'+
    'process.stdout.write("HEAD\\n");';
  const file=join(directory,'tail.json');
  writeFileSync(file,JSON.stringify({checks:[{name:'delayed-tail',argv:[process.execPath,'-e',script],timeoutMs:2000}]}));
  const report=await check(file);
  assert.equal(report.status,'VERIFIED');
  assert.match(report.checks[0].stdout,/HEAD/);
  assert.match(report.checks[0].stdout,/TAIL/,'Do not approve before the output stream closes');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('core verifier does not certify a check whose stdout stays open after process exit',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-open-pipe-'));
 try{
  const late='setTimeout(()=>{process.stdout.write("LATE\\n");},450)';
  const script='const {spawn}=require("node:child_process");'+
    'spawn(process.execPath,["-e",'+JSON.stringify(late)+'],{stdio:["ignore","inherit","ignore"],detached:true}).unref();'+
    'process.stdout.write("READY\\n");';
  const file=join(directory,'open-pipe.json');
  writeFileSync(file,JSON.stringify({checks:[{name:'open-pipe',argv:[process.execPath,'-e',script],timeoutMs:200}]}));
  const report=await check(file);
  assert.equal(report.status,'UNKNOWN','An unclosed verification pipe cannot be certified');
  assert.equal(report.checks[0].timedOut,true);
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('core verifier preserves UTF-8 when stdout and stderr split a character across chunks',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-utf8-split-'));
 try{
  const script='process.stdout.write(Buffer.from([0xE2]));'+
   'process.stderr.write(Buffer.from([0xF0,0x9F]));'+
   'setTimeout(()=>{process.stdout.write(Buffer.from([0x82,0xAC]));'+
   'process.stderr.write(Buffer.from([0x98,0x80]));},120);';
  const file=join(directory,'utf8.json');
  writeFileSync(file,JSON.stringify({checks:[{name:'utf8-split',argv:[process.execPath,'-e',script],timeoutMs:2000}]}));
  const report=await check(file);
  assert.equal(report.status,'VERIFIED');
  assert.equal(report.checks[0].stdout,'€');
  assert.equal(report.checks[0].stderr,'😀');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('installed CLI works from a path with spaces and Unicode, including evidence worker',()=>{
 const directory=mkdtempSync(join(tmpdir(),'AgentGate user project with spaces €-'));
 try{
  const executable=join(directory,'agentgate local copy.mjs');
  copyFileSync(cliPath,executable);
  const contract=join(directory,'contract.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)']}]}));
  const help=spawnSync(process.execPath,[executable,'--help'],{cwd:directory,encoding:'utf8',timeout:5000});
  assert.equal(help.status,0,help.stderr);
  const verify=spawnSync(process.execPath,[executable,'verify','--contract','contract.json','--evidence','evidence/result.json'],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(verify.status,0,verify.stderr);
  assert.equal(JSON.parse(verify.stdout).status,'VERIFIED');
  assert.equal(JSON.parse(readFileSync(join(directory,'evidence','result.json'),'utf8')).status,'VERIFIED');
  writeFileSync(contract,JSON.stringify({checks:[{name:'reject',argv:[process.execPath,'-e','process.exit(1)']}]}));
  const hook=spawnSync(process.execPath,[executable,'verify','--contract','contract.json','--claude-hook'],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(hook.status,0,'Hook protocol must remain usable from spaced project paths');
  assert.equal(JSON.parse(hook.stdout).decision,'block');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('CLI --help returns a usable zero-exit help screen',()=>{
 const run=spawnSync(process.execPath,[cliPath,'--help'],{encoding:'utf8',timeout:5000});
 assert.equal(run.status,0);
 assert.match(run.stdout,/agentgate verify --contract/);
 assert.match(run.stdout,/exit codes/i);
});

test('CLI help provides a copyable contract that executes a real project test',()=>{
 const help=spawnSync(process.execPath,[cliPath,'--help'],{encoding:'utf8',timeout:5000});
 assert.equal(help.status,0,help.stderr);
 const example=help.stdout.match(/Example \.agentgate\.json:\n(\{[^\n]+\})\n/);
 assert.ok(example,'Help must give first-time users a complete, copyable JSON contract');
 const contract=JSON.parse(example[1]);
 assert.deepEqual(contract.checks[0].argv,['npm','test']);
 const directory=mkdtempSync(join(tmpdir(),'agentgate-help-contract-'));
 try{
  writeFileSync(join(directory,'package.json'),JSON.stringify({private:true,scripts:{test:'node -e "process.exit(0)"'}}));
  writeFileSync(join(directory,'.agentgate.json'),example[1]+'\n');
  const run=spawnSync(process.execPath,[cliPath,'verify','--contract','.agentgate.json'],
    {cwd:directory,encoding:'utf8',timeout:12000});
  assert.equal(run.status,0,run.stderr);
  const report=JSON.parse(run.stdout);
  assert.equal(report.status,'VERIFIED');
  assert.equal(report.checks[0].passed,true);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('verify --help and verify -h display usage without running checks',()=>{
 for(const flag of ['--help','-h']){
  const run=spawnSync(process.execPath,[cliPath,'verify',flag],{encoding:'utf8',timeout:5000});
  assert.equal(run.status,0,`verify ${flag}: ${run.stderr}`);
  assert.match(run.stdout,/Usage: agentgate verify --contract/);
  assert.match(run.stdout,/exit codes/i);
 }
 // Do not accidentally treat a malformed verify invocation as a successful audit.
 const invalid=spawnSync(process.execPath,[cliPath,'verify','--contract','examples/pass.json','--help'],{encoding:'utf8',timeout:5000});
 assert.equal(invalid.status,2);
 assert.doesNotMatch(invalid.stdout,/\"status\":\s*\"VERIFIED\"/);
});

test('evidence write atomically replaces symlink without overwriting its target',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-link-'));
 try{
  const contract=join(directory,'contract.json'), victim=join(directory,'victim.txt'), evidence=join(directory,'evidence.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)']}]}));
  writeFileSync(victim,'DO_NOT_OVERWRITE_SENTINEL\n');
  symlinkSync('victim.txt',evidence);
  const result=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:6000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(readFileSync(victim,'utf8'),'DO_NOT_OVERWRITE_SENTINEL\n','Do not follow an evidence destination symlink to overwrite an unrelated file');
  assert.equal(lstatSync(evidence).isSymbolicLink(),false,'Replace link with a regular evidence file');
  assert.equal(JSON.parse(readFileSync(evidence,'utf8')).status,'VERIFIED');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('valid long evidence basename accepts fresh pass and failure without staging leftovers',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-long-evidence-name-'));
 try{
  const contract=join(directory,'contract.json'), evidenceName='a'.repeat(220)+'.json', evidence=join(directory,evidenceName);
  const writeContract=code=>writeFileSync(contract,JSON.stringify({checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit('+code+')']}]}));
  const args=[cliPath,'verify','--contract',contract,'--evidence',evidence];
  writeFileSync(evidence,'previous evidence'); // The destination itself is legal.
  writeContract(0);
  const first=spawnSync(process.execPath,args,{cwd:directory,encoding:'utf8',timeout:6000});
  const pass=JSON.parse(first.stdout);
  assert.equal(first.status,0,pass.evidenceError??first.stderr);
  assert.equal(pass.status,'VERIFIED');
  assert.equal(pass.evidenceWriteSucceeded,true);
  assert.equal(JSON.parse(readFileSync(evidence,'utf8')).id,pass.id);
  writeContract(1);
  const second=spawnSync(process.execPath,args,{cwd:directory,encoding:'utf8',timeout:6000});
  const fail=JSON.parse(second.stdout);
  assert.equal(second.status,1,fail.evidenceError??second.stderr);
  assert.equal(fail.status,'FAILED');
  assert.equal(fail.evidenceWriteSucceeded,true);
  assert.notEqual(fail.id,pass.id);
  assert.equal(JSON.parse(readFileSync(evidence,'utf8')).id,fail.id);
  const hook=spawnSync(process.execPath,[...args,'--claude-hook'],{cwd:directory,encoding:'utf8',timeout:6000});
  assert.equal(hook.status,0,hook.stderr);
  assert.equal(JSON.parse(hook.stdout).decision,'block');
  const audit=JSON.parse(readFileSync(evidence,'utf8'));
  assert.equal(audit.status,'FAILED');
  assert.notEqual(audit.id,fail.id);
  assert.deepEqual(readdirSync(directory).sort(),[evidenceName,'contract.json'].sort());
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('failed evidence commit reports UNKNOWN without leftover partial temp files',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-dir-'));
 try{
  const contract=join(directory,'contract.json'), target=join(directory,'evidence.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)']}]}));
  mkdirSync(target);
  const result=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',target],{cwd:directory,encoding:'utf8',timeout:6000});
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout).status,'UNKNOWN');
  assert.equal(lstatSync(target).isDirectory(),true);
  assert.deepEqual(readdirSync(directory).sort(),['contract.json','evidence.json']);
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('contract and evidence destinations must not collide or overwrite configuration',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-contract-evidence-alias-'));
 try{
  const contract=join(directory,'contract.json'),marker=join(directory,'executed.txt');
  const policy={checks:[{name:'check',argv:[process.execPath,'-e',`require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`]}]};
  const original=JSON.stringify(policy);
  writeFileSync(contract,original);
  symlinkSync('contract.json',join(directory,'contract-alias.json'));
  for(const dest of ['./contract.json','contract-alias.json']){
   for(const extra of [[],['--claude-hook']]){
    const result=spawnSync(process.execPath,[cliPath,'verify','--contract','contract.json','--evidence',dest,...extra],{cwd:directory,encoding:'utf8',timeout:7000});
    assert.equal(result.status,extra.length?0:2,'Collision must reject without running checks');
    if(extra.length)assert.equal(JSON.parse(result.stdout).decision,'block');
    assert.equal(readFileSync(contract,'utf8'),original,'Do not replace the only copy of the check contract');
    assert.equal(readdirSync(directory).includes('executed.txt'),false,'Reject before executing a check');
   }
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('CLI distinguishes a committed evidence update from an unchecked run',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-receipt-'));
 try{
  const contract=join(directory,'contract.json'),evidence=join(directory,'latest.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'test',argv:[process.execPath,'-e','process.exit(0)']}]}));
  const withEvidence=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(withEvidence.status,0,withEvidence.stderr);
  const verified=JSON.parse(withEvidence.stdout);
  assert.equal(verified.evidenceWriteSucceeded,true,'A written evidence report needs a machine-readable success receipt');
  assert.equal(JSON.parse(readFileSync(evidence,'utf8')).id,verified.id);
  const withoutEvidence=spawnSync(process.execPath,[cliPath,'verify','--contract',contract],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(withoutEvidence.status,0,withoutEvidence.stderr);
  assert.equal(Object.hasOwn(JSON.parse(withoutEvidence.stdout),'evidenceWriteSucceeded'),false,'No destination is not evidence of a successful write');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('evidence update failure must warn that an older VERIFIED file is stale, including in Stop Hook',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-stale-denied-'));
 const targetDir=join(directory,'evidence');
 try{
  mkdirSync(targetDir);
  const contract=join(directory,'contract.json'),evidence=join(targetDir,'latest.json');
  writeFileSync(contract,JSON.stringify({checks:[{name:'test',argv:[process.execPath,'-e','process.exit(0)']}]}));
  const first=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(first.status,0,first.stderr);
  const oldBytes=readFileSync(evidence,'utf8');
  chmodSync(targetDir,0o555);
  const second=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(second.status,2,'Fail closed even if every check passes');
  const report=JSON.parse(second.stdout);
  assert.equal(report.status,'UNKNOWN');
  assert.equal(report.evidenceWriteSucceeded,false);
  assert.match(report.evidenceError,/stale|previous evidence/i);
  assert.notEqual(report.id,JSON.parse(oldBytes).id);
  assert.equal(readFileSync(evidence,'utf8'),oldBytes,'Old VERIFIED may still exist and must not be misrepresented as current');
  const hook=spawnSync(process.execPath,[cliPath,'verify','--contract',contract,'--evidence',evidence,'--claude-hook'],{cwd:directory,encoding:'utf8',timeout:7000});
  assert.equal(hook.status,0,'Hook protocol still returns a usable decision');
  const decision=JSON.parse(hook.stdout);
  assert.equal(decision.decision,'block');
  assert.match(decision.reason,/stale|previous evidence/i);
 }finally{
  chmodSync(targetDir,0o755);
  rmSync(directory,{recursive:true,force:true});
 }
});


test('premature EOF from killed evidence sender cannot replace a prior VERIFIED audit',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-killed-evidence-sender-'));
 try{
  const evidence=join(directory,'latest.json');
  const previous=JSON.stringify({schemaVersion:1,id:'previous-run',status:'VERIFIED'})+'\n';
  writeFileSync(evidence,previous);
  // Isolated sender: it starts the actual evidence worker, flushes a partial
  // report into its stdin, then SIGKILLs only itself. The worker sees EOF.
  // This exercises the worker's interruption boundary without killing this
  // test process or any unrelated AgentGate process.
  const senderScript=[
   'const {spawn}=require("node:child_process");',
   'const {writeFileSync}=require("node:fs");',
   'const worker=spawn(process.execPath,['+JSON.stringify(cliPath)+',"--evidence-worker",'+JSON.stringify(evidence)+',String(process.pid)],{stdio:["pipe","ignore","ignore"]});',
   'writeFileSync('+JSON.stringify(join(directory,'worker.pid'))+',String(worker.pid));',
   'worker.stdin.write('+JSON.stringify('{"schemaVersion":1,"status":"VERIFIED","checks":[')+',()=>process.kill(process.pid,"SIGKILL"));'
  ].join('');
  const {spawn}=await import('node:child_process');
  const sender=spawn(process.execPath,['-e',senderScript],{stdio:'ignore'});
  const signal=await new Promise((resolve,reject)=>{sender.once('error',reject);sender.once('close',(_,sig)=>resolve(sig));});
  assert.equal(signal,'SIGKILL','Only the expendable sender should be killed');
  // Wait for its orphan worker to consume the EOF and attempt its commit.
  await new Promise(resolve=>setTimeout(resolve,550));
  assert.equal(readFileSync(evidence,'utf8'),previous,'Truncated audit must not replace a previous report');
  assert.deepEqual(readdirSync(directory).filter(n=>n.endsWith('.tmp')),[],'No partially staged audit should remain');
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('evidence worker rejects schema-invalid complete payload without replacing prior audit',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-invalid-payload-'));
 try{
  const evidence=join(directory,'latest.json');
  const previous=JSON.stringify({schemaVersion:1,id:'previous',status:'VERIFIED'})+'\n';
  writeFileSync(evidence,previous);
  const result=spawnSync(process.execPath,[cliPath,'--evidence-worker',evidence,String(process.pid)],{
   input:JSON.stringify({status:'VERIFIED'}),encoding:'utf8',timeout:5000
  });
  assert.notEqual(result.status,0,'An untrusted partial envelope cannot be committed');
  assert.equal(readFileSync(evidence,'utf8'),previous);
  assert.deepEqual(readdirSync(directory).filter(n=>n.endsWith('.tmp')),[]);
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('evidence worker rejects blank identity and malformed rejected reports',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-rejected-schema-'));
 try{
  const evidence=join(directory,'latest.json');
  const previous='PRIOR_AUDIT\n';
  writeFileSync(evidence,previous);
  const good={name:'unit',argv:[process.execPath,'-e','process.exit(0)'],
   exitCode:0,signal:null,timedOut:false,error:null,passed:true};
  const base={schemaVersion:1,id:'run-123',status:'VERIFIED',checks:[good],
   startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()};
  const cases=[
   {...base,id:' '},
   {...base,status:'FAILED',checks:[null]},
   {...base,status:'UNKNOWN',checks:[42]},
   {...base,status:'FAILED',checks:[good]}, // FAILED cannot contain only successful checks
   {...base,status:'UNKNOWN',checks:[good]}, // UNKNOWN needs an uncertain check or preflight reason
   {...base,status:'FAILED',checks:[{...good,passed:false,exitCode:null,error:'spawn failed'}]}, // execution error is UNKNOWN
   {...base,status:'FAILED',checks:[{...good,passed:true,exitCode:1}]}, // check flags contradict process result
  ];
  for(const [i,report] of cases.entries()){
   const result=spawnSync(process.execPath,[cliPath,'--evidence-worker',evidence,String(process.pid)],{
    input:JSON.stringify(report),encoding:'utf8',timeout:5000
   });
   assert.notEqual(result.status,0,'Invalid rejected-report shape must fail closed: '+i);
   assert.equal(readFileSync(evidence,'utf8'),previous,'Previous evidence must survive: '+i);
   assert.deepEqual(readdirSync(directory).filter(n=>n.endsWith('.tmp')),[]);
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('evidence worker rejects inconsistent VERIFIED envelopes without replacing the last audit',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-inconsistent-verified-'));
 try{
  const evidence=join(directory,'latest.json');
  const previous='PRIOR_EVIDENCE\n';
  writeFileSync(evidence,previous);
  const passing={name:'unit',argv:[process.execPath,'-e','process.exit(0)'],exitCode:0,signal:null,timedOut:false,error:null,passed:true};
  const base={schemaVersion:1,id:'forged',status:'VERIFIED',checks:[passing],startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()};
  const variants=[
   {...base,checks:[]},
   {...base,checks:[{...passing,passed:false,exitCode:1}]},
   {...base,checks:[{...passing,signal:'SIGTERM',exitCode:null}]},
   {...base,checks:[{...passing,argv:[]}]},
   {...base,startedAt:'not-a-timestamp'},
   {...base,finishedAt:'2026-11-11T00:00:00.000Z',startedAt:'2026-11-12T00:00:00.000Z'},
  ];
  for(const report of variants){
   const run=spawnSync(process.execPath,[cliPath,'--evidence-worker',evidence,String(process.pid)],{
    input:JSON.stringify(report),encoding:'utf8',timeout:5000
   });
   assert.notEqual(run.status,0,'Inconsistent VERIFIED payload must not be saved');
   assert.equal(readFileSync(evidence,'utf8'),previous);
   assert.deepEqual(readdirSync(directory).filter(n=>n.endsWith('.tmp')),[]);
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('fully delivered evidence from an interrupted parent cannot commit after its worker resumes',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-killed-complete-sender-'));
 let workerPid;
 try{
  const evidence=join(directory,'latest.json');
  const previous=JSON.stringify({schemaVersion:1,id:'prior-complete',status:'VERIFIED'})+'\n';
  writeFileSync(evidence,previous);
  const report={schemaVersion:1,id:'killed-complete',status:'VERIFIED',checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)'],exitCode:0,signal:null,timedOut:false,error:null,stdout:'',stderr:'',passed:true}],startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()};
  // A disposable sender stops only its own worker before sending the complete
  // report, then SIGKILLs only itself. Resume the worker AFTER sender death.
  // This makes the complete-payload/pre-commit race deterministic on macOS.
  const senderScript=[
   'const {spawn}=require("node:child_process");',
   'const {writeFileSync}=require("node:fs");',
   'const worker=spawn(process.execPath,['+JSON.stringify(cliPath)+',"--evidence-worker",'+JSON.stringify(evidence)+',String(process.pid)],{stdio:["pipe","ignore","ignore"]});',
   'writeFileSync('+JSON.stringify(join(directory,'worker.pid'))+',String(worker.pid));',
   'process.kill(worker.pid,"SIGSTOP");',
   'worker.stdin.end('+JSON.stringify(JSON.stringify(report))+',()=>process.kill(process.pid,"SIGKILL"));'
  ].join('');
  const {spawn}=await import('node:child_process');
  const sender=spawn(process.execPath,['-e',senderScript],{stdio:'ignore'});
  const signal=await new Promise((resolve,reject)=>{sender.once('error',reject);sender.once('close',(_,sig)=>resolve(sig));});
  assert.equal(signal,'SIGKILL');
  workerPid=Number(readFileSync(join(directory,'worker.pid'),'utf8'));
  assert.equal(readFileSync(evidence,'utf8'),previous,'Evidence must remain old while worker is stopped');
  process.kill(workerPid,'SIGCONT');
  await new Promise(resolve=>setTimeout(resolve,550));
  assert.equal(readFileSync(evidence,'utf8'),previous,'An orphan worker must not commit an unacknowledged VERIFIED after parent death');
  assert.deepEqual(readdirSync(directory).filter(n=>n.endsWith('.tmp')),[]);
 }finally{
  if(workerPid){try{process.kill(workerPid,'SIGCONT')}catch{};try{process.kill(workerPid,'SIGTERM')}catch{}}
  rmSync(directory,{recursive:true,force:true});
 }
});


test('evidence worker requires its original live parent PID before replacing audit',()=>{
 const directory=mkdtempSync(join(tmpdir(),'agentgate-evidence-parent-pid-'));
 try{
  const evidence=join(directory,'latest.json'),previous='PREVIOUS_AUDIT\n';
  writeFileSync(evidence,previous);
  const payload=JSON.stringify({schemaVersion:1,id:'complete',status:'VERIFIED',checks:[{name:'smoke',argv:[process.execPath,'-e','process.exit(0)'],exitCode:0,signal:null,timedOut:false,error:null,stdout:'',stderr:'',passed:true}],startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()});
  for(const supplied of [[],['0'],[String(process.pid+99999)]]){
   const run=spawnSync(process.execPath,[cliPath,'--evidence-worker',evidence,...supplied],{input:payload,encoding:'utf8',timeout:5000});
   assert.notEqual(run.status,0,'A missing or incorrect parent PID cannot commit');
   assert.equal(readFileSync(evidence,'utf8'),previous);
  }
  const valid=spawnSync(process.execPath,[cliPath,'--evidence-worker',evidence,String(process.pid)],{input:payload,encoding:'utf8',timeout:5000});
  assert.equal(valid.status,0,valid.stderr);
  assert.equal(JSON.parse(readFileSync(evidence,'utf8')).id,'complete');
 }finally{rmSync(directory,{recursive:true,force:true});}
});
