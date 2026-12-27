import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planRelease, verifyTags } from './release-tags.mjs';

const before = { versions: ['1.3.10'], 'dist-tags': { latest: '1.3.10' } };
const split = { versions: ['1.3.11', '1.3.9999'], 'dist-tags': { latest: '1.3.9999', preview: '1.3.11' } };

test('[REL-P04] one preview package serves both tags before the first stable version', () => {
  const plan = planRelease('1.3.11', before);
  assert.deepEqual(plan, {
    version: '1.3.11',
    primary: 'latest',
    mirror: true,
    latest: '1.3.11',
    preview: '1.3.11',
  });
  assert.throws(() => verifyTags(plan, { latest: '1.3.11' }), /preview/);
  verifyTags(plan, { latest: '1.3.11', preview: '1.3.11' });
});
test('[REL-P04] npm 11 and 12 return the same plan and verify exactly one result', () => {
  const plan = planRelease('1.3.11', before);
  assert.deepEqual(planRelease('1.3.11', [before]), plan);
  const tags = { latest: '1.3.11', preview: '1.3.11' };
  verifyTags(plan, [tags]);
  assert.throws(() => verifyTags(plan, [{ ...tags, preview: '1.3.10' }]), /preview/);
  for (const invalid of [[], [null], [[before]], [before, before]]) {
    assert.throws(() => planRelease('1.3.11', invalid), /唯一/);
    assert.throws(() => verifyTags(plan, invalid), /唯一/);
  }
});
test('[REL-P04] the first stable release preserves preview and later previews preserve latest', () => {
  const first = planRelease('1.3.9999', { ...before, 'dist-tags': { latest: '1.3.10', preview: '1.3.10' } });
  assert.equal(first.preview, '1.3.10');
  assert.equal(first.mirror, false);
  for (const version of ['1.4.1', '1.4.9999-rc.1']) {
    const plan = planRelease(version, split, 'preview');
    assert.equal(plan.primary, 'preview');
    assert.equal(plan.latest, '1.3.9999');
    assert.equal(plan.preview, version);
    assert.equal(plan.mirror, false);
  }
  assert.equal(planRelease('1.4.9999', split).preview, '1.3.11');
});
test('[REL-P04] invalid, conflicting, duplicate and stale releases stop before publishing', () => {
  assert.throws(() => planRelease('1.3.11', {}));
  assert.throws(() => planRelease('1.3.10', before));
  assert.throws(() => planRelease('1.3.9999', before));
  assert.throws(() => planRelease('1.4.1', split, 'latest'));
  assert.throws(() => planRelease('1.3.9', before));
  const rc = { versions: ['1.4.0-rc.10'], 'dist-tags': { latest: '1.4.0-rc.10' } };
  assert.throws(() => planRelease('1.4.0-rc.9', rc));
  assert.equal(planRelease('1.4.0-rc.11', rc).preview, '1.4.0-rc.11');
  assert.equal(planRelease('1.4.0', rc).latest, '1.4.0');
});
