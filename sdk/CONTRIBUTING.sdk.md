# Contributing

This package is generated, so a change to its code would be lost with the next version.

- **A type, field or operation is wrong or missing:** correct it in [plex-api-spec](https://github.com/LukasParke/plex-api-spec). Its [contributing guide](https://github.com/LukasParke/plex-api-spec/blob/main/CONTRIBUTING.md) shows how to test the correction against a real server. Every Plex SDK then gets it.
- **The code itself could be better:** open an issue or pull request in [suspect](https://github.com/LukasParke/suspect), the generator.
- **You don't know which:** open an issue here.

The **Update** workflow looks for changes every night and opens a pull request with the new version, its changelog and the result of the build. Merging that pull request publishes the package.
