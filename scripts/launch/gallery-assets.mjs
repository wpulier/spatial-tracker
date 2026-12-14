import { copyFile, mkdir, readFile } from "node:fs/promises";
const { name, version } = JSON.parse(await readFile("web/package.json"));
const dir = "gallery/public";
await mkdir(dir, { recursive: true });
for (const file of ["LICENSE", "THIRD_PARTY.md", name + "-" + version + ".tgz"]) {
  await copyFile(file, dir + "/" + file);
}
