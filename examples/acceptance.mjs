import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  at, cardFiles, cardFilesTwo, channelDraft, draft, files, kitDraft, observed, scenario,
  southFiles, voiceFiles, voiceFilesTwo, withFolder, wrong,
} from './scenario.mjs';

const entry = fileURLToPath(new URL('../bin/lesson-receipts.mjs', import.meta.url));

withFolder((folder) => {
  const { signed, roster } = scenario();
  const db = join(folder, 'sessions.sqlite');
  function invoke(args, input) {
    const child = spawnSync(process.execPath, [entry, ...args],
      { input: input === undefined ? undefined : JSON.stringify(input), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  }
  const operation = (verb, request, minute, input) => invoke([db, verb, request, at(minute), '-'], input);
  const submission = (request, received, key, kind, captured, body) =>
    operation('submit', request, received, signed(key, kind, captured, body));
  const current = (site, minute) => invoke([db, 'query', 'station', at(minute), '-'], { site, channel: 'starter' });

  operation('init', 'initialize', 0, roster);
  const proposed = submission('proposal', 1, 'writer', 'proposal', 1, draft());
  submission('approval', 2, 'reviewer', 'approval', 2,
    { release: 'primer-one', digest: proposed.digest, starts: at(3) });
  const late = submission('late', 8, 'northkey', 'receipt', 7, observed('north', 2, 'primer-one', wrong));
  assert.equal(late.status, 'awaiting_prior_receipt');
  const openedGap = current('north', 8);
  assert.deepEqual(openedGap.missing, [{ start: 1, end: 1 }]);
  const drained = submission('first', 9, 'northkey', 'receipt', 6, observed('north', 1, 'primer-one'));
  assert.deepEqual(drained.applied.map((item) => item.status), ['confirmed', 'inventory_mismatch']);
  submission('incident', 10, 'supervisor', 'case-open', 10,
    { case: 'wrong-copy', site: 'north', channel: 'starter', sequence: 2, note: '现场核对目录与已发布件不同' });
  submission('south', 11, 'southkey', 'receipt', 7, observed('south', 1, 'primer-one'));
  submission('recovered', 12, 'northkey', 'receipt', 12, observed('north', 3, 'primer-one', files));
  const closure = submission('close', 13, 'supervisor', 'case-close', 13,
    { case: 'wrong-copy', sequence: 3, note: '从已批准包重新复制并完成实测' });
  assert.equal(closure.state, 'closed');
  assert.equal(current('north', 13).status, 'ready');
  submission('suspend', 14, 'custodian', 'suspension', 14, { release: 'primer-one', reason: '资料停止用于现场课' });
  const stopped = current('north', 14);
  assert.equal(stopped.status, 'suspended');
  const history = invoke([db, 'as-known', String(closure.position), 'station', at(13), '-'],
    { site: 'north', channel: 'starter' });
  assert.equal(history.result.status, 'ready');
  const audit = invoke([db, 'audit']);
  assert.equal(audit.projection, 'verified');
  assert.equal(audit.through, 10);

  // ===== q006：语音导学 + 提示卡 的成套课件认可、现场切换与停用影响 =====
  const voiceDraft1 = channelDraft({ release: 'voice-one', channel: 'voice', version: 1, files: voiceFiles, expires: at(200) });
  const cardsDraft1 = channelDraft({ release: 'cards-one', channel: 'cards', version: 1, files: cardFiles, expires: at(200) });
  const voiceDraft2 = channelDraft({ release: 'voice-two', channel: 'voice', version: 2, files: voiceFilesTwo, expires: at(200) });
  const cardsDraft2 = channelDraft({ release: 'cards-two', channel: 'cards', version: 2, files: cardFilesTwo, expires: at(200) });
  const southDraft = channelDraft({ release: 'starter-solo', channel: 'starter', version: 2, sites: ['south'],
    title: '南侧单渠道基础课', files: southFiles, expires: at(200) });

  const kitQuery = (kit, site, minute) =>
    invoke([db, 'query', 'kit', at(minute), '-'], site ? { kit, site } : { kit });

  // 两类资料由不同人员维护：各自报审、独立复核批准
  const vp1 = submission('q6-voice-proposal-1', 20, 'voicewriter', 'proposal', 20, voiceDraft1);
  submission('q6-voice-approval-1', 21, 'voicereviewer', 'approval', 21,
    { release: 'voice-one', digest: vp1.digest, starts: at(22) });
  const cp1 = submission('q6-cards-proposal-1', 22, 'cardwriter', 'proposal', 22, cardsDraft1);
  submission('q6-cards-approval-1', 23, 'cardreviewer', 'approval', 23,
    { release: 'cards-one', digest: cp1.digest, starts: at(24) });
  const kit1Body = kitDraft('elderly-kit-1', [
    { channel: 'voice', release: 'voice-one' },
    { channel: 'cards', release: 'cards-one' },
  ], ['north'], { starts: at(25), expires: at(199) });
  const kit1 = submission('q6-kit-1', 24, 'supervisor', 'kit', 24, kit1Body);
  assert.equal(kit1.status, 'recognized');

  // 新套件尚无现场依据时，站点可查到缺哪一部分
  const missingNew = kitQuery('elderly-kit-1', 'north', 25);
  assert.equal(missingNew.status, 'incomplete');
  assert.deepEqual(missingNew.missing.map((item) => item.channel).sort(), ['cards', 'voice']);

  // 语音部分已签收、提示卡待核：只完成一半
  submission('q6-north-voice-1', 26, 'northkey', 'receipt', 26,
    observed('north', 1, 'voice-one', voiceFiles, { channel: 'voice' }));
  const oneSide = kitQuery('elderly-kit-1', 'north', 27);
  assert.equal(oneSide.status, 'incomplete');
  assert.equal(oneSide.completedParts, 1);
  assert.equal(oneSide.parts.find((part) => part.channel === 'voice').status, 'ready');
  assert.equal(oneSide.parts.find((part) => part.channel === 'cards').status, 'awaiting_current_receipt');

  // 整套都有对应现场依据后才完成切换，北侧站按组合开课
  submission('q6-north-cards-1', 28, 'northkey', 'receipt', 28,
    observed('north', 1, 'cards-one', cardFiles, { channel: 'cards' }));
  const switched = kitQuery('elderly-kit-1', 'north', 29);
  assert.equal(switched.status, 'ready');
  assert.equal(switched.switchCompleted, true);

  // 相配的第二套：两类新版各自批准后，由课程负责人成套认可
  const vp2 = submission('q6-voice-proposal-2', 30, 'voicewriter', 'proposal', 30, voiceDraft2);
  submission('q6-voice-approval-2', 31, 'voicereviewer', 'approval', 31,
    { release: 'voice-two', digest: vp2.digest, starts: at(34) });
  const cp2 = submission('q6-cards-proposal-2', 32, 'cardwriter', 'proposal', 32, cardsDraft2);
  submission('q6-cards-approval-2', 33, 'cardreviewer', 'approval', 33,
    { release: 'cards-two', digest: cp2.digest, starts: at(36) });
  const kit2Body = kitDraft('elderly-kit-2', [
    { channel: 'voice', release: 'voice-two' },
    { channel: 'cards', release: 'cards-two' },
  ], ['north'], { starts: at(38), expires: at(199) });
  submission('q6-kit-2', 37, 'supervisor', 'kit', 37, kit2Body);
  submission('q6-north-voice-2', 40, 'northkey', 'receipt', 40,
    observed('north', 2, 'voice-two', voiceFilesTwo, { channel: 'voice' }));
  submission('q6-north-cards-2', 41, 'northkey', 'receipt', 41,
    observed('north', 2, 'cards-two', cardFilesTwo, { channel: 'cards' }));
  const kitTwoReady = kitQuery('elderly-kit-2', 'north', 42);
  assert.equal(kitTwoReady.status, 'ready');
  // 上一套仍合格且现场旧原材料依据仍在，可以继续沿用，不被新版拼接取代
  const oldStill = kitQuery('elderly-kit-1', 'north', 42);
  assert.equal(oldStill.status, 'ready');
  assert.equal(oldStill.continuation.usable, true);

  // 南侧站始终只使用原单渠道：独立批准与签收，不进入任何套件
  const sp = submission('q6-south-proposal', 43, 'writer', 'proposal', 43, southDraft);
  submission('q6-south-approval', 44, 'reviewer', 'approval', 44,
    { release: 'starter-solo', digest: sp.digest, starts: at(45) });
  submission('q6-south-receipt', 46, 'southkey', 'receipt', 46,
    observed('south', 2, 'starter-solo', southFiles));
  const southReady = invoke([db, 'query', 'station', at(47), '-'], { site: 'south', channel: 'starter' });
  assert.equal(southReady.status, 'ready');
  assert.deepEqual(southReady.kits, []);
  const southKits = invoke([db, 'query', 'kits', at(47), '-'], { site: 'south' });
  assert.equal(southKits.total, 0);

  // 第二套的提示卡部件需要立即停用：只停受影响的第二套与北侧使用者
  submission('q6-stop-cards-two', 48, 'custodian', 'suspension', 48,
    { release: 'cards-two', reason: '提示卡二版错印，立即停用' });
  const kitStopped = kitQuery('elderly-kit-2', 'north', 48);
  assert.equal(kitStopped.status, 'suspended');
  const continued = kitQuery('elderly-kit-1', 'north', 48);
  assert.equal(continued.status, 'ready');
  assert.equal(continued.continuation.kitWindowValid, true);
  assert.equal(continued.continuation.materialsAvailable, true);
  assert.equal(continued.continuation.usable, true);
  const impact = invoke([db, 'query', 'release', at(48), '-'], { release: 'cards-two' });
  assert.deepEqual(impact.kits, ['elderly-kit-2']);
  const southAfter = invoke([db, 'query', 'station', at(48), '-'], { site: 'south', channel: 'starter' });
  assert.equal(southAfter.status, 'ready');

  const finalAudit = invoke([db, 'audit']);
  assert.equal(finalAudit.projection, 'verified');
  console.log(JSON.stringify({
    pending: late.status, drained: drained.applied.length,
    discrepancy: drained.applied.at(-1).status, recovered: closure.state,
    suspended: stopped.status, verified: audit.through,
    kitMissing: missingNew.missing.length, kitSwitched: switched.status,
    kitTwo: kitTwoReady.status, oldKitContinues: oldStill.continuation.usable,
    kitAfterPartStop: kitStopped.status, oldKitAfterStop: continued.status,
    southSingleChannel: southAfter.status, finalVerified: finalAudit.through,
  }));
});
