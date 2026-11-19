import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../agentgate.mjs',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'agentgate-regression-'));
test('descendant holding stdout cannot extend timeout',()=>{
 const contract=join(dir,'descendant.json');writeFileSync(contract,JSON.stringify({checks:[{name:'descendant',argv:['bash','-c','(sleep 5 &) ; echo done'],timeoutMs:1000}]}));
 // The subprocess deadline is the hard hang bound; assert UNKNOWN rather than wall time.
 const r=spawnSync(process.execPath,[cli,'verify','--contract',contract],{timeout:4000,encoding:'utf8'});
 // Process exit alone is not complete output evidence. Keep the gate bounded,
 // but do not certify a check while its stdout remains open in descendants.
 assert.equal(r.status,2);assert.equal(JSON.parse(r.stdout).status,'UNKNOWN');
 assert.equal(JSON.parse(r.stdout).checks[0].timedOut,true);
});
test('evidence write errors fail closed',()=>{
 const contract=join(dir,'pass.json');writeFileSync(contract,JSON.stringify({checks:[{argv:[process.execPath,'-e','process.exit(0)']}]}));
 const r=spawnSync(process.execPath,[cli,'verify','--contract',contract,'--evidence',join(dir,'missing','evidence.json')],{timeout:5000,encoding:'utf8'});
 assert.equal(r.status,0);assert.equal(JSON.parse(readFileSync(join(dir,'missing','evidence.json'),'utf8')).status,'VERIFIED');
 const bad=spawnSync(process.execPath,[cli,'verify','--contract',contract,'--evidence','/dev/null/fail.json'],{timeout:5000,encoding:'utf8'});
 assert.equal(bad.status,2);assert.equal(JSON.parse(bad.stdout).status,'UNKNOWN');
});
test('Linux /proc evidence write is bounded and UNKNOWN', {skip:process.platform!=='linux'},()=>{
 const contract=join(dir,'linux-pass.json');writeFileSync(contract,JSON.stringify({checks:[{argv:[process.execPath,'-e','process.exit(0)']}]}));
 const r=spawnSync(process.execPath,[cli,'verify','--contract',contract,'--evidence','/proc/nope/ev.json'],{timeout:7000,encoding:'utf8'});
 assert.equal(r.status,2);
 assert.equal(JSON.parse(r.stdout).status,'UNKNOWN');
});
