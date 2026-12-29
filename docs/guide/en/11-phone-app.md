# 11 · Phone app

The phone app lets you chat with your Bots, check tasks and handle approvals while you're away. Phone and computer are end-to-end encrypted: they connect directly on the same local network, otherwise through a relay that only sees ciphertext. When the computer can't be reached, the phone can also reply to private chats itself using models synced from the computer (offline mode).

On this page:

- [Install](#install)
- [Update the Android app](#update-the-android-app)
- [Turn on remote access on the computer](#turn-on-remote-access-on-the-computer)
- [Pair](#pair)
- [Chats, tasks and approvals](#chats-tasks-and-approvals)
- [Let a Bot use the phone](#let-a-bot-use-the-phone)
- [When the computer is offline: the phone replies](#when-the-computer-is-offline-the-phone-replies)
- [Notifications, wake-up and staying connected](#notifications-wake-up-and-staying-connected)
- [Unpair](#unpair)
- [Example: approve a desktop task from your phone](#example-approve-a-desktop-task-from-your-phone)

## Install

Download the Android app package (APK) from the [official download page](https://pibot.space/en/download/). After installation, open Pi Bot and pair it from the first-launch screen.

### iPhone: public beta (TestFlight)

The iOS app is in public beta through Apple's TestFlight and shares its code with the Android app (`apps/mobile`): your iPhone can pair with your computer, chat with Bots, approve actions with Face ID and get task notifications. The beta is installed only through TestFlight; it is not on the App Store.

1. On your iPhone, install Apple's TestFlight app from the App Store.
2. On the iPhone, open the beta link [https://testflight.apple.com/join/uUHRmfsu](https://testflight.apple.com/join/uUHRmfsu), tap **Accept**, then **Install**.
3. Open Pi Bot and pair it the same way as the Android app: follow [Turn on remote access on the computer](#turn-on-remote-access-on-the-computer) and [Pair](#pair) below.

When a new beta build is out, TestFlight offers the update; your chats and pairings stay.

### Build the iOS app yourself

If you have a Mac with Xcode, you can also build it and install it on an iPhone or iPad running iOS 16.4 or later:

1. Install Xcode from the App Store and open it once, install CocoaPods (`brew install cocoapods`), and run `pnpm install` at the repository root.
2. Generate the iOS project: `cd apps/mobile && npx expo prebuild --platform ios --clean`.
3. Open the `.xcworkspace` in `apps/mobile/ios/` in Xcode. Under Signing & Capabilities, pick your own Apple ID (Personal Team). If Xcode says the bundle identifier is taken, change it to your own in the local project.
4. Connect the iPhone, turn on Settings › Privacy & Security › Developer Mode, then choose the iPhone in Xcode and run. If the app won't open the first time, trust your developer app under Settings › General › VPN & Device Management.

Limits of a free Apple ID: the signature expires after 7 days (run it from Xcode again; your data stays), there are no background push notifications (alerts while the app is open or just backgrounded still work), Share to Pi Bot isn't available, and iOS never lets apps read messages, so verification codes reach a Bot [through a Shortcut](#chats-tasks-and-approvals) or by typing them. Pairing, chat, approvals and reconnecting have been tested on the simulator; pairing, direct connection and reconnecting after switching away have been tested on a real iPhone.

The full build guide, with the simulator, Release builds, a paid developer account and fixes for common problems, is in [apps/mobile/docs/ios-build.md](../../../apps/mobile/docs/ios-build.md).

## Update the Android app

The app checks for updates at startup, with at least 24 hours between automatic checks, and skips the check while your phone is offline. You can also tap **Check for updates** on the **Devices** page to check manually.

1. Open **Devices** in Pi Bot on your phone. When you see “New version,” tap **Download and install**.
2. After the download, Pi Bot checks the package size and checksum automatically. If verification fails, Pi Bot deletes the downloaded package. Tap **Try again** to download it again.
3. If you see “Allow installation,” tap **Open settings**, allow Pi Bot to install apps in Android settings, then return to Pi Bot. If the update card is still waiting, follow its prompt to continue.
4. Confirm the update in the Android system installer. An official update signed with the same key keeps your chats and pairings when installed over your existing copy. Leave Pi Bot installed while updating.

If your version has no in-app update option (0.0.3 and earlier), you can download the new APK from the official download page above, open it on your phone, and follow Android’s prompts to update your existing installation.

## Turn on remote access on the computer

1. On the computer, open Settings › Remote access.
2. Turn on **Allow paired devices to connect**.

![Devices](../images/en/devices.png)

The text below the switch explains what the relay sees: IP addresses, connection times, frame sizes and presence. It only forwards end-to-end encrypted data and stores no chats; the official relay only counts connections per day, without room IDs or IP addresses. Push notifications pass through the relay to Expo and contain no chat or approval content.

**Advanced** lets you switch to a self-hosted relay, set the computer name, choose the direct connection mode (Same network only / Across networks (automatic)), keep the computer awake while remote access is on, and turn local network discovery on or off:

![Devices · Advanced](../images/en/devices-advanced.png)

**Direct connection** defaults to **Across networks (automatic)**: on the same local network the devices connect directly over the LAN; on different networks both ends ask a STUN service for their public address and try a direct connection through NAT; only when neither works does traffic go through the relay. STUN only sees the public IP and never handles data; chats and files stay end-to-end encrypted.

- **Choose the STUN service**: Settings › Remote access › Advanced › **Public address lookup (STUN)** has four choices. **Auto** (the default for new installs) compares Cloudflare's (`stun:stun.cloudflare.com:3478`) and Bilibili's (`stun:stun.chat.bilibili.com:3478`) public STUN once on each network and then uses whichever answered faster, usually Bilibili from mainland China. **Cloudflare** (the earlier default, kept after upgrading) and **Bilibili** ask only that service. **Custom** takes `stun:host[:port]`, for example `stun:stun.example.com:3478`, without a user name, password, path or query; TURN is not supported. **Test speed** sends one lookup to each service and shows the response times; nothing is measured until you press it. Phones and work locations use the service this computer chose.
  The Docker self-hosting image includes a coturn STUN endpoint; use its `stun:` address.
- **Send no STUN requests at all**: set Direct connection to **Same network only**. Devices then connect directly only on the same local network and use the relay otherwise.
- **See which path is in use**: on the devices page, each paired device shows whether it is connected directly or through the relay, why it uses the relay and how to get a direct connection, and the measured latency of both. When both ends have public IPv6, IPv6 direct connections work too.
- [Work locations](10-runners.md) added with a pairing code follow the same direct-connection rules.

## Pair

1. On the computer: Settings › Remote access › **Add device** › **Phone (scan)**. A QR code appears, valid for 10 minutes.

   ![Scan with the phone](../images/en/devices-qr.png)

2. On the phone, open Pi Bot to **Connect your computer**. Tap **Allow camera to scan**, grant access, and point the camera at the QR code on the computer. You can also copy the code on the computer and tap **Paste pairing code** on the phone.

   ![Android pairing screen with camera and paste options](../images/en/android-pair-guide.png)

3. Both sides show the same safety code. If they match, nobody intercepted the connection: tap **They match, finish pairing**. If not, cancel and scan again.

One phone can pair with up to 16 computers.

## Chats, tasks and approvals

The phone app has five tabs at the bottom:

- **Chats**: chats with Bots and groups, the same history as on the computer. The top says how many things are waiting for you and whether the computer is online. While the computer is offline you can keep writing; messages are queued and sent in order once it's back (Bots with offline replies turned on answer from the phone, see below). **Tasks & controls** at the top right of a chat shows changes, plans and auto-approve mode, and replies have the same work receipts as on the computer.
  - When you add instructions while a Bot is replying in a private chat, the phone saves the message first. Check the status below it to see whether the computer received it or the Bot processed it. If the connection drops, tap **Check delivery** before sending the same text again. If the task stopped, check the original topic before starting another one.
  - With an older computer app, the phone tells you when it will send a regular message. Messages with attachments also start a separate turn.

   ![Chats lists Pi and shows when the test computer was last online.](../images/en/android-chats-guide.png)

- **Inbox**: three pages; the red number counts what is waiting for you.
  - **Needs action**: approvals and other decisions.
  - **Now**: running tasks, which you can stop, and things waiting for a host.
  - **Mine**: your own to-dos on a month calendar, the same list as on the computer. Tap a day to see its to-dos, tap the circle to mark one done, tap a to-do to change or delete it; **+** adds one. It works with the computer offline too: changes are marked **Not synced yet** and sync later. If the same to-do was changed in both places, the changes are merged field by field and the newer one wins.
- **Routines**: the list with switches, and recent runs. Change times and instructions on the computer.
- **Log**: what Bots have done.
- **Devices**: paired computers, hosts and work locations, the **Capabilities** this phone offers Bots, notifications, language and appearance.

### Approvals

Every approval on the computer can be answered on the phone, including **computer use** (which app, how long, and whether to unlock to confirm), **choosing a sign-in account**, **drafts sent in your name**, **routine confirmations**, **commands** and **outside-sandbox runs**. Cards show what will happen and why, with **Show decision steps**. When a task asks for several permissions before it starts, tap **Choose items** to allow only some of them.

Ordinary actions can be remembered. Dangerous actions can't be, and need Face ID, a fingerprint or your passcode before you can allow them; loosening a Bot's permissions, deleting memories and removing a Bot from a group also need you to unlock the phone. Unanswered approvals are denied when time runs out, and the Bot tries another way.

   ![Approvals on the phone](../images/en/android-approvals-guide.png)

### SMS verification codes

Turn on **SMS verification codes** under **Devices › Phone data this computer can read** (in the **Capabilities and data** section). When a Bot signing in to a site then needs a code:

- **Android**: the system normally asks whether to hand over that one message. The Bot gets only the code and the sender's last four digits.
- **iPhone**: apps aren't allowed to read messages. Follow the steps under **Set up the Shortcut** to have Apple's Shortcuts app hand only the code to Pi Bot, or simply type the code yourself.

A code that arrived up to five minutes before the Bot asked counts too, so a text that comes in early isn't missed.

### Group chats

- **Tasks N/M** at the top opens **Task progress**: who does each step of the plan and how far it is; tap a step to see what it does, its result and acceptance evidence.
- A step marked **Needs you** has **Try again**, which has its Bot do it again; decision cards in the group can be answered directly too. Edit the plan on the computer.
- When a group member needs your approval, the card appears right in the group chat.
- While the group is working, **Pause** stops it and keeps progress; **Continue** picks up from the stopped steps (see [6 · Group chats](06-groups.md#pause-and-continue)).

## Let a Bot use the phone

Off by default. Once it's on, you can ask a Bot in chat to do things on your phone.

| How | Phones | What it can do |
|---|---|---|
| Pi Bot phone app | Android, with the app from our website (not the app store version) | See the screen, tap, type, swipe, open apps |
| Phone connection tool on this computer | An iPhone connected to the computer, or Android over USB | The same |
| Shortcuts | iPhone | Nine fixed actions, without seeing the screen |

### Android

1. On the phone: under **Devices › Phone data this computer can read**, turn on **Let Bots operate this phone**, tap **Open Accessibility settings** and turn on Pi Bot there.

   ![Phone data and Let Bots operate this phone on Android](../images/en/android-capabilities-guide.png)

2. On the computer: in Settings › Remote access › **Bots operating phones**, turn on the switch for this phone, read the explanation and click **Allow**.

   ![Bots operating phones in desktop Remote access settings](../images/en/settings-phone-control.png)

Both sides must be on. **Allow screenshots** is optional and attaches a picture of the current screen to approval cards; Bots can work without it.

Some Android phones stop apps installed from the web from using accessibility services. If you see "Restricted setting", allow it on the app's info page in the system settings first.

### iPhone

iPhone doesn't let one app operate another, so Bots can only run fixed actions through Apple's Shortcuts app: send a message, open an app, create a reminder, create a calendar event, play or pause music, open a URL, set an alarm, set a timer, and toggle Do Not Disturb.

1. Under **Devices › Capabilities**, turn on **Fixed actions through Shortcuts**.
2. Tap **View and add shortcuts**, then **Add to Shortcuts** for each action you want, confirm in Apple's app, and tap **Test**.

### Phone connection tool on this computer

This is a third-party program you install on the computer yourself; Pi Bot neither downloads nor includes it. Its switch appears in Settings › Remote access › **Bots operating phones** only once it's detected. It runs outside Pi Bot's sandbox under your computer account and collects anonymous usage statistics of its own, which you can turn off in its settings.

### When you're asked, and how to stop

- You're asked first: the card names the Bot, the phone and what this step does. After **Allow in this conversation**, ordinary steps by the same Bot on the same phone in the same conversation no longer ask.
- To take it back, click the × on **Phone · not asking in this chat** by the message box on the computer, or tap the same line under **Tasks & controls** in the phone's chat. Tapping **Stop**, turning phone control off or restarting Pi Bot also ends it.
- Sending, paying, ordering, deleting, calling, installing apps, opening external links and changing settings are each asked separately, and auto-approve mode doesn't answer them.
- Bots never see or operate banking, wallet, payment, password manager or authenticator apps, and never type into password or verification code fields.
- With the Android app, touching the screen pauses the Bot; tap **Continue** to go on, or **Stop** on the **Bot is operating this phone** bar at the top to end it.
- Screens without text and button information, such as games and canvases, can't be tapped.

The text a Bot sees on the screen, and any screenshots you allowed, go to that Bot's model service as part of the conversation. Every step is written to the **Log**.

## When the computer is offline: the phone replies

When the computer is off, asleep or without network, the phone shows that it is offline and when it was last seen, and quietly reconnects in the background, switching back automatically when the computer returns. Messages say who is replying: **The computer replies**, **The resident host replies** or **The phone's model replies**.

![When the computer is offline, Chats shows the offline banner and keeps the last synced Bots.](../images/en/android-offline-chats-guide.png)

If you turned on offline replies for this phone on the computer, private chats with Bots are answered by the phone while the computer is offline: it calls the model directly with that Bot's persona from the computer and selected memories, using only the phone's capabilities. To set it up on the computer:

1. Settings › Remote access › click this phone › **When this computer is offline** tab.
2. Check **Models the phone uses directly**: the config and keys of the models your Bots use sync to this phone automatically and follow changes made on the computer.
3. Under **Bots that can reply offline**, switch each Bot on or off.
4. To let the phone search too, turn on **Also give the … search key to the phone** under **Web search** on the same page. It is off by default; when on, the search key is sent encrypted to the phone, which sends search terms straight to the search service.

![Phone replies shows the models and Bots synced from the computer and the privacy ledger. A model has yet to be configured in this test environment.](../images/en/android-offline-model-guide.png)

What the phone can do itself: chat, remind you, read a public page once after you confirm, and run routines that need only the phone. For things that need the computer's files, commands, browser, connected apps or external agents, it asks **Queue for a host?**. Tap **Queue it** and the request waits under **Inbox › Now**, in **Waiting for host**; when the host is back you are told first, then the usual checks and approvals apply.

Limits:

- Subscription sign-ins (such as a ChatGPT plan), cloud provider credentials and custom request headers stay on the computer; Bots that use them can't reply offline on the phone.
- Computer use, the Bot browser, Office, connected apps and skills still need the computer.
- An offline topic syncs back to the computer as a new topic once the computer is reachable.
- The phone's privacy ledger lists requests sent from the phone while offline: which provider, which model, how many messages, never the content.
- Revoking or unpairing clears the keys on the phone.

If the phone is authorized for a work location (**Work locations it can direct** for this phone in Settings › Remote access on the computer), it can also direct that work location to run commands and read or write files while the computer is offline. The topic's main folder must be on that work location. Every operation is confirmed on the phone; auto-approve mode and remembered approvals can't answer. The authorization lasts 24 hours and is renewed early while the computer is online.

## Notifications, wake-up and staying connected

![Wake and connection options on the desktop](../images/en/devices-advanced.png)

- The phone gets a notification when a Bot needs your approval or a task finishes. The title is only the Bot's or group's name ("Pi Bot" for notifications that arrive as a push), and the text is a fixed short sentence, never chat or approval content; tapping one opens the app and reloads.
- When the computer needs one of the phone's capabilities, it can wake the phone app with a high-priority push.
- After the computer wakes from sleep or changes networks, phone and work location connections come back by themselves, with no new pairing; sessions also survive the relay switching rooms.
- On Android you can turn on **Stay connected** to keep the connection with a foreground service (off by default; uses more battery).

## Unpair

On the phone, open **Devices** and switch to the computer if you have more than one. Scroll to **Connection**, tap **Unpair**, then read the confirmation and tap **Unpair** again. This deletes the keys, cache and pending messages on the phone. Revoke the device record separately on the computer under **Settings › Remote access**. When switching computers, scan the QR code from the new computer after unpairing.

![The Unpair confirmation in Devices explains which data will be removed from this phone.](../images/en/android-unpair-guide.png)

## Example: approve a desktop task from your phone

1. After pairing, test on the same local network. Confirm the computer shows as online in Devices, then send Pi a short message.
2. Start a task in a test folder. If approval is required, open **Inbox › Needs action** and check the Bot, action, and folder before allowing or denying it (dangerous actions require Face ID / fingerprint confirmation).
3. Follow progress under **Inbox › Now** and read the result in the chat when done. Verify the same task appears in the desktop conversation.
4. If the computer stays offline, check that Pi Bot is running and paired connections are enabled. Pair again if you switched relays. Ordinary messages queue while the computer is temporarily offline.
