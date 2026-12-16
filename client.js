(() => {
  try {
    /* 反向代理可能把 DSH 挂在子路径下（如 /dsh/）；绝对根路径会绕过挂载前缀，
       导致请求丢失该前缀限定的会话。按文档基准解析 host 路由即可同时兼容根路径。 */
    function memoryApi(path) {
      var url = new URL("dsh-memory" + path, document.baseURI);
      return url.pathname + url.search;
    }

    /* dsh-memory client half —— 「设置 → 记忆」控制面板。
       三层内容：全局规则文件（~/.dsh/AGENTS.md）、全局记忆、按项目的记忆。
       每层一个开关（规则层没有开关），点标题就地展开：可看正文、也可直接编辑并保存。
       正文与写回都走 host 半的路由（/dsh-memory/content 读、/dsh-memory/write 写），
       开关只翻一个布尔值：host 的 text 是函数，每次 assemble 求值，所以关掉/开启立即生效。 */
    window.__ModuleLoader__.load({
      id: "@jipika/dsh-memory",
      factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

        var react = require("react");
        var inject = ["slots"];

        /* 注入档位白名单（v0.9.4）。
           ⚠ 必须与 host 半 index.js 的 normalizeInjectMode() 逐字一致 —— 那份是 host 唯一的
           归一入口，本包历史上把同样的三元链抄了三处（host 1 + client 2），加新档只改一处就会
           出现「面板显示旧档、host 按新档跑」的静默漂移。client 不能 import host（宿主语义不同），
           所以这里收成**一个函数**供本文件两处调用，把重复降到最少。 */
        var INJECT_MODES = ["map", "mapless", "index", "full"];
        function normInjectMode(raw) {
          return INJECT_MODES.indexOf(raw) >= 0 ? raw : "map";
        }

        var STYLE_ID = "dsh-memory-style";
        var CSS = [
          ".dm-pane{display:flex;flex-direction:column;gap:14px;width:100%;max-width:760px;padding:4px 0 24px;color:var(--dsw-alias-label-primary)}",
          ".dm-title{margin:0;font-size:16px;line-height:24px;font-weight:500}",
          ".dm-intro{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
          ".dm-group{display:flex;flex-direction:column;gap:8px}",
          ".dm-group-title{margin:0;font-size:13px;line-height:20px;font-weight:500}",
          ".dm-item{display:flex;flex-direction:column;gap:0;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;overflow:hidden}",
          ".dm-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 12px;cursor:pointer}",
          ".dm-row:hover{background:var(--dsw-alias-interactive-bg-hover)}",
          ".dm-main{display:flex;flex-direction:column;gap:2px;min-width:0}",
          ".dm-name{font-size:13px;line-height:20px;display:flex;align-items:center;gap:6px}",
          ".dm-caret{transition:transform 120ms ease;color:var(--dsw-alias-label-tertiary);font-size:10px}",
          ".dm-caret[data-open='true']{transform:rotate(90deg)}",
          ".dm-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
          ".dm-off .dm-name{color:var(--dsw-alias-label-tertiary)}",
          ".dm-body{display:flex;flex-direction:column;border-top:.5px solid var(--dsw-alias-border-l3)}",
          ".dm-tabs{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px 0;background:var(--dsw-alias-bg-layer-2)}",
          ".dm-tab{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;padding:3px 9px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}",
          ".dm-tab:hover{background:var(--dsw-alias-interactive-bg-hover)}",
          ".dm-tab-on{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}",
          ".dm-tools{display:flex;align-items:center;gap:8px;justify-content:flex-end;padding:6px 12px;background:var(--dsw-alias-bg-layer-2)}",
          ".dm-status{margin-right:auto;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
          ".dm-btn{flex:0 0 auto;font-size:11px;line-height:16px;padding:3px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}",
          ".dm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
          ".dm-btn:disabled{opacity:.45;cursor:default}",
          ".dm-btn-primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}",
          ".dm-view{margin:0;max-height:360px;overflow:auto;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;font-family:var(--dsw-font-markdown-code-block-small,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:17px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary)}",
          ".dm-empty{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
          ".dm-note{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
          ".dm-layer-note{padding:6px 12px 10px;background:var(--dsw-alias-bg-layer-2)}",
          ".dm-err{color:var(--dsw-alias-state-error-primary)}",
          ".dm-editor{display:block;box-sizing:border-box;width:100%;min-height:220px;max-height:420px;resize:vertical;border:0;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;font-family:var(--dsw-font-markdown-code-block-small,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:17px;white-space:pre;overflow:auto;color:var(--dsw-alias-label-primary);outline:none}",
          ".dm-editor:focus{box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}",
          ".dm-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:10px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background 120ms ease}",
          ".dm-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary)}",
          ".dm-switch:disabled{cursor:default;opacity:.5}",
          ".dm-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}",
          ".dm-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform 120ms ease}",
          ".dm-switch[aria-checked='true'] .dm-thumb{transform:translateX(16px)}",
          ".dm-limit{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px}",
          ".dm-limit-desc{margin:0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}",
          ".dm-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
          ".dm-chip{font-size:11px;line-height:16px;padding:3px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}",
          ".dm-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}",
          ".dm-chip-on{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}",
          ".dm-num{box-sizing:border-box;width:104px;font-size:11px;line-height:16px;padding:3px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}",
          ".dm-num:focus{outline:none;box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}",
          ".dm-cmd{box-sizing:border-box;width:100%;font-size:11px;line-height:16px;padding:5px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
          ".dm-cmd:focus{outline:none;box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}",
          ".dm-hookrow{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0}",
          ".dm-hookrow-label{font-size:12px;line-height:17px;color:var(--dsw-alias-label-primary)}",
          ".dm-hookrow-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
          // 回合记忆栏（conversation.chat.turnTail 插槽）
          ".dm-turntail{margin:8px 0 2px}",
          ".dm-turntail-bar{display:inline-flex;align-items:center;gap:8px;padding:4px 12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;cursor:pointer}",
          ".dm-turntail-bar:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
          ".dm-turntail-mark{font-weight:500;color:var(--dsw-alias-label-secondary)}",
          ".dm-turntail-metric{font-size:11px;line-height:16px}",
          ".dm-turntail-metric-write{color:var(--dsw-alias-brand-primary)}",
          ".dm-turntail-caret{font-size:10px;transition:transform 120ms ease;display:inline-block}",
          ".dm-turntail-caret-open{transform:rotate(180deg)}",
          ".dm-turntail-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:4px}",
          ".dm-turntail-item{display:flex;align-items:baseline;gap:8px;width:100%;padding:4px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;background:transparent;text-align:left;cursor:pointer}",
          ".dm-turntail-item:hover{background:var(--dsw-alias-interactive-bg-hover)}",
          ".dm-turntail-tag{flex:none;font-size:10px;line-height:14px;padding:1px 6px;border-radius:4px;border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-tertiary)}",
          ".dm-turntail-file{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
          ".dm-turntail-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
        ].join("");

        function ensureStyleSheet() {
          if (typeof document === "undefined") return;
          if (document.getElementById(STYLE_ID)) return;
          var el = document.createElement("style");
          el.id = STYLE_ID;
          el.textContent = CSS;
          document.head.appendChild(el);
        }

        /** 设置状态源：host 的 /dsh-memory/settings 路由（面板唯一的读写通道）。 */
        function createSettingSource() {
          var DEFAULT_VALUE = {
            globalEnabled: true,
            projectEnabled: {},
            maxChars: 24000,
            injectMode: "map",
            indexBudget: 12000,
            writeGuard: "rules",
            writeHookCommand: "",
            hookTimeoutMs: 10000,
            readReminder: true,
            discipline: true,
            injectHookCommand: "",
            audit: true,
            turnTail: true,
          };
          var state = { value: DEFAULT_VALUE, projects: [], status: "loading", writable: true };
          var listeners = new Set();
          var pending = {};
          var timer = 0;
          var publish = function (next) {
            state = next;
            listeners.forEach(function (fn) { fn(); });
          };
          /** host 归一化后的值 → 面板快照（字段缺失时补默认值）。 */
          var fold = function (raw, projects) {
            var v = raw !== null && typeof raw === "object" ? raw : {};
            return {
              value: {
                globalEnabled: v.globalEnabled !== false,
                projectEnabled: v.projectEnabled !== null && typeof v.projectEnabled === "object" ? v.projectEnabled : {},
                // 必须带上：漏掉它会让面板永久回落到默认值，档位与输入框都不跟着设置走。
                maxChars: Number.isFinite(v.maxChars) ? Math.max(0, Math.floor(v.maxChars)) : 24000,
                // 档位归一走本文件顶部的 normInjectMode()（与 host 的 normalizeInjectMode 同表）。
                injectMode: normInjectMode(v.injectMode),
                // 索引模式的预算：漏掉它 → 面板档位永远回落默认（这条踩过两次，见 memory-system 分片）
                indexBudget: Number.isFinite(v.indexBudget) ? Math.max(0, Math.floor(v.indexBudget)) : 12000,
                // 钩子子系统字段：同样必须进快照，否则设置里改了也会被这里洗回默认值。
                writeGuard: v.writeGuard === "off" || v.writeGuard === "full" ? v.writeGuard : "rules",
                writeHookCommand: typeof v.writeHookCommand === "string" ? v.writeHookCommand : "",
                hookTimeoutMs: Number.isFinite(v.hookTimeoutMs) ? Math.max(1000, Math.floor(v.hookTimeoutMs)) : 10000,
                readReminder: v.readReminder !== false,
                discipline: v.discipline !== false,
                injectHookCommand: typeof v.injectHookCommand === "string" ? v.injectHookCommand : "",
                audit: v.audit !== false,
                turnTail: v.turnTail !== false,
              },
              projects: Array.isArray(projects) ? projects : state.projects,
              status: "ready",
              writable: true,
            };
          };
          var load = function () {
            return fetch(memoryApi("/settings"), { headers: { accept: "application/json" } })
              .then(function (r) { return r.json(); })
              .then(function (d) {
                if (!d || d.ok !== true) throw new Error("settings route refused");
                publish(fold(d.value, d.projects));
              })
              .catch(function () {
                publish({ value: state.value, projects: state.projects, status: "unavailable", writable: false });
              });
          };
          /** 合并提交：命令串攒 400ms 一起发，免得每敲一键一个请求。 */
          var flush = function () {
            timer = 0;
            var patch = pending;
            pending = {};
            if (Object.keys(patch).length === 0) return Promise.resolve();
            return fetch(memoryApi("/settings"), {
              method: "POST",
              headers: { "content-type": "application/json", "x-dsh-memory": "1" },
              body: JSON.stringify({ patch: patch }),
            })
              .then(function (r) { return r.json(); })
              .then(function (d) {
                if (!d || d.ok !== true) throw new Error("settings write refused");
                publish(fold(d.value, d.projects));
              })
              .catch(function () { return load(); });
          };
          return {
            store: {
              subscribe: function (fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
              getSnapshot: function () { return state; },
            },
            load: load,
            set: function (field, value) {
              // 乐观更新：开关立刻动，回包再校准。
              var optimistic = Object.assign({}, state.value);
              optimistic[field] = value;
              publish({ value: optimistic, projects: state.projects, status: state.status, writable: state.writable });
              pending[field] = value;
              if (timer !== 0) clearTimeout(timer);
              if (typeof value === "string") {
                timer = setTimeout(flush, 400);
                return Promise.resolve();
              }
              return flush();
            },
            available: function () { return state.status !== "unavailable"; },
          };
        }

        var setting = createSettingSource();

        /** 内联开关（aria-checked 驱动，样式全在样式表里）。 */
        function Toggle(props) {
          var snap = react.useSyncExternalStore(setting.store.subscribe, setting.store.getSnapshot, setting.store.getSnapshot);
          var pendingPair = react.useState(false);
          var pending = pendingPair[0];
          var setPending = pendingPair[1];
          var checked = props.checked;
          var locked = pending || !setting.available() || !snap.writable;
          var title = !setting.available()
            ? "设置路由不可用，无法写入开关"
            : !snap.writable
              ? "设置文档只读"
              : checked ? "点击关闭" : "点击开启";
          var onClick = function (event) {
            event.stopPropagation(); // 别触发行上的「展开内容」
            if (locked) return;
            setPending(true);
            Promise.resolve(props.onToggle()).then(
              function () { setPending(false); },
              function () { setPending(false); },
            );
          };
          return react.createElement(
            "button",
            {
              type: "button",
              role: "switch",
              "aria-checked": checked ? "true" : "false",
              "aria-label": props.label,
              title: title,
              disabled: pending,
              onClick: onClick,
              className: "dm-switch",
            },
            react.createElement("span", { className: "dm-thumb" }),
          );
        }

        /** slug → 末段显示名。 */
        function shortName(slug) {
          var s = String(slug).replace(/^--/, "").replace(/--$/, "");
          var parts = s.split("-");
          return parts[parts.length - 1] || s;
        }

        /** 面板里三层内容的序号：每次请求 +1，用来丢弃过期响应。 */
        var requestSeq = 0;

        /** 编辑缓冲的 key（target + 文件名）。 */
        function keyOf(target, name) { return target + "::" + name; }

        /**
         * 设置分栏本体：全局规则 + 全局层 + 项目层。每项可展开看正文，并可就地编辑保存。
         */
        function MemoryPane() {
          var snap = react.useSyncExternalStore(setting.store.subscribe, setting.store.getSnapshot, setting.store.getSnapshot);
          react.useEffect(function () { setting.load(); }, []);
          var value = snap.value || {};
          var globalEnabled = value.globalEnabled !== false;
          var projectEnabled = value.projectEnabled || {};
          var known = Array.isArray(snap.projects) ? snap.projects : [];
          var maxCharsValue = Number.isFinite(value.maxChars) ? value.maxChars : 24000;
          var injectModeValue = normInjectMode(value.injectMode);
          var indexBudgetValue = Number.isFinite(value.indexBudget) ? value.indexBudget : 12000;
          // 钩子子系统（host 半归一化的同名字段；这里只读值渲染 UI）
          var writeGuardValue = value.writeGuard === "off" || value.writeGuard === "full" ? value.writeGuard : "rules";
          var disciplineValue = value.discipline !== false;
          var readReminderValue = value.readReminder !== false;
          var auditValue = value.audit !== false;
          var turnTailValue = value.turnTail !== false;
          var writeHookCommandValue = typeof value.writeHookCommand === "string" ? value.writeHookCommand : "";
          var injectHookCommandValue = typeof value.injectHookCommand === "string" ? value.injectHookCommand : "";

          var openPair = react.useState(null);
          var open = openPair[0];
          var setOpen = openPair[1];
          var layerPair = react.useState({ status: "idle", files: [], error: "" });
          var layer = layerPair[0];
          var setLayer = layerPair[1];
          var pickedPair = react.useState({});
          var picked = pickedPair[0];
          var setPicked = pickedPair[1];
          var draftPair = react.useState({});
          var draft = draftPair[0];
          var setDraft = draftPair[1];
          var savePair = react.useState({ status: "idle", text: "" });
          var saveState = savePair[0];
          var setSaveState = savePair[1];
          var editPair = react.useState(false);
          var editing = editPair[0];
          var setEditing = editPair[1];

          /** 拉取某一层的正文（含层内全部文件）。 */
          var load = function (target) {
            var seq = ++requestSeq;
            setLayer({ status: "loading", files: [], error: "" });
            fetch(memoryApi("/content?target=" + encodeURIComponent(target)))
              .then(function (r) {
                return r.json().then(function (j) {
                  if (!r.ok || !j || j.ok !== true) throw new Error((j && j.error) || ("HTTP " + r.status));
                  return j;
                });
              })
              .then(function (j) {
                if (seq !== requestSeq) return;
                setLayer({ status: "ready", files: j.files || [], error: "" });
              })
              .catch(function (e) {
                if (seq !== requestSeq) return;
                setLayer({ status: "error", files: [], error: String((e && e.message) || e) });
              });
          };

          /** 展开 / 收起一层。 */
          var toggleOpen = function (target) {
            if (open === target) { setOpen(null); return; }
            setOpen(target);
            setEditing(false);
            setSaveState({ status: "idle", text: "" });
            load(target);
          };

          /** 保存一个文件（走 host 的写路由）。 */
          var save = function (target, name, text) {
            var key = keyOf(target, name);
            setSaveState({ status: "saving", text: "保存中…" });
            fetch(memoryApi("/write"), {
              method: "POST",
              headers: { "content-type": "application/json", "x-dsh-memory": "1" },
              body: JSON.stringify({ target: target, file: name, text: text }),
            })
              .then(function (r) {
                return r.json().then(function (j) {
                  if (!r.ok || !j || j.ok !== true) throw new Error((j && j.error) || ("HTTP " + r.status));
                  return j;
                });
              })
              .then(function (j) {
                if (target === open) {
                  setLayer(function (prev) {
                    return {
                      status: "ready",
                      error: "",
                      files: prev.files.map(function (f) {
                        return f.name === name ? Object.assign({}, f, { text: text, exists: true }) : f;
                      }),
                    };
                  });
                }
                setDraft(function (prev) {
                  var next = Object.assign({}, prev);
                  delete next[key];
                  return next;
                });
                setSaveState({ status: "saved", text: j && j.changed === false ? "已保存（内容未变）" : "已保存" });
              })
              .catch(function (e) {
                setSaveState({ status: "error", text: "保存失败：" + String((e && e.message) || e) });
              });
          };

          /** 展开体：文件切换 + 查看/编辑 + 保存。 */
          var renderBody = function (target, note) {
            if (layer.status === "loading") {
              return react.createElement("div", { className: "dm-body" }, react.createElement("p", { className: "dm-view" }, "读取中…"));
            }
            if (layer.status === "error") {
              return react.createElement(
                "div",
                { className: "dm-body" },
                react.createElement("p", { className: "dm-view dm-err" }, "读取失败：" + layer.error + "（若为 HTTP 403，说明该路由被部署的访问控制拦截）"),
              );
            }
            var files = layer.files || [];
            if (files.length === 0) {
              return react.createElement("div", { className: "dm-body" }, react.createElement("p", { className: "dm-view" }, "(无文件)"));
            }
            var activeName = picked[target] !== void 0 && files.some(function (f) { return f.name === picked[target]; })
              ? picked[target]
              : files[0].name;
            var file = files[0];
            for (var i = 0; i < files.length; i += 1) if (files[i].name === activeName) file = files[i];
            var key = keyOf(target, activeName);
            var buffered = draft[key];
            var text = buffered === void 0 ? file.text : buffered;
            var dirty = buffered !== void 0 && buffered !== file.text;

            var tabs = files.length > 1
              ? react.createElement(
                  "div",
                  { className: "dm-tabs" },
                  files.map(function (f) {
                    var bufferedFile = draft[keyOf(target, f.name)];
                    var fileDirty = bufferedFile !== void 0 && bufferedFile !== f.text;
                    return react.createElement(
                      "button",
                      {
                        key: f.name,
                        type: "button",
                        className: f.name === activeName ? "dm-tab dm-tab-on" : "dm-tab",
                        title: (f.path || f.name) + (f.injected ? "（注入系统提示词）" : "（按需读取的主题文件）"),
                        onClick: function () {
                          setPicked(function (prev) {
                            var next = Object.assign({}, prev);
                            next[target] = f.name;
                            return next;
                          });
                          setEditing(false);
                          setSaveState({ status: "idle", text: "" });
                        },
                      },
                      f.name + (fileDirty ? " ●" : ""),
                    );
                  }),
                )
              : null;

            // 该层正文的体量与注入状态（未编辑也未保存时显示，让超预算一眼可见）
            var charInfo = layer.status === "ready" && file.exists && file.injected
              ? (function () {
                  var n = (file.text || "").length;
                  // 索引模式注入的是索引、不是这份正文 —— 用 maxChars 口径描述会误导
                  // mapless：全局层只留固定指针；项目层还要分形态 —— 目录形态（注入入口是
                  // MEMORY.md，人写索引整篇注入，实测曾达 37k 字符）本档也收起；单文件形态
                  // （<slug>.md，条目集合）本来就小，仍走地图/逐条内联。不能一句说死。
                  if (injectModeValue === "mapless" && target === "global") {
                    return n + " 字符 · 无地图注入（提示词里只留一段固定指针，片级线索看 memory_search 返回的「相关记忆片」）";
                  }
                  // 目录形态看层里有没有 MEMORY.md（不能看当前选中文件：点开某个主题文件时
                  // 它叫 xxx.md，会把「整层已收起」误报成「单文件项目层照旧注入」）。
                  if (injectModeValue === "mapless" && (layer.files || []).some(function (f) { return f.name === "MEMORY.md"; })) {
                    return n + " 字符 · 索引不常驻（提示词里只留一行指针；摘要仍是检索语料，先 memory_search 取条目）";
                  }
                  if (injectModeValue === "mapless") return n + " 字符 · 单文件项目层照旧注入（≤12 条逐条内联，>12 片级地图）";
                  if (injectModeValue === "map") return n + " 字符 · 地图模式（只进片级地图，条目按需 memory_search + read）";
                  if (injectModeValue === "index") return n + " 字符 · 索引模式（正文按需 read，上表只进片级索引）";
                  if (maxCharsValue <= 0) return n + " 字符 · 全量注入";
                  if (n <= maxCharsValue) return n + " 字符 · 全量注入（上限 " + maxCharsValue + "）";
                  return n + " 字符 · 上限 " + maxCharsValue + "，约 " + Math.round((maxCharsValue / n) * 100) + "% 注入，其余转为带行号索引";
                })()
              : "";
            var statusText = layer.status !== "ready"
              ? ""
              : saveState.status === "saving"
                ? "保存中…"
                : dirty
                  ? "未保存"
                  : saveState.text !== ""
                    ? saveState.text
                    : file.exists ? charInfo : "该文件还不存在，保存即创建";
            var tools = react.createElement(
              "div",
              { className: "dm-tools" },
              react.createElement(
                "span",
                { className: saveState.status === "error" ? "dm-status dm-err" : "dm-status" },
                statusText,
              ),
              editing
                ? react.createElement(
                    "button",
                    {
                      type: "button",
                      className: "dm-btn",
                      onClick: function () {
                        setDraft(function (prev) {
                          var next = Object.assign({}, prev);
                          delete next[key];
                          return next;
                        });
                        setEditing(false);
                        setSaveState({ status: "idle", text: "" });
                      },
                    },
                    "取消",
                  )
                : null,
              editing
                ? react.createElement(
                    "button",
                    {
                      type: "button",
                      className: "dm-btn dm-btn-primary",
                      disabled: !dirty || saveState.status === "saving",
                      onClick: function () { save(target, activeName, text); },
                    },
                    "保存",
                  )
                : react.createElement(
                    "button",
                    {
                      type: "button",
                      className: "dm-btn",
                      onClick: function () {
                        setDraft(function (prev) {
                          var next = Object.assign({}, prev);
                          if (next[key] === void 0) next[key] = file.text;
                          return next;
                        });
                        setEditing(true);
                        setSaveState({ status: "idle", text: "" });
                      },
                    },
                    "编辑",
                  ),
            );

            var content = editing
              ? react.createElement("textarea", {
                  className: "dm-editor",
                  spellCheck: false,
                  value: text,
                  onChange: function (event) {
                    var next = event.target.value;
                    setDraft(function (prev) {
                      var merged = Object.assign({}, prev);
                      merged[key] = next;
                      return merged;
                    });
                  },
                  onKeyDown: function (event) {
                    if ((event.metaKey || event.ctrlKey) && (event.key === "s" || event.key === "S")) {
                      event.preventDefault();
                      var current = draft[key];
                      if (current !== void 0 && current !== file.text) save(target, activeName, current);
                    }
                  },
                })
              : react.createElement(
                  "pre",
                  { className: "dm-view" },
                  file.exists ? (file.text === "" ? "(空文件)" : file.text) : "(文件不存在 —— 点「编辑」即可创建)",
                );

            return react.createElement(
              "div",
              { className: "dm-body" },
              tabs,
              tools,
              content,
              note ? react.createElement("p", { className: "dm-note dm-layer-note" }, note) : null,
            );
          };

          /** 一层 = 一行（标题可点开）+ 展开体。 */
          var item = function (target, label, sub, toggleProps, note) {
            var isOpen = open === target;
            return react.createElement(
              "div",
              { className: toggleProps !== null && toggleProps !== void 0 && toggleProps.checked === false ? "dm-item dm-off" : "dm-item", key: target },
              react.createElement(
                "div",
                { className: "dm-row", onClick: function () { toggleOpen(target); }, title: "点击展开：查看并编辑" },
                react.createElement(
                  "div",
                  { className: "dm-main" },
                  react.createElement(
                    "span",
                    { className: "dm-name" },
                    react.createElement("span", { className: "dm-caret", "data-open": isOpen ? "true" : "false" }, "▶"),
                    label,
                  ),
                  react.createElement("span", { className: "dm-sub" }, sub),
                ),
                toggleProps === null || toggleProps === void 0
                  ? null
                  : react.createElement(Toggle, {
                      checked: toggleProps.checked,
                      onToggle: toggleProps.onToggle,
                      label: toggleProps.label,
                    }),
              ),
              isOpen ? renderBody(target, note) : null,
            );
          };

          var projects = known.length === 0
            ? react.createElement("p", { className: "dm-empty" }, "还没有项目级记忆（~/.dsh/memory/projects/）。")
            : known.map(function (slug) {
                var enabled = projectEnabled[slug] !== false;
                return item(
                  slug,
                  shortName(slug),
                  slug,
                  {
                    checked: enabled,
                    onToggle: function () {
                      var next = Object.assign({}, projectEnabled);
                      next[slug] = !enabled;
                      return setting.set("projectEnabled", next);
                    },
                    label: shortName(slug) + " 记忆开关",
                  },
                  "项目层在每个会话的提示词组装时实时重读：保存后下一条消息即生效。MEMORY.md 是注入入口（索引），其余 .md 是按需读取的主题文件。",
                );
              });

          return react.createElement(
            "section",
            { className: "dm-pane" },
            react.createElement("h2", { className: "dm-title" }, "记忆"),
            react.createElement(
              "p",
              { className: "dm-intro" },
              "三层内容：全局规则文件（所有会话都读）+ 全局记忆 + 按工作区的项目记忆。" +
                "点任意一行即可展开正文并就地编辑保存；开关关掉的那一层不再注入系统提示词，再次开启时立即重新读取文件。",
            ),
            react.createElement("h3", { className: "dm-group-title" }, "全局规则文件"),
            react.createElement(
              "div",
              { className: "dm-group" },
              item(
                "rules",
                "AGENTS.md",
                "~/.dsh/AGENTS.md · 全局指令（每个新会话开头注入）",
                null,
                "AGENTS.md 由 DSH 原生的 workspace instructions 读取：改完对新会话生效（当前会话不一定立刻重读）。",
              ),
            ),
            react.createElement("h3", { className: "dm-group-title" }, "全局层（跨项目）"),
            react.createElement(
              "div",
              { className: "dm-group" },
              item(
                "global",
                "全局记忆",
                "~/.dsh/memory.md · 用户偏好 / 环境事实 / 通用坑",
                {
                  checked: globalEnabled,
                  onToggle: function () { return setting.set("globalEnabled", !globalEnabled); },
                  label: "全局记忆开关",
                },
                "每次提示词组装都重读该文件：保存后下一条消息即生效，无需重启。保存前若内容有变化，旧版本自动留一份 memory.md.bak。",
              ),
            ),
            react.createElement("h3", { className: "dm-group-title" }, "项目层（按工作区）"),
            react.createElement("div", { className: "dm-group" }, projects),
            react.createElement("h3", { className: "dm-group-title" }, "注入方式"),
            react.createElement(
              "div",
              { className: "dm-limit" },
              react.createElement(
                "p",
                { className: "dm-limit-desc" },
                "地图模式（默认）：提示词里只放**片级地图** —— 片名 · 关键词 · 条数 · 体量 · 最新日期；条目标题与正文都不进提示词，模型先调 memory_search 取线索、按命中行号 read，无命中或要精确正则时才 grep 记忆目录。" +
                  "条目 ≤ 12 条的层（典型是项目层单文件）仍逐条内联，省掉一次检索。" +
                  "无地图（按需检索）：全局层地图**完全不进提示词**，只留一段固定指针；片级线索改由 memory_search 每次按 query 现算（返回里的「相关记忆片」top8）。" +
                  "提示词长度与记忆片数无关、也不因写记忆而作废 KV 缓存 —— 记忆越多越省（实测本机 188 片时地图约 3.9 万字符）。目录形态的项目层（人写 MEMORY.md）本档也收起：只留一行指针，摘要靠 memory_search 现算；单文件形态的项目层仍按地图 / 逐条内联。" +
                  "索引模式：地图 + 每片最新 N 条「标题 · 行号」，受「索引预算」约束 —— 预算装不下全量逐条时按片收缩为「每片最新 N 条」，不会整层变成空目录。" +
                  "全文注入：把分片正文整篇放进提示词；分片总量超过「正文上限」时自动回退索引模式（分片规模下通常都会回退）。",
              ),
              react.createElement(
                "div",
                { className: "dm-chips" },
                [["map", "地图模式（默认）"], ["mapless", "无地图（按需检索）"], ["index", "索引模式"], ["full", "全文注入"]].map(function (pair) {
                  return react.createElement(
                    "button",
                    {
                      key: pair[0],
                      type: "button",
                      className: injectModeValue === pair[0] ? "dm-chip dm-chip-on" : "dm-chip",
                      onClick: function () { return setting.set("injectMode", pair[0]); },
                    },
                    pair[1],
                  );
                }),
              ),
              injectModeValue === "index"
                ? react.createElement(
                    "div",
                    { className: "dm-chips" },
                    react.createElement("span", { className: "dm-limit-desc" }, "索引预算"),
                    [[6000, "6K"], [12000, "12K"], [18000, "18K"], [24000, "24K"], [0, "不限制"]].map(function (pair) {
                      return react.createElement(
                        "button",
                        {
                          key: String(pair[0]),
                          type: "button",
                          className: indexBudgetValue === pair[0] ? "dm-chip dm-chip-on" : "dm-chip",
                          onClick: function () { return setting.set("indexBudget", pair[0]); },
                        },
                        pair[1],
                      );
                    }),
                    react.createElement("input", {
                      type: "number",
                      className: "dm-num",
                      min: 0,
                      step: 1000,
                      value: String(indexBudgetValue),
                      title: "索引预算（字符，0 = 不限制 → 始终全量逐条）",
                      onChange: function (e) {
                        var n = Number(e.target.value);
                        if (Number.isFinite(n) && n >= 0) setting.set("indexBudget", Math.floor(n));
                      },
                    }),
                  )
                : react.createElement(
                    "div",
                    null,
                    injectModeValue === "map"
                      ? react.createElement(
                          "p",
                          { className: "dm-limit-desc" },
                          "地图模式不列条目：检索 = 先调 memory_search 取线索 → 按行号 read；无命中或要精确正则时才 grep 记忆目录。想让条目标题常驻并受「索引预算」约束，切到「索引模式」。目录形态的项目层（人写的 MEMORY.md）仍整篇注入，受下面的「字符预算」约束；切到「无地图」则只留一行指针（摘要靠 memory_search 现算）。",
                        )
                      : null,
                    react.createElement(
                    "div",
                    { className: "dm-chips" },
                    react.createElement("span", { className: "dm-limit-desc" }, "字符预算"),
                    [[24000, "24K"], [48000, "48K"], [96000, "96K"], [0, "不限制"]].map(function (pair) {
                      return react.createElement(
                        "button",
                        {
                          key: String(pair[0]),
                          type: "button",
                          className: maxCharsValue === pair[0] ? "dm-chip dm-chip-on" : "dm-chip",
                          onClick: function () { return setting.set("maxChars", pair[0]); },
                        },
                        pair[1],
                      );
                    }),
                    react.createElement("input", {
                      type: "number",
                      className: "dm-num",
                      min: 0,
                      step: 1000,
                      value: String(maxCharsValue),
                      title: "自定义上限（字符，0 = 不限制）",
                      onChange: function (e) {
                        var n = Number(e.target.value);
                        if (Number.isFinite(n) && n >= 0) setting.set("maxChars", Math.floor(n));
                      },
                    }),
                  ),
                  ),
            ),
            react.createElement("h3", { className: "dm-group-title" }, "写入 / 读取钩子"),
            react.createElement(
              "div",
              { className: "dm-limit" },
              react.createElement(
                "p",
                { className: "dm-limit-desc" },
                "写入钩子挂在 DSH 工具管线上：agent 用 write/edit/bash 改记忆文件时先经钩子判定——" +
                  "条目格式错、疑似凭据、覆盖历史、写错位置会被直接拒绝（原因回到模型面前），可疑改动转人工确认。" +
                  "读取钩子在注入层强制附加记忆纪律，并在读取记忆文件时附加提醒。",
              ),
              react.createElement(
                "div",
                { className: "dm-chips" },
                react.createElement("span", { className: "dm-limit-desc" }, "写入守卫"),
                [["rules", "规则引擎（默认）"], ["full", "规则 + 外部命令"], ["off", "关闭"]].map(function (pair) {
                  return react.createElement(
                    "button",
                    {
                      key: pair[0],
                      type: "button",
                      className: writeGuardValue === pair[0] ? "dm-chip dm-chip-on" : "dm-chip",
                      onClick: function () { return setting.set("writeGuard", pair[0]); },
                    },
                    pair[1],
                  );
                }),
              ),
              writeGuardValue !== "full"
                ? null
                : react.createElement(
                    "div",
                    { className: "dm-chips" },
                    react.createElement("span", { className: "dm-limit-desc" }, "外部判定命令（stdin 进 payload JSON；exit 2 = 拒绝，stdout JSON {decision,reason} 出决策，可接任意 LLM 脚本）"),
                    react.createElement("input", {
                      type: "text",
                      className: "dm-cmd",
                      value: writeHookCommandValue,
                      placeholder: "例如：node ~/bin/memory-judge.mjs",
                      onChange: function (e) { return setting.set("writeHookCommand", e.target.value); },
                    }),
                  ),
              react.createElement(
                "div",
                { className: "dm-hookrow" },
                react.createElement(
                  "div",
                  null,
                  react.createElement("div", { className: "dm-hookrow-label" }, "读取纪律块"),
                  react.createElement("div", { className: "dm-hookrow-sub" }, "注入层末尾强制附加「记忆纪律」：值不值得记、条目格式、按行号读取、钩子会拒绝什么"),
                ),
                react.createElement(Toggle, {
                  checked: disciplineValue,
                  label: "读取纪律块",
                  onToggle: function () { return setting.set("discipline", !disciplineValue); },
                }),
              ),
              react.createElement(
                "div",
                { className: "dm-hookrow" },
                react.createElement(
                  "div",
                  null,
                  react.createElement("div", { className: "dm-hookrow-label" }, "读取提醒"),
                  react.createElement("div", { className: "dm-hookrow-sub" }, "read 命中记忆文件时附加提醒：条目数/字符数、禁止凭索引臆测、过时就地修正"),
                ),
                react.createElement(Toggle, {
                  checked: readReminderValue,
                  label: "读取提醒",
                  onToggle: function () { return setting.set("readReminder", !readReminderValue); },
                }),
              ),
              react.createElement(
                "div",
                { className: "dm-hookrow" },
                react.createElement(
                  "div",
                  null,
                  react.createElement("div", { className: "dm-hookrow-label" }, "写入审计"),
                  react.createElement("div", { className: "dm-hookrow-sub" }, "每次记忆写入落盘后记一行 JSONL 到 ~/.dsh/memory/audit.log（谁、何时、增删几行、判定结果）"),
                ),
                react.createElement(Toggle, {
                  checked: auditValue,
                  label: "写入审计",
                  onToggle: function () { return setting.set("audit", !auditValue); },
                }),
              ),
              react.createElement(
                "div",
                { className: "dm-hookrow" },
                react.createElement(
                  "div",
                  null,
                  react.createElement("div", { className: "dm-hookrow-label" }, "回合记忆栏"),
                  react.createElement("div", { className: "dm-hookrow-sub" }, "在每条回复底部显示这一轮实际读取/写入了哪些记忆文件，点击直达原文"),
                ),
                react.createElement(Toggle, {
                  checked: turnTailValue,
                  label: "回合记忆栏",
                  onToggle: function () { return setting.set("turnTail", !turnTailValue); },
                }),
              ),
              react.createElement(
                "div",
                { className: "dm-chips" },
                react.createElement("span", { className: "dm-limit-desc" }, "注入过滤命令（可选；stdin 进注入文本、stdout 出过滤结果，失败回落原文）"),
                react.createElement("input", {
                  type: "text",
                  className: "dm-cmd",
                  value: injectHookCommandValue,
                  placeholder: "留空 = 不过滤",
                  onChange: function (e) { return setting.set("injectHookCommand", e.target.value); },
                }),
              ),
            ),
            react.createElement(
              "p",
              { className: "dm-note" },
              "开关状态存 ~/.dsh/settings.yaml 的 dsh-memory 节；项目列表由 host 扫描 ~/.dsh/memory/projects/ 自动维护；" +
                "正文读写由 host 的 /dsh-memory/content 与 /dsh-memory/write 提供（路径白名单，越不出记忆目录与规则文件）。",
            ),
          );
        }

        /** 回合记忆栏：本回合读/写了哪些记忆文件（数据来自 host 的 /dsh-memory/activity）。
            挂在 DSH 的 conversation.chat.turnTail 插槽；owner 传 {turn, seq, openFile}，
            slot inject 传 sessionId。turn 未关闭、无活动、或开关关闭时都不渲染。 */
        function TurnTailBar(props) {
          var snap = react.useSyncExternalStore(setting.store.subscribe, setting.store.getSnapshot, setting.store.getSnapshot);
          var openPair = react.useState(false);
          var open = openPair[0];
          var setOpen = openPair[1];
          var actPair = react.useState(undefined); // undefined = 拉取中，null = 无活动
          var activity = actPair[0];
          var setActivity = actPair[1];
          var turn = props.turn || null;
          var closed = !!turn && turn.status === "closed";
          var number = turn && typeof turn.turn === "number" ? turn.turn : null;

          react.useEffect(function () {
            setting.load(); // 预热开关（load 幂等：失败回落 unavailable，不影响渲染开关判断）
          }, []);

          react.useEffect(function () {
            if (!closed || number === null) {
              setActivity(null);
              return undefined;
            }
            var alive = true;
            setActivity(undefined);
            var sid = props.sessionId ? "&sessionId=" + encodeURIComponent(props.sessionId) : "";
            fetch(memoryApi("/activity?turn=" + number + sid), { headers: { accept: "application/json" } })
              .then(function (r) { return r.json(); })
              .then(function (d) {
                if (alive) setActivity(d && d.ok && d.activity ? d.activity : null);
              })
              .catch(function () {
                if (alive) setActivity(null);
              });
            return function () { alive = false; };
          }, [closed, number, props.sessionId, props.seq]);

          if (!setting.available() || snap.value.turnTail === false) return null;
          if (!closed || number === null || !activity) return null;
          var reads = Array.isArray(activity.reads) ? activity.reads : [];
          var writes = Array.isArray(activity.writes) ? activity.writes : [];
          if (reads.length === 0 && writes.length === 0) return null;

          var rowOf = function (item, kind) {
            return react.createElement(
              "li",
              { key: kind + ":" + item.tool + ":" + item.path + ":" + (item.offset ?? "") },
              react.createElement(
                "button",
                {
                  type: "button",
                  className: "dm-turntail-item",
                  title: item.path,
                  onClick: function (event) {
                    event.stopPropagation();
                    if (typeof props.openFile === "function") props.openFile(item.path);
                  },
                },
                react.createElement("span", { className: "dm-turntail-tag" }, kind),
                react.createElement("span", { className: "dm-turntail-file" }, item.label),
                item.offset !== undefined && react.createElement("span", { className: "dm-turntail-sub" }, "@L" + item.offset),
              ),
            );
          };

          return react.createElement(
            "div",
            { className: "dm-turntail" },
            react.createElement(
              "button",
              {
                type: "button",
                className: "dm-turntail-bar",
                "aria-expanded": open,
                onClick: function () { return setOpen(!open); },
              },
              react.createElement("span", { className: "dm-turntail-mark" }, "记忆"),
              react.createElement("span", null, "本回合记忆"),
              reads.length > 0 && react.createElement("span", { className: "dm-turntail-metric" }, "读取 " + reads.length),
              writes.length > 0 && react.createElement("span", { className: "dm-turntail-metric dm-turntail-metric-write" }, "写入 " + writes.length),
              react.createElement("span", { className: "dm-turntail-caret" + (open ? " dm-turntail-caret-open" : "") }, "▾"),
            ),
            open &&
              react.createElement(
                "ul",
                { className: "dm-turntail-list" },
                reads.map(function (item) { return rowOf(item, "读取"); }),
                writes.map(function (item) { return rowOf(item, "写入"); }),
              ),
          );
        }

        function apply(ctx) {
          ensureStyleSheet();
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              { name: "settings.section", id: "dsh-memory", order: 43, label: "记忆" },
              MemoryPane,
            ),
          );
          // 回合记忆栏：挂 DSH 的 turnTail 插槽（owner props: turn/seq/openFile；inject 补 sessionId）。
          ctx.slots.inject("conversation.chat.turnTail", () =>
            ctx.slots.register(
              {
                name: "conversation.chat.turnTail",
                id: "dsh-memory/turn-tail",
                inject: (sessionId) => ({ sessionId }),
              },
              TurnTailBar,
            ),
          );
          // 开关值由 host 的 /dsh-memory/settings 路由提供，面板挂载时拉一次（见 MemoryPane 的 effect）。
          setting.load().catch(() => {}); // 预热：回合记忆栏要用 turnTail 开关
        }

        exports.name = "dsh-memory";
        exports.inject = inject;
        exports.apply = apply;
        return module.exports;
      },
    });
  } catch (err) {
    console.warn("[AI Client Sandbox] dsh-memory runtime error:", err);
  }
})();
