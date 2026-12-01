/**
 * Hàm thuần cho đường dẫn log phiên và phẫu thuật zstd frame.
 * Tách riêng để `test/selfcheck.mjs` kiểm tra được mà không cần Host.
 *
 * Các bản sao ở đây phải khớp `@deepseek-ai/dsh-session-persistence-jsonl`:
 * `projectKey`, `encodeSegment`, `generationLogPath`.
 */
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { homedir } from "node:os";
import { join } from "node:path";

/** Magic number của zstd frame (`0xFD2FB528` little-endian). */
export const ZSTD_MAGIC = 0xfd2fb528;
/** Thư mục dự án dùng khi header không có `cwd`. */
export const NO_CWD_PROJECT = "_no-cwd";
/** Tên file log của một generation: `session.v4.jsonl.zstd` hoặc `session.jsonl.zstd`. */
export const LOG_FILENAME_RE = /^session(?:\.v\d+)?\.jsonl\.zstd$/;

/** Lỗi có mã và HTTP status để route trả về nguyên vẹn cho client. */
export class OpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Gốc lưu log phiên — trùng `dshHomePath('sessions')` mà dsh-base cấu hình. */
export function sessionsRoot() {
  const configured = process.env.DSH_HOME?.trim();
  const home = configured !== undefined && configured.length > 0 ? configured : join(homedir(), ".dsh");
  return join(home, "sessions");
}

/** Bản sao của `projectKey` trong dsh-session-persistence-jsonl. */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new OpError(500, "bad-cwd", "Header phiên có cwd rỗng.");
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;
}

/** Bản sao của `encodeSegment` trong dsh-session-persistence-jsonl. */
export function encodeSegment(raw) {
  if (raw.length === 0) throw new OpError(500, "bad-id", "Id phiên rỗng.");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

/** Thư mục chứa log của một phiên. */
export function sessionDir(root, cwd, id) {
  const project = cwd === undefined ? join(root, NO_CWD_PROJECT) : join(root, projectKey(cwd));
  return join(project, encodeSegment(id));
}

/**
 * Tìm điểm kết thúc byte của zstd frame đầu tiên.
 * Chỉ cần biên frame: checksum không phải kiểm tra vì phần thân được sao chép nguyên.
 * @returns chỉ số kết thúc, hoặc -1 khi buffer không phải một frame hợp lệ.
 */
export function firstZstdFrameEnd(buffer) {
  if (buffer.length < 6 || buffer.readUInt32LE(0) !== ZSTD_MAGIC) return -1;
  const descriptor = buffer[4];
  const fcsFlag = descriptor >> 6;
  const singleSegment = (descriptor >> 5) & 1;
  const checksum = (descriptor >> 2) & 1;
  const dictIdFlag = descriptor & 3;
  let p = 5;
  if (singleSegment === 0) p += 1;
  p += [0, 1, 2, 4][dictIdFlag];
  p += fcsFlag === 0 ? (singleSegment === 1 ? 1 : 0) : [0, 2, 4, 8][fcsFlag];
  for (;;) {
    if (p + 3 > buffer.length) return -1;
    const header = buffer[p] | (buffer[p + 1] << 8) | (buffer[p + 2] << 16);
    const last = header & 1;
    const type = (header >> 1) & 3;
    const size = header >> 3;
    p += 3;
    if (type === 0 || type === 2) p += size;
    else if (type === 1) p += 1;
    else return -1;
    if (p > buffer.length) return -1;
    if (last === 1) break;
  }
  if (checksum === 1) p += 4;
  return p <= buffer.length ? p : -1;
}

/** Tách dòng header (frame đầu) khỏi phần thân giữ nguyên byte. */
export function splitHeaderFrame(buffer) {
  const end = firstZstdFrameEnd(buffer);
  if (end < 0) throw new OpError(500, "log-unreadable", "Log phiên không bắt đầu bằng một zstd frame hợp lệ.");
  let text;
  try {
    text = zstdDecompressSync(buffer.subarray(0, end)).toString("utf8");
  } catch (error) {
    throw new OpError(500, "log-unreadable", `Không giải nén được header log: ${String(error)}`);
  }
  if (!text.endsWith("\n") || text.indexOf("\n") !== text.length - 1) {
    throw new OpError(500, "log-unreadable", "Frame đầu của log không phải đúng một dòng header.");
  }
  return { end, headerLine: text.slice(0, -1), tail: buffer.subarray(end) };
}

/** Ghép log mới: header đã mã hoá lại + toàn bộ frame sự kiện cũ. */
export function encodeLog(headerLine, tail) {
  const line = `${headerLine}\n`;
  const frame = zstdCompressSync(Buffer.from(line, "utf8"), {
    params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 }
  });
  if (zstdDecompressSync(frame).toString("utf8") !== line) {
    throw new OpError(500, "encode-failed", "Mã hoá lại header thất bại, huỷ thao tác để tránh hỏng log.");
  }
  return Buffer.concat([frame, tail]);
}
