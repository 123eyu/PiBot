# 17 · Messaging apps

[中文](../zh/17-messaging-apps.md)

Alongside the desktop and phone apps, you can reach Pi and your other Bots directly from the messaging apps you already use — chat, hand out work, answer approvals, and receive notifications.

Every messaging app connection is **off by default**. Your computer makes outbound connections directly to each platform's official servers with no public URL required, and traffic never passes through Pi Bot's relay or servers. Pi does not reply while your computer sleeps or is off.

## Supported platforms

Open **Settings › Remote access › Messaging apps** to connect any of these seven platforms (one bot account per platform, acting as Pi):

![Messaging apps settings: Telegram, Feishu/Lark, DingTalk, WeCom, Slack and Discord](../images/en/messaging-apps.png)

- **Telegram**: create a bot with `@BotFather` and paste its Bot Token (long polling, streaming drafts, private topics, and inline suggestions).
- **Feishu / Lark**: create an internal enterprise app with persistent connection enabled, and paste its App ID and App Secret.
- **DingTalk**: create an internal enterprise app using Stream mode, and paste its Client ID and Client Secret.
- **WeChat**: scan a code with WeChat on your phone; there is no token to paste. It has more limits than the other platforms, see [WeChat](#wechat) below.
- **WeCom**: create a Smart Bot with persistent connection enabled, and paste its Bot ID and Secret.
- **Slack**: create an app with Socket Mode enabled, and paste its Bot Token and App-Level Token.
- **Discord**: create an app in the Developer Portal with Message Content Intent enabled, and paste its Bot Token.

Click **Connect** beside a platform to review what passes through that company's servers, follow the step-by-step setup guide, and paste your credentials on the final step (for WeChat you scan a code). Credentials are kept only in your system keychain and are never logged or sent to any model.

## WeChat

Click **Connect** beside **WeChat**, read the notes, then click **I understand, show the code**. Scan the code with Scan in WeChat on your phone and confirm there. If the phone shows some digits, type them in Pi Bot. Pi Bot does not contact WeChat before you click that button. Once the page with the code is closed, confirming on the phone no longer connects anything.

Before you connect:

- This uses the WeChat bot service that Tencent offers. We found no statement from Tencent that it allows standalone apps to use it. Tencent can end the service, or limit the WeChat account that uses it, at any time.
- **Once the scan succeeds, Pi Bot 0.3.0 can no longer open the data on this computer.** Removing WeChat later doesn't undo this.
- Only the WeChat account that scans can use it, and that person is the owner without a pairing code. Messages from anyone else get no answer, and you can't authorize other people. It works one to one, not in groups.
- It reads text and voice messages that WeChat has transcribed. Send pictures, files and videos in Pi Bot. Files that a Bot makes stay in Pi Bot too.
- WeChat only takes answers to what you write there. Replies, questions and approvals of tasks you start in WeChat arrive there. Notices, approvals of tasks on the computer and routine results don't.
- After Pi Bot has been restarted, you need to write in WeChat first before it can answer.
- When WeChat accepts a reply, that doesn't mean it was delivered. A reply that may not have arrived is not sent again; Settings says so, and the text is in Pi Bot.

**Approvals and questions in WeChat**: WeChat has no buttons, so a card that can be answered in WeChat has a code in its last line. Reply with the number and the code, for example `1 K7`. A number alone never approves anything. Cards without a code, and cards from before Pi Bot was restarted, are answered in Pi Bot. A card answered somewhere else keeps its text in WeChat; only its code stops working. Approvals reach WeChat only while “Approve in the private chat” and “Approval needed” are on under **Approvals and notifications** (both are on by default).

**Reaching another Bot**: quoting a message in WeChat doesn't choose that Bot, and the Bot doesn't see the quoted text. Write the Bot's name, or send `/switch`.

**When the sign-in ends**: WeChat can end a sign-in. Settings then says so; click **Reconnect** and scan again. Messages from before the new scan are not acted on, so send them again. To use another WeChat account, turn WeChat off, click **Remove**, then connect again.

## Owner pairing and authorized people

This applies to every platform except WeChat.

1. **Link as owner**: after connecting a platform, send Pi a private message there. Pi replies with an 8-character pairing code (valid for 1 hour), and the same request appears under **Settings › Remote access › Messaging apps › Waiting for you**. Verify the code matches and click **Allow** to become the owner on that platform.
2. **Authorize others**: anyone else who messages Pi privately receives a pairing code and must be allowed by you on your computer. People appear by their real names; click **Edit** under **People who can reach Pi** to choose which Bots and groups they can message (Pi only by default).
3. **Safety boundary**: authorized people can never answer approvals. Any sensitive step they trigger (touching files, running commands, sending outward) still requires the owner's approval.

## Reaching specific Bots or groups

Incoming messages follow deterministic routing rules (never guessed by a model), and replies always return to the originating chat or topic:

1. **Reply-quote**: replying to a message sent by a Bot or group routes back to that Bot or group.
2. **Mention or command**: `@BotName`, `BotName: …`, or `/alias` goes straight to that Bot or group. You can set a lowercase alias in a Bot's profile under **Find this Bot in messaging apps**.
3. **Topic / thread**: messages inside a topic or thread bound to a Bot or group keep going to it.
4. **Default**: private chats default to Pi (which can reply itself or dispatch to another Bot whose reply arrives directly labelled `【BotName】`); IM groups go to the linked Pi Bot group once confirmed by the owner.

In the desktop app, messages sent from a messaging app display a source badge such as `From Telegram`. Sending and receiving images and files works on every platform except WeChat.

![Set a Bot's messaging alias under Find this Bot in messaging apps in its profile panel](../images/en/messaging-profile.png)

## Approvals and notifications

Under **Approvals and notifications**, you can configure:

- **Approve in the private chat**: approval cards appear on your computer, phone, and chosen owner private chat at the same time; answering anywhere updates the others. Only the owner can answer. Steps that require keychain secrets, unlocking, or taking over the browser are announced only and must be handled in Pi Bot on your computer or phone.
- **Send to**: WeChat can't be chosen here. It defaults to the owner's most recently used private chat, or you can pick specific owner private chats.
- **Event toggles and summaries**: choose which events notify you. Notifications about desktop or phone chats send only a short line (such as "Mia: reply finished") by default so content does not traverse the platform's servers unless you turn on **Include a short summary**.
- **Quiet hours**: only approvals arrive during quiet hours; other notices are merged and delivered afterwards.

For the exact servers contacted by each platform, see [Outbound connections](../../privacy/en/outbound-connections.md#messaging-apps).
