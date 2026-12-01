/**
 * Kiểm tra nhanh phần thuần của plugin (không cần Host).
 * Chạy: node test/selfcheck.mjs
 *
 * Đối chiếu với log phiên thật nếu tìm thấy; bỏ qua phần đó khi máy chưa có log.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ZSTD_MAGIC, encodeLog, encodeSegment, firstZstdFrameEnd, projectKey, sessionDir, sessionsRoot, splitHeaderFrame } from "../src/log.js";

// 1. Mã hoá đường dẫn dự án phải khớp thư mục thật trên đĩa.
assert.equal(projectKey("C:\\Users\\Win 11\\Documents\\Lab DL"), "--C-Users-Win~002011-Documents-Lab~0020DL--");
assert.equal(encodeSegment("session-54ec7892-98c6-4494-bccd-bfe188f6d2ab"), "session-54ec7892-98c6-4494-bccd-bfe188f6d2ab");
assert.equal(encodeSegment("."), "~002E");
assert.equal(sessionDir("R", undefined, "x"), join("R", "_no-cwd", "x"));
console.log("ok  projectKey / encodeSegment");

// 2. Bỏ qua khi chưa có log thật.
const root = sessionsRoot();
const projects = await readdir(root).catch(() => []);
let checked = 0;
for (const project of projects) {
  const dirs = await readdir(join(root, project), { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const logPath = sessionDir(root, undefined, dir.name);
    const files = await readdir(join(root, project, dir.name)).catch(() => []);
    const filename = files.find((entry) => /^session(?:\.v\d+)?\.jsonl\.zstd$/.test(entry));
    if (filename === undefined) continue;
    void logPath;
    const original = await readFile(join(root, project, dir.name, filename));
    const end = firstZstdFrameEnd(original);
    assert.ok(end > 0, `${filename}: biên frame đầu phải tìm được`);
    if (end < original.length) {
      assert.equal(original.readUInt32LE(end), ZSTD_MAGIC, `${filename}: frame kế tiếp phải bắt đầu ngay sau frame đầu`);
    }
    const { headerLine, tail } = splitHeaderFrame(original);
    const header = JSON.parse(headerLine);
    assert.equal(header.type, "session");
    assert.equal(header.id, dir.name);
    const moved = encodeLog(JSON.stringify({ ...header, cwd: "C:\\tmp\\moved" }), tail);
    const check = splitHeaderFrame(moved);
    assert.equal(JSON.parse(check.headerLine).cwd, "C:\\tmp\\moved");
    assert.equal(check.headerLine.split("\n").length, 1);
    assert.ok(Buffer.compare(check.tail, tail) === 0, `${filename}: phần thân phải nguyên byte`);
    if (tail.length > 0) assert.equal(firstZstdFrameEnd(moved), check.end);
    checked += 1;
  }
}
console.log(checked === 0 ? "ok  zstd frame (không có log thật để đối chiếu)" : `ok  zstd frame round-trip trên ${checked} log thật`);
