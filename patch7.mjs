import { readFileSync, writeFileSync } from "node:fs";

const HOST = "C:\\Users\\Win 11\\Documents\\dsh-session-manage\\src\\index.js";
let text = readFileSync(HOST, "utf8");

const ANCHOR = [
  "/** Xoá các dòng projection-cache của phiên (mọi cách viết id). */",
  "async function dropProjectionCache(ctx, sessionId) {"
].join("\n");

const HELPER = [
  "/**",
  " * Ghi lại record projection-cache với identity MỚI (cwd vừa đổi).",
  " *",
  " * `cachedSnapshot(header)` chỉ phục vụ record có `identity.cwd` khớp header; lệch thì",
  ' * sidebar hiện "Untitled" cho tới khi phiên được mở lại. Chuyển dự án đổi header nên',
  " * record cũ thành vô dụng — phải `put` lại với identity dựng từ header mới, giữ nguyên",
  " * `rows` (chứa `title`). `put` ghi bất đồng bộ qua write chain của storage domain.",
  " */",
  "async function repointProjectionCache(ctx, sessionId, header) {",
  '  const cache = ctx.get("sessionProjectionCache");',
  '  if (cache === undefined || typeof cache.put !== "function" || typeof cache.cachedSnapshot !== "function") return;',
  "  // Đọc row cũ qua mặt đọc công khai, bỏ qua kiểm tra identity (record đang lệch cwd).",
  "  const table = cache.table;",
  '  const stored = typeof table?.get === "function" ? table.get(sessionId) : undefined;',
  "  const rows = stored?.rows;",
  '  if (rows === undefined || typeof rows !== "object") return;',
  "  const identity = {",
  "    formatVersion: header.version,",
  "    createdAt: header.createdAt,",
  "    ...header.cwd === void 0 ? {} : { cwd: header.cwd },",
  "    isSeeded: header.isSeeded,",
  "    inheritedEventCount: stored?.identity?.inheritedEventCount ?? 0",
  "  };",
  "  await cache.put(sessionId, identity, rows);",
  "}",
  "",
  ANCHOR
].join("\n");

if (!text.includes(ANCHOR)) throw new Error("khong khop anchor");
text = text.replace(ANCHOR, HELPER);

// moveSession: thay comment cũ bằng lời gọi thật.
const OLD = [
  "  // KHÔNG xoá record projection cache ở đây: record giữ `rows.title` của phiên, xoá đi thì",
  '  // sidebar hiện "Untitled" cho tới khi phiên được mở lại (lúc đó mới dựng lại projection).',
  "  // `identity.cwd` trong record chỉ là bản chụp cũ; DSH tự làm mới khi phiên được mở.",
  "  await resyncWorkspaces(ctx, sessionId);"
].join("\n");
const NEW = [
  "  // Record projection cache giữ `rows.title` của phiên — không xoá. Nhưng identity của nó",
  "  // vẫn ghi cwd CŨ, mà `cachedSnapshot(header)` chỉ phục vụ record khớp lifecycle: lệch cwd",
  '  // thì sidebar hiện "Untitled" cho tới khi phiên được mở lại. Ghi lại record với header mới.',
  "  await repointProjectionCache(ctx, sessionId, header);",
  "  await resyncWorkspaces(ctx, sessionId);"
].join("\n");
if (!text.includes(OLD)) throw new Error("khong khop move comment");
text = text.replace(OLD, NEW);

writeFileSync(HOST, text);
console.log("host patched:", text.split("\n").length, "dong");
