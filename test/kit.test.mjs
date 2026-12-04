import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  asset, at, cardFiles, cardFilesTwo, channelDraft, kitDraft, observed, scenario, southFiles,
  voiceFiles, voiceFilesTwo,
} from '../examples/scenario.mjs';
import { fixture } from './fixture.mjs';

const cli = fileURLToPath(new URL('../bin/lesson-receipts.mjs', import.meta.url));

function voiceOne() {
  return channelDraft({ release: 'voice-one', channel: 'voice', version: 1, files: voiceFiles, expires: at(200) });
}
function cardsOne() {
  return channelDraft({ release: 'cards-one', channel: 'cards', version: 1, files: cardFiles, expires: at(200) });
}
function voiceTwo() {
  return channelDraft({ release: 'voice-two', channel: 'voice', version: 2, files: voiceFilesTwo, expires: at(200) });
}
function cardsTwo() {
  return channelDraft({ release: 'cards-two', channel: 'cards', version: 2, files: cardFilesTwo, expires: at(200) });
}
function southSolo() {
  return channelDraft({ release: 'starter-solo', channel: 'starter', version: 2, sites: ['south'],
    title: '南侧单渠道基础课', files: southFiles, expires: at(200) });
}

// 两类资料由不同人员各自报审、独立复核并批准。
function approvePair(f, pair, minute) {
  if (pair === 'one') {
    f.publishRelease(voiceOne(), minute, minute + 2, { editor: 'voicewriter', reviewer: 'voicereviewer' });
    f.publishRelease(cardsOne(), minute + 2, minute + 4, { editor: 'cardwriter', reviewer: 'cardreviewer' });
  } else {
    f.publishRelease(voiceTwo(), minute, minute + 4, { editor: 'voicewriter', reviewer: 'voicereviewer' });
    f.publishRelease(cardsTwo(), minute + 2, minute + 6, { editor: 'cardwriter', reviewer: 'cardreviewer' });
  }
}

function kitOne(options = {}) {
  return kitDraft('elderly-kit-1', [
    { channel: 'voice', release: 'voice-one' },
    { channel: 'cards', release: 'cards-one' },
  ], ['north'], { starts: at(16), expires: at(199), ...options });
}
function kitTwo(options = {}) {
  return kitDraft('elderly-kit-2', [
    { channel: 'voice', release: 'voice-two' },
    { channel: 'cards', release: 'cards-two' },
  ], ['north'], { starts: at(38), expires: at(199), ...options });
}

function completeOldKit(f, voiceMinute = 20, cardsMinute = 21) {
  f.record('north', 1, voiceMinute, voiceMinute, 'voice-one', voiceFiles, { channel: 'voice' });
  f.record('north', 1, cardsMinute, cardsMinute, 'cards-one', cardFiles, { channel: 'cards' });
}
function completeNewKit(f, voiceMinute = 40, cardsMinute = 41) {
  f.record('north', 2, voiceMinute, voiceMinute, 'voice-two', voiceFilesTwo, { channel: 'voice' });
  f.record('north', 2, cardsMinute, cardsMinute, 'cards-two', cardFilesTwo, { channel: 'cards' });
}

test('kit recognition pins two separately approved matched versions and designates sites', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  const accepted = f.recognizeKit(kitOne(), 15);
  assert.equal(accepted.status, 'recognized');
  assert.deepEqual(accepted.parts.map((part) => [part.channel, part.release]),
    [['cards', 'cards-one'], ['voice', 'voice-one']]);
  const rollup = f.query('kit', { kit: 'elderly-kit-1' }, 16);
  assert.equal(rollup.total, 1);
  assert.equal(rollup.items[0].site, 'north');
  assert.equal(rollup.items[0].status, 'incomplete');
  assert.equal(rollup.counts.incomplete, 1);
  assert.deepEqual(rollup.items[0].parts.map((part) => part.status).sort(),
    ['awaiting_current_receipt', 'awaiting_current_receipt']);

  // 重复套件号（使用不同请求编号，走到业务唯一性校验）
  assert.throws(() => f.recognizeKit(kitOne(), 16, 'supervisor', 16, 'kit-duplicate-request'),
    { code: 'kit_exists' });
  // 引用未登记稿
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-ghost', parts: [
    { channel: 'voice', release: 'ghost' }, { channel: 'cards', release: 'cards-one' }] }), 17),
  { code: 'unknown_release' });
  // 渠道与稿号不符（拿 cards 稿冒充 voice 槽位）
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-channel', parts: [
    { channel: 'voice', release: 'cards-one' }, { channel: 'cards', release: 'cards-one' }] }), 18),
  { code: 'kit_part_channel' });
  // 未批准的版本不能入套
  const pending = channelDraft({ release: 'voice-pending', channel: 'voice', version: 2,
    files: voiceFiles, expires: at(200) });
  f.submit('proposal-pending', 19, 'voicewriter', 'proposal', pending);
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-unapproved', parts: [
    { channel: 'voice', release: 'voice-pending' }, { channel: 'cards', release: 'cards-one' }] }), 20),
  { code: 'kit_release_unapproved' });
  // 非课程负责人角色不能办理成套认可
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-role' }), 21, 'northkey'), { code: 'role_scope' });
  // 套件指定站点超出部件投放范围
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-site', sites: ['south'] }), 22),
    { code: 'kit_site_scope' });
  // 有效期区间无效
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-window', starts: at(25), expires: at(20) }), 23),
    { code: 'kit_window' });
  // 套件有效期超出部件版本有效期，相配窗口不成立
  assert.throws(() => f.recognizeKit(kitOne({ kit: 'bad-expiry', starts: at(25), expires: at(201) }), 24),
    { code: 'kit_match_window' });
  assert.equal(f.register.audit().projection, 'verified');
});

test('partial receipts show exactly what the new kit lacks; full evidence completes the switch', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);

  const before = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 16);
  assert.equal(before.status, 'incomplete');
  assert.equal(before.switchCompleted, false);
  assert.equal(before.completedParts, 0);
  assert.deepEqual(before.missing.map((item) => item.channel).sort(), ['cards', 'voice']);
  assert.equal(before.continuation.usable, false);
  assert.ok(before.continuation.blockers.some((blocker) => blocker.code === 'missing_on_site_evidence'));

  // 语音侧已实测签收且清单一致；提示卡仍无依据
  f.record('north', 1, 20, 20, 'voice-one', voiceFiles, { channel: 'voice' });
  const oneSide = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 20);
  assert.equal(oneSide.status, 'incomplete');
  assert.equal(oneSide.completedParts, 1);
  const voicePart = oneSide.parts.find((part) => part.channel === 'voice');
  const cardsPart = oneSide.parts.find((part) => part.channel === 'cards');
  assert.equal(voicePart.status, 'ready');
  assert.equal(voicePart.evidence.sequence, 1);
  assert.equal(cardsPart.status, 'awaiting_current_receipt');
  assert.deepEqual(oneSide.missing.map((item) => item.channel), ['cards']);

  // 提示卡补齐后，整套才可查到对应现场依据并完成切换
  f.record('north', 1, 21, 21, 'cards-one', cardFiles, { channel: 'cards' });
  const complete = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 22);
  assert.equal(complete.status, 'ready');
  assert.equal(complete.switchCompleted, true);
  assert.equal(complete.completedParts, 2);
  assert.equal(complete.continuation.usable, true);
  assert.deepEqual(complete.continuation.blockers, []);
  assert.deepEqual(complete.stationKeys.sort(), ['northkey']);

  // 站点总览同时带出来套件状态，但原单渠道核验结论保持独立
  const station = f.query('station', { site: 'north', channel: 'voice' }, 22);
  assert.equal(station.status, 'ready');
  assert.deepEqual(station.kits.map((row) => [row.kit, row.status]), [['elderly-kit-1', 'ready']]);
  assert.equal(f.register.audit().projection, 'verified');
});

test('inventory mismatch and out-of-order proof surface in the kit missing detail', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  // 语音回执实测清单与批准版本不符
  f.record('north', 1, 20, 20, 'voice-one',
    [asset('voice/lesson-01.mp3', '不一样的内容')], { channel: 'voice' });
  const mismatch = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 20);
  const voice = mismatch.parts.find((part) => part.channel === 'voice');
  assert.equal(voice.status, 'inventory_mismatch');
  assert.deepEqual(voice.difference.changed, ['voice/lesson-01.mp3']);
  assert.deepEqual(voice.difference.missing, ['voice/lesson-02.mp3']);
  assert.equal(mismatch.status, 'incomplete');

  // 提示卡先到序号 2（后件），本渠道序号 1 缺失，套件应报待补与缺号范围
  f.submit('north-cards-2', 21, 'northkey', 'receipt',
    observed('north', 2, 'cards-one', cardFiles, { channel: 'cards' }));
  const pending = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 21);
  const cards = pending.parts.find((part) => part.channel === 'cards');
  assert.equal(cards.status, 'awaiting_prior_receipt');
  assert.deepEqual(cards.gaps, [{ start: 1, end: 1 }]);
  assert.ok(pending.missing.find((item) => item.channel === 'cards' && item.gaps));
  assert.equal(f.register.audit().projection, 'verified');
});

test('new matched kit switches only on its own pins; the previous qualified kit keeps working', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  completeOldKit(f);
  assert.equal(f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 22).status, 'ready');

  approvePair(f, 'two', 30);
  f.recognizeKit(kitTwo(), 37);
  // 第二套证据未齐时，套件视图只认自己钉住的版本，绝不拼各渠道最新版
  const mixed = f.query('kit', { kit: 'elderly-kit-2', site: 'north' }, 38);
  assert.equal(mixed.status, 'incomplete');
  assert.deepEqual(mixed.parts.map((part) => [part.channel, part.release]),
    [['cards', 'cards-two'], ['voice', 'voice-two']]);

  completeNewKit(f);
  assert.equal(f.query('kit', { kit: 'elderly-kit-2', site: 'north' }, 42).status, 'ready');

  // 新套切换后，旧套仍钉在旧版本证据上且仍合格，可继续沿用
  const oldKit = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 42);
  assert.equal(oldKit.status, 'ready');
  assert.equal(oldKit.continuation.usable, true);
  assert.deepEqual(oldKit.parts.map((part) => [part.channel, part.release, part.evidence.sequence]),
    [['cards', 'cards-one', 1], ['voice', 'voice-one', 1]]);

  // 套件列表同时保留两套，且按站点过滤
  const list = f.query('kits', {}, 42);
  assert.deepEqual(list.items.map((row) => row.id), ['elderly-kit-1', 'elderly-kit-2']);
  assert.equal(f.query('kits', { site: 'north' }, 42).total, 2);
  assert.equal(f.query('kits', { site: 'south' }, 42).total, 0);
  assert.equal(f.register.audit().projection, 'verified');
});

test('suspending the new kit card part stops only that kit; the old kit remains continuable', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  completeOldKit(f);
  approvePair(f, 'two', 30);
  f.recognizeKit(kitTwo(), 37);
  completeNewKit(f);

  // 南侧始终只走原单渠道 starter，不进入任何套件
  f.publishRelease(southSolo(), 43, 45);
  f.record('south', 1, 46, 46, 'starter-solo', southFiles);
  const southStation = f.query('station', { site: 'south', channel: 'starter' }, 47);
  assert.equal(southStation.status, 'ready');
  assert.deepEqual(southStation.kits, []);

  // 立即停用第二套的提示卡部件
  f.submit('stop-cards-two', 48, 'custodian', 'suspension',
    { release: 'cards-two', reason: '提示卡二版发现错印，立即停用' });

  const stoppedKit = f.query('kit', { kit: 'elderly-kit-2', site: 'north' }, 48);
  assert.equal(stoppedKit.status, 'suspended');
  assert.equal(stoppedKit.switchCompleted, false);
  const blocked = stoppedKit.parts.find((part) => part.channel === 'cards');
  assert.equal(blocked.publication, 'suspended');
  assert.equal(blocked.status, 'suspended');
  assert.ok(stoppedKit.continuation.blockers
    .some((b) => b.code === 'part_suspended' && b.release === 'cards-two'));
  const rollup = f.query('kit', { kit: 'elderly-kit-2' }, 48);
  assert.deepEqual(rollup.counts, { suspended: 1 });

  // 第一套不含被停部件：值班人可确认其本身在有效期内且现场原材料仍有实测依据
  const continueOld = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 48);
  assert.equal(continueOld.status, 'ready');
  assert.equal(continueOld.continuation.kitWindowValid, true);
  assert.equal(continueOld.continuation.materialsAvailable, true);
  assert.equal(continueOld.continuation.usable, true);

  // 停用影响面在课件视图上可查：只有引用该稿的套件被关联
  assert.deepEqual(f.query('release', { release: 'cards-two' }, 48).kits, ['elderly-kit-2']);
  assert.deepEqual(f.query('release', { release: 'cards-one' }, 48).kits, ['elderly-kit-1']);
  assert.equal(f.query('release', { release: 'voice-two' }, 48).status, 'published');

  // 南侧独立渠道与北侧未被停用的 voice-two 单渠道核验均不受影响
  assert.equal(f.query('station', { site: 'south', channel: 'starter' }, 48).status, 'ready');
  assert.equal(f.query('station', { site: 'north', channel: 'voice' }, 48).status, 'ready');
  assert.equal(f.register.audit().projection, 'verified');
});

test('suspending an old kit part stops that kit only while the newer kit stays ready', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  completeOldKit(f);
  approvePair(f, 'two', 30);
  f.recognizeKit(kitTwo(), 37);
  completeNewKit(f);

  f.submit('stop-voice-one', 49, 'custodian', 'suspension',
    { release: 'voice-one', reason: '旧版语音导学停用' });
  assert.equal(f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 49).status, 'suspended');
  const oldBlocked = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 49)
    .parts.find((part) => part.channel === 'voice');
  assert.equal(oldBlocked.publication, 'suspended');
  assert.equal(f.query('kit', { kit: 'elderly-kit-2', site: 'north' }, 49).status, 'ready');
  assert.equal(f.query('kit', { kit: 'elderly-kit-2', site: 'north' }, 49).continuation.usable, true);
  assert.equal(f.register.audit().projection, 'verified');
});

test('kit aliases and alternate body fields are accepted through signed evidence and views', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  // kind 别名 bundle + 按渠道命名的槽位（值为稿号字符串 / 部件对象）
  const body = {
    kit: 'alias-kit', title: '别名套件', sites: ['north'],
    voice: 'voice-one', cards: { release: 'cards-one' }, starts: at(16), expires: at(199),
  };
  const result = f.submit('alias-kit-request', 15, 'supervisor', 'bundle', body);
  assert.equal(result.status, 'recognized');
  const viaAliasView = f.query('bundles', { kit: 'alias-kit', site: 'north' }, 16);
  assert.equal(viaAliasView.kit, 'alias-kit');
  assert.deepEqual(viaAliasView.parts.map((part) => part.channel), ['cards', 'voice']);
  const viaFleetAlias = f.query('kit-fleet', { kit: 'alias-kit' }, 16);
  assert.equal(viaFleetAlias.kit, 'alias-kit');

  // 规范 kind + channelId/releaseId 别名字段
  const alt = {
    kit: 'alias-kit-2', sites: ['north'],
    parts: [
      { channelId: 'voice', releaseId: 'voice-one' },
      { channelId: 'cards', releaseId: 'cards-one' },
    ],
    starts: at(18), expires: at(199),
  };
  f.recognizeKit(alt, 17);
  assert.equal(f.query('suite', {}, 18).total, 2);
  assert.equal(f.register.audit().projection, 'verified');
});

test('kit respects its own validity window at scheduling and expiry boundaries', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitDraft('k-edge', [
    { channel: 'voice', release: 'voice-one' },
    { channel: 'cards', release: 'cards-one' },
  ], ['north'], { starts: at(30), expires: at(40) }), 15);

  // 未到套件生效时刻
  assert.equal(f.query('kit', { kit: 'k-edge', site: 'north' }, 20).status, 'scheduled');
  f.record('north', 1, 25, 25, 'voice-one', voiceFiles, { channel: 'voice' });
  f.record('north', 1, 26, 26, 'cards-one', cardFiles, { channel: 'cards' });
  assert.equal(f.query('kit', { kit: 'k-edge', site: 'north' }, 35).status, 'ready');
  // 到截止时刻即套件自身过期，不能再作为沿用依据
  const expired = f.query('kit', { kit: 'k-edge', site: 'north' }, 40);
  assert.equal(expired.status, 'kit_expired');
  assert.equal(expired.continuation.usable, false);
  assert.ok(expired.continuation.blockers.some((b) => b.code === 'kit_outside_validity'));
  assert.equal(f.register.audit().projection, 'verified');
});

test('station key revocation marks kit proof inactive without erasing confirmed evidence', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  completeOldKit(f, 20, 21);
  assert.equal(f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 22).status, 'ready');

  f.submit('revoke-northkey', 23, 'custodian', 'revocation', { key: 'northkey', reason: '本站换钥' });
  const after = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 23);
  assert.equal(after.status, 'incomplete');
  const voicePart = after.parts.find((part) => part.channel === 'voice');
  assert.equal(voicePart.status, 'station_proof_inactive');
  assert.equal(voicePart.evidence.outcome.status, 'confirmed');
  assert.equal(voicePart.lastConfirmed.sequence, 1);
  assert.equal(after.continuation.usable, false);
  assert.ok(after.continuation.blockers.some((b) => b.code === 'station_proof_inactive'));
  assert.equal(f.register.audit().projection, 'verified');
});

test('a later removal receipt makes the pinned materials unavailable for continuation', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  approvePair(f, 'one', 10);
  f.recognizeKit(kitOne(), 15);
  completeOldKit(f, 20, 21);
  assert.equal(f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 22).status, 'ready');

  // 现场移除语音材料：同站同渠道对同一安装的移除回执，序号续 2
  f.record('north', 2, 23, 23, 'voice-one', [], { channel: 'voice', state: 'removed' });
  const after = f.query('kit', { kit: 'elderly-kit-1', site: 'north' }, 24);
  const voicePart = after.parts.find((part) => part.channel === 'voice');
  assert.equal(voicePart.status, 'removed');
  assert.equal(voicePart.materialsAvailable, false);
  assert.equal(after.status, 'incomplete');
  assert.equal(after.continuation.usable, false);
  assert.ok(after.continuation.blockers.some((b) => b.code === 'material_not_current'));
  // 提示卡部件仍完好，套件的缺件明细只指向语音渠道
  assert.deepEqual(after.missing.map((item) => item.channel), ['voice']);
  assert.equal(f.register.audit().projection, 'verified');
});

test('kit flow works end to end through the CLI', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lesson-kit-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { roster, signed } = scenario();
  const rosterPath = join(folder, 'roster.json');
  writeFileSync(rosterPath, JSON.stringify(roster));
  const db = join(folder, 'kit.sqlite');

  function run(args, input) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args], { encoding: 'utf8' });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(JSON.parse(stdout));
        else reject(new Error('CLI failed ' + code + ': ' + stderr));
      });
      if (input === undefined) child.stdin.end();
      else {
        child.stdin.write(JSON.stringify(input));
        child.stdin.end();
      }
    });
  }
  const op = (verb, request, minute, input) => run([db, verb, request, at(minute), '-'], input);
  const sub = (request, received, key, kind, captured, body) =>
    op('submit', request, received, signed(key, kind, captured, body));

  await run([db, 'init', 'initialize', at(0), rosterPath]);
  const vp = await sub('cli-voice-proposal', 10, 'voicewriter', 'proposal', 10, voiceOne());
  await sub('cli-voice-approval', 11, 'voicereviewer', 'approval', 11,
    { release: 'voice-one', digest: vp.digest, starts: at(12) });
  const cp = await sub('cli-cards-proposal', 12, 'cardwriter', 'proposal', 12, cardsOne());
  await sub('cli-cards-approval', 13, 'cardreviewer', 'approval', 13,
    { release: 'cards-one', digest: cp.digest, starts: at(14) });
  const kitResult = await sub('cli-kit', 15, 'supervisor', 'kit', 15, kitOne());
  assert.equal(kitResult.status, 'recognized');
  const missing = await run([db, 'query', 'kit', at(16), '-'], { kit: 'elderly-kit-1', site: 'north' });
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.missing.length, 2);
  await sub('cli-voice-receipt', 20, 'northkey', 'receipt', 20,
    observed('north', 1, 'voice-one', voiceFiles, { channel: 'voice' }));
  await sub('cli-cards-receipt', 21, 'northkey', 'receipt', 21,
    observed('north', 1, 'cards-one', cardFiles, { channel: 'cards' }));
  const ready = await run([db, 'query', 'kit', at(22), '-'], { kit: 'elderly-kit-1', site: 'north' });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.switchCompleted, true);
  const audit = await run([db, 'audit']);
  assert.equal(audit.projection, 'verified');
});
