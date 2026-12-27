import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import semver from "semver";

const read = (file) => readFileSync(file, "utf8");
const manifests = [
  "package.json",
  ...globSync(["apps/*/package.json", "packages/*/package.json"]),
];
const runnerLock = "packages/browser-runner/package-lock.json";
const images = [
  "Dockerfile",
  "deploy/demo/Dockerfile.web",
  "packages/browser-runner/Dockerfile.interactive",
];
const label = (value) => `LABEL org.opencontainers.image.version="${value}"`;
const current = JSON.parse(read("package.json")).version;
const workspace = () =>
  JSON.parse(
    execFileSync(
      "cargo",
      ["metadata", "--locked", "--no-deps", "--format-version", "1"],
      { encoding: "utf8" },
    ),
  ).packages;
const [, , command, requested] = process.argv;
const version = command === "set" ? requested : current;
assert(
  typeof version === "string" && semver.valid(version) === version,
  "Use an exact product version, e.g. 0.2.0-alpha.1",
);
if (command === "set") {
  assert(semver.gt(version, current), `Choose a version above ${current}`);
  const manifest = read("Cargo.toml");
  const updated = manifest.replace(
    /(\[workspace\.package\]\s+version\s*=\s*)"[^"]+"/,
    `$1"${version}"`,
  );
  assert.notEqual(updated, manifest, "Check workspace.package.version");
  let cargoLock = read("Cargo.lock");
  const newline = cargoLock.includes("\r\n") ? "\r\n" : "\n";
  for (const pkg of workspace()) {
    const entry = `name = "${pkg.name}"${newline}version = "${current}"`;
    assert(cargoLock.includes(entry), `Cargo.lock: ${pkg.name}`);
    cargoLock = cargoLock.replace(entry, entry.replace(current, version));
  }
  writeFileSync("Cargo.lock", cargoLock);
  writeFileSync("Cargo.toml", updated);
  for (const file of manifests) {
    const text = read(file);
    writeFileSync(
      file,
      text.replace(/^(  "version": )"[^"]+"/m, `$1"${version}"`),
    );
  }
  const lock = JSON.parse(read(runnerLock));
  lock.version = lock.packages[""].version = version;
  writeFileSync(runnerLock, JSON.stringify(lock, null, 2) + "\n");
  for (const file of images) {
    writeFileSync(file, read(file).replace(label(current), label(version)));
  }
}

for (const file of manifests) {
  assert.equal(JSON.parse(read(file)).version, version, file);
}
for (const file of images) {
  assert(read(file).split(/\r?\n/).includes(label(version)), file);
}
const lock = JSON.parse(read(runnerLock));
assert.equal(lock.version, version, runnerLock);
assert.equal(lock.packages[""].version, version, `${runnerLock} root package`);
const packages = workspace();
const cargoLock = read("Cargo.lock").replaceAll("\r\n", "\n");
for (const pkg of packages) {
  assert.equal(pkg.version, version, pkg.name);
  assert(
    cargoLock.includes(`name = "${pkg.name}"\nversion = "${version}"`),
    `Cargo.lock: ${pkg.name}`,
  );
}
if (process.env.GITHUB_REF_TYPE === "tag") {
  assert.equal(process.env.GITHUB_REF_NAME, `v${version}`, "Release tag");
}
console.log(
  `Product ${version}: ${manifests.length} JS packages, ${packages.length} Rust crates`,
);
