window.__ModuleLoader__.load({
	id: "dsh-session-manage",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const { Fragment, jsx, jsxs } = require("react/jsx-runtime");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");

		//#region hằng số
		/** Đường dẫn tương đối theo tài liệu, giống cách client của tính năng /export gọi Host. */
		const ROUTE = "api/session.manage";
		const MENU_SLOT = "sidebar.workspaces.session.menu.item";
		const OVERLAY_SLOT = "shell.overlay";
		//#endregion

		//#region store nhỏ (không phụ thuộc package ngoài)
		/** Store tối thiểu tương thích `useSyncExternalStore`. */
		function createStore(initial) {
			let value = initial;
			const listeners = new Set();
			return {
				getSnapshot: () => value,
				subscribe: (listener) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				set: (next) => {
					value = next;
					for (const listener of [...listeners]) listener();
				}
			};
		}
		const manageRequest = createStore(null);
		let requestSeq = 0;
		//#endregion

		//#region kéo-thả phiên sang dự án khác
		/**
		 * Sidebar đánh dấu mỗi hàng bằng `data-row-key` (`session:<id>` và
		 * `workspace:<workspaceId>`) — hợp đồng DOM ổn định duy nhất mà plugin bám vào.
		 * Hàng phiên đã sẵn `draggable` vì DSH dùng nó để sắp xếp trong cùng một dự án,
		 * nhưng DSH chỉ nhận đích thuộc cùng nhóm (`sameGroupDrag`), nên thả sang dự án
		 * khác là phần việc của plugin này.
		 */
		const SESSION_ROW_SELECTOR = '[data-row-key^="session:"]';
		const WORKSPACE_ROW_SELECTOR = '[data-row-key^="workspace:"]';
		const STYLE_ID = "dsh-session-manage-style";
		const DRAGGING_CLASS = "dsh-sm-dragging";
		const DROP_CLASS = "dsh-sm-drop";

		/** Bật kéo-thả ở tầng document; trả về hàm gỡ. */
		function installDragAndDrop({ move, onError }) {
			let sourceId = null;
			let sourceWorkspace = null;
			let scope = null;
			let markedRow = null;
			let highlighted = null;
			const elementOf = (event) => (event.target instanceof Element ? event.target : null);
			const workspaceIdOf = (row) => row.dataset.rowKey.slice("workspace:".length);
			/**
			 * Hộp của nhóm chứa `node`: tổ tiên gần nhất có ĐÚNG MỘT hàng dự án. Tổ tiên chứa nhiều
			 * hàng dự án là cả danh sách — đã vượt ranh giới nhóm. Cách này đọc ra dự án hiện tại
			 * của một hàng phiên mà không cần tới snapshot `workspaces` (snapshot thiếu id của nhóm
			 * mặc định, nên tra theo nó hay ra undefined).
			 */
			const groupBoxOf = (node) => {
				for (let el = node instanceof Element ? node : null; el instanceof Element; el = el.parentElement) {
					const rows = el.querySelectorAll(WORKSPACE_ROW_SELECTOR);
					if (rows.length === 1) return el;
					if (rows.length > 1) return null;
				}
				return null;
			};
			const groupRowOf = (node) => groupBoxOf(node)?.querySelector(WORKSPACE_ROW_SELECTOR) ?? null;
			/** Hàng dự án cuối cùng nằm trên `y` — quy tắc vùng khi thả vào khe trống giữa hai nhóm. */
			const groupAbove = (y) => {
				let best = null;
				for (const row of document.querySelectorAll(WORKSPACE_ROW_SELECTOR)) {
					const top = row.getBoundingClientRect().top;
					if (top <= y && (best === null || top > best.getBoundingClientRect().top)) best = row;
				}
				return best;
			};
			/**
			 * Vùng danh sách: tổ tiên chung nhỏ nhất của mọi hàng. Thả vào khe giữa hai nhóm vẫn nằm
			 * trong vùng này, nên vẫn phải là cú thả hợp lệ.
			 */
			const scopeOf = () => {
				const first = document.querySelector(SESSION_ROW_SELECTOR) ?? document.querySelector(WORKSPACE_ROW_SELECTOR);
				if (first === null) return null;
				const all = document.querySelectorAll("[data-row-key]").length;
				for (let el = first.parentElement; el !== null; el = el.parentElement) {
					if (el.querySelectorAll("[data-row-key]").length === all) return el;
				}
				return null;
			};
			/**
			 * Đích hợp lệ: nhóm dự án KHÁC nhóm đang chứa hàng nguồn, hoặc — khi thả vào khe trống —
			 * dự án gần nhất phía trên. Thả về đúng dự án hiện tại thì trả null để nhường cho cơ chế
			 * sắp xếp sẵn có của DSH.
			 */
			const targetOf = (event) => {
				const acceptable = (workspaceId) => typeof workspaceId === "string" && workspaceId.length > 0 && workspaceId !== sourceWorkspace;
				const node = elementOf(event);
				if (node === null) return null;
				const owner = groupRowOf(node);
				if (owner !== null) {
					const workspaceId = workspaceIdOf(owner);
					return acceptable(workspaceId) ? { workspaceId, row: owner } : null;
				}
				if (scope === null || !scope.contains(node)) return null;
				const above = groupAbove(event.clientY);
				if (above === null) return null;
				const workspaceId = workspaceIdOf(above);
				return acceptable(workspaceId) ? { workspaceId, row: above } : null;
			};
			const onDragStart = (event) => {
				const node = elementOf(event);
				const row = node?.closest(SESSION_ROW_SELECTOR) ?? null;
				trace("dragstart isRow=" + (node === row) + " row=" + (row === null ? "none" : row.dataset.rowKey) + " target=" + (node === null ? "none" : node.tagName));
				// Chỉ nhận khi chính hàng đó là nguồn kéo, tránh bắt nhầm thao tác kéo-và-thả văn bản.
				if (row === null || node !== row) return;
				if (document.getElementById(STYLE_ID) === null) {
					const style = document.createElement("style");
					style.id = STYLE_ID;
					style.textContent = "." + DRAGGING_CLASS + "{opacity:.4}." + DROP_CLASS + "{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 0 0 0 2px var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md)}";
					document.head.append(style);
				}
				sourceId = row.dataset.rowKey.slice("session:".length);
				sourceWorkspace = (() => {
					const owner = groupRowOf(row);
					return owner === null ? null : workspaceIdOf(owner);
				})();
				scope = scopeOf();
				markedRow = row;
				row.classList.add(DRAGGING_CLASS);
			};
			const onDragOver = (event) => {
				if (sourceId === null) return;
				const target = targetOf(event);
				if (target === null) {
					// Vẫn trong danh sách nhưng không đổi dự án: chỉ cần chắc chắn sự kiện drop nổ ra.
					const node = elementOf(event);
					if (node !== null && scope !== null && scope.contains(node)) event.preventDefault();
					return;
				}
				// Chặn ngay ở tầng capture để cơ chế sắp xếp sẵn có của DSH không tranh chấp.
				event.preventDefault();
				event.stopPropagation();
				if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
				if (highlighted !== target.row) {
					trace("dragover OK src=" + sourceId + " ws=" + target.workspaceId);
					if (highlighted !== null) highlighted.classList.remove(DROP_CLASS);
					target.row.classList.add(DROP_CLASS);
					highlighted = target.row;
				}
			};
			const onDrop = (event) => {
				if (sourceId === null) return;
				const target = targetOf(event);
				if (target === null) return;
				event.preventDefault();
				event.stopPropagation();
				const sessionId = sourceId;
				trace("drop src=" + sessionId + " ws=" + target.workspaceId);
				finish();
				Promise.resolve(move(sessionId, target.workspaceId)).catch(onError);
			};
			const finish = () => {
				sourceId = null;
				sourceWorkspace = null;
				if (highlighted !== null) highlighted.classList.remove(DROP_CLASS);
				highlighted = null;
				if (markedRow !== null) markedRow.classList.remove(DRAGGING_CLASS);
				markedRow = null;
			};
			document.addEventListener("dragstart", onDragStart, true);
			document.addEventListener("dragover", onDragOver, true);
			document.addEventListener("drop", onDrop, true);
			document.addEventListener("dragend", finish, true);
			return () => {
				document.removeEventListener("dragstart", onDragStart, true);
				document.removeEventListener("dragover", onDragOver, true);
				document.removeEventListener("drop", onDrop, true);
				document.removeEventListener("dragend", finish, true);
				finish();
			};
		}
		//#endregion

		/** Gọi Host; ném Error với thông điệp Host trả về khi thất bại. */
		async function call(op, payload) {
			const response = await fetch(ROUTE, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ op, ...payload })
			});
			const body = await response.json().catch(() => null);
			if (body === null || body.ok !== true) {
				const error = new Error(body?.message ?? `HTTP ${response.status}`);
				error.code = body?.code;
				throw error;
			}
			return body;
		}

		/** [TẠM — gỡ trước khi publish] Ghi vết ra đĩa để chẩn đoán khi không mở được DevTools. */
		function trace(message) {
			try {
				fetch(ROUTE, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ op: "trace", message: String(message).slice(0, 1500) })
				}).catch(() => undefined);
			} catch {
				/* bỏ qua */
			}
		}

		function messageOf(reason) {
			return reason instanceof Error ? reason.message : String(reason);
		}

		/** Snapshot danh sách dự án của client, hoặc undefined khi service chưa sẵn sàng. */
		function workspacesOf(ctx) {
			try {
				return ctx.get("workspaces")?.list?.getSnapshot?.();
			} catch {
				return undefined;
			}
		}

		/** Phiên đang mở = hàng có `aria-selected="true"` (cùng họ hợp đồng DOM với `data-row-key`). */
		function openSessionId() {
			const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]');
			return row === null ? undefined : row.dataset.rowKey.slice("session:".length);
		}

		/**
		 * Phiên kế bên trong sidebar: ưu tiên hàng dưới, rồi hàng trên.
		 * Đọc thẳng thứ tự hàng trong DOM thay vì snapshot workspaces: snapshot không chứa
		 * id của phiên thuộc nhóm mặc định, nên tra theo nó hay trả về undefined.
		 */
		function neighborOf(sessionId) {
			const rows = [...document.querySelectorAll(SESSION_ROW_SELECTOR)];
			const at = rows.findIndex((row) => row.dataset.rowKey === "session:" + sessionId);
			if (at < 0) return undefined;
			for (const index of [at + 1, at - 1]) {
				const row = rows[index];
				if (row !== undefined) return row.dataset.rowKey.slice("session:".length);
			}
			return undefined;
		}

		/** [TẠM — gỡ trước khi publish] Chụp cách sidebar gom nhóm để biết refresh có đổi chỗ hàng thật không. */
		function traceGroups() {
			const parts = [];
			for (const row of document.querySelectorAll(WORKSPACE_ROW_SELECTOR)) {
				const box = row.parentElement;
				const ids = box === null ? [] : [...box.querySelectorAll(SESSION_ROW_SELECTOR)].map((item) => item.dataset.rowKey.slice(-6));
				parts.push(row.dataset.rowKey.slice("workspace:".length, 20) + "[" + ids.join(",") + "]");
			}
			trace("groups n=" + document.querySelectorAll(SESSION_ROW_SELECTOR).length + " " + parts.join(" "));
		}

		//#region menu item
		/** Dựng một hàng menu cho một thao tác. */
		function makeMenuItem(kind, label, Icon) {
			return function SessionManageMenuItem({ sessionId, displayTitle, useMenuOpenState, raiseManageRequest }) {
				const [, setMenuOpen] = useMenuOpenState();
				return jsx(primitives.MenuItemButton, {
					icon: jsx(Icon, { size: 14 }),
					onSelect: () => {
						setMenuOpen(false);
						raiseManageRequest({
							kind,
							sessionId,
							displayTitle: typeof displayTitle === "string" && displayTitle.length > 0 ? displayTitle : sessionId,
							seq: ++requestSeq
						});
					},
					children: label
				});
			};
		}
		//#endregion

		//#region dialog
		/** Hộp thoại dùng chung: xác nhận xoá, hoặc chọn dự án đích để chuyển. */
		function SessionManageDialog({ useManageRequest, settleManageRequest, deleteSession, moveSession, listWorkspaces }) {
			const request = useManageRequest((pending) => pending);
			if (request === null) return null;
			if (request.kind === "notice") {
				return jsx(primitives.Modal, {
						open: true,
						onClose: settleManageRequest,
						closeLabel: "Đóng",
						title: "Không chuyển được phiên",
						description: request.message,
						footer: jsx(primitives.Button, { variant: "outline", onClick: settleManageRequest, children: "Đóng" })
				});
			}
			return jsx(
				ManageDialogBody,
				{ request, onSettle: settleManageRequest, deleteSession, moveSession, listWorkspaces },
				`${request.kind}:${request.sessionId}:${request.seq}`
			);
		}

		function ManageDialogBody({ request, onSettle, deleteSession, moveSession, listWorkspaces }) {
			const [busy, setBusy] = react.useState(false);
			const [error, setError] = react.useState(null);
			const [workspaces, setWorkspaces] = react.useState(null);
			const [targetId, setTargetId] = react.useState(null);
			const moving = request.kind === "move";
			react.useEffect(() => {
				if (!moving) return undefined;
				let cancelled = false;
				listWorkspaces(request.sessionId).then(
					(items) => {
						if (!cancelled) setWorkspaces(items);
					},
					(reason) => {
						if (!cancelled) setError(messageOf(reason));
					}
				);
				return () => {
					cancelled = true;
				};
			}, [moving, request.sessionId]);
			const close = () => {
				if (!busy) onSettle();
			};
			const confirm = () => {
				setBusy(true);
				setError(null);
				const run = moving ? moveSession(request.sessionId, targetId) : deleteSession(request.sessionId);
				run.then(
					() => {
						setBusy(false);
						onSettle();
					},
					(reason) => {
						setBusy(false);
						setError(messageOf(reason));
					}
				);
			};
			const candidates = workspaces ?? [];
			const blocked = busy || (moving && (targetId === null || candidates.length === 0));
			const status = workspaces === null && moving ? "Đang tải danh sách dự án…" : busy ? (moving ? "Đang chuyển phiên…" : "Đang xoá phiên…") : null;
			return jsxs(primitives.Modal, {
				open: true,
				onClose: close,
				closeLabel: "Đóng",
				title: moving ? "Chuyển phiên sang dự án khác" : "Xoá vĩnh viễn phiên?",
				description: moving
					? `Chọn dự án đích cho phiên “${request.displayTitle}”. Log phiên sẽ được chuyển sang thư mục của dự án mới. Nếu phiên đang mở, DSH sẽ tự chuyển sang phiên kế bên trước.`
					: `Phiên “${request.displayTitle}” và toàn bộ log trên đĩa sẽ bị xoá. Thao tác này không thể hoàn tác. Nếu phiên đang mở, DSH sẽ tự chuyển sang phiên kế bên trước.`,
				footer: jsxs(Fragment, {
					children: [
						jsx(primitives.Button, { variant: "outline", disabled: busy, onClick: close, children: "Huỷ" }),
						jsx(primitives.Button, {
							variant: "outline",
							disabled: blocked,
							onClick: confirm,
							children: moving ? "Chuyển" : "Xoá vĩnh viễn"
						})
					]
				}),
				children: [
					moving &&
						jsx("ul", {
							style: { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "4px" },
							children:
								candidates.length === 0 && workspaces !== null
									? jsx("li", { children: "Không có dự án nào khác để chuyển tới." })
									: candidates.map((item) =>
											jsx(
												"li",
												{
													children: jsx(primitives.Button, {
														variant: "outline",
														disabled: busy,
														onClick: () => setTargetId(item.id),
														children: `${item.id === targetId ? "● " : ""}${item.title} — ${item.path}`
													})
												},
												item.id
											)
										)
						}),
					status !== null && jsx("div", { role: "status", children: status }),
					error !== null && jsx("div", { role: "alert", children: error })
				]
			});
		}
		//#endregion

		/**
		 * Đăng ký hai hàng menu và một overlay.
		 * @param ctx - Client root context.
		 */
		function apply(ctx) {
			const sessions = ctx.get("sessions");
			trace("apply rows=" + document.querySelectorAll('[data-row-key^="session:"]').length + " ws=" + document.querySelectorAll('[data-row-key^="workspace:"]').length);

			// [TẠM — gỡ trước khi publish] Liệt kê method thật của các service client, để biết
			// đúng tên hàm làm mới danh sách thay vì đoán.
			const apiOf = (serviceName) => {
				const service = ctx.get(serviceName);
				if (service === undefined) return serviceName + "=none";
				const names = new Set();
				for (let proto = service; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
					for (const key of Object.getOwnPropertyNames(proto)) if (key !== "constructor") names.add(key);
				}
				return serviceName + "=" + [...names].join("/");
			};
			trace([apiOf("sessions"), apiOf("workspaces"), apiOf("uiWorkspace")].join(" | "));
			const refreshSessions = () => {
				Promise.resolve(sessions?.refresh?.()).catch(() => undefined);
				// Sidebar gom nhóm theo mô hình `workspaces`; làm mới để phiên nhảy sang dự án mới ngay.
				Promise.resolve(ctx.get("workspaces")?.refresh?.()).catch(() => undefined);
			};
			const run = async (op, payload) => {
				trace("run op=" + op + " session=" + payload.sessionId + " ws=" + payload.workspaceId + " open=" + openSessionId() + " uiOpen=" + typeof ctx.get("uiWorkspace")?.openSession);
				// Xoá chính phiên đang xem thì nhảy sang phiên kế bên trước: vừa đúng ý người dùng,
				// vừa nhả tầng giữ của view chính trước khi Host gỡ phiên khỏi SessionStore.
				if (op === "delete" && openSessionId() === payload.sessionId) {
					const neighbor = neighborOf(payload.sessionId);
					const ui = ctx.get("uiWorkspace");
					if (neighbor !== undefined && typeof ui?.openSession === "function") {
						ui.openSession(neighbor);
						await new Promise((resolve) => setTimeout(resolve, 120));
					}
				}
				try {
					const result = await call(op, payload);
					trace("run OK op=" + op);
					refreshSessions();
					setTimeout(traceGroups, 700);
					return result;
				} catch (error) {
					trace("run ERR op=" + op + " code=" + (error?.code ?? "-") + " msg=" + (error?.message ?? String(error)));
					throw error;
				}
			};
			const workspaceOf = (sessionId) => workspacesOf(ctx)?.items?.find((item) => item.sessionIds?.includes(sessionId))?.workspaceId;
			const listWorkspaces = async (sessionId) => {
				const result = await call("workspaces", {});
				return (result.workspaces ?? []).filter((item) => item.id !== workspaceOf(sessionId));
			};
			const raiseManageRequest = (request) => manageRequest.set(request);
			const disposeDrag = installDragAndDrop({
				move: (sessionId, workspaceId) => run("move", { sessionId, workspaceId }),
				onError: (reason) => {
					// Thả về đúng dự án cũ: Host trả same-workspace — đó là thao tác sắp xếp bình thường,
					// không phải lỗi, nên không báo gì.
					if (reason?.code === "same-workspace") return;
					raiseManageRequest({ kind: "notice", message: messageOf(reason), seq: ++requestSeq });
				}
			});
			if (typeof ctx.effect === "function") ctx.effect(() => disposeDrag);
			const menuInjected = () => ({ raiseManageRequest });
			ctx.slots.inject(MENU_SLOT, function* () {
				yield ctx.slots.register(
					{ name: MENU_SLOT, id: "session-manage.move", order: 420, inject: menuInjected },
					makeMenuItem("move", "Chuyển sang dự án khác…", primitives.IconProjectAddOutlineRegular)
				);
				yield ctx.slots.register(
					{ name: MENU_SLOT, id: "session-manage.delete", order: 500, inject: menuInjected },
					makeMenuItem("delete", "Xoá vĩnh viễn…", primitives.IconTrashOutlineRegular)
				);
			});
			ctx.slots.inject(OVERLAY_SLOT, () =>
				ctx.slots.register(
					{
						name: OVERLAY_SLOT,
						id: "session-manage.dialog",
						inject: () => ({
							hooks: { manageRequest },
							settleManageRequest: () => manageRequest.set(null),
							deleteSession: (sessionId) => run("delete", { sessionId }),
							moveSession: (sessionId, workspaceId) => run("move", { sessionId, workspaceId }),
							listWorkspaces
						})
					},
					SessionManageDialog
				)
			);
		}

		exports.apply = apply;
		exports.inject = ["slots", "sessions"];
		return module.exports;
	}
});
