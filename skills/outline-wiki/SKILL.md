---
name: outline-wiki
description: >-
  OpenClaw outline-wiki 知识库原生插件. 提供两条调用路径:
  1) OpenClaw 原生工具（named tool）: 15 个独立 named tool (`outline_doc_*` / `outline_search_query` / `outline_collection_*` / `outline_attachment_upload` / `outline_rev_log`)
  2) outline-tool CLI（同一 handler 代码, env-first）: 非 OpenClaw 原生 agent 如 codex / 任意 shell / 沙箱会话, 不依赖 OpenClaw, 方法名与原生工具 100% 对齐: `outline_*` 全名或短 category.method 均可用
  15 个 method, 4 个 category: doc / search / collection / attachment. 当用户说"找 outline 上 XXX 文档"、"读一下 wiki 上的 XXX"、"在 outline 上写一篇 XXX"、"改一下 outline 上 XXX 文档"、"删一下 outline 上的 XXX"、"归档 XXX"、"在 outline 上传一张图片"、"看 outline 文档的修改记录"时触发.
metadata:
  {
    "openclaw": { "emoji": "📚" },
  }
---

# Outline Wiki Plugin Skill

> 本插件提供两条 Outline 调用路径:
>
> - **OpenClaw 原生工具（named tool）路径 (路径 A)**: OpenClaw 原生 agent 调 15 个 named tool, 通过 `@cereb/outline-wiki-openclaw-plugin` 暴露.
> - **outline-tool CLI 路径 (路径 B)**: 与路径 A 同一份 handler 代码, env-first (优先读 env, 缺则回落 `~/.openclaw/openclaw.json`); 非 OpenClaw 原生 agent (codex 等, 无原生工具暴露) / 终端 / CI 调 `outline-tool` 二进制 (不依赖 OpenClaw).
>
> 两者功能完全相同, 走哪条取决于调用方上下文. 方法名 100% 对齐.
> ⚠️ **沙箱会话走路径 B (outline-tool CLI)**; 网关内 OpenClaw 原生 agent 走路径 A (原生工具 / named tool).

---

## 调用形态

### 1) OpenClaw 原生工具（named tool） (路径 A, agent 默认)

每个 method 是一个独立的 named tool, 参数直接是 method 的 args (flat object). 15 个 tool 列表见下表.

**例**:
```
outline_doc_list { limit: 5 }
outline_search_query { query: "redis sentinel", limit: 10 }
outline_doc_get { id: "<doc-uuid>" }
outline_doc_create { title: "...", text: "...", collectionId: "<uuid>", publish: true }
outline_doc_update { id: "<doc-uuid>", text: "...", editMode: "replace" }
# 定点编辑 (最省 token — 调用方只发要改的那段; 必须带 findText):
outline_doc_update { id: "<doc-uuid>", text: "新内容", editMode: "patch", findText: "旧内容" }
# 追加章节:
outline_doc_update { id: "<doc-uuid>", text: "\n## 新章节\n...", editMode: "append" }
outline_doc_move { id: "<doc-uuid>", collectionId: "<target-uuid>", parentDocumentId: "<parent-uuid>" }
outline_attachment_upload { name: "x.png", url: "<public-url>", documentId: "<doc-uuid>", preset: "documentAttachment" }
outline_rev_log { documentId: "<doc-uuid>", limit: 5 }
```

### 2) outline-tool CLI (路径 B — 非 OpenClaw 原生 agent 如 codex / 终端 / CI / 沙箱会话; 同一 handler 代码, env-first)

**方法名与原生工具（named tool）100% 对齐**: `outline_*` 全名 (原生工具名) 或短 `category.method` 都接受, 参数与原生工具完全一致:
```bash
outline-tool outline_doc_list '{"limit":2}'
outline-tool outline_doc_get '{"id":"..."}'
outline-tool outline_search_query '{"query":"redis sentinel"}'
outline-tool outline_rev_log '{"documentId":"...","limit":5}'
outline-tool outline_attachment_upload '{"name":"x.png","url":"https://...","preset":"documentAttachment"}'
# 短名同样可用 (向后兼容):
outline-tool doc.list '{"limit":2}'
outline-tool doc.get '{"id":"..."}'
outline-tool search.query '{"query":"redis sentinel"}'
outline-tool doc.rev_log '{"documentId":"...","limit":5}'
outline-tool attachment.upload '{"name":"x.png","url":"https://...","preset":"documentAttachment"}'
# --help 打印方法列表
outline-tool --help
```
退出码: `0`=ok, `2`=JSON 解析错, `3`=dispatch 错, `4`=shape 错, `5`=业务错误.

> ⚠️ 方法名必须用原生工具名 (`outline_*`) 或短名 (`category.method`), 两者都能直接调用. CLI 只有 15 个方法, 与原生工具一一对应.

---

## 参数类型归一化 (CP-3752 / CP-3768, v0.5.6+)

> **参数类型宽松化**: ID 类参数和分页参数不再被 schema 层类型卡死. 两条调用路径 (OpenClaw 原生 tool / `outline-tool` CLI) 行为完全一致.

| 参数类别 | 涉及参数 | 接受的类型 | 归一化 / 边界行为 |
|---|---|---|---|
| **ID 类** | `id`, `collectionId`, `parentDocumentId`, `documentId` | string **或** integer | 统一 trim 后按 string 发出 (`12345` → `"12345"`); **对象 / 数组 / 布尔 / null / 非整数数字一律拒绝** (明确报错, 绝不静默 `String()` 化) |
| **分页类** | `limit`, `offset` | number **或** 数字字符串 (`"10"` / `" 10 "`) | 超过 Outline API 上限的 `limit` **clamp** 到 100 (不报错); `outline_rev_log.limit` clamp 到 20; 非整数 / 低于下限 (limit < 1, offset < 0) 拒绝; **非数字字符串 (如 `"abc"`) 拒绝** (CP-3768 起不再回落默认值 — 见下方说明) |
| **内容类** | `title`, `text`, `query`, `url`, `path`, `name`, `changelog`, `findText` | **仅 string** | 保持严格 — 传对象 / 数组一律拒绝. `text` / `findText` 逐字节不变 (CP-3689 patch 护栏依赖这一点) |

**注意**: 本插件**没有数组类参数** (`Type.Array` 0 处), 所以「数组成员项归一化」一项为 N/A.

### 注册 schema 形态 (CP-3768, v0.5.6+)

ID 类与分页类参数在**注册 schema** 里声明为 JSON Schema 的 **type 数组** (`"type": ["string", "integer"]` / `"type": ["integer", "string"]`), 而不是 union 关键字.

**为什么**: DeepSeek provider 的 tool-compat hook 把 union 关键字列为不支持, 会把 union **压平到第一个分支** (`selected = nonNullVariants[0]`). 压平后的 schema 同时是**模型可见签名**和 **tool_call 入参校验**的依据 — 所以 union 形态下 `id` 只剩 string、`limit` 只剩 number, agent 传数字 / 数字字符串照样被 schema 拒. type 数组形态不带 union 关键字, 能原样穿过该 hook, 模型看到的就是 `string | integer`.

**对调用方的影响**: 接受的类型集合**完全没变**, 只是**校验所在的位置**从 schema 层挪到了 handler 层.

- `limit` / `offset` 的取值范围 (正整数 / 非负整数) 与数字字符串的格式, 现在由 handler (`src/param-normalize.ts`) 校验 — 报错信息是插件自己的错误, 不是 schema 层的 `Invalid arguments`.
- 因此 **非数字字符串 (`"abc"`) 现在会被明确拒绝**, 不再静默回落默认值 (`limit` → 25). 这是与 v0.5.5 的唯一行为差异: 该值在旧 schema 层同样被拒 (旧 schema 的字符串分支带 numeric pattern), 只是拒绝的位置不同.
- 两条调用路径 (原生工具 named tool / CLI) 共享同一份 handler 实现, 拒绝行为完全一致.

---

## 15 个 named tool 速查

| Tool 名 | Outline method | 用途 | 必填参数 | 常用选填 |
|---|---|---|---|---|
| `outline_doc_list` | `documents.list` | 列文档 (返回**裁剪版**, 仅 metadata, 不含 markdown 正文 — 见下文「返回格式裁剪」) | — | `limit`, `offset`, `collectionId`, `query` |
| `outline_doc_get` | `documents.info` | 单文档 + metadata + markdown 正文 (单调用) | `id` | — |
| `outline_doc_create` | `documents.create` | 创建文档 (publish=true 默认). **返回裁剪** (CP-2379 + CP-2395): 不回 `document.text` 全文, 只回 nav metadata + summary; `request` 字段也裁剪为 `{title}` (不回 input body 全文) | `title`, `text`, `collectionId` (可走 cfg `defaultCollectionId`) | `publish`, `parentDocumentId` (挂到父文档下) |
| `outline_doc_update` | `documents.update` | 更新 text / title. `editMode` 控制 `text` 怎么落地 — `replace` (默认, 整篇覆盖) / `append` (末尾追加) / `prepend` (开头追加) / `patch` (定点替换, 必须带 `findText`). **拒绝** `parentDocumentId` 入参 (server silent drop, use `outline_doc_move` to reparent). **返回裁剪** (CP-2379 + CP-2395): 不回 `document.text` 全文, 只回 nav metadata + summary; `request` 字段也裁剪为 `{id[, title]}` (不回 input body 全文, 含严格错误路径) | `id` + (`text` / `title` 之一) | `editMode`, `findText` (patch 必填), `publish`, `changelog` |
| `outline_doc_delete` | `documents.delete` | trash (default) / 硬删 (`permanent: true`) | `id` | `permanent` |
| `outline_doc_archive` | `documents.archive` | 归档 (admin 可读, 可 restore) | `id` | — |
| `outline_doc_restore` | `documents.restore` | 从 archive 恢复 | `id` | — |
| `outline_doc_move` | `documents.move` | 移到其他 collection (可同时 reparent) | `id`, `collectionId` | `parentDocumentId` (在 collection 内 reparent 到某个父文档) |
| `outline_search_query` | `documents.search` | 全文搜索文档. **返回裁剪**: 每条 hit 的 `document.text` 已剥离, 仅保留 ranking + context + nav metadata (id/title/url/urlId/collectionId/updatedAt) | `query` | `limit`, `offset`, `collectionId` |
| `outline_collection_list` | `collections.list` | 列所有 collection | — | `limit`, `offset` |
| `outline_collection_documents` | `collections.documents` | 列 collection 下文档 (含 children 结构) | `id` (collection id) | `limit`, `offset` |
| `outline_collection_create` | `collections.create` | 新建 collection (permission 默认 `read_write`, sharing 默认 true) | `name` | `description`, `icon`, `color`, `permission`, `sharing` |
| `outline_collection_update` | `collections.update` | 改 collection 字段 | `id` + (name/description/icon/color/permission/sharing 至少一项) | — |
| `outline_attachment_upload` | `attachments.create` / `attachments.createFromUrl` | URL 模式 (server-side fetch) / 本地文件模式 (S3 预签 POST) | `name` + (`url` 或 `path`) | `contentType`, `size`, `documentId`, `preset` |
| `outline_rev_log` | `revisions.list` | 文档修改记录 (name / timestamp / author, 不含正文) | `documentId` | `limit` (default 5, max 20) |

---

## 返回格式裁剪 (CP-2379 + CP-2395)

> **从 master @ 6ca0328 之后生效**: 4 个高频 handler (`outline_search_query` / `outline_doc_list` / `outline_doc_create` / `outline_doc_update`) 不再在响应里回显 markdown 正文 (`text` 字段). 这是 planner token 优化 (toolResult 占单任务 token 消耗的 77-86% — 详见 CP-2378).
>
> **CP-2395 补充**: `outline_doc_create` / `outline_doc_update` 的 `request` 字段也从「回显 input args 全文」裁剪为 nav 级别 (`{title}` / `{id, title}`) — 与 CP-2383 jira 插件回声裁剪保持一致, agent 刚把 body 发进来, 不需要再回.

**裁剪范围**:
- `outline_search_query` 返回的每条 hit: `document.text` 剥离, **保留** `ranking` / `context` (已是 snippet) + 内部 `document` 裁剪为 nav 元数据 (`id` / `title` / `url` / `urlId` / `collectionId` / `updatedAt`)
- `outline_doc_list` 返回的每篇 doc: `text` 剥离, 仅保留 nav 元数据 (`id` / `title` / `url` / `urlId` / `collectionId` / `updatedAt`)
- `outline_doc_create` 返回:
  - `request`: 裁剪为 `{title}` (仅 nav 级别 breadcrumb, 不回显 `text` / `collectionId` / `publish` / `parentDocumentId`)
  - `document`: 裁剪为 nav 元数据 (`id` / `title` / `url` / `urlId` / `collectionId` / `updatedAt`) — agent 刚把 body 发进来, 不需要再回
  - `summary`: 完整保留 (`id` / `title` / `url` / `urlId` / `revision` / `publishedAt`) — 用于导航
- `outline_doc_update` 返回:
  - `request`: 裁剪为 `{id}` / `{id, title}` (按调用方实际传入的字段; 不回显 `text` / `editMode` / `publish` / `changelog` / `strictChangelog`)
  - `document`: 裁剪为 nav 元数据 (同上)
  - `summary`: 完整保留 (`id` / `title` / `url` / `urlId` / `revision` / `updatedAt`) — 用于导航
  - 严格错误路径 (`strictChangelog=true` + changelog 写失败): 同样裁剪 `request` / `document`, 不回显 markdown body

**为什么裁剪**:
- 实测单次 `outline_search_query limit=3` 命中 3 篇 doc, 每篇 text 10k+ 字符, toolResult **~50k 字符**. 裁剪后 ~1k 字符量级.
- `outline_doc_create` / `outline_doc_update` 的「input body 全文回显」是同样量级的 token 黑洞 — agent 刚发出去的 markdown 又被原样打回来, 等于把整篇 body 在 toolResult 里再贴一遍. 裁掉 `request.text` 直接干掉这部分冗余.
- `outline_doc_get` 全文读取**不受影响** — 仍是 metadata + markdown 正文 (单调用 `documents.info`), 这是「读正文」的合法路径.
- CLI (`outline-tool`) 共享同一份 trim helper (`src/cli.ts` 的 `trimDocBody` / `trimSearchHit` / `trimCreateRequest` / `trimUpdateRequest`), 两条路径响应 byte-for-byte 一致 (CP-2060 parity).

**调用方影响**:
- 拿到 hit id 后, 想读正文就调 `outline_doc_get {id}` (一次往返拿 metadata + body).
- 不需要正文就别调 (列表/搜索就够了 — nav 元数据足够做 find + open).
- `outline_doc_create` / `outline_doc_update` 后想确认调用本身, 用 `summary` (`id` / `revision`) 就够了, 不依赖 `request` 字段回显.

**反断言 (回归保护)**:
- `tests/response-trim.test.ts`: 19 条 case 断言裁剪后 **任何** 路径下都不带 `text` (含 `request` / `document`), 原生工具 ↔ CLI byte-for-byte 一致; `outline_doc_get` 不变 (仍带 text).
- `tests/doc-create.test.ts` / `tests/doc-update.test.ts`: 断言 `request` 仅含 `{title}` / `{id, title}`, 不含 `text` (含严格错误路径).
- `tests/cli-vs-mcp-parity.test.ts`: CP-2060 parity contract 覆盖 `request` 字段.

---

## 常见场景

### 场景 1: 找 + 读文档

```
1. outline_collection_list {limit:30}               # 先看有哪些 collection
2. outline_doc_list {collectionId: "...", query: "..."}  # 在指定 collection 搜
3. outline_doc_get {id: "..."}                       # 拿到完整 markdown 正文
```

### 场景 2: 写新文档

```
1. outline_collection_list {}                       # 找目标 collection 的 id
2. outline_doc_create {
     title: "...",
     text: "# ..." (注意: 正文从 ## 开始, 不写 # 标题行),
     collectionId: "...",
     publish: true                                  # 默认 true, 可省略
   }
```

### 场景 3: 修改已有文档

**4 种 editMode** (Outline 共享 `TextEditMode`, 服务端原生 4 值; plugin 完全透传):

| editMode | 语义 | 必填参数 | token 开销 | 何时用 |
|---|---|---|---|---|
| `replace` (默认) | 整篇覆盖为 `text` | `text` | 最大 — 调用方需发整篇正文, 服务端回声再裁剪 (CP-2379) | 整篇重写 / 首次创建后微调 |
| `append` | `text` 追加到正文末尾 | `text` | 小 — 只发增量 | 在文档末尾加新章节 / 列表 |
| `prepend` | `text` 插入到正文开头 | `text` | 小 — 只发增量 | 在文档顶部加 banner / 元信息 |
| `patch` | 在正文中找到 `findText` 一次性替换为 `text` | `text` + **`findText`** | 最小 — 只发改动的子串 + 锚点 | 大文档里改一行 / 修一处 typo / 改一段描述 |

**patch 必填 + 服务端 fail-loud (绝不静默整篇 replace)**:
- 缺 `findText` → 服务端返 `400 validation_error: findText is required when using patch editMode`
- `findText` 未命中 → 服务端返 `404 not_found` (实测 dev wiki, 2026-09-19)
- **绝不会**退化成整篇 replace — plugin 也只是透传, 不做 fallback

**调用模式推荐**:
```
1. outline_doc_get {id: "..."}                      # 拿当前内容, 选好锚点子串
2. (基于 text 改, ⚠️ 去掉首行 # 标题 - 见避坑 1)
3a. 改全文: outline_doc_update {id, text, editMode: "replace"}
3b. 加章节: outline_doc_update {id, text: "\n## 新章节...", editMode: "append"}
3c. 改一处: outline_doc_update {id, text: "new", editMode: "patch", findText: "old"}
```

**已废弃**: 旧版的 boolean `append: true` flag 不再接受 — 改用 `editMode: "append"` (Outline shared type 早就不带这个 flag, 老 flag 自动转 `editMode=append` 的兼容层已移除).

### 场景 4: 批量浏览一个 collection 的文档树

```
1. outline_collection_list {limit:30}                          # 找 collection id
2. outline_collection_documents {id: "<collection-id>"}        # 列出该 collection 下所有文档
3. 拿到目标文档的 id 后, outline_doc_get 读正文
```

### 场景 5: 全文搜索文档

```
1. outline_search_query {query: "redis sentinel", limit: 10}  # 全文搜
2. 拿到 doc id 后 outline_doc_get 读正文
```

### 场景 6: 文档管理 (delete / archive / move)

```
1. outline_doc_delete {id: "<doc-id>"}                              # 软删 -> 30 天可恢复
2. outline_doc_delete {id: "<doc-id>", permanent: true}            # 硬删 (前提: 文档已在 trash)
3. outline_doc_archive {id: "<doc-id>"}                            # 归档 (admin 可读)
4. outline_doc_restore {id: "<doc-id>"}                            # 恢复
5. outline_doc_move {id: "<doc-id>", collectionId: "<target>"}     # 移到其他 collection
5b. outline_doc_move {id: "<doc-id>", collectionId: "<target>",    # 跨/同 collection reparent
                            parentDocumentId: "<parent-uuid>"}
```

⚠️ **不要用 `outline_doc_update` 改 `parentDocumentId`** — 0.3.1 fail-fast 会返错指向 `outline_doc_move`.

### 场景 7: 上传附件 (截图 / 图片)

**URL 模式 (推荐, 一行搞定)**: 适合公开可访问的图片.
```
outline_attachment_upload {
  name: "screenshot.png",
  url: "<公开可访问的图片 URL>",
  documentId: "<doc-id>",
  preset: "documentAttachment"
}
```

**本地文件模式 (S3 预签 POST)**: 适合本地文件, 需要 outline 是现代版 (走 S3 预签 POST).
```
outline_attachment_upload {
  name: "screenshot.png",
  path: "/abs/path/to/screenshot.png",
  contentType: "image/png",
  documentId: "<doc-id>",
  preset: "documentAttachment"
}
```

部分老版 outline 用的是 legacy `files.create` 端点 (cookie-only auth, 不认 Bearer token), 此时本地文件模式 fail-fast, plugin 会清晰提示改用 URL 模式或 outline Web UI 上传.

### 场景 8: 看文档的修改记录

```
outline_rev_log { documentId: "<doc-uuid>", limit: 10 }
# 返 [{id, name, createdAt, createdByName}, ...] — 不含正文, 适合频繁调用做变更追踪
```

---

## ⚠️ 避坑清单 (pin 死, 别再犯)

1. **首行去标题**: 用 `outline_doc_get` 拿到文本后, 再 `outline_doc_update` 时**必须**去掉首行 `# 标题` (Outline 自动追加的). 不去会标题累积重复.

2. **`collectionId` 必须是 UUID**: 短字符串 (如 `"abc"`) 返 `validation_error: collectionId: Invalid UUID` 400. 标准格式 `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`.

3. **`outline_doc_update` 拒绝 `parentDocumentId`**: outline server 端 `documents.update` endpoint schema 不包含 `parentDocumentId` 字段, 静默 drop 不会有任何提示. 改用 `outline_doc_move {id, collectionId, parentDocumentId}` 走同一 collection 也行.

4. **publish 默认 true**: 创建/更新文档**立即可见**, 不需要二次 publish 操作.

5. **`editMode=patch` 必须带 `findText`**: 服务端先校验 findText 存在, 再校验匹配. 缺 findText → `400 validation_error: findText is required when using patch editMode`; findText 未命中 → `404 not_found` (实测 dev wiki, 2026-09-19). **绝不静默整篇 replace** — 老 plugin (v0.5.1) 不透传 findText, 调用方即使带也丢, 服务端永远 400. v0.5.2+ 已透传. 调用前先用 `outline_doc_get` 选一个唯一性足够的子串 (含前后若干上下文) 做锚点.

6. **避免整篇 replace (省 token)**: 修改大文档时优先用 `patch` (定点替换) 或 `append`/`prepend` (增量追加), 而不是 `replace` (整篇覆盖). 实测一篇 ~10k 字符的长文档做一行 typo 修正: `replace` 调用方要发整篇 + 服务端会原样 echo (`document.text` 已 CP-2379 裁掉, 但调用方 wire 流量 = 全文); `patch` 只发要改的子串 + 锚点, 通常 < 200 字符. 比例 ~50:1.

7. **patch 避免粗体与 code span 混排 (服务端会把标记错位)**: Outline 服务端会把提交的 markdown 过一遍自己的序列化器, 某些写法会被**改写**, 且写入照样返 `200 ok:true` —— 不回读就发现不了. 最尖锐的一种是 **code span 嵌在粗体里**:

   ```
   ❌ 提交:  **`config.yaml`**        ← 服务端落库:  `**config.yaml**`   (标记错位, 渲染成乱码)
   ✅ 提交:  **config.yaml**          ← 落库一致
   ✅ 提交:  `config.yaml`            ← 落库一致
   ```

   其它实测会被改写的写法 (dev wiki, 2026-10-23):

   | 提交 | 服务端落库 | 说明 |
   |---|---|---|
   | `**`code`**` | `**code**` | code span 嵌粗体 → 标记错位 (**WTO-4264 的乱码同源**) |
   | `**前缀 `code` 后缀**` | `**前缀** `**code**` **后缀**` | 粗体里含 code span → 被拆成 3 段 |
   | `_italic_` | `*italic*` | 下划线斜体 → 星号斜体 (无害, 但锚点会失效) |
   | `- item` | `* item` | 无序列表符号 → 星号 (无害, 但锚点会失效) |
   | `\| a \| b \|` 表格 | 列宽重新对齐 | 表格 padding (无害, 但锚点会失效) |

   **可复制的替换写法**: 把 code span 和粗体**分开写**, 中间留空格, 不要嵌套:

   ```
   ✅ **Authorization: Bearer** `X-Auth-User`
   ✅ `Authorization: Bearer` **header**
   ✅ **前缀** `code` **后缀**
   ❌ **`Authorization: Bearer`**
   ❌ **前缀 `code` 后缀**
   ```

   **改坏后救不回来**: 落库已被改写, 再用同一份原文做 `findText` 会 `404 not_found` —— 只能用 `editMode: "replace"` 整篇回写 + 逐行 diff 自救. 所以**先写对**比事后救便宜得多.

   **容器块内「仅改 inline mark、文字不变」会被服务端丢弃 (TD-485 实测)**: patch 只去/加 inline mark (粗体 / 斜体 / code), 替换前后文字内容不变, 且目标在**列表 / 引用等容器块**内时, Outline 可能返回 `200 ok:true`、`revision` 仍 +1, 但**正文其实没变** (no-op). 顶级段落内的 mark-only 替换正常落盘. 遇到这种情况不要重试原 patch, 直接改用 `editMode: "replace"` 整篇回写.

8. **`editMode=patch` 护栏 (v0.5.3+)**: 插件现在自带两层护栏, 原生工具与 CLI 行为一致.

   - **提交前**: 插件先读一次正文, 要求 `findText` **恰好命中一次** (字面匹配, 非模糊).
     - 命中 0 次 → 直接报错, **不发出 update 调用** (错误里带 `404 not_found` 字样)
     - 命中 >1 次 → 直接报错, **不发出 update 调用** (错误里带 `matched N times` 字样) — 因为服务端只替换**第一个**命中, 重复锚点会改错地方
   - **提交后**: 插件回读正文, 比对被替换区域与提交文本.
     - 一致 → `patchVerification.verified: true` (只认**变化区域**内的命中)
     - 只是被服务端常规归一化 (如 `_italic_` → `*italic*`) → `verified: true` + `normalized: true`, **不算错**
     - 真被改写 (如 code span 错位) → `verified: false` + `warnings[]` 明确告警, `storedRegion` 给出服务端实际存了什么
     - 正文未变 (after==before, revision 递增但正文没变) → `verified: false` + `noop: true` + `warnings[]` 写明「正文未变, 改 editMode=replace」
     - **`verified: true` 仍可能被正文既有子串假正** (TD-485): 替换文本若是正文里本来就有的子串, 旧版 `after.includes(submitted)` 不看变化区域就会误判成功 → **写后必须用 `outline_doc_get` 回读目标行**, 确认 before/after 正文确有变化, 不能只看 `verified` / `revision`.

   调用方看到 `patchVerification.verified: false` 时**不要再用旧锚点 patch** (锚点已失效), 应改用 `editMode: "replace"` 整篇回写; 若 `storedRegion` 为空, 正文可能根本没变, 按 no-op 处理并改用 `editMode: "replace"`.

---

## 配置 (env)

| env | required | default | 说明 |
|---|---|---|---|
| `OUTLINE_API_TOKEN` | ✅ | — | Outline API bearer token |
| `OUTLINE_TOKEN` | ✅ | — | 兼容别名——若 `OUTLINE_API_TOKEN` 未设则降级到此名（向后兼容老 env 块） |
| `OUTLINE_ENDPOINT` | ✅ | — | Outline API base URL, e.g. `https://your-outline.example.com/api` |
| `OUTLINE_DEFAULT_COLLECTION_ID` | ❌ | (空) | `outline_doc_create` 缺省 `collectionId` 时使用 |

任一 required env 未设 → fail-fast 返清晰错误，不静默退化。

**解析顺序 (env-first)**：优先 `process.env`，缺则回落 `~/.openclaw/openclaw.json` `plugins.entries.outline-wiki-openclaw-plugin.config`（文件缺失不报错）。CLI（`outline-tool`）与 OpenClaw 原生工具（named tool）走同一套配置字段——env 块写一次，两条路径都生效。

## 配置检查 (没配好时返的友好错误)

如果调用返:
```
"Outline Wiki plugin is not configured. Set `apiToken` (Bearer) and `endpoint` (e.g. https://your-outline.example.com/api) under `plugins.entries.outline-wiki-openclaw-plugin.config` in openclaw.json."
```

说明 `~/.openclaw/openclaw.json` 的 `config` 段没配. 必填 2 个字段:
```json
{
  "apiToken": "ol_...",
  "endpoint": "https://your-outline.example.com/api"
}
```

可选 1 个字段 (有默认值, 不配也能 work):
```json
{
  "defaultCollectionId": "<UUID>"                              // outline_doc_create 缺省 collectionId 时走这个
}
```

⚠️ **改 `config` 段必须** `systemctl --user restart openclaw-gateway.service` (OpenClaw 不会热加载 plugin entries.config).

---

## CLI ↔ 原生工具（named tool）行为对照 (知情性说明)

本节面向**调用方** (agent / 终端用户), 用于了解 CLI 与 OpenClaw 原生工具（named tool）的实际行为一致性, 不是开发约束.

- **路径 A** (OpenClaw 原生工具 / named tool): 15 个 named tool (`outline_doc_*` / `outline_search_query` / `outline_collection_*` / `outline_attachment_upload` / `outline_rev_log`)
- **路径 B** (outline-tool CLI): `outline-tool <method>` (原生工具名 `outline_*` 或短 `category.method` 均接受)

两条路径下, **方法名、参数/必填项、默认值、fallback、verify 行为** 是一致的 — 你用同一份 args 调任一路径, 期望产出同一份 wire 请求体 (例如 `POST /api/documents.create` body) 和同一份响应.

具体行为对照 (供调用方知情, 不是契约):

| 维度 | 路径 A (OpenClaw 原生 tool) | 路径 B (`outline-tool` CLI) |
|---|---|---|
| `outline_doc_create.collectionId` 解析 | `args.collectionId` > `cfg.defaultCollectionId`; 两者皆缺 → 返回明确错误 (无静默丢弃) | 同左 |
| `outline_doc_create` 成功后 verify | 调 `documents.info` 确认 `data.id` 非空; 失败 → 返回 error | 同左 |
| `outline_doc_update.editMode` | 接受 `editMode` ∈ {`replace`(默认) / `append` / `prepend` / `patch`}; plugin 完全透传, 不做白名单 (上游 Outline 才是 source of truth). patch 模式下必须带 `findText` | 同左 |
| `outline_doc_update.findText` | 接受 `findText` (可选 string); 仅在 `editMode=patch` 下有意义 — 服务端 400 (缺) / 404 (未命中), 不会静默整篇 replace | 同左 |
| `outline_doc_update` patch 预检 (CP-3689) | `editMode=patch` 时先读正文, 要求 `findText` 恰好命中一次; 0 次 / >1 次 → 报错且**不发出** update | 同左 |
| `outline_doc_update` patch 回读 (CP-3689) | update 后回读正文比对; 不一致 → `warnings[]` + `patchVerification.verified=false` | 同左 |
| `outline_doc_update.publish` | 接受 `publish` (boolean, 可选) | 同左 |
| `outline_doc_update.changelog` | 接受 `changelog` (可选 string), best-effort 写入最新 revision `name` | 同左 |
| `outline_doc_update.strictChangelog` | 接受 `strictChangelog` (bool, 默认 false); `true` 时 changelog 写失败 → 返回硬失败 | 同左 |
| `outline_search_query.limit` 默认值 | `pickNumber(args.limit, 25)` — 即默认 **25** | 同左 |
| `ID 类参数` (`id` / `collectionId` / `parentDocumentId` / `documentId`) | 接受 string \| integer, trim 后按 string 发出; 非法类型 (对象/数组/布尔/null) 明确报错 | 同左 (共享 `src/param-normalize.ts`) |
| `分页类参数` (`limit` / `offset`) | 接受 number \| 数字字符串; 越界 `limit` clamp 到 100 (`rev_log` clamp 到 20), 不报错; 非数字字符串 (如 `"abc"`) 拒绝 (CP-3768 起由 handler 校验, 不再回落默认值) | 同左 (共享 `src/param-normalize.ts`) |
| `内容类参数` (`title` / `text` / `query` / `url` / `path` / `name` / `changelog`) | 严格 string, 对象/数组拒绝 (不静默 String() 化) | 同左 |

**调用方关注点**:

- 同一份 args 在两条路径下应当产生同一份 wire 请求体; 切换路径不需要改业务调用.
- 若发现两条路径的实际行为与上表不符, 请走 issue 反馈给仓库维护方 (开发侧会在 `tests/cli-vs-mcp-parity.test.ts` 加固并修复).
- 行为差异的实际保障由仓库内的 parity 测试承担; 调用方无需 (也不应) 在调用层做兼容性分支.