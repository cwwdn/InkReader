# 墨阅 · InkReader

本地优先的多格式电子书阅读器。同一套纯 Web 前端与解析逻辑，覆盖 **Web / Windows 桌面（Electron）/ Android（Capacitor）** 三端：书籍文件只存在自己的机器上，不依赖任何账号或云服务。

- 多格式：EPUB、MOBI、AZW、AZW3、FB2、FB2.ZIP、PDF、TXT、Markdown、HTML、CBZ、CBR
- 多端：浏览器直接访问、Windows 免安装/安装版、安卓 APK
- 纯 JS 解析器 + JSON/IndexedDB 存储，无原生编译依赖（除 Electron 与 Android 外壳）

---

## 功能特性

### 书架与导入
- 拖拽、原生文件选择、目录/文件夹批量导入（逐本队列，带进度、取消、失败清单）
- 书名/作者/格式/阅读状态筛选与排序、标签、自定义封面、继续阅读入口
- 重复导入检测、删除书籍、导入失败自动清理孤儿数据

### 阅读体验
- 内置 8 套主题（纸白、米黄、豆沙绿、天青、淡粉、浅灰、夜间、墨绿夜读）+ 自定义书页底色
- 统一翻页模式：仿真卷页 / 左右滑动（单指跟手）/ 上下滑动连续阅读 / 淡入 / 无动画，文字书、PDF、漫画共用，切换时保持当前位置，支持 `prefers-reduced-motion`
- 可重排格式：滚动 / 分页、单页 / 双页对开（跨章无缝、封面单页）、页眉页脚（章节名、当前页/总页数、全书进度）、字号 / 行距 / 段距 / 版心 / 页边距 / 首行缩进 / 字体 / 亮度
- PDF：缩放、旋转、自动裁剪空白边缘、手动裁剪、单双页、上下滑动连续阅读（仅渲染视口附近页面，相邻页缓存与空闲预渲染）、沉浸模式
- 漫画 CBZ/CBR：单双页翻页或上下连续滚动（懒加载）、左→右 / 右→左（日漫）、适应宽度 / 适应高度、图片型 MOBI 自动转为漫画模式
- 沉浸模式、自动滚屏、滚轮/触控翻页、PDF/漫画 Ctrl+滚轮缩放、滚动到章节首尾继续上下滑动切章、章节导航条、快捷键与自定义快捷键、实时阅读时长与剩余时间估算
- 书籍内嵌 CSS 以 `@layer book` 隔离，不污染阅读器 UI

### 标注、检索与辅助
- 书签、高亮（4 色）、批注、自由笔记；正文点击高亮气泡改色/编辑/删除；删除可撤销
- 全文检索（书内搜索定位命中词 + 书库级搜索）、目录、进度记忆与阅读统计
- 在线词典查词与发音
- TTS 朗读：暂停/续读、从选中文本起读、定时停止（桌面端走浏览器语音合成，安卓端走原生 TTS）
- 笔记导出 Markdown

### 数据与同步
- 桌面/Web：`data/db.json` + 文件系统；自动快照（最多保留 8 份）
- 备份导出 / 导入（ZIP）；WebDAV 手动与自动增量同步（进度与笔记）
- 应用内检查更新（可在设置中填写更新清单地址）
- 移动端：数据全部落在 IndexedDB，Service Worker 提供离线资源

### 桌面端专属
- Electron 多窗口、双窗并排对照阅读、迷你窗（置顶）、托盘常驻、关闭到托盘、窗口置顶
- 全局快捷键 `Ctrl+Alt+Shift+I` 显示/隐藏主窗口
- 原生文件/目录选择对话框

### 移动端专属
- 原生文件选择器与 SAF 文件夹流式导入、原生 TTS、系统打印、外部链接打开、返回键分级、沉浸式状态栏与安全区适配

---

## 技术栈

| 层 | 技术 | 位置 |
| --- | --- | --- |
| 服务端 | Node.js（≥ 22）、Express 5（ESM）、multer | [server.js](server.js) |
| 格式解析 | `@lingo-reader/*`（EPUB/MOBI/FB2）、`pdfjs-dist`、`adm-zip`、`node-unrar-js`、`markdown-it`、`sanitize-html`、`chardet` + `iconv-lite` | [src/parsers/](src/parsers) |
| 持久化（桌面/Web） | JSON 文件 + 书目录文件系统 | [src/db.js](src/db.js) |
| 前端 | 原生 HTML / CSS / JS（无框架），PDF 由 pdf.js 在浏览器 canvas 渲染 | [public/](public) |
| 桌面外壳 | Electron 45 + electron-builder（portable / NSIS） | [electron/](electron) |
| 移动端 | Capacitor 8 + 自定义原生插件 + IndexedDB + Service Worker | [mobile/](mobile) |

### 两种后端实现

- **桌面 / Web**：`server.js` 监听 `127.0.0.1`，提供静态资源与 `/api/*` REST 接口，数据写入 `data/` 目录。
- **安卓**：没有 Node 进程。`mobile/src/js/mobile/boot.js` 拦截 `fetch`，把 `/api/*` 交给纯浏览器后端 [backend.js](mobile/src/js/mobile/backend.js)，书库、设置、进度、笔记等存 IndexedDB，子资源由 Service Worker 提供。前端其余加载逻辑保持共用。

新增或修改 `/api/*` 行为时，两份实现都要同步改，否则移动端会与桌面端行为漂移。

---

## 目录结构

```text
.
├─ server.js                  # Express 服务端入口 / REST API / 静态资源
├─ src/
│  ├─ parsers/                # 各格式解析器（epub / mobi / pdf / txt / html / comic / fb2）
│  ├─ db.js                   # JSON 持久化、设置默认值、自动快照
│  ├─ dict.js                 # 在线词典与发音
│  └─ utils.js
├─ public/                    # 桌面/Web 共用前端（index.html、css/、js/）
├─ electron/                  # Electron 主进程 main.cjs、preload.cjs
├─ mobile/
│  ├─ src/                    # 移动端覆盖层：boot / backend / idb / ui / tts / sw / 移动版解析器
│  ├─ scripts/                # build-www.mjs（生成 www）、serve-www.mjs、generate-icons.mjs
│  ├─ android/                # Capacitor 安卓工程（含原生插件 InkNativePlugin.java）
│  └─ test/                   # 基于 CDP 的端到端测试脚本
├─ scripts/                   # generate-samples.js（样书）、generate-icon.js（图标）
├─ assets/                    # 应用图标
├─ samples/                   # 生成的测试样书（gitignore）
├─ data/                      # 运行时书库与设置（gitignore，内含用户数据，勿提交）
└─ dist/                      # 打包产物（gitignore）
```

---

## 快速开始（Web）

环境要求：**Node.js 22 及以上**、npm。

```bash
npm install
npm start
```

启动后访问 <http://localhost:3000>（服务只监听 `127.0.0.1`）。

| 命令 | 说明 |
| --- | --- |
| `npm start` | 启动服务，默认端口 3000，可用 `PORT` 环境变量覆盖（如 `PORT=8080 npm start`） |
| `npm run dev` | `node --watch server.js`，改动服务端代码自动重启 |
| `npm run samples` | 重新生成 `samples/` 下的 EPUB / FB2 / TXT（UTF-8 与 GBK）/ PDF / CBZ 测试样书 |

- 首次启动会自动生成 `data/db.json` 与 `data/books/`。数据目录默认是**启动时工作目录**下的 `data/`，因此请在仓库根目录运行命令。
- 导入单本文件上限 300 MB，备份包上限 1 GB。

---

## 桌面版（Electron）

```bash
npm run electron     # 开发模式运行桌面端（在本机弹出窗口，内嵌启动 server.js 的随机端口）
npm run build:exe    # 打包 Windows x64：便携版 + NSIS 安装版，产物在 dist/
```

打包产物（版本号取自 `package.json`）：

- `dist/InkReader-<version>-Portable.exe` —— 免安装单文件
- `dist/InkReader-<version>-Setup.exe` —— 安装版（可选安装目录、创建快捷方式）

数据目录：

| 运行方式 | 数据位置 |
| --- | --- |
| 开发 `npm run electron` | `%APPDATA%\inkreader\library` |
| 便携版 | `<exe 所在目录>\data\`（`userdata\` 也在这里） |
| 安装版 | `%APPDATA%\inkreader\library` |

便携版与安装版使用各自独立的 `userData` 与单实例锁，可以同时运行、互不干扰。迁移书库时，复制对应的数据目录即可（其中包含 `db.json` 与 `books/`）。

打包环境提示：

- 国内网络下载 Electron / builder 二进制较慢时，可设置 `ELECTRON_MIRROR` 与 `ELECTRON_BUILDER_BINARIES_MIRROR` 指向镜像源。
- 若当前终端设置了 `ELECTRON_RUN_AS_NODE=1`，运行桌面端前需先清除该变量，否则 Electron 会以纯 Node 方式执行。

---

## 安卓版（Capacitor）

前置条件：Android SDK / Android Studio，以及可用的 JDK 与 Gradle 环境。

```bash
# 1) 根目录依赖（构建 www 时需要 pdfjs-dist、markdown-it、fflate、@lingo-reader/*、node-unrar-js）
npm install

# 2) 移动端依赖
cd mobile
npm install

# 3) 生成 mobile/www（桌面 public/ + 移动覆盖层 + 浏览器可用依赖）
npm run build:www

# 4) 本地预览（纯静态服务，安卓适配逻辑在浏览器中同样可用）
npm run serve        # http://127.0.0.1:4173

# 5) 同步到安卓工程并编译 Debug APK
npm run sync         # = build:www + npx cap sync android
cd android
./gradlew assembleDebug      # Windows: gradlew.bat assembleDebug
```

产物位于 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`；仓库内 `dist/InkReader-1.0.0-android-debug.apk` 是一份已构建好的 debug 包。

说明：

- `mobile/www/` 是构建产物（已在 `.gitignore` 中），每次 `build:www` 会先清空再重新生成；不要直接改 `www/`，改 `public/` 或 `mobile/src/`。
- 安卓端不启动 Node 服务：`boot.js` 接管后端，数据存 IndexedDB。导入的原始文件、解析缓存、封面、标注都随应用私有存储保存。
- 原生能力集中在 [InkNativePlugin.java](mobile/android/app/src/main/java/com/inkreader/mobile/InkNativePlugin.java)：分块读写临时文件、SAF 目录选择、原生 TTS、打印、外部链接、退出应用等。
- 更换应用图标：在 `mobile/` 下执行 `npm run icons`。

---

## 测试

`mobile/test/` 是一组基于 Chrome DevTools Protocol 的端到端脚本（无第三方依赖，使用 Node 22 内置 WebSocket），既覆盖移动端也覆盖桌面端用例（如 `t22-desktop-sync.mjs`、`t25-desktop-real-drag.mjs`）。

测试不是一条命令跑完，依赖以下环境：

1. 已构建 `mobile/www`（见上文安卓步骤 3）。
2. 启动测试静态服务：`cd mobile && node test/serve-test.mjs`（默认 `http://127.0.0.1:3322`，提供 `/__samples/*` 测试样书、`/__dav/*` 内存 WebDAV、`/__update/*` 更新清单）。
3. 以远程调试端口启动 Chrome/Chromium，例如 `--remote-debugging-port=9445 --user-data-dir=<临时目录>`；脚本通过 `http://127.0.0.1:9445/json/list` 连接页面。
4. 逐个运行脚本，例如 `cd mobile && node test/t0-boot.mjs`。

辅助脚本：`test/cdp.mjs`（连接与页面仿真/截图）、`test/reset-lib.mjs`（重置书库）、`test/wipe-db.mjs`（清空 IndexedDB）。截图输出到 `mobile/test/shots/`（gitignore）。

---

## 主要 API（桌面/Web 服务端）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查与支持格式列表 |
| GET | `/api/books` | 书架列表（筛选/排序参数） |
| POST | `/api/books/import` | 上传导入（多文件，字段名 `files`） |
| POST | `/api/import/local`、`/api/import/directory` | 按本地路径导入（Electron 原生对话框使用） |
| GET / PATCH / DELETE | `/api/books/:id` | 详情 / 修改元数据与进度 / 删除 |
| GET | `/api/books/:id/chapter/:index`、`/api/books/:id/search` | 章节内容 / 书内搜索 |
| GET | `/api/books/:id/cover`、`/api/books/:id/file`、`/api/books/:id/assets/...` | 封面、原文件、内嵌资源 |
| POST | `/api/books/:id/progress` | 保存阅读进度 |
| GET / POST / DELETE | `/api/books/:id/bookmarks` | 书签 |
| GET / POST / PATCH | `/api/books/:id/highlights` | 高亮与笔记（含 `bulk-delete`、`bulk-patch`、`restore` 撤销） |
| GET | `/api/library/search` | 书库级搜索 |
| GET | `/api/dict`、`/api/dict/audio` | 词典查词与发音 |
| GET | `/api/stats` | 阅读统计 |
| GET / POST | `/api/backup/export`、`/api/backup/import` | 备份导出 / 导入 |
| GET / POST | `/api/backup/auto*`、`/api/backup/webdav-*` | 自动快照与 WebDAV 同步 |
| GET / PUT | `/api/settings` | 设置读取 / 更新 |
| GET | `/api/update/check` | 按 `settings.updateUrl` 检查更新 |

接口细节以 [server.js](server.js) 为准。

---

## 数据与安全说明

- 服务只监听本机回环地址，**没有账号与鉴权**，设计上是单用户本地工具，请不要把端口直接暴露到公网。
- `data/` 内含书籍、阅读进度、笔记与设置（WebDAV 账号密码保存在 `db.json` 中），已在 `.gitignore` 中排除，请勿提交或随意外发。
- 备份文件包含上述数据，同样按敏感文件对待。
- 词典、WebDAV、更新检查、TTS（桌面端部分语音）依赖外部网络或系统能力，离线状态下这些功能会不可用或退化。
- 删除书籍等操作不可恢复（标注/书签删除支持撤销），重要书库建议先导出备份。

---

## 常见问题

**启动时报端口被占用？** 换端口：`PORT=8080 npm start`（PowerShell：`$env:PORT=8080; npm start`），或关闭已占用 3000 端口的进程。

**桌面端双击没反应？** 先确认没有同类的其他实例占用同一份 `userData`（便携版与安装版已隔离）；若仍失败，查看数据目录下的 `launcher-error.log`。

**Web 端和桌面端的数据是同一份吗？** 不是。Web 端用仓库根目录 `data/`，桌面端用各自的数据目录（见上表），可在应用内用备份导出/导入或 WebDAV 在两份书库间迁移。

**安卓端如何改动后重新打包？** 改 `public/` 或 `mobile/src/` 后，在 `mobile/` 下执行 `npm run sync`，再进 `mobile/android` 运行 Gradle 任务。
