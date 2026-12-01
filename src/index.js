/**
 * DeepSeek Harness — quản lý phiên: XOÁ phiên và CHUYỂN phiên sang dự án khác.
 *
 * Host half. Đăng ký đúng một exact Fetch route trên kênh `/api` (cùng cơ chế
 * với tính năng /export của bản dựng) để client gọi bằng fetch tương đối.
 *
 * Ràng buộc của bản dựng 0.2.x (đã kiểm chứng trong app.asar):
 * - `sessionPersistence` (JSONL) xác định vị trí log bằng header cwd:
 *   `assertStoredIdentity` đòi `generationLogPath(root, meta.cwd, meta.id, ...)`
 *   trùng đường dẫn thật, nên KHÔNG thể đổi dự án của một phiên mà không sửa
 *   header rồi di chuyển file.
 * - `findLog`/`listArtifacts` ném lỗi khi cùng một id nằm ở hai thư mục dự án,
 *   nên thứ tự bắt buộc là: xoá file cũ TRƯỚC, ghi file mới SAU (có rollback).
 * - Mọi frame zstd là độc lập; chỉ frame đầu (header) cần mã hoá lại, phần thân
 *   được sao chép nguyên byte nên không có nguy cơ hỏng dữ liệu sự kiện.
 */
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LOG_FILENAME_RE, OpError, encodeLog, sessionDir, sessionsRoot, splitHeaderFrame } from "./log.js";

export const name = "session-manage";
export const inject = ["connection"];

/** Exact Fetch route; client gọi dạng tương đối `api/session.manage`. */
const ROUTE = "/api/session.manage";

/** [TẠM — gỡ trước khi publish] Vết chẩn đoán từ client, ghi cạnh thư mục sessions. */
const TRACE_FILE = join(sessionsRoot(), "..", "session-manage.trace.log");

/** Tên file log hiện có trong thư mục phiên (giữ nguyên generation, tránh lỗi version). */
async function currentLogFilename(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error?.code === "ENOENT") throw new OpError(404, "log-missing", "Không tìm thấy thư mục log của phiên.");
    throw error;
  }
  const name = entries.find((entry) => LOG_FILENAME_RE.test(entry));
  if (name === undefined) throw new OpError(404, "log-missing", "Thư mục phiên không chứa file log JSONL.");
  return name;
}

/**
 * Gỡ phiên khỏi runtime trước khi sửa file: agent sống giữ đường dẫn log và header
 * cwd trong bộ nhớ, nên lần ghi kế tiếp sẽ tái tạo thư mục cũ (xoá coi như không)
 * hoặc tạo bản thứ hai cùng id (chuyển dự án làm hỏng cả sidebar).
 *
 * Phải gỡ CẢ HAI tầng. Bộ điều khiển phiên chỉ mở lại một phiên sau khi cả
 * `agent/disposed` lẫn `session/disposed` đã bắn (barrier `checkReleased` trong
 * dsh-api-session-controller): chỉ gỡ SessionStore thì phiên vẫn mở ra được nhưng
 * gửi tin nhắn không bao giờ có phản hồi.
 *
 * `detachEntered` của cả hai registry đều idempotent — vòng đời gọi lại chỉ là no-op.
 */
async function forceDetach(ctx, sessionId) {
  const agents = ctx.get("agents");
  const agent = typeof agents?.get === "function" ? agents.get(sessionId) : undefined;
  if (agent?.status === "running" && typeof agent.cancel === "function") {
    // Lượt đang chạy còn ghi tiếp vào log: dừng trước, nhưng không chờ quá lâu.
    await Promise.race([
      Promise.resolve(agent.cancel({ kind: "user" }, { keepInbox: true })).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 400))
    ]);
  }
  const store = ctx.get("sessions");
  const session = typeof store?.get === "function" ? store.get(sessionId) : undefined;
  if (session !== undefined && typeof store.flush === "function") {
    // Mốc bền vững: đẩy nốt sự kiện đang buffer xuống đĩa trước khi nhả quyền ghi.
    await Promise.resolve(store.flush(session)).catch(() => undefined);
  }
  let detached = false;
  // Agent trước, phiên sau: `agent/disposed` mở khoá barrier, `session/disposed` đóng writer.
  // `AgentRegistry.store` là field công khai (không có liveEntryFor cho agent).
  const entry = agents?.store?.get?.(sessionId);
  if (entry !== undefined && typeof agents.detachEntered === "function") {
    try {
      agents.detachEntered(entry);
      detached = true;
    } catch (error) {
      ctx.logger?.warn?.(`session-manage: không gỡ được agent "${sessionId}": ${String(error)}`);
    }
  }
  if (session !== undefined && typeof store.detachEntered === "function") {
    try {
      store.detachEntered(store.liveEntryFor(session));
      detached = true;
    } catch (error) {
      ctx.logger?.warn?.(`session-manage: không gỡ được phiên "${sessionId}" khỏi SessionStore: ${String(error)}`);
    }
  }
  // `writer.close()` chạy bất đồng bộ (drain nốt buffer rồi nhả handle): chờ một nhịp ngắn.
  if (detached) await new Promise((resolve) => setTimeout(resolve, 250));
}

/** Windows trả EBUSY/EPERM khi handle của writer vừa đóng chưa kịp nhả: thử lại vài nhịp. */
async function rmRetry(path) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const transient = ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(error?.code);
      if (!transient || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

/**
 * Nạp lại chỉ mục header của workspace registry và cắt các id không còn khớp.
 * @returns danh sách entity workspace (rỗng khi Host không có registry).
 */
async function resyncWorkspaces(ctx, sessionId) {
  const registry = ctx.get("workspaceRegistry");
  if (registry === undefined) return [];
  const snapshots = await ctx.get("sessionPersistence").list();
  if (typeof registry.replaceHeaderIndex === "function") {
    await registry.replaceHeaderIndex(snapshots.map((snapshot) => snapshot.header));
  }
  const entities = typeof registry.list === "function" ? registry.list() : [];
  if (!Array.isArray(entities)) return [];
  for (const entity of entities) {
    const stored = entity.record?.sessionIds;
    if (Array.isArray(stored) && stored.includes(sessionId) && !entity.sessionIds.includes(sessionId)) {
      await entity.detachSession(sessionId).catch(() => undefined);
    }
  }
  return entities;
}

/** Bỏ id phiên khỏi sổ archived/pinned toàn cục. */
async function forgetSession(ctx, sessionId) {
  const registry = ctx.get("workspaceRegistry");
  const domain = ctx.get("storageDomain")?.get?.("workspace");
  if (registry === undefined || domain === undefined) return;
  const state = domain.global.get();
  const drop = (ids) => (Array.isArray(ids) ? ids.filter((id) => id !== sessionId) : []);
  const archivedSessionIds = drop(state.archivedSessionIds);
  const pinnedSessionIds = drop(state.pinnedSessionIds);
  const unchanged =
    archivedSessionIds.length === (state.archivedSessionIds ?? []).length &&
    pinnedSessionIds.length === (state.pinnedSessionIds ?? []).length;
  if (unchanged) return;
  await registry.setState({ ...state, archivedSessionIds, pinnedSessionIds });
}

/**
 * Ghi lại record projection-cache với identity MỚI (cwd vừa đổi).
 *
 * `cachedSnapshot(header)` chỉ phục vụ record có `identity.cwd` khớp header; lệch thì
 * sidebar hiện "Untitled" cho tới khi phiên được mở lại. Chuyển dự án đổi header nên
 * record cũ thành vô dụng — phải `put` lại với identity dựng từ header mới, giữ nguyên
 * `rows` (chứa `title`). `put` ghi bất đồng bộ qua write chain của storage domain.
 */
async function repointProjectionCache(ctx, sessionId, header) {
  const cache = ctx.get("sessionProjectionCache");
  if (cache === undefined || typeof cache.put !== "function" || typeof cache.cachedSnapshot !== "function") return;
  // Đọc row cũ qua mặt đọc công khai, bỏ qua kiểm tra identity (record đang lệch cwd).
  const table = cache.table;
  const stored = typeof table?.get === "function" ? table.get(sessionId) : undefined;
  const rows = stored?.rows;
  if (rows === undefined || typeof rows !== "object") return;
  const identity = {
    formatVersion: header.version,
    createdAt: header.createdAt,
    ...header.cwd === void 0 ? {} : { cwd: header.cwd },
    isSeeded: header.isSeeded,
    inheritedEventCount: stored?.identity?.inheritedEventCount ?? 0
  };
  await cache.put(sessionId, identity, rows);
}

/** Xoá các dòng projection-cache của phiên (mọi cách viết id). */
async function dropProjectionCache(ctx, sessionId) {
  const domain = ctx.get("storageDomain")?.get?.("session_projcache");
  if (domain === undefined) return;
  const table = domain.table("sessions");
  const bare = sessionId.replace(/^session-/, "");
  for (const key of new Set([sessionId, bare, `session-${bare}`])) {
    try {
      await table.delete(key);
    } catch {
      /* khoá không tồn tại hoặc domain đang đóng: bỏ qua */
    }
  }
}

/** Xoá vĩnh viễn một phiên: log trên đĩa, projection cache, và sổ sách workspace. */
async function deleteSession(ctx, sessionId) {
  await forceDetach(ctx, sessionId);
  const snapshot = await ctx.get("sessionPersistence").stat(sessionId);
  if (snapshot === undefined) throw new OpError(404, "session-missing", "Host không giữ phiên này.");
  const dir = sessionDir(sessionsRoot(), snapshot.header.cwd, sessionId);
  await currentLogFilename(dir); // xác nhận đúng thư mục log trước khi xoá
  await rmRetry(dir);
  await dropProjectionCache(ctx, sessionId);
  await forgetSession(ctx, sessionId);
  await resyncWorkspaces(ctx, sessionId);
  return { deleted: sessionId };
}

/** Chuyển một phiên sang dự án khác: viết lại header cwd + di chuyển file log. */
async function moveSession(ctx, sessionId, workspaceId) {
  await forceDetach(ctx, sessionId);
  const registry = ctx.get("workspaceRegistry");
  if (registry === undefined) throw new OpError(501, "no-registry", "Host không có workspace registry.");
  const target = typeof registry.get === "function" ? registry.get(workspaceId) : undefined;
  if (target === undefined) throw new OpError(404, "workspace-missing", "Không tìm thấy dự án đích.");

  const snapshot = await ctx.get("sessionPersistence").stat(sessionId);
  if (snapshot === undefined) throw new OpError(404, "session-missing", "Host không giữ phiên này.");
  const oldCwd = snapshot.header.cwd;
  if (oldCwd === undefined) throw new OpError(400, "no-cwd", "Phiên không có cwd trong header nên không thể gán vào dự án.");
  const newCwd = target.path;
  if (resolve(newCwd).toLowerCase() === resolve(oldCwd).toLowerCase()) {
    throw new OpError(400, "same-workspace", "Phiên đã nằm trong dự án này.");
  }

  const root = sessionsRoot();
  const oldDir = sessionDir(root, oldCwd, sessionId);
  const filename = await currentLogFilename(oldDir);
  const original = await readFile(join(oldDir, filename));
  const { end, headerLine } = splitHeaderFrame(original);
  let header;
  try {
    header = JSON.parse(headerLine);
  } catch (error) {
    throw new OpError(500, "log-unreadable", `Header log không phải JSON: ${String(error)}`);
  }
  if (header.id !== sessionId) {
    throw new OpError(500, "identity-mismatch", `Header log thuộc phiên "${String(header.id)}", không phải "${sessionId}".`);
  }
  const body = encodeLog(JSON.stringify({ ...header, cwd: newCwd }), original.subarray(end));

  const newDir = sessionDir(root, newCwd, sessionId);
  // Xoá trước, ghi sau: hai bản cùng id sẽ làm `listArtifacts` ném lỗi và hỏng cả sidebar.
  await rmRetry(oldDir);
  try {
    await mkdir(newDir, { recursive: true });
    await writeFile(join(newDir, filename), body, { flag: "wx" });
  } catch (error) {
    await mkdir(oldDir, { recursive: true }).catch(() => undefined);
    await writeFile(join(oldDir, filename), original).catch(() => undefined);
    throw new OpError(500, "move-failed", `Ghi log vào dự án đích thất bại, đã khôi phục bản cũ: ${String(error)}`);
  }

  // Record projection cache giữ `rows.title` của phiên — không xoá. Nhưng identity của nó
  // vẫn ghi cwd CŨ, mà `cachedSnapshot(header)` chỉ phục vụ record khớp lifecycle: lệch cwd
  // thì sidebar hiện "Untitled" cho tới khi phiên được mở lại. Ghi lại record với header mới.
  await repointProjectionCache(ctx, sessionId, header);
  await resyncWorkspaces(ctx, sessionId);
  if (typeof target.attachSession === "function") await target.attachSession(sessionId);
  return { moved: sessionId, cwd: newCwd, title: typeof target.title === "string" ? target.title : newCwd };
}

/** Danh sách dự án cho hộp thoại chọn đích. */
function listWorkspaces(ctx) {
  const registry = ctx.get("workspaceRegistry");
  const entities = registry !== undefined && typeof registry.list === "function" ? registry.list() : [];
  if (!Array.isArray(entities)) return [];
  return entities.map((entity) => ({
    id: entity.id,
    title: typeof entity.title === "string" ? entity.title : entity.path,
    path: entity.path
  }));
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

async function handle(ctx, request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(400, { ok: false, code: "bad-json", message: "Body không phải JSON." });
  }
  try {
    switch (payload?.op) {
      case "workspaces":
        return jsonResponse(200, { ok: true, workspaces: listWorkspaces(ctx) });
      case "delete": {
        if (typeof payload.sessionId !== "string" || payload.sessionId.length === 0) throw new OpError(400, "bad-request", "Thiếu sessionId.");
        return jsonResponse(200, { ok: true, ...(await deleteSession(ctx, payload.sessionId)) });
      }
      case "move": {
        if (typeof payload.sessionId !== "string" || payload.sessionId.length === 0) throw new OpError(400, "bad-request", "Thiếu sessionId.");
        if (typeof payload.workspaceId !== "string" || payload.workspaceId.length === 0) throw new OpError(400, "bad-request", "Thiếu workspaceId.");
        return jsonResponse(200, { ok: true, ...(await moveSession(ctx, payload.sessionId, payload.workspaceId)) });
      }
      case "trace":
        await appendFile(TRACE_FILE, new Date().toISOString() + " " + String(payload.message ?? "") + "\n").catch(() => undefined);
        return jsonResponse(200, { ok: true });
      default:
        throw new OpError(400, "bad-op", `op không hợp lệ: ${String(payload?.op)}`);
    }
  } catch (error) {
    if (error instanceof OpError) return jsonResponse(error.status, { ok: false, code: error.code, message: error.message });
    ctx.logger?.error?.(error);
    return jsonResponse(500, { ok: false, code: "internal", message: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Đăng ký exact Fetch route.
 * @param ctx - Host context đã có service `connection`.
 */
export function apply(ctx) {
  ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: (request) => handle(ctx, request)
  });
  // [TẠM — gỡ trước khi publish] Xác nhận Host đã nạp plugin và kênh ghi vết hoạt động.
  void appendFile(TRACE_FILE, new Date().toISOString() + " host apply\n").catch(() => undefined);
}
