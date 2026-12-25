# 13 · Privacy and security

Pi Bot's brain runs on your own computer: chat history, settings, memory and audit records stay on this machine. This page explains what stays local, what leaves and where it goes, and how Pi Bot limits what Bots can do.

On this page:

- [What stays local](#what-stays-local)
- [What leaves your computer](#what-leaves-your-computer)
- [No telemetry](#no-telemetry)
- [Keys](#keys)
- [Limits on what Bots can do](#limits-on-what-bots-can-do)
- [Traceability](#traceability)
- [Fully offline use](#fully-offline-use)

## What stays local

- Chat history, topics and attachments
- Bot settings, personas, skills and memory
- Routines and to-dos
- Activity records (audit), work receipts and change checkpoints
- Contents of the local calendar, contacts and Obsidian knowledge (read by Bots according to your permissions)

All of this is in the local data folder (see [12 · Updates and data](12-updates-and-data.md#where-your-data-is-stored)).

## What leaves your computer

Data leaves this computer only in the cases you choose:

| Recipient | What | When |
|---|---|---|
| The model provider you chose | Conversation content, relevant file excerpts and web content the Bot read | When you use an online model. With a local model (such as Ollama) nothing leaves |
| The auxiliary model's provider | Relevant content for context compaction, handoffs, translation, web extraction | If you chose an auxiliary model; by default it follows the main model |
| The search service | Search terms | When a Bot searches the web; you choose the service, and keyless services ask the first time |
| Websites Bots visit | Ordinary web requests | When a Bot visits a site; allowed by default, and you can set Visit websites to Ask in permissions |
| Connected services (such as Notion, MCP servers) | What a call to that service needs | After you connect them and give them to Bots; writes and outgoing sends are confirmed each time |
| TypeSafe (judgment model, Jev) | The small amount each check needs, such as a message, a draft, or the kind of action and website domain | Off by default; only after you enter a key and turn on each check |
| The webhook address you entered (Feishu, DingTalk, Slack and others) | A routine's name, result, reason and redacted summary | Off by default; only for routines you set it up for |
| An external agent's provider (such as Anthropic or OpenAI) | What you send to that Bot and what it reads itself, sent by the agent directly | When you add an external agent Bot and give it work |
| The relay | End-to-end encrypted data (the relay can't read it), IP address, connection times, frame sizes, presence | After you turn on **Allow paired devices to connect**, when phones and work locations added with a pairing code connect |
| A STUN service (Auto: the faster of Cloudflare and Bilibili; or one of them, or your own) | Only a query for your public IP address; no data | When paired devices try to connect directly across networks, and when you press Test speed; can be set to Same network only |
| roles.pibot.space | Requests for the role library and the packs you install; no identifier | When you check or install from the role library |
| connectors.pibot.space | Requests for the connector library and the packages you install; no identifier | When you open the connector library, check for updates or install from it; while an app from it is installed, also at most once a day to see whether a version was withdrawn |
| Download sites such as GitHub and Alpine Linux | Ordinary download requests without your content | After you install or agree to a download: work location files, the Linux system used for command isolation on Windows, skills and tools |
| pibot.space | Only reads the latest version information; the request carries just the app version and platform, no identifier or usage data; the first automatic check each day adds one fixed marker used to count installs in use per day | When checking for updates (shortly after start, then every few hours) |

With a ChatGPT plan, conversations go straight to OpenAI with no other server involved.

Work locations added over SSH or WSL talk to this computer directly, without the relay. When a Bot uses your phone, the text it sees on the screen goes to that Bot's model as part of the conversation.

The complete list, including skills, plugins, external agents and phone notifications, with how to turn each one off: [Outbound connections](../../privacy/en/outbound-connections.md).

## No telemetry

Pi Bot collects no usage data and doesn't report crashes automatically. There are two ways to report a problem, both done by you: open a prefilled GitHub issue in your browser (you decide whether to post it), or export redacted logs and send them yourself. Neither contains chats, file contents or keys.

## Keys

![An empty API key field; the system protects it after saving](../images/en/provider-openai.png)

- API keys, sign-in tokens and saved account passwords are encrypted with the system secret store on this computer.
- After saving, the interface shows only the last 4 characters of a key.
- Keys are never written to logs, sent to the interface, or shown to Bots and models. When the Bot browser signs in with a saved account, neither the Bot nor the model sees the password.
- The model keys needed for the phone's offline mode sync to a paired phone only after you turn it on, and are cleared when you revoke or unpair.

## Limits on what Bots can do

- **Permission checks**: every tool a Bot calls goes through a permission check, with no way around it (see [5 · Approvals and permissions](05-approvals-and-permissions.md)).
- **Working folders**: by default Bots write only in working folders; writes elsewhere are confirmed each time, read-only references can't be written, and sensitive folders that hold passwords and keys are off limits.
- **Command isolation**: on macOS and Linux, commands run in a sandbox and network access is limited by the Allowed websites list. On Windows, commands can be isolated with WSL2 or the Windows native sandbox; with neither, Pi Bot shows **Not isolated** and Bots ask more often (see [Command isolation on Windows](05-approvals-and-permissions.md#command-isolation-on-windows)).
- **The Bot's browser**: completely separate from your browser, with none of your sign-ins; by default it can't open this computer's or private network addresses.
- **Computer use**: each task asks first; password managers, terminals and system security apps are always blocked; a global shortcut stops everything.
- **Phone use**: off by default; banking, wallet, payment and password apps are always blocked, and sending, paying and deleting ask every time.
- **Sending externally**: sending as you (for example an email) is confirmed every time.
- **Untrusted content**: web pages, files and model output are treated as untrusted and never executed as instructions.

## Traceability

![Check actions, approvals, and deliverables in a work receipt](../images/en/work-receipt.png)

- **Work receipts**: each run lists what it read, what it changed, which commands ran, which approvals it went through, what it cost and what wasn't verified.
- **Activity records**: every approval, run and outgoing action, stored only on this computer.
- **Changes panel**: every file change can be reviewed line by line and discarded; checkpoints are kept automatically before changes.

## Fully offline use

Choose a local model (such as Ollama) in the welcome flow or in Settings › Models & API keys, set **Visit websites** to **Never** and turn off **Network** in Settings › Permissions, and leave the judgment model and webhooks off; then conversations and files don't leave this computer.
