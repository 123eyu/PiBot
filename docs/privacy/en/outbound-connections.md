# Outbound connections

[中文](../zh/outbound-connections.md)

This page lists every network connection Pi Bot can make: the desktop app, the phone app (Android and iPhone / iPad) and Pi Bot Runner, the program on other work locations. For each one it says who receives it, what is sent, when it happens, whether it is on by default, and how to turn it off. The list is taken from the source code (Pi Bot 0.3.1); when a change adds or changes a connection, this page changes in the same release.

## In short

- **No telemetry.** Pi Bot has no analytics, no usage tracking, no automatic crash reports and no Pi Bot account. Problem reports are only sent by you (see [Problem reports](#problem-reports)).
- **Your content stays on your computer.** Chats, files, memory, settings and keys are stored locally. Content leaves only for a service you picked for the work at hand: the model provider, the search service, the websites a Bot opens, and the apps and MCP servers you connect.
- **Pi Bot's own servers never receive your chats or files.** They are `pibot.space` (updates and downloads), `roles.pibot.space` (role library), `connectors.pibot.space` (connector library), `relay.pibot.space` (phone and work location relay, end-to-end encrypted) and `auth.pibot.space` (only for Gmail's Google sign-in).
- **Third-party components stay quiet.** The pi agent kernel inside Pi Bot runs with its model catalog download, version check and telemetry switched off, and the computer-use driver runs with its telemetry and update check switched off. Programs you install yourself (external agents, a phone connection tool on the computer, Douyin's official program) connect according to their own settings, described below.

## Overview

| Connection | Receiver | On by default? |
|---|---|---|
| [Update checks](#update-checks) | `pibot.space` | Yes |
| [Role library](#role-library) | `roles.pibot.space` | Only when you use it |
| [Connector library](#connector-library) | `connectors.pibot.space` | Only when you use it; at most once a day after you install an app from it |
| [Local model for finding memories by meaning](#local-model-for-finding-memories-by-meaning) | `pibot.space` | No |
| [Model providers](#model-providers) | The provider you configure | Only after you set up a model |
| [Import memory distillation](#import-memory-distillation) | The provider and model named in the preview | Off. Opt in for each import. |
| [Judgment model (Jev)](#judgment-model-jev) | TypeSafe (`api.typesafe.ai`, United States), from the computer or, while no host is reachable, from a phone you shared the key with | No |
| [ChatGPT plan](#chatgpt-plan) | `auth.openai.com`, `api.openai.com` or `chatgpt.com` | When signing in, refreshing sign-in or using a signed-in model |
| [Voice models](#voice-models) | Hugging Face (`huggingface.co`) and ModelScope (`www.modelscope.cn`) | No; only when you click **Download** |
| [Web search](#web-search) | DuckDuckGo, Bing, Brave, Tavily, Keenable, You.com or your SearXNG | Yes, asks on first use |
| [Websites Bots visit](#websites-bots-visit) | The sites themselves | Yes |
| [Routine webhooks](#routine-webhooks) | The address you enter (Feishu, DingTalk, Slack or another) | No; set per routine |
| [Commands Bots run](#commands-bots-run) | Package registries, your allowed sites, your SSH hosts | Yes, limited |
| [Downloads for Windows command isolation](#downloads-for-windows-command-isolation) | The Alpine Linux site or a mirror in mainland China | After you click **Turn on isolation** |
| [MCP servers and connected apps](#mcp-servers-and-connected-apps) | The services you connect | No |
| [Douyin (official CLI)](#douyin-official-cli) | ByteDance / Douyin (`lf-aihub.douyinpic.com`, `open.douyin.com`, `api.amemv.com`) | No |
| [Gmail](#gmail) (not released yet) | Google, `auth.pibot.space` | No |
| [Skills](#skills) | GitHub, PyPI, npm | Only when you import or prepare one |
| [External agents](#external-agents) | npm (only for the Codex and Claude adapters), then the agent's own vendor | No |
| [SSH and WSL work locations](#ssh-and-wsl-work-locations) | Your own host; GitHub during installation | No |
| [Phone and work locations: relay](#relay) | `relay.pibot.space` or your own relay | No |
| [Phone and work locations: direct connection](#direct-connection-stun) | `stun.cloudflare.com`, `stun.chat.bilibili.com` (STUN) | Yes, once the relay is on |
| [Phone notifications](#phone-notifications) | Expo, Google Firebase (Android), Apple Push Notification service (iPhone) | Only if the phone allows notifications |
| [Phone offline replies](#phone-offline-replies) | The model provider, and a search service if you allow it, from the phone | No |
| [Bots using the phone](#bots-using-the-phone) | The Bot's model provider | No |
| [Messaging apps](#messaging-apps) | Telegram, WeChat, Feishu / Lark, DingTalk, WeCom, Slack, Discord (only platforms you enable) | No |
| [Problem reports](#problem-reports) | GitHub, in your browser | Only when you click |
| [Other](#other) | Links you open, spell-check dictionaries, the sandbox doctor | See below |

Pi Bot's own servers are reached only over HTTPS or WSS. STUN is a small UDP query that carries no content.

## Pi Bot's own servers

### Update checks

- **Receiver:** `pibot.space` (`/updates/` for version information, `/downloads/` for the update itself).
- **What is sent:** an ordinary request for the latest version information. The User-Agent carries only the app version, the operating system and the CPU type, for example `PiBot/0.3.1 (darwin; arm64)`. The update library normally adds a persistent random ID; Pi Bot replaces it with a fixed all-zero value, so no request can be linked to one installation. From 0.1.3, the first automatic check of each day (UTC) also carries one fixed header, `x-pibot-daily: 1`, so the server can count how many installations ran that day; the app keeps only the date of that last check, in its data folder. The server counts checks per day by version and platform (and, separately, those first-of-the-day checks), and these counts are the only thing it keeps. This is not telemetry: nothing about what you do in Pi Bot is sent, no request carries an identifier, and no extra request is made. Like any web server it sees your IP address; it does not store it.
- **When:** about one minute after the app starts, then every four hours while it runs, and whenever you click **Check for updates**. An update is downloaded only when you click **Update**, and installed only when you restart or quit.
- **Default:** on, in the installed app.
- **To stop it:** there is no setting for automatic checks. They only ever read version information; if you want none at all, block `pibot.space` in your firewall and update by downloading new versions yourself.

**Android phone app (from 0.1.0).** The app sends a plain HTTPS GET to `https://pibot.space/updates/android.json` without account, device or installation identifiers. The server can see your IP address and does not store it; it counts these requests per day, which is how phone use is estimated. Automatic checks are on by default and run at app startup, at most once a day. You can also check on demand from **Devices**. Offline mode skips these checks. The app downloads the APK from `pibot.space` only when you choose to download and install the update.

**iPhone and iPad app.** It makes no update checks: Apple's TestFlight handles updates. Only when you tap **Add shortcut** or **Add to Shortcuts** does it open the shortcut file on `pibot.space`.

### Role library

- **Receiver:** `roles.pibot.space`.
- **What is sent:** requests for the signed list of roles and group templates, and for the packs you install. No cookie, account or identifier is sent. Pi Bot checks the list's signature against keys built into the app, and each pack's size and SHA-256 against the list, before using anything.
- **When:** only when you click **Check for new roles**, install or update a role or template from it, or open a link to a role version your saved copy of the list doesn't have yet. Opening the role picker doesn't connect.
- **Default:** no request until you do one of these.
- **To stop it:** don't use the role library; the built-in roles and templates work without it.

### Connector library

- **Receiver:** `connectors.pibot.space`.
- **What is sent:** requests for the signed list of connector packages, and for the packages you install or update. No cookie, account or identifier is sent. Pi Bot checks the list's signature against keys built into the app, then each package's size and SHA-256 against the list, and that the network domains, keys and platforms the package declares match the list, before installing anything.
- **When:** once when you first open the online library under **Connections**; after that when you click **Check for updates**, or install or update an app. While an app from the library is installed, Pi Bot also fetches the same list by itself at most once a day, to see whether a version was withdrawn because of a problem. The comparison happens on this computer; the server is not told what you installed. If the list can't be fetched, nothing changes and it tries again the next day.
- **Default:** no request until you open the library, and no automatic check unless an app from it is installed.
- **To stop it:** don't use the connector library. The daily check has no switch of its own: it ends when you remove the apps you installed from the library, or you can block `connectors.pibot.space` in a firewall; installed apps keep working. Each installed connection reaches only the domains it lists; see [MCP servers and connected apps](#mcp-servers-and-connected-apps).

### Local model for finding memories by meaning

- **Receiver:** `pibot.space` (`/downloads/`).
- **What is sent:** one ordinary download request, about 45 MB, checked against a SHA-256. The model then runs on this computer and your memories stay there.
- **When / default:** off; downloaded only after you turn on **Find memories by meaning** with the built-in model. You can use Ollama on this computer instead.

The relay (`relay.pibot.space`) and `auth.pibot.space` are described under [Phone and work locations](#phone-and-work-locations) and [Gmail](#gmail).

## Models

### Model providers

- **Receiver:** the provider you set up in Settings › Models & API keys: OpenAI, Anthropic, Google, DeepSeek, OpenRouter, ModelGo (`api.modelgo.ai`), a cloud platform (Amazon Bedrock, Azure, Google Vertex AI, Cloudflare), a custom gateway, and so on. Each Bot can use a different one. ModelGo is off by default and only contacted if you configure it.
- **What is sent:** what the model needs to reply: the conversation, the Bot's persona and instructions, the memories it uses, file excerpts and web content it has read, tool results, and the images you attach. Your API key goes only to that provider. Requests name the app as "Pi Bot" (with the address pibot.space) for the provider's app attribution; no user identifier is added. For providers that support it, Pi Bot asks for longer prompt caching (up to 24 hours on some OpenAI models, 1 hour on Anthropic), which makes replies faster and cheaper; the provider's own terms govern that cache.
- **Auxiliary model:** Context compaction, handoffs, translation, persona drafts, and extracting information from web pages send the relevant content to the auxiliary model’s provider. By default this is the main model.
- **Memory maintenance:** Extracting memories from chats, sorting shared memories and Dream send relevant excerpts or memories to the configured auxiliary model. With no auxiliary model, maintenance uses the default text model. If that provider stays busy, Pi Bot may send the same content to another configured model provider. Dream’s local-only option limits cleanup to this machine.
- **When:** every time a Bot replies or uses a model. **Save & test** sends one short test request; **Fetch models** asks that provider (or your custom address) for its model list. Cloud platforms also contact their sign-in service, for example `oauth2.googleapis.com` for Google Vertex AI.
- **OpenRouter “Faster”:** when you turn it on, for the two DeepSeek Flash choices on OpenRouter, requests go through OpenRouter to Fireworks or Particle AI first, which process the conversation, including what Pi Bot reads from the screen. If neither can answer, OpenRouter chooses the provider. Off by default; turn **Faster** on or off in **Settings › Models & API keys**.
- **OpenRouter model list:** **Refresh model list** on the OpenRouter page downloads OpenRouter's public model list from `openrouter.ai`, without your key.
- **OpenRouter video generation:** When you have an OpenRouter API key saved and open the OpenRouter settings page, Pi Bot queries `openrouter.ai/api/v1/videos/models` with your key to list available video models and prices. When you confirm a video generation request on OpenRouter, the video prompt and any selected first-frame or reference image go to OpenRouter (`openrouter.ai`) and the chosen model's upstream provider, and the finished MP4 is downloaded from OpenRouter or its signed storage URL.
- **Default:** nothing is sent until you set up a model.
- **To run locally:** configure only local model providers. Ollama, LM Studio, oMLX and vLLM can run on your computer, where Pi Bot talks to them at `127.0.0.1`. The welcome flow looks for Ollama at `127.0.0.1:11434`, which also stays on the machine.
- **Proxy:** if you enter a proxy in Settings › Data & network › Network proxy, all provider traffic goes through it (except model servers on this computer). Pi Bot never picks up the system proxy by itself.

### Import memory distillation

Off by default. The preview names the model. For cloud models, it also shows estimated tokens and cost. If Ollama is available on this computer with cloud features disabled, distillation stays on this computer and is free. Otherwise, enabling **Distill memories** for this import allows Pi Bot to send redacted message text from the selected conversations to the named provider and model. Conversations marked sensitive or excluded are skipped. A one-time budget is the estimate plus 20%; when prices are unknown, the limit is in tokens. The import job and audit record the consent and model metadata without message text. Long-message attachments stay on the device. Distillation uses the message text shown in the imported chat.

### Judgment model (Jev)

- **Receiver:** TypeSafe (`api.typesafe.ai`, United States), with the TypeSafe API key you enter in Settings › Judgment model (Jev). TypeSafe says customer requests are not used to train models.
- **What is sent:** only the small piece each check you turned on needs, never file contents or keys; if the text contains a key saved in Pi Bot, nothing is sent for that check. The eight checks you can turn on in this version:

  | Check | What is sent |
  |---|---|
  | Tools or chat | That message, up to 2,000 characters |
  | Fast dispatch | That group message, plus the members' names and role descriptions |
  | Stall brake | The group's last 8 messages, up to 600 characters each |
  | Risk review, Risk labels | The kind of action, program name, file names (without full paths) and website domains, not the full command |
  | Draft equality, Private data, Unsupported claims | The draft, up to 4,000 characters, plus your message when needed |

  No screenshots are sent in this version. **Test connection** sends one made-up question. The activity records keep the check, size, time taken and outcome, never the content.
- **From the phone:** this doesn't happen in this version. Once available, only if you turn on **Also use on my phone** for that phone (after a confirmation that explains this), Jev and the **Phone fallback routing** check, which appears only once its evaluation has passed. The key then reaches that phone over its end-to-end encrypted paired session and is kept in the phone's secure storage. Only while neither the computer nor a resident host is reachable does the phone send the request text (a routine's instructions for a routine) and the names of the tools it has to TypeSafe, at most once per message or routine run. The phone's privacy ledger lists each request (TypeSafe, no content).
- **Default:** off. Jev, each check, automatic approval of low-risk actions and phone sharing are separate switches.
- **To stop it:** turn Jev or the check off, or remove the key. For the phone, turn off **Also use on my phone**, revoke or unpair it; the phone deletes its copy at its next sync with the computer (it cannot learn of the change while it is out of reach). In any case the phone deletes the key 14 days after its last sync with the computer, or earlier if its clock is set back before that sync; a later sync with sharing still on delivers it again.

### ChatGPT plan

- **Receiver:** Both options use `auth.openai.com` for sign-in and token refresh. **ChatGPT plan** model requests go to `api.openai.com`. **ChatGPT (Codex sign-in)** model requests go to `chatgpt.com`.
- **What is sent:** You sign in on OpenAI’s website. When you use a model, the conversation content it needs goes directly to OpenAI. Sign-in tokens are encrypted on this computer.
- **When:** When you choose to sign in, use a signed-in model, or the app refreshes the sign-in.
- **To stop it:** Open the relevant subscription under **Models & API keys** and choose **Disconnect**. You can disconnect each sign-in separately.

### Voice models

- **Receiver:** Hugging Face (`huggingface.co`) and ModelScope (`www.modelscope.cn`, mainland China), including the download servers they redirect to (`*.hf.co`, `*.huggingface.co`, `*.modelscope.cn`).
- **What is sent:** ordinary download requests with the User-Agent `Pi Bot`; no cookie, account or identifier. Each source is first asked for up to 1 KB of a small file to see which is faster, so both can see your IP address and which model you want. The download may then use both. Every file is checked against a fixed size and SHA-256. If you saved a proxy in Pi Bot, these downloads use it; otherwise they follow the system proxy.
- **Your voice:** it is turned into text on this computer, and spoken replies are made here too. Recordings are neither saved nor sent. The recognized text becomes an ordinary chat message, so it goes to the Bot's [model provider](#model-providers).
- **When:** only when you click **Download**, **Resume** or a download button with a size in **Settings › Voice**. The models are about 987 MB (accurate recognition), 169 MB (live recognition), 2 MB (voice detection) and 178 MB (spoken replies).
- **Default:** nothing is downloaded.
- **To stop it:** cancel the download, or don't download a model. **Delete** removes a downloaded one.

## What Bots do while working

### Web search

- **Receiver:** the search service chosen in Settings › Models & API keys › Web search:
  - **No API key (automatic)**, the default: DuckDuckGo (`html.duckduckgo.com`), falling back to Bing (`cn.bing.com` or `www.bing.com`) when DuckDuckGo can't be reached.
  - **DuckDuckGo** or **Bing** on their own.
  - **Brave Search API** (`api.search.brave.com`), **Tavily** (`api.tavily.com`) or **Keenable** (`api.keenable.ai`), with your API key.
  - **You.com**: `api.you.com` without a key (about 100 free requests per day), or `ydc-index.io` when you save an API key. An API key is optional.
  - **Self-hosted SearXNG**: only the address you enter.
- **What is sent:** the search terms the Bot writes, plus your key for Brave, Tavily, Keenable or You.com (when you have saved one). With Keenable, the Bot may add a sentence or two (at most 1,000 characters) about what it is looking for; it writes this itself and is told not to include personal details. Pi Bot also sends the app name `Pi Bot` in the `X-Keenable-Title` header on Keenable requests, and a User-Agent of `youdotcom-integration/w01fb0ss-pibot` only on You.com requests, and nothing about you or your device. Keenable logs search requests (the query and the results, with the request's IP address and user agent) under its default data policy; adding a key does not turn that off. Only an Enterprise zero-data-retention agreement with Keenable changes it. See [Keenable's data and privacy page](https://docs.keenable.ai/data-privacy). See [You.com's privacy policy](https://you.com/privacy).
- **When:** when a Bot searches the web. The keyless services ask in the chat the first time.
- **To stop it:** set **Visit websites** to **Never** in Settings › Permissions (for all Bots or for one Bot). This also blocks web search.

### Websites Bots visit

- **Receiver:** the websites a Bot opens, in its own browser or by fetching a page.
- **What is sent:** ordinary web requests. The Bot's browser is separate from yours and has none of your browser's sign-ins; it signs in only where you sign in for it or with an account you saved, and the first automatic sign-in and first form submission on each site ask you. By default it can't open addresses on this computer or your private network.
- **Pi Bot's browser extension:** if you install it (Chrome, Edge or Firefox), a Bot can work in your own browser, with that browser's sign-ins. The extension talks to the desktop app only through the browser's local native messaging; it sends nothing to Pi Bot's servers. The browser store installs and updates it.
- **Images in chat:** images that a reply links from the web aren't loaded automatically. Each one is fetched only when you click it.
- **Routines that check first:** this computer (or your resident host / phone) opens the address you entered, or reads through an app you connected, without going through any Pi Bot service. Saved text stays on the device.
- **The browser on a resident host:** if the host has no usable Chromium, Pi Bot downloads a pinned build from Google's download site (`storage.googleapis.com`) with your consent and checks its SHA-256.
- **Default:** allowed.
- **To stop it:** set **Visit websites** to **Ask** or **Never** in Settings › Permissions.

### Routine webhooks

- **Receiver:** the address you enter under **Send result to Webhook** in a routine: Feishu, DingTalk, Slack or your own service. This computer (or your resident host) sends it directly.
- **What is sent:** the routine's ID and name, the run ID, status, whether it needs attention and why, an error code, a redacted summary of the result (up to 1,800 characters) and the finish time. The User-Agent is `PiBot-Routine-Webhook/1.0`.
- **When:** as you choose: after every run, only when a run needs attention or fails, or only when it fails; **Send test** sends one test message. It gives up after 10 seconds without an answer, doesn't retry and doesn't follow redirects.
- **The other direction:** a webhook that *starts* a routine listens only on this computer's `127.0.0.1`; it isn't reachable from outside and sends nothing.
- **Default:** off. Only you can enter the address; a Bot can't set it for you.
- **To stop it:** turn off **Send result to Webhook** in that routine.

### Commands Bots run

- **Receiver:** package registries (`registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`), the sites on your **Allowed websites** list, and servers you set up yourself: SSH hosts in the command environment, and Git remotes when you push or pull from the Changes panel.
- **What is sent:** whatever the command sends. On macOS and Linux commands run in a sandbox: commands that run without asking can reach only the package registries and your list; with **Network** turned on in Settings › Permissions, commands you approve can use the network more widely. On Windows the same list applies when commands are isolated with WSL2 or the Windows native sandbox; when Pi Bot shows **Not isolated**, commands run directly as you and the list does not limit them. Commands you separately approve to run outside the sandbox are not limited by the list on any system.
- **Default:** on, within these limits.
- **To limit it:** turn off **Network** in Settings › Permissions to narrow what commands can reach from the sandbox. On Windows without isolation, turn isolation on, withdraw **Auto-approve runs commands directly on Windows**, or restrict **Run commands**. See [Approvals and permissions](../../guide/en/05-approvals-and-permissions.md#command-isolation-sandbox).

### Downloads for Windows command isolation

- **Receiver:** the official Alpine Linux download site (`dl-cdn.alpinelinux.org`). If it is slow or can't be reached, Pi Bot switches to a mirror in mainland China: Tsinghua (`mirrors.tuna.tsinghua.edu.cn`), Aliyun (`mirrors.aliyun.com`) or USTC (`mirrors.ustc.edu.cn`).
- **What is sent:** ordinary download requests without your content. The system file is checked against a fixed size and SHA-256, and the tools in it by Alpine's package signatures.
- **When:** when you click **Turn on isolation** on Windows and use Pi Bot's own distribution, about 51 MB in total. With your own distribution, only `bubblewrap` is installed if missing, from that distribution's package source. When Windows turns on WSL itself, Windows downloads it from Microsoft. The Windows native sandbox downloads nothing.
- **Default:** nothing until you click.

## Apps, MCP and skills

### MCP servers and connected apps

- **Receiver:** the service you connect.
  - **MCP by URL:** that address, and its sign-in page if it uses one.
  - **MCP started with `npx` or `uvx`:** the first start downloads the package from `registry.npmjs.org` or from PyPI. The server then runs in the sandbox and can reach only the domains it declares; on Windows without isolation this limit does not apply.
  - **Notion:** Notion's hosted MCP server (`mcp.notion.com`); you sign in with Notion in your browser. Read only.
  - **Local calendar, local contacts, Obsidian:** read on this computer, with no network.
- **What is sent:** what each call to that service needs. Writes and outgoing sends are confirmed each time.
- **When / default:** only after you add a connection and give it to a Bot. **Bring over from other AI tools** only reads settings on this computer.
- **To stop it:** remove the connection, or take it away from the Bot.

### Douyin (official CLI)

- **Receiver:**
  - **Program download:** on first use (or after disconnect), Pi Bot downloads the pinned release (`1.0.12`) over HTTPS from `lf-aihub.douyinpic.com` only, verifies its built-in byte length and SHA-256 digest, and stores it read-only inside Pi Bot’s own plugin data folder.
  - **Sign-in and reads:** `open.douyin.com` (Open Platform API requests and version checks) and `api.amemv.com` (QR sign-in, polling and token refresh). Traffic goes directly between your computer and Douyin and never passes through Pi Bot’s servers.
  - **Telemetry and metrics note:** Pi Bot launches the official CLI with `DOUYIN_OPEN_CLI_TELEMETRY=0` and `METRICS_LOG_LEVEL=none` to disable event reporting (`mcs.zijieapi.com`); however, Douyin’s closed-source binary may still attempt to contact its metrics endpoint (`bytetsd-router.byted.org`).
- **What is sent:** during sign-in and refresh, the CLI’s built-in device component sends device information to ByteDance; after sign-in, only read requests for your videos, video text and favourites are sent. Sign-in credentials stay in your system Keychain (or Windows DPAPI encrypted storage) where Pi Bot cannot read them. Sign-in QR codes appear only in the desktop connection details and never enter chat, logs, audit, mobile or messaging apps.
- **Proxy:** if you configure a proxy in Settings › Data & network › Network proxy, both the release download and CLI requests use it.
- **When / default:** off by default. No network requests occur until you click Connect on Douyin in Connections after reviewing its notice, download the pinned binary, and scan the QR code in connection details. Because the official program cannot sign in inside the sandbox, it runs outside the sandbox as you (pinned version, verified before every run, and audited).
- **To stop it:** click **Sign out** or **Delete program** in Douyin's connection details, or ask a Bot to disconnect Douyin: Pi Bot signs out when possible and deletes the downloaded program and plugin state folder.

### Gmail

The Gmail plugin is not in current releases yet; this is how it will connect once it ships, and none of it happens today.

The Gmail plugin has two sign-in methods:

- **Google authorization:** you sign in to Google in your system browser. Google requires a client secret that a desktop app can't keep, so the token exchange goes through Pi Bot's sign-in service `auth.pibot.space`:
  - On connecting, Pi Bot sends `auth.pibot.space` the sign-in parameters: the requested permissions, a one-time PKCE code and the local return address (`127.0.0.1`). Your refresh token comes back encrypted with a key only your computer holds.
  - Each time the plugin uses Gmail, it sends `auth.pibot.space` your refresh token and the client ID to get a short-lived access token. The access token is never saved.
  - Mail itself goes directly between your computer and Google (`gmail.googleapis.com`); `auth.pibot.space` never sees mail content.
- **App password:** Pi Bot talks to `imap.gmail.com` and `smtp.gmail.com` directly, with no Pi Bot server involved.
- **Default:** off until you connect Gmail.
- **To stop it:** disconnect Gmail in the plugin: the token is revoked directly with Google (`oauth2.googleapis.com`) and deleted. Or use the app password method.

### Skills

- **Import from link:** downloads the package from the link you paste: `github.com`, `codeload.github.com` and `api.github.com` for GitHub repositories, or the host of a `.zip` link. Checking a skill for updates from its source contacts the same place.
- **Prepare runtime** (for skills with Python or Node scripts): with your consent, Pi Bot downloads a fixed version of uv from GitHub (`github.com` and GitHub's file hosts), checks its SHA-256, and uses it to download Python (also from GitHub) and the skill's packages from PyPI (`pypi.org`, `files.pythonhosted.org`). Node packages come from `registry.npmjs.org`.
- **What is sent:** ordinary download requests; nothing about you or your files.
- **When / default:** only when you import, check for updates or prepare a runtime.

### External agents

- **Installing:** when you click **Download and create**, Pi Bot downloads a fixed version of the Codex or Claude Agent adapter from `registry.npmjs.org`, checking every file's SHA-256. You install other agents yourself by following the vendor's instructions; Pi Bot doesn't download them.
- **Running:** once an external agent joins as a Bot, it uses its own account and connects straight to its own vendor. It sends what you give that Bot and what it reads itself, under that vendor's terms.

  | Agent | Main connections |
  |---|---|
  | Codex | `api.openai.com`, `chatgpt.com`, `auth.openai.com` |
  | Claude Agent | `api.anthropic.com`, `claude.ai`, `platform.claude.com` |
  | Cursor | `cursor.com`, `cursor.sh` |
  | OpenCode | `opencode.ai`, `models.dev`, and the provider you set in OpenCode |
  | Antigravity | `daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com` and Google sign-in |
  | DeepSeek Harness | `api.deepseek.com`, `platform.deepseek.com`, `openrouter.ai` |
  | GitHub Copilot | `github.com`, `api.github.com`, and Copilot's services |
  | Kimi | `api.kimi.com`, `api.kimi.ai`, `api.moonshot.cn`, `api.moonshot.ai` and sign-in |
  | Qwen | `chat.qwen.ai`, `api.qwen.ai`, and Alibaba Cloud services such as `dashscope.aliyuncs.com` |
  | Cline | `api.cline.bot`, `app.cline.bot` |
  | Community presets and custom commands | Their own services, and the websites you enter when adding them |

- **Limits:** inside the sandbox, each agent can reach only its own sites and the ones you allow. Without isolation (if you turned that on for it on macOS or Linux, or on Windows without isolation), Pi Bot can't limit where it connects.
- **Telemetry:** Pi Bot switches off the usage statistics of Antigravity, DeepSeek Harness, GitHub Copilot, Kimi and Qwen when it starts them; others follow your settings in that agent.
- **Default:** off until you add one.

## Phone and work locations

### SSH and WSL work locations

- **Receiver:** the SSH host you entered, or a WSL distribution on this computer. Data goes only between the two, without the relay or any Pi Bot server.
- **During installation:** this computer downloads Pi Bot Runner from GitHub (`github.com` and GitHub's file hosts), checks it against a SHA-256 fixed in the app, and copies it over SSH or WSL. The other machine downloads nothing itself.
- **What is sent:** the files a Bot reads or writes, the commands it runs and their results. Pi Bot doesn't read your SSH private keys.
- **Default:** nothing until you add one.
- **To stop it:** click **Disconnect** or **Remove** in Settings › Remote access.

### Relay

- **Receiver:** the official relay `relay.pibot.space` (on Cloudflare), or your own relay if you set one up (see [Self-hosting the relay](../../guide/en/15-self-hosting-relay.md)).
- **What is sent:** end-to-end encrypted data between your computer, paired phones and work locations added with a pairing code; the relay can't read it and stores no chats. When one side briefly disconnects, the room may hold encrypted frames in a short-lived mailbox (at most 60 seconds or 512 KB, ciphertext only) so they deliver immediately on reconnect, and deletes them on delivery, overflow, or expiry. It sees IP addresses, connection times, frame sizes and which devices are online. The official relay counts accepted connections per day by device kind (computer, phone, work location), with no room ID, device or IP address.
- **When:** while **Allow paired devices to connect** is on (Settings › Remote access), and during pairing. A work location connects to the relay it was paired with.
- **Default:** off.
- **To stop it:** turn off **Allow paired devices to connect**, or choose a self-hosted relay under **Advanced**.

### Direct connection (STUN)

- **Receiver:** the service chosen under **Public address lookup (STUN)**. With **Auto** (the default for new installs), the computer asks both Cloudflare's (`stun:stun.cloudflare.com:3478`) and Bilibili's (`stun:stun.chat.bilibili.com:3478`) public STUN once on each network, compares which answered faster, and from then on the computer, phone and work locations use only the faster one (compared again every 6 hours on the same network). With **Cloudflare** (the earlier default, kept after upgrading), **Bilibili** or a **Custom** address, only that one is asked. **Test speed** sends one query from the computer to each service.
- **What is sent:** a small STUN query from your computer and from the phone or work location, so each learns its public IP address and port and they can try connecting directly. STUN sees only that public address; it never carries chats, files or other data.
- **On your local network:** devices find each other with mDNS (**Local network discovery**) and connect directly; that traffic never leaves your network. Pi Bot Runner started with `--listen` can also be reached at that address.
- **When:** while remote access is on and devices connect.
- **Default:** **Direct connection** is **Across networks (automatic)**; the text you accept before pairing a phone mentions it.
- **To stop it:** set **Direct connection** to **Same network only** (Settings › Remote access › Advanced); devices then connect directly only on the same network, use the relay otherwise, and contact no STUN service. You can also pick a single service or enter your own STUN address. **Local network discovery** can be turned off there too.

### Phone notifications

- **Receiver:** Expo's push service (`exp.host`), and the service that delivers the notification: Google Firebase Cloud Messaging on Android, Apple Push Notification service (APNs) on iPhone and iPad.
- **What is sent:** the phone gets a push token from Expo (to issue it, Expo receives the push token the system gave this phone and a random installation ID, with no account or personal details). When a Bot needs approval or a task finishes or fails, your computer asks the relay to send a push through Expo. It contains only a fixed sentence ("Approval requested", "Task completed", "Task failed") and an encrypted reference that only your phone can read: no chat, approval content or Bot output. To wake the phone app when the computer needs one of the phone's capabilities, a push with no visible text is sent the same way (Android only).
- **Default:** only if you allow notifications on the phone.
- **To stop it:** turn off notifications for Pi Bot in the phone's settings, or unpair the phone.

### Phone offline replies

- **Receiver:** the model provider of each Bot you allow, called directly from the phone.
- **What is sent:** the same kind of content as on the computer: the conversation, the Bot's persona and the memories you selected. The keys sync to the phone only after you turn this on. The phone's privacy ledger lists each request (provider, model, number of messages, never the content).
- **Search and web pages:** with **Also give the … search key to the phone** on, the phone sends search terms straight to that service. It asks each time before reading a public web page, reads it once and sends no sign-ins.
- **When:** only while neither the computer nor a resident host is reachable.
- **Default:** off; turn it on per phone in Settings › Remote access › that phone › **When this computer is offline**.
- **To stop it:** turn it off there, revoke the phone or unpair; the keys on the phone are deleted.

### Bots using the phone

- **Receiver:** that Bot's model provider. Between the phone and the computer it travels over the end-to-end encrypted connection described above.
- **What is sent:** the text the Bot sees on the screen (including notifications and pop-ups) and any screenshots you allowed, as part of the conversation. Banking, wallet, payment, password manager and authenticator apps are neither read nor sent.
- **iPhone Shortcuts:** only the text an action needs, such as a recipient and message, goes to Apple's Shortcuts app.
- **Phone connection tool on the computer:** a third-party program you install yourself. Its own anonymous usage statistics are on by default and can be turned off in its settings. Pi Bot doesn't download it and doesn't control where it connects.
- **Default:** off.
- **To stop it:** turn off the switch on the phone under **Devices › Capabilities**, or the one on the computer in Settings › Remote access › **Bots operating phones**.

### Messaging apps

- **Receiver:** only the official servers of the platforms you explicitly connect in Settings › Remote access › Messaging apps (outbound connections directly from your computer; traffic never passes through Pi Bot's relay or any Pi Bot server):
  - **Telegram:** `api.telegram.org` (long polling and Bot API).
  - **Feishu / Lark:** Feishu Open Platform (`open.feishu.cn`) or Lark (`open.larksuite.com`) persistent connection and OpenAPI.
  - **DingTalk:** DingTalk Open Platform (`api.dingtalk.com`) Stream mode and OpenAPI.
  - **WeChat:** Tencent's WeChat bot service. The code and its status come from `ilinkai.weixin.qq.com` (WeChat may move this to another `*.weixin.qq.com` address); everything after that uses the `*.weixin.qq.com` address WeChat names when you sign in (long polling). Nothing is contacted before you click **I understand, show the code**. If the phone shows digits while you sign in, the digits you type are sent to WeChat too. Once connected, it sends the replies, questions and approvals you get in WeChat, the “typing” state, and Pi Bot's name and version. The sign-in token stays in your system keychain; conversation tokens stay in memory only.
  - **WeCom:** WeCom Smart Bot persistent connection and API (`qyapi.weixin.qq.com`).
  - **Slack:** Slack Socket Mode and Web API (`slack.com`, `wss-primary.slack.com`).
  - **Discord:** Discord Gateway and REST API (`discord.com`, `gateway.discord.gg`).
- **What is sent:** messages (including images and files) you and authorized people send to Pi in that app, Bot replies, approval cards, and notifications you turn on. Images and files you send to a Bot are downloaded to Pi Bot's data folder on this computer. Notifications about conversations started on your computer or phone send only a short line (such as "Mia: reply finished") by default; summaries are sent only if you enable **Include a short summary**. Bot tokens and secrets stay in your system keychain and never enter logs or model prompts. Message text and attachment contents are not stored in channel routing tables or audit logs (audit records only platform, conversation, Bot, text length, attachment count and total size, pairing, access changes and approval outcomes).
- **Proxy:** if you configure a proxy in Settings › Data & network › Network proxy, messaging app connections use it.
- **When:** only after you review the disclosure, paste credentials (for WeChat, scan a code), and enable that platform while this computer is running. Pi does not reply while your computer sleeps or is off.
- **Default:** all off.
- **To stop it:** toggle the platform off in Settings › Remote access › Messaging apps to disconnect immediately, or click **Remove** to delete its saved credentials, paired people and group mappings (your Pi Bot chat history stays).

## Problem reports

- **Open on GitHub** (your avatar › **Report a problem**) opens a prefilled issue on Pi Bot's GitHub repository in your browser. The address carries only the title and description you wrote, the app version and the operating system. Nothing is sent until you post it on GitHub yourself.
- **Export logs** saves redacted logs to a file on your computer. They contain no chat text, file contents or keys; you decide whether to send them to anyone.

## Other

- **Links you open:** buttons such as the website, **Open download**, browser extension store pages, provider sign-up pages or **Manage usage** for a ChatGPT plan open in your default browser, and only when you click them.
- **Spell-check dictionaries:** on Windows and Linux, the spell checker built into the app's text fields (part of Electron) may download a dictionary for your language from Google's servers. Only the dictionary file is requested. On macOS the system spell checker is used.
- **Sandbox doctor:** running the app with `--sandbox-doctor` (see [Approvals and permissions](../../guide/en/05-approvals-and-permissions.md#sandbox-doctor)) sends test requests to `example.com` and `example.org`, with no chat, file content or keys.

## Using Pi Bot fully offline

Choose a local model, set **Visit websites** to **Never** and turn off **Network** in Settings › Permissions, and leave the judgment model, routine webhooks and external agents off; conversations and files then stay on this computer. Desktop update checks and anything you start yourself (role library, skill imports, plugins) still connect as described above. See [Privacy and security](../../guide/en/13-privacy-and-security.md#fully-offline-use).
