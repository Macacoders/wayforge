# token-counter

OpenCode plugin that counts tokens in AI configuration files.

> **Status / history:** the wayforge installer has never registered `token-counter` by default (V1 generated only `ponytail` and unregistered `session-tracker`/`token-counter`; V2 keeps it unregistered). The installer also never provisioned its `gpt-tokenizer` dependency into consuming repositories, so out-of-the-box it was not usable in V1 either unless the dependency was installed manually. Dependency provisioning/plugin selection is tracked by #273.

## Tool: `count_tokens`

Counts tokens for text files using the `cl100k_base` tokenizer via `gpt-tokenizer`.

### Arguments

- `paths` (array of strings, required): file globs or directory paths to scan.

### Supported file types

`.md`, `.json`, `.jsonc`, `.yaml`, `.yml`, `.txt`, `.sh`, `.ps1`

Directories named `node_modules` or `.git` are skipped automatically.

### Example

```json
{
  "paths": ["docs", "AGENTS.md", "opencode.jsonc"]
}
```

### Offline capability

Token counting runs entirely offline. No content is sent to any model provider.
