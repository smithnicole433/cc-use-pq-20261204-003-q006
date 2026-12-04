import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signingBytes } from '../domain/roster.mjs';
import { hashBytes } from '../domain/values.mjs';

export const at = (minute) => new Date(Date.UTC(2026, 11, 4, 1, minute)).toISOString();

// [资格 id, 角色, 绑定站点（空表示全部）, 人员, 可签渠道]
const roles = [
  ['writer', 'editor', [], 'editor-person', ['starter', 'voice', 'cards']],
  ['reviewer', 'reviewer', [], 'review-person', ['starter', 'voice', 'cards']],
  ['sameperson', 'reviewer', [], 'editor-person', ['starter', 'voice', 'cards']],
  ['custodian', 'custodian', [], 'trust-person', ['starter', 'voice', 'cards']],
  ['northguard', 'custodian', ['north'], 'north-trust', ['starter', 'voice', 'cards']],
  ['northkey', 'station', ['north'], 'north-person', ['starter', 'voice', 'cards']],
  ['southkey', 'station', ['south'], 'south-person', ['starter']],
  ['supervisor', 'supervisor', [], 'desk-person', ['starter', 'voice', 'cards']],
  ['deputy', 'supervisor', [], 'deputy-person', ['starter', 'voice', 'cards']],
  // 适老成套课程的两类资料由不同人员维护、独立复核
  ['voicewriter', 'editor', [], 'voice-editor-person', ['voice']],
  ['voicereviewer', 'reviewer', [], 'voice-review-person', ['voice']],
  ['cardwriter', 'editor', [], 'card-editor-person', ['cards']],
  ['cardreviewer', 'reviewer', [], 'card-review-person', ['cards']],
];

export function scenario() {
  const credentials = new Map();
  const roster = {
    authority: 'county-literacy',
    channels: [
      { id: 'starter', label: '公共基础课' },
      { id: 'voice', label: '语音导学' },
      { id: 'cards', label: '提示卡' },
    ],
    sites: [
      { id: 'north', label: '北侧服务站', channels: ['cards', 'starter', 'voice'] },
      { id: 'south', label: '南侧服务站', channels: ['starter'] },
    ],
    keys: roles.map(([id, role, sites, person, channels]) => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      credentials.set(id, privateKey);
      return {
        id, role, sites, person, channels: [...channels].sort(),
        starts: at(-60), ends: at(10_000),
        key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      };
    }),
  };
  function signed(key, kind, time, body) {
    const envelope = { kind, authority: roster.authority, key, at: at(time), body };
    return { ...envelope, signature: sign(null, signingBytes(envelope), credentials.get(key)).toString('base64') };
  }
  return { roster, signed, credentials };
}

export function asset(path, value) {
  const bytes = Buffer.from(value, 'utf8');
  return { path, bytes: bytes.length, sha256: hashBytes(bytes) };
}

export const files = [
  asset('guide.txt', '社区语音助手使用指南'),
  asset('safety/notice.txt', '核对来电与真实服务台信息'),
];
export const wrong = [asset('guide.txt', '旧版材料'), files[1], asset('stray.txt', '材料目录外的留档')];

// 语音导学与提示卡各自的合成材料清单（路径规范、摘要由内容决定）。
export const voiceFiles = [
  asset('voice/lesson-01.mp3', '语音导学第一课：欢迎使用社区适老课程'),
  asset('voice/lesson-02.mp3', '语音导学第二课：服药与复诊提醒'),
];
export const voiceFilesTwo = [
  asset('voice/lesson-01.mp3', '语音导学第一课：欢迎使用社区适老课程（相配二版）'),
  asset('voice/lesson-02.mp3', '语音导学第二课：服药与复诊提醒（相配二版）'),
  asset('voice/lesson-03.mp3', '语音导学第三课：手机大字版操作'),
];
export const cardFiles = [
  asset('cards/card-01.png', '提示卡一：每日用药时间与剂量'),
  asset('cards/card-02.png', '提示卡二：服务站联系电话与地址'),
];
export const cardFilesTwo = [
  asset('cards/card-01.png', '提示卡一：每日用药时间与剂量（相配二版）'),
  asset('cards/card-02.png', '提示卡二：服务站联系电话与地址（相配二版）'),
  asset('cards/card-03.png', '提示卡三：紧急联系人步骤'),
];
export const southFiles = [
  asset('starter/south-basic.txt', '南侧服务站单渠道基础课材料'),
];

export function draft(release = 'primer-one', version = 1, sites = ['north', 'south'], options = {}) {
  return { release, channel: 'starter', version, title: '现场培训材料', sites, files, expires: at(90), ...options };
}

// 为某一渠道构造送审稿；minutes 时间线由调用方按单调顺序传入。
export function channelDraft({
  release, channel, version = 1, sites = ['north'], title, files: listFiles, expires = at(200),
}) {
  return {
    release, channel, version,
    title: title ?? (channel === 'voice' ? '语音导学材料' : channel === 'cards' ? '提示卡材料' : '现场培训材料'),
    sites, files: listFiles, expires,
  };
}

// 成套认可正文：把两类已批准版本钉成一套并指定适用站点。
export function kitDraft(id = 'elderly-kit-1', parts = [
  { channel: 'voice', release: 'voice-one' },
  { channel: 'cards', release: 'cards-one' },
], sites = ['north'], options = {}) {
  return {
    kit: id,
    title: '适老课程成套课件',
    parts,
    sites,
    starts: at(25),
    expires: at(199),
    ...options,
  };
}
export const kitBody = kitDraft;
export const makeKit = kitDraft;

export function observed(site, sequence, release, measured = files, options = {}) {
  const body = { site, sequence, channel: 'starter', release, state: 'installed', files: measured, ...options };
  if (body.state === 'removed') delete body.files;
  return body;
}

export function withFolder(run) {
  const temporary = mkdtempSync(join(tmpdir(), 'lesson-receipts-'));
  try {
    return run(temporary);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
