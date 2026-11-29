#!/usr/bin/env node
import {open,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {resolve,dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {fileURLToPath} from 'node:url';
import {constants,realpathSync} from 'node:fs';
export async function check(file,{cwd=process.cwd()}={}){
 const startedAt=new Date().toISOString();let contract;
 // Every attempted verification needs a unique audit identity, even when a
 // malformed or missing contract prevents any command from running.
 const preflightUnknown=reason=>({schemaVersion:1,id:randomUUID(),status:'UNKNOWN',reason,checks:[],startedAt,finishedAt:new Date().toISOString()});
 try{
  // Open nonblocking before inspecting the same descriptor. A FIFO with no
  // writer must not hang verification, including via a symlink or path swap.
  const handle=await open(resolve(cwd,file),constants.O_RDONLY|constants.O_NONBLOCK);
  try{
   if(!(await handle.stat()).isFile())throw new Error('Expected a regular file');
   contract=JSON.parse(await handle.readFile('utf8'));
  }finally{await handle.close()}
 }catch(e){return preflightUnknown('Cannot read contract: '+e.message)}
 // A malformed contract must return UNKNOWN, including from a Claude Stop hook.
 // An uncaught exception would break the hook protocol instead of blocking completion.
 const invalid=(!contract || typeof contract!=='object' || Array.isArray(contract) ||
   !Array.isArray(contract.checks) || contract.checks.length===0 ||
   contract.checks.some(c=>!c || typeof c!=='object' || Array.isArray(c) ||
     !Array.isArray(c.argv) || c.argv.length===0 ||
     c.argv.some(v=>typeof v!=='string'||!v.length) ||
     (c.name!=null && (typeof c.name!=='string'||!c.name.trim()))));
 if(invalid)return preflightUnknown('Invalid checks: expected named commands with non-empty argv');
 const names=contract.checks.map(c=>c.name??c.argv.join(' '));
 if(new Set(names).size!==names.length)return preflightUnknown('Invalid checks: duplicate check names');
 const checks=[];
 for(const c of contract.checks){
  const timeoutMs=Math.min(120000,Math.max(100,Number.isFinite(c.timeoutMs)?c.timeoutMs:30000));
  const result=await new Promise(done=>{
   let output='',errorOutput='',completed=false,child,timer,killTimer,hardStopTimer,expired=false;
   let stdoutTruncated=false,stderrTruncated=false;
   // Never start a truncated UTF-16 tail with half of an astral character.
   const safeTail=value=>{let tail=value.slice(-16000);const first=tail.charCodeAt(0);if(first>=0xdc00&&first<=0xdfff)tail=tail.slice(1);return tail};
   const appendStdout=part=>{output+=part;if(output.length>16000){output=safeTail(output);stdoutTruncated=true}};
   const appendStderr=part=>{errorOutput+=part;if(errorOutput.length>16000){errorOutput=safeTail(errorOutput);stderrTruncated=true}};
   const stdoutDecoder=new StringDecoder('utf8'),stderrDecoder=new StringDecoder('utf8');
   const finish=(code,signal,error,timedOut=expired)=>{
    if(completed)return;completed=true;clearTimeout(timer);clearTimeout(killTimer);clearTimeout(hardStopTimer);
    appendStdout(stdoutDecoder.end());
    appendStderr(stderrDecoder.end());
    child?.stdout?.destroy();child?.stderr?.destroy();
    done({name:c.name??c.argv.join(' '),argv:c.argv,exitCode:code,signal,timedOut,error:error?.message??null,stdout:output,stderr:errorOutput,stdoutTruncated,stderrTruncated,passed:!error&&!timedOut&&code===0});
   };
   try{
    child=spawn(c.argv[0],c.argv.slice(1),{cwd,env:process.env,shell:false,stdio:['ignore','pipe','pipe']});
    // StringDecoder retains partial UTF-8 bytes across chunk boundaries.
    child.stdout.on('data',d=>appendStdout(stdoutDecoder.write(d)));
    child.stderr.on('data',d=>appendStderr(stderrDecoder.write(d)));
    child.on('error',e=>finish(null,null,e));
    // 'exit' can fire before stdout/stderr finish draining (including inherited
    // pipes held by descendants). Only 'close' proves output capture is complete.
    // The existing timeout still bounds a pipe that never closes.
    child.on('close',(code,signal)=>finish(code,signal,null));
    // Before the deadline, wait for full stream close. After a timeout, the
    // direct child must exit, even when it ignores SIGTERM; do not wait on
    // inherited streams from unrelated descendants after the deadline.
    child.on('exit',(code,signal)=>{if(expired)finish(code,signal,null,true)});
    timer=setTimeout(()=>{
     expired=true;
     if(child.exitCode!==null || child.signalCode!==null){
      finish(child.exitCode,child.signalCode,null,true);
      return;
     }
     try{child.kill('SIGTERM')}catch{}
     killTimer=setTimeout(()=>{
      if(completed)return;
      try{child.kill('SIGKILL')}catch{}
      // Fail closed even if the OS does not deliver an exit event. This is
      // best-effort direct-child cleanup, not descendant containment.
      hardStopTimer=setTimeout(()=>finish(child.exitCode,child.signalCode,null,true),500);
     },150);
    },timeoutMs);
   }catch(e){finish(null,null,e)}
  });checks.push(result);
 }
 return {schemaVersion:1,id:randomUUID(),status:checks.some(c=>c.error||c.timedOut||c.signal||c.exitCode===null)?'UNKNOWN':checks.some(c=>!c.passed)?'FAILED':'VERIFIED',checks,startedAt,finishedAt:new Date().toISOString()};
}
async function writeEvidenceBounded(file,report,timeoutMs=3000){
 const out=resolve(file);
 return await new Promise(done=>{
  let settled=false;
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--evidence-worker',out,String(process.pid)],{stdio:['pipe','ignore','ignore']});
  const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);child.stdin?.destroy();done(error)};
  const timer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{};finish('Evidence write timed out')},timeoutMs);
  child.on('error',e=>finish(e.message));
  child.on('exit',(code,signal)=>finish(code===0?null:'Evidence writer failed ('+(signal??code)+')'));
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify(report));
 });
}
async function evidenceWorker(out,expectedParentPid){
 let temporary;
 try{
  // A complete stdin payload is not a parent receipt. Refuse a commit if the
  // original caller has already died or the worker was adopted by another PID.
  // This is a best-effort liveness check, NOT an atomic parent/worker commit:
  // the caller can still die between this check, rename and its exit receipt.
  const originalPid=Number(expectedParentPid);
  const parentStillPresent=()=>Number.isSafeInteger(originalPid)&&originalPid>1&&process.ppid===originalPid;
  if(!parentStillPresent())throw new Error('Evidence caller unavailable');
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  // A SIGKILLed caller closes the worker's stdin mid-report. EOF is not proof
  // that the complete audit arrived. Never commit an incomplete JSON payload.
  const payload=Buffer.concat(chunks).toString('utf8');
  const report=JSON.parse(payload);
  // A successful audit must contain actual successful checks, not just a
  // VERIFIED label. This validates consistency, not authenticity: an attacker
  // with the same OS permissions can still fabricate a whole report.
  const validTime=value=>typeof value==='string' && Number.isFinite(Date.parse(value)) &&
   new Date(value).toISOString()===value;
  // Reject malformed check records for every status, not only VERIFIED.
  // A rejected audit is still consumed by tools that expect a stable schema.
  const structuredCheck=c=>c && typeof c==='object' && !Array.isArray(c) &&
   typeof c.name==='string' && !!c.name.trim() && Array.isArray(c.argv) &&
   c.argv.length>0 && c.argv.every(v=>typeof v==='string' && !!v.length) &&
   typeof c.passed==='boolean' &&
   (c.exitCode===null || (Number.isInteger(c.exitCode) && c.exitCode>=0)) &&
   (c.signal===null || typeof c.signal==='string') &&
   typeof c.timedOut==='boolean' &&
   (c.error===null || typeof c.error==='string');
  const passingCheck=c=>structuredCheck(c) &&
   c.passed===true && c.exitCode===0 && c.signal===null &&
   c.timedOut===false && c.error===null;
  const unknownOutcome=c=>c.exitCode===null || c.signal!==null || c.timedOut || c.error!==null;
  const coherentReport=()=>{
   if(!report.checks.every(c=>c.passed===(!unknownOutcome(c) && c.exitCode===0)))return false;
   if(!report.checks.length)return report.status==='UNKNOWN' && typeof report.reason==='string' && !!report.reason.trim();
   const expected=report.checks.some(unknownOutcome)?'UNKNOWN':
     report.checks.some(c=>!c.passed)?'FAILED':'VERIFIED';
   return report.status===expected;
  };
  if(!report || report.schemaVersion!==1 || typeof report.id!=='string' || !report.id.trim() ||
     !['VERIFIED','FAILED','UNKNOWN'].includes(report.status) ||
     !Array.isArray(report.checks) || !report.checks.every(structuredCheck) || !validTime(report.startedAt) ||
     !validTime(report.finishedAt) || Date.parse(report.finishedAt)<Date.parse(report.startedAt) ||
     !coherentReport() ||
     (report.status==='VERIFIED' &&
       (!report.checks.length || !report.checks.every(passingCheck)))){
   throw new Error('Incomplete or inconsistent evidence report');
  }
  await mkdir(dirname(out),{recursive:true});
  // Commit evidence with a same-directory rename. Writing directly through a
  // caller-selected symlink could overwrite an unrelated file; a failed write
  // could also leave truncated evidence that looks like a completed audit.
  // A valid destination can already approach the filesystem's name limit.
  // Keep the staging basename short and independent of the destination name.
  temporary=join(dirname(out),'.agentgate-'+randomUUID()+'.tmp');
  await writeFile(temporary,payload+'\n',{flag:'wx',mode:0o600});
  if(!parentStillPresent())throw new Error('Evidence caller exited before commit');
  await rename(temporary,out);
  temporary=null;
 }catch(e){
  if(temporary){try{await unlink(temporary)}catch{}}
  console.error(e);process.exitCode=1;
 }
}
function hookBlockReason(report,status,evidenceError){
 // The Hook message is sent back to an agent. Only include trusted check metadata,
 // never stdout/stderr, which can contain secrets or prompt injection.
 const failed=(report.checks??[]).map((check,i)=>({check,index:i+1})).filter(({check})=>!check.passed);
 const details=failed.slice(0,3).map(({check:c,index})=>{
  // In core CLI mode an agent may edit the contract. Do not echo prose-shaped
  // check names (or argv/output) back as potentially injected Hook instructions.
  const name=typeof c.name==='string'&&/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,63}$/u.test(c.name)?c.name:'check #'+index;
  const outcome=c.timedOut?'timeout':c.error?'execution error':c.signal?'signal '+c.signal:'exit '+(c.exitCode??'unknown');
  return name+' ('+outcome+')';
 });
 if(failed.length>3)details.push((failed.length-3)+' more failed checks');
 if(!failed.length&&report.reason)details.push(report.reason.startsWith('Cannot read contract:')?'contract unavailable':'invalid contract');
 if(evidenceError)details.push('evidence write failed; previous evidence may be stale');
 return 'AgentGate '+status+': '+(details.join('; ')||'verification did not pass');
}
export async function main(args=process.argv.slice(2)){
 const usage=[
  'Usage: agentgate verify --contract .agentgate.json [--evidence evidence/latest.json] [--claude-hook]',
  '',
  'Example .agentgate.json:',
  '{"checks":[{"name":"project-tests","argv":["npm","test"],"timeoutMs":30000}]}',
  '',
  'Run from your project root (where npm test works):',
  '  agentgate verify --contract .agentgate.json --evidence evidence/latest.json',
  '',
  'Exit codes: 0 VERIFIED, 1 FAILED, 2 UNKNOWN. In Claude Hook mode, exit 0 carries a JSON decision to allow or block.',
  'VERIFIED means declared commands passed, not that all requirements are met or background writers stopped.',
  'Checks run with your own permissions. Only use trusted contracts.'
 ].join('\n');
 if((args.length===1 && ['--help','-h','help'].includes(args[0])) ||
    (args.length===2 && args[0]==='verify' && ['--help','-h'].includes(args[1]))){
  console.log(usage);process.exitCode=0;return;
 }
 // Do not silently skip an --evidence flag with no path or accept unknown
 // options. That could turn a required audit into an unaudited VERIFIED result.
 const options={contract:null,evidence:null,claudeHook:false};
 let valid=args[0]==='verify';
 for(let i=1;valid&&i<args.length;i++){
  const flag=args[i];
  if(flag==='--claude-hook'){
   if(options.claudeHook)valid=false;else options.claudeHook=true;
  }else if(flag==='--contract'||flag==='--evidence'){
   const value=args[++i],key=flag.slice(2);
   if(options[key]!==null||!value||value.startsWith('--'))valid=false;
   else options[key]=value;
  }else valid=false;
 }
 if(!valid||!options.contract){
  // Stop hooks must return structured JSON on invocation errors too.
  // An unparseable nonzero process exit is not a reliable block decision.
  if(args.includes('--claude-hook')){console.log(JSON.stringify({decision:'block',reason:'AgentGate UNKNOWN: invalid CLI options'}));process.exitCode=0}
  else{console.error(usage);process.exitCode=2}
  return;
 }
 // A mistyped evidence destination must not overwrite the contract that
 // defines what VERIFIED means. Compare both path spellings and existing
 // filesystem aliases before launching any declared command.
 if(options.evidence){
  const a=resolve(options.contract),b=resolve(options.evidence);
  let same=a===b;
  if(!same){try{same=realpathSync(a)===realpathSync(b)}catch{}}
  if(same){
   const reason='AgentGate UNKNOWN: evidence destination conflicts with contract';
   if(options.claudeHook){console.log(JSON.stringify({decision:'block',reason}));process.exitCode=0}
   else{console.error(reason);process.exitCode=2}
   return;
  }
 }
 const report=await check(options.contract);
 let evidenceError=null;
 if(options.evidence)evidenceError=await writeEvidenceBounded(options.evidence,report)
 const status=evidenceError?'UNKNOWN':report.status;
 if(options.claudeHook){console.log(JSON.stringify(status==='VERIFIED'?{}:{decision:'block',reason:hookBlockReason(report,status,evidenceError)}));process.exitCode=0}
 else{
  // A failed update can leave a prior VERIFIED file on disk. Make the write
  // outcome explicit and never imply that a successful check saved evidence.
  const display={...report,status,evidenceError:evidenceError?evidenceError+'; previous evidence may be stale':null};
  if(options.evidence)display.evidenceWriteSucceeded=!evidenceError;
  console.log(JSON.stringify(display,null,2));
  process.exitCode=status==='VERIFIED'?0:status==='FAILED'?1:2;
 }
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){if(process.argv[2]==='--evidence-worker')await evidenceWorker(process.argv[3],process.argv[4]);else await main();}
