import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  changelog,
  higher,
  migrations,
  nextVersion,
  replace,
  session,
} from "./update.mjs";

test("a version says whether existing code still works", () => {
  for (const [current, change, floor, next] of [
    ["0.37.2", "major", "0.37.0", "0.38.0"],
    ["0.37.2", "minor", "0.37.0", "0.37.3"],
    ["0.37.2", "patch", "0.37.0", "0.37.3"],
    ["1.4.2", "major", "1.0.0", "2.0.0"],
    ["1.4.2", "minor", "1.0.0", "1.5.0"],
    ["1.4.2", "patch", "1.0.0", "1.4.3"],
    // A higher version in sdk/targets.yaml wins, a lower one doesn't.
    ["0.37.2", "patch", "1.0.0", "1.0.0"],
    ["0.9.9", "patch", "0.10.0", "0.10.0"],
    ["0.10.0", "patch", "0.9.9", "0.10.1"],
  ])
    assert.equal(nextVersion(current, change, floor), next);
  assert.throws(
    () => nextVersion("1.2", "patch", "1.0.0"),
    /1\.2 is not a version/,
  );
});

test("generating a version leaves the configured one alone", () => {
  const config = {
    spec: "a.yaml",
    targets: [
      { backend: "go-http", package_version: "0.31.0" },
      { backend: "python-http", package_version: "0.40.0" },
    ],
  };
  const generated = session(config, "python-http", "b.yaml", "0.37.0");
  assert.equal(generated.spec, "b.yaml");
  assert.deepEqual(generated.targets, [
    { backend: "python-http", package_version: "0.37.0" },
  ]);
  // So a version raised by hand is still there, and counts as a change.
  const { package_version } = config.targets[1];
  assert.equal(package_version, "0.40.0");
  assert.equal(higher(package_version, "0.37.0"), true);
  assert.equal(nextVersion("0.37.0", "patch", package_version), "0.40.0");
  assert.equal(higher("0.37.0", "0.37.0"), false);
  assert.equal(higher("0.9.0", "0.10.0"), false);
});

test("renames are listed once and without the boilerplate", () => {
  assert.deepEqual(
    migrations([
      "method: list_sections → get_sections. An allocated symbol changed.",
      "async-method: list_sections → get_sections. An allocated symbol changed.",
      "responses: Native bindings changed.",
    ]),
    [
      "- `list_sections` is now `get_sections`.",
      "- responses: Native bindings changed.",
    ],
  );
});

test("the newest release is on top and each version is there once", () => {
  const first = changelog("", "0.1.0", "- One");
  assert.equal(first, "# Changelog\n\n## 0.1.0\n\n- One\n");
  const second = changelog(first, "0.2.0", "- Two");
  assert.equal(
    second,
    "# Changelog\n\n## 0.2.0\n\n- Two\n\n## 0.1.0\n\n- One\n",
  );
  assert.equal(
    changelog(second, "0.2.0", "- Better"),
    "# Changelog\n\n## 0.2.0\n\n- Better\n\n## 0.1.0\n\n- One\n",
  );
});

test("files of the repository stay and old generated ones go", () => {
  const directory = mkdtempSync(join(tmpdir(), "sdk-update-"));
  const [repository, generated] = ["repository", "generated"].map((name) =>
    join(directory, name),
  );
  for (const path of [
    `${repository}/.github`,
    `${repository}/old`,
    `${generated}/src`,
  ])
    mkdirSync(path, { recursive: true });
  for (const path of [
    `${repository}/CHANGELOG.md`,
    `${repository}/README.md`,
    `${repository}/USAGE.md`,
    `${generated}/README.md`,
  ])
    writeFileSync(path, "");
  replace(repository, generated);
  assert.deepEqual(readdirSync(repository).sort(), [
    ".github",
    "CHANGELOG.md",
    "README.md",
    "src",
  ]);
});
