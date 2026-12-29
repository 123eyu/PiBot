# External agent logos

Default avatars of external-agent Bots. Each file is 192×192 PNG, rendered from the vendor's
own mark without redrawing or recolouring; Pi Bot uses them only to identify the integrated
product (the user's own installed agent). Trademarks belong to their owners. Users can replace the
avatar like any Bot's.

| File | Source | Render |
|---|---|---|
| `codex.png` | The classic white Codex icon: the OpenAI knot from Simple Icons `openai.svg` (https://simpleicons.org/?q=openai), black on white (owner choice 2026-11-14) | black on white |
| `claude.png` | Claude spark glyph, Simple Icons `claude.svg` (https://simpleicons.org/?q=claude) | `#d97757` on `#faf9f5` |
| `cursor.png` | Cursor's own app icon (dark tile, grey cube), from the installed app's `Cursor.app/Contents/Resources/Cursor.icns` (brand guide https://cursor.com/brand) | downscaled to 192, as shipped |
| `opencode.png` | OpenCode dark avatar, https://opencode.ai/brand/files/opencode-avatar-dark-1024.png (brand guide https://opencode.ai/brand) | downscaled 1024 → 192 |
| `antigravity.png` | Antigravity's own mark as its site publishes it, https://antigravity.google/assets/image/antigravity-logo.png | downscaled 276 → 192, flattened onto white |
| `deepseek.png` | DeepSeek's whale mark (DeepSeek Harness), the same path Pi Bot already ships as the `deepseek` glyph in `packages/ui/src/components/brand-glyphs.ts` (LobeHub Icons, @lobehub/icons-static-svg 1.71.0, MIT) | rendered at 192 from that path, `#4d6bfe` (DeepSeek blue) on white |
| `copilot.png` | GitHub Copilot — `githubcopilot.svg` from [LobeHub Icons 1.71.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.71.0) | 124 px on white |
| `kimi.png` | Kimi Code — `kimi-color.svg` from [LobeHub Icons 1.71.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.71.0) | 122 px on white |
| `qwen.png` | Qwen Code — `qwen-color.svg` from [LobeHub Icons 1.71.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.71.0) | 134 px on white |
| `cline.png` | Cline — `cline.svg` from [LobeHub Icons 1.71.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.71.0) | 122 px on white |

`packages/external-agents-contract/src/agents/logos.ts` embeds these files as data URLs; regenerate
it after replacing a file.

## LobeHub Icons

MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
