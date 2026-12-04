import {
  choice, compare, digest, hash, id, instant, integer, list, plain, requireThat, shape, text,
} from './values.mjs';

const kinds = ['proposal', 'approval', 'suspension', 'revocation', 'receipt', 'case-open', 'case-close',
  'kit', 'kit-approval', 'kit-recognition', 'bundle', 'bundle-approval', 'suite', 'combo'];

// 成套课件（套件）认可的签署类型别名：主类型为 kit，其余名称路由到同一办理逻辑。
export const kitKinds = ['kit', 'kit-approval', 'kit-recognition', 'bundle', 'bundle-approval', 'suite', 'combo'];

export function fileName(value, label) {
  requireThat(typeof value === 'string' && value.length <= 160 &&
    value.split('/').every((part) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(part)),
  'bad_file', label + ' 须为课件根目录中的规范路径');
  return value;
}

function asset(raw, label) {
  shape(raw, label, ['path', 'bytes', 'sha256']);
  return {
    path: fileName(raw.path, label),
    bytes: integer(raw.bytes, 1, 16 * 1024 * 1024, label + '.bytes'),
    sha256: digest(raw.sha256, label),
  };
}

export function inventory(raw, minimum = 1) {
  const files = list(raw, minimum, 200, '文件清单', asset, (file) => file.path);
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  requireThat(total <= 64 * 1024 * 1024, 'bundle_size', '课件超出 64 MiB');
  const sorted = files.sort((left, right) => compare(left.path, right.path));
  const names = new Set(sorted.map((file) => file.path));
  for (const file of sorted) {
    const segments = file.path.split('/');
    for (let end = 1; end < segments.length; end++) {
      requireThat(!names.has(segments.slice(0, end).join('/')),
        'file_parent', '清单中的文件不能同时为目录');
    }
  }
  return sorted;
}

function proposal(raw) {
  shape(raw, '编审稿', ['release', 'channel', 'version', 'title', 'sites', 'files', 'expires']);
  return {
    release: id(raw.release, '稿号'), channel: id(raw.channel, '渠道'),
    version: integer(raw.version, 1, 1_000_000, '发布版本'),
    title: text(raw.title, '课件名称'),
    sites: list(raw.sites, 1, 100, '目标站点', id, (entry) => entry).sort(compare),
    files: inventory(raw.files), expires: instant(raw.expires, '稿件截止'),
  };
}

function approval(raw) {
  shape(raw, '批准', ['release', 'digest', 'starts']);
  return {
    release: id(raw.release, '稿号'),
    digest: digest(raw.digest, '审阅摘要'),
    starts: instant(raw.starts, '生效时间'),
  };
}

function suspension(raw) {
  shape(raw, '停用', ['release', 'reason']);
  return { release: id(raw.release, '稿号'), reason: text(raw.reason, '停用原因') };
}

function revocation(raw) {
  shape(raw, '资格撤回', ['key', 'reason']);
  return { key: id(raw.key, '资格代号'), reason: text(raw.reason, '撤回原因') };
}

function receipt(raw) {
  shape(raw, '站点回执', ['site', 'channel', 'sequence', 'release', 'state'], ['files']);
  const state = choice(raw.state, ['installed', 'removed'], '回执状态');
  requireThat(state === 'installed' ? Object.hasOwn(raw, 'files') : !Object.hasOwn(raw, 'files'),
    'receipt_files', '安装需实测清单，移除只登记目标稿');
  return {
    site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '连续序号'),
    release: id(raw.release, '稿号'), state,
    ...(state === 'installed' ? { files: inventory(raw.files, 0) } : {}),
  };
}

function caseOpen(raw) {
  shape(raw, '异常立案', ['case', 'site', 'channel', 'sequence', 'note']);
  return {
    case: id(raw.case, '案号'), site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '异常序号'),
    note: text(raw.note, '异常备注'),
  };
}

function caseClose(raw) {
  shape(raw, '异常结案', ['case', 'sequence', 'note']);
  return {
    case: id(raw.case, '案号'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '恢复序号'),
    note: text(raw.note, '结案备注'),
  };
}

function kitPartRef(value, label) {
  if (typeof value === 'string') {
    return { channel: null, release: id(value, label + '.稿号') };
  }
  requireThat(plain(value), 'bad_object', label + ' 须为稿号或部件对象');
  const release = value.release ?? value.releaseId ?? value.release_id ?? value.id;
  requireThat(typeof release === 'string', 'missing_field', label + ' 缺少稿号');
  const part = {
    channel: value.channel ?? value.channelId ?? value.channel_id ?? null,
    release: id(release, label + '.稿号'),
  };
  if (value.digest !== undefined && value.digest !== null) {
    part.digest = digest(value.digest, label + '.摘要');
  }
  return part;
}

function kitTime(value, label) {
  return value === undefined || value === null ? null : instant(value, label);
}

// 套件正文规范形态为 { kit, title?, parts: [{channel, release, digest?}], sites, starts?, expires? }。
// 同时接受按渠道命名的槽位（voice/cards 等）与常见别名，便于不同操作人员的材料汇入同一本台账。
function kitBody(raw) {
  requireThat(plain(raw), 'bad_object', '成套认可材料须为 JSON 对象');
  const kitValue = raw.kit ?? raw.kitId ?? raw.kit_id ?? raw.id ?? raw.code ?? raw.bundleId ?? raw.suiteId;
  const kit = id(kitValue, '套件号');
  const title = raw.title ?? raw.name ?? raw.label ?? '适老课程成套课件';
  requireThat(typeof title === 'string' && title.length > 0 && title.length <= 240,
    'bad_text', '套件名称内容无效');
  const siteValue = raw.sites ?? raw.siteIds ?? raw.site_ids ?? raw.targets;
  const sites = list(siteValue, 1, 100, '套件适用站点', (item, label) => id(item, label),
    (item) => item).sort(compare);

  const collected = new Map();
  const absorb = (part, label) => {
    const normalized = typeof part.channel === 'string' ? { ...part, channel: id(part.channel, label + '.渠道') } : part;
    requireThat(normalized.channel, 'kit_part_channel', label + ' 缺少渠道');
    const previous = collected.get(normalized.channel);
    requireThat(!previous || previous.release === normalized.release,
      'kit_duplicate_channel', '套件同一渠道指定了不同版本');
    collected.set(normalized.channel, {
      channel: normalized.channel, release: normalized.release,
      ...(normalized.digest ? { digest: normalized.digest } : {}),
    });
  };

  const arrayField = raw.parts ?? raw.components ?? raw.items ?? raw.contents ?? raw.members ?? raw.releases;
  if (arrayField !== undefined) {
    const entries = list(arrayField, 1, 30, '套件部件', (item, label) => kitPartRef(item, label));
    for (const part of entries) absorb(part, '套件部件');
  }

  const slotGroups = [
    ['voice', ['voice', 'voiceRelease', 'voiceReleaseId', 'voice_release', 'voiceId', 'voiceGuide', 'voiceGuidance', '语音导学']],
    ['cards', ['cards', 'card', 'cardsRelease', 'cardsReleaseId', 'cards_release', 'cardRelease', 'cardId', 'cardsId',
      'promptCards', 'promptCard', 'prompt-cards', 'tipCards', '提示卡']],
  ];
  for (const [channel, names] of slotGroups) {
    for (const name of names) {
      if (raw[name] !== undefined && raw[name] !== null) {
        absorb({ ...kitPartRef(raw[name], '套件槽位 ' + name), channel }, '套件槽位 ' + name);
        break;
      }
    }
  }

  const mapField = raw.channels ?? raw.slots ?? raw.pair ?? raw.partsByChannel;
  if (mapField !== undefined && mapField !== null && plain(mapField)) {
    for (const [channel, value] of Object.entries(mapField)) {
      absorb({ ...kitPartRef(value, '套件渠道 ' + channel), channel }, '套件渠道 ' + channel);
    }
  }

  const parts = [...collected.values()].sort((left, right) => compare(left.channel, right.channel));
  requireThat(parts.length >= 2, 'kit_parts', '成套课件须包含至少两类相配材料版本');
  return {
    kit,
    title: text(title, '套件名称'),
    parts,
    sites,
    starts: kitTime(raw.starts ?? raw.start ?? raw.effectiveAt ?? raw.effective_at ?? raw.from, '套件生效时间'),
    expires: kitTime(raw.expires ?? raw.expiry ?? raw.expiresAt ?? raw.expires_at ?? raw.ends ?? raw.until, '套件截止时间'),
  };
}

const decoders = {
  proposal, approval, suspension, revocation, receipt, 'case-open': caseOpen, 'case-close': caseClose,
  ...Object.fromEntries(kitKinds.map((kind) => [kind, kitBody])),
};

export function envelope(raw) {
  shape(raw, '签署材料', ['kind', 'authority', 'key', 'at', 'body', 'signature']);
  const kind = choice(raw.kind, kinds, '材料类型');
  return {
    kind, authority: id(raw.authority, '机构'), key: id(raw.key, '资格'),
    time: instant(raw.at), body: decoders[kind](raw.body), signature: raw.signature,
    original: raw,
  };
}

export function proposalDigest(body) {
  return hash({
    release: body.release, channel: body.channel, version: body.version, title: body.title,
    sites: body.sites, files: body.files, expires: body.expires,
  });
}

export function compareInventory(expected, actual) {
  const delivered = new Map(actual.map((file) => [file.path, file]));
  const wanted = new Set(expected.map((file) => file.path));
  const missing = [];
  const changed = [];
  for (const file of expected) {
    const found = delivered.get(file.path);
    if (!found) missing.push(file.path);
    else if (found.bytes !== file.bytes || found.sha256 !== file.sha256) changed.push(file.path);
  }
  return {
    missing, changed,
    unexpected: actual.filter((file) => !wanted.has(file.path)).map((file) => file.path),
  };
}
