// 让 electron-builder 生成的便携版（portable）在首次解压后复用临时目录，后续启动直接拉起，不再每次重解压 400MB。
// 原理：给 node_modules/app-builder-lib/templates/nsis/portable.nsi 打补丁——
//   1) 解压前若 $INSTDIR\.inkreader-ready 存在则跳过「清空 + 解压」；
//   2) 解压成功后写入就绪标记；
//   3) 退出时不再 RMDir 整个解压目录（否则下次还得重来）。
// 标记只在解压全部完成后写入，解压中途被打断会重新解压，不会用到半成品。
// 解压目录名由 package.json build.portable.unpackDirName 固定；升级版本时改它即可让新版重新解压。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tplPath = path.join(root, "node_modules", "app-builder-lib", "templates", "nsis", "portable.nsi");
const MARK = "inkreader_run";
const READY = ".inkreader-ready";

if (!fs.existsSync(tplPath)) {
  console.error(`[patch-portable] 找不到模板：${tplPath}，请先 npm install`);
  process.exit(1);
}
let src = fs.readFileSync(tplPath, "utf8").replace(/\r\n/g, "\n");

if (src.includes(MARK)) {
  console.log("[patch-portable] 模板已打过补丁，跳过");
  process.exit(0);
}

const before = src;

// 1) 解压前：有就绪标记直接跳到运行阶段
const extractHead = "  RMDir /r $INSTDIR\n  SetOutPath $INSTDIR\n";
const extractHeadPatch = `  IfFileExists "$INSTDIR\\${READY}" ${MARK}\n  RMDir /r $INSTDIR\n  SetOutPath $INSTDIR\n`;
if (!src.includes(extractHead)) fail("未找到解压入口（RMDir /r $INSTDIR + SetOutPath $INSTDIR）");
src = src.replace(extractHead, extractHeadPatch);

// 2) 解压完成后写就绪标记，并放置跳转标签
const envLine = `  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0'`;
if (!src.includes(envLine)) fail("未找到 PORTABLE_EXECUTABLE_DIR 设置行");
const envPatch = [
  `  FileOpen $9 "$INSTDIR\\${READY}" w`,
  '  FileWrite $9 "$' + '{APP_EXECUTABLE_FILENAME}"',
  `  FileClose $9`,
  `  ${MARK}:`,
  "",
  envLine,
].join("\n");
src = src.replace(envLine, envPatch);

// 3) 退出后保留解压目录（供下次启动复用）
const cleanup = "  SetOutPath $EXEDIR\n\tRMDir /r $INSTDIR\nSectionEnd";
const cleanupPatch = "  SetOutPath $EXEDIR\nSectionEnd";
if (!src.includes(cleanup)) fail("未找到退出清理段（SetOutPath $EXEDIR + RMDir /r $INSTDIR + SectionEnd）");
src = src.replace(cleanup, cleanupPatch);

function fail(msg) {
  console.error(`[patch-portable] 补丁失败：${msg}。模板可能随 electron-builder 升级变化，请检查 ${tplPath}`);
  process.exit(1);
}

if (src === before || !src.includes(MARK) || !src.includes(READY)) fail("补丁未生效");
fs.writeFileSync(tplPath, src);
console.log("[patch-portable] portable.nsi 已打补丁：后续启动复用 %TEMP% 下的解压目录");
