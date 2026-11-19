#!/usr/bin/env node
// Experimental macOS launcher. This is a scoped write-boundary demonstration,
// not a general-purpose security sandbox or protection from network-based escapes.
import {spawn} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {
  existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync,
  statSync, writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join, relative, isAbsolute, delimiter, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const GATE = fileURLToPath(new URL('./agentgate.mjs',import.meta.url));
const POSTFLIGHT_TIMEOUT_MS = 150000;
const DEFAULT_MODEL_TIMEOUT_MS = 600000;
const POSTFLIGHT_STDOUT_LIMIT = 1024 * 1024;
const ACTIVE_LAUNCHED_GROUPS = new Set();

function trackLaunchedGroup(child) {
  if (Number.isInteger(child?.pid) && child.pid > 0) ACTIVE_LAUNCHED_GROUPS.add(child.pid);
}
function stopActiveGroups() {
  for (const pid of ACTIVE_LAUNCHED_GROUPS) {
    try { process.kill(-pid,'SIGKILL'); } catch {}
  }
  ACTIVE_LAUNCHED_GROUPS.clear();
}
// SIGKILL cannot be intercepted. These handlers cover orderly termination
// signals while the trusted parent is still able to execute JavaScript.
function installInterruptCleanup(temporaryRoot) {
  // A signal handler calls process.exit(), which skips main()'s finally.
  // Remove trusted temporary settings/profile on that exit path as well.
  const onExit=()=>{
    stopActiveGroups();
    try { if(temporaryRoot) rmSync(temporaryRoot,{recursive:true,force:true}); } catch {}
  };
  const listeners=[];
  process.on('exit',onExit);
  for (const [signal,number] of [['SIGINT',2],['SIGTERM',15],['SIGHUP',1]]) {
    const handler=()=>{stopActiveGroups();process.exit(128+number);};
    process.once(signal,handler);
    listeners.push([signal,handler]);
  }
  return ()=>{
    process.removeListener('exit',onExit);
    for(const [signal,handler] of listeners) process.removeListener(signal,handler);
  };
}

function within(parent, path) {
  const r = relative(parent, path);
  return r === '' || (!r.startsWith('..' + '/') && r !== '..' && !isAbsolute(r));
}
function canonical(path) {
  if (!path || typeof path !== 'string') throw Error('Expected path');
  return realpathSync(path);
}
function protectedPosition(workspace, path, label) {
  if (within(workspace, path)) throw Error(label + ' must be outside the agent-writable workspace');
}
function schemeString(s) { return JSON.stringify(s); }
function quoteShell(s) { return "'" + s.replaceAll("'", "'\\''") + "'"; }
function getBinary(opt) {
  if (opt) return canonical(opt);
  const paths = [join(homedir(),'.local/bin/claude'), ...(process.env.PATH??'').split(delimiter).map(p=>join(p,'claude'))];
  const found = paths.find(p=>existsSync(p));
  if (!found) throw Error('Claude Code executable not found: provide --claude PATH');
  return canonical(found);
}
function getFlag(argv, flag) {
  const i=argv.indexOf(flag);
  if (i<0) return null;
  if (i===argv.length-1 || argv[i+1].startsWith('--')) throw Error('Missing value for '+flag);
  return argv[i+1];
}
function parseArgs(argv) {
  const valued=['--workspace','--contract','--claude','--prompt','--max-turns','--budget','--model','--audit-dir','--model-timeout-ms'];
  const allowed=new Set([...valued,'--dry-run','--postflight-read-only']);
  const seenValues=new Set();
  for (let i=0;i<argv.length;i++){
    if (!allowed.has(argv[i])) throw Error('Unsupported option: '+argv[i]);
    if (valued.includes(argv[i])) {
      if(seenValues.has(argv[i])) throw Error('Duplicate option: '+argv[i]);
      seenValues.add(argv[i]);
      if (i+1>=argv.length) throw Error('Missing value for '+argv[i]);
      i++;
    }
  }
  const workspace=getFlag(argv,'--workspace'),contract=getFlag(argv,'--contract');
  if (!workspace || !contract) throw Error('--workspace and --contract are required');
  const maxTurns=Number(getFlag(argv,'--max-turns')??3);
  const budget=Number(getFlag(argv,'--budget')??0.50);
  if (!Number.isInteger(maxTurns)||maxTurns<1||maxTurns>20) throw Error('--max-turns must be 1..20');
  if (!Number.isFinite(budget)||budget<=0||budget>5) throw Error('--budget must be >0 and <=5 USD');
  const prompt=getFlag(argv,'--prompt');
  if (!prompt || prompt.length>12000) throw Error('--prompt required, up to 12000 characters');
  const modelTimeoutMs=Number(getFlag(argv,'--model-timeout-ms')??DEFAULT_MODEL_TIMEOUT_MS);
  if (!Number.isInteger(modelTimeoutMs)||modelTimeoutMs<100||modelTimeoutMs>3600000) throw Error('--model-timeout-ms must be 100..3600000');
  return {workspace,contract,claude:getFlag(argv,'--claude'),prompt,maxTurns,budget,model:getFlag(argv,'--model'),auditDir:getFlag(argv,'--audit-dir'),modelTimeoutMs,postflightReadOnly:argv.includes('--postflight-read-only'),dryRun:argv.includes('--dry-run')};
}
function profile(workspace,scratch,auditDir,{workspaceWrites=true}={}) {
  return ['(version 1)','(deny default)','(allow process*)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)','(allow mach-host*)','(allow mach-lookup)',
    '(allow iokit-open)','(allow ipc-posix-sem)','(allow file-ioctl)',
    '(allow pseudo-tty)','(allow file-read*)','(deny file-read* (subpath '+schemeString(auditDir)+'))','(allow network*)',
    '(allow file-write* (literal "/dev/null"))',
    '(allow file-write* (literal "/dev/zero"))',
    ...(workspaceWrites?['(allow file-write* (subpath '+schemeString(workspace)+'))']:[]),
    '(allow file-write* (subpath '+schemeString(scratch)+'))',
  ].join('\n')+'\n';
}
export function prepare(options) {
  if (process.platform!=='darwin') throw Error('Experimental protected launcher requires macOS');
  if (!existsSync('/usr/bin/sandbox-exec')) throw Error('macOS sandbox-exec not found');
  const workspace=canonical(options.workspace),contract=canonical(options.contract);
  const claude=options.dryRun?null:getBinary(options.claude);
  if (!statSync(workspace).isDirectory()) throw Error('Workspace must be a directory');
  if (!statSync(contract).isFile()) throw Error('Contract must be a file');
  // Reject unusable contracts before any model session can consume time or budget.
  // Mirror the verifier's minimum required check shape without running the checks.
  const contractBytes=readFileSync(contract);
  const definition=JSON.parse(contractBytes.toString('utf8'));
  if(!definition || !Array.isArray(definition.checks) || definition.checks.length===0 ||
     definition.checks.some(check=>!check || !Array.isArray(check.argv) ||
       check.argv.length===0 || check.argv.some(arg=>typeof arg!=='string'||arg.length===0))) {
    throw Error('Invalid trusted verification contract: expected non-empty checks with non-empty argv strings');
  }
  // Each reported check needs a unique, stable identity. Otherwise a repeated
  // check result cannot be distinguished from another declared check.
  const names=new Set();
  for(const check of definition.checks){
    const name=check.name??check.argv.join(' ');
    if(typeof name!=='string' || !name.trim() || names.has(name))
      throw Error('Invalid trusted verification contract: check names must be non-empty and unique');
    names.add(name);
  }
  protectedPosition(workspace,contract,'Authoritative contract');
  protectedPosition(workspace,canonical(SELF),'Launcher');
  protectedPosition(workspace,canonical(GATE),'AgentGate executable');
  if (claude) protectedPosition(workspace,claude,'Claude executable');

  const root=canonical(mkdtempSync('/private/tmp/agentgate-protected-'));
  try {
    const scratch=join(root,'scratch');mkdirSync(scratch,{mode:0o700});
    // Pin the trusted contract bytes before the model starts. A concurrent
    // on-disk edit cannot change the checks performed by postflight.
    const snapshotContract=join(root,'contract-snapshot.json');
    writeFileSync(snapshotContract,contractBytes,{mode:0o600});
    // Pin the trusted verifier as well as the policy. Otherwise a later
    // same-user replacement of agentgate.mjs can forge postflight evidence.
    const verifierSnapshot=join(root,'verifier-snapshot.mjs');
    writeFileSync(verifierSnapshot,readFileSync(GATE),{mode:0o600});
    const expectedChecks=definition.checks.map(check=>({
      name:check.name??check.argv.join(' '),argv:[...check.argv],
    }));
    const settings=join(root,'trusted-settings.json');
    const sandboxProfile=join(root,'seatbelt.sb');
    const postflightReadOnly=options.postflightReadOnly===true;
    const postflightProfile=postflightReadOnly?join(root,'seatbelt-postflight-readonly.sb'):sandboxProfile;
    const rawAudit=resolve(options.auditDir??join(homedir(),'.local','share','agentgate','evidence'));
    // A symlink or an uncreated path must not resolve into the writable workspace.
    let ancestor=rawAudit;
    while(!existsSync(ancestor)){
      if (ancestor === dirname(ancestor)) throw Error('Unable to resolve audit directory');
      ancestor=dirname(ancestor);
    }
    const prospective=resolve(realpathSync(ancestor),relative(ancestor,rawAudit));
    protectedPosition(workspace,prospective,'Audit directory');
    mkdirSync(rawAudit,{recursive:true,mode:0o700});
    const auditDir=canonical(rawAudit);
    protectedPosition(workspace,auditDir,'Audit directory');
    if ((statSync(auditDir).mode & 0o022)!==0) throw Error('Audit directory must not be group/other writable');
    const runId=randomUUID();
    const auditFile=join(auditDir,runId+'.json');
    const contractDigest=createHash('sha256').update(contractBytes).digest('hex');
    // The Hook makes a fast completion decision. It cannot write the protected audit log.
    const command=[process.execPath,verifierSnapshot,'verify','--contract',snapshotContract,'--claude-hook'].map(quoteShell).join(' ');
    writeFileSync(settings,JSON.stringify({hooks:{Stop:[{hooks:[{type:'command',command}]}]}},null,2)+'\n',{mode:0o600});
    writeFileSync(sandboxProfile,profile(workspace,scratch,auditDir),{mode:0o600});
    if(postflightReadOnly)writeFileSync(postflightProfile,profile(workspace,scratch,auditDir,{workspaceWrites:false}),{mode:0o600});
    const args=[
      '-p',options.prompt,
      '--settings',settings,
      '--setting-sources','user',
      '--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
      '--no-chrome','--no-session-persistence',
      '--permission-mode','dontAsk',
      '--max-turns',String(options.maxTurns),
      '--max-budget-usd',String(options.budget),
      '--allowedTools','Bash,Read,Write,Edit,Glob,Grep',
    ];
    if(options.model)args.push('--model',options.model);
    return {root,workspace,contract,snapshotContract,verifierSnapshot,expectedChecks,contractDigest,claude,settings,sandboxProfile,postflightProfile,postflightReadOnly,auditDir,auditFile,runId,scratch,args,
      modelTimeoutMs:options.modelTimeoutMs??DEFAULT_MODEL_TIMEOUT_MS};
  } catch (error) {
    // Parsing and audit-directory validation can fail after mkdtempSync().
    // Do not leave trusted Hook settings or Seatbelt profiles behind.
    try { rmSync(root,{recursive:true,force:true}); } catch {}
    throw error;
  }
}
// This independent postflight runs under the SAME macOS write restrictions as the agent,
// but the parent captures its JSON over a pipe and writes the audit file itself.
// It deliberately executes declared checks again after Claude exits. Contracts should
// therefore use repeatable, side-effect-safe checks.
export async function runPostflight(config, env) {
  const startedAt=Date.now();
  return await new Promise(done=>{
    let finished=false, timedOut=false, stdoutBytes=0, stdoutChunks=[], errorText='', oversized=false, child, watchdog;
    const finish=(code,signal,error)=>{
      if(finished)return;
      finished=true;
      clearTimeout(watchdog);
      const cleanupError=terminateLaunchedGroup(child);
      child?.stdout?.destroy();child?.stderr?.destroy();
      let report=null, status='UNKNOWN';
      let reason=error?.message??(timedOut?'Postflight verification timed out':null);
      if(!reason && cleanupError) reason='Could not terminate postflight process group: '+cleanupError.message;
      if (!reason && !oversized) {
        try {
          report=JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'));
          if(!['VERIFIED','FAILED','UNKNOWN'].includes(report.status))throw Error('Invalid verifier status');
          const validTime=value=>typeof value==='string' && Number.isFinite(Date.parse(value)) &&
            new Date(value).toISOString()===value;
          const structuredCheck=c=>c && typeof c==='object' && !Array.isArray(c) &&
            typeof c.name==='string' && !!c.name.trim() && Array.isArray(c.argv) &&
            c.argv.length>0 && c.argv.every(arg=>typeof arg==='string' && !!arg.length) &&
            typeof c.passed==='boolean' &&
            (c.exitCode===null || (Number.isInteger(c.exitCode) && c.exitCode>=0)) &&
            (c.signal===null || typeof c.signal==='string') &&
            typeof c.timedOut==='boolean' &&
            (c.error===null || typeof c.error==='string');
          const unknownOutcome=c=>c.exitCode===null || c.signal!==null || c.timedOut || c.error!==null;
          const coherentReport=()=>{
            if(!report.checks.every(c=>c.passed===(!unknownOutcome(c) && c.exitCode===0)))return false;
            if(!report.checks.length)return report.status==='UNKNOWN' && typeof report.reason==='string' && !!report.reason.trim();
            const expected=report.checks.some(unknownOutcome)?'UNKNOWN':
              report.checks.some(c=>!c.passed)?'FAILED':'VERIFIED';
            return report.status===expected;
          };
          // Rejected audits must be well formed too. A malformed FAILED/UNKNOWN
          // report is a verifier protocol error, not trustworthy check evidence.
          if(report.schemaVersion!==1 || typeof report.id!=='string' || !report.id.trim() ||
             !Array.isArray(report.checks) || !report.checks.every(structuredCheck) ||
             !validTime(report.startedAt) || !validTime(report.finishedAt) ||
             Date.parse(report.finishedAt)<Date.parse(report.startedAt) || !coherentReport())
            throw Error('Malformed verifier report');
          // The verifier reports timestamps for failed and uncertain checks,
          // not only successful ones. Reject impossible chronology for every
          // status so a parent-owned rejection audit cannot cite a fabricated
          // 2020/2099 execution interval. Small clock jumps are tolerated.
          // This is consistency checking, not proof of a trusted clock.
          if(Date.parse(report.startedAt)<startedAt-5000 ||
             Date.parse(report.finishedAt)>Date.now()+5000) {
            throw Error('Verifier timestamps outside observed postflight window');
          }
          // Failed and uncertain reports are evidence too. Reject check identities
          // that do not match the pinned contract, instead of accepting a
          // well-shaped report describing unrelated commands. An empty UNKNOWN
          // report is allowed only for a coherent preflight error above.
          const declared=config.expectedChecks;
          if(report.checks.length && (
              report.checks.length!==declared.length || report.checks.some((check,index)=>
                check.name!==declared[index].name ||
                check.argv.length!==declared[index].argv.length ||
                check.argv.some((arg,i)=>arg!==declared[index].argv[i])))) {
            throw Error('Verifier checks differ from trusted contract');
          }
          // An exit-zero JSON object with only {status:'VERIFIED'} is not
          // executable evidence. Require one passing result for every trusted
          // contract check, with the same argv and original order.
          if(report.status==='VERIFIED'){
            if(
               !Array.isArray(report.checks) ||
               report.checks.length!==declared.length || report.checks.some((check,index)=>
                 !check || check.name!==declared[index].name ||
                 check.passed!==true || check.exitCode!==0 || check.signal!==null ||
                 check.timedOut!==false || check.error!==null ||
                 !Array.isArray(check.argv) || check.argv.length!==declared[index].argv.length ||
                 check.argv.some((arg,i)=>arg!==declared[index].argv[i]))) {
              throw Error('VERIFIED lacks passing evidence for every declared check');
            }
          }
          const expectedCode={VERIFIED:0,FAILED:1,UNKNOWN:2}[report.status];
          if (code!==expectedCode)throw Error('Verifier exit code disagrees with its status');
          status=report.status;
        }catch(e){reason='Invalid independent verification result: '+e.message;report=null;}
      } else if(oversized) reason='Verifier output exceeded size cap';
      done({status,report,reason,exitCode:code,signal,stderr:errorText.slice(-2048),durationMs:Date.now()-startedAt});
    };
    try {
      child=spawn('/usr/bin/sandbox-exec',
        ['-f',config.postflightProfile??config.sandboxProfile,process.execPath,config.verifierSnapshot,'verify','--contract',config.snapshotContract],
        {cwd:config.workspace,env,stdio:['ignore','pipe','pipe'],detached:true});
      trackLaunchedGroup(child);
      child.stdout.on('data',data=>{
        if(oversized)return;
        stdoutBytes+=data.length;
        if(stdoutBytes>POSTFLIGHT_STDOUT_LIMIT){
          oversized=true;
          terminateLaunchedGroup(child);
          return;
        }
        stdoutChunks.push(data);
      });
      child.stderr.on('data',data=>{errorText=(errorText+data.toString()).slice(-2048);});
      child.on('error',e=>finish(null,null,e));
      // Exit can precede the final stdout chunk. Stop ordinary descendants
      // promptly, then parse only after all streams close. A detached pipe
      // holder delays close until the watchdog rejects the verification.
      child.on('exit',()=>terminateLaunchedGroup(child));
      child.on('close',(code,signal)=>finish(code,signal,null));
    }catch(e){finish(null,null,e);return;}
    watchdog=setTimeout(()=>{
      timedOut=true;
      finish(null,'SIGKILL',new Error('Postflight verification timed out'));
    },POSTFLIGHT_TIMEOUT_MS);
  });
}
// Stop normal descendants after a launcher process exits or exceeds its budget.
// Descendants that create a new POSIX process group are outside this boundary.
function terminateLaunchedGroup(child) {
  if (!child?.pid || !ACTIVE_LAUNCHED_GROUPS.has(child.pid)) return null;
  try {
    process.kill(-child.pid,'SIGKILL');
    ACTIVE_LAUNCHED_GROUPS.delete(child.pid);
    return null;
  } catch (error) {
    if (error?.code === 'ESRCH') {
      ACTIVE_LAUNCHED_GROUPS.delete(child.pid);
      return null; // no surviving group
    }
    try { child.kill('SIGKILL'); } catch {}
    return error;
  }
}
function checkContractDigest(config){
  try{
    return createHash('sha256').update(readFileSync(config.contract)).digest('hex')===config.contractDigest;
  }catch{return false;}
}
export async function execute(config, {dryRun=false}={}) {
  if (dryRun) {
    console.log(JSON.stringify({mode:'dry-run',workspace:config.workspace,contract:config.contract,
      contractOutsideWorkspace:true,auditOutsideWorkspace:true,auditDir:config.auditDir,
      trustedHookOutsideWorkspace:true,sandboxProfileOutsideWorkspace:true,launcherOutsideWorkspace:true,
      directPostflightWorkspaceWritesAllowed:!config.postflightReadOnly,
      notice:'Experimental macOS write boundary; parent re-verifies checks and writes a per-run audit record'},null,2));
    return 0;
  }
  const uninstallInterruptCleanup=installInterruptCleanup(config.root);
  try {
  const sessionStarted=Date.now();
  const env={...process.env,TMPDIR:config.scratch+'/'};
  // Remove credentials and common runtime-injection environment variables.
  for(const key of Object.keys(env)) {
    if (/(TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY)/i.test(key) ||
        /^(NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|DYLD_.*|LD_.*)$/i.test(key)) delete env[key];
  }
  const modelStarted=Date.now();
  const model=await new Promise(done=>{
    let settled=false;
    let watchdog;
    const finish=(code,signal,error,timedOut=false)=>{
      if(settled)return;
      settled=true;
      clearTimeout(watchdog);
      const cleanupError=terminateLaunchedGroup(child);
      const finalError=error ?? (cleanupError
        ? new Error('Could not terminate model process group: '+cleanupError.message)
        : null);
      done({exitCode:code,signal,error:finalError?.message??null,timedOut});
    };
    let child;
    try {
      child=spawn('/usr/bin/sandbox-exec',['-f',config.sandboxProfile,config.claude,...config.args],{
        cwd:config.workspace,env,stdio:['ignore','inherit','inherit'],
        // An isolated process group allows the watchdog to terminate normal
        // descendants of a hung model, not only the sandbox-exec wrapper.
        detached:true,
      });
      trackLaunchedGroup(child);
    }catch(e){finish(null,null,e);return;}
    child.on('error',e=>finish(null,null,e));
    child.on('exit',(code,signal)=>finish(code,signal,null));
    watchdog=setTimeout(()=>{
      finish(null,'SIGKILL',new Error('Model execution timed out'),true);
    },config.modelTimeoutMs??DEFAULT_MODEL_TIMEOUT_MS);
  });
  const modelDurationMs=Date.now()-modelStarted;
  // The Hook output is not trusted as a durable audit record. The parent performs
  // a fresh, supervised verification even when the model exits unsuccessfully.
  let postflight;
  const contractUnchangedBeforePostflight=checkContractDigest(config);
  if(contractUnchangedBeforePostflight){
    postflight=await runPostflight(config,env);
  }else{
    postflight={status:'UNKNOWN',report:null,reason:'Authoritative contract changed during session',exitCode:null};
  }
  if (contractUnchangedBeforePostflight && !checkContractDigest(config)) {
    postflight={status:'UNKNOWN',report:null,reason:'Authoritative contract changed during verification',exitCode:null};
  }
  const accepted=model.exitCode===0&&!model.error&&!model.timedOut&&postflight.status==='VERIFIED';
  const audit={
    schemaVersion:1,type:'protected-postflight',runId:config.runId,
    recordedAt:new Date().toISOString(),workspace:config.workspace,
    contract:config.contract,contractSha256:config.contractDigest,
    modelExitCode:model.exitCode,modelSignal:model.signal,modelError:model.error,
    modelTimedOut:model.timedOut??false,
    status:postflight.status,accepted,reason:postflight.reason,
    // An accepted audit proves the declared checks passed at this instant.
    // A separately detached descendant can still mutate the workspace later.
    verificationScope:'declared-checks-at-recorded-time',
    descendantContainment:'process-group-best-effort',
    workspaceQuiescenceEstablished:false,
    // The declared argv and verifier bytes are pinned, but check scripts and
    // their transitive inputs may remain inside the model-writable workspace.
    // This is an explicit limit, not a successful check-integrity assertion.
    declaredCheckImplementationsPinned:false,
    // Applies only to direct filesystem operations by the sandboxed verifier tree.
    // Scratch remains writable; network/unsandboxed services are not contained.
    directPostflightWorkspaceWritesAllowed:!config.postflightReadOnly,
    verificationExitCode:postflight.exitCode,verification:postflight.report,
    timings:{modelDurationMs,postflightDurationMs:postflight.durationMs??null,totalDurationMs:Date.now()-sessionStarted},
  };
  try {
    writeFileSync(config.auditFile,JSON.stringify(audit,null,2)+'\n',{flag:'wx',mode:0o600});
    console.error('AgentGate trusted audit: '+config.auditFile+' (status='+audit.status+', accepted='+accepted+')');
    if(accepted){
      console.error('AgentGate: declared checks passed; workspace quiescence NOT established (detached writers may remain).');
      console.error('AgentGate: check implementation inputs NOT pinned (workspace-local tests may be changed by the model).');
    }
  }catch(e){
    console.error('AgentGate: could not save protected audit record: '+e.message);
    return 2;
  }
  if(!accepted){
    console.error('AgentGate: completion not verified'+(audit.reason?' ('+audit.reason+')':''));
    return model.exitCode&&model.exitCode!==0?model.exitCode:2;
  }
  return 0;
  } finally {
    stopActiveGroups();
    uninstallInterruptCleanup();
  }
}
export async function main(argv=process.argv.slice(2)) {
  if(argv.length===1 && argv[0]==='--self-test') {
    const {selfTest}=await import('./scripts/protected-smoke.mjs');
    return selfTest();
  }
  const help='Usage: agentgate-protected --self-test (offline macOS trial)\n       agentgate-protected --workspace /ABS/APP --contract /ABS/TRUSTED/contract.json --prompt "Task" [--dry-run] [--claude PATH] [--max-turns 3] [--budget 0.50] [--model-timeout-ms 600000] [--postflight-read-only] [--audit-dir /TRUSTED/DIR]\n' +
   'Experimental macOS launch only. Contract, CLI and launcher must be outside writable workspace. No general sandbox security guarantee.';
  // Help is a standalone command. Mixed launch flags must never return exit 0
  // without running the declared verification.
  if (argv.length===1 && (argv[0]==='--help' || argv[0]==='-h')) {console.log(help);return 0;}
  let ctx;
  try {
    ctx=prepare(parseArgs(argv));
    return await execute(ctx,{dryRun:argv.includes('--dry-run')});
  } catch(e) {console.error('AgentGate protected launcher: '+e.message);return 2;}
  finally {if(ctx?.root) rmSync(ctx.root,{recursive:true,force:true});}
}
if (process.argv[1] && realpathSync(process.argv[1])===realpathSync(SELF)) process.exitCode=await main();
