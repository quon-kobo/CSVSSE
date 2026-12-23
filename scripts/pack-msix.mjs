// ビルド済みの CSVSSE.exe から MSIX パッケージを作る（npm run build:msix）。
//
//   node scripts/pack-msix.mjs --name <Identity Name> --publisher <CN=…> --publisher-display <表示名> --exe <exe のパス>
//
// 省略すると手元で試すための仮の ID になる。Windows SDK（makeappx / makepri）が必要。
// 出力：src-tauri/target/msix/CSVSSE-v<版>-x64.msix（署名なし）

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
};

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const values = {
  NAME: opt("--name", "QUONKOBO.CSVSSE.Dev"),
  PUBLISHER: opt("--publisher", "CN=CSVSSE Dev"),
  PUBLISHER_DISPLAY: opt("--publisher-display", "QUON KOBO"),
  VERSION: `${version}.0`, // 4 つ目はストアが使うので 0 のまま
};

const src = join(root, "src-tauri", "msix");
const exe = resolve(opt("--exe", join(root, "src-tauri", "target", "release", "CSVSSE.exe")));
const out = join(root, "src-tauri", "target", "msix");
const layout = join(out, "layout");
const assets = join(layout, "Assets");
const tmp = join(out, "tmp");
if (!existsSync(exe)) throw new Error(`exe が見つかりません: ${exe}`);

/** いちばん新しい Windows SDK の道具 */
function sdkTool(name) {
  const bin = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin");
  const found = (existsSync(bin) ? readdirSync(bin) : [])
    .filter((d) => /^10\./.test(d) && existsSync(join(bin, d, "x64", name)))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .pop();
  if (!found) throw new Error(`Windows SDK の ${name} が見つかりません`);
  return join(bin, found, "x64", name);
}

function run(cmd, argv, cwd = root) {
  const r = spawnSync(cmd, argv, { cwd, encoding: "utf8" });
  if (r.status !== 0) {
    process.stderr.write(`${r.stdout ?? ""}${r.stderr ?? ""}`);
    throw new Error(`失敗しました: ${cmd}`);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
mkdirSync(tmp, { recursive: true });

copyFileSync(exe, join(layout, "CSVSSE.exe"));
copyFileSync(join(root, "LICENSE"), join(layout, "LICENSE.txt"));

let manifest = readFileSync(join(src, "AppxManifest.xml"), "utf8");
const xml = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
for (const [k, v] of Object.entries(values)) manifest = manifest.replaceAll(`{{${k}}}`, xml(v));
manifest = manifest.replace(/<!-- Template.*?-->\r?\n/, "");
writeFileSync(join(layout, "AppxManifest.xml"), manifest);

// ---- 画像：SVG から必要な大きさをまとめて描く
const tauri = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
function render(svg, sizes) {
  const dir = join(tmp, svg.replace(/\W/g, "-"));
  run(process.execPath, [tauri, "icon", join(root, "src-tauri", svg), "-o", dir, ...sizes.flatMap((s) => ["-p", String(s)])]);
  return (size, name) => copyFileSync(join(dir, `${size}x${size}.png`), join(assets, name));
}

const SCALES = [100, 125, 150, 200, 400];
const TARGETS = [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256];
const LOGOS = { StoreLogo: 50, Square44x44Logo: 44, Square150x150Logo: 150 };
const px = (base, scale) => Math.round((base * scale) / 100);

const appSizes = new Set(TARGETS);
for (const base of Object.values(LOGOS)) for (const s of SCALES) appSizes.add(px(base, s));
const app = render("app-icon.svg", [...appSizes]);
for (const [name, base] of Object.entries(LOGOS)) for (const s of SCALES) app(px(base, s), `${name}.scale-${s}.png`);
for (const t of TARGETS) {
  // タスクバーなどで背景の板を付けずに出す分も、同じ絵
  app(t, `Square44x44Logo.targetsize-${t}.png`);
  app(t, `Square44x44Logo.targetsize-${t}_altform-unplated.png`);
  app(t, `Square44x44Logo.targetsize-${t}_altform-lightunplated.png`);
}
const file = render("file-icon.svg", [44, ...TARGETS]);
file(44, "CsvFile.png");
for (const t of TARGETS) file(t, `CsvFile.targetsize-${t}.png`);

// ---- 文言と画像の索引（resources.pri）
const makepri = sdkTool("makepri.exe");
const strings = join(layout, "Strings");
cpSync(join(src, "strings"), strings, { recursive: true });
const config = join(tmp, "priconfig.xml");
run(makepri, ["createconfig", "/cf", config, "/dq", "en-US", "/pv", "10.0.0", "/o"]);
// 言語や倍率ごとの別ファイルには分けず、1 つにまとめる
writeFileSync(config, readFileSync(config, "utf8").replace(/<packaging>[\s\S]*?<\/packaging>/, ""));
run(makepri, ["new", "/pr", layout, "/cf", config, "/mn", join(layout, "AppxManifest.xml"), "/of", join(layout, "resources.pri"), "/o"]);
rmSync(strings, { recursive: true });

const msix = join(out, `CSVSSE-v${version}-x64.msix`);
run(sdkTool("makeappx.exe"), ["pack", "/d", layout, "/p", msix, "/o"]);
rmSync(tmp, { recursive: true });
console.log(`作成しました: ${msix}`);
console.log(`  ${values.NAME} / ${values.PUBLISHER} / ${values.VERSION}`);
