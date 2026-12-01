# dsh-session-manage

Plugin cho **DeepSeek Harness**: **xoá vĩnh viễn một phiên** và **chuyển một phiên sang dự án (workspace) khác** — làm bằng menu `…` của hàng phiên, hoặc **kéo-thả hàng phiên** sang dự án đích.

Lấp hai khoảng trống của bản dựng 0.2.x:

- DSH chỉ có *archive*, không có *delete* (tài liệu ghi rõ "sessions can be archived but never deleted").
- DSH **có** cho kéo-thả phiên, nhưng chỉ để sắp xếp **trong cùng một dự án** (điều kiện `sameGroupDrag` trong `dsh-client-ui-workspace`). Không có cách nào đổi dự án của một phiên đã tạo.

## Cài đặt

Qua plugin manager (khi gói đã có trên npm):

```
dsh plugin add dsh-session-manage
```

Hoặc thủ công:

```
~/.dsh/profiles/<profile>/node_modules/dsh-session-manage  ->  thư mục này   (junction)
~/.dsh/profiles/<profile>/cordis.patch.yml                 ->  thêm khối `- insert:` bên dưới
```

```yaml
# Phải dùng `insert` (không kèm `id`): patch dạng entry trần chỉ áp config lên
# entry đã tồn tại, entry mới sẽ bị bỏ qua kèm cảnh báo.
- insert:
    - id: session-manage
      name: "dsh-session-manage"
```

Khởi động lại DSH (hoặc để HMR tự nạp lại patch), rồi **refresh trang** một lần.

Gỡ: xoá khối `- insert:` khỏi `cordis.patch.yml`, xoá junction, khởi động lại.

## Dùng

**Kéo-thả.** Kéo một hàng phiên trong sidebar rồi thả lên **hàng tên của dự án** khác. Hàng đích sáng viền khi thả được. Thả về đúng dự án cũ thì DSH xử lý như bình thường (đổi thứ tự phiên trong dự án).

**Menu `…`** của hàng phiên có thêm:

- **Chuyển sang dự án khác…** — chọn dự án đích trong hộp thoại.
- **Xoá vĩnh viễn…** — xác nhận rồi xoá.

Menu là đường dự phòng cho bàn phím/trình đọc màn hình, vì kéo-thả chỉ dùng được bằng chuột.

Cả hai thao tác **không có điều kiện chặn**: phiên đang mở vẫn xoá/chuyển được. Khi xoá chính phiên đang xem, DSH nhảy sang phiên kế bên (hàng dưới, rồi hàng trên) trước; Host tự gỡ phiên khỏi bộ nhớ rồi mới sửa file.

## Cách hoạt động

Host đăng ký một exact Fetch route `/api/session.manage` qua `connection.fetch.register`
(cùng cơ chế với tính năng `/export` của bản dựng); client gọi bằng fetch tương đối.
Mọi thao tác ghi đều nằm ở Host — client không tự sửa log.

### Xoá

1. Gỡ phiên khỏi runtime: huỷ lượt đang chạy (nếu có), `flush` để đẩy nốt sự kiện đang buffer xuống đĩa, rồi `detachEntered` ở **cả hai** registry — `AgentRegistry` (`agent/disposed`) và `SessionStore` (`session/disposed`, đóng writer JSONL). Phải đủ cả hai: bộ điều khiển phiên chỉ mở lại phiên sau khi cả hai sự kiện đã bắn (barrier `checkReleased`), thiếu `agent/disposed` thì phiên mở ra được nhưng gửi tin nhắn không bao giờ có phản hồi. Cả hai `detachEntered` đều idempotent.
2. Xoá `<dshHome>/sessions/<projectKey(cwd)>/<encodeSegment(id)>/` (cả file log lẫn `session.lock`).
3. Xoá dòng projection-cache trong domain `session_projcache` (mọi cách viết id).
4. Bỏ id khỏi `archivedSessionIds` / `pinnedSessionIds` toàn cục và khỏi `sessionIds` của mọi workspace.

### Chuyển dự án

`sessionPersistence` (JSONL) xác định vị trí log **bằng `cwd` trong header**: `assertStoredIdentity`
đòi đường dẫn thật trùng `generationLogPath(root, meta.cwd, meta.id, ...)`. Vì vậy không thể chỉ
sửa sổ sách workspace — phải viết lại header rồi di chuyển file:

1. Gỡ phiên khỏi runtime: huỷ lượt đang chạy (nếu có), `flush` để đẩy nốt sự kiện đang buffer xuống đĩa, rồi `detachEntered` ở **cả hai** registry — `AgentRegistry` (`agent/disposed`) và `SessionStore` (`session/disposed`, đóng writer JSONL). Phải đủ cả hai: bộ điều khiển phiên chỉ mở lại phiên sau khi cả hai sự kiện đã bắn (barrier `checkReleased`), thiếu `agent/disposed` thì phiên mở ra được nhưng gửi tin nhắn không bao giờ có phản hồi. Cả hai `detachEntered` đều idempotent.
2. Tách frame zstd đầu tiên (dòng header) khỏi phần thân.
3. Viết lại `cwd` trong header, mã hoá lại **chỉ frame đó**; toàn bộ frame sự kiện được sao chép
   nguyên byte nên không có nguy cơ hỏng dữ liệu.
4. Xoá thư mục log cũ **trước**, ghi file mới vào thư mục dự án đích **sau** (có rollback nếu ghi lỗi).
   Thứ tự này bắt buộc: hai bản cùng id sẽ làm `listArtifacts` ném lỗi và hỏng cả sidebar.
5. `replaceHeaderIndex()` + `attachSession()` trên dự án đích, `detachSession()` trên dự án cũ.
6. **Giữ nguyên record projection-cache** của phiên: record chứa `rows.title`, xoá đi thì sidebar
   hiện "Untitled" cho tới khi phiên được mở lại. Chỉ xoá record khi xoá phiên.

Tên file log được giữ nguyên generation (`session.v4.jsonl.zstd`), không đổi tên — tránh đúng lỗi
đã gặp ở plugin khác (đổi đuôi file mà không đổi `version` trong header ⇒ DSH crash lúc khởi động).

### Kéo-thả

Sidebar đánh dấu mỗi hàng bằng `data-row-key` (`session:<id>`, `workspace:<workspaceId>`). Hàng
phiên đã sẵn `draggable` do DSH bật, nên plugin chỉ gắn listener ở tầng `document` (capture):
thả lên hàng dự án **khác** thì `preventDefault()` + `stopPropagation()` rồi gọi Host; thả về dự án
cũ thì không chặn, nhường lại cho cơ chế sắp xếp của DSH. Nhóm "chưa thuộc dự án nào" (khoá rỗng)
không phải đích hợp lệ.

## Giới hạn đã biết

- **File đính kèm không bị xoá.** Chúng nằm ở `<dshHome>/attachments` và là content-addressed dùng
  chung giữa các phiên, nên xoá theo phiên sẽ làm hỏng phiên khác.
- Phiên do tầng khác giữ (ví dụ subagent nền) vẫn bị gỡ khỏi `SessionStore`, nhưng lượt chạy nền của nó có thể ghi tiếp vào bộ nhớ và báo lỗi ghi log — log trên đĩa đã bị xoá/chuyển xong.
- Chỉ hỗ trợ backend JSONL + nén zstd.
- Kéo-thả bám vào `data-row-key` — chi tiết DOM nội bộ của `dsh-client-ui-workspace`. Nếu bản DSH
  tương lai đổi khoá này, kéo-thả ngừng hoạt động nhưng menu `…` vẫn chạy.
- Không kéo được hàng phiên trống (blank) hoặc đã archive — DSH không bật `draggable` cho chúng.

## Kiểm tra

```
node test/selfcheck.mjs
```

Đối chiếu `projectKey`/`encodeSegment` với thư mục thật, và round-trip tách/ghép frame zstd trên
toàn bộ log phiên có trên máy (phần thân phải nguyên byte).
