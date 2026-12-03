// Build the static GitHub release feed consumed by the Android companion app's self-updater.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const app = JSON.parse(read("package.json"));
const gradle = read("android/app/build.gradle");
const versionCodeMatch = gradle.match(/^\s*versionCode\s+(\d+)\s*$/m);
const versionNameMatch = gradle.match(/^\s*versionName\s+['"]([^'"]+)['"]\s*$/m);
if (!versionCodeMatch || !versionNameMatch) {
  throw new Error("Could not parse versionCode and versionName from android/app/build.gradle.");
}
const versionCode = Number(versionCodeMatch[1]);
const versionName = versionNameMatch[1];
const tag = process.env.RELEASE_TAG || `v${app.version}`;
const repository = "velumix/VelumCode";

const apkSource = path.join(root, "android/app/build/outputs/apk/release/app-release.apk");
if (!fs.existsSync(apkSource)) {
  throw new Error(`Signed release APK not found at ${apkSource}.`);
}

const fileName = `VelumCode-Android-${versionName}.apk`;
const output = path.join(root, "artifacts/android-release", tag);
fs.mkdirSync(output, { recursive: true });
const apkDest = path.join(output, fileName);
fs.copyFileSync(apkSource, apkDest);

const sha256 = createHash("sha256").update(fs.readFileSync(apkDest)).digest("hex");
const notesFile = path.join(root, "docs/releases", `${app.version}.md`);
const notes = fs.existsSync(notesFile)
  ? fs.readFileSync(notesFile, "utf8").trim()
  : `Velum Code Android ${versionName}. See the GitHub release for details.`;

const manifest = {
  versionCode,
  versionName,
  sha256,
  pub_date: new Date().toISOString(),
  url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(fileName)}`,
  notes,
};

fs.writeFileSync(path.join(output, "android-latest.json"), JSON.stringify(manifest, null, 2) + "\n");
fs.writeFileSync(path.join(output, `${fileName}.sha256`), `${sha256}  ${fileName}\n`);
console.log(`Prepared signed Android ${versionName} (code ${versionCode}), android-latest.json and SHA-256 in artifacts/android-release/${tag}.`);
