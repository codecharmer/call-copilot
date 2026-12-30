# @call-copilot/retrieval

Local search over one repository, from [docs/DESIGN.md](../../docs/DESIGN.md) §6 and §8. No network
calls and no native packages: it uses Node's bundled SQLite with FTS5.

- `buildIndex(repository, indexFile)` discovers, redacts and chunks the files, then publishes a
  complete index by renaming it into place.
- `new RepositoryIndex(indexFile).search(question)` returns ranked excerpts with exact paths and
  lines, all from one index generation.
- `prefer: ['plugins/acme-']` ranks the team's own code above checked-in third-party code.

Not built yet: incremental refresh, git snapshots, meaning-based search, relation expansion, evidence
packs and citation validation. Keyword search misses questions that share no words with the code.

Try it with `ccsearch` in [apps/cli](../../apps/cli/README.md).

`RepositoryIndex.stack()` returns the stack profile: runtimes, platforms, WordPress plugins and
themes, and npm, Composer and pip dependencies, each with the file it came from and whether its
version is installed or only declared. `buildEvidence` picks excerpts for one question within a
token budget.
