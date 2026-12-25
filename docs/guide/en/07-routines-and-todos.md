# 7 · Routines and to-dos

**Routines** let a Bot work automatically on a schedule, or when a web page, folder, mailbox and so on changes, for example writing an industry brief every Monday morning. The **Inbox** collects everything waiting for you: approvals, decisions, sign-ins, and your own personal to-dos.

On this page:

- [The Routines page](#the-routines-page)
- [Create a routine](#create-a-routine)
- [Triggers](#triggers)
- [Check first, wake the Bot only on change](#check-first-wake-the-bot-only-on-change)
- [Webhooks: let other programs start a routine, or send results out](#webhooks-let-other-programs-start-a-routine-or-send-results-out)
- [Run once: the date and time picker](#run-once-the-date-and-time-picker)
- [Preauthorizations and how it runs](#preauthorizations-and-how-it-runs)
- [Run history](#run-history)
- [When the computer sleeps or Pi Bot quits](#when-the-computer-sleeps-or-pi-bot-quits)
- [Inbox](#inbox)
- [Your own to-dos](#your-own-to-dos)
- [Log](#log)
- [Example: summarize new files every weekday](#example-summarize-new-files-every-weekday)

## The Routines page

Click **Routines** in the sidebar.

![Routines](../images/en/routines-page.png)

- The top line says whether the background service is running and how many routines are on and off.
- Each routine is one row that says when it runs and which Bot does what. The switch turns it off, **Run now** is next to it, and edit, copy and delete are under ⋯.
- **Timeline**: completed runs, scheduled points and sleep intervals.
- With no routines yet, you get three templates: **Morning summary every day**, **Watch a webpage for changes** and **Organize new files in a folder**.

Routines keep running when you close the window and stop when you quit completely (unless you choose to keep them running after quitting, below). You can also ask a Bot in chat to propose a recurring task; it's created once you confirm.

## Create a routine

Click **New routine** and fill in:

1. **Name**.
2. **Assigned Bot**.
3. **Instructions for each run**: what the Bot is told every time it runs.

![New routine](../images/en/routine-new.png)

Then choose **When to run** (the trigger), and adjust permissions and how it runs under **More settings** if needed. Click **Save & run first time** to run a trial while you are at the computer — actions are asked once and remembered so later scheduled runs don't interrupt you — or click **Save only**. Later changes save automatically.

## Triggers

A routine can have several triggers:

- **On a schedule**: Daily, Weekdays, Weekly (multiple days), Day of month, Every N hours, or Advanced cron (standard five-field cron, minimum interval 5 minutes). Times use the 24-hour clock. New routines use the system time zone (IANA) at creation; you can search for another one.

  ![Schedule trigger](../images/en/routine-trigger.png)

- **Once at a specified time**: run once at a date and time (see below).
- **When a webpage or RSS changes**: the program checks first and runs the routine only on a change (see [Check first](#check-first-wake-the-bot-only-on-change)).
- **When a folder changes**: new or updated files.
- **New item in a connection**: run when a connection (such as an app you brought over) has something new. Bring one over in Connections first.
- **Calendar**: before a meeting or on new events. Connect the local calendar first.
- **Webhook trigger**: started by another program on this computer (see [Webhooks](#webhooks-let-other-programs-start-a-routine-or-send-results-out)).

## Check first, wake the Bot only on change

When you watch a web page, a price or a service, most of the time nothing has changed. With **Check first**, the program looks by itself: no change means no model, no cost and no message in the chat; only a change wakes the Bot.

It can check four kinds of things:

| Check type | What it looks at | Shortest interval |
| --- | --- | --- |
| Web content | The text of a public page, or just one part of it | 5 minutes |
| RSS / Atom | New entries | 5 minutes |
| Link status | Whether it opens, contains a keyword, and answers quickly | 5 minutes |
| Command (Advanced) | Whether a command's output changed; runs read-only and offline in the sandbox | 1 minute |

1. Choose **When a webpage or RSS changes** and enter the URL. To watch only one part, fill in **Narrow what to watch (optional)**. You can also just tell a Bot in chat which page and which part to watch.
2. Save. The first check only records the current content and doesn't wake the Bot. **Check now** tries it right away.

Lines that change on every visit, such as a time or a view count, don't count as a change. When the same one or two lines keep changing, Pi Bot asks whether to ignore them: **Ignore this line** or **Keep watching**. To undo it, click **Stop ignoring** under **Ignored noisy lines**. If a line contains both noise and a number you care about, ignoring it silences both.

The routine shows how often it checked and woke the Bot this week, and roughly how much that saved. The amount is estimated from the average cost of recent runs; it isn't a bill.

Note: this computer contacts the website directly for each check. Pages that need signing in or load their content with scripts may not show what you want. After 3 failures in a row you are notified once.

## Webhooks: let other programs start a routine, or send results out

![Webhook trigger in a routine](../images/en/routine-webhook.png)

A webhook is a web address that programs use to notify each other. The two directions are independent; use either or both.

**Started by another program**

1. Choose **Webhook trigger**, then save and turn on the routine.
2. Click **Copy URL** or **Copy curl example**, and have your program send a POST request to that address. The body is what the Bot receives (up to 64 KB; the Bot reads the first 4,096 characters).

The address works only on this computer; to call it from outside, set up your own reverse proxy or tunnel. Any program that knows the address can trigger the routine, so keep it private; if it leaks, **Regenerate URL** disables the old one at once. **Minimum interval between triggers (seconds)** is 10 by default. Anything that looks like a key is removed from the incoming text, which the Bot then gets as untrusted outside content.

**Send results out**

1. Under **More settings**, turn on **Send result to Webhook**.
2. Enter the **Destination URL** and choose the payload format: Generic JSON, Feishu / Lark, DingTalk or Slack.
3. Choose when to send: **Every completed run**, **Needs attention or failed**, or **Errors only**.
4. Click **Send test** to check that it arrives.

What goes out is the routine's name and status, a redacted summary of the result and the finish time; the receiver is the address you entered (see the [privacy notes](../../privacy/en/outbound-connections.md#routine-webhooks)). A failed delivery isn't retried. Sending to this computer or the local network is blocked unless you turn on **Allow loopback or local network address**. Signature checks of Feishu and DingTalk bots aren't supported; use another security setting there, such as keywords.

Only you can enter either address, in the routine itself; a Bot can't set them for you.

## Run once: the date and time picker

After choosing **Once at a specified time**, click **Pick a date and time**:

![Date and time picker](../images/en/routine-once-picker.png)

- The left side is a month calendar with **Today**, **Tomorrow** and **Next Monday** shortcuts; past dates can't be picked.
- The right side is the time (24-hour): scroll the hour and minute columns, or click a quick time (09:00, 12:00, 18:00).
- The appointment runs automatically once; failures are not retried. Manual and trial runs don't use it up.

## Preauthorizations and how it runs

![Routine permissions: plain-word list, per-item revoke, Auto-approve and per-app computer use](../images/en/routine-permissions.png)

**What this routine can do (Permissions)**: you may be away when a routine runs. Its first run is the trial: approval cards default to **Always allow for this routine**, narrowed to a specific folder, command or website, so later scheduled runs run quietly. The routine editor lists every granted permission in plain words with a **Revoke** button beside each item that takes effect immediately. You can also:

- **Turn on Auto-approve per routine**: sandboxed actions for this routine run without asking; `sudo`, dangerous operations, and changes to Pi Bot's own data or keys are still blocked, and every auto-approved step goes into the activity log.
- **Access tokens**: when a command in the routine uses access tokens (see [8 · Connections](08-connections.md#access-tokens)), choosing **Always allow for this routine** also remembers those tokens for this routine; the card names them. Later runs of the same routine use the same tokens without asking. Another routine, another token or a changed token value still asks, and dangerous commands always ask. Each token is listed as "Use access token …" with its own **Revoke**.
- **Allow specific apps for computer use**: click **Choose apps** to let this routine operate only chosen apps (such as Calendar or Finder); any other app still asks.
- **Script content check**: if an allowed script changes later, the routine asks you again before running it.

These permissions apply only to this routine and never change chat permissions.

**One unanswered step doesn't block the rest**: if an approval goes unanswered during a scheduled run, only that step is held while independent steps finish; later you can click **Allow and rerun this step**.

**How it runs**:

- **Working folder**: only the main folder is writable; extra folders are read-only.
- **Include the previous result summary**: tells this run what the last one did.
- **Output folder**: each period's results go to their own folder (following the trigger time, or per day, week or month), and the next period gets the previous one for comparison; the previous folder is read-only for the new run.
- **Notify after runs**: Always, When attention is needed, Never.
- **Run limit**: 5–120 minutes, not counting time spent waiting for approval.
- **When a run is missed**: Follow global, Run once after opening, Skip until next time, or Ask me in Needs action.

## Run history

Click a routine to open its details, where you can turn it off, **Run now** or delete it. Below is the **Run history**:

![Run history](../images/en/routine-history.png)

Each run shows its time, how it was triggered, status, a result summary and its work receipt. You can open its chat, **Stop this run** while it's running, or choose **View steps in Log** for details. Actions that need your approval during a run appear in the Inbox.

## When the computer sleeps or Pi Bot quits

Settings › Routines:

![Routines settings](../images/en/settings-routines.png)

- **When a run is missed** because Pi Bot was closed or the computer slept: Run once after opening (only the latest one, even if several were missed) / Skip until next time / Ask me in Needs action.
- **Prevent idle sleep near routines**: On AC power / Always / Never. Closing the lid or sleeping manually may still pause tasks.
- **Pause after 7 days away and ask when I return**.
- **After you quit Pi Bot**: Stop, or Keep running schedules (chats and groups stop; signing out, sleep and shutdown still interrupt).
- **Background service**: status, and **Restart background service**.

To start routines in the background when you sign in to the computer, choose **Background only** in Settings › General › Startup.

## Inbox

**Inbox** in the sidebar has three tabs. The number on the sidebar counts only what needs you.

![Needs action](../images/en/inbox-approval.png)

- **Needs action**: approval cards, decisions, websites waiting for you to sign in, and so on. Handle each card right there, or **Open chat** for context. Approvals from routines land here too and are denied automatically after 24 hours.
- **In progress**: what your Bots are working on and for how long; you can stop it.
- **Mine**: see below.

**Handled** shows what you allowed, denied or let expire in the last 7 days; where it applies you can **Revoke** or **Ask again**.

## Your own to-dos

The **Mine** tab is your own list.

- Type a line and press Enter to save it. Words like "tomorrow" or "Friday 3pm" set the date. You can also tell a Bot "remind me to…" in chat.
- Click the circle to complete it. Edit, repeat, **Hand to Bot** and delete are under ⋯. You can undo a deletion; for a repeating to-do, choose **Only this one** or **All future ones**.
- Switch to **Calendar** and drag an undated to-do onto a day to set its date.
- **Hand to Bot**: pick a Bot and it starts in your direct chat; payments and sign-ins still ask you first. **Take back** undoes it.

![New to-do](../images/en/todo-new.png)

![Your own to-dos](../images/en/todos.png)

Dates are kept in Pi Bot only and aren't added to your system calendar.

## Log

**Log** in the sidebar lists what your Bots did, day by day: approvals, commands, external sends, blocked actions and so on. Search commands, URLs or files, or filter by type, Bot and time. Click an entry to open its **Execution log** on the right, with the result, who approved it, where it ran and the command output.

The log records what was done, never chat text or keys. It stays on this computer for 90 days, is then deleted, and cannot be exported yet. **Export logs** saves the app's own logs of the last 14 days for finding faults, not this record.

## Example: summarize new files every weekday

![Describe the work in New routine before selecting a trigger](../images/en/routine-new.png)

1. Put a few sample files in a test folder. Open Routines → New routine and choose a Bot.
2. Specify input and output. For example: “Read new documents in the working folder. Save a summary with filenames, key points, and any files you couldn't read. Leave originals intact.”
3. Verify the working folder and read-only references. Choose On a schedule, then Weekdays, set the time, and check the time zone.
4. Click **Save & run first time** for a trial run. Approve the read/write actions once (defaulting to **Always allow for this routine**), then check the work receipt for files read and the report path.
5. Later scheduled runs proceed quietly; inspect or revoke individual permissions in plain words any time, and use Run history to distinguish trial, manual and scheduled runs.
