# Changelog

Notes for the release notes of each version. Not part of the npm package (`files` in
`package.json` leaves it out, like RELEASING.md). Versions follow semver.

## 1.1.0 (2026-12-02)

### "What changed"
- Styles sidecars (`<name>.styles.json`) next to every screenshot and baseline, and
  `<name>.changes.json` for every failing snapshot (see "What changed" in the README).
- On by default (`explain.enabled`, time limit `explain.timeoutMs`, 5000 ms). With it off,
  nothing new is written and the output is the same as 1.0.0.
- Dashboard: a "What changed" panel on the run page lists each changed area in plain words,
  with numbered boxes over the diff image. Move between areas with `[` / `]` or `,` / `.`.
  Works in both themes, on phones and on the static Pages demo.

### Import (`visual-ci import` and the dashboard upload)
- Runs now bring their styles sidecars and `changes.json` along, byte for byte. Each listed
  file is verified: derived name, SHA-256 from `run.json`, a JSON shape check, the schema
  validator, no control or bidi characters, and a styles sidecar must describe its own PNG.
  Anything wrong rejects the import (`413` for a file over its size limit, `422` otherwise).
- Sidecars that no `run.json` lists are ignored like stray PNGs, with a warning.

### Limit changes (all looser than 1.0.0, nothing that imported before is refused)
| Limit | 1.0.0 | 1.1.0 | Why |
| :--- | :--- | :--- | :--- |
| Files extracted per import (`maxEntries`) | 2000 (`run.json` and PNGs) | 6001 (`run.json`, PNGs and sidecars) | One run of 1000 failing snapshots has six files each, plus `run.json` |
| Size of one `run.json` (`maxManifestBytes`) | 1 MB | 4 MB | Such a run's `run.json` with the sidecar fields is about 1.2 to 1.5 MB |
| `run.json` and PNGs together (`maxTotalBytes`) | 500 MB | 500 MB, unchanged | Sidecars don't count here |
| New: one styles sidecar / one `changes.json` | n/a | 2 MB / 256 KB | The validators' read limits |
| New: all sidecars together (`maxSidecarTotalBytes`) | n/a | 512 MB | A budget of their own |
| New: shape of a listed sidecar's JSON | n/a | 64 levels deep, 64 keys per object, 300,000 values | Keeps checking any one file cheap |

### Command line
- A new baseline, a missing baseline and `--update-baselines` remove the per-run baseline
  sidecar (`runs/<id>/baselines/<name>.styles.json`) left by an earlier run with the same run
  id.
