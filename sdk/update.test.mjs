import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changelog, migrations, nextVersion, replace } from "./update.mjs";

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
