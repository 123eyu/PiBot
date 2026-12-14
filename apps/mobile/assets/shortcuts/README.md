# iPhone Shortcuts

Source `.shortcut.plist` files live in this folder and signed `.shortcut` files live in `signed/`.

Each fixed shortcut accepts a plain JSON text input and performs one concrete action:

| Action | Signed shortcut file | Notes |
| --- | --- | --- |
| `send_message` | `signed/Pi Bot Send Message.shortcut` | `ShowWhenRun: true` — confirms on iPhone before sending |
| `open_app` | `signed/Pi Bot Open App.shortcut` | Opens a named app (blocked apps refused before launch) |
| `create_reminder` | `signed/Pi Bot Add Reminder.shortcut` | Adds a reminder with optional due date and notes |
| `create_calendar_event` | `signed/Pi Bot Add Event.shortcut` | Adds a calendar event with start/end/location/notes |
| `media_playback` | `signed/Pi Bot Music.shortcut` | Play, pause, toggle, next, previous |
| `open_url` | `signed/Pi Bot Open URL.shortcut` | Opens validated `http://` / `https://` URLs only |
| `set_alarm` | `signed/Pi Bot Set Alarm.shortcut` | Creates an alarm in Clock |
| `set_timer` | `signed/Pi Bot Set Timer.shortcut` | Starts a countdown timer in Clock |
| `set_dnd` | `signed/Pi Bot Do Not Disturb.shortcut` | Turns Do Not Disturb on or off |

## Regenerating and signing (macOS)

```bash
node apps/mobile/scripts/sign-shortcuts.mjs
```

Apple Shortcuts names an imported shortcut after its filename, so keep the exact filenames in `signed/` when hosting them at `https://pibot.space/shortcuts/`.
