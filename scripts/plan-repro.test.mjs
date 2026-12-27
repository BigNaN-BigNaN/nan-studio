import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { capture } from './plan-repro.mjs';

test('[PLAN-S01] selects one graph, redacts credentials and rejects ambiguous titles', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-repro-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'studio.db');
  const db = new DatabaseSync(file);
  db.exec(
    readFileSync(
      new URL('../packages/runtime/src/store/migrations/0001_initial.sql', import.meta.url),
      'utf8',
    ),
  );
  db.exec("insert into meta values('schema_version','1')");
  let i = 0;
  function add(kind, id, type, payload) {
    const stream = kind + ':' + id;
    db.prepare('insert into streams values(?,?,1,0,1,1)').run(stream, kind);
    db.prepare('insert into events values(?,?,1,?,?,1,1,?)').run(
      ++i,
      stream,
      id,
      type,
      JSON.stringify(payload),
    );
  }
  add('plan', 'a', 'plan.created', { brief: { title: 'A B' }, workId: 'w' });
  add('plan', 'b', 'plan.created', { brief: { title: 'AB' } });
  add('work', 'w', 'work.created', { runId: 'r', apiKey: 'hidden' });
  add('run', 'r', 'run.opened', { input: { sha256: 'a'.repeat(64) } });
  add('run', 'unrelated', 'run.opened', { origin: { planId: 'b' } });
  db.close();
  const before = readFileSync(file);
  assert.throws(() => capture(dir, dir, 'ab'), /唯一/);
  const copy = capture(dir, dir, 'a');
  assert.equal(copy.events, 3);
  assert.equal(copy.missing.length, 1);
  const target = new DatabaseSync(join(copy.home, 'runtime', 'studio.db'), { readOnly: true });
  try {
    assert.equal(target.prepare("select value from meta where key='frozen_plan'").get().value, 'a');
    assert.equal(
      JSON.parse(target.prepare("select payload from events where stream_id='work:w'").get().payload).apiKey,
      '[已隐藏]',
    );
  } finally {
    target.close();
  }
  assert.deepEqual(readFileSync(file), before);
});
