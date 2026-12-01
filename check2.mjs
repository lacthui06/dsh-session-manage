import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";

const HOME = "C:\\Users\\Win 11\\.dsh";
const ROOT = join(HOME, "sessions");
const CACHE = join(HOME, "storages", "session_projcache", "sessions");
const workspaces = JSON.parse(readFileSync(join(HOME, "storages", "workspace.json"), "utf8"));
const owner = new Map();
for (const record of Object.values(workspaces.tables.workspaces ?? {})) {
  for (const sessionId of record.sessionIds ?? []) owner.set(sessionId, record.path.split("\\").pop());
}
const short = (path) => (path === undefined ? "?" : String(path).split("\\").pop());

const out = [];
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
      out.push(`LOI-DOC ${segment} ${String(error).slice(0, 50)}`);
      continue;
    }
    let cacheCwd = "KHONG-CO-RECORD";
    try {
      cacheCwd = JSON.parse(readFileSync(join(CACHE, `${header.id}.json`), "utf8")).record.identity.cwd;
    } catch {
      /* giữ nhãn */
    }
    const flags = [];
    if (header.cwd !== owner.get(header.id)) flags.push("owner");
    if (cacheCwd !== header.cwd) flags.push("cache");
    out.push(`${flags.length === 0 ? "ok  " : "LECH"} ${header.id.slice(0, 20)} header=${short(header.cwd)} owner=${short(owner.get(header.id))} cache=${short(cacheCwd)} [${flags.join("+")}]`);
  }
}
console.log(out.join("\n"));
console.log("TONG " + out.length + " | lech " + out.filter((line) => line.startsWith("LECH")).length);
