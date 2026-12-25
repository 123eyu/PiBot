# License texts for packages published without one

`third-party-licenses.ts` uses these files. Taken from the projects on 2026-12-24:

| File | Source |
|---|---|
| `pi.txt` | https://github.com/earendil-works/pi, `LICENSE` at v1.11.0 |
| `cua.txt` | https://github.com/trycua/cua, `LICENSE.md` at cua-driver-rs-v0.71.1 |
| `saxes.txt` | https://github.com/lddubeau/saxes, `LICENSE` at v5.0.1 |
| `nodable.txt` | https://github.com/nodable/val-parsers, `LICENSE` on main |
| `proxy-agents.txt` | https://github.com/TooTallNate/proxy-agents, `packages/agent-base/LICENSE` on main |
| `standardwebhooks.txt` | https://github.com/standard-webhooks/standard-webhooks, `libraries/javascript/LICENSE` on main |
| `lazy-val.txt`, `https.txt` | No text found; written here from package.json and the standard text |

A bundled package without a text stops the build, also in development, and is named in the error.
Add its text here and a line to `PROVIDED` in `third-party-licenses.ts`.
