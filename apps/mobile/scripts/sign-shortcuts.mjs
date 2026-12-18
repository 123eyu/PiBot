#!/usr/bin/env node
/**
 * Generates the fixed iPhone Shortcuts source plists under apps/mobile/assets/shortcuts/
 * and signs them on macOS with `/usr/bin/shortcuts sign --mode anyone` into
 * apps/mobile/assets/shortcuts/signed/<Shortcut Name>.shortcut.
 *
 * Each shortcut does exactly one action from a plain JSON text input. Apple Shortcuts
 * names an imported shortcut after its filename, so the signed files use the exact
 * `shortcutName` values from packages/remote-contract/src/api/phone-shortcuts.ts.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const assetsDir = resolve(here, "../assets/shortcuts");
const signedDir = join(assetsDir, "signed");
const signOnly = process.argv.includes("--sign-only");
const noSign = process.argv.includes("--no-sign");

/** Deterministic UUIDv4-formatted identifier so regenerating plists produces zero diff noise. */
function stableUuid(seed) {
  const hex = createHash("sha256").update(`pibot-shortcut:${seed}`).digest("hex").slice(0, 32);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ]
    .join("-")
    .toUpperCase();
}

const xmlEscape = (text) =>
  String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function toPlistXml(value, indent = "") {
  if (typeof value === "string") return `${indent}<string>${xmlEscape(value)}</string>`;
  if (typeof value === "boolean") return `${indent}<${value ? "true" : "false"}/>`;
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? `${indent}<integer>${value}</integer>`
      : `${indent}<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    const body = value.map((item) => toPlistXml(item, `${indent}\t`)).join("\n");
    return `${indent}<array>\n${body}\n${indent}</array>`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return `${indent}<dict/>`;
  const body = entries
    .map(([k, v]) => `${indent}\t<key>${xmlEscape(k)}</key>\n${toPlistXml(v, `${indent}\t`)}`)
    .join("\n");
  return `${indent}<dict>\n${body}\n${indent}</dict>`;
}

function wrapPlist(actions, iconGlyph, iconColor) {
  const doc = {
    WFQuickActionSurfaces: [],
    WFWorkflowActions: actions,
    WFWorkflowClientVersion: "2302.0.4",
    WFWorkflowHasOutputFallback: false,
    WFWorkflowHasShortcutInputVariables: true,
    WFWorkflowIcon: {
      WFWorkflowIconGlyphNumber: iconGlyph,
      WFWorkflowIconStartColor: iconColor,
    },
    WFWorkflowImportQuestions: [],
    WFWorkflowInputContentItemClasses: ["WFStringContentItem"],
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: "900",
    WFWorkflowOutputContentItemClasses: ["WFStringContentItem"],
    WFWorkflowTypes: [],
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    toPlistXml(doc),
    "</plist>",
    "",
  ].join("\n");
}

function extensionInput() {
  return {
    Value: { Type: "ExtensionInput" },
    WFSerializationType: "WFTextTokenAttachment",
  };
}

function actionOutput(outputUuid, outputName) {
  return {
    Value: {
      OutputName: outputName,
      OutputUUID: outputUuid,
      Type: "ActionOutput",
    },
    WFSerializationType: "WFTextTokenAttachment",
  };
}

function tokenString(outputUuid, outputName, prefix = "", suffix = "") {
  const placeholder = "\uFFFC";
  return {
    Value: {
      attachmentsByRange: {
        [`{${prefix.length}, 1}`]: {
          OutputName: outputName,
          OutputUUID: outputUuid,
          Type: "ActionOutput",
        },
      },
      string: `${prefix}${placeholder}${suffix}`,
    },
    WFSerializationType: "WFTextTokenString",
  };
}

function twoTokenString(aUuid, aName, sep, bUuid, bName) {
  const placeholder = "\uFFFC";
  return {
    Value: {
      attachmentsByRange: {
        "{0, 1}": { OutputName: aName, OutputUUID: aUuid, Type: "ActionOutput" },
        [`{${1 + sep.length}, 1}`]: { OutputName: bName, OutputUUID: bUuid, Type: "ActionOutput" },
      },
      string: `${placeholder}${sep}${placeholder}`,
    },
    WFSerializationType: "WFTextTokenString",
  };
}

function parseJsonAction(name) {
  const uuid = stableUuid(`${name}:dict`);
  return {
    uuid,
    action: {
      WFWorkflowActionIdentifier: "is.workflow.actions.detect.dictionary",
      WFWorkflowActionParameters: {
        UUID: uuid,
        WFInput: extensionInput(),
      },
    },
  };
}

function getKeyAction(name, dictUuid, key) {
  const uuid = stableUuid(`${name}:key:${key}`);
  return {
    uuid,
    action: {
      WFWorkflowActionIdentifier: "is.workflow.actions.getvalueforkey",
      WFWorkflowActionParameters: {
        UUID: uuid,
        WFDictionaryKey: key,
        WFInput: actionOutput(dictUuid, "Dictionary"),
      },
    },
  };
}

function textOutputAction(name, value) {
  const uuid = stableUuid(`${name}:out`);
  return {
    WFWorkflowActionIdentifier: "is.workflow.actions.gettext",
    WFWorkflowActionParameters: {
      UUID: uuid,
      WFTextActionText: value,
    },
  };
}

function conditionalStart(seed, inputUuid, inputName, condition, compareString) {
  const groupId = stableUuid(`${seed}:group`);
  const uuid = stableUuid(`${seed}:if`);
  return {
    groupId,
    action: {
      WFWorkflowActionIdentifier: "is.workflow.actions.conditional",
      WFWorkflowActionParameters: {
        GroupingIdentifier: groupId,
        UUID: uuid,
        WFCondition: condition,
        WFControlFlowMode: 0,
        WFInput: {
          Type: "Variable",
          Variable: actionOutput(inputUuid, inputName),
        },
        ...(compareString !== undefined ? { WFConditionalActionString: compareString } : {}),
      },
    },
  };
}

function conditionalElse(seed, groupId) {
  return {
    WFWorkflowActionIdentifier: "is.workflow.actions.conditional",
    WFWorkflowActionParameters: {
      GroupingIdentifier: groupId,
      UUID: stableUuid(`${seed}:else`),
      WFControlFlowMode: 1,
    },
  };
}

function conditionalEnd(seed, groupId) {
  return {
    WFWorkflowActionIdentifier: "is.workflow.actions.conditional",
    WFWorkflowActionParameters: {
      GroupingIdentifier: groupId,
      UUID: stableUuid(`${seed}:endif`),
      WFControlFlowMode: 2,
    },
  };
}

// Pi Bot violet-indigo icon color across the set.
const ICON_COLOR = -1263359489;

const SHORTCUTS = [
  {
    name: "Pi Bot Send Message",
    plist: "pi-bot-send-message.shortcut.plist",
    glyph: 59761,
    build() {
      const dict = parseJsonAction("send_message");
      const recipient = getKeyAction("send_message", dict.uuid, "recipient");
      const text = getKeyAction("send_message", dict.uuid, "text");
      return [
        dict.action,
        recipient.action,
        text.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.sendmessage",
          WFWorkflowActionParameters: {
            // Always confirm in iPhone's Messages compose sheet before sending.
            ShowWhenRun: true,
            UUID: stableUuid("send_message:send"),
            WFSendMessageActionRecipients: actionOutput(recipient.uuid, "Dictionary Value"),
            WFSendMessageContent: tokenString(text.uuid, "Dictionary Value"),
          },
        },
        textOutputAction("send_message", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Open App",
    plist: "pi-bot-open-app.shortcut.plist",
    glyph: 59656,
    build() {
      const dict = parseJsonAction("open_app");
      const app = getKeyAction("open_app", dict.uuid, "app");
      return [
        dict.action,
        app.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.openapp",
          WFWorkflowActionParameters: {
            UUID: stableUuid("open_app:open"),
            WFAppName: actionOutput(app.uuid, "Dictionary Value"),
          },
        },
        textOutputAction("open_app", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Add Reminder",
    plist: "pi-bot-add-reminder.shortcut.plist",
    glyph: 59722,
    build() {
      const dict = parseJsonAction("create_reminder");
      const title = getKeyAction("create_reminder", dict.uuid, "title");
      const due = getKeyAction("create_reminder", dict.uuid, "due");
      const notes = getKeyAction("create_reminder", dict.uuid, "notes");
      // WFCondition 100 = Has Any Value
      const hasDue = conditionalStart("create_reminder:due", due.uuid, "Dictionary Value", 100);
      return [
        dict.action,
        title.action,
        due.action,
        notes.action,
        hasDue.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.addnewreminder",
          WFWorkflowActionParameters: {
            UUID: stableUuid("create_reminder:add_due"),
            WFAlertEnabled: "Alert",
            WFAlertCondition: "At Time",
            WFAlertCustomTime: tokenString(due.uuid, "Dictionary Value"),
            WFCalendarItemNotes: tokenString(notes.uuid, "Dictionary Value"),
            WFCalendarItemTitle: tokenString(title.uuid, "Dictionary Value"),
          },
        },
        conditionalElse("create_reminder:due", hasDue.groupId),
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.addnewreminder",
          WFWorkflowActionParameters: {
            UUID: stableUuid("create_reminder:add_plain"),
            WFAlertEnabled: "No Alert",
            WFCalendarItemNotes: tokenString(notes.uuid, "Dictionary Value"),
            WFCalendarItemTitle: tokenString(title.uuid, "Dictionary Value"),
          },
        },
        conditionalEnd("create_reminder:due", hasDue.groupId),
        textOutputAction("create_reminder", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Add Event",
    plist: "pi-bot-add-event.shortcut.plist",
    glyph: 59718,
    build() {
      const dict = parseJsonAction("create_calendar_event");
      const title = getKeyAction("create_calendar_event", dict.uuid, "title");
      const start = getKeyAction("create_calendar_event", dict.uuid, "start");
      const end = getKeyAction("create_calendar_event", dict.uuid, "end");
      const location = getKeyAction("create_calendar_event", dict.uuid, "location");
      const notes = getKeyAction("create_calendar_event", dict.uuid, "notes");
      return [
        dict.action,
        title.action,
        start.action,
        end.action,
        location.action,
        notes.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.addnewevent",
          WFWorkflowActionParameters: {
            ShowWhenRun: false,
            UUID: stableUuid("create_calendar_event:add"),
            WFCalendarItemTitle: tokenString(title.uuid, "Dictionary Value"),
            WFCalendarItemStartDate: tokenString(start.uuid, "Dictionary Value"),
            WFCalendarItemEndDate: tokenString(end.uuid, "Dictionary Value"),
            WFCalendarItemLocation: tokenString(location.uuid, "Dictionary Value"),
            WFCalendarItemNotes: tokenString(notes.uuid, "Dictionary Value"),
          },
        },
        textOutputAction("create_calendar_event", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Music",
    plist: "pi-bot-music.shortcut.plist",
    glyph: 59789,
    build() {
      const dict = parseJsonAction("media_playback");
      const cmd = getKeyAction("media_playback", dict.uuid, "command");
      // WFCondition 4 = Equals (string)
      const isPlay = conditionalStart("media:play", cmd.uuid, "Dictionary Value", 4, "play");
      const isPause = conditionalStart("media:pause", cmd.uuid, "Dictionary Value", 4, "pause");
      const isNext = conditionalStart("media:next", cmd.uuid, "Dictionary Value", 4, "next");
      const isPrev = conditionalStart("media:prev", cmd.uuid, "Dictionary Value", 4, "previous");
      return [
        dict.action,
        cmd.action,
        isPlay.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.pausemusic",
          WFWorkflowActionParameters: {
            UUID: stableUuid("media:play_act"),
            WFPlayPauseBehavior: "Play",
          },
        },
        conditionalElse("media:play", isPlay.groupId),
        isPause.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.pausemusic",
          WFWorkflowActionParameters: {
            UUID: stableUuid("media:pause_act"),
            WFPlayPauseBehavior: "Pause",
          },
        },
        conditionalElse("media:pause", isPause.groupId),
        isNext.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.skipforward",
          WFWorkflowActionParameters: {
            UUID: stableUuid("media:next_act"),
          },
        },
        conditionalElse("media:next", isNext.groupId),
        isPrev.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.skipback",
          WFWorkflowActionParameters: {
            UUID: stableUuid("media:prev_act"),
          },
        },
        conditionalElse("media:prev", isPrev.groupId),
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.pausemusic",
          WFWorkflowActionParameters: {
            UUID: stableUuid("media:toggle_act"),
            WFPlayPauseBehavior: "Play/Pause",
          },
        },
        conditionalEnd("media:prev", isPrev.groupId),
        conditionalEnd("media:next", isNext.groupId),
        conditionalEnd("media:pause", isPause.groupId),
        conditionalEnd("media:play", isPlay.groupId),
        textOutputAction("media_playback", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Open URL",
    plist: "pi-bot-open-url.shortcut.plist",
    glyph: 59803,
    build() {
      const dict = parseJsonAction("open_url");
      const url = getKeyAction("open_url", dict.uuid, "url");
      const parsedUrlUuid = stableUuid("open_url:url");
      return [
        dict.action,
        url.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.url",
          WFWorkflowActionParameters: {
            UUID: parsedUrlUuid,
            WFURLActionURL: tokenString(url.uuid, "Dictionary Value"),
          },
        },
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.openurl",
          WFWorkflowActionParameters: {
            UUID: stableUuid("open_url:open"),
            WFInput: actionOutput(parsedUrlUuid, "URL"),
          },
        },
        textOutputAction("open_url", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Set Alarm",
    plist: "pi-bot-set-alarm.shortcut.plist",
    glyph: 59721,
    build() {
      const dict = parseJsonAction("set_alarm");
      const hour = getKeyAction("set_alarm", dict.uuid, "hour");
      const minute = getKeyAction("set_alarm", dict.uuid, "minute");
      const label = getKeyAction("set_alarm", dict.uuid, "label");
      const dateUuid = stableUuid("set_alarm:date");
      return [
        dict.action,
        hour.action,
        minute.action,
        label.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.date",
          WFWorkflowActionParameters: {
            UUID: dateUuid,
            WFDateActionDate: twoTokenString(
              hour.uuid,
              "Dictionary Value",
              ":",
              minute.uuid,
              "Dictionary Value",
            ),
            WFDateActionMode: "Specified Date",
          },
        },
        {
          WFWorkflowActionIdentifier:
            "com.apple.mobiletimer-framework.MobileTimerIntents.MTCreateAlarmIntent",
          WFWorkflowActionParameters: {
            ShowWhenRun: false,
            UUID: stableUuid("set_alarm:create"),
            dateComponents: actionOutput(dateUuid, "Date"),
            label: tokenString(label.uuid, "Dictionary Value"),
          },
        },
        textOutputAction("set_alarm", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Set Timer",
    plist: "pi-bot-set-timer.shortcut.plist",
    glyph: 59842,
    build() {
      const dict = parseJsonAction("set_timer");
      const minutes = getKeyAction("set_timer", dict.uuid, "minutes");
      return [
        dict.action,
        minutes.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.timer.start",
          WFWorkflowActionParameters: {
            UUID: stableUuid("set_timer:start"),
            WFDuration: {
              Value: {
                Magnitude: actionOutput(minutes.uuid, "Dictionary Value").Value,
                Unit: "min",
              },
              WFSerializationType: "WFQuantityFieldValue",
            },
          },
        },
        textOutputAction("set_timer", "ok"),
      ];
    },
  },
  {
    name: "Pi Bot Do Not Disturb",
    plist: "pi-bot-set-dnd.shortcut.plist",
    glyph: 59792,
    build() {
      const dict = parseJsonAction("set_dnd");
      const enabled = getKeyAction("set_dnd", dict.uuid, "enabled");
      // WFCondition 4 = Equals ("true" or boolean 1 serialized as string "true" by mobile bridge)
      const isOn = conditionalStart("set_dnd:on", enabled.uuid, "Dictionary Value", 4, "true");
      return [
        dict.action,
        enabled.action,
        isOn.action,
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.dnd.set",
          WFWorkflowActionParameters: {
            AssertionType: "Turned Off",
            Enabled: 1,
            FocusModes: {
              DisplayString: "Do Not Disturb",
              Identifier: "com.apple.donotdisturb.mode.default",
            },
            UUID: stableUuid("set_dnd:enable"),
          },
        },
        conditionalElse("set_dnd:on", isOn.groupId),
        {
          WFWorkflowActionIdentifier: "is.workflow.actions.dnd.set",
          WFWorkflowActionParameters: {
            Enabled: 0,
            FocusModes: {
              DisplayString: "Do Not Disturb",
              Identifier: "com.apple.donotdisturb.mode.default",
            },
            UUID: stableUuid("set_dnd:disable"),
          },
        },
        conditionalEnd("set_dnd:on", isOn.groupId),
        textOutputAction("set_dnd", "ok"),
      ];
    },
  },
];

mkdirSync(assetsDir, { recursive: true });
mkdirSync(signedDir, { recursive: true });

const workDir = !noSign ? mkdtempSync(join(tmpdir(), "pibot-shortcuts-")) : undefined;
try {
  for (const item of SHORTCUTS) {
    const plistPath = join(assetsDir, item.plist);
    if (!signOnly) {
      const xml = wrapPlist(item.build(), item.glyph, ICON_COLOR);
      writeFileSync(plistPath, xml, "utf8");
    }
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", plistPath], { stdio: "pipe" });
    }
    if (!noSign && workDir) {
      if (process.platform !== "darwin" || !existsSync("/usr/bin/shortcuts")) {
        throw new Error("Signing shortcuts requires macOS with /usr/bin/shortcuts");
      }
      // `/usr/bin/shortcuts sign` expects a binary plist with a `.shortcut` suffix.
      const binaryPath = join(workDir, `${item.name}.shortcut`);
      const outPath = join(signedDir, `${item.name}.shortcut`);
      execFileSync("/usr/bin/plutil", ["-convert", "binary1", "-o", binaryPath, plistPath], {
        stdio: "pipe",
      });
      execFileSync(
        "/usr/bin/shortcuts",
        ["sign", "--mode", "anyone", "--input", binaryPath, "--output", outPath],
        { stdio: "inherit" },
      );
      chmodSync(outPath, 0o644);
      const size = statSync(outPath).size;
      console.log(`signed: ${item.name}.shortcut (${size} bytes)`);
    }
  }
} finally {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
}
