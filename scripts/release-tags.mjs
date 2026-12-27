import { readFileSync } from 'node:fs';

const stable = (version) => /^\d+\.\d+\.9999$/.test(version);
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

// npm view --json returns an object in npm 11 and a one-item array in npm 12.
function singleResult(data) {
  const rows = Array.isArray(data) ? data : [data];
  if (rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object' || Array.isArray(rows[0]))
    throw Error('npm 查询必须返回唯一的包记录');
  return rows[0];
}

function isNewer(version, previous) {
  const [nextCore, ...nextSuffix] = version.split('-');
  const [oldCore, ...oldSuffix] = previous.split('-');
  const core = nextCore.localeCompare(oldCore, 'en', { numeric: true });
  if (core !== 0) return core > 0;
  if (!oldSuffix.length) return false;
  if (!nextSuffix.length) return true;
  const next = nextSuffix.join('-').split('.');
  const old = oldSuffix.join('-').split('.');
  for (let i = 0; i < Math.min(next.length, old.length); i++) {
    if (old[i] === next[i]) continue;
    const left = /^\d+$/.test(next[i]);
    const right = /^\d+$/.test(old[i]);
    if (left !== right) return right;
    return left ? BigInt(next[i]) > BigInt(old[i]) : next[i] > old[i];
  }
  return next.length > old.length;
}

// The app's release line reserves patch 9999 for stable builds.
export function planRelease(version, data, requested = 'auto') {
  const snapshot = singleResult(data);
  const versions = snapshot.versions;
  const tags = snapshot['dist-tags'];
  if (
    !versionPattern.test(version) ||
    !Array.isArray(versions) ||
    !versions.length ||
    !versions.every((v) => typeof v === 'string' && versionPattern.test(v)) ||
    !tags?.latest ||
    !versions.includes(tags.latest) ||
    (tags.preview !== undefined && !versions.includes(tags.preview))
  )
    throw Error('版本或 npm 标签信息不完整，停止发布');
  if (versions.includes(version)) throw Error('版本已发布，请核对标签，禁止重复发包');
  const hasStable = versions.some(stable);
  if (hasStable && !stable(tags.latest)) throw Error('默认标签没有指向稳定版，请先核对');
  if ((hasStable || stable(version)) && (!tags.preview || stable(tags.preview)))
    throw Error('请先核对并补齐需要保留的预览标签');

  const mirror = !hasStable && !stable(version);
  const primary = !hasStable || stable(version) ? 'latest' : 'preview';
  if (requested !== 'auto' && requested !== primary) throw Error('所选发布渠道与版本不符，预期 ' + primary);
  const latest = primary === 'latest' ? version : tags.latest;
  const preview = mirror || primary === 'preview' ? version : tags.preview;
  for (const tag of mirror ? ['latest', 'preview'] : [primary]) {
    const previous = tags[tag];
    if (!previous) continue;
    if (!isNewer(version, previous)) throw Error('禁止回退 npm 标签 ' + tag);
  }
  return { version, primary, mirror, latest, preview };
}

export function verifyTags(plan, data) {
  const tags = singleResult(data);
  for (const key of ['latest', 'preview']) {
    if (!plan[key] || tags[key] !== plan[key])
      throw Error(`npm ${key} 预期 ${plan[key]}，实际 ${tags[key] ?? '未设置'}。请核对标签，不要重复发包。`);
  }
}

if (import.meta.main) {
  const data = JSON.parse(readFileSync(0, 'utf8'));
  if (process.argv[2] === 'verify') {
    verifyTags(JSON.parse(process.env.RELEASE_PLAN), data);
  } else {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(JSON.stringify(planRelease(version, data, process.env.REQUESTED_TAG || 'auto')));
  }
}
