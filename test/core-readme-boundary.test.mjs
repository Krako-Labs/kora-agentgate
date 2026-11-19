import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const read = relative => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

test('future Core-only public README is distinct from ephemeral private preview and reviewer pins correct source', () => {
  const preview = read('docs/CORE_ONLY_PREVIEW.md');
  const publicReadme = read('docs/CORE_ONLY_RELEASE_README.md');
  const reviewer = read('docs/CORE_ONLY_INDEPENDENT_TESTER_CHECKLIST.md');
  const smoke = read('scripts/core-only-smoke.mjs');
  assert.match(preview, /private:true/);
  assert.match(preview, /non-publishable|NOT READY FOR PUBLIC RELEASE/);
  assert.match(smoke, /readmeSource=releaseShapeDryRun \? 'docs\/CORE_ONLY_RELEASE_README\.md' : 'docs\/CORE_ONLY_PREVIEW\.md'/);
  assert.match(smoke, /copy\(readmeSource,'README\.md'\)/);
  assert.match(publicReadme, /^# AgentGate Core\b/m);
  assert.match(publicReadme, /npm install --save-dev --ignore-scripts "\$ARTIFACT_PATH"/);
  assert.match(publicReadme, /VERIFIED/);
  assert.match(publicReadme, /FAILED/);
  assert.match(publicReadme, /UNKNOWN/);
  assert.match(publicReadme, /--claude-hook/);
  assert.match(publicReadme, /not a security sandbox|does not provide process containment/i);
  assert.doesNotMatch(publicReadme, /private:true|local package preview|maintainers produce the local preview/i);
  assert.match(reviewer, /\['README\.md','docs\/CORE_ONLY_RELEASE_README\.md'\]/);
  assert.match(reviewer, /packaged README must match `docs\/CORE_ONLY_RELEASE_README\.md`/);
  assert.doesNotMatch(reviewer, /\['README\.md','docs\/CORE_ONLY_PREVIEW\.md'\]/);
});


test('approved Core-only README install example fails closed on a wrong checksum', t => {
  const readme = read('docs/CORE_ONLY_RELEASE_README.md');
  const install = readme.split('## Install the approved package')[1]?.split('## Verify your project')[0];
  const script = install?.match(/\`\`\`sh\n([\s\S]*?)\n\`\`\`/)?.[1];
  assert.ok(script, 'release README must include a runnable shell install example');
  assert.match(script, /EXPECTED_SHA256=/, 'install must pin the official SHA-256');
  assert.match(script, /ARTIFACT_PATH=/, 'install must use the same artifact for hash and npm');
  const root = mkdtempSync(join(tmpdir(), 'agentgate install checksum é space-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const artifact = join(root, 'official artifact é space.tgz');
  writeFileSync(artifact, 'synthetic local package bytes; never install');
  const digest = createHash('sha256').update(readFileSync(artifact)).digest('hex');
  const shellQuote = value => "'" + value.replaceAll("'", "'\''") + "'";
  const run = (label, hash) => {
    const cwd = join(root, label);
    const bin = join(cwd, 'mockbin');
    mkdirSync(bin, {recursive:true});
    // Stub npm to observe attempts to install without using a network or actual package.
    const fakeNpm = '#!/bin/sh\nprintf "attempted\\n" > npm-called\n' +
      'mkdir -p node_modules/.bin\n' +
      'printf \'#!/bin/sh\\nprintf "Usage: agentgate\\n"\\n\' > node_modules/.bin/agentgate\n' +
      'chmod +x node_modules/.bin/agentgate\n';
    writeFileSync(join(bin, 'npm'), fakeNpm, {mode:0o755});
    const executable = script
      .replace(/^ARTIFACT_PATH=.*$/m, 'ARTIFACT_PATH=' + shellQuote(artifact))
      .replace(/^EXPECTED_SHA256=.*$/m, 'EXPECTED_SHA256=' + hash);
    const result = spawnSync('/bin/sh', ['-c', executable], {
      cwd, env:{...process.env,PATH:bin+':'+process.env.PATH},
      encoding:'utf8', timeout:10000,
    });
    assert.ifError(result.error);
    return {result, attempted:existsSync(join(cwd,'npm-called'))};
  };
  const placeholder = run('placeholder', 'REPLACE_WITH_OFFICIAL_64_CHARACTER_HASH');
  assert.equal(placeholder.attempted, false, 'placeholder must not invoke npm');
  const mismatch = run('mismatch', '0'.repeat(64) === digest ? '1'.repeat(64) : '0'.repeat(64));
  assert.equal(mismatch.attempted, false, 'wrong hash must not invoke npm');
  const valid = run('valid', digest);
  assert.equal(valid.result.status, 0, valid.result.stderr);
  assert.equal(valid.attempted, true, 'matching hash must permit the install');
  assert.match(valid.result.stdout, /Usage: agentgate/);
});

test('future Core-only README install disables package lifecycle scripts', t => {
  const install = read('docs/CORE_ONLY_RELEASE_README.md')
    .split('## Install the approved package')[1]?.split('## Verify your project')[0];
  const script = install?.match(/```sh\n([\s\S]*?)\n```/)?.[1];
  assert.ok(script, 'expected real installation shell example');
  const root=mkdtempSync(join(tmpdir(),'agentgate README lifecycle é '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'source');
  const consumer=join(root,'consumer');
  mkdirSync(source);mkdirSync(consumer);
  const marker=join(root,'unexpected-postinstall-marker');
  writeFileSync(join(source,'package.json'),JSON.stringify({
    name:'agentgate-lifecycle-test-fixture',version:'1.0.0',
    bin:{agentgate:'agentgate.cjs'},
    scripts:{postinstall:'node postinstall.cjs'},
  }));
  writeFileSync(join(source,'agentgate.cjs'),'#!/usr/bin/env node\nconsole.log("Usage: agentgate verify")\n',{mode:0o755});
  writeFileSync(join(source,'postinstall.cjs'),
    'require("node:fs").writeFileSync(process.env.AGENTGATE_TEST_POSTINSTALL_MARKER,"executed")\n');
  const packed=spawnSync('npm',['pack','--ignore-scripts','--offline','--silent','--pack-destination',root],{
    cwd:source,encoding:'utf8',timeout:15000,
  });
  assert.ifError(packed.error);
  assert.equal(packed.status,0,packed.stderr);
  const archive=join(root,packed.stdout.trim().split('\n').at(-1));
  const digest=createHash('sha256').update(readFileSync(archive)).digest('hex');
  const shellQuote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
  const executable=script.replace(/^ARTIFACT_PATH=.*$/m,'ARTIFACT_PATH='+shellQuote(archive))
    .replace(/^EXPECTED_SHA256=.*$/m,'EXPECTED_SHA256='+digest);
  writeFileSync(join(consumer,'package.json'),'{"name":"agentgate-install-test","private":true}');
  const result=spawnSync('/bin/sh',['-c',executable],{
    cwd:consumer,encoding:'utf8',timeout:25000,
    env:{...process.env,AGENTGATE_TEST_POSTINSTALL_MARKER:marker},
  });
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  assert.ok(existsSync(join(consumer,'node_modules','.bin','agentgate')),'real install must create CLI');
  assert.equal(existsSync(marker),false,'documentation must not allow install lifecycle execution');
});
