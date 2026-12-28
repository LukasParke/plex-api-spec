# Contributing

The spec is the contract that the SDKs are generated from. If an SDK shows a wrong type or a missing field, correct `plex-api-spec.yaml`, and prove the correction against a real server.

## Check your change

You need Node 24, and Docker or Podman.

```bash
npm ci
npm run validate   # formatting and lint, a few seconds
npm test           # the spec against a real server, about a minute
npm run sdk        # generate and build all twelve SDKs
```

The last two also need [`suspect`](https://github.com/LukasParke/suspect). If it isn't installed, they print the command that installs the version CI uses.

You don't need a Plex account or a token. The test starts its own server in a container, fills it with the small clips in `test/media`, and removes it afterwards.

## What `npm test` does

1. `test/server.sh` starts Plex Media Server, at the version pinned in that file.
2. `test/exercise.mjs` sends requests through a recording proxy. It creates libraries, playlists, collections and play queues, then sends every GET operation in the spec that a local server can answer. It also listens for events.
3. The [Arazzo workflows](workflows/README.md) run against the same server.
4. `suspect traffic audit` compares every response with the spec.

The test fails if the server sends:

- a value that contradicts the spec, such as a string where the spec says integer, or an object without a required field
- an operation, status or field that the spec doesn't mention

The report names the field and where to correct it. Everything is in `test/results`: `audit.txt` is the full report, and `traffic.scj` holds the recorded responses.

`KEEP=1 npm test` leaves the server running so you can look around. `npm run test:server` starts only the server, `test/server.sh down` removes it, and `PLEX_IMAGE` picks another server version.

### Correcting the spec

- **A required field is missing from some responses.** Don't make it optional straight away. Usually two different objects share one schema, so split the schema. The report says what the objects without the field have in common.
- **A field has another type than the spec says.** Correct the type. If only one operation sends it differently, give that operation its own schema.
- **An operation answers 404 whatever you send.** Check it on a real server, then remove it.

### Covering a new operation

GET operations are covered automatically once they are in the spec. If one needs a specific ID or query value, add it to `ids` or `queries` in `test/exercise.mjs`. Operations that write need a line of their own in the same file.

The script changes and deletes data, so it refuses to run against a server that somebody has claimed.

## What `npm run sdk` does

1. It applies `overlays/suspect.overlay.yaml` to the spec and generates every SDK listed in `sdk/targets.yaml` into `out/sdks`.
2. It builds each SDK in a container and runs the examples that come with it. You don't need any of the toolchains.

To work on one language, name it. Every SDK is generated, but only that one is built:

```bash
npm run sdk -- python
npm run sdk -- --build-only python   # build again without generating
```

If a build fails, the end of its log is printed. The whole log is in `out/logs`.

`sdk/targets.yaml` sets what isn't in the spec:

- `package_name` and `package_version` of each SDK. Raise a version when you release that SDK, not when the spec changes.
- `credential_env`: the environment variable a client reads when no token is passed (`PLEX_TOKEN`).
- `publication`: the description, licence and repository that npm, PyPI and the other registries show.

An SDK should show what the API really does, so fix a wrong type in `plex-api-spec.yaml`. The overlay is only for what OpenAPI 3.1 or Speakeasy can't express.

## What CI runs

| Workflow | When | What |
| --- | --- | --- |
| `validate.yml` | Every pull request | Formatting, OpenAPI lint (Redocly, Speakeasy, Vacuum) and Arazzo lint |
| `contract-test.yml` | Pull requests that change the spec or the tests | `npm test` |
| `sdk-build.yml` | Pull requests that change the spec, the overlay or `sdk/` | `npm run sdk`, one job per language. Nothing is published |
| `server-drift.yml` | Every night | `npm test` against the newest Plex Media Server. Opens one `spec-drift` issue when Plex changes something, and closes it when the spec matches again |
| `sdk_generation.yaml` | When the spec changes on `main` | Bundles the spec for Speakeasy |

None of the checks needs a secret, so they run the same on forks.

## Adding an Arazzo workflow

1. Copy a file in `workflows/`.
2. Refer to operations as `operationId: $sourceDescriptions.plex-api.<operationId>`. The lint checks that the operation exists and that the path parameters match.
3. Read response values with a JSON pointer: `$response.body#/MediaContainer/size`.
4. Run `npm test`, which runs every workflow in the folder.

## Rules

- **Don't lower the bar.** Vacuum's `--min-score` and the lint rules may only get stricter.
- **Pin everything.** Actions by commit, tools by version, and the server image by digest. Dependabot updates the actions and npm packages. The server version is in `test/server.sh`, the SDK toolchains are in `sdk/build.sh`, and the `suspect` version in `.github/actions/setup-suspect/action.yml`.
