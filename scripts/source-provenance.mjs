// Conservative Git source identity check for local package acceptance.
// Git status alone can hide changed bytes marked assume-unchanged/skip-worktree.
import {spawnSync} from 'node:child_process';
import {readFileSync,readlinkSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

export function inspectSource(repo){
 const git=args=>{
  const r=spawnSync('git',args,{cwd:repo,encoding:'utf8',maxBuffer:4*1024*1024,timeout:15000});
  if(r.error||r.status!==0||r.signal)throw new Error('Git source verification unavailable');
  return r.stdout;
 };
 const sourceCommit=git(['rev-parse','--verify','HEAD']).trim();
 if(!/^[0-9a-f]{40}$/.test(sourceCommit))throw new Error('Invalid Git revision');
 const workState=git(['status','--porcelain=v1','--untracked-files=all']);
 const tree=git(['ls-tree','-r','-z','HEAD']).split('\0').filter(Boolean);
 // Compare working bytes to committed blobs rather than trusting index hints.
 const sourceBytesMatchHead=tree.length>0&&tree.every(line=>{
  const parsed=/^(100644|100755|120000) blob ([a-f0-9]{40})\t(.+)$/.exec(line);
  if(!parsed)return false; // submodules and unsupported modes are unverified.
  try{
   const path=join(repo,parsed[3]),stat=lstatSync(path);
   if(parsed[1]==='120000'?!stat.isSymbolicLink():!stat.isFile())return false;
   const bytes=parsed[1]==='120000'?Buffer.from(readlinkSync(path)):readFileSync(path);
   return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')===parsed[2];
  }catch{return false}
 });
 // Git tracks executable bits as well as content. An assume-unchanged flag
 // can conceal a chmod change from porcelain status, even with matching blobs.
 const sourceModesMatchHead=tree.length>0&&tree.every(line=>{
  const parsed=/^(100644|100755|120000) blob ([a-f0-9]{40})\t(.+)$/.exec(line);
  if(!parsed)return false;
  try{
   const stat=lstatSync(join(repo,parsed[3]));
   if(parsed[1]==='120000')return stat.isSymbolicLink();
   return stat.isFile() && Boolean(stat.mode&0o111)===(parsed[1]==='100755');
  }catch{return false}
 });
 const sourceTreeDirty=workState.trim().length>0||!sourceBytesMatchHead||!sourceModesMatchHead;
 return {sourceCommit,sourceTreeDirty,sourceCommitIdentifiesCurrentTree:!sourceTreeDirty,
  sourceBytesMatchHead,sourceModesMatchHead};
}
