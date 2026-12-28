#!/usr/bin/env node
// Bring the repository of one SDK up to date with this spec: generate the SDK,
// choose its next version and write its changelog. It only changes files in the
// given checkout; .github/workflows/update-sdk.yml makes the pull request.
//
//   npm run sdk:update -- python ../plexpy
//
// Needs `suspect` (on PATH, or set SUSPECT) and the full history of this
// repository, to compare the spec with the one of the last release.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_REPOSITORY = "https://github.com/LukasParke/plex-api-spec";
const SUSPECT_REPOSITORY = "https://github.com/LukasParke/suspect";
/** What the last release was made from. */
const RECORD = ".sdk.json";
/** Files that belong to the SDK's repository. Everything else is generated. */
const OWN = [
  ".git",
  ".github",
  ".gitattributes",
  ".gitignore",
  "CHANGELOG.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
];

const numbers = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`${version} is not a version like 1.2.3`);
  return match.slice(1).map(Number);
};

/**
 * The version after `current`. Before 1.0 a breaking change raises the second
 * number and anything else the third, which is how npm, Cargo and Composer read
 * such versions. `floor` is the version in sdk/targets.yaml: raise it there to
 * choose a higher one by hand.
 */
export function nextVersion(current, change, floor) {
  const [major, minor, patch] = numbers(current);
  const next =
    change === "major"
      ? major > 0
        ? [major + 1, 0, 0]
        : [0, minor + 1, 0]
      : change === "minor" && major > 0
        ? [major, minor + 1, 0]
        : [major, minor, patch + 1];
  return higher(floor, next.join(".")) ? floor : next.join(".");
}

/** Whether `version` is higher than `other`. */
export function higher(version, other) {
  const [a, b] = [numbers(version), numbers(other)];
  const at = a.findIndex((number, index) => number !== b[index]);
  return at >= 0 && a[at] > b[at];
}

/** The migrations that `suspect release plan` lists, for a reader in a hurry. */
export function migrations(lines) {
  const renamed = new Set();
  const other = new Set();
  for (const line of lines) {
    const rename = /^[^:]+: (\S+) → (\S+)\. /.exec(line);
    if (!rename) other.add(`- ${line}`);
    else if (rename[1] !== rename[2])
      renamed.add(`- \`${rename[1]}\` is now \`${rename[2]}\`.`);
  }
  return [...renamed, ...other];
}

/** Put the entry of a version on top, or replace the one that is there. */
export function changelog(before, version, entry) {
  const title = "# Changelog\n";
  const releases = before
    .replace(/^# .*\n/, "")
    .split(/^(?=## )/m)
    .map((release) => release.trim())
    .filter((release) => release && !release.startsWith(`## ${version}\n`));
  return [
    title,
    `## ${version}\n\n${entry.trim()}\n`,
    ...releases.map((release) => `${release}\n`),
  ].join("\n");
}

/**
 * The configuration for one SDK. It has its own copy of the target, because
 * the version in it changes before the SDK is generated.
 */
export function session(config, backend, spec, version) {
  const targets = config.targets
    .filter((one) => one.backend === backend)
    .map((one) => ({
      ...one,
      package_version: version ?? one.package_version,
    }));
  return { ...config, spec, targets };
}

/** Replace what is generated in `repository` with `generated`. */
export function replace(repository, generated) {
  for (const name of readdirSync(repository))
    if (!OWN.includes(name))
      rmSync(join(repository, name), { recursive: true });
  for (const name of readdirSync(generated))
    cpSync(join(generated, name), join(repository, name), { recursive: true });
}

const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });

function main([language, checkout]) {
  const backend = `${language}-http`;
  const targets = parse(readFileSync(join(ROOT, "sdk/targets.yaml"), "utf8"));
  const target = targets.targets.find((one) => one.backend === backend);
  if (!target || !checkout) {
    const all = targets.targets.map((one) => one.backend.replace("-http", ""));
    throw new Error(
      `Usage: npm run sdk:update -- <language> <checkout>\nLanguages: ${all.join(", ")}`,
    );
  }
  const repository = resolve(checkout);
  if (!existsSync(join(repository, ".git")))
    throw new Error(`${repository} is not a checkout of the SDK's repository`);

  const suspect = process.env.SUSPECT ?? "suspect";
  const work = join(ROOT, "out/update");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, "before"), { recursive: true });
  const generate = (version) => {
    const config = session(targets, backend, "plex-api-spec.yaml", version);
    writeFileSync(join(ROOT, "out/targets.yaml"), stringify(config));
    run("sdk/build.sh", ["--generate-only"], {
      env: { ...process.env, TARGETS: "out/targets.yaml" },
      stdio: ["ignore", 2, 2],
    });
    replace(repository, join(ROOT, "out/sdks", language));
    cpSync(
      join(ROOT, "sdk/CONTRIBUTING.sdk.md"),
      join(repository, "CONTRIBUTING.md"),
    );
  };

  const recordFile = join(repository, RECORD);
  const last = existsSync(recordFile)
    ? JSON.parse(readFileSync(recordFile, "utf8"))
    : undefined;
  const now = {
    version: last?.version ?? target.package_version,
    spec: run("git", ["rev-parse", "HEAD"]).trim(),
    suspect: /default: ([0-9a-f]{40})/.exec(
      readFileSync(
        join(ROOT, ".github/actions/setup-suspect/action.yml"),
        "utf8",
      ),
    )[1],
  };
  const git = (...args) => run("git", ["-C", repository, ...args]);

  generate(now.version);
  // Forced: an ignore rule of the repository must not hide a generated file.
  writeFileSync(recordFile, `${JSON.stringify(last ?? now, null, 2)}\n`);
  git("add", "--all", "--force");
  const raised = last && higher(target.package_version, last.version);
  if (last && !raised && !git("diff", "--cached", "--name-only").trim()) {
    console.log(`${target.package_name} ${now.version} is up to date.`);
    return;
  }

  const notes = [];
  let review = false;
  if (last) {
    let change = "major";
    try {
      const at = (file) => run("git", ["show", `${last.spec}:${file}`]);
      for (const file of [
        "plex-api-spec.yaml",
        "overlays/suspect.overlay.yaml",
      ])
        writeFileSync(join(work, "before", file.split("/").pop()), at(file));
      run(suspect, [
        ...["overlay", "apply", join(work, "before/suspect.overlay.yaml")],
        ...[join(work, "before/plex-api-spec.yaml")],
        ...["-o", join(work, "before/spec.yaml")],
      ]);
      writeFileSync(
        join(work, "before/targets.yaml"),
        stringify(session(parse(at("sdk/targets.yaml")), backend, "spec.yaml")),
      );
      const plan = JSON.parse(
        run(suspect, [
          ...["release", "plan", join(work, "before/spec.yaml")],
          ...["out/plex-api-spec.yaml", "--format", "json"],
          ...["--old-sdk", join(work, "before/targets.yaml")],
          ...["--new-sdk", "out/targets.yaml"],
        ]),
      );
      writeFileSync(join(work, "plan.json"), JSON.stringify(plan, null, 2));
      const [recommended] = plan.sdk_recommendations;
      review = recommended.review_required;
      change = recommended.semver;
      // A new generator may change any part of the package.
      if (last.suspect !== now.suspect && change === "patch") change = "minor";
      notes.push(...migrations(recommended.migrations));
    } catch (error) {
      // Without a comparison, assume the worst.
      console.error(`Could not compare with ${last.spec}: ${error.message}`);
      review = true;
    }
    now.version = nextVersion(last.version, change, target.package_version);
    if (last.spec !== now.spec)
      notes.push(
        `- [Changes to the API description](${SPEC_REPOSITORY}/compare/${last.spec}...${now.spec})`,
      );
    if (last.suspect !== now.suspect)
      notes.push(
        `- [Changes to the generator](${SUSPECT_REPOSITORY}/compare/${last.suspect}...${now.suspect})`,
      );
  } else {
    review = true;
    notes.push(
      `The first version generated with [suspect](${SUSPECT_REPOSITORY}). The names of clients, methods and types are new, so code for an earlier version needs changes. Start with the README.`,
    );
  }

  generate(now.version);
  writeFileSync(recordFile, `${JSON.stringify(now, null, 2)}\n`);
  const log = join(repository, "CHANGELOG.md");
  writeFileSync(
    log,
    changelog(
      existsSync(log) ? readFileSync(log, "utf8") : "",
      now.version,
      notes.join("\n"),
    ),
  );
  git("add", "--all", "--force");

  // GitHub accepts 65,536 characters.
  const list = notes.join("\n").slice(0, 50_000);
  const body = `Merging this publishes **${target.package_name} ${now.version}**${last ? `, after ${last.version}` : ""}.

## What changes

${list}
${review ? "\n## Please check\n\nThe comparison can't tell whether every change is safe for existing code. If the version should be higher, raise it in `sdk/targets.yaml` of the spec repository and run this workflow again.\n" : ""}
The package was built and its examples passed. It is generated, so correct mistakes in [the API description](${SPEC_REPOSITORY}), not here.
`;
  writeFileSync(join(work, "body.md"), body);
  writeFileSync(join(work, "version"), now.version);
  console.log(
    `${target.package_name} ${last?.version ?? "(new)"} → ${now.version}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
