import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";

const HOME = "C:\\Users\\Win 11\\.dsh";
const ROOT = join(HOME, "sessions");
const CACHE = join(HOME, "storages", "session_projcache", "sessions");

const workspaces = JSON.parse(readFileSync(join(HOME, "storages", "workspace.json"), "utf8"));
const owner = new Map();
for (const [id, record] of Object.entries(workspaces.tables.workspaces ?? {})) {
  for (const sessionId of record.sessionIds ?? []) owner.set(sessionId, record.path);
}

const rows = [];
for (const project of readdirSync(ROOT)) {
  const projectDir = join(ROOT, project);
  if (!statSync(projectDir).isDirectory()) continue;
  for (const segment of readdirSync(projectDir)) {
    const dir = join(projectDir, segment);
    if (!statSync(dir).isDirectory()) continue;
    const log = readdirSync(dir).find((name) => name.startsWith("session.") && name.includes("jsonl"));
    if (log === undefined) continue;
    let header;
    try {
      header = JSON.parse(zlib.zstdDecompressSync(readFileSync(join(dir, log))).toString("utf8").split("\n")[0]);
    } catch (error) {
      rows.push({ id: segment, project, error: String(error).slice(0, 60), mtime: statSync(dir).mtime.toISOString() });
      continue;
    }
    let cacheCwd = "<khong co record>";
    try {
      cacheCwd = JSON.parse(readFileSync(join(CACHE, `${header.id}.json`), "utf8")).record.identity.cwd;
    } catch {
      /* giữ nguyên nhãn */
    }
    rows.push({
      id: header.id,
      project: header.cwd,
      onDisk: project,
      cacheCwd,
      owner: owner.get(header.id),
      mtime: statSync(dir).mtime.toISOString()
    });
  }
}

rows.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
let bad = 0;
for (const row of rows) {
  if (row.error !== undefined) {
    console.log(`LOI  ${row.id}  ${row.error}`);
    bad += 1;
    continue;
  }
  const flags = [];
  if (row.project !== row.owner) flags.push("owner!=header");
  if (row.cacheCwd !== row.project) flags.push("cache!=header");
  if (flags.length > 0) bad += 1;
  console.log(
    `${flags.length > 0 ? "LECH " : "ok   "} ${row.mtime}  ${row.id}\n` +
      `       header=${row.project}\n       owner =${row.owner}\n       cache =${row.cacheCwd}  ${flags.join(",")}`
  );
}
console.log(`\ntong: ${rows.length} | lech: ${bad}`);
