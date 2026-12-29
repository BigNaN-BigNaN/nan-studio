import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const schema = readFileSync(
  new URL('../packages/runtime/src/store/migrations/0001_initial.sql', import.meta.url),
  'utf8',
);
function safeFile(base, path) {
  const file = join(base, path);
  if (!existsSync(file)) return;
  const rel = relative(realpathSync(base), realpathSync(file));
  if (rel.startsWith('..') || isAbsolute(rel)) throw Error('快照文件越界');
  return readFileSync(file);
}
function save(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}
function scrub(k, v) {
  if (
    /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization|cookie|credentials?|env)$/i.test(
      k,
    )
  )
    return typeof v === 'object' ? {} : '[已隐藏]';
  return typeof v === 'string'
    ? v.replace(/Bearer [\w.+/=-]{16,}/gi, 'Bearer [已隐藏]').replace(/\bsk-[\w-]{20,}/g, '[已隐藏]')
    : v;
}
function personaBodies(repo) {
  const result = new Map();
  const dir = join(repo, '.ns', 'agents');
  if (!existsSync(dir)) return result;
  for (const file of readdirSync(dir)) {
    if (!/^[\w-]+\.md$/.test(file)) continue;
    const candidates = [safeFile(dir, file)?.toString()];
    try {
      candidates.push(
        execFileSync('git', ['show', 'HEAD:.ns/agents/' + file], {
          cwd: repo,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    } catch {
      /* Workspaces may be unversioned. */
    }
    for (const raw of candidates) {
      const md = raw?.replaceAll('\r\n', '\n');
      if (!md?.startsWith('---\n')) continue;
      const end = md.indexOf('\n---\n', 4);
      if (end < 0) continue;
      const body = Buffer.from(md.slice(end + 5));
      result.set(createHash('sha256').update(body).digest('hex'), body);
    }
  }
  return result;
}
export function prepareWorkspace(home, id, repo) {
  if (!id) return;
  const rootPath = join(home, 'workspace');
  if (repo) {
    execFileSync('git', ['clone', '--no-local', '--quiet', '--', repo, rootPath], { windowsHide: true });
    execFileSync('git', ['remote', 'remove', 'origin'], { cwd: rootPath, windowsHide: true });
  } else mkdirSync(rootPath);
  save(
    join(home, 'config', 'workspaces.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        activeWorkspaceId: id,
        workspaces: [
          {
            id,
            title: id,
            rootPath,
            configMode: 'repo',
            isolation: 'worktree',
            worktree: { branchPrefix: 'repro/', carry: 'move' },
          },
        ],
      },
      null,
      2,
    ),
  );
}
export function capture(source, root, query, repo) {
  const db = new DatabaseSync(join(source, 'studio.db'), { readOnly: true });
  let out;
  try {
    db.exec('BEGIN');
    if (!['1', '2'].includes(db.prepare("select value from meta where key='schema_version'").get()?.value))
      throw Error('不支持的正式库版本');
    const candidates = db
      .prepare("select stream_id, payload from events where type='plan.created'")
      .all()
      .map((r) => ({
        id: r.stream_id.slice(5),
        title: JSON.parse(r.payload).brief.title,
        workspaceId: JSON.parse(r.payload).scope?.workspaceId,
      }));
    const normalize = (s) => s.toLowerCase().replace(/\s+/g, '');
    const matches = candidates.filter((p) => p.id === query || normalize(p.title) === normalize(query));
    if (matches.length !== 1)
      throw Error(
        '请指定唯一的规划编号。匹配数 ' + matches.length + ' ' + matches.map((p) => p.id).join(', '),
      );
    const { id, title } = matches[0];
    if (!/^[\w-]+$/.test(id)) throw Error('规划编号无效');
    mkdirSync(root, { recursive: true });
    const home = mkdtempSync(join(root, id + '-')),
      target = join(home, 'runtime');
    mkdirSync(target);
    out = new DatabaseSync(join(target, 'studio.db'));
    out.exec(schema);
    out.prepare("insert into meta values('schema_version','1'),('frozen_plan',?)").run(id);
    out.exec('BEGIN');
    const streams = new Map(
      db
        .prepare('select * from streams')
        .all()
        .map((s) => [s.stream_id, s]),
    );
    const selected = new Set(['plan:' + id]),
      turns = new Set(),
      blobs = new Set();
    const missing = [];
    function collect(k, v) {
      if (typeof v === 'string') {
        if (
          /^(?:runId|workId|leaseId|failedLeaseId|cancelledWorkId|parentRunId|sourceRunId|rootLeaseId|targetLeaseId)$/i.test(
            k,
          )
        ) {
          const kind = /run/i.test(k) ? 'run' : /work/i.test(k) ? 'work' : 'lease';
          if (streams.has(kind + ':' + v)) selected.add(kind + ':' + v);
        }
        if (/turnId$/i.test(k)) turns.add(v);
        if (k === 'sha256' && /^[a-f0-9]{64}$/.test(v)) blobs.add(v);
      } else if (Array.isArray(v)) {
        for (const x of v) collect(k.replace(/Ids$/, 'Id'), x);
      } else if (v) for (const [key, val] of Object.entries(v)) collect(key, val);
    }
    // Include children with an explicit back-reference even before their first sync.
    for (const r of db
      .prepare("select stream_id,payload from events where seq=1 and stream_id not like 'plan:%'")
      .iterate()) {
      const p = JSON.parse(r.payload);
      if ([p.planId, p.origin?.planId, p.owner?.planId].includes(id)) selected.add(r.stream_id);
    }
    const side = 'plan-canvas-sidecars/' + id + '.json',
      canvas = safeFile(source, side);
    if (canvas) {
      const content = JSON.parse(canvas);
      collect('', content);
      save(join(target, side), JSON.stringify(content, scrub));
    }
    const put = out.prepare(
      'insert into events(global_pos,stream_id,seq,event_id,type,schema_v,occurred_at,payload) values(?,?,?,?,?,?,?,?)',
    );
    const summary = {
      id,
      title,
      capturedAt: new Date().toISOString(),
      streams: {},
      events: 0,
      logs: 0,
      blobs: 0,
      canvas: !!canvas,
      missing,
    };
    for (const sid of selected) {
      const s = streams.get(sid);
      out
        .prepare('insert into streams values(?,?,?,?,?,?)')
        .run(sid, s.kind, s.last_seq, s.terminal, s.created_at, s.updated_at);
      summary.streams[s.kind] = (summary.streams[s.kind] ?? 0) + 1;
      for (const r of db.prepare('select * from events where stream_id=? order by seq').iterate(sid)) {
        const p = JSON.parse(r.payload);
        collect('', p);
        put.run(
          r.global_pos,
          sid,
          r.seq,
          r.event_id,
          r.type,
          r.schema_v,
          r.occurred_at,
          JSON.stringify(p, scrub),
        );
        summary.events++;
      }
    }
    for (const t of db.prepare('select * from turn_logs').iterate()) {
      if (!turns.has(t.turn_id) && !selected.has('run:' + t.run_id)) continue;
      if (!/^logs\/[\w./-]+$/.test(t.path) || t.path.includes('..')) throw Error('日志路径无效');
      const bytes = safeFile(source, t.path);
      if (!bytes || bytes.length < t.byte_size) {
        missing.push(t.path);
        continue;
      }
      const lines = bytes.subarray(0, t.byte_size).toString('utf8').split('\n').filter(Boolean);
      const data = lines.map((line) => JSON.stringify(JSON.parse(line), scrub) + '\n').join('');
      save(join(target, t.path), data);
      out
        .prepare('insert into turn_logs values(?,?,?,?,?,?)')
        .run(t.turn_id, t.run_id, t.path, lines.length, Buffer.byteLength(data), t.closed_at);
      summary.logs++;
    }
    const personas = personaBodies(process.cwd());
    for (const hash of blobs) {
      const path = 'blobs/' + hash.slice(0, 2) + '/' + hash,
        bytes = safeFile(source, path) ?? personas.get(hash);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== hash) {
        missing.push(path);
        continue;
      }
      save(join(target, path), bytes);
      summary.blobs++;
    }
    out.exec('COMMIT');
    prepareWorkspace(home, matches[0].workspaceId, repo);
    save(join(home, 'snapshot.json'), JSON.stringify(summary, null, 2));
    return { home, ...summary };
  } finally {
    out?.close();
    db.close();
  }
}
// Start a fresh draft from a replayed node. Do not reuse live leases or provider sessions.
export async function forkDraft(root, name, nodeId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name) || !nodeId) throw Error('请指定快照目录名和节点编号');
  const dir = join(root, name);
  const read = (path) => JSON.parse(safeFile(dir, path).toString());
  const { id } = read('snapshot.json');
  const { port, token } = read('server.json');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('快照端口无效');
  async function get(path) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
    });
    if (!res.ok) throw Error('请先启动冻结副本');
    return res.json();
  }
  const cursor = await get('snapshot');
  const plan = await get('plans/' + encodeURIComponent(id));
  const node = plan.nodes.find((n) => n.id === nodeId);
  if (!node || !['run', 'work'].includes(node.kind)) throw Error('请选择当前回放位置可见的工作或单聊节点');
  if ((await get('snapshot')).position !== cursor.position) throw Error('回放位置已变更');
  const workspaceId = node.workspaceId ?? plan.scope.workspaceId;
  if (!workspaceId) throw Error('没有可隔离的工作区');
  const repo = join(dir, 'workspace');
  if (!existsSync(join(repo, '.git'))) throw Error('请用 --with-repo 采集带独立仓库的副本');
  const home = mkdtempSync(join(root, 'draft-'));
  prepareWorkspace(home, workspaceId, repo);
  const { startStudioServer } = await import('../packages/server/src/index.ts');
  const result = await startStudioServer({ channel: 'dev', homeDir: home, port: 0 });
  if (!result.ok) throw Error(result.error.message);
  const planId = 'repro-' + Date.now();
  try {
    const client = result.value.engine.client;
    const created = await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId },
      title: '复现 · ' + plan.brief.title,
      goal: plan.brief.goal,
    });
    if (!created.ok) throw Error(created.error.message);
    const draft = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: node.kind,
      draft: true,
      workspaceId,
      title: node.title,
      goal: node.goal ?? node.title,
      ...(node.agentId ? { agentId: node.agentId } : {}),
      ...(node.flowId ? { flowId: node.flowId } : {}),
    });
    if (!draft.ok) throw Error(draft.error.message);
    save(
      join(home, 'source.json'),
      JSON.stringify({ snapshot: name, position: cursor.position, planId: id, nodeId }),
    );
  } finally {
    await result.value.stop();
  }
  return { home, id: planId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const query = args
    .filter((x) => !x.startsWith('--'))
    .join(' ')
    .trim();
  const fork = args.find((a) => a.startsWith('--fork='))?.slice(7);
  if (!query && !fork) throw Error('用法：pnpm repro 规划编号或标题');
  const result = fork
    ? await forkDraft(
        join(homedir(), '.ns-dev', 'repros'),
        fork,
        args.find((a) => a.startsWith('--node='))?.slice(7),
      )
    : capture(
        join(homedir(), '.ns', 'runtime'),
        join(homedir(), '.ns-dev', 'repros'),
        query,
        args.includes('--with-repo') ? process.cwd() : undefined,
      );
  console.log(result);
  console.log('pnpm nan start --channel dev --port 0 --home "' + result.home + '" --plan ' + result.id);
  if (!args.includes('--capture-only')) {
    const cli = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/cli/src/main.ts',
        'start',
        '--channel',
        'dev',
        '--home',
        result.home,
        '--port',
        '0',
        '--plan',
        result.id,
      ],
      { stdio: 'inherit', windowsHide: true },
    );
    process.exitCode = cli.status ?? 1;
  }
}
