/**
 * dsh-memory probe：验证 host 半（两层注入 + 开关 + 内容/写入路由）与 client 半（设置面板的
 * 查看→编辑→保存）。完全自包含 —— 在临时 HOME 里造记忆文件，不依赖任何真实项目数据。
 * 无需浏览器 / 网络 / API Key。
 */
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── 造一个隔离的 HOME（必须在 import 插件之前：插件的路径常量在模块加载时求值）──────
const HOME = mkdtempSync(join(tmpdir(), "dsh-memory-probe-"));
process.env.HOME = HOME;
// dsh-card-summon 的状态目录同样指进临时 HOME（卡片记忆/召唤判定测试用）。
const SUMMON_STATE = join(HOME, "card-summon-state");
process.env.DSH_CARD_SUMMON_STATE = SUMMON_STATE;

const SLUG = "--Users-probe-code-demo--";
const SINGLE_SLUG = "--Users-probe-code-single--";
const GLOBAL_TEXT = "# Global memory\n- [2026-01-01] probe global fact\n";
const INDEX_TEXT = "- [Demo topic](demo-topic.md) — probe project index entry\n";
const AGENTS_TEXT = "# global rules\n- probe rule\n";

mkdirSync(join(HOME, ".dsh/memory/projects", SLUG), { recursive: true });
writeFileSync(join(HOME, ".dsh/memory.md"), GLOBAL_TEXT, { mode: 0o644 });
writeFileSync(join(HOME, ".dsh/AGENTS.md"), AGENTS_TEXT);
writeFileSync(join(HOME, ".dsh/memory/projects", SLUG, "MEMORY.md"), INDEX_TEXT);
writeFileSync(join(HOME, ".dsh/memory/projects", SLUG, "demo-topic.md"), "# demo topic body\n");

const results = [];
const check = (ok, label) => results.push({ ok, label });

// ── 环境替身 ────────────────────────────────────────────────────────────────
const styleTags = [];
globalThis.document = {
  baseURI: "http://x/",
  head: { appendChild: (el) => styleTags.push(el) },
  createElement: () => ({ id: "", textContent: "", dataset: {} }),
  getElementById: () => null,
};

function makeReact() {
  const hooks = new Map();
  let cursor = 0;
  let mountedOnce = false; // useEffect(deps=[]) 的挂载语义：只在首次执行
  return {
    createElement: (type, props, ...children) => ({
      __el: true, type, props: props ?? {}, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false),
    }),
    Fragment: "Fragment",
    useState: (init) => {
      const k = cursor++;
      if (!hooks.has(k)) hooks.set(k, typeof init === "function" ? init() : init);
      return [hooks.get(k), (v) => hooks.set(k, typeof v === "function" ? v(hooks.get(k)) : v)];
    },
    useRef: (init) => ({ current: init }),
    // 面板挂载时拉一次 /dsh-memory/settings：真实 React 里 deps=[] 只在挂载跑，probe 同样只跑首次
    useEffect: (fn) => {
      if (mountedOnce) return;
      mountedOnce = true;
      try { fn(); } catch { /* noop */ }
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (sub, get) => { try { sub(() => {}); } catch { /* noop */ } return get(); },
    // 测试专用：每次「渲染」前把 hook 游标归零（真实 React 每渲染一次就重置顺序）
    __reset: () => { cursor = 0; },
  };
}

function resolve(el, depth = 0) {
  if (!el || typeof el !== "object" || !el.__el || depth > 14) return el;
  const out = typeof el.type === "function" ? resolve(el.type(el.props), depth + 1) : el;
  if (Array.isArray(out.children)) out.children = out.children.map((c) => resolve(c, depth + 1)).filter(Boolean);
  return out;
}

function collect(node, pred, acc = []) {
  if (!node || typeof node !== "object") return acc;
  if (pred(node)) acc.push(node);
  for (const c of node.children ?? []) collect(c, pred, acc);
  return acc;
}

const textOf = (el) => (el?.children ?? []).filter((c) => typeof c === "string").join("");
const hasClass = (name) => (n) => String(n.props?.className ?? "").split(" ").includes(name);
const tick = () => new Promise((r) => setTimeout(r, 0));

// ══ host 半 ═════════════════════════════════════════════════════════════════
const host = await import("../index.js");
const sections = [];
const routes = [];
const mountedHooks = {};
const store = new Proxy(
  {
    globalEnabled: true,
    projectEnabled: {},
    injectMode: "index",
    maxChars: 24000,
    indexBudget: 12000,
    writeGuard: "rules",
    writeHookCommand: "",
    hookTimeoutMs: 10000,
    readReminder: true,
    discipline: true,
    injectHookCommand: "",
    audit: true,
  },
  {
    // 开关注落在 ~/.dsh/memory/settings.json；host 每次现读 → 复制真实语义
    set(target, key, value) {
      target[key] = value;
      writeFileSync(join(HOME, ".dsh/memory/settings.json"), `${JSON.stringify(target)}\n`);
      return true;
    },
  },
);
writeFileSync(join(HOME, ".dsh/memory/settings.json"), `${JSON.stringify(store)}\n`);
const registeredTools = [];
const fakeAgent = { session: { snapshotEvents: () => [] } };
const fakeAgents = {
  get: (id) => (id === "sess-probe-agent" ? fakeAgent : undefined),
  list: () => [fakeAgent],
  roots: () => [fakeAgent],
};
host.apply({
  effect: (fn) => fn(),
  on: (event, handler) => { mountedHooks[event] = handler; return () => {}; },
  systemPrompt: { section: (s) => { sections.push(s); return () => {}; } },
  inject: (deps, cb) => {
    // 服务挂【回调参数】上 —— 复制真实宿主语义（ctx.inject(["webServer"], (wctx) => …)）
    if (deps.includes("webServer")) cb({ webServer: { register: (r) => { routes.push(r); return () => {}; } } });
    if (deps.includes("tools")) cb({ tools: { register: (d) => { registeredTools.push(d); return () => {}; } } });
    if (deps.includes("agents")) cb({ agents: fakeAgents, effect: (fn) => fn(), on: () => () => {} });
  },
});

const compose = sections[0].text;
const at = (cwd) => compose({ agent: { session: { header: { cwd } } } });
const CWD = "/Users/probe/code/demo";

check(sections[0].name === "dsh-memory:long-term", `host: 段名 dsh-memory:long-term (order ${sections[0].order})`);
check(typeof sections[0].text === "function", "host: text 是函数 → 每次组装重读（写完即生效）");
check(at(CWD).includes("Global memory"), "host: 全局层注入");
check(at(CWD).includes("probe project index entry"), "host: 项目层索引注入");
check(at(CWD).includes("索引模式") && at(CWD).includes("read path="), "host: 注入索引并给出读取指引（渐进式）");
check(at(CWD).includes(SLUG), `host: 由 cwd 推出的 slug 正确 (${SLUG})`);
check(host.knownProjects().includes(SLUG), "host: knownProjects 扫盘（面板列项目用）");
check(compose({}).includes("Global memory") && !compose({}).includes("probe project index entry"), "host: 无 agent 时只注入全局层");

store.globalEnabled = false;
check(!at(CWD).includes("Global memory"), "host: 关闭全局层后不注入");
store.globalEnabled = true;
store.projectEnabled = { [SLUG]: false };
check(!at(CWD).includes("probe project index entry") && at(CWD).includes("Global memory"), "host: 关闭该项目后该项目不注入、全局层不受影响");
store.projectEnabled = {};
check(at(CWD).includes("probe project index entry"), "host: 重新开启后立即重新读取");

writeFileSync(join(HOME, ".dsh/memory/projects", SLUG, "MEMORY.md"), "- Homebrew template uses {{staged_path}} as a cask placeholder\n");
const neutralized = at(CWD);
check(!neutralized.includes("{{staged_path}}"), "host: 注入前拆开 {{，避免 dsh-system-prompt 当未知变量抛错");
check(neutralized.includes("{ {staged_path}}"), "host: 拆开后仍能读出 staged_path 占位");
writeFileSync(join(HOME, ".dsh/memory/projects", SLUG, "MEMORY.md"), INDEX_TEXT);

// ── 渐进式注入：索引模式（片名 / 行号 / 分片优先 / full 回退 / 溢出索引）──────
check(at(CWD).includes("索引模式") && at(CWD).includes("read path="), "index: 注入的是索引并给出读取指引");
check(at(CWD).includes("- [L2] probe global fact"), "index: 条目带全文行号（read offset 可直接定位）");
check(at(CWD).includes("Global memory (1 条"), "index: 单文件模式的片名取文件 H1");

const TOPICS = join(HOME, ".dsh/memory/topics");
mkdirSync(TOPICS, { recursive: true });
writeFileSync(join(TOPICS, "probe-shard.md"), "# 探针分片\n\n- [2026-02-02] shard entry alpha\n");
const sharded = at(CWD);
check(sharded.includes("## 探针分片 (1 条"), "index: 分片片名取该文件 H1");
check(sharded.includes("probe-shard.md"), "index: 片路径写进索引");
check(sharded.includes("shard entry alpha"), "index: 片内条目以标题行出现");
check(!sharded.includes("probe global fact"), "index: 分片目录存在时不再回落读单文件 memory.md");

store.injectMode = "full";
check(
  at(CWD).includes("探针分片") && !at(CWD).includes("probe global fact"),
  "full: injectMode=full 时注入分片正文（不再读已废弃的 memory.md 导航索引）",
);
store.injectMode = "index";

// ── 索引预算：按片配额收缩，绝不整层退化为零标题（2026-09-28 修）──────────────
const probeShard = (name, n) => {
  const rows = [`<!-- ${name} · 探针关键词甲、探针关键词乙 -->`, "", `# ${name}`, ""];
  for (let i = 1; i <= n; i += 1) {
    const d = new Date(Date.UTC(2026, 0, i)).toISOString().slice(0, 10);
    rows.push(`- [${d}] **${name} 条目 ${String(i).padStart(2, "0")}**（探针占位细节）`);
  }
  return `${rows.join("\n")}\n`;
};
writeFileSync(join(TOPICS, "probe-shard-2.md"), probeShard("探针分片二", 40));
writeFileSync(join(TOPICS, "probe-shard-3.md"), probeShard("探针分片三", 40));
store.injectMode = "full";
check(
  at(CWD).includes("全文注入。") && at(CWD).includes("<!-- 本层：3 片"),
  "full: 多片且总量在预算内 → 逐片整篇注入（片数统计挪到段尾）",
);
store.maxChars = 1200;
check(at(CWD).includes("自动回退索引模式"), "full: 分片总量超上限 → 自动回退索引并说明原因");
store.maxChars = 24000;
store.injectMode = "index";
store.indexBudget = 1200;
const tight = at(CWD);
check(
  !/索引模式：\d+ 片/.test(tight) && tight.includes("<!-- 本层：3 片"),
  "index: 头行不放动态统计（片数/条数/字符数挪到段尾）—— 否则写一条记忆就让 KV cache 前缀全失效",
);
check(tight.includes("关键词：探针关键词甲"), "budget: 片级关键词（首行注释 · 之后那段）进入索引");
check(tight.includes("· 最新 2026-02-09"), "budget: 片级最新条目日期进入索引（新近度可见）");
check(!tight.includes("未逐条列出"), "budget: 超预算时不再整层退化成「零标题」目录");
check(
  /上面只列最新 \d+ 条；更早的 \d+ 条在同文件第 \d+–\d+ 行/.test(tight),
  "budget: 超预算按「每片最新 N 条」配额收缩并给出行号区间",
);
store.indexBudget = 0;
check(
  at(CWD).includes("探针分片二 条目 01") && at(CWD).includes("探针分片二 条目 40"),
  "budget: 0 = 不限制 → 全量逐条",
);
store.indexBudget = 12000;
rmSync(join(TOPICS, "probe-shard-2.md"));
rmSync(join(TOPICS, "probe-shard-3.md"));

// ── 地图模式（默认档）：只给片级地图 + grep 检索指引，条目标题不常驻（2026-09-29）────
check(host.normalizeSettings({}).injectMode === "map", "map: injectMode 默认 = map（地图模式）");
check(host.normalizeSettings({ injectMode: "bogus" }).injectMode === "map", "map: 未知档位回落 map");
check(host.normalizeSettings({ injectMode: "index" }).injectMode === "index", "map: 显式 index 不被改写");
check(
  host.disciplineBlock("map").includes("grep") && host.disciplineBlock("map").includes("子代理"),
  "map: 纪律块给出「grep 取线索」+「子代理检索」两级",
);
check(
  host.disciplineBlock("map").includes("subagent_memory") && host.disciplineBlock("map").includes("退回"),
  "map: 检索子代理优先 subagent_memory，且写明无该工具时退回 subagent",
);
check(!/grep pattern=/.test(host.disciplineBlock("index")), "map: 索引档纪律块不教 grep（标题已在提示词里）");
check(host.disciplineBlock("full").includes("正文已在提示词里"), "map: full 档纪律块说明正文已注入");

writeFileSync(join(TOPICS, "probe-map-shard.md"), probeShard("探针地图分片", 20));
store.injectMode = "map";
const mapped = at(CWD);
check(mapped.includes("地图模式"), "map: 头注释标明地图模式");
check(
  !/地图模式：\d+ 片/.test(mapped) && mapped.includes("<!-- 本层："),
  "map: 头行只留档位、片数/条数/字符数挪到段尾（防「写一条记忆就毁掉 KV cache 前缀」）",
);
check(mapped.includes("<!-- 本层：索引"), "project: 目录形态的统计（索引 N 条 / 正文 M 篇）同样在段尾");
check(mapped.includes("grep pattern="), "map: 给出 grep 检索指引（命中行自带行号）");
check(mapped.includes("## 探针地图分片 (20 条"), "map: 片级统计（片名 · 条数）仍在");
check(mapped.includes("关键词：探针关键词甲"), "map: 片级关键词仍在（路由靠它）");
check(!mapped.includes("探针地图分片 条目 01"), "map: 条目标题不进提示词");
check(!/- \[L\d+\]/.test(mapped), "map: 不再提供条目行号表");
check(mapped.includes('read path="'), "map: 命中后按行 read 的形状写在头注释里");
check(
  mapped.includes("probe project index entry"),
  "map: 目录形态的项目层仍整篇注入人写索引（刻意不受档位影响，靠 clamp 限长）",
);
rmSync(join(TOPICS, "probe-map-shard.md"));
check(at(CWD).includes("- [L3] shard entry alpha"), "map: 层内条目 ≤ 12 时仍逐条内联（只有大层收成地图）");
check(
  at(CWD).includes("地图模式 · 本层条目少，已逐条内联"),
  "map: 小层内联时头注释仍标「地图模式」，同一份注入里不混两套档位名",
);
check(!at(CWD).includes("索引模式"), "map: 地图模式下不会混入「索引模式」措辞（子代理曾因此以为有两套检索方式）");

// ── v0.9.4 mapless：全局地图不常驻，片级线索改由 memory_search 现算「桥」──────────
check(host.normalizeInjectMode("mapless") === "mapless", "mapless: 新档被识别（不被原三元链吞成 map）");
check(host.normalizeInjectMode("bogus") === "map", "mapless: 非法档位回落 map");
check(host.normalizeInjectMode(undefined) === "map", "mapless: 缺省 = map（默认档不变）");
check(host.normalizeSettings({}).injectMode === "map", "mapless: 默认档仍是 map（本次只加档，不改默认）");
check(host.normalizeSettings({ injectMode: "mapless" }).injectMode === "mapless", "mapless: 设置层认这个档");
// 档位白名单过去是同一条三元链抄三处（host 1 + client 2），加新档改漏一处就静默漂移。
// 现在 host 收进 normalizeInjectMode()、client 收进 INJECT_MODES，这条断言钉住两份表**必须一致**。
const clientSrc = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const modesMatch = clientSrc.match(/var INJECT_MODES = \[([^\]]*)\]/);
check(!!modesMatch, "档位表: client.js 存在 INJECT_MODES 白名单（不许再退回散落的三元链）");
const clientModes = modesMatch ? modesMatch[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean) : [];
check(
  clientModes.every((x) => host.normalizeInjectMode(x) === x),
  `档位表: host 认 client 列出的每一个档位（client = ${clientModes.join("/")}）`,
);
check(
  ["map", "mapless", "index", "full"].every((x) => clientModes.includes(x)),
  `档位表: 四档在 client 齐全（实际 ${clientModes.join("/")}）—— 新增档位必须同时出现在这里`,
);
check(!/injectMode === "index" \? "index" : "map"/.test(clientSrc), "档位表: client 两处调用点都改走 normInjectMode()");

store.injectMode = "mapless";
const less = at(CWD);
check(less.includes("全局记忆") && less.includes("memory_search"), "mapless: 注入指针块（告诉模型有记忆、怎么搜）");
check(!less.includes("## 探针分片"), "mapless: 全局层片级地图不注入（不列片名行）");
check(!less.includes("记忆**没有**常驻索引"), "mapless: 指针块不用全称否定（单文件项目层可能自带地图，全称必与它打脸）");
check(!/- \[L\d+\]/.test(less), "mapless: 没有常驻条目行号表");
check(less.includes("~/.dsh/memory/topics"), "mapless: 给出全局层根目录（否则模型写记忆时无路可循）");
// v0.9.5：目录形态的项目层（人写 MEMORY.md 整篇注入）在本档也收起 —— 实测 WallHaven
// 114 条 / 37k 字符，clamp 后仍 24k + 4k 溢出索引，比全局层地图还贵。
check(!less.includes("probe project index entry"), "mapless: 目录形态项目层的 MEMORY.md 摘要不常驻（v0.9.5 起与全局层同档）");
check(
  less.includes("项目记忆") && less.includes(join(HOME, ".dsh/memory/projects", SLUG, "MEMORY.md")),
  "mapless: 目录形态项目层只留一行指针（给出 MEMORY.md 路径，否则模型不知道索引在哪）",
);
check(
  less.includes("MEMORY.md 补一行"),
  "mapless: 指针里保留项目层写入格式提示（否则写记忆时无路可循）",
);
// 收起注入 ≠ 丢掉可检索性：目录形态的 MEMORY.md 与各片正文仍在 layerFiles 池里。
const projHit = host.searchMemory("probe project index", { cwd: CWD, limit: 8 });
check(
  projHit.results.some((r) => String(r.path).includes(SLUG)),
  "mapless: 目录形态项目层仍在检索池内（摘要不常驻的代价只有一次 round-trip）",
);
check(
  less.length < 2600,
  `mapless: 注入长度与全局记忆规模无关 = 本档存在理由（实际 ${less.length} 字符，含纪律块；对照 map 档随片数线性膨胀）`,
);
check(
  less.includes("开工先查"),
  "mapless: 纪律块必须仍在（compose 尾部 `if (body && discipline)` 会因 body 空而静默吞掉它 → 记忆系统失效）",
);
// 断言查的是**指令句式**（"先扫上面的X"），不是字面 —— 否则一句合法的否定式
// （「本档没有常驻目录」）会把自己撞红。2026-10-27 第一版就踩了这个。
check(!less.includes("先扫上面"), "mapless: 纪律块不把模型支去翻「上面的索引」（本档没有）");
// 真实矛盾复现（2026-10-27 核验时抓到）：项目层若是**单文件且 >12 条**，它走 renderMap
// 会打出「地图模式」，而全局指针块当时写的是全称否定「记忆没有常驻索引」——
// 同一份注入里两句直接打脸，模型会以为有两套检索方式（同 2026-09-29 那个坑）。
// 夹具的 SLUG 是目录形态（走 renderProjectDir，不产「地图模式」字样），所以躲过了这条 ——
// 必须单独造一个大层来打。
const BIG_CWD = "/Users/probe/code/big";
const BIG_SLUG = "--Users-probe-code-big--";
mkdirSync(join(HOME, ".dsh/memory/projects"), { recursive: true });
writeFileSync(join(HOME, ".dsh/memory/projects", `${BIG_SLUG}.md`), probeShard("探针大层项目片", 20));
const lessBig = at(BIG_CWD);
check(lessBig.includes("地图模式"), "mapless: 单文件大项目层（>12 条）仍自带「地图模式」段（本档只收起目录形态的大索引）");
check(
  lessBig.includes("全局记忆") && !/记忆\*\*没有\*\*常驻索引|本档没有任何常驻目录/.test(lessBig),
  "mapless: 指针块与纪律块的否定必须限定到全局层与目录形态项目层，不能全称 —— 否则与同份注入里单文件项目层的「地图模式」矛盾",
);
rmSync(join(HOME, ".dsh/memory/projects", `${BIG_SLUG}.md`));

store.globalEnabled = false;
check(!at(CWD).includes("往 ~/.dsh/memory/topics/ 的某一片追加"), "mapless: 全局层关闭时不给 topics 写入提示");
store.globalEnabled = true;

// 桥：条目级搜不到、片级线索能到 —— 这是 mapless 敢去掉常驻地图的唯一依据
writeFileSync(
  join(TOPICS, "v094-bridge-only.md"),
  "<!-- 远程调试桥 · 关键词：外网回连、内网穿透 -->\n\n# 远程调试桥\n- [2026-06-01] remote tunnel bridge fact\n",
);
const bOnly = host.searchMemory("外网回连", { limit: 8, mode: "legacy" });
check(bOnly.results.length === 0, `mapless legacy: 夹具正文不含查询词 → 条目级零命中（实际 ${bOnly.results.length} 条）`);
check(
  bOnly.bridge.some((b) => b.path.endsWith("v094-bridge-only.md")),
  "mapless: 桥按「片名+关键词」捞回该片（条目漏、桥到 = 本机实测 11/12 vs 7/12 的机制）",
);
check(
  bOnly.bridge.every((b) => b.score > 0),
  `mapless: 桥只收至少沾到一个 query 词的片（实际分数 ${bOnly.bridge.map((b) => b.score).join(",")}）`,
);
check(bOnly.bridge.every((b) => b.keywords.length <= 57), "mapless: 桥关键词按 BRIDGE_KEYWORDS_MAX 截断");
// 治理信号不能随地图一起消失：mapless 档下 ⚠️超建议 只存在于桥里
const bigRows = Array.from({ length: 900 }, (_, i) => `- [2026-07-07] 超限探针条目 ${i} 桥接关键词外网回连`).join("\n");
writeFileSync(join(TOPICS, "v094-bridge-over.md"), `<!-- 超限桥片 · 关键词：外网回连 -->\n\n# 超限桥片\n${bigRows}\n`);
const bOver = host.searchMemory("外网回连", { limit: 8 });
const overB = bOver.bridge.find((b) => b.path.endsWith("v094-bridge-over.md"));
check(overB && overB.over === true && overB.size > 12000, `mapless: 桥带体量/超限标记（实际 size=${overB && overB.size}）`);
check(
  host.formatSearchResults(bOver).includes("超建议"),
  "mapless: 渲染里保留「⚠️超建议」治理提示（地图不注入后这是唯一出口）",
);
rmSync(join(TOPICS, "v094-bridge-over.md"));
// 键集必须与主返回一致：formatSearchResults 会读 bridge，少一个键就是 undefined 分支
const bStop = host.searchMemory("的 是 了 在 和", { limit: 5 });
check(Array.isArray(bStop.bridge) && bStop.bridge.length === 0, "mapless: 全虚词早退分支也带 bridge 键（返回对象键集一致）");
check(host.formatSearchResults(bStop).includes("无命中"), "mapless: 桥为空时退回原「无命中」文案，不渲染空段落");
const bFewText = host.formatSearchResults(bOnly);
check(
  bFewText.includes("相关记忆片") && bFewText.includes("v094-bridge-only.md"),
  "mapless: 条目零命中那一轮仍渲染桥（那正是唯一能给线索的时候）",
);
check(/只沾到 \d+ 片/.test(bFewText), "mapless: 桥不满 top8 时明示「换词再搜」，不让模型误读成记忆全集");
rmSync(join(TOPICS, "v094-bridge-only.md"));
store.injectMode = "map";
check(host.searchMemory("探针分片", { limit: 5 }).bridge.length > 0, "mapless: map 档同样返回桥（两档共用一条检索路径，不分叉）");
store.injectMode = "index";

// clamp 只作用于「单文件回落」形态：先移走分片，让它回落到 memory.md
rmSync(join(TOPICS, "probe-shard.md"));
store.maxChars = 20;
store.injectMode = "full";
const clamped = at(CWD);
check(clamped.includes("未全量注入") && /read path="[^"]+"/.test(clamped), "clamp: 单文件超预算时给带行号的溢出索引而非静默截断");
store.maxChars = 24000;
store.injectMode = "index";
check(!at(CWD).includes("探针分片"), "index: 分片删掉后回落单文件（两种形态都工作）");

// ── 项目层（目录形式）：注入人写索引，只额外列**未被登记**的正文 ──────────────
const projDir = join(HOME, ".dsh/memory/projects", SLUG);
check(at(CWD).includes("probe project index entry"), "project: 目录形式注入 MEMORY.md 的索引正文（含摘要）");
check(at(CWD).includes("索引 (MEMORY.md)"), "project: 明确标注这是人写索引");
check(!at(CWD).includes("demo-topic.md ("), "project: 已登记的主题文件不重复列进清单");
check(!at(CWD).includes("（0 条"), "project: 不会把正文按条目索引（旧实现退化成路径清单）");

writeFileSync(join(projDir, "orphan-topic.md"), "# orphan\n\n没被索引登记\n");
check(at(CWD).includes("未被索引登记的正文"), "project: 未登记的正文有独立分组");
check(/\n- orphan-topic\.md \(/.test(at(CWD)), "project: 孤儿正文连同体量一起列出");

writeFileSync(join(projDir, "MEMORY.md"), `${INDEX_TEXT}- [Orphan](orphan-topic.md) — 补登记\n`);
check(!at(CWD).includes("未被索引登记的正文"), "project: 补登记进 MEMORY.md 后不再算孤儿");
rmSync(join(projDir, "orphan-topic.md"));
writeFileSync(join(projDir, "MEMORY.md"), INDEX_TEXT);

// ── 路由脚手架 ──────────────────────────────────────────────────────────────
check(routes.length === 1 && routes[0].path === "/dsh-memory", "host: 注册内容/写入路由 /dsh-memory");
// 用 dsh-host-webserver 的真实 match() 语义校验：pathname === prefix || startsWith(prefix + "/")
// （这条断言就是为了防住"注册路径多带一个尾斜杠导致永远匹配不上"那类 bug）
const routePath = routes[0].path;
const wouldMatch = (pathname) => pathname === routePath || pathname.startsWith(`${routePath}/`);
check(wouldMatch("/dsh-memory/content"), "route: 能被 /dsh-memory/content 命中（DSH match 语义）");
check(!wouldMatch("/dsh-memory-extra/content"), "route: 不会误命中 /dsh-memory-extra");

function makeReq({ url = "/", method = "GET", headers = {}, body = "" } = {}) {
  const listeners = { data: [], end: [], error: [] };
  const req = {
    url, method, headers,
    on(event, fn) { (listeners[event] ??= []).push(fn); return req; },
    destroy() {},
  };
  queueMicrotask(() => {
    if (body !== "") for (const fn of listeners.data) fn(Buffer.from(body));
    for (const fn of listeners.end) fn();
  });
  return req;
}

async function callRoute(url, options = {}) {
  const res = {
    code: 0, headers: null, body: "",
    writeHead(code, headers) { res.code = code; res.headers = headers ?? null; },
    end(text) { res.body = text ?? ""; },
  };
  await routes[0].handler(makeReq({ url, ...options }), res);
  let json = null;
  try { json = JSON.parse(res.body); } catch { json = null; }
  return { code: res.code, headers: res.headers, body: res.body, json };
}

const readTarget = async (target, file) => {
  const query = `/dsh-memory/content?target=${encodeURIComponent(target)}` + (file ? `&file=${encodeURIComponent(file)}` : "");
  return callRoute(query);
};
const writeTarget = (target, file, text, headers = { "x-dsh-memory": "1" }) =>
  callRoute("/dsh-memory/write", {
    method: "POST",
    headers,
    body: JSON.stringify({ target, file, text }),
  });

// ── 读路由 ──────────────────────────────────────────────────────────────────
const g = await readTarget("global");
check(g.code === 200 && g.json?.ok === true && g.json.files[0].name === "memory.md" && g.json.files[0].text.includes("probe global fact"), "route: 全局正文可读（JSON）");
check(g.json?.files[0].injected === true && g.json.files[0].exists === true, "route: 全局层标记 injected/exists");

const textForm = await callRoute("/dsh-memory/content?target=global&format=text");
check(textForm.code === 200 && textForm.body.includes("probe global fact"), "route: format=text 仍可拿到纯文本");

const p = await readTarget(SLUG);
check(p.code === 200 && p.json.files.some((f) => f.name === "MEMORY.md" && f.text.includes("probe project index entry")), "route: 项目 MEMORY.md 可读");
check(p.json.files.some((f) => f.name === "demo-topic.md" && f.injected === false), "route: 项目主题文件一并列出（injected=false）");
check(p.json.files[0].name === "MEMORY.md", "route: MEMORY.md 排在第一（编辑入口）");

const rules = await readTarget("rules");
check(rules.code === 200 && rules.json.files.length === 1, "route: 规则层只列 AGENTS.md 一个文件");
check(rules.json.files[0].name === "AGENTS.md" && rules.json.files[0].text.includes("probe rule"), "route: AGENTS.md 可读且是唯一入口");

writeFileSync(join(HOME, ".dsh/memory/projects", `${SINGLE_SLUG}.md`), "- single-file form\n");
const single = await readTarget(SINGLE_SLUG);
check(single.code === 200 && single.json.files[0].text.includes("single-file form"), "route: 单文件形式的项目记忆也可读");

// ── 路径白名单 ──────────────────────────────────────────────────────────────
check((await readTarget("../../etc/passwd")).code === 400, "guard: 路径穿越被拒（400）");
check((await readTarget("--a/../../b--")).code === 400, "guard: 含斜杠的 slug 被拒（400）");
check((await readTarget("rules", "../settings.yaml")).code === 400, "guard: 规则层的非法文件名被拒（400）");
check((await readTarget("rules", "system-role.md")).code === 400, "guard: 规则层不再接受 system-role.md（400）");
check((await readTarget(SLUG, "nope.md")).code === 400, "guard: 层内不存在的文件被拒（400）");
check((await readTarget(SLUG, "../MEMORY.md")).code === 400, "guard: 带分隔符的文件名被拒（400）");
check((await callRoute("/dsh-memory/other")).code === 404, "guard: 未知路径 404");
check((await callRoute("/dsh-memory/write")).code === 405, "guard: GET /dsh-memory/write → 405");

// ── 写路由 ──────────────────────────────────────────────────────────────────
const w1 = await writeTarget("global", "memory.md", "# Global memory\n- [2026-01-01] edited from panel\n");
check(w1.code === 200 && w1.json.ok === true && w1.json.changed === true, "write: 全局记忆写成功（200 changed）");
check(readFileSync(join(HOME, ".dsh/memory.md"), "utf8").includes("edited from panel"), "write: 内容真的落盘");
check(existsSync(join(HOME, ".dsh/memory.md.bak")) && readFileSync(join(HOME, ".dsh/memory.md.bak"), "utf8").includes("probe global fact"), "write: 旧版本自动留 .bak 回滚点");
check((statSync(join(HOME, ".dsh/memory.md")).mode & 0o777) === 0o644, "write: 权限沿用原文件（0644，不被改成 0600）");
check(!readdirSync(join(HOME, ".dsh")).some((n) => n.includes(".tmp-")), "write: 不留临时文件（原子写）");

const w2 = await writeTarget("global", "memory.md", "# Global memory\n- [2026-01-01] edited from panel\n");
check(w2.code === 200 && w2.json.changed === false, "write: 内容未变时不重复写（changed=false）");

const w3 = await writeTarget(SLUG, "demo-topic.md", "# demo topic body\n- panel edit\n");
check(w3.code === 200 && readFileSync(join(HOME, ".dsh/memory/projects", SLUG, "demo-topic.md"), "utf8").includes("panel edit"), "write: 项目主题文件可写");
const w4 = await writeTarget(SLUG, "NEW.md", "x");
check(w4.code === 400, "write: 项目层不允许凭空新建任意文件（400）");

const FRESH_SLUG = "--Users-probe-code-fresh--";
mkdirSync(join(HOME, ".dsh/memory/projects", FRESH_SLUG), { recursive: true });
const w5 = await writeTarget(FRESH_SLUG, "MEMORY.md", "# fresh index\n");
check(w5.code === 200 && (statSync(join(HOME, ".dsh/memory/projects", FRESH_SLUG, "MEMORY.md")).mode & 0o777) === 0o600, "write: 首次为项目建 MEMORY.md 用 0600");
const w6 = await writeTarget("rules", "AGENTS.md", "# global rules\n- probe rule\n- panel edit\n");
check(w6.code === 200 && readFileSync(join(HOME, ".dsh/AGENTS.md"), "utf8").includes("panel edit"), "write: AGENTS.md 可写");

const w7 = await writeTarget("rules", "settings.yaml", "hacked: true\n");
check(w7.code === 400 && !existsSync(join(HOME, ".dsh/settings.yaml")), "write: 白名单外的文件写不进去（400 且未落盘）");

// ── 设置路由（面板唯一的开关通道）──────────────────────────────────────────
const settingsRead = await callRoute("/dsh-memory/settings");
check(settingsRead.code === 200 && settingsRead.json?.ok === true, "settings: GET 返回 ok");
check(settingsRead.json?.value?.injectMode === "index" && settingsRead.json?.value?.writeGuard === "rules", "settings: GET 返回归一化后的开关");
check(Array.isArray(settingsRead.json?.projects) && settingsRead.json.projects.includes(SLUG), "settings: GET 带上已知项目（扫盘）");

const settingsNoHeader = await callRoute("/dsh-memory/settings", {
  method: "POST",
  body: JSON.stringify({ patch: { audit: false } }),
});
check(settingsNoHeader.code === 403, "settings: 缺 x-dsh-memory 头 → 403（跨站简单请求带不上此头）");

const settingsBadPatch = await callRoute("/dsh-memory/settings", {
  method: "POST",
  headers: { "x-dsh-memory": "1" },
  body: JSON.stringify({ patch: 5 }),
});
check(settingsBadPatch.code === 400, "settings: patch 非对象 → 400");

const settingsWrite = await callRoute("/dsh-memory/settings", {
  method: "POST",
  headers: { "x-dsh-memory": "1" },
  body: JSON.stringify({ patch: { audit: false, maxChars: 1234 } }),
});
check(settingsWrite.json?.value?.audit === false && settingsWrite.json?.value?.maxChars === 1234, "settings: POST 写开关并回新值");
check(host.readSettings().audit === false && host.readSettings().maxChars === 1234, "settings: 写完 host 立刻读到（不做缓存）");
check(at(CWD).includes("记忆纪律"), "settings: 改开关后注入组装不受影响");
store.audit = true;
store.maxChars = 24000;
const w8 = await writeTarget("global", "memory.md", "x", {});
check(w8.code === 403, "write: 缺 x-dsh-memory 头 → 403（挡掉跨站简单请求）");
const w9 = await callRoute("/dsh-memory/write", { method: "POST", headers: { "x-dsh-memory": "1" }, body: "{not json" });
check(w9.code === 400, "write: 坏 JSON → 400");
const w10 = await writeTarget("global", "memory.md", 12345);
check(w10.code === 400, "write: text 非字符串 → 400");

check(at(CWD).includes("edited from panel"), "host: 面板写入后注入内容随之改变（实时重读）");

// ══ client 半 ═══════════════════════════════════════════════════════════════
let clientExports = null;
const regs = [];
const calls = [];
const LAYERS = {
  rules: [
    { name: "AGENTS.md", path: join(HOME, ".dsh/AGENTS.md"), injected: true, exists: true, text: AGENTS_TEXT },
  ],
  global: [{ name: "memory.md", path: join(HOME, ".dsh/memory.md"), injected: true, exists: true, text: GLOBAL_TEXT }],
  [SLUG]: [
    { name: "MEMORY.md", path: join(HOME, ".dsh/memory/projects", SLUG, "MEMORY.md"), injected: true, exists: true, text: INDEX_TEXT },
    { name: "demo-topic.md", path: join(HOME, ".dsh/memory/projects", SLUG, "demo-topic.md"), injected: false, exists: true, text: "# demo topic body\n" },
  ],
};
globalThis.fetch = (url, init) => {
  calls.push({ url: String(url), init });
  const target = new URL("http://x" + String(url)).searchParams.get("target");
  if (String(url).startsWith("/dsh-memory/content")) {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, target, files: LAYERS[target] ?? [] }),
    });
  }
  if (String(url).startsWith("/dsh-memory/write")) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, changed: true }) });
  }
  if (String(url).startsWith("/dsh-memory/settings")) {
    if (init?.method === "POST") Object.assign(store, JSON.parse(init.body).patch);
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, value: { ...store }, projects: [SLUG] }),
    });
  }
  return Promise.reject(new Error("unexpected fetch " + url));
};

const reactMock = makeReact();
globalThis.window = {
  __ModuleLoader__: {
    load: ({ factory }) => {
      clientExports = factory((spec) => {
        if (spec === "react") return reactMock;
        throw new Error("unexpected require " + spec);
      });
      clientExports.apply({
        slots: { inject: (_s, fn) => fn(), register: (o, C) => regs.push({ o, C }) },
        effect: (fn) => fn(),
      });
    },
  },
};
new Function(readFileSync(new URL("../client.js", import.meta.url), "utf8"))();

const render = () => { reactMock.__reset(); return resolve(regs[0].C({})); };
const buttons = (pane, label) => collect(pane, (n) => n.type === "button" && textOf(n) === label);

check(regs.length === 2 && regs[0].o.name === "settings.section" && regs[1].o.name === "conversation.chat.turnTail", "client: 注册 settings.section + turnTail 两个插槽");
check(regs[1].o.id === "dsh-memory/turn-tail" && typeof regs[1].o.inject === "function", "client: turnTail 插槽带 id 与 inject(sessionId)");
check(regs[0]?.o.label === "记忆", "client: 导航标题 = 记忆");
check(styleTags.length >= 1, "client: 样式表已注入");
check(/\.dm-editor\{/.test(styleTags[0].textContent), "client: 样式表含编辑器样式");

let pane = render();
await tick(); // 等面板挂载时那次 /dsh-memory/settings 拉取落地
pane = render();
const strings = [];
collect(pane, (n) => { for (const c of n.children ?? []) if (typeof c === "string") strings.push(c); });
check(strings.includes("记忆"), "client: 面板含标题「记忆」");
check(strings.includes("全局规则文件"), "client: 新增「全局规则文件」分组");
check(strings.includes("AGENTS.md"), "client: 规则层显示 AGENTS.md 一行");
check(strings.includes("全局记忆"), "client: 面板含「全局记忆」行（可点开看正文）");
check(strings.includes("项目层（按工作区）"), "client: 面板含项目层分组");
check(strings.includes("索引预算"), "client: 索引模式显示「索引预算」档位（与正文上限解耦）");
check(buttons(pane, "12K").length === 1, "client: 索引预算档位 12K 可点（默认值）");

// ── 注入方式三档：切到地图档 → 检索说明 + 预算档位退场；再切回索引档 ──────────
// 面板快照只在挂载时拉一次，所以这里走「点 chip → setting.set 乐观更新 → 等 400ms 合并提交落地」。
const clickChip = async (label) => {
  const chip = collect(render(), (n) => n.type === "button" && textOf(n) === label)[0];
  check(chip !== undefined, `client: 注入方式含「${label}」档`);
  chip.props.onClick();
  await new Promise((r) => setTimeout(r, 450));
  pane = render();
};
const chipTexts = (p) => collect(p, hasClass("dm-chip")).map(textOf);
const mapStrings = [];
await clickChip("地图模式（默认）");
check(collect(pane, hasClass("dm-chip-on")).map(textOf).includes("地图模式（默认）"), "client: 地图档是当前选中态");
collect(pane, (n) => { for (const c of n.children ?? []) if (typeof c === "string") mapStrings.push(c); });
check(mapStrings.some((s) => s.includes("地图模式不列条目")), "client: 地图档给出「grep → 按行号 read」说明");
check(!mapStrings.includes("6K"), "client: 地图档不再显示索引预算档位");
check(
  mapStrings.includes("字符预算") && buttons(pane, "24K").length === 1,
  "client: 地图档仍显示「字符预算」（目录形态项目层的 MEMORY.md 仍受它 clamp）",
);
await clickChip("索引模式");
check(collect(pane, hasClass("dm-chip-on")).map(textOf).includes("索引模式"), "client: 切回索引档后选中态跟着走");
check(chipTexts(pane).includes("6K") && buttons(pane, "12K").length === 1, "client: 索引档下预算档位回来");

let rows = collect(pane, (n) => n.props?.className === "dm-row");
check(rows.length === 3, `client: 三行（规则 / 全局 / 1 个项目），实际 ${rows.length}`);
const switches = collect(pane, (n) => n.props?.role === "switch");
check(switches.length === 6, `client: 每层一个开关 + 钩子区 4 个（纪律/读取提醒/审计/回合记忆栏），实际 ${switches.length}`);
check(strings.includes("写入 / 读取钩子") && strings.includes("写入守卫"), "client: 面板含「写入 / 读取钩子」区块");

// ── 面板开关：读走 GET、写走 POST，闭环到 settings.json ─────────────────────
check(calls.some((c) => c.url === "/dsh-memory/settings"), "client: 面板挂载时拉取 /dsh-memory/settings");
const settingsPosts = () => calls.filter((c) => c.url === "/dsh-memory/settings" && c.init?.method === "POST");
const postsBefore = settingsPosts().length;
switches[switches.length - 1].props.onClick({ stopPropagation() {} });
await tick();
check(settingsPosts().length === postsBefore + 1, "client: 点开关 → POST /dsh-memory/settings");
const swPost = settingsPosts().pop();
const swPatch = JSON.parse(swPost.init.body).patch;
check(swPost.init.headers["x-dsh-memory"] === "1", "client: 开关请求带 x-dsh-memory 头");
check(typeof swPatch === "object" && Object.keys(swPatch).length === 1, "client: 请求体是单字段 patch");
check(host.readSettings()[Object.keys(swPatch)[0]] === swPatch[Object.keys(swPatch)[0]], "client: 开关改动落到 settings.json（host 立即可见）");
// 还原成默认，后面的注入断言仍按默认开关走
store.globalEnabled = true;
store.projectEnabled = {};
store.maxChars = 24000;
store.injectMode = "index";
store.discipline = true;
store.readReminder = true;
store.audit = true;
check(strings.includes("规则引擎（默认）") && strings.includes("规则 + 外部命令"), "client: 写入守卫三态 chips 渲染");
check(strings.includes("读取纪律块") && strings.includes("写入审计") && strings.includes("读取提醒"), "client: 钩子区三个开关行渲染");

// ── 展开全局记忆 → 编辑 → 保存 ──────────────────────────────────────────────
await rows[1].props.onClick();
await tick();
pane = render();
check(calls.some((c) => c.url === "/dsh-memory/content?target=global"), "client: 展开时向 host 拉取正文");
check(collect(pane, (n) => n.props?.className === "dm-view").length === 1, "client: 展开后出现只读正文视图");
check(buttons(pane, "编辑").length === 1, "client: 只读态有「编辑」按钮");

buttons(pane, "编辑")[0].props.onClick();
pane = render();
let editors = collect(pane, (n) => n.props?.className === "dm-editor");
check(editors.length === 1 && editors[0].props.value === GLOBAL_TEXT, "client: 点「编辑」后出现 textarea，且初值 = 原文");
check(buttons(pane, "保存")[0].props.disabled === true, "client: 未改动时「保存」禁用");

const beforeWrite = calls.length;
editors[0].props.onChange({ target: { value: "# Global memory\n- panel edit\n" } });
pane = render();
editors = collect(pane, (n) => n.props?.className === "dm-editor");
check(editors[0].props.value.includes("panel edit"), "client: 输入进缓冲区（受控值更新）");
check(collect(pane, (n) => n.props?.className === "dm-status").some((n) => textOf(n) === "未保存"), "client: 显示「未保存」状态");
check(buttons(pane, "保存")[0].props.disabled === false, "client: 有改动后「保存」可用");

buttons(pane, "保存")[0].props.onClick();
await tick();
const writeCall = calls[beforeWrite].init;
check(calls[beforeWrite].url === "/dsh-memory/write" && writeCall.method === "POST", "client: 保存走 POST /dsh-memory/write");
check(writeCall.headers["x-dsh-memory"] === "1", "client: 带上 x-dsh-memory 头");
check(JSON.parse(writeCall.body).text.includes("panel edit") && JSON.parse(writeCall.body).target === "global", "client: 请求体含 target/file/text");
pane = render();
check(collect(pane, (n) => n.props?.className === "dm-status").some((n) => textOf(n) === "已保存"), "client: 保存后状态显示「已保存」");
check(buttons(pane, "保存")[0].props.disabled === true, "client: 保存后缓冲清空、「保存」回到禁用");

// ── 取消编辑 ────────────────────────────────────────────────────────────────
buttons(pane, "取消")[0].props.onClick();
pane = render();
check(collect(pane, (n) => n.props?.className === "dm-editor").length === 0, "client: 点「取消」退回只读");
check(collect(pane, (n) => n.props?.className === "dm-view").length === 1, "client: 取消后仍显示正文");

// ── 规则层：只有一个文件 → 没有页签，直接可编辑 ─────────────────────────────
rows = collect(pane, (n) => n.props?.className === "dm-row");
await rows[0].props.onClick();
await tick();
pane = render();
check(calls.some((c) => c.url === "/dsh-memory/content?target=rules"), "client: 规则层展开时拉取 rules");
check(collect(pane, (n) => hasClass("dm-tab")(n)).length === 0, "client: 规则层只有一个文件 → 不显示页签");
check(collect(pane, (n) => n.props?.className === "dm-view")[0].children[0].includes("probe rule"), "client: 规则层正文 = AGENTS.md");
check(buttons(pane, "编辑").length === 1, "client: AGENTS.md 可直接编辑");

// ── 项目层：多文件 + 保存落回 ───────────────────────────────────────────────
rows = collect(pane, (n) => n.props?.className === "dm-row");
await rows[2].props.onClick();
await tick();
pane = render();
const tabs = collect(pane, (n) => hasClass("dm-tab")(n));
check(tabs.length === 2, "client: 项目层列出 MEMORY.md 与主题文件");
check(buttons(pane, "编辑").length === 1, "client: 项目层同样可编辑");

// 未保存的草稿在切页签后仍然保留
buttons(pane, "编辑")[0].props.onClick();
pane = render();
collect(pane, (n) => n.props?.className === "dm-editor")[0].props.onChange({ target: { value: "# draft index\n" } });
pane = render();
collect(pane, (n) => hasClass("dm-tab")(n))[1].props.onClick();
pane = render();
check(collect(pane, (n) => hasClass("dm-tab")(n)).some((t) => textOf(t).includes("●")), "client: 未保存的页签带 ● 标记");
check(collect(pane, (n) => n.props?.className === "dm-editor").length === 0, "client: 切页签会退出编辑态");
collect(pane, (n) => hasClass("dm-tab")(n))[0].props.onClick();
pane = render();
buttons(pane, "编辑")[0].props.onClick();
pane = render();
check(collect(pane, (n) => n.props?.className === "dm-editor")[0].props.value === "# draft index\n", "client: 切走再切回，草稿仍在");

// ── 输出 ────────────────────────────────────────────────────────────────────
// ══ 钩子系统 ═════════════════════════════════════════════════════════════════
// 路径归属：每个记忆形态一层，越出管辖返回 null
check(host.memoryTargetOf(`${HOME}/.dsh/memory.md`).kind === "global-single", "hook: memory.md → global-single");
check(host.memoryTargetOf(`${HOME}/.dsh/AGENTS.md`).kind === "rules", "hook: AGENTS.md → rules");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/topics/plugins.md`).kind === "topic", "hook: topics/*.md → topic");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/projects/${SLUG}/MEMORY.md`).kind === "project-index", "hook: 项目 MEMORY.md → project-index");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/projects/${SLUG}/demo-topic.md`).kind === "project-body", "hook: 项目正文 → project-body");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/projects/--x-y--.md`).kind === "project-single", "hook: 单文件项目 → project-single");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/audit.log`)?.kind === "plugin-internal", "hook: audit.log → plugin-internal");
check(host.memoryTargetOf(`${HOME}/.dsh/memory/topics/plugins.md.bak`)?.kind === "plugin-internal", "hook: .bak → plugin-internal");
check(host.memoryTargetOf("/etc/hosts") === null, "hook: 记忆之外不管");

check(host.validEntryDate("2026-01-01") === true && host.validEntryDate(new Date().toISOString().slice(0, 10)) === true, "hook: 过去/今天日期合法");
check(host.validEntryDate("2099-01-01") === false && host.validEntryDate("2026-13-45") === false && host.validEntryDate("垃圾") === false, "hook: 未来/翻滚/垃圾日期拒绝");
check(host.extractEntries("- [2026-01-01] a\n普通行\n- [2026-01-02] b").length === 2, "hook: 条目提取只认 - [日期] 行");
check(host.extractEntries("- [标题](x.md) — 摘要", true).length === 1 && host.extractEntries("- [标题](x.md) — 摘要").length === 0, "hook: 索引链接行只在 indexShape 下算条目");
check(host.lineDiff("a\nb\n", "a\nc\n").added.join() === "c" && host.lineDiff("a\nb\n", "a\nc\n").removed.join() === "b", "hook: 行级 diff 增删各归其位");
check(host.scanSecrets("token = abcdef123456789\n普通文字").length === 1, "hook: 凭据赋值命中");
check(host.scanSecrets("sk-abcdefABCDEF123456\npassword: 'longpassword123'").length === 2, "hook: sk- 键与 password 命中");
check(host.scanSecrets("这是一条普通记忆，没有任何凭据").length === 0, "hook: 普通文本不误报");

const D = (decision, reason, notes) => ({ decision, reason, notes });
check(host.mergeDecisions(D("allow"), D("deny", "x")).decision === "deny", "hook: 决策合并 deny 胜出");
check(host.mergeDecisions(D("ask", "y"), D("allow")).decision === "ask", "hook: 决策合并 ask 胜出");
check(host.mergeDecisions(D("allow", "", ["n1"]), D("allow", "", ["n2"])).notes.join() === "n1,n2", "hook: 决策合并 notes 累积");

// 规则引擎：各拒绝路径与放行路径
const TOPIC = `${HOME}/.dsh/memory/topics/probe-hook.md`;
const denyOf = (p) => host.runWriteRules(p).decision === "deny";
check(denyOf({ target: { kind: "plugin-internal" }, added: [] }), "hook: 规则 — 内部资产（.bak/审计）deny");
check(denyOf({ target: { kind: "global-single" }, added: ["- [2026-01-01] 写进索引的条目"], removed: [] }), "hook: 规则 — 往 memory.md 写条目 deny");
check(denyOf({ target: { kind: "topic" }, added: ["- [某天] 格式不对"], removed: [] }), "hook: 规则 — 条目格式错 deny");
check(denyOf({ target: { kind: "topic" }, added: ["- [2099-01-01] 未来条目"], removed: [] }), "hook: 规则 — 未来日期 deny");
check(denyOf({ target: { kind: "topic" }, added: ["token = supersecret123"], removed: [] }), "hook: 规则 — 疑似凭据 deny");
check(denyOf({ target: { kind: "topic" }, tool: "write", oldText: "- [2026-01-01] a\n- [2026-01-02] b", newText: "- [2026-01-01] a", added: [], removed: ["- [2026-01-02] b"] }), "hook: 规则 — 覆盖删历史条目 deny");
const okRun = host.runWriteRules({ target: { kind: "topic" }, tool: "edit", oldText: "", newText: `- [${new Date().toISOString().slice(0, 10)}] 正常新条目`, added: [`- [${new Date().toISOString().slice(0, 10)}] 正常新条目`], removed: [] });
check(okRun.decision === "allow", "hook: 规则 — 今天日期的正常追加 allow");

// 外部命令钩子输出解析（与 dsh-hook-protocol 语义对齐）
check(host.parseHookOutcome(2, "", "不许写").decision === "deny" && host.parseHookOutcome(2, "", "不许写").reason === "不许写", "hook: 外部 exit 2 → deny(stderr=原因)");
check(host.parseHookOutcome(0, JSON.stringify({ decision: "deny", reason: "r" }), "").decision === "deny", "hook: 外部 JSON {decision} → deny");
check(host.parseHookOutcome(0, JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "why" } }), "").decision === "ask", "hook: 外部 claude-code 风格 → ask");
check(host.parseHookOutcome(0, "plain text", "").decision === "allow", "hook: 外部普通 stdout → allow");
check(host.parseHookOutcome(1, "", "boom").decision === "allow" && !!host.parseHookOutcome(1, "", "boom").note, "hook: 外部异常退出 → 放行 + note");

check(host.bashTouchesMemory("echo x >> ~/.dsh/memory/topics/a.md") === true, "hook: bash 重定向写记忆命中");
check(host.bashTouchesMemory("cat ~/.dsh/memory/topics/a.md") === false && host.bashTouchesMemory("ls ~/.dsh/memory") === false, "hook: bash 只读记忆不拦");
// 回归：只读命令 + 2>/dev/null（`>` 撞旧正则）曾被误判成改记忆 → ask
check(host.bashTouchesMemory("cat ~/.dsh/memory/settings.json 2>/dev/null") === false, "hook: bash 只读 + 2>/dev/null 不误判");
check(host.bashTouchesMemory("cat ~/.dsh/memory/topics/a.md 2>&1 | tail -5") === false, "hook: bash fd 复制 2>&1 不误判");
check(host.bashTouchesMemory("cat ~/.dsh/memory/topics/a.md > /tmp/out.txt") === false, "hook: bash 导出到 /dev 之外的非记忆路径不拦");
check(host.bashTouchesMemory("echo hi | tee -a ~/.dsh/memory/topics/a.md") === true, "hook: bash tee 写记忆命中");
check(host.bashTouchesMemory("sed -i '' 's/a/b/' ~/.dsh/memory/AGENTS.md") === true, "hook: bash sed -i 改记忆命中（保守按整条判）");

// 端到端：writeGuardHook / postExecuteHook 挂载与决策
check(typeof mountedHooks["tools/pre-execute"] === "function" && typeof mountedHooks["tools/post-execute"] === "function", "hook: pre/post-execute 已挂载");
const NEXT_PASSED = Symbol("next");
const passNext = async () => NEXT_PASSED;
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: TOPIC, content: `- [${new Date().toISOString().slice(0, 10)}] ok\n` } }, passNext)) === NEXT_PASSED,
  "hook: 正常写入 topics → 放行",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: `${HOME}/.dsh/memory.md`, content: "- [2026-01-01] bad\n" } }, passNext)).kind === "deny",
  "hook: 写 memory.md → deny",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "echo x >> ~/.dsh/memory/topics/a.md" } }, passNext)) === NEXT_PASSED,
  "hook: bash 改记忆 → 直接放行（bash-ask 已按用户要求停用，2026-10-23）",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "cat ~/.dsh/memory/settings.json 2>/dev/null" } }, passNext)) === NEXT_PASSED,
  "hook: bash 只读命令（带 2>/dev/null）→ 直接放行",
);
/* bash 凭据字面量预检（2026-10-23）：写记忆的命令文本里出现凭据 → 落盘前 deny；只报 pattern 名不回显值 */
const bashSkDeny = await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "echo 'sk-abcdefghijklmnop1234' >> ~/.dsh/memory/topics/a.md" } }, passNext);
check(bashSkDeny.kind === "deny" && bashSkDeny.reason.includes("凭据") && !bashSkDeny.reason.includes("sk-abcdefghijklmnop"), "hook: bash 写记忆带 sk- 字面量 → deny（脱敏）");
check(
  (await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "echo hi | tee -a ~/.dsh/memory/topics/a.md <<< 'ghp_AbCdEfGhIjKlMnOpQrStUvWx 1234'" } }, passNext)).kind === "deny",
  "hook: bash tee 写记忆带 ghp_ 字面量 → deny",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "echo 'sk-abcdefghijklmnop1234' >> /tmp/notes.txt" } }, passNext)) === NEXT_PASSED,
  "hook: 同凭据写 /tmp 非记忆路径 → 放行（范围限于记忆目标）",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "bash", arguments: { command: "cat ~/.dsh/memory/topics/a.md | grep -i token" } }, passNext)) === NEXT_PASSED,
  "hook: 只读命令含 token 字样 → 放行（不写记忆不拦）",
);
store.writeGuard = "off";
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: `${HOME}/.dsh/memory.md`, content: "- [2026-01-01] bad\n" } }, passNext)) === NEXT_PASSED,
  "hook: writeGuard=off → 完全放行",
);
store.writeGuard = "rules";
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: "/etc/hosts", content: "x" } }, passNext)) === NEXT_PASSED,
  "hook: 记忆之外的写入不进入判定",
);

// 写入审计 + 读取提醒（post-execute）
const writeExec = { name: "edit", arguments: { file_path: TOPIC, old_string: "", new_string: `- [${new Date().toISOString().slice(0, 10)}] 审计用条目\n` } };
const postWrite = await mountedHooks["tools/post-execute"](writeExec, { content: [{ type: "text", text: "ok" }] }, async () => ({ kind: "accept" }));
check(postWrite.additionalContexts?.[0]?.content?.[0]?.text.includes("已审计"), "hook: 写入落盘 → 附加审计提醒");
check(existsSync(`${HOME}/.dsh/memory/audit.log`) && readFileSync(`${HOME}/.dsh/memory/audit.log`, "utf8").includes("post-write"), "hook: audit.log 落盘且记了 post-write");
mkdirSync(join(HOME, ".dsh/memory/topics"), { recursive: true });
writeFileSync(TOPIC, `# probe hook\n- [2026-01-01] probe hook fact\n`);
const postRead = await mountedHooks["tools/post-execute"]({ name: "read", arguments: { file_path: TOPIC } }, { content: [] }, async () => ({ kind: "accept" }));
check(postRead.additionalContexts?.[0]?.content?.[0]?.text.includes("read-hook") && postRead.additionalContexts[0].content[0].text.includes("1 条"), "hook: 读记忆文件 → 附加读取提醒（含条目数）");
const postReadOther = await mountedHooks["tools/post-execute"]({ name: "read", arguments: { file_path: "/etc/hosts" } }, { content: [] }, async () => ({ kind: "accept" }));
check(postReadOther.additionalContexts === undefined, "hook: 读记忆之外的文件不附加提醒");

// 注入纪律块 + 注入过滤命令
store.discipline = true;
check(at(CWD).includes("记忆纪律") && at(CWD).includes("deny"), "hook: 注入层附加记忆纪律块");
store.discipline = false;
check(!at(CWD).includes("记忆纪律"), "hook: discipline=false 可关闭纪律块");
store.discipline = true;
const unfiltered = host.applyInjectFilter("keep\nSKIPME\nmore"); // 命令为空 → 原样
store.injectHookCommand = "grep -v SKIPME";
const filtered2 = host.applyInjectFilter("keep\nSKIPME\nmore");
store.injectHookCommand = "";
check(unfiltered.includes("SKIPME") && !filtered2.includes("SKIPME") && filtered2.includes("keep"), "hook: injectHookCommand 可过滤注入文本（空 = 原样）");
check(at(CWD).includes("probe hook fact"), "hook: 过滤关闭后注入恢复原样");

// 外部命令钩子真进程：writeGuard=full + 一条 deny 命令
store.writeGuard = "full";
store.writeHookCommand = "test \"$DSH_SKIP\" = 1 && exit 0 || exit 2";
// 用一段 node 脚本当判定器：新增内容含 bad 就 exit 2
store.writeHookCommand = `node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);process.exit(p.added.some(l=>l.includes("badword"))?2:0)})'`;
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: TOPIC, content: "badword here\n" } }, passNext)).kind === "deny",
  "hook: full 模式外部判定器 deny 生效（stdin payload 驱动）",
);
check(
  (await mountedHooks["tools/pre-execute"]({ name: "write", arguments: { file_path: TOPIC, content: "# probe hook\n- [2026-01-01] probe hook fact\n- clean line\n" } }, passNext)) === NEXT_PASSED,
  "hook: full 模式外部判定器放行干净写入",
);
store.writeGuard = "rules";
store.writeHookCommand = "";


// ══ v0.8：memory_search 词法检索器 + 回合记忆活动投影 ═══════════════════════
{
  // 词法切分：中文 bigram / 西文词 / 混合 / 去重 / 门槛
  const bigram = host.lexicalSearchTokens("插件开发");
  check(JSON.stringify(bigram) === JSON.stringify(["插件", "件开", "开发"]), `v0.8: 中文 bigram 切分 (${JSON.stringify(bigram)})`);
  check(JSON.stringify(host.lexicalSearchTokens("turn-tail v0_8")) === JSON.stringify(["turn-tail", "v0_8"]), "v0.8: 西文词切分（含 -/_ 连写）");
  const mixed = host.lexicalSearchTokens("dsh 记忆 v0.8");
  check(mixed.includes("dsh") && mixed.includes("记忆") && !mixed.includes("v0.8"), "v0.8: 混合切分（单字符 v0.8 不成词）");
  check(host.lexicalRequiredMatchCount(host.lexicalSearchTokens("记忆 索引")) === 1, "v0.8: 门槛 <4 tokens → 1");
  check(host.lexicalRequiredMatchCount(host.lexicalSearchTokens("记忆 索引 注入 模式 预算 事故 缓存 KV")) === 2, "v0.8: 门槛 ≥4 tokens → ⌈n/4⌉ 至少 2");

  // searchMemory：夹具（probe 顶部已造全局层 + 项目层；memory.md 此刻已是面板写入后的内容）
  const hit = host.searchMemory("edited from panel");
  check(hit.ok === true && hit.results.length > 0 && hit.results[0].path.endsWith("memory.md"), "v0.8: 检索命中全局单文件");
  check(hit.results[0].line === 2, `v0.8: 全局条目行号正确 (${hit.results[0].line})`);
  writeFileSync(join(TOPICS, "probe-v08-shard.md"), "# v08 shard\n- [2026-04-04] v08 searchable entry\n");
  const shard = host.searchMemory("v08 searchable entry");
  check(shard.results.some((r) => r.path.endsWith("probe-v08-shard.md") && r.line === 2), "v0.8: 检索命中 topics 分片");
  const proj = host.searchMemory("probe project index entry");
  check(proj.results.some((r) => r.path.includes(SLUG) && r.line === 1), "v0.8: 检索命中项目层索引行");
  const none = host.searchMemory("zzz 完全不存在 qq");
  check(none.ok === true && none.results.length === 0, "v0.8: 无命中返回空数组");
  check(host.searchMemory("").ok === false, "v0.8: 空 query 拒绝");
  const fmt = host.formatSearchResults(hit);
  check(fmt.includes("截断条目按其起始行 read 补全") && fmt.includes("完整原文"), "v2: render 区分完整原文与截断条目的读取指引");

  // ── v0.9.1 P0 三项：片级加分不再抬条目分 / per-shard 配额 / 作用域收窄 ──────────
  // ① 片名整句命中、条目零命中 → 旧实现给每条 entry +12 且用片名填满 hitTokens，
  //    会产出「条目毫无关系却排第一」的假命中；现在必须一条都不出。
  writeFileSync(join(TOPICS, "p0-shardbonus.md"), "# alphabravo charlie\n- [2026-05-01] zzz totally unrelated qqq\n");
  const bonusOnly = host.searchMemory("alphabravo charlie", { limit: 20 });
  check(
    !bonusOnly.results.some((r) => r.path.endsWith("p0-shardbonus.md")),
    `v0.9.1: 片名整句命中但条目零命中 → 不再产出假命中（实际 ${bonusOnly.results.filter((r) => r.path.endsWith("p0-shardbonus.md")).length} 条）`,
  );
  // ② 每片最多 PER_SHARD_MAX 条：高分片 A 有 5 条、片 B 有 2 条，limit=4 必须各拿 2 条
  //    （旧 slice(0,4) 会被 A 独占）。
  const capRow = (d, tag, n) => `- [2026-05-0${tag}] capquery ${d} entry ${n}\n`;
  // H1 后必须换行：entryRows 靠「新条目行」切断，`# 标题- [日期] …` 粘连会把首条吞进标题行（实测少一条）。
  writeFileSync(join(TOPICS, "p0-cap-a.md"), "# cap shard alpha\n" + Array.from({ length: 5 }, (_, i) => capRow("a", "2", i)).join(""));
  writeFileSync(join(TOPICS, "p0-cap-b.md"), "# cap shard beta\n" + Array.from({ length: 2 }, (_, i) => capRow("b", "3", i)).join(""));
  const capped = host.searchMemory("capquery", { limit: 4 });
  const perFile = {};
  for (const r of capped.results) perFile[r.path.split("/").pop()] = (perFile[r.path.split("/").pop()] ?? 0) + 1;
  check(
    capped.results.length === 4 && perFile["p0-cap-a.md"] === 2 && perFile["p0-cap-b.md"] === 2,
    `v0.9.1: per-shard 配额生效，单片不再独占名额（实际 ${JSON.stringify(perFile)}）`,
  );
  check(
    capped.dropped.capped === 0 && capped.dropped.backfilled === 0,
    `v0.9.1: 名额被填满时不谎报挡掉条数（capped=${capped.dropped.capped} backfilled=${capped.dropped.backfilled}）`,
  );
  //    名额铺不满时回填 —— 结果本来就少，不能因为配额而更少。回填数要如实对上。
  const filled = host.searchMemory("capquery", { limit: 20 });
  check(
    filled.results.length === 7 && filled.dropped.capped === 3 && filled.dropped.backfilled === 3,
    `v0.9.1: limit 铺不满时放宽配额回填，capped/backfilled 对得上（${filled.results.length} 条，capped=${filled.dropped.capped} 回填=${filled.dropped.backfilled}）`,
  );
  // ③ 作用域：默认只检全局层 + cwd 所属项目层；其它项目要 scope:"all" 才进来。
  writeFileSync(join(HOME, ".dsh/memory/projects", `${SINGLE_SLUG}.md`), "- [2026-05-05] zxotherprojmarkeralpha zzzbetaterm\n");
  const inScope = host.searchMemory("probe project index entry", { cwd: CWD, limit: 20 });
  check(
    inScope.scanned.scope === "current" && inScope.results.some((r) => r.path.includes(SLUG)) && inScope.dropped.offScopeLayers > 0,
    `v0.9.1: scope=current 命中当前项目层并上报跳过的层数（scope=${inScope.scanned.scope} 跳过=${inScope.dropped.offScopeLayers}）`,
  );
  const outScope = host.searchMemory("zxotherprojmarkeralpha zzzbetaterm", { cwd: CWD, limit: 20 });
  const allScope = host.searchMemory("zxotherprojmarkeralpha zzzbetaterm", { cwd: CWD, scope: "all", limit: 20 });
  check(
    outScope.results.length === 0 && allScope.results.some((r) => r.path.includes(SINGLE_SLUG)),
    `v0.9.1: 别的项目默认搜不到、scope:"all" 才搜得到（current=${outScope.results.length} all=${allScope.results.length}）`,
  );
  const noCwd = host.searchMemory("zxotherprojmarkeralpha zzzbetaterm", { limit: 20 });
  check(
    noCwd.scanned.scope === "all" && noCwd.results.some((r) => r.path.includes(SINGLE_SLUG)),
    `v0.9.1: cwd 缺失退化为全库（兼容既有单参调用，不破 v0.8 断言）`,
  );
  //    少给的结果必须可见：作用域提示要进 render 文案。
  check(
    host.formatSearchResults(inScope).includes("作用域=当前项目层") && host.formatSearchResults(inScope).includes("scope:\"all\""),
    "v0.9.1: render 文案上报作用域与跨项目出路（不静默少给）",
  );
  check(
    host.formatSearchResults(outScope).includes("作用域=当前项目层"),
    "v0.9.1: 无命中时也说明是作用域所致",
  );

  // ── v0.9.2 P1：IDF 加权 / 碎片剔出分母 / 长度归一 / 锚点预览 ──────────────────
  // ① IDF：同各命中 1 个 token，稀有词条目必须压过常见词条目（旧版一律 +1 → 两者同分）。
  writeFileSync(
    join(TOPICS, "p1-idf.md"),
    `# idf probe\n${Array.from({ length: 6 }, (_, i) => `- [2026-06-02] zzcommonterm filler line ${i}\n`).join("")}- [2026-06-03] zzzareterm filler line x\n`,
  );
  const idfProbe = host.searchMemory("zzcommonterm zzzareterm", { limit: 20 });
  const rareHit = idfProbe.results.find((r) => r.text.includes("zzzareterm"));
  const commonBest = idfProbe.results.filter((r) => r.text.includes("zzcommonterm")).sort((a, b) => b.score - a.score)[0];
  check(
    rareHit && commonBest && rareHit.score > commonBest.score,
    `v0.9.2: IDF 让稀有词条目压过常见词条目（稀有=${rareHit?.score} 常见=${commonBest?.score}）`,
  );
  // ② df=0 的跨词碎片必须**剔出门槛分母**：旧版把 5 个 token 全计分母 → ⌈5/4⌉=2，
  //    只命中 1 个真词的条目被误毙；现在分母只数有效 token → 该条目应能出来。
  const fragOnly = host.searchMemory("zzrealword zzzalphafrag zzzbetafrag zzzgammafrag zzzdeltafrag", { limit: 20 });
  check(
    fragOnly.scanned.entries > 0 && fragOnly.results.length === 0,
    `v0.9.2: 全碎片 query 返回空且不炸（results=${fragOnly.results.length}）`,
  );
  writeFileSync(join(TOPICS, "p1-frag.md"), "# frag probe\n- [2026-06-06] zzrealword appears once here\n");
  const fragMixed = host.searchMemory("zzrealword zzzalphafrag zzzbetafrag zzzgammafrag zzzdeltafrag", { limit: 20 });
  check(
    fragMixed.results.some((r) => r.text.includes("zzrealword")),
    `v0.9.2: 碎片不计入门槛分母，命中 1 个有效 token 的条目不再被误毙（results=${fragMixed.results.length}）`,
  );
  // ③ 长度归一：同命中 1 个 token，短条目分数必须高于长条目（长条目的命中数是「免费的」）。
  writeFileSync(
    join(TOPICS, "p1-len.md"),
    `# len probe\n- [2026-06-07] zzlenprobe short entry\n- [2026-06-08] zzlenprobe ${"padding ".repeat(120)}long entry\n`,
  );
  const lenProbe = host.searchMemory("zzlenprobe", { limit: 20 });
  const shortHit = lenProbe.results.find((r) => r.text.includes("short entry"));
  const longHit = lenProbe.results.find((r) => r.text.includes("padding"));
  check(
    shortHit && longHit && shortHit.score > longHit.score,
    `v0.9.2: 长度归一压掉长条目分数（短=${shortHit?.score} > 长=${longHit?.score}）`,
  );
  // ④ 锚点预览：命中词落在 240 字符窗口之外时预览必须端上来（旧版一律从头截 → 实测 48% 盲预览）。
  writeFileSync(
    join(TOPICS, "p1-preview.md"),
    `# preview probe\n- [2026-06-09] ${"filler words ".repeat(40)}zzdeepanchor tail\n`,
  );
  const pvProbe = host.searchMemory("zzdeepanchor", { limit: 5 });
  const pvHit = pvProbe.results.find((r) => r.path.endsWith("p1-preview.md"));
  check(pvHit && pvHit.text.includes("zzdeepanchor"), "v0.9.2: 预览窗口定位到命中锚点（旧版从头截会丢掉第 480 字符后的命中词）");
  check(pvHit && pvHit.text.startsWith("…"), `v0.9.2: 窗口不在条目开头时带省略号（实际起头 ${JSON.stringify(pvHit?.text.slice(0, 3))}）`);

  // ── v0.9.3：虚词不参与检索 / 超短 query 拒绝 ─────────────────────────────────
  // ① 单字符 query：切不出 token，旧实现退化成整库子串命中（实测 "a" 1459/1459 条）。
  check(host.searchMemory("a").ok === false, "v0.9.3: 单字符 query 被拒绝（不再退化成整库命中）");
  check(host.searchMemory(" x ").ok === false, "v0.9.3: 单字符（带空白）同样拒绝");
  // ② 全虚词 query：没有可检索内容 → 空手，而不是命中整库。
  const stopOnly = host.searchMemory("的 是 了 在 和", { limit: 20 });
  check(
    stopOnly.ok === true && stopOnly.results.length === 0 && stopOnly.dropped?.emptyReason === "no-content-tokens",
    `v0.9.3: 全虚词 query 返回空手并给出 emptyReason（实际 ${stopOnly.results.length} 条 / ${stopOnly.dropped?.emptyReason}）`,
  );
  // ③ 虚词判定纪律：整字/整词在表里才算虚词；兼作实义的词（通过/存在）不算。
  check(host.isStopSearchToken("的") && host.isStopSearchToken("和") && host.isStopSearchToken("the"), "v0.9.3: 虚词判定命中单字虚词与拉丁停用词");
  check(!host.isStopSearchToken("存在") && !host.isStopSearchToken("通过"), "v0.9.3: 兼作实义的词不被判为虚词（存在/通过）");
  check(!host.isStopSearchToken("磁盘") && !host.isStopSearchToken("插件"), "v0.9.3: 实义词不被判为虚词");
  // ④ 虚词混在正常 query 里不影响召回：剔掉虚词后仍能命中。
  writeFileSync(join(TOPICS, "p2-stop.md"), "# stop probe\n- [2026-07-01] zzstopprobe 的 是 了 真实内容\n");
  const mixedStop = host.searchMemory("zzstopprobe 的 是 了", { limit: 20 });
  check(
    mixedStop.results.some((r) => r.path.endsWith("p2-stop.md")),
    `v0.9.3: 虚词混在 query 里不影响真实词的召回（results=${mixedStop.results.length}）`,
  );

  // 回合记忆活动投影：read/grep 命中记账、deny 不计、非记忆路径不记、增量与 reset
  const TOPIC = `${HOME}/.dsh/memory/topics/probe-shard.md`;
  writeFileSync(TOPIC, "# probe shard\n- [2026-01-02] probe shard entry A\n");
  const ev = [
    { type: "tool/call", seq: 1, time: 0, data: { turn: 7, step: 1, callId: "p1", name: "read", arguments: JSON.stringify({ file_path: TOPIC, offset: 2 }) } },
    { type: "tool/result", seq: 2, time: 0, data: { turn: 7, step: 1, message: { source: { callId: "p1" } } } },
    { type: "tool/call", seq: 3, time: 0, data: { turn: 7, step: 1, callId: "p2", name: "edit", arguments: JSON.stringify({ file_path: TOPIC, old_string: "a", new_string: "b" }) } },
    { type: "tool/result", seq: 4, time: 0, data: { turn: 7, step: 1, error: { name: "w", code: "deny" }, message: { source: { callId: "p2" } } } },
    { type: "tool/call", seq: 5, time: 0, data: { turn: 7, step: 2, callId: "p3", name: "grep", arguments: JSON.stringify({ pattern: "probe", path: `${HOME}/.dsh/memory/topics` }) } },
    { type: "tool/result", seq: 6, time: 0, data: { turn: 7, step: 2, message: { source: { callId: "p3" } } } },
    { type: "tool/call", seq: 7, time: 0, data: { turn: 7, step: 2, callId: "p4", name: "read", arguments: JSON.stringify({ file_path: "/etc/hosts" }) } },
    { type: "tool/result", seq: 8, time: 0, data: { turn: 7, step: 2, message: { source: { callId: "p4" } } } },
  ];
  const mk = (list) => ({ snapshotEvents: () => list });
  const t1 = host.projectMemoryActivity("sess-probe-1", mk(ev)).get(7);
  check(t1 && t1.reads.length === 2 && t1.reads[0].offset === 2, `v0.8: 投影 reads=2（read+grep，实际 ${t1?.reads.length}）`);
  check(t1.reads.some((r) => r.tool === "grep" && r.kind === "topics-dir"), "v0.8: grep 目录 path 记为 topics-dir");
  check(t1.writes.length === 0, "v0.8: deny 的写入不计入");
  check(!t1.reads.some((r) => r.path === "/etc/hosts"), "v0.8: 非记忆路径不记");
  const t2 = host.projectMemoryActivity("sess-probe-1", mk(ev)).get(7);
  check(t2.reads.length === 2, "v0.8: 增量幂等（重投影不重复计数）");
  const t3 = host.projectMemoryActivity("sess-probe-1", mk(ev.slice(0, 2))).get(7);
  check(t3 && t3.reads.length === 1, "v0.8: 日志变短触发 reset 后按重放重建");
  const hit2 = host.toolMemoryHit("write", { file_path: `${HOME}/.dsh/memory/audit.log` });
  check(hit2 === null, "v0.8: plugin-internal（audit.log）不计活动");
  const searchHit = host.toolMemoryHit("memory_search", { query: "x" });
  check(searchHit && searchHit.kind === "search" && searchHit.label === "记忆检索", "v0.8: memory_search 记为检索活动（回合记忆栏可见）");
  const evSearch = [
    { type: "tool/call", seq: 1, time: 0, data: { turn: 2, step: 1, callId: "s1", name: "memory_search", arguments: JSON.stringify({ query: "x" }) } },
    { type: "tool/result", seq: 2, time: 0, data: { turn: 2, step: 1, message: { source: { callId: "s1" } } } },
  ];
  const tSearch = host.projectMemoryActivity("sess-probe-search", mk(evSearch)).get(2);
  check(tSearch && tSearch.reads.length === 1 && tSearch.reads[0].label === "记忆检索" && tSearch.reads[0].tool === "memory_search", "v0.8: memory_search 进投影 reads 且 label 直达");

  // 软注入的服务必须从【回调参数】取（v0.8 首发 bug：外层 ctx.tools 在真实宿主是
  // undefined → 注册静默失败）。替身把服务放 cb 参数上，断言 register 真被调到。
  const toolNames = registeredTools.map((t) => t.name);
  check(toolNames.includes("memory_search") && toolNames.includes("memory_write"), `v0.9.6: memory_search 与 memory_write 均经软注入注册（实际 ${toolNames.join(",") || "无"}）`);
  const writeTool = registeredTools.find((t) => t.name === "memory_write");
  check(typeof registeredTools[0]?.execute === "function" && typeof registeredTools[0]?.output?.render === "function", "v0.8: memory_search 带 execute 与 output.render");
  check(typeof writeTool?.execute === "function" && typeof writeTool?.output?.render === "function", "v0.9.6: memory_write 带 execute 与 output.render");

  // ── v0.9.6: agy_tool 镜像解包 + memory_write 回合记忆活动投影 ─────────────
  const agyTopicPath = `${HOME}/.dsh/memory/topics/agy-test.md`;
  const agyProjPath = `${HOME}/.dsh/memory/projects/${SLUG}/demo-topic.md`;
  const evAgy = [
    { type: "tool/call", seq: 1, time: 0, data: { turn: 4, step: 1, callId: "a1", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 1, tool: "memory_search", server: "dsh-tools-60099", input: { query: "agy" } }) } },
    { type: "tool/result", seq: 2, time: 0, data: { turn: 4, step: 1, message: { source: { callId: "a1" }, content: [{ type: "text", text: "ok" }] } } },
    { type: "tool/call", seq: 3, time: 0, data: { turn: 4, step: 2, callId: "a2", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 2, tool: "read_file", input: { Path: agyProjPath, StartLine: 1 } }) } },
    { type: "tool/result", seq: 4, time: 0, data: { turn: 4, step: 2, message: { source: { callId: "a2" }, content: [{ type: "text", text: "ok" }] } } },
    { type: "tool/call", seq: 5, time: 0, data: { turn: 4, step: 3, callId: "a3", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 3, tool: "edit_file", input: { Path: agyTopicPath } }) } },
    { type: "tool/result", seq: 6, time: 0, data: { turn: 4, step: 3, message: { source: { callId: "a3" }, content: [{ type: "text", text: "ok" }] } } },
    { type: "tool/call", seq: 7, time: 0, data: { turn: 4, step: 4, callId: "a4", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 4, tool: "mcp_dsh-tools-60099_memory_write", input: { action: "append", layer: "project", file: "demo-topic.md", content: "- [2026-01-02] ok" } }) } },
    { type: "tool/result", seq: 8, time: 0, data: { turn: 4, step: 4, message: { source: { callId: "a4" }, content: [{ type: "text", text: `已写入记忆：${agyProjPath}（append，+1/−0 行，32 bytes）` }] } } },
    { type: "tool/call", seq: 9, time: 0, data: { turn: 4, step: 5, callId: "a5", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 5, tool: "memory_write", input: { action: "append", layer: "global", file: "bad.md", content: "bad" } }) } },
    { type: "tool/result", seq: 10, time: 0, data: { turn: 4, step: 5, message: { source: { callId: "a5" }, content: [{ type: "text", text: "写入记忆失败：格式错" }] } } },
    { type: "tool/call", seq: 11, time: 0, data: { turn: 4, step: 6, callId: "a6", name: "agy_tool", arguments: JSON.stringify({ run: "r1", step: 6, tool: "read_file", input: { Path: "/etc/hosts" } }) } },
    { type: "tool/result", seq: 12, time: 0, data: { turn: 4, step: 6, message: { source: { callId: "a6" }, content: [{ type: "text", text: "ok" }] } } },
  ];
  const tAgy = host.projectMemoryActivity("sess-probe-agy", mk(evAgy)).get(4);
  check(tAgy && tAgy.reads.length === 2, `v0.9.6: agy_tool 解包 reads（memory_search + read_file，忽略非记忆路径，实际 ${tAgy?.reads.length}）`);
  check(tAgy?.reads[0]?.tool === "memory_search" && tAgy?.reads[0]?.label === "记忆检索", "v0.9.6: agy_tool(memory_search) 正常记入 reads");
  check(tAgy?.reads[1]?.tool === "read" && tAgy?.reads[1]?.path === agyProjPath && tAgy?.reads[1]?.offset === 1, "v0.9.6: agy_tool(read_file) 还原 tool/path/offset");
  check(tAgy && tAgy.writes.length === 2, `v0.9.6: agy_tool 解包 writes（edit_file + 成功 memory_write，失败不计，实际 ${tAgy?.writes.length}）`);
  check(tAgy?.writes[0]?.tool === "edit" && tAgy?.writes[0]?.path === agyTopicPath, "v0.9.6: agy_tool(edit_file) 进 writes 且 path 准确");
  check(tAgy?.writes[1]?.tool === "memory_write" && tAgy?.writes[1]?.path === agyProjPath && tAgy?.writes[1]?.label === "demo-topic", "v0.9.6: agy_tool(memory_write) 从 tool/result 升级精确路径");

  // ── v0.9.6: memory_write 工具端到端（append / replace / create / 守卫 / 审计）──
  const fakeAgentDir = { id: "sess-mw-1", session: { header: { cwd: "/Users/probe/code/demo" } } };
  const fakeAgentSingle = { id: "sess-mw-2", session: { header: { cwd: "/Users/probe/code/single" } } };
  const mwGlobalCreate = await writeTool.execute(
    { action: "create", layer: "global", file: "mw-topic", header: "<!-- 测试片 · 关键词A -->", content: "- [2026-01-02] 第一条事实" },
    { agent: fakeAgentDir },
  );
  check(mwGlobalCreate.ok === true && mwGlobalCreate.path === `${HOME}/.dsh/memory/topics/mw-topic.md`, "v0.9.6: memory_write create 全局分片（自动补 .md + 首行注释）");
  check(readFileSync(mwGlobalCreate.path, "utf8").includes("<!-- 测试片 · 关键词A -->") && readFileSync(mwGlobalCreate.path, "utf8").includes("- [2026-01-02] 第一条事实"), "v0.9.6: create 内容落盘正确");

  const mwDupCreate = await writeTool.execute(
    { action: "create", layer: "global", file: "mw-topic.md", content: "- [2026-01-03] 覆写尝试" },
    { agent: fakeAgentDir },
  );
  check(mwDupCreate.ok === false && mwDupCreate.error.includes("已存在"), "v0.9.6: create 拒绝覆写已有分片");

  const mwAppend = await writeTool.execute(
    { action: "append", layer: "global", file: "mw-topic.md", content: "- [2026-01-03] 第二条事实" },
    { agent: fakeAgentDir },
  );
  check(mwAppend.ok === true && mwAppend.added === 1, "v0.9.6: append 向已有分片追加条目");

  const mwReplace = await writeTool.execute(
    { action: "replace", path: mwGlobalCreate.path, old_text: "- [2026-01-02] 第一条事实", content: "- [2026-01-04] 修正后的事实" },
    { agent: fakeAgentDir },
  );
  check(mwReplace.ok === true && readFileSync(mwGlobalCreate.path, "utf8").includes("修正后的事实") && !readFileSync(mwGlobalCreate.path, "utf8").includes("第一条事实"), "v0.9.6: replace 按 path 就地改写旧条目");

  const mwProjNoFile = await writeTool.execute(
    { action: "append", layer: "project", content: "- [2026-01-05] 缺文件名" },
    { agent: fakeAgentDir },
  );
  check(mwProjNoFile.ok === false && mwProjNoFile.error.includes("file"), "v0.9.6: 目录形态项目缺 file 给出明确提示");

  const mwProjDir = await writeTool.execute(
    { action: "append", layer: "project", file: "demo-topic.md", content: "- [2026-01-05] 项目目录分片条目" },
    { agent: fakeAgentDir },
  );
  check(mwProjDir.ok === true && mwProjDir.path === agyProjPath, "v0.9.6: layer=project + file 写入项目目录分片");

  const mwProjSingle = await writeTool.execute(
    { action: "append", layer: "project", content: "- [2026-01-05] 单文件项目条目" },
    { agent: fakeAgentSingle },
  );
  check(mwProjSingle.ok === true && mwProjSingle.path === `${HOME}/.dsh/memory/projects/${SINGLE_SLUG}.md`, "v0.9.6: 单文件形态项目省略 file 自动定位 <slug>.md");

  const mwSecret = await writeTool.execute(
    { action: "append", layer: "global", file: "mw-topic.md", content: "- [2026-01-05] key 是 sk-1234567890abcdefghijklmnop" },
    { agent: fakeAgentDir },
  );
  check(mwSecret.ok === false && mwSecret.decision === "deny" && mwSecret.error.includes("凭据"), "v0.9.6: memory_write 命中凭据规则直接 deny");

  const mwBadFormat = await writeTool.execute(
    { action: "append", layer: "global", file: "mw-topic.md", content: "- [bad-date] 格式不对" },
    { agent: fakeAgentDir },
  );
  check(mwBadFormat.ok === false && mwBadFormat.decision === "deny", "v0.9.6: memory_write 命中坏格式直接 deny");

  const mwEscape = await writeTool.execute(
    { action: "append", path: `${HOME}/.dsh/AGENTS.md`, content: "- [2026-01-05] 不许改规则" },
    { agent: fakeAgentDir },
  );
  check(mwEscape.ok === false, "v0.9.6: memory_write 拒绝修改记忆目录外 / AGENTS.md");

  const mwTraversal = await writeTool.execute(
    { action: "append", layer: "global", file: "../audit.log", content: "- [2026-01-05] 穿越" },
    { agent: fakeAgentDir },
  );
  check(mwTraversal.ok === false, "v0.9.6: memory_write 拒绝 file 路径穿越");

  const mwAudit = readFileSync(`${HOME}/.dsh/memory/audit.log`, "utf8");
  check(mwAudit.includes('"tool":"memory_write"') && mwAudit.includes('"event":"post-write"'), "v0.9.6: memory_write 写入记录进入 audit.log");

  const renderedOk = writeTool.output.render({}, mwAppend)[0]?.text ?? "";
  check(renderedOk.startsWith(`已写入记忆：${mwGlobalCreate.path}`), "v0.9.6: memory_write render 首行带精确落盘路径");
  const renderedErr = writeTool.output.render({}, mwSecret)[0]?.text ?? "";
  check(renderedErr.startsWith("写入记忆失败："), "v0.9.6: memory_write render 失败文案可被活动投影过滤");
  // agents 软注入视图：handleActivity 按它取 agent.session —— 用 fakeAgents 走一遍
  const actJson = await new Promise((resolve) => {
    const fakeRes = {
      code: 0,
      end: function (body) { resolve({ code: this.code, body }); },
      writeHead: function (code) { this.code = code; return this; },
      setHeader: function () { return this; },
    };
    const url = new URL("http://localhost/dsh-memory/activity?sessionId=sess-probe-agent&turn=9");
    host.handleActivity({ url: url.pathname + url.search }, fakeRes, url);
  });
  check(actJson.code === 200 && JSON.parse(actJson.body).ok === true, "v0.8: handleActivity 走软注入的 agents 视图返回 200");
}

// ══ 卡片记忆层：召唤屏蔽 + 按卡写入 + 清除路由 ═══════════════════════════════
{
  const CARD_SLUG = "creator_probe-card-slug";
  const CARD_PATH = `${HOME}/.dsh/memory/cards/${CARD_SLUG}.md`;
  const SESSION = "sess-card-probe";
  const castSession = "sess-cast-probe";

  // 路由只有一条 prefix：/dsh-memory → handleRoute。假 req 携带可流式读的 body。
  const route = routes.find((r) => r.path === "/dsh-memory");
  check(route !== undefined && typeof route?.handler === "function", "card: /dsh-memory prefix 路由已注册");
  const fakeRes = () => {
    let code = 0;
    let body = "";
    const res = {
      get code() { return code; },
      get body() { return body; },
      writeHead(c) { code = c; return this; },
      setHeader: () => {},
      end(b) { body = b ?? ""; return res; },
    };
    return res;
  };
  const callRoute = async (req, body) => {
    const res = fakeRes();
    const p = route.handler(req, res);
    if (typeof body === "string") req.__emit?.(body);
    await p;
    return res;
  };
  const fakeReq = (over = {}) => {
    const listeners = {};
    const req = {
      method: "GET",
      url: "/dsh-memory/cards",
      headers: {},
      on(ev, cb) { listeners[ev] = cb; },
      __emit(text) { listeners.data?.(Buffer.from(text)); listeners.end?.(); },
      ...over,
    };
    return req;
  };

  // 无召唤状态：注入保持现状（topics 分片 + 项目层都在）
  check(at(CWD).includes("全局记忆") && at(CWD).includes("probe project index entry"), "card: 无召唤记录 → 注入不受影响");

  // 造单卡召唤记录 + 阵容记录
  const SUMMONS = join(SUMMON_STATE, "summons.json");
  const writeSummon = (obj) => {
    mkdirSync(SUMMON_STATE, { recursive: true });
    writeFileSync(SUMMONS, `${JSON.stringify(obj, null, 1)}\n`);
  };
  writeSummon({
    [SESSION]: { fullPath: "creator/probe-card-slug", name: "探针卡", kind: "card", chars: 100 },
    [castSession]: { fullPath: "a/x,b/y", name: "阵容(2人)：甲、乙", kind: "cast" },
  });

  // 卡片记忆文件：先建一条
  mkdirSync(join(HOME, ".dsh/memory/cards"), { recursive: true });
  writeFileSync(CARD_PATH, "- [2026-01-01] 探针卡喜欢咖啡\n");

  const cardCompose = compose({ agent: { id: SESSION } });
  check(cardCompose.includes("长期记忆"), "card: 召唤会话注入屏蔽说明块");
  check(cardCompose.includes(CARD_PATH), "card: 屏蔽说明给出卡片记忆写入路径");
  check(!cardCompose.includes("Global memory"), "card: 召唤会话不再注入全局层");
  check(!cardCompose.includes("probe project index entry"), "card: 召唤会话不再注入项目层");
  check(!cardCompose.includes("记忆纪律"), "card: 召唤会话不注入普通纪律块");
  check(cardCompose.includes("探针卡喜欢咖啡"), "card: 卡片记忆正文注入");
  check(!cardCompose.includes("probe global fact"), "card: 召唤会话看不到全局条目");

  // 阵容：各成员分摊注入；没有单卡写入路径
  writeFileSync(`${HOME}/.dsh/memory/cards/a_x.md`, "- [2026-01-01] 成员甲事实\n");
  const castCompose = compose({ agent: { id: castSession } });
  check(castCompose.includes("多卡阵容"), "card: 阵容注入说明是阵容口径");
  check(castCompose.includes("成员甲事实"), "card: 阵容注入成员卡记忆");
  check(!castCompose.includes("只写卡片记忆："), "card: 阵容不给单卡写入路径");

  // cardsEnabled=false：只剩屏蔽说明、没有卡片正文
  store.cardsEnabled = false;
  const offCompose = compose({ agent: { id: SESSION } });
  check(offCompose.includes("长期记忆") && !offCompose.includes("探针卡喜欢咖啡"), "card: cardsEnabled=false 只剩屏蔽说明");
  store.cardsEnabled = true;

  // 写守卫：召唤中写全局/项目/规则 → deny；写卡片记忆 → 放行且走规则
  const pre = mountedHooks["tools/pre-execute"];
  const denyWrite = (id, args) => pre({ name: "write", agent: { id }, arguments: args }, passNext);
  const d1 = await denyWrite(SESSION, { file_path: `${HOME}/.dsh/memory/topics/foo.md`, content: "- [2026-01-01] x\n" });
  check(d1.kind === "deny" && d1.reason.includes("角色卡召唤"), "card: 召唤中写全局 topics → deny");
  const d2 = await denyWrite(SESSION, { file_path: `${HOME}/.dsh/memory/projects/${SLUG}/MEMORY.md`, content: "- [Demo](x.md) — y\n" });
  check(d2.kind === "deny", "card: 召唤中写项目层 → deny");
  const d3 = await denyWrite(SESSION, { file_path: `${HOME}/.dsh/AGENTS.md`, content: "# rule\n" });
  check(d3.kind === "deny", "card: 召唤中写规则文件 → deny");
  const okCard = await denyWrite(SESSION, { file_path: CARD_PATH, content: "- [2026-01-01] 探针卡喜欢红茶\n" });
  check(okCard === NEXT_PASSED, "card: 召唤中写卡片记忆 → 放行");
  const badCard = await denyWrite(SESSION, { file_path: CARD_PATH, content: "- [2026-13-99] bad date\n" });
  check(badCard.kind === "deny", "card: 卡片层仍走规则（坏日期 → deny）");
  const mwCardDeny = await host.executeMemoryWrite(
    { action: "append", layer: "global", file: "foo.md", content: "- [2026-01-01] x" },
    { agent: { id: SESSION } },
  );
  check(mwCardDeny.ok === false && mwCardDeny.decision === "deny" && mwCardDeny.error.includes("角色卡召唤"), "card: memory_write 召唤中写全局层 → deny");
  const mwCardOk = await host.executeMemoryWrite(
    { action: "append", layer: "card", content: "- [2026-01-02] 探针卡新增偏好" },
    { agent: { id: SESSION } },
  );
  check(mwCardOk.ok === true && mwCardOk.path === CARD_PATH && readFileSync(CARD_PATH, "utf8").includes("探针卡新增偏好"), "card: memory_write layer=card 写入当前卡片记忆");
  writeFileSync(CARD_PATH, "- [2026-01-01] 探针卡喜欢咖啡\n");
  const bashCard = await pre({ name: "bash", agent: { id: SESSION }, arguments: { command: `echo x >> ~/.dsh/memory/cards/${CARD_SLUG}.md` } }, passNext);
  check(bashCard === NEXT_PASSED, "card: 召唤中 bash 只写卡片记忆 → 放行");
  const bashGlobal = await pre({ name: "bash", agent: { id: SESSION }, arguments: { command: "echo x >> ~/.dsh/memory/topics/foo.md" } }, passNext);
  check(bashGlobal.kind === "deny", "card: 召唤中 bash 写全局记忆 → deny（不给 ask）");
  const bashNormal = await pre({ name: "bash", agent: { id: "sess-probe-agent" }, arguments: { command: "echo x >> ~/.dsh/memory/topics/foo.md" } }, passNext);
  check(bashNormal === NEXT_PASSED, "card: 非召唤 bash 写记忆直接放行（bash-ask 已停用）");

  // 清除路由：列表 + 删除（带头 / 不带头 / 坏 slug / 正常删）
  const listJson = await callRoute(fakeReq({ method: "GET" }));
  const listed = JSON.parse(listJson.body);
  check(
    listed.ok === true && listed.cards.some((c) => c.slug === CARD_SLUG && c.entries === 1),
    "card: 列表含刚写的卡（无名注释时 name 兜底 = slug）",
  );

  const callDelete = (headers, slug) => callRoute(fakeReq({ method: "POST", url: "/dsh-memory/cards/delete", headers }), JSON.stringify({ slug }));
  const noHeader = await callDelete({}, CARD_SLUG);
  check(noHeader.code === 403, "card: 删除无头 → 403");
  const badSlug = await callDelete({ "x-dsh-memory": "1" }, "../etc");
  check(JSON.parse(badSlug.body).ok === false && badSlug.code === 400, "card: 坏 slug → 400（越不出去）");
  const delOk = await callDelete({ "x-dsh-memory": "1" }, CARD_SLUG);
  check(JSON.parse(delOk.body).ok === true && !existsSync(CARD_PATH), "card: 正常删除成功（文件消失）");
  check(readFileSync(`${HOME}/.dsh/memory/audit.log`, "utf8").includes("card-memory-delete"), "card: 删除前全文进审计（回滚点）");
  const listAfter = await callRoute(fakeReq({ method: "GET" }));
  check(!JSON.parse(listAfter.body).cards.some((c) => c.slug === CARD_SLUG), "card: 删除后列表不再含该卡");

  // 恢复现场：清掉召唤记录，让既有断言回到非召唤口径
  rmSync(SUMMON_STATE, { recursive: true, force: true });
  check(at(CWD).includes("全局记忆"), "card: 移除召唤记录后注入恢复原状");
}

// ══ Windows 路径回归（issue #1：HOME 为空 → 所有路径落到盘根）═════════════════
{
  // 纯函数：分隔符归一 / 盘符 slug / 反斜杠路径归属
  check(
    host.normalizeToolPath("C:\\Users\\probe\\.dsh\\memory\\topics\\a.md") === "C:/Users/probe/.dsh/memory/topics/a.md",
    "win: 反斜杠路径归一成正斜杠",
  );
  check(host.normalizeToolPath(`${HOME}/.dsh/memory/cards/`) === `${HOME}/.dsh/memory/cards`, "win: 去尾斜杠");
  check(host.normalizeToolPath("~/.dsh/memory/topics/a.md") === `${HOME}/.dsh/memory/topics/a.md`, "win: 展开 ~");
  check(
    host.normalizeToolPath("${HOME}/.dsh/memory/topics/a.md") === `${HOME}/.dsh/memory/topics/a.md`,
    "win: 展开 ${HOME}",
  );
  check(
    host.normalizeToolPath("%USERPROFILE%\\.dsh\\memory\\a.md") === `${HOME}/.dsh/memory/a.md`,
    "win: 展开 %USERPROFILE%",
  );
  check(host.slugOf("/Users/probe/code/demo") === SLUG, "win: POSIX slug 保持不变");
  check(host.slugOf("C:\\Users\\probe\\code\\demo") === "--C-Users-probe-code-demo--", "win: 盘符 cwd → 合法目录名");
  check(host.slugOf("\\\\server\\share\\proj") === "--server-share-proj--", "win: UNC cwd → 合法目录名");
  check(
    host.memoryTargetOf(`${HOME}/.dsh/memory/topics/a.md`.replace(/\//g, "\\"))?.kind === "topic",
    "win: 反斜杠形态的 topics 路径仍归 topic",
  );
  check(
    host.memoryTargetOf(`${HOME}/.dsh/memory/projects/${SLUG}/MEMORY.md`.replace(/\//g, "\\"))?.kind === "project-index",
    "win: 反斜杠形态的项目索引仍归 project-index",
  );
  check(
    host.bashTouchesMemory(`echo x >> "${HOME}\\.dsh\\memory\\topics\\a b.md"`),
    "win: bash 反斜杠 + 引号内空格路径命中记忆",
  );
  check(
    host.bashTouchesMemory(`cat "${HOME}\\.dsh\\memory\\topics\\a.md" 2>/dev/null`) === false,
    "win: 反斜杠只读命令 + 2>/dev/null 仍不误判",
  );
  if (process.platform === "darwin" || process.platform === "win32") {
    check(host.memoryTargetOf(`${HOME}/.DSH/MEMORY/TOPICS/a.md`)?.kind === "topic", "win: 大小写不敏感平台按小写比较");
  }

  // 子进程：模块级 HOME 在「HOME 为空」与「Windows 盘符 home」下的解析
  const indexUrl = new URL("../index.js", import.meta.url).href;
  const runChild = (env, body) => {
    const script = `
import os from "node:os";
import { sep } from "node:path";
const host = await import(${JSON.stringify(indexUrl)});
const B = String.fromCharCode(92);
${body}
`;
    return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
  };
  const childJson = (result) => {
    const line = String(result.stdout ?? "").trim().split("\n").pop();
    try {
      return JSON.parse(line);
    } catch {
      return { stdout: result.stdout, stderr: result.stderr };
    }
  };

  // ① Windows 的真实条件：HOME 未定义（这里用空串模拟），USERPROFILE 由宿主提供。
  //    旧代码 HOME = "" → 派生出 /.dsh/... → 这里会全部是 null / 空串。
  const emptyHome = childJson(
    runChild(
      { HOME: "" },
      `
const home = (os.homedir() || os.userInfo().homedir).split(sep).join("/");
console.log(JSON.stringify({
  home,
  tilde: host.normalizeToolPath("~/.dsh/memory/topics/a.md"),
  topic: host.memoryTargetOf(home + "/.dsh/memory/topics/a.md")?.kind ?? null,
  rules: host.memoryTargetOf(home + "/.dsh/AGENTS.md")?.kind ?? null,
}));
`,
    ),
  );
  check(
    typeof emptyHome.home === "string" && emptyHome.home.length > 0 && emptyHome.tilde === `${emptyHome.home}/.dsh/memory/topics/a.md`,
    "win: HOME 为空时 home 仍解析出值（旧代码 = 空串 → 盘根）",
  );
  check(
    emptyHome.topic === "topic" && emptyHome.rules === "rules",
    "win: HOME 为空时记忆路径仍归钩子管辖（写入守卫不再静默失效）",
  );

  // ② Windows 盘符 home：C:\Users\probe + 反斜杠工具路径 / bash 命令。
  const WIN_HOME = "C:\\Users\\probe";
  const winHome = childJson(
    runChild(
      { HOME: "", USERPROFILE: WIN_HOME, PROBE_HOME: WIN_HOME },
      `
const H = process.env.PROBE_HOME;
const p = (rest) => H + B + rest.split("/").join(B);
const q = (rest) => '"' + p(rest) + '"';
console.log(JSON.stringify({
  home: host.normalizeToolPath("~"),
  topic: host.memoryTargetOf(p(".dsh/memory/topics/a.md"))?.kind ?? null,
  rules: host.memoryTargetOf(p(".dsh/AGENTS.md"))?.kind ?? null,
  project: host.memoryTargetOf(p(".dsh/memory/projects/--C-Users-probe-code-demo--/MEMORY.md"))?.kind ?? null,
  caseTopic: host.memoryTargetOf(p(".DSH/MEMORY/TOPICS/a.md"))?.kind ?? null,
  bash: host.bashTouchesMemory("echo x >> " + q(".dsh/memory/topics/a b.md")),
  bashRead: host.bashTouchesMemory("cat " + q(".dsh/memory/topics/a.md") + " 2>/dev/null"),
  slug: host.slugOf(H + B + "code" + B + "demo"),
}));
`,
    ),
  );
  check(winHome.home === "C:/Users/probe", `win: 盘符 home 归一为正斜杠（实际 ${JSON.stringify(winHome.home)}）`);
  check(
    winHome.topic === "topic" && winHome.rules === "rules" && winHome.project === "project-index",
    "win: 盘符 + 反斜杠的真实工具路径全部归位",
  );
  check(process.platform === "linux" || winHome.caseTopic === "topic", "win: 盘符 home 下大小写不敏感匹配");
  check(winHome.bash === true && winHome.bashRead === false, "win: bash 守卫在反斜杠 + 空格路径下仍准确");
  check(winHome.slug === "--C-Users-probe-code-demo--", "win: 盘符 cwd 的 slug 不含非法字符（与 DSH projectKey 同形）");

  // ── Issue #2：DSH_HOME 跟随回归测试 ────────────────────────────────────────
  check(
    host.resolveDshHome({}, "/Users/u") === "/Users/u/.dsh",
    "dsh_home: 未设 DSH_HOME 回退 <HOME>/.dsh",
  );
  check(
    host.resolveDshHome({ DSH_HOME: "   " }, "/Users/u") === "/Users/u/.dsh",
    "dsh_home: 空白 DSH_HOME 视为未设置（不落到 cwd）",
  );
  check(
    host.resolveDshHome({ DSH_HOME: "~/custom-dsh" }, "/Users/u") === "/Users/u/custom-dsh",
    "dsh_home: 支持 ~/ 前缀展开",
  );
  check(
    host.resolveDshHome({ DSH_HOME: "D:\\dsh-data\\" }, "C:/Users/u") === "D:/dsh-data",
    "dsh_home: Windows 盘符 DSH_HOME 归一化为正斜杠并去尾斜杠",
  );

  const customDshRoot = mkdtempSync(join(tmpdir(), "dsh-memory-custom-home-"));
  const customUserHome = mkdtempSync(join(tmpdir(), "dsh-memory-user-home-"));
  try {
    const customRun = childJson(
      runChild(
        { HOME: customUserHome, USERPROFILE: customUserHome, DSH_HOME: customDshRoot },
        `
const { existsSync, readFileSync } = await import("node:fs");
const { Readable } = await import("node:stream");
const reqOf = (url, method = "GET", headers = {}, body = "") => {
  const s = Readable.from(body ? [Buffer.from(body)] : []);
  s.url = url;
  s.method = method;
  s.headers = headers;
  return s;
};
const call = async (url, method = "GET", headers = {}, body = "") => {
  let code = 0;
  let out = "";
  const res = {
    writeHead(c) { code = c; },
    end(b = "") { out += String(b); },
  };
  await host.handleRoute(reqOf(url, method, headers, body), res);
  return { code, json: JSON.parse(out) };
};
host.updateSettings({ maxChars: 12345 });
const settingsGet = await call("/dsh-memory/settings");
const rulesWrite = await call("/dsh-memory/write", "POST", { "x-dsh-memory": "1" }, JSON.stringify({ target: "rules", file: "AGENTS.md", text: "# custom dsh rules\\n" }));
const memWrite = await host.executeMemoryWrite({ action: "append", layer: "global", file: "dsh-home-test.md", content: "- [2026-06-01] custom DSH_HOME works" }, {});
console.log(JSON.stringify({
  dshHome: host.DSH_HOME,
  display: host.DSH_HOME_DISPLAY,
  settingsInCustom: existsSync(host.DSH_HOME + "/memory/settings.json"),
  settingsInDefault: existsSync(process.env.HOME + "/.dsh/memory/settings.json"),
  settingsDshHome: settingsGet.json.dshHome,
  rulesInCustom: existsSync(host.DSH_HOME + "/AGENTS.md") && readFileSync(host.DSH_HOME + "/AGENTS.md", "utf8").includes("custom dsh rules"),
  rulesInDefault: existsSync(process.env.HOME + "/.dsh/AGENTS.md"),
  rulesWriteOk: rulesWrite.code === 200 && rulesWrite.json.ok === true,
  memWriteOk: memWrite.ok === true && existsSync(host.DSH_HOME + "/memory/topics/dsh-home-test.md"),
  auditInCustom: existsSync(host.DSH_HOME + "/memory/audit.log"),
  targetCustomTopic: host.memoryTargetOf(host.DSH_HOME + "/memory/topics/a.md")?.kind ?? null,
  targetCustomRules: host.memoryTargetOf(host.DSH_HOME + "/AGENTS.md")?.kind ?? null,
  targetEnvVar: host.memoryTargetOf("$DSH_HOME/memory/topics/a.md")?.kind ?? null,
  targetWinEnvVar: host.memoryTargetOf("%DSH_HOME%\\\\memory\\\\topics\\\\a.md")?.kind ?? null,
  targetDefaultIgnored: host.memoryTargetOf(process.env.HOME + "/.dsh/memory/topics/a.md"),
  bashCustomEnv: host.bashTouchesMemory('echo x >> "$DSH_HOME/memory/topics/a.md"'),
  bashCustomRead: host.bashTouchesMemory('cat "$DSH_HOME/memory/topics/a.md" 2>/dev/null'),
  pointerMentionsCustom: host.MAPLESS_POINTER.includes(host.DSH_HOME + "/memory/topics"),
}));
`,
      ),
    );
    check(
      customRun.settingsInCustom === true && customRun.settingsInDefault === false,
      "dsh_home: settings.json 落在 DSH_HOME 下，不污染 ~/.dsh",
    );
    check(
      customRun.rulesWriteOk === true && customRun.rulesInCustom === true && customRun.rulesInDefault === false,
      "dsh_home: 面板编辑 AGENTS.md 落在 DSH_HOME/AGENTS.md 而非 ~/.dsh",
    );
    check(
      customRun.settingsDshHome === customRun.dshHome && customRun.pointerMentionsCustom === true,
      "dsh_home: /dsh-memory/settings 与提示词展示真实 DSH_HOME 路径",
    );
    check(
      customRun.memWriteOk === true && customRun.auditInCustom === true,
      "dsh_home: memory_write 与 audit.log 均落盘到 DSH_HOME/memory/",
    );
    check(
      customRun.targetCustomTopic === "topic" &&
        customRun.targetCustomRules === "rules" &&
        customRun.targetEnvVar === "topic" &&
        customRun.targetWinEnvVar === "topic" &&
        customRun.targetDefaultIgnored === null,
      "dsh_home: memoryTargetOf 精准识别 DSH_HOME 与 $DSH_HOME/%DSH_HOME%，且不再把旧 ~/.dsh 误判为记忆目录",
    );
    check(
      customRun.bashCustomEnv === true && customRun.bashCustomRead === false,
      "dsh_home: bash 写入守卫识别 $DSH_HOME 且不误伤只读命令",
    );

    const winDsh = childJson(
      runChild(
        { HOME: "", USERPROFILE: "C:\\Users\\probe", DSH_HOME: "D:\\dsh-data" },
        `
console.log(JSON.stringify({
  dshHome: host.DSH_HOME,
  topic: host.memoryTargetOf("D:\\\\dsh-data\\\\memory\\\\topics\\\\a.md")?.kind ?? null,
  rules: host.memoryTargetOf("D:\\\\dsh-data\\\\AGENTS.md")?.kind ?? null,
  oldHomeIgnored: host.memoryTargetOf("C:\\\\Users\\\\probe\\\\.dsh\\\\memory\\\\topics\\\\a.md"),
  bashWinEnv: host.bashTouchesMemory('echo x >> "%DSH_HOME%\\\\memory\\\\topics\\\\a.md"'),
}));
`,
      ),
    );
    check(
      winDsh.dshHome === "D:/dsh-data" &&
        winDsh.topic === "topic" &&
        winDsh.rules === "rules" &&
        winDsh.oldHomeIgnored === null &&
        winDsh.bashWinEnv === true,
      "dsh_home: Windows D:\\dsh-data 场景下全部路径与 %DSH_HOME% 守卫准确工作",
    );
  } finally {
    rmSync(customDshRoot, { recursive: true, force: true });
    rmSync(customUserHome, { recursive: true, force: true });
  }

  // ── Issue #3：client.js 多语言 i18n 与 DSH_HOME 面板展示回归测试 ────────────
  {
    const { ns, dictionaries } = clientExports.__locale ?? {};
    check(ns === "dsh-memory", "i18n: client 导出命名空间 dsh-memory");
    const zhKeys = Object.keys(dictionaries?.zh ?? {}).sort();
    const enKeys = Object.keys(dictionaries?.en ?? {}).sort();
    check(
      zhKeys.length > 40 && JSON.stringify(zhKeys) === JSON.stringify(enKeys),
      `i18n: zh 与 en 词典键集合完全对齐（共 ${zhKeys.length} 项）`,
    );
    const placeholdersOf = (str) => [...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    const badPlaceholders = zhKeys.filter(
      (k) => placeholdersOf(dictionaries.zh[k]) !== placeholdersOf(dictionaries.en[k]),
    );
    check(badPlaceholders.length === 0, `i18n: 所有词条占位符中英文一致（不一致：${badPlaceholders.join(",")}）`);
    const badChars = zhKeys.filter(
      (k) => /[\u200B\uFEFF]/.test(dictionaries.zh[k]) || /[\u200B\uFEFF]/.test(dictionaries.en[k]) || !dictionaries.zh[k] || !dictionaries.en[k],
    );
    check(badChars.length === 0, "i18n: 无空词条且不含零宽空格/BOM");

    // 模拟带 ctx.locale 的 DSH 客户端宿主：切换 zh <-> en
    let activeLocale = "zh";
    const registeredDicts = new Map();
    const localeListeners = new Set();
    let disposedCount = 0;
    const mockLocale = {
      register(namespace, map) {
        registeredDicts.set(namespace, map);
        return () => {
          registeredDicts.delete(namespace);
          disposedCount += 1;
        };
      },
      bind(namespace) {
        return (key, params) => {
          const dict = registeredDicts.get(namespace)?.[activeLocale] ?? registeredDicts.get(namespace)?.en ?? {};
          const tpl = dict[key] ?? key;
          if (!params) return tpl;
          return String(tpl).replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
        };
      },
      subscribe(fn) {
        localeListeners.add(fn);
        return () => localeListeners.delete(fn);
      },
      setLocale(next) {
        activeLocale = next;
        localeListeners.forEach((fn) => fn());
      },
    };

    const prevFetch = globalThis.fetch;
    const prevWindow = globalThis.window;
    const i18nRegs = [];
    const cleanups = [];
    const i18nReact = makeReact();
    globalThis.fetch = (url) => {
      const s = String(url);
      if (s.includes("/settings")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ok: true, value: { ...store, turnTail: true }, projects: [SLUG], dshHome: "D:/dsh-data" }),
        });
      }
      if (s.includes("/activity")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              ok: true,
              activity: {
                reads: [{ tool: "memory_search", path: "D:/dsh-data/memory", kind: "search", label: "记忆检索" }],
                writes: [{ tool: "write", path: "D:/dsh-data/memory/topics/demo.md", kind: "topic", label: "demo" }],
              },
            }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, files: [] }) });
    };
    globalThis.window = {
      __ModuleLoader__: {
        load: ({ factory }) => {
          const mod = factory((spec) => {
            if (spec === "react") return i18nReact;
            throw new Error("unexpected require " + spec);
          });
          mod.apply({
            locale: mockLocale,
            slots: { inject: (_s, fn) => fn(), register: (o, C) => i18nRegs.push({ o, C }) },
            effect: (fn) => { const d = fn(); if (typeof d === "function") cleanups.push(d); },
          });
        },
      },
    };
    try {
      new Function(readFileSync(new URL("../client.js", import.meta.url), "utf8"))();
      await tick();

      check(registeredDicts.has("dsh-memory"), "i18n: apply 时向 ctx.locale 注册 dsh-memory 词典");
      check(
        i18nRegs[0]?.o.locale === "dsh-memory" && typeof i18nRegs[0]?.o.label === "function",
        "i18n: settings.section 带 locale 声明且 label 为响应式 thunk",
      );
      check(i18nRegs[1]?.o.locale === "dsh-memory", "i18n: turnTail 插槽带 locale 声明");
      check(i18nRegs[0].o.label() === "记忆", "i18n: zh 下导航 label 返回「记忆」");

      mockLocale.setLocale("en");
      check(i18nRegs[0].o.label() === "Memory", "i18n: 切到 en 后导航 label 返回 Memory");

      i18nReact.__reset();
      const enPane = resolve(i18nRegs[0].C({ t: mockLocale.bind("dsh-memory") }));
      const enStrings = [];
      collect(enPane, (n) => { for (const c of n.children ?? []) if (typeof c === "string") enStrings.push(c); });
      check(
        enStrings.includes("Memory") &&
          enStrings.includes("Global rules") &&
          enStrings.includes("Global memory") &&
          enStrings.includes("Project layer (per workspace)") &&
          enStrings.includes("Injection mode") &&
          enStrings.includes("Write / read hooks"),
        "i18n: en 模式下设置面板标题与所有分组均为英文",
      );
      check(
        enStrings.some((s) => s.includes("D:/dsh-data/AGENTS.md")) &&
          enStrings.some((s) => s.includes("D:/dsh-data/memory/settings.json")) &&
          !enStrings.some((s) => s.includes("settings.yaml")),
        "i18n + dsh_home: 面板显示自定义 DSH_HOME 路径，且页脚已修正为 settings.json（无过时 settings.yaml）",
      );

      const tailReact = makeReact();
      let effectIdx = 0;
      const ranEffects = new Set();
      const origReset = tailReact.__reset;
      tailReact.__reset = () => { effectIdx = 0; origReset(); };
      tailReact.useEffect = (fn) => {
        const idx = effectIdx++;
        if (ranEffects.has(idx)) return;
        ranEffects.add(idx);
        try { fn(); } catch { /* noop */ }
      };
      let tailComp = null;
      globalThis.window = {
        __ModuleLoader__: {
          load: ({ factory }) => {
            const mod = factory((spec) => (spec === "react" ? tailReact : null));
            const localRegs = [];
            mod.apply({
              locale: mockLocale,
              slots: { inject: (_s, fn) => fn(), register: (o, C) => localRegs.push({ o, C }) },
              effect: () => {},
            });
            tailComp = localRegs[1].C;
          },
        },
      };
      new Function(readFileSync(new URL("../client.js", import.meta.url), "utf8"))();
      await tick();
      tailReact.__reset();
      tailComp({ turn: { status: "closed", turn: 1 }, sessionId: "s1", seq: 1, t: mockLocale.bind("dsh-memory") });
      await tick();
      tailReact.__reset();
      const enTail = resolve(tailComp({ turn: { status: "closed", turn: 1 }, sessionId: "s1", seq: 1, t: mockLocale.bind("dsh-memory") }));
      const enTailStrings = [];
      collect(enTail, (n) => { for (const c of n.children ?? []) if (typeof c === "string") enTailStrings.push(c); });
      check(
        enTailStrings.includes("Turn memory") && enTailStrings.includes("Read 1") && enTailStrings.includes("Wrote 1"),
        "i18n: en 模式下回合记忆栏显示英文摘要（Turn memory / Read 1 / Wrote 1）",
      );
      const tailBtn = collect(enTail, hasClass("dm-turntail-bar"))[0];
      tailBtn?.props?.onClick?.();
      tailReact.__reset();
      const enTailOpen = resolve(tailComp({ turn: { status: "closed", turn: 1 }, sessionId: "s1", seq: 1, t: mockLocale.bind("dsh-memory") }));
      const enTailOpenStrings = [];
      collect(enTailOpen, (n) => { for (const c of n.children ?? []) if (typeof c === "string") enTailOpenStrings.push(c); });
      check(
        enTailOpenStrings.includes("Read") && enTailOpenStrings.includes("Write") && enTailOpenStrings.includes("Memory search"),
        "i18n: en 模式下回合记忆栏展开后显示 Read / Write / Memory search",
      );

      for (const fn of cleanups) fn();
      check(disposedCount >= 1 && !registeredDicts.has("dsh-memory"), "i18n: effect 卸载时释放词典注册");
      check(
        enStrings.includes("Prompt & tool language") && enStrings.includes("Follow DSH language (default)"),
        "i18n: en 模式下设置面板渲染提示词语言三态开关",
      );

      // 回归（DSH 0.3.0-rc.2 Cordis 严格 inject 守卫）：inject 仅声明 ["slots"]，直接读 ctx.locale 必须抛错。
      // ① 宿主已注册 locale：必须经 ctx.get("locale") 拿到服务，绝不触发 ctx.locale getter
      const strictRegs = [];
      const strictCleanups = [];
      let strictErr = null;
      activeLocale = "en";
      globalThis.window = {
        __ModuleLoader__: {
          load: ({ factory }) => {
            const mod = factory((spec) => {
              if (spec === "react") return i18nReact;
              throw new Error("unexpected require " + spec);
            });
            const strictCtx = {
              get locale() {
                throw new Error('cannot get property "locale" without inject');
              },
              get(name) {
                return name === "locale" ? mockLocale : undefined;
              },
              slots: { inject: (_s, fn) => fn(), register: (o, C) => strictRegs.push({ o, C }) },
              effect: (fn) => { const d = fn(); if (typeof d === "function") strictCleanups.push(d); },
            };
            try {
              mod.apply(strictCtx);
            } catch (err) {
              strictErr = err;
            }
          },
        },
      };
      new Function(readFileSync(new URL("../client.js", import.meta.url), "utf8"))();
      check(strictErr === null, `i18n-cordis: 严格 inject 守卫下 apply 不抛错（实际 ${strictErr?.message ?? "ok"}）`);
      check(
        strictRegs.length === 2 &&
          strictRegs[0].o.name === "settings.section" &&
          strictRegs[0].o.locale === "dsh-memory" &&
          strictRegs[0].o.label() === "Memory" &&
          strictRegs[1].o.name === "conversation.chat.turnTail" &&
          strictRegs[1].o.locale === "dsh-memory",
        "i18n-cordis: 经 ctx.get('locale') 正常注册 settings.section 与 turnTail 并输出英文标题",
      );
      for (const fn of strictCleanups) fn();

      // ② 宿主尚无 locale（ctx.get("locale") 返回 undefined）：绝不回退读 ctx.locale，面板仍正常注册；延迟 inject 后再附着
      const deferredRegs = [];
      const deferredCleanups = [];
      let deferredInjectCb = null;
      let deferredErr = null;
      globalThis.window = {
        __ModuleLoader__: {
          load: ({ factory }) => {
            const mod = factory((spec) => {
              if (spec === "react") return i18nReact;
              throw new Error("unexpected require " + spec);
            });
            const strictNoLocaleCtx = {
              get locale() {
                throw new Error('cannot get property "locale" without inject');
              },
              get() {
                return undefined;
              },
              inject(deps, fn) {
                if (Array.isArray(deps) && deps.includes("locale")) deferredInjectCb = fn;
              },
              slots: { inject: (_s, fn) => fn(), register: (o, C) => deferredRegs.push({ o, C }) },
              effect: (fn) => { const d = fn(); if (typeof d === "function") deferredCleanups.push(d); },
            };
            try {
              mod.apply(strictNoLocaleCtx);
            } catch (err) {
              deferredErr = err;
            }
          },
        },
      };
      new Function(readFileSync(new URL("../client.js", import.meta.url), "utf8"))();
      check(deferredErr === null, `i18n-cordis: ctx.get('locale') 返回 undefined 时绝不回退读 ctx.locale（实际 ${deferredErr?.message ?? "ok"}）`);
      check(
        deferredRegs.length === 2 &&
          deferredRegs[0].o.name === "settings.section" &&
          deferredRegs[0].o.label === "记忆" &&
          deferredRegs[1].o.name === "conversation.chat.turnTail",
        "i18n-cordis: 无同步 locale 时面板与回合记忆栏正常降级注册",
      );
      check(typeof deferredInjectCb === "function", "i18n-cordis: 无同步 locale 时挂上延迟 ctx.inject(['locale'])");
      deferredInjectCb({
        get locale() {
          throw new Error('cannot get property "locale" without inject');
        },
        get(name) {
          return name === "locale" ? mockLocale : undefined;
        },
        effect: (fn) => { const d = fn(); if (typeof d === "function") deferredCleanups.push(d); },
      });
      check(registeredDicts.has("dsh-memory"), "i18n-cordis: 延迟 inject 回调触发后成功注册 dsh-memory 词典");
      for (const fn of deferredCleanups) fn();
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.window = prevWindow;
    }

    // ── 服务端提示词、工具描述、钩子与检索输出双语回归测试 ────────────────────
    check(host.normalizePromptLocale("en") === "en" && host.normalizePromptLocale("zh") === "zh" && host.normalizePromptLocale("bad") === "auto", "i18n-host: normalizePromptLocale 归一化正确");
    check(host.resolvePromptLocale({ promptLocale: "en" }) === "en", "i18n-host: 显式 promptLocale=en 生效");
    check(host.resolvePromptLocale({ promptLocale: "zh" }) === "zh", "i18n-host: 显式 promptLocale=zh 生效");

    const enDefs = host.buildToolDefinitions("en");
    const zhDefs = host.buildToolDefinitions("zh");
    check(
      enDefs.memorySearch.description.includes("Search long-term memory") &&
        enDefs.memoryWrite.description.includes("Write or update entries in long-term memory") &&
        zhDefs.memorySearch.description.includes("按相关度检索长期记忆"),
      "i18n-host: memory_search 与 memory_write 工具描述中英文齐备",
    );

    check(
      host.maplessPointer("en").includes("Global memory") && host.disciplineBlock("map", "en").includes("Memory discipline"),
      "i18n-host: mapless 指针块与纪律块支持英文输出",
    );

    const enWriteRes = host.formatMemoryWriteResult({ ok: true, path: `${HOME}/.dsh/memory/topics/demo.md`, action: "append", added: 1, removed: 0, bytes: 42, changed: true, notes: [] }, "en");
    check(enWriteRes.startsWith("Memory saved: "), "i18n-host: memory_write 英文渲染以 Memory saved: 开头");
    const enRuleDeny = host.runWriteRules({ target: { kind: "plugin-internal" } }, "en");
    check(enRuleDeny.decision === "deny" && enRuleDeny.reason.includes("internal plugin file"), "i18n-host: write-guard 规则拒绝支持英文");

    // 端到端验证：cordis.patch.yml 含 locale.preference: en（及 pt-BR）时，auto 模式自动输出英文提示词与英文工具定义，并支持热切语言
    const i18nDshRoot = mkdtempSync(join(tmpdir(), "dsh-memory-i18n-host-"));
    try {
      const i18nChild = childJson(
        runChild(
          { HOME, DSH_HOME: i18nDshRoot },
          `
const { mkdirSync, writeFileSync } = await import("node:fs");
mkdirSync(host.DSH_HOME + "/memory/topics", { recursive: true });
writeFileSync(host.DSH_HOME + "/cordis.patch.yml", "locale:\\n  preference: en\\n");
writeFileSync(
  host.DSH_HOME + "/memory/topics/demo.md",
  "<!-- Demo Topic · alpha, beta -->\\n" + Array.from({ length: 15 }, (_, i) => "- [2026-06-01] fact number " + i).join("\\n") + "\\n",
);
let sectionFn = null;
const registeredTools = [];
let disposedTools = 0;
let livePref = "en";
const listeners = new Map();
host.apply({
  inject: (deps, fn) => {
    if (deps.includes("settings")) {
      fn({ settings: { describe: () => [{ ns: "locale", value: { preference: livePref } }] } });
    }
    if (deps.includes("tools")) {
      fn({
        tools: {
          register: (def) => {
            registeredTools.push({ name: def.name, description: def.description });
            return () => { disposedTools += 1; };
          },
        },
      });
    }
  },
  effect: (fn) => fn(),
  on: (event, fn) => { listeners.set(event, fn); return () => {}; },
  systemPrompt: { section: (s) => { sectionFn = s.text; return () => {}; } },
});
const mapPrompt = sectionFn({});
host.updateSettings({ injectMode: "mapless" });
const maplessPrompt = sectionFn({});
host.updateSettings({ injectMode: "index" });
const indexPrompt = sectionFn({});
const searchEn = host.formatSearchResults(host.searchMemory("fact number 1", { cwd: "" }));
// 热切换到 zh：settings/document-updated 触发工具重注册为中文
livePref = "zh";
listeners.get("settings/document-updated")?.("locale");
const zhPrompt = sectionFn({});
// 切到 pt-BR（非中文语言）应自动映射为 en
livePref = "pt-BR";
listeners.get("settings/document-updated")?.("locale");
const ptResolved = host.resolvePromptLocale();
console.log(JSON.stringify({
  mapHasEnHeader: mapPrompt.includes("Global memory") && mapPrompt.includes("Map mode.") && mapPrompt.includes("Keywords:") && mapPrompt.includes("Memory discipline"),
  mapNoZhHeader: !mapPrompt.includes("地图模式") && !mapPrompt.includes("记忆纪律"),
  maplessHasEn: maplessPrompt.includes("Global memory (local") && maplessPrompt.includes("[Search first]"),
  indexHasEn: indexPrompt.includes("Index mode.") && indexPrompt.includes("Layer:"),
  searchHasEn: searchEn.includes("memory_search:") && searchEn.includes("hits"),
  initialToolEn: registeredTools[0]?.description?.includes("Search long-term memory") === true,
  hotSwitchedToZh: disposedTools >= 2 && registeredTools.some((t) => t.name === "memory_search" && t.description.includes("按相关度检索长期记忆")),
  zhPromptRestored: zhPrompt.includes("全局记忆") && zhPrompt.includes("记忆纪律"),
  ptMapsToEn: ptResolved === "en",
}));
`,
        ),
      );
      check(i18nChild.mapHasEnHeader === true && i18nChild.mapNoZhHeader === true, "i18n-host: locale.preference=en 时 map 档注入全英文地图与英文纪律块");
      check(i18nChild.maplessHasEn === true && i18nChild.indexHasEn === true, "i18n-host: mapless 与 index 档同步输出英文指针/索引");
      check(i18nChild.searchHasEn === true, "i18n-host: memory_search 结果格式化跟随输出英文");
      check(i18nChild.initialToolEn === true, "i18n-host: 启动时按 locale.preference=en 注册英文工具描述");
      check(i18nChild.hotSwitchedToZh === true && i18nChild.zhPromptRestored === true, "i18n-host: DSH 语言热切换到 zh 时工具与提示词实时切回中文");
      check(i18nChild.ptMapsToEn === true, "i18n-host: 非中文语言（如 pt-BR）自动回退到 en 提示词");
    } finally {
      rmSync(i18nDshRoot, { recursive: true, force: true });
    }
  }
}

console.log("dsh-memory probe — two-layer memory + rules, viewable & editable");
console.log("─".repeat(72));
for (const { ok, label } of results) console.log(`  ${ok ? "✅" : "❌"} ${label}`);
const failed = results.filter((r) => !r.ok).length;
console.log("─".repeat(72));
console.log(`${results.length - failed} passed, ${failed} failed  (isolated HOME: ${HOME})`);
process.exit(failed === 0 ? 0 : 1);
