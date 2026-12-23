/**
 * @file tests/helpers/pySqliteDriver.mjs
 * @description 仅用于 Node < 22.5 测试环境的真实 SQLite3 驱动桥接（通过系统 Python3 内置 sqlite3 执行真实 SQL 与磁盘 WAL 文件）。
 * 生产环境运行在 Node >= 22.5（内置 node:sqlite）或 better-sqlite3，不依赖此测试辅助模块。
 */
import { Worker } from 'node:worker_threads';

const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PY_SCRIPT = [
  'import json, sqlite3, sys',
  'db_path = sys.argv[1]',
  'conn = sqlite3.connect(db_path, isolation_level=None, timeout=15.0)',
  'conn.row_factory = sqlite3.Row',
  'for line in sys.stdin:',
  '    line = line.strip()',
  '    if not line:',
  '        continue',
  '    req = json.loads(line)',
  '    op = req.get("op")',
  '    try:',
  '        if op == "exec":',
  '            conn.executescript(req["sql"])',
  '            res = {"ok": True}',
  '        elif op == "get":',
  '            cur = conn.execute(req["sql"], req.get("params", []))',
  '            row = cur.fetchone()',
  '            res = {"ok": True, "row": dict(row) if row is not None else None}',
  '        elif op == "all":',
  '            cur = conn.execute(req["sql"], req.get("params", []))',
  '            rows = [dict(r) for r in cur.fetchall()]',
  '            res = {"ok": True, "rows": rows}',
  '        elif op == "run":',
  '            cur = conn.execute(req["sql"], req.get("params", []))',
  '            res = {"ok": True, "changes": cur.rowcount}',
  '        elif op == "close":',
  '            conn.close()',
  '            print(json.dumps({"ok": True}), flush=True)',
  '            break',
  '        else:',
  '            res = {"ok": False, "error": f"unknown op: {op}"}',
  '    except Exception as e:',
  '        res = {"ok": False, "error": str(e)}',
  '    print(json.dumps(res), flush=True)',
].join('\\n');

const py = spawn('python3', ['-u', '-c', PY_SCRIPT, workerData.dbPath], {
  stdio: ['pipe', 'pipe', 'pipe'],
});

const rl = readline.createInterface({ input: py.stdout });
const pending = [];

rl.on('line', (line) => {
  const item = pending.shift();
  if (!item) return;
  const { ctrl, dataBuf } = item;
  const encoded = Buffer.from(line, 'utf8');
  if (encoded.length > dataBuf.byteLength) {
    const errPayload = Buffer.from(JSON.stringify({ ok: false, error: 'SQLite response exceeds shared buffer' }), 'utf8');
    errPayload.copy(dataBuf, 0);
    Atomics.store(ctrl, 1, errPayload.length);
  } else {
    encoded.copy(dataBuf, 0);
    Atomics.store(ctrl, 1, encoded.length);
  }
  Atomics.store(ctrl, 0, 1);
  Atomics.notify(ctrl, 0, 1);
});

py.on('exit', () => {
  while (pending.length > 0) {
    const { ctrl, dataBuf } = pending.shift();
    const errPayload = Buffer.from(JSON.stringify({ ok: false, error: 'sqlite3 worker exited' }), 'utf8');
    errPayload.copy(dataBuf, 0);
    Atomics.store(ctrl, 1, errPayload.length);
    Atomics.store(ctrl, 0, 1);
    Atomics.notify(ctrl, 0, 1);
  }
});

parentPort.on('message', (msg) => {
  const ctrl = new Int32Array(msg.ctrlSab);
  const dataBuf = Buffer.from(msg.dataSab);
  pending.push({ ctrl, dataBuf });
  py.stdin.write(JSON.stringify(msg.req) + '\\n');
});
`;

const DATA_BUFFER_BYTES = 16 * 1024 * 1024;

export async function openSqliteDatabase(dbPath) {
  const worker = new Worker(WORKER_CODE, {
    eval: true,
    workerData: { dbPath },
  });
  worker.unref?.();

  const ctrlSab = new SharedArrayBuffer(8);
  const ctrl = new Int32Array(ctrlSab);
  const dataSab = new SharedArrayBuffer(DATA_BUFFER_BYTES);
  const dataView = Buffer.from(dataSab);
  let closed = false;

  const callSync = (req) => {
    if (closed) {
      throw new Error('SQLite database is closed');
    }
    Atomics.store(ctrl, 0, 0);
    Atomics.store(ctrl, 1, 0);
    worker.postMessage({ req, ctrlSab, dataSab });
    Atomics.wait(ctrl, 0, 0);
    const len = Atomics.load(ctrl, 1);
    const jsonText = dataView.subarray(0, len).toString('utf8');
    const res = JSON.parse(jsonText);
    if (!res.ok) {
      throw new Error(`SQLite error: ${res.error || 'unknown'}`);
    }
    return res;
  };

  return {
    exec(sql) {
      const trimmed = String(sql).trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)\b/i.test(trimmed) && !trimmed.includes(';')) {
        callSync({ op: 'run', sql: trimmed, params: [] });
        return;
      }
      callSync({ op: 'exec', sql: trimmed });
    },
    prepare(sql) {
      return {
        get(...params) {
          const res = callSync({ op: 'get', sql, params });
          return res.row === null ? undefined : res.row;
        },
        all(...params) {
          const res = callSync({ op: 'all', sql, params });
          return res.rows;
        },
        run(...params) {
          const res = callSync({ op: 'run', sql, params });
          return { changes: res.changes ?? 0 };
        },
      };
    },
    close() {
      if (closed) return;
      try {
        callSync({ op: 'close' });
      } finally {
        closed = true;
        void worker.terminate();
      }
    },
  };
}
