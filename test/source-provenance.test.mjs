import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {inspectSource} from '../scripts/source-provenance.mjs';

const repo=resolve(fileURLToPath(new URL('..',import.meta.url)));
test('source identity detects content hidden by Git assume-unchanged index flag',()=>{
 const scratch=mkdtempSync(join(tmpdir(),'agentgate-provenance é space-'));
 const clone=join(scratch,'source');
 const git=(args,cwd=clone)=>{
  const r=spawnSync('git',args,{cwd,encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr||r.error?.message);
  return r.stdout;
 };
 try{
  git(['clone','--quiet','--local','--no-hardlinks',repo,clone],scratch);
  const clean=inspectSource(clone);
  assert.equal(clean.sourceTreeDirty,false);
  assert.equal(clean.sourceBytesMatchHead,true);
  const file=join(clone,'agentgate.mjs');
  writeFileSync(file,readFileSync(file,'utf8')+'\n// isolated altered tracked bytes\n');
  git(['update-index','--assume-unchanged','agentgate.mjs']);
  assert.equal(git(['status','--porcelain=v1']).trim(),'','Git status should hide this mutation');
  const hidden=inspectSource(clone);
  assert.equal(hidden.sourceCommit,clean.sourceCommit);
  assert.equal(hidden.sourceTreeDirty,true);
  assert.equal(hidden.sourceBytesMatchHead,false);
  assert.equal(hidden.sourceCommitIdentifiesCurrentTree,false);
 }finally{
  rmSync(scratch,{recursive:true,force:true});
 }
});


test('source identity rejects executable mode hidden by Git assume-unchanged',()=>{
 const scratch=mkdtempSync(join(tmpdir(),'agentgate-mode é space-'));
 const clone=join(scratch,'source');
 const git=(args,cwd=clone)=>{
  const r=spawnSync('git',args,{cwd,encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr||r.error?.message);
  return r.stdout;
 };
 try{
  git(['clone','--quiet','--local','--no-hardlinks',repo,clone],scratch);
  const clean=inspectSource(clone);
  assert.equal(clean.sourceTreeDirty,false);
  assert.equal(clean.sourceModesMatchHead,true);
  const file=join(clone,'protected-runner.mjs'); // committed 100755
  chmodSync(file,0o644);
  git(['update-index','--assume-unchanged','protected-runner.mjs']);
  assert.equal(git(['status','--porcelain=v1']).trim(),'','Git status hides the executable-mode mutation');
  const hidden=inspectSource(clone);
  assert.equal(hidden.sourceBytesMatchHead,true,'The file contents are unchanged');
  assert.equal(hidden.sourceModesMatchHead,false,'The executable mode must be checked');
  assert.equal(hidden.sourceTreeDirty,true);
  assert.equal(hidden.sourceCommitIdentifiesCurrentTree,false);
 }finally{
  rmSync(scratch,{recursive:true,force:true});
 }
});
