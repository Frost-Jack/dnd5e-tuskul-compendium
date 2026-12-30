import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ClassicLevel } from "classic-level";
import { unzipSync, zipSync } from "fflate";

const manifest = JSON.parse(readFileSync("module.json"));
const { folders, items } = JSON.parse(readFileSync("data/tuskul.json"));
const [pack] = manifest.packs;
const { GITHUB_REPOSITORY, RELEASE_TAG } = process.env;
if (GITHUB_REPOSITORY) manifest.url = "https://github.com/" + GITHUB_REPOSITORY;
if (RELEASE_TAG) manifest.version = RELEASE_TAG.replace(/^v/, "");
manifest.manifest = manifest.url + "/releases/latest/download/module.json";
manifest.download = manifest.url + "/releases/download/" + (RELEASE_TAG || "v" + manifest.version) + "/module.zip";

// Foundry stores embedded effects separately and keeps their IDs on the parent item.
const rows = folders.map(folder => ["!folders!" + folder._id, folder]);
for (const item of items) {
  const effects = item.effects.map(effect => effect._id);
  rows.push(["!items!" + item._id, { ...item, effects }]);
  for (const effect of item.effects) rows.push([`!items.effects!${item._id}.${effect._id}`, effect]);
}
const temp = mkdtempSync(join(tmpdir(), "tuskul-"));
try {
  const db = new ClassicLevel(join(temp, "pack"), { valueEncoding: "json" });
  try {
    await db.batch(rows.map(([key, value]) => ({ type: "put", key, value })), { sync: true });
    await db.compactRange("!", "~");
  } finally {
    await db.close();
  }

  const files = { "module.json": Buffer.from(JSON.stringify(manifest, null, 2) + "\n") };
  for (const file of [...manifest.esmodules, manifest.readme, manifest.license]) files[file] = readFileSync(file);
  for (const file of readdirSync(db.location)) {
    if (/^(CURRENT|MANIFEST-\d+|\d+\.(ldb|log|sst))$/.test(file)) {
      files[pack.path + "/" + file] = readFileSync(join(db.location, file));
    }
  }

  const zip = zipSync(files, { level: 9 });
  const extracted = unzipSync(zip);
  const checkDir = join(temp, "check");
  mkdirSync(checkDir);
  for (const [file, bytes] of Object.entries(extracted)) {
    assert.ok(files[file].equals(bytes), file);
    if (file.startsWith(pack.path + "/")) writeFileSync(join(checkDir, file.slice(pack.path.length + 1)), bytes);
  }
  const check = new ClassicLevel(checkDir, { createIfMissing: false, valueEncoding: "json" });
  try {
    assert.deepEqual(new Map(await check.iterator().all()), new Map(rows));
  } finally {
    await check.close();
  }
  mkdirSync("dist", { recursive: true });
  writeFileSync("dist/module.json", files["module.json"]);
  writeFileSync("dist/module.zip", zip);
  console.log(`Verified ${items.length} items, ${folders.length} folders, ${rows.length} LevelDB records.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
