import { Register } from '../records/register.mjs';
import { readState } from '../views/status.mjs';
import { at, draft, observed, scenario } from '../examples/scenario.mjs';

export function fixture(path = ':memory:', prepare = null) {
  const scenarioData = scenario();
  prepare?.(scenarioData.roster);
  const { roster, signed } = scenarioData;
  const register = new Register(path);
  const initialize = register.operation('initialize', at(0), { kind: 'initialize', roster });
  function submit(request, minute, key, kind, body, signedAt = minute) {
    return register.operation(request, at(minute), signed(key, kind, signedAt, body));
  }
  function publish(contents = draft(), minute = 1, starts = minute + 2) {
    const proposed = submit('proposal-' + contents.version, minute, 'writer', 'proposal', contents);
    return submit('approval-' + contents.version, minute + 1, 'reviewer', 'approval',
      { release: contents.release, digest: proposed.digest, starts: at(starts) });
  }
  // 发布并批准任意渠道的稿件；请求编号按稿号区分，便于同库多渠道并行。
  function publishRelease(contents, minute = 1, starts = minute + 2, keys = {}) {
    const editor = keys.editor ?? 'writer';
    const reviewer = keys.reviewer ?? 'reviewer';
    const proposed = submit('proposal-' + contents.release, minute, editor, 'proposal', contents);
    const approved = submit('approval-' + contents.release, minute + 1, reviewer, 'approval',
      { release: contents.release, digest: proposed.digest, starts: at(starts) });
    return { proposed, approved };
  }
  function record(site, sequence, minute, received = minute, release = 'primer-one', measured, options) {
    const channel = options?.channel ?? 'starter';
    return submit(site + '-' + channel + '-' + sequence, received, site + 'key', 'receipt',
      observed(site, sequence, release, measured, options), minute);
  }
  // 办理成套认可；key 默认为课程负责人资格 supervisor。
  function recognizeKit(body, minute, key = 'supervisor', signedAt = minute, request) {
    return submit(request ?? 'kit-' + body.kit, minute, key, 'kit', body, signedAt);
  }
  function query(view, input, minute) {
    return register.transaction('read', () => readState(register.state(), view, input, at(minute)));
  }
  return { ...scenarioData, register, submit, publish, publishRelease, record, recognizeKit,
    kit: recognizeKit, publishKit: recognizeKit, query, initialize };
}
