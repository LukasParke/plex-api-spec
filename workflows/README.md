# Plex API Arazzo Workflows

This directory contains [Arazzo 1.0.0](https://spec.openapis.org/arazzo/latest.html) workflow documents that describe common multi-step API interactions against a Plex Media Server. These workflows are designed for testing, documentation, and automation use cases.

## Workflow Files

| Workflow | File | What it does | Steps |
| --- | --- | --- | --- |
| **Server health check** | `server-health-check.yaml` | Reads the server's identity and settings | 2 |
| **Browse library** | `browse-library.yaml` | Lists the library sections, the items in one, and one item in full | 3 |
| **Search and discover** | `search-and-discover.yaml` | Searches all libraries and lists recently added items | 2 |
| **Manage playlists** | `manage-playlists.yaml` | Finds an item, creates a playlist with it, and reads the playlist back | 5 |
| **Live TV** | `live-tv-guide.yaml` | Lists the DVRs and tuners | 2 |
| **User management** | `user-management.yaml` | Lists the home users and servers of a plex.tv account | 2 |

## Common Inputs

All workflows accept these inputs:

| Input | Type | Required | Description |
|-------|------|----------|-------------|
| `plexToken` | `string` | Yes | X-Plex-Token for authenticated requests |
| `baseUrl` | `string` | No | Plex server base URL (default: `http://localhost:32400`) |

## Running them

`npm test` runs every workflow against a throwaway server, except `user-management.yaml`, which needs a plex.tv account. To run one against your own server, use [`suspect`](https://github.com/LukasParke/suspect):

```bash
suspect test run workflows/browse-library.yaml \
  --base-url http://localhost:32400 \
  --input plexToken="$PLEX_TOKEN"
```

`manage-playlists.yaml` creates a playlist. The others only read.

## Workflow Structure

Each workflow follows the Arazzo specification:

- **`sourceDescriptions`** — References the Plex API OpenAPI spec
- **`workflows`** — Array of workflow definitions
  - **`workflowId`** — Unique identifier
  - **`inputs`** — JSON Schema for workflow parameters
  - **`steps`** — Ordered sequence of API operations
    - **`operationId`** — References an operation in the OpenAPI spec
    - **`parameters`** — Maps inputs to operation parameters
    - **`successCriteria`** — Runtime expressions for validation
    - **`outputs`** — Captures response data for downstream steps
  - **`outputs`** — Final workflow results

## Extending Workflows

To create a new workflow:

1. Copy an existing workflow file as a template
2. Define your `workflowId`, `summary`, and `description`
3. Specify required `inputs`
4. Add `steps` referencing operations from the Plex API spec
5. Use `$steps.<stepId>.outputs.<name>` to pass data between steps

See the [Arazzo specification](https://spec.openapis.org/arazzo/latest.html) for full syntax details.
