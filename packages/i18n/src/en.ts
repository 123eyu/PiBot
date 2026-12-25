// Assembles the English strings for the shared interface.
import { botBrowserEn, browserDebugEn } from "@pibot/browser-contract/i18n";
import { channelsEn } from "@pibot/channels-contract/i18n";
import {
  computerGuardEn,
  computerHandoffEn,
  computerUseEn,
} from "@pibot/computer-use-contract/i18n";
import { credentialsEn, secretEn } from "@pibot/credentials-contract/i18n";
import { externalAgentsEn } from "@pibot/external-agents-contract/i18n";
import { mediaEn } from "@pibot/images-contract/i18n";
import { judgmentEn } from "@pibot/judgment-contract/i18n";
import { providersEn } from "@pibot/models-contract/i18n";
import { officeEn } from "@pibot/office-contract/i18n";
import {
  builtinAppsEn,
  connectionDrawerEn,
  connectionsEn,
  connectorsEn,
  knowledgeEn,
} from "@pibot/plugins-contract/i18n";
import { remoteEn } from "@pibot/remote-contract/i18n";
import { routineProposalsEn, routinesEn } from "@pibot/routines-contract/i18n";
import { skillsEn, teachEn, workflowsEn } from "@pibot/skills-contract/i18n";
import {
  botContactEn,
  builtinEn,
  piHealthEn,
  piManagerEn,
  piSettingsEn,
  teamsEn,
} from "@pibot/teams-contract/i18n";
import { videoEn } from "@pibot/videos-contract/i18n";
import { changesEn, managedResourcesEn } from "@pibot/workspaces-contract/i18n";
import { mergeTranslations } from "./merge-translations.ts";
import { activityEn } from "./sections/activity.ts";
import { activityPlainEn } from "./sections/activity-plain.ts";
import { agentReviewEn } from "./sections/agent-review.ts";
import { agentWorkEn } from "./sections/agent-work.ts";
import { appMenuEn } from "./sections/app-menu.ts";
import { autoCheckEn } from "./sections/auto-check.ts";
import { backgroundEn } from "./sections/background.ts";
import { backgroundRecordsEn } from "./sections/background-records.ts";
import { botHooksEn } from "./sections/bot-hooks.ts";
import { capabilitiesEn } from "./sections/capabilities.ts";
import { chatEn } from "./sections/chat.ts";
import { commandAccessEn } from "./sections/command-access.ts";
import { conversationImportEn } from "./sections/conversation-import.ts";
import { draftsEn } from "./sections/drafts.ts";
import { executionEn } from "./sections/execution.ts";
import { filePreviewEn } from "./sections/file-preview.ts";
import { foldersEn } from "./sections/folders.ts";
import { globalNoticeEn } from "./sections/global-notice.ts";
import { groupEn } from "./sections/group.ts";
import { independentBackgroundEn } from "./sections/independent-background.ts";
import { keychainEn } from "./sections/keychain.ts";
import { languagePacksEn } from "./sections/language-packs.ts";
import { linuxStartupEn } from "./sections/linux-startup.ts";
import { liveIslandEn } from "./sections/live-island.ts";
import { memoryGraphEn } from "./sections/memory-graph.ts";
import { memoryLocalEn } from "./sections/memory-local-model.ts";
import { memorySettingsEn } from "./sections/memory-settings.ts";
import { messageActionsEn } from "./sections/message-actions.ts";
import { networkEn } from "./sections/network.ts";
import { nowViewEn } from "./sections/now-view.ts";
import { panelsEn } from "./sections/panels.ts";
import { permissionsEn } from "./sections/permissions.ts";
import { personalTodosEn } from "./sections/personal-todos.ts";
import { policyExplanationEn } from "./sections/policy-explanation.ts";
import { providerAuthEn } from "./sections/provider-auth.ts";
import { providerImportEn } from "./sections/provider-import.ts";
import { receiptEn } from "./sections/receipt.ts";
import { runtimeEn } from "./sections/runtime.ts";
import { settingsPagesEn } from "./sections/settings-pages.ts";
import { setupEn } from "./sections/setup.ts";
import { toolFoldEn } from "./sections/tool-fold.ts";
import { toolNamesEn } from "./sections/tool-names.ts";
import { topicWorkplaceEn } from "./sections/topic-workplace.ts";
import { voiceInputEn } from "./sections/voice-input.ts";
import { workspaceEn } from "./sections/workspace.ts";
import { wslIsolationEn } from "./sections/wsl-isolation.ts";
import { yoloEn } from "./sections/yolo.ts";
import type { TranslationTable } from "./zh.ts";

const common = {
  "app.name": "Pi Bot",
  "common.back": "Back",
  "common.continue": "Continue",
  "common.getStarted": "Get started",
  "common.skip": "Skip",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.delete": "Delete",
  "common.replace": "Replace",
  "common.retry": "Try again",
  "common.loading": "Loading…",
  "common.search": "Search",
  "combobox.searchPlaceholder": "Search by name or ID…",
  "combobox.searchCategories": "Search categories",
  "combobox.noResults": "No matching options",
  "combobox.moreResults": "{count} more options. Keep typing to narrow the results.",
  "datePicker.placeholder.date": "Pick a date",
  "datePicker.placeholder.datetime": "Pick a date and time",
  "datePicker.placeholder.time": "Pick a time",
  "datePicker.previousMonth": "Previous month",
  "datePicker.nextMonth": "Next month",
  "datePicker.today": "Today",
  "datePicker.tomorrow": "Tomorrow",
  "datePicker.nextMonday": "Next Monday",
  "datePicker.clear": "Clear",
  "datePicker.time": "Time (24-hour)",
  "datePicker.hour": "Hour",
  "datePicker.minute": "Minute",
  "common.optional": "Optional",
  "common.comingSoon": "Coming soon",
  "common.unsupported": "Not yet supported on this platform",
  "language.label": "Language",
  "language.zh": "中文",
  "language.en": "English",
  "language.system": "System",
  "language.note": "Changes menus and buttons only. Bots reply in the language you use.",
  "theme.label": "Appearance",
  "theme.light": "Light",
  "theme.dark": "Dark",
  "theme.system": "System",
  "theme.preview": "{theme} appearance preview",
  "chatFont.label": "Text size",
  "chatFont.small": "Small",
  "chatFont.medium": "Medium",
  "chatFont.large": "Large",
  "chatFont.extraLarge": "Extra large",
  "welcome.eyebrow.intro": "WELCOME TO PI BOT",
  "welcome.eyebrow.model": "STEP 2 · MODEL",
  "welcome.eyebrow.helper": "STEP 3 · HELPER",
  "welcome.eyebrow.permissions": "STEP 4 · PERMISSIONS (OPTIONAL)",
  "welcome.eyebrow.permissionsStep": "STEP {step} · PERMISSIONS (OPTIONAL)",
  "welcome.eyebrow.chat": "STEP {step} · CHAT",
  "welcome.step.intro": "Intro",
  "welcome.step.model": "Model",
  "welcome.step.helper": "Helper",
  "welcome.step.permissions": "Permissions",
  "welcome.step.chat": "Chat",
  "welcome.title": "A team of named Bots,\nworking on your own computer",
  "welcome.subtitle":
    "{count} quick steps, about two minutes: pick a model, invite a helper, grant optional permissions, and start chatting.",
  "welcome.subtitleNoPerms":
    "3 quick steps, about two minutes: pick a model, invite a helper, and start chatting.",
  "welcome.start": "Start",
  "welcome.progress": "Step {step} of {total}",
  "welcome.progressNamed": "Step {step} of {total}: {name}",
  "welcome.value.team.title": "Like running a small team",
  "welcome.value.team.body":
    "Direct chats, group chats, and routines; each Bot has its own name, specialty, and memory.",
  "welcome.value.local.title": "The brain stays on your machine",
  "welcome.value.local.body":
    "Chats, files, and keys stay local; only what you send to the model leaves.",
  "welcome.value.approval.title": "You approve what matters",
  "welcome.value.approval.body":
    "Running commands, sending things out, and controlling apps ask you first, and every step is logged.",
  "welcome.theme.lightShort": "Light",
  "welcome.theme.darkShort": "Dark",
  "welcome.stage.hello": "Hi, I’m Pi 👋",
  "welcome.stage.pillTeam": "A team",
  "welcome.stage.pillLocal": "On your computer",
  "welcome.stage.pillApproval": "You approve",
  "welcome.stage.pickModelTitle": "Pick a model",
  "welcome.stage.pickModelSub": "Pi uses it to think and reply",
  "welcome.stage.waitingBrowser": "Waiting for browser approval…",
  "welcome.stage.waitingOllama": "Waiting for Ollama…",
  "welcome.stage.connectedBubble": "Ready to think ✨",
  "welcome.stage.connectedVia": "Via {provider} · Connected",
  "welcome.stage.connectedDirect": "{provider} · Connected",
  "welcome.stage.helperWelcome": "Welcome, {name}!",
  "welcome.stage.helperSolo": "Just the two of us works too 🙂",
  "welcome.stage.readyBubble": "Ready! Tell me one thing on your mind today 🙌",
  "welcome.stage.externalReadyBubble": "{name} is ready ✨",
  "welcome.stage.externalChatBubble": "All set! Pick something to hand to {name} 🙌",
  "welcome.stage.pairReadyBubble": "Pi and {name} are both ready ✨",
  "welcome.stage.pairWithHelperBubble": "{agent} and {helper} are joining!",
  "welcome.stage.pairChatBubble": "Both ready! Chat with either of us first 🙌",
  "welcome.privacy.intro":
    "Chats, files, and keys stay on this computer. Pi Bot collects no usage data.",
  "credentialStore.darwin": "system Keychain",
  "credentialStore.win32": "Windows credential store",
  "credentialStore.linux": "system keyring",
  "credentialStore.other": "system credential store",
  "welcome.privacy.model":
    "Keys are encrypted and kept in the {store}. Pi Bot keeps them out of uploads and logs. You can change them in Settings · Models & API keys.",
  "welcome.privacy.helper":
    "Pi can chat about anything; helpers specialize in one area. Invite more anytime or put them in a group.",
  "welcome.privacy.permissions":
    "Only captures app windows you allow, never types into password fields; every step is logged and can be stopped anytime.",
  "welcome.privacy.chat":
    "Bots always ask before running commands, sending things out, or operating apps — and you can reply from your phone too.",
  "welcome.model.title": "Which model should Pi think with?",
  "welcome.model.subtitle":
    "Pick one you already have. Not sure? Start with OpenRouter — one account unlocks many models.",
  "welcome.model.detectedAgentsOne": "{agents} is installed here.",
  "welcome.model.detectedAgentsMany": "{agents} are installed here.",
  "welcome.model.detectedAgentsMore": "{agents} ({count} total) are installed here.",
  "welcome.model.detectedAgentsActionOne": "Start with it instead of setting up a model",
  "welcome.model.detectedAgentsActionMany": "Start with them instead of setting up a model",
  "welcome.model.skipForExternal": "Skip model setup and use an external agent only",
  "welcome.model.agentAdd": "Add",
  "welcome.model.agentDownloadAndAdd": "Download & add",
  "welcome.model.agentDownloading": "Downloading…",
  "welcome.model.agentAddedChip": "Added",
  "welcome.model.agentNeedsAdapter": "First use downloads adapter ({size})",
  "welcome.model.agentInstallingAdapter": "Downloading and verifying {name}’s adapter…",
  "welcome.helper.externalTitle": "Invite external agents on this computer",
  "welcome.helper.externalSubtitle":
    "Uses your existing accounts at no extra charge; runs in Pi Bot’s sandbox without reading your tokens.",
  "welcome.helper.agentBillingNote": "Uses your existing {vendor} account, no extra charge",
  "welcome.external.stepTitle": "Invite an external agent on this computer",
  "welcome.external.stepSubtitle":
    "Use a coding assistant you’re already signed in to at no extra charge. You can set up a model for Pi anytime in Settings.",
  "welcome.external.needOneToContinue": "Add an external agent to continue",
  "welcome.external.backToModelNote":
    "Built-in helpers need a model for Pi. Want to use built-in helpers too?",
  "welcome.external.backToModelLink": "Go back to model setup",
  "welcome.external.ready": "External Bot added",
  "welcome.external.readyNamed": "{name} is ready",
  "welcome.external.readyNote":
    "You can open its chat now and set up a model for Pi later in Settings.",
  "welcome.external.readyStarterSubtitle":
    "Click a starter to send it to {name}, or type your own.",
  "welcome.external.chat": "Open chat",
  "welcome.external.chatNamed": "Chat with {name}",
  "welcome.external.piLaterFootnote": "You can set up a model for Pi anytime in Settings",
  "welcome.external.starter.explore": "Map out this project’s directory structure and entry points",
  "welcome.external.starter.review":
    "Review recent changes and flag potential risks or improvements",
  "welcome.external.starter.debug": "Help me trace this error and propose a minimal fix",
  "welcome.external.starter.test": "Write unit tests covering key edge cases for this core module",
  "welcome.both.readyTitle": "Pi and {name} are both ready",
  "welcome.both.readySubtitle":
    "Both are pinned in your sidebar — pick who to chat with first and switch anytime.",
  "welcome.both.pickFirstLabel": "Who to chat with first",
  "welcome.both.chatPiFirst": "Chat with Pi first",
  "welcome.both.chatAgentFirst": "Chat with {name} first",
  "welcome.both.startChat": "Start chatting",
  "welcome.both.footerTip":
    "Both Pi and {agent} are pinned in your sidebar; connect your phone via Settings · Remote access.",
  "welcome.both.footerTipWithHelper":
    "Pi, {agent}, and {helper} are ready in your sidebar; connect your phone via Settings · Remote access.",
  "welcome.model.route": "Model source",
  "welcome.model.recommended": "Recommended · OpenRouter",
  "welcome.model.deepseek": "DeepSeek",
  "welcome.model.deepseekShort":
    "The official API: low cost, good with tools; DeepSeek V4.1 Flash is picked.",
  "welcome.model.deepseekPrivacy": "Messages go straight to DeepSeek, with no relay in between.",
  "welcome.model.deepseekGetKey": "Get an API key at DeepSeek",
  "welcome.model.openrouter": "OpenRouter",
  "welcome.model.recommendedTag": "Recommended",
  "welcome.model.recommendedNote": "One account for many models, including free ones",
  "welcome.model.recommendedPrivacy":
    "Sign in and approve — your key is saved encrypted locally without copying. Free models work with no credit added.",
  "welcome.model.openrouterSignIn": "Sign in & connect",
  "welcome.model.openrouterHaveKey": "Already have a key?",
  "welcome.model.openrouterPasteKey": "Paste a key",
  "welcome.model.openrouterWaitingTitle": "Opened OpenRouter in your browser",
  "welcome.model.openrouterWaitingBody":
    "Sign in and click Authorize — this page connects automatically.",
  "welcome.model.waitingHint": "Browser didn’t open?",
  "welcome.model.waitingManual": "Paste callback code",
  "welcome.model.waitingTimeout": "We’ll let you know after 5 minutes",
  "welcome.model.cancelledTitle": "Not connected: cancelled in browser",
  "welcome.model.cancelledBody":
    "Nothing was saved. Try again, or paste an OpenRouter API key directly.",
  "welcome.model.pasteKeyButton": "Paste a key",
  "welcome.model.networkFailTitle": "Couldn’t reach {host}",
  "welcome.model.networkFailProxy":
    "This computer may need a proxy to connect. System proxy {proxy} was detected — try with it?",
  "welcome.model.networkFailNoProxy":
    "Check your internet connection or configure a network proxy.",
  "welcome.model.useSystemProxy": "Retry with this proxy",
  "welcome.model.manualProxy": "Set proxy manually",
  "welcome.model.switchOllama": "Use local Ollama",
  "welcome.model.connectedTitle": "Connected to {provider}",
  "welcome.model.usingModel": "Pi will start with {name}",
  "welcome.model.disconnect": "Disconnect",
  "welcome.model.getKey": "Get an API key at OpenRouter",
  "welcome.model.recommendedModel": "Pi will start with {name}",
  "welcome.model.changeModel": "Change",
  "welcome.model.local": "Local · Ollama",
  "welcome.model.localNote": "Fully offline and free — conversations never leave this computer",
  "welcome.model.apiKey": "I have an API key",
  "welcome.model.apiKeyNote":
    "Connect to a model provider of your choice. The provider charges for usage.",
  "welcome.model.openrouterShort":
    "One account for many models — pay-as-you-go, free models included",
  "welcome.model.chatgptNote": "Uses your existing ChatGPT subscription, no extra charge",
  "welcome.model.apiKeyShort": "Direct to your provider, billed by them — paste to auto-detect",
  "welcome.model.chatgptBody":
    "Sign in to ChatGPT in your browser. Uses your plan’s allowance at no extra cost; chats go straight to OpenAI.",
  "welcome.model.chatgptSignIn": "Sign in with ChatGPT",
  "welcome.model.chatgptNoPlanTitle": "This account has no paid ChatGPT plan",
  "welcome.model.chatgptNoPlanBody":
    "Requires Plus, Pro, or Team. Switch accounts, or use OpenRouter (free models included).",
  "welcome.model.chatgptSwitchAccount": "Sign in with another account",
  "welcome.model.useOpenRouter": "Use OpenRouter",
  "welcome.model.chatgptPlans": "Supported plans",
  "welcome.model.plan.go": "Go",
  "welcome.model.plan.plus": "Plus",
  "welcome.model.plan.pro": "Pro",
  "welcome.model.plan.business": "Business",
  "welcome.model.sponsorSubtitle": "Sponsored model service — use its API key",
  "welcome.model.keyPlaceholder": "Paste your API key (e.g. sk-ant-... / sk-or-... / AIza...)",
  "welcome.model.keyDetecting": "Detecting provider…",
  "welcome.model.keyDetectedTitle": "Detected: {provider} key",
  "welcome.model.keyDetectedModels": "Found {count} models · Pi will start with {name}",
  "welcome.model.keyDetectedModels.one": "Found {count} model · Pi will start with {name}",
  "welcome.model.keyInvalidTitle": "{provider} says this key is invalid",
  "welcome.model.keyInvalidBody":
    "A few characters may be missing, or the key was revoked in {provider}. Nothing was saved.",
  "welcome.model.keyRepaste": "Paste again",
  "welcome.model.keyOpenConsole": "Open {provider} console",
  "welcome.model.keyAmbiguous": "Multiple providers use this key format — pick which one:",
  "welcome.model.keyUnknown":
    "Couldn’t recognize the provider from this key. Pick one from the list.",
  "welcome.model.keyFullListHint": "Company gateway, cloud credentials, or local server?",
  "welcome.model.keyFullList": "Choose from list",
  "welcome.model.keyBackToPaste": "Back to quick paste",
  "welcome.model.keyChange": "Use another key",
  "welcome.model.continueNeedModel": "Connect a model to continue",
  "welcome.model.continueWaitingBrowser": "Waiting for approval in your browser",
  "welcome.model.continueWaitingOllama": "Install Ollama and a model to continue",
  "welcome.model.proxyStatusSystem": "Using system proxy",
  "welcome.model.proxyStatusCustom": "Using proxy ({address})",
  "welcome.model.proxyStatusDirect": "Direct connection",
  "welcome.model.proxyChange": "Change proxy",
  "welcome.model.proxyToggle": "Need a proxy? Set up a network proxy",
  "welcome.model.proxyFromError": "Set up a network proxy",
  "welcome.model.proxyHint":
    "In some regions, model services such as Google and OpenAI need a proxy.",
  "welcome.model.chatgptAfter":
    "After signing in, choose a model here. You can change it or disconnect later in Settings › Models & API keys › Subscriptions › ChatGPT plan.",
  "welcome.model.detecting": "Looking for Ollama…",
  "welcome.model.detected": "Connected to Ollama · {count} models",
  "welcome.model.detected.one": "Connected to Ollama · {count} model",
  "welcome.model.notDetected": "Ollama isn’t installed yet",
  "welcome.model.ollamaNotInstalledBody":
    "Once you install Ollama and pull a model, this page detects it automatically.",
  "welcome.model.installOllama": "Open Ollama download",
  "welcome.model.ollamaGuide": "How to pick a model",
  "welcome.model.ollamaGuideBody":
    "8 GB RAM: try qwen2.5:3b or llama3.2:3b. 16 GB+: try qwen2.5:7b or qwen3:8b. Run `ollama pull <model>` in Terminal to download.",
  "welcome.model.ollamaWaiting": "Waiting for Ollama… 16 GB+ RAM works best",
  "welcome.model.noLocalModels":
    "Ollama is running, but no models are installed yet. Pull a model and it will appear automatically.",
  "welcome.model.detectAgain": "Check again",
  "welcome.computer.title": "Let Bots use apps on this Mac?",
  "welcome.computer.body":
    "For example, filling a spreadsheet or adding a note. macOS asks you to enable these in System Settings; Bots still ask you each time before acting.",
  "welcome.computer.bodyOther":
    "Let Bots operate apps on this computer; each operation still asks you first.",
  "welcome.model.later": "Look around first, set up later",
  "welcome.computer.later": "Not now",
  "welcome.computer.laterNote":
    "You can skip this — a Bot will ask in chat the first time it needs to operate an app",
  "welcome.computer.autoCheckPrefix": "After enabling in System Settings, return here — it ",
  "welcome.computer.autoCheckBold": "checks automatically",
  "welcome.computer.autoCheckSuffix": ". Already on in System Settings but still not showing?",
  "welcome.computer.howToFix": "How to fix",
  "welcome.computer.allReadyTitle": "All set",
  "welcome.computer.allReadyRestart":
    "Screen Recording was just enabled — reopen Pi Bot once for it to take effect.",
  "welcome.computer.reopenNow": "Reopen now",
  "welcome.computer.reopenReturns": "(returns to this step)",
  "welcome.computer.restartHint":
    "If Screen Recording still has not taken effect after you enable it, restart Pi Bot.",
  "welcome.computer.restart": "Restart Pi Bot",
  "welcome.computer.restartFailed": "Couldn’t restart Pi Bot. Fully quit and reopen it.",
  "welcome.computer.granted": "Enabled",
  "welcome.pi.title": "Pi is ready",
  "welcome.pi.titleWithHelper": "Pi and {name} are ready",
  "welcome.pi.subtitle": "Click a starter to send it to Pi, or type your own.",
  "welcome.pi.subtitleWithHelper":
    "Click a starter to send it to Pi, or type your own. Pi will delegate tasks that fit {name}.",
  "welcome.pi.footerTip":
    "Find Pi and “+” in the sidebar anytime; connect your phone via Settings · Remote access.",
  "welcome.pi.footerTipWithHelper":
    "Find Pi, {name}, and “+” in the sidebar anytime; connect your phone via Settings · Remote access.",
  "welcome.pi.starter.plan": "Help me plan my week",
  "welcome.pi.starter.tidy": "Sort my Downloads folder by file type",
  "welcome.pi.starter.sheet": "Check this spreadsheet and spot anything off",
  "welcome.pi.starter.learn": "I want to learn something new — make a two-week plan",
  "welcome.pi.hello":
    "Hi, I’m Pi. Tell me what you have in mind. We can organize ideas, draft text, or talk through a problem. I can read and write files in working folders, run commands, and read webpages, asking for your permission when needed.",
  "welcome.pi.chat": "Chat with Pi",
  "suggestion.plan": "Help me plan my workday",
  "suggestion.write": "Help me draft an email",
  "suggestion.learn": "Explain a concept in plain language",
  "suggestion.brainstorm": "Brainstorm some ideas with me",
  "welcomeCards.tidy.title": "Tidy up Downloads or Desktop",
  "welcomeCards.tidy.detail": "You see the plan first; nothing moves until you agree",
  "welcomeCards.tidy.stepTitle": "First, pick the folder to tidy",
  "welcomeCards.tidy.stepBody":
    "{name} uses the folder you pick only in this chat. It lists a plan first, moves files only after you agree, and never deletes anything.",
  "welcomeCards.tidy.downloads": "Choose Downloads",
  "welcomeCards.tidy.desktop": "Choose Desktop",
  "welcomeCards.tidy.sendFailed":
    "The folder was selected, but the tidy request could not be sent. Try again.",
  "welcomeCards.tidy.prompt":
    'Help me tidy the folder "{folder}": look at what is in it and propose a plan by type and purpose (which subfolders to make, where each kind of file goes, which files look duplicated or outdated). Show me the plan first and move nothing until I agree. Don\'t delete any file; just list what looks safe to clean up and let me decide.',
  "welcomeCards.browser.title": "Do something in my browser",
  "welcomeCards.browser.detail": "Uses the sites you're signed in to, like the page you have open",
  "welcomeCards.browser.detailSetup":
    "Connect the Pi Bot browser extension first; it takes a minute",
  "welcomeCards.browser.prompt":
    "Use my own browser to look at the page I have open, sum up the key points, then tell me what you could do next with it.",
  "welcomeCards.browser.optedOutTitle": "You chose the Bot's own browser",
  "welcomeCards.browser.optedOutBody":
    "To let the Bot use your browser and the sites you're signed in to, switch in Settings › Browser.",
  "welcomeCards.browser.unsupportedTitle":
    "Your default browser can't take the Pi Bot extension yet",
  "welcomeCards.browser.unsupportedBody":
    "The extension works in Chrome, Edge, Brave and Firefox; Settings › Browser shows how to connect. Until then the Bot uses its own browser.",
  "welcomeCards.browser.failed": "Couldn't read the browser extension's status right now.",
  "welcomeCards.browser.settings": "Open browser settings",
  "welcomeCards.team.title": "Set up a team in one tap",
  "welcomeCards.team.detail": "Two or three Bots in one group, each with a job",
  "welcomeCards.team.agentTitle": "Put your {agent} in a group with Pi Bot's reviewer and tester",
  "welcomeCards.team.agentDetail": "Code by {agent}; review and testing keep it in check",
  "welcomeCards.team.pickTitle": "Pick a team",
  "welcomeCards.team.pickBody":
    "Tap one to see its members and roles; nothing is created until you confirm.",
  "welcomeCards.team.agentStepTitle": "This group will have",
  "welcomeCards.team.agentStepBody":
    "Bots you already have join as they are and missing ones are created. Each outside agent uses its own account and model; the reviewer coordinates the work. You can choose more than one agent.",
  "welcomeCards.team.agentSeparator": ", ",
  "welcomeCards.team.agentMore": "{agents} and other agents",
  "welcomeCards.team.existing": "Already yours",
  "welcomeCards.team.new": "New",
  "welcomeCards.team.agentConfirm": "Confirm before it joins",
  "welcomeCards.team.create": "Create the group",
  "welcomeCards.team.groupName": "{agent} dev team",
  "welcomeCards.team.otherTeams": "Pick another team instead",
  "welcomeCards.team.empty":
    "No team templates are available right now; pick members yourself in New › Group chat.",
  "welcomeCards.routine.title": "Start a frequent routine",
  "welcomeCards.routine.detail": "Like watching a page and telling you when it changes",
  "welcomeCards.routine.name": "Watch a page for changes",
  "welcomeCards.routine.instructions":
    "When this page changes in a meaningful way, tell me in a few lines what changed and why it matters to me.",
  "suggestion.image.poster": "Make a clean poster for a weekend market",
  "suggestion.image.illustration": "Paint a watercolor ginger cat on a windowsill",
  "suggestion.image.product": "Shoot a clean product photo of a white ceramic mug",
  "suggestion.image.avatar": "Draw a flat-style cartoon avatar",
  "sidebar.chats": "Chats",
  "sidebar.mainBot": "Main bot",
  "sidebar.piLabel": "Pi · your main bot",
  "sidebar.settings": "Settings",
  "startup.cached": "Previous interface (read-only cache)",
  "startup.connecting": "Connecting to the background service…",
  "startup.connectingPhase": "Connecting to the background service… ({step})",
  "startup.startingPhase": "Starting… ({step})",
  "startup.progress": "Startup progress",
  "startup.migrating": "Updating local data",
  "startup.migratingNote":
    "The first start after an update tidies up local data, so it takes longer than usual. Please don’t force-quit.",
  "startup.slow": "Slower than usual ({seconds}s so far) and still going. Please don’t force-quit.",
  "startup.step.recovery": "recovering data",
  "startup.step.network": "preparing the network",
  "startup.step.capabilities": "preparing features",
  "startup.step.services": "preparing services",
  "startup.refreshing": "Updating the interface…",
  "startup.readonly":
    "Sending, approvals and settings are disabled until connected. Cached messages are not send receipts.",
  "startup.clearFailed":
    "The interface cache could not be cleared; old previews may remain on disk. Retry; run history has not been cleaned.",
  "startup.installIncomplete":
    "Pi Bot's installation is incomplete: some program files are missing (usually because an update was interrupted). Download the installer and install over it to fix this. Your chats, Bots and settings stay as they are.",
  "startup.installDownload": "Download installer",
  "startup.newerData":
    "This data was created by a newer version of Pi Bot and cannot be opened by this version. Update Pi Bot and retry; do not delete the data.",
  "startup.clear": "Clear startup preview cache",
  "startup.clearNote":
    "Clears only the cached sidebar and recent-message preview used during startup. Does not delete chats or data.",
  "brain.starting": "Starting the background service…",
  "brain.ready": "Background service ready",
  "brain.restarting": "Restarting the background service…",
  "brain.failed":
    "The background service couldn’t start. Export the logs and contact the developer.",
  "chat.hello": "Hi, I’m {name}",
  "chat.empty": "Tell me what you have in mind, and we’ll get started.",
  "chat.placeholder": "Message {name}…",
  "chat.send": "Send",
  "chat.stop": "Stop generating",
  "chat.generating": "{name} is replying…",
  "chat.generatingPhase": "{name} is replying",
  "chat.answeredOnPhone": "Answered on the phone while this computer was offline",
  "chat.activity.waiting": "Waiting for model · {seconds}s",
  "chat.activity.preparingStep": "Preparing {tool} · {seconds}s",
  "chat.activity.preparing": "Preparing {tool} · about {characters} chars · {seconds}s",
  "chat.activity.executing": "Running {tool} · {seconds}s",
  "chat.activity.generatingImage": "Generating image · {seconds}s",
  "chat.stoppedByYou": "You stopped it. Everything written so far is kept",
  "chat.stoppedEmpty": "You stopped it",
  "chat.continueWriting": "Keep writing",
  "chat.continuingWriting": "Continuing…",
  "chat.continueWritingFailed": "Couldn't continue. You can try another model.",
  "chat.refreshCheck": "Refresh and check",
  "chat.interrupted": "Interrupted ·",
  "chat.resuming": "Continuing…",
  "chat.resumeFailed": "Couldn’t continue. Refresh and check whether this run is still available.",
  "chat.resumeUncertain":
    "The continue request may have arrived. Refresh before trying again so the work is not started twice.",
  "chat.inputHint":
    "Enter to send, Shift+Enter for a new line, ↑/↓ on first/last line for input history",
  "chat.startingWait": "Still starting — sending will be ready in a moment…",
  "chat.queuedSendWaiting": "Waiting for Pi Bot to finish starting — will send automatically…",
  "media.fromPrice": "From {price} per image",
  "media.modelFailure": "The image model couldn’t complete this request. {reason}",
  "media.chooseImageModel": "Choose an image model",
  "media.checkOpenRouterKey": "Check the OpenRouter key",
  "chat.noModel": "Set up a model so your Bot can reply",
  "chat.configureModel": "Set up model",
  "chat.chooseModel": "Choose another model",
  "chat.goToSettings": "Open Settings",
  "chat.checkKey": "Check API key",
  "chat.loadEarlier": "Load earlier messages",
  "chat.loadingHistory": "Loading chat history…",
  "chat.historyError": "Couldn’t load chat history. Please try again.",
  "chat.noMoreHistory": "You’ve reached the beginning of this chat",
  "chat.you": "You",
  "chat.model": "Current model: {model}",
  "chat.thinking": "Reasoning: {level}",
  "chat.busy": "{name} is still replying to your last message. Wait or stop generating first.",
  "settings.title": "Settings",
  "settings.general": "General",
  "settings.models": "Models & API keys",
  "settings.browser": "Browser",
  "settings.browserSection": "Browser",
  "settings.browserDefault": "Default browser",
  "settings.browserUnknown": "Unknown",
  "settings.browserExtension": "Pi Bot browser extension",
  "settings.browserExtensionNeedsApproval":
    "The browser updated the extension: choose “Re-enable” on its extensions page to accept the new permission",
  "settings.browserExtensionStatus.connected": "Connected",
  "settings.browserExtensionActive":
    "Bots are using {name}: the extension in your default browser isn't connected",
  "settings.browserExtensionStatus.installed": "Disconnected (previously connected)",
  "settings.browserExtensionStatus.not_installed": "Extension not detected yet",
  "settings.browserExtensionStatus.unsupported": "Uses Bot browser",
  "settings.browserExtensionStatus.separate_data_dir":
    "This Pi Bot runs with its own data folder (a test copy, for example), so it does not connect to the browser extension. To use the extension, open your installed Pi Bot.",
  "settings.browserExtensionStatus.other_instance":
    "The browser extension is connected to another Pi Bot. Choose Connect here to switch it to this one.",
  "settings.browserExtensionInstall": "Open store",
  "settings.browserExtensionCheck": "Check connection",
  "settings.browserExtensionRetry": "Try connecting again",
  "settings.browserExtensionEdgeHelp":
    "Install from the Chrome Web Store. If Edge asks, allow extensions from other stores.",
  "settings.browserExtensionSafariHelp":
    "There is no Pi Bot extension for Safari. Bots use the Bot browser automatically. Install the extension in Chrome or Firefox to use your existing sign-ins.",
  "settings.browserExtensionStoreHelp":
    "If the Chrome Web Store is unavailable, check your browser’s network or proxy settings. You can also install the Pi Bot extension in Firefox or keep using the Bot browser.",
  "settings.browserExtensionCheckHelp":
    "Open the Pi Bot extension from your browser toolbar, then choose Check connection again.",
  "settings.browserExtensionStatus.registration_failed":
    "Pi Bot could not set up the browser connection. Choose Try connecting again.",
  "settings.browserExtensionConnectHere": "Connect here",
  "settings.browserPreference": "Use browser",
  "settings.browserPreferenceUser": "Prefer your browser (use your sign-in)",
  "settings.browserPreferenceBot": "Use only the Bot browser",
  "settings.startup": "Startup",
  "settings.openAtLogin": "Open at login",
  "settings.openAtLoginNote": "Start Pi Bot automatically when you log in to this computer.",
  "settings.showTrayIcon": "Show tray icon",
  "settings.showTrayIconNote":
    "After you close the window, Pi Bot keeps running in the background; open it from the tray or menu bar. To quit completely, use Quit completely in the tray menu.",
  "settings.about": "About",
  "settings.exportLogs": "Export logs",
  "settings.exportLogsNote":
    "The archive contains redacted logs, version and system language/time zone, connection and observed permission states, and status/error codes/timing for the last 50 runs and 200 tool calls. No chat text, file contents, contact details or secrets. Nothing is uploaded automatically. Unobserved permissions are marked unknown.",
  "settings.exportingLogs": "Exporting logs…",
  "settings.logsExported": "Logs exported",
  "settings.logsExportError": "Couldn’t export logs. Please try again.",
  "settings.data": "Data & storage",
  "settings.dataLocation": "Data location",
  "settings.dataLocationNote":
    "The desktop copy of your chats, attachments, logs, and skill runtimes is stored in this folder (a paired phone can still view chat history when connected). API keys and saved passwords are stored encrypted in the local database using OS-backed encryption, never as plaintext.",
  "settings.dataLocationLoading": "Reading data folder location…",
  "settings.dataLocationError": "Couldn’t read the data folder location. Try again.",
  "settings.openDataDir.darwin": "Open in Finder",
  "settings.openDataDir.win32": "Open in Explorer",
  "settings.openDataDir.linux": "Open data folder",
  "settings.openDataDirError": "Couldn’t open the data folder. Try again.",
  "settings.storageUsageLoading": "Checking disk usage…",
  "settings.storageUsageError": "Couldn’t calculate disk usage. Try again.",
  "settings.storageUsageSummary":
    "About {total} total · Database & Bot files {chats} · Skills & runtimes {runtimes} · App logs & cache {logs} · Other files {other}",
  "settings.storageUsageTruncated": " (partial estimate)",
  "settings.storageUsageRefresh": "Refresh",
  "settings.runCleanup": "Clean up old task records & temp files",
  "settings.runCleanupNote":
    "Removes eligible old task records and unused temporary files. Chat history and tasks with a record of a file restore are kept. You’ll lose the option to undo file changes for tasks that are removed. Cleanup also clears the startup preview and removes unused result files that have sat for at least 10 minutes. Audit records stay for 90 days.",
  "settings.runCleanupEstimateLoading":
    "Estimating cleanup for task records older than {days} days…",
  "settings.runCleanupEstimate":
    "About {size} in {files} temporary files and {runs} old task records to clean up. The size counts files only. The startup preview is also cleared.",
  "settings.runCleanupEstimateEmpty":
    "No eligible task records older than {days} days or temporary files found. Cleanup will still clear the startup preview.",
  "settings.runCleanupEstimateError":
    "Couldn’t estimate reclaimable space right now. You can retry the estimate or still proceed with cleanup.",
  "settings.runCleanupEstimateIncomplete":
    "This estimate only counts files Pi Bot could check. Retry for a fuller estimate.",
  "settings.runCleanupEstimateRetry": "Estimate again",
  "settings.runCleanupDays": "Days",
  "settings.backgroundCommands": "Background commands",
  "settings.backgroundLimit": "Total time limit",
  "settings.backgroundLimitNote":
    "Defaults to 120 minutes from command start. Moving to background does not reset it. Changes apply immediately to running background commands.",
  "settings.backgroundMinutes": "Minutes",
  "settings.backgroundLimitInvalid": "Enter a whole number from 30 to 1440",
  "settings.backgroundLimitSave": "Save",
  "settings.runCleanupAction": "Clean up",
  "settings.runCleanupConfirm": "Confirm cleanup",
  "settings.runCleaning": "Cleaning up…",
  "settings.runCleanupInvalid": "Enter a whole number from 1 to 36500 days.",
  "settings.runCleanupError":
    "Couldn’t finish cleaning old task records and temporary files. Try again.",
  "settings.runCleanupDone":
    "Cleaned {runs} old task records and {files} temporary files ({size} from those files). The startup preview was also cleared. Your chats are still available.",
  "audit.runRetention.cleaned":
    "Cleaned run records older than {days} days: {runs} runs, {events} events, {executions} execution records, and {files} files",
  "audit.commandLogs.requested": "Requested command log retention cleanup ({count} files)",
  "audit.commandLogs.deleted":
    "Deleted {count} command logs under retention settings ({bytes} bytes)",
  "audit.runRetention.requested": "Requested cleanup of run records older than {days} days",
  "settings.saveError": "Couldn’t save settings. Please try again.",
  "errors.import_format_chatgpt": "The ChatGPT export format was not recognized.",
  "errors.import_format_claude": "The Claude export format was not recognized.",
  "errors.model_gone":
    "The model {model} is no longer available, so {bot} can’t reply. Choose another model.",
  "errors.model_retired":
    "Its provider has shut down the model {model}, so {bot} can’t reply. The provider suggests {replacement}. Choose another model.",
  "errors.no_model":
    "No model is available. Configure a provider in Settings and choose a model for this Bot first.",
  "errors.secrets_unavailable":
    "Couldn’t access credentials in the system secret store (re-approval may be needed after an app update). Retry and approve any system prompt, or quit Pi Bot completely and reopen it.",
  "errors.subscription_unsupported":
    "Subscription sign-in is temporarily unavailable. Use an API key instead.",
  "errors.claude_subscription_unsupported":
    "Claude subscription sign-in is no longer supported. Use an API key instead.",
  "errors.chatgpt_reconnect_required":
    "Subscription sign-in is temporarily unavailable. Use an API key instead.",
  "errors.openai_approval_required":
    "OpenAI approval is required. Sign-in is currently unavailable. You can still use an OpenAI API key.",
  "errors.chatgpt_plan_denied":
    "The ChatGPT plan refused this request: the sign-in has expired, or the plan can't use this model. Sign in again in Settings › Models & API keys › Subscriptions › ChatGPT plan, or pick another model.",
  "errors.chatgpt_plan_not_eligible":
    "OpenAI says this ChatGPT account can't use its plan in other apps right now (an account, workspace or policy restriction). Signing in again won't change that. Switch to \"ChatGPT (Codex sign-in)\" in Settings › Models & API keys › Subscriptions, or pick another model or an OpenAI API key.",
  "errors.auth_failed":
    "Authentication failed. Check that your API key is correct, still valid, and has access to this model.",
  "errors.billing":
    "Your account has insufficient credit or no paid quota. Top up with the provider and try again.",
  "errors.network":
    "Couldn’t connect to the model service. Check your network (in some regions Google, OpenAI and others need a network proxy, set in Settings) or make sure the local service is running, then try again.",
  "errors.rate_limited":
    "The model service is temporarily rate limiting requests. Please try again later.",
  "errors.provider_error":
    "The model provider couldn’t complete this request. Please try again later.",
  "errors.provider_overloaded":
    "The model provider is overloaded or temporarily unavailable. Try again later or switch to another model.",
  "errors.provider_rejected":
    "The model provider rejected this request (model name or parameters not supported). Retrying won’t help — switch models or check the model settings.",
  "errors.fast_route":
    "Fireworks and Particle AI, which “Faster” uses, couldn’t handle this request, and OpenRouter’s normal route failed too. Try again later, or choose another model.",
  "errors.aborted": "The reply was stopped. The text generated so far has been kept.",
  "errors.internal":
    "Something went wrong internally. Try again. If the problem continues, export the logs and contact the developer.",
  "tray.open": "Open Pi Bot",
  "tray.quit": "Quit",
  "tray.backgroundTitle": "Pi Bot is still running in the background",
  "tray.backgroundBody":
    "Open Pi Bot from the tray. To exit completely, choose Quit completely from the tray menu.",
  "tray.backgroundBodyLinux":
    "Open Pi Bot from its top-bar icon. If you can't see the icon (GNOME needs the AppIndicator extension), open Pi Bot again from your app list to get the window back.",
} as const;

export const enSections = {
  globalNoticeEn,
  linuxStartup: linuxStartupEn,
  memoryGraphEn,
  memoryLocalEn,
  memorySettingsEn,
  toolNamesEn,
  topicFolderAudit: {
    "audit.topicFolderAdded": "Writable folder added to topic",
    "audit.topicFolderRemoved": "Writable folder removed from topic",
    "audit.topicFolderMoved": 'Topic moved to {folder} on work location "{name}"',
    "audit.topicFolderMoveDeclined":
      'Declined moving the topic to {folder} on work location "{name}"',
    "audit.outputsMigrated":
      "Old outputs moved to .pibot/out: {moved} moved, {skipped} left in place (name taken)",
  },
  policyExplanationEn,
  providersEn,
  judgmentEn,
  remoteEn,
  appMenuEn,
  officeEn,
  filePreviewEn,
  messageActionsEn,
  draftsEn,
  builtinAppsEn,
  connectorsEn,
  knowledgeEn,
  connectionsEn,
  connectionDrawerEn,
  browserDebugEn,
  executionEn,
  personalTodosEn,
  agentWorkEn,
  agentReviewEn,
  managedResourcesEn,
  commandAccessEn,
  conversationImportEn,
  panelsEn,
  topicWorkplaceEn,
  yoloEn,
  autoCheckEn,
  botHooksEn,
  foldersEn,
  independentBackgroundEn,
  keychainEn,
  toolFoldEn,
  mediaEn,
  videoEn,
  externalAgentsEn,
  channelsEn,
  routineProposalsEn,
  routinesEn,
  runtimeEn,
  networkEn,
  groupEn,
  teamsEn,
  piManagerEn,
  botContactEn,
  piSettingsEn,
  piHealthEn,
  builtinEn,
  activityEn,
  activityPlainEn,
  providerAuthEn,
  providerImportEn,
  receiptEn,
  computerGuardEn,
  backgroundEn,
  backgroundRecordsEn,
  common,
  permissionsEn,
  wslIsolationEn,
  chatEn,
  capabilitiesEn,
  setupEn,
  workspaceEn,
  botBrowserEn,
  teachEn,
  computerUseEn,
  computerHandoffEn,
  skillsEn,
  workflowsEn,
  changesEn,
  credentialsEn,
  secretEn,
  settingsPagesEn,
  liveIslandEn,
  voiceInputEn,
  nowViewEn,
  languagePacksEn,
} as const;

export const en = mergeTranslations(enSections) satisfies TranslationTable;
