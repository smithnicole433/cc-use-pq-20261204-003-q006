import { authenticate, keyAt, siteChannel } from '../domain/roster.mjs';
import { compare, day, id, own, requireThat } from '../domain/values.mjs';
import { releaseById, releaseState } from './catalog.mjs';
import { laneFor, missingRanges } from './receipts.mjs';

const signingDelay = 2 * day;

export function kitById(state, kitId) {
  const kit = own(state.kits, kitId);
  requireThat(kit, 'unknown_kit', '未登记此成套课件');
  return kit;
}

// 课程负责人签署成套认可：把两类（或多类）渠道中“确实相配”的已批准版本钉成一套，
// 并指定适用站点。套件只固定稿号，不自动摘取各渠道最新版；现场是否切换由回执证据派生。
export function recognizeKit(state, material, received) {
  const body = material.body;
  const kitId = body.kit;
  requireThat(!own(state.kits, kitId), 'kit_exists', '成套课件号已登记');
  const channels = [...new Set(body.parts.map((part) => part.channel))].sort(compare);
  for (const channel of channels) {
    requireThat(own(state.roster.channels, channel), 'unknown_channel', '套件引用了未登记渠道');
  }
  // 一次签署覆盖套件的全部渠道与全部指定站点；资格范围不足由 authenticate 与下面的渠道复核拦截。
  const signer = authenticate(state, material, 'supervisor', channels[0], body.sites, received, signingDelay);
  requireThat(channels.every((channel) => signer.channels.includes(channel)),
    'role_scope', '课程负责人资格未覆盖套件的全部材料渠道');
  requireThat(body.parts.length >= 2, 'kit_parts', '成套课件须包含至少两类相配材料版本');

  const parts = [];
  for (const part of body.parts) {
    const release = releaseById(state, part.release);
    requireThat(release.channel === part.channel, 'kit_part_channel', '套件部件的渠道与课件稿不符');
    requireThat(release.approval, 'kit_release_unapproved', '套件只能引用已经各自批准的材料版本');
    requireThat(!part.digest || part.digest === release.digest,
      'kit_part_digest', '套件记载的版本摘要与批准稿不一致');
    for (const siteId of body.sites) {
      requireThat(release.sites.includes(siteId), 'kit_site_scope', '部件未发往套件指定的站点 ' + siteId);
    }
    parts.push({
      channel: part.channel, release: release.release, version: release.version,
      digest: release.digest, title: release.title,
    });
  }
  requireThat(new Set(parts.map((part) => part.channel)).size === parts.length,
    'kit_duplicate_channel', '套件同一渠道只能指定一个相配版本');

  const starts = body.starts ?? received;
  const expires = body.expires ?? Math.min(...parts.map((part) => releaseById(state, part.release).expires));
  requireThat(starts >= received, 'kit_window', '套件生效时间不能早于收录时间');
  requireThat(starts < expires, 'kit_window', '套件有效期区间无效');
  for (const part of parts) {
    const release = releaseById(state, part.release);
    requireThat(release.approval.starts <= starts,
      'kit_match_window', '套件生效早于部件版本的批准生效：' + part.channel);
    requireThat(expires <= release.expires,
      'kit_match_window', '套件有效期超出部件版本有效期：' + part.channel);
    const publication = releaseState(state, release, starts);
    requireThat(publication === 'published',
      'kit_part_unavailable', '套件生效时部件不可用（' + part.channel + '：' + publication + '）');
  }

  state.kits[kitId] = {
    id: kitId,
    title: body.title,
    parts: parts.map(({ channel, release, version, digest, title }) =>
      ({ channel, release, version, digest, title })),
    sites: [...body.sites],
    starts,
    expires,
    approvedBy: signer.id,
    approverPerson: signer.person,
    recognizedAt: received,
  };
  return {
    kit: kitId,
    status: 'recognized',
    starts,
    expires,
    sites: [...body.sites],
    parts: parts.map(({ channel, release, version }) => ({ channel, release, version })),
    approvedBy: signer.id,
  };
}

function publicationStatus(state, release, at) {
  if (!release) return 'unknown_release';
  if (release.suspension && release.suspension.effective <= at) return 'suspended';
  if (at >= release.expires) return 'expired';
  if (!release.approval) return 'proposed';
  if (release.approval.starts > at) return 'scheduled';
  return releaseState(state, release, at);
}

function framesForRelease(lane, releaseId) {
  return Object.values(lane.frames)
    .filter((frame) => frame.body.release === releaseId)
    .sort((left, right) => left.body.sequence - right.body.sequence);
}

function usableStationKeys(state, siteId, channel, at) {
  return Object.values(state.roster.keys)
    .filter((key) => key.role === 'station' && key.sites.includes(siteId) &&
      key.channels.includes(channel) && Boolean(keyAt(state, key.id, at)))
    .map((key) => key.id)
    .sort(compare);
}

// 单个套件部件在某站点、某时刻的核对结论。始终针对套件钉住的稿号取证，
// 不使用渠道当前最新版替代——这是“不能拼最新版显示已开课”的落点。
function evaluatePart(state, part, siteId, at) {
  const release = releaseById(state, part.release);
  siteChannel(state, siteId, part.channel);
  const publication = publicationStatus(state, release, at);
  const lane = laneFor(state, siteId, part.channel);
  const pinnedFrames = framesForRelease(lane, release.release);
  const frame = pinnedFrames.at(-1) ?? null;
  const confirmedFrame = [...pinnedFrames].reverse()
    .find((candidate) => candidate.outcome?.status === 'confirmed') ?? null;
  const proofKeyValid = frame ? Boolean(keyAt(state, frame.key, at)) : false;

  let status;
  if (publication !== 'published') {
    status = publication;
  } else if (!frame) {
    status = 'awaiting_current_receipt';
  } else if (!frame.outcome) {
    status = 'awaiting_prior_receipt';
  } else if (frame.outcome.status === 'confirmed') {
    status = proofKeyValid ? 'ready' : 'station_proof_inactive';
  } else {
    status = frame.outcome.status;
  }

  const evidence = frame ? {
    sequence: frame.body.sequence,
    observed: frame.observed,
    received: frame.received,
    key: frame.key,
    action: frame.body.state,
    release: frame.body.release,
    digest: frame.digest,
    outcome: frame.outcome,
  } : null;
  const lastConfirmed = confirmedFrame ? {
    sequence: confirmedFrame.body.sequence,
    observed: confirmedFrame.observed,
    digest: confirmedFrame.digest,
    key: confirmedFrame.key,
  } : null;
  const materialsAvailable = Boolean(frame?.outcome?.status === 'confirmed');
  return {
    channel: part.channel,
    release: release.release,
    version: release.version,
    title: release.title,
    digest: release.digest,
    publication,
    status,
    proofKeyValid,
    evidence,
    lastConfirmed,
    materialsAvailable,
    gaps: missingRanges(lane),
    difference: frame?.outcome?.difference ?? null,
    stationKeys: usableStationKeys(state, siteId, part.channel, at),
  };
}

function continuationChecks(kit, parts, at) {
  const kitWindowValid = at >= kit.starts && at < kit.expires;
  const materialsAvailable = parts.every((part) => part.materialsAvailable);
  const proofKeysValid = parts.every((part) => part.proofKeyValid);
  const blockers = [];
  if (!kitWindowValid) {
    blockers.push({ code: 'kit_outside_validity', message: '套件本身不在有效期内' });
  }
  for (const part of parts) {
    if (part.publication === 'suspended') {
      blockers.push({ channel: part.channel, release: part.release, code: 'part_suspended',
        message: '部件 ' + part.channel + ' 的已批准版本已停用' });
    } else if (part.publication === 'expired') {
      blockers.push({ channel: part.channel, release: part.release, code: 'part_expired',
        message: '部件 ' + part.channel + ' 的版本已过有效期' });
    } else if (part.publication === 'authority_withdrawn') {
      blockers.push({ channel: part.channel, release: part.release, code: 'authority_withdrawn',
        message: '部件 ' + part.channel + ' 的签发资格已撤回' });
    } else if (part.publication !== 'published') {
      blockers.push({ channel: part.channel, release: part.release, code: 'part_not_published',
        message: '部件 ' + part.channel + ' 尚不可用（' + part.publication + '）' });
    }
    if (!part.lastConfirmed) {
      blockers.push({ channel: part.channel, release: part.release, code: 'missing_on_site_evidence',
        message: '现场查不到该版本的实测签收依据' });
    } else if (!part.materialsAvailable) {
      blockers.push({ channel: part.channel, release: part.release, code: 'material_not_current',
        message: '最近一次现场观测表明原材料已移除或与批准清单不符' });
    }
    if (!part.proofKeyValid && part.evidence) {
      blockers.push({ channel: part.channel, release: part.release, code: 'station_proof_inactive',
        message: '站点签收资格当前无效' });
    }
  }
  return {
    usable: blockers.length === 0,
    kitWindowValid,
    materialsAvailable,
    proofKeysValid,
    blockers,
  };
}

export function evaluateKitSite(state, kit, siteId, at) {
  requireThat(kit.sites.includes(siteId), 'kit_site_scope', '此套件未指定该站点');
  const parts = kit.parts.map((part) => evaluatePart(state, part, siteId, at));
  let status;
  if (at >= kit.expires) status = 'kit_expired';
  else if (at < kit.starts) status = 'scheduled';
  else if (parts.some((part) => part.publication === 'suspended')) status = 'suspended';
  else if (parts.some((part) => part.publication === 'expired')) status = 'expired';
  else if (parts.some((part) => part.publication === 'authority_withdrawn')) status = 'authority_withdrawn';
  else if (parts.some((part) => part.publication !== 'published')) status = 'scheduled';
  else if (parts.every((part) => part.status === 'ready')) status = 'ready';
  else status = 'incomplete';

  const missing = parts.filter((part) => part.status !== 'ready').map((part) => ({
    channel: part.channel,
    release: part.release,
    status: part.status,
    ...(part.gaps.length ? { gaps: part.gaps } : {}),
    ...(part.difference ? { difference: part.difference } : {}),
    ...(part.evidence ? { sequence: part.evidence.sequence } : {}),
  }));
  const continuation = continuationChecks(kit, parts, at);
  const blocking = parts.filter((part) => part.status !== 'ready');
  return {
    kit: kit.id,
    title: kit.title,
    site: siteId,
    at,
    status,
    // 同一结论的别名，方便按套件状态或切换状态查询
    state: status,
    active: status === 'ready',
    switched: status === 'ready',
    switchCompleted: status === 'ready',
    blockingStatus: blocking.length === 1 ? blocking[0].status : null,
    kitWindow: { starts: kit.starts, expires: kit.expires, active: at >= kit.starts && at < kit.expires },
    valid: at >= kit.starts && at < kit.expires &&
      parts.every((part) => part.publication === 'published'),
    completedParts: parts.filter((part) => part.status === 'ready').length,
    totalParts: parts.length,
    parts,
    missing,
    continuation,
    stationKeys: [...new Set(parts.flatMap((part) => part.stationKeys))].sort(compare),
  };
}

// 模块入口别名（与既有 catalog/receipts 的命名风格保持一致）。
export const approveKit = recognizeKit;
export const kitStatus = evaluateKitSite;
export const kitState = evaluateKitSite;
export const getKit = kitById;
export const kitFleet = kitRollup;

function pageOf(items, query, cursor) {
  const after = query.after === undefined || query.after === '' ? '' : id(query.after, '分页游标');
  const limit = Number.isSafeInteger(query.limit) ? query.limit : 40;
  requireThat(limit >= 1 && limit <= 200, 'bad_integer', '分页上限超出范围');
  const matching = items.filter((item) => cursor(item) > after);
  const page = matching.slice(0, limit);
  return { items: page, next: matching.length > limit ? cursor(page.at(-1)) : null };
}

export function kitRollup(state, kit, at, query = {}) {
  const evaluations = kit.sites
    .map((siteId) => evaluateKitSite(state, kit, siteId, at))
    .sort((left, right) => compare(left.site, right.site));
  const counts = {};
  for (const evaluation of evaluations) {
    counts[evaluation.status] = (counts[evaluation.status] ?? 0) + 1;
  }
  const page = pageOf(evaluations, query, (row) => row.site);
  return {
    kit: kit.id,
    title: kit.title,
    starts: kit.starts,
    expires: kit.expires,
    approvedBy: kit.approvedBy,
    approverPerson: kit.approverPerson,
    parts: kit.parts.map(({ channel, release, version }) => ({ channel, release, version })),
    total: evaluations.length,
    counts,
    ...page,
  };
}

export function listKits(state, query, at) {
  const siteFilter = query.site === undefined || query.site === null ? null : id(query.site, '站点');
  if (siteFilter) requireThat(own(state.roster.sites, siteFilter), 'unknown_site', '未登记此站点');
  const kits = Object.values(state.kits).sort((left, right) => compare(left.id, right.id));
  const rows = kits
    .filter((kit) => !siteFilter || kit.sites.includes(siteFilter))
    .map((kit) => {
      const row = {
        id: kit.id,
        title: kit.title,
        starts: kit.starts,
        expires: kit.expires,
        approvedBy: kit.approvedBy,
        parts: kit.parts.map(({ channel, release, version }) => ({ channel, release, version })),
        sites: [...kit.sites],
      };
      if (siteFilter) row.forSite = evaluateKitSite(state, kit, siteFilter, at);
      return row;
    });
  const page = pageOf(rows, query, (row) => row.id);
  return { total: rows.length, ...page };
}

export function kitsForRelease(state, releaseId) {
  return Object.values(state.kits)
    .filter((kit) => kit.parts.some((part) => part.release === releaseId))
    .map((kit) => kit.id)
    .sort(compare);
}

export function kitsForSite(state, siteId, at) {
  return Object.values(state.kits)
    .filter((kit) => kit.sites.includes(siteId))
    .sort((left, right) => compare(left.id, right.id))
    .map((kit) => {
      const evaluation = evaluateKitSite(state, kit, siteId, at);
      return { kit: kit.id, title: kit.title, status: evaluation.status,
        switchCompleted: evaluation.switchCompleted, expires: kit.expires };
    });
}
