import { posix, win32 } from "node:path";
import {
  applyRoutineAutoApprove,
  createPolicy,
  type EvaluationInput,
  type Platform,
  type PolicyRequest,
} from "../../../packages/policy/src/index.ts";
import {
  CategorySchema,
  GrantSchema,
  PermissionLevelsSchema,
} from "../../../packages/protocol-base/src/index.ts";

const botId = "00000000-0000-4000-8000-000000000009";
const folderId = "00000000-0000-4000-8000-000000000010";
const ASK = "ask:broad_listing_confirmation";
/** Asked, and the card offers to remember the folder the file is in. */
const ASK_FILE = "ask:personal_file_read_confirmation";
const HELD = "allow:grant_matched";
const KEY = "ask:permission_ask";
const ASK_KEY = "ask:routine_key_read_confirmation";
const NAMED = "allow:user_referenced";
const OFFLINE = "allow:outside_read_offline";
const AUTO = "allow:routine_auto_approve";
const SANDBOXED = "allow:sandbox_contained";

/**
 * Who is asked before a personal folder is read or listed: by a command or a file tool, with the
 * path typed by the person or not, in a routine, with the level on "always", and with home or a
 * whole drive as the work folder. One unnamed file asks the first time and offers to remember its
 * folder (owner decision 2026-12-23), the same for a command and a file tool; a listing, a key or
 * a run the person did not start in the Bot's own chat keeps asking, and the person's own routines
 * answer as in 0.3.0. Rows marked "today" record the present answer, not a decision:
 * change them together with that decision.
 */
export async function personalFolderCases(platform: Platform) {
  const path = platform === "win32" ? win32 : posix;
  const root = platform === "win32" ? "C:\\personal-matrix" : "/personal-matrix";
  const home = path.join(root, "person");
  const work = path.join(root, "work");
  const documents = path.join(home, "Documents");
  const report = path.join(documents, "report.csv");
  const reports = path.join(documents, "reports");
  const key = path.join(documents, "server.pem");
  const drive = platform === "win32" ? "D:\\" : "/";
  const appData = path.join(home, "app-data");
  const own = path.join(appData, "bots", "a");
  const botData = { dataDir: appData, roots: [path.join(appData, "bots")], allowed: [own] };
  const policy = await createPolicy({
    platform,
    userHome: home,
    fs: {
      async realpath(value: string, signal: AbortSignal) {
        signal.throwIfAborted();
        if (value.includes("missing"))
          throw Object.assign(new Error("not there"), { code: "ENOENT" });
        return value === path.join(own, "link") ? documents : value;
      },
      async isFile(value: string) {
        return path.extname(value) !== "";
      },
      async isKeynote(value: string) {
        return path.basename(value) === "talk.key";
      },
    },
  });
  type Extra = Partial<Omit<EvaluationInput, "request" | "settings" | "signal">> & {
    level?: "ask" | "always";
    workFolder?: string;
    /**
     * The person's own routine, the same once text from outside has reached it, or one started by
     * an event that brings such text.
     */
    routine?: "own" | "fed" | "event";
  };
  const run = async (request: PolicyRequest, extra: Extra = {}) => {
    const { level = "ask", workFolder = work, routine, ...rest } = extra;
    const isCommand = request.category === "run_command";
    const result = await policy.evaluate({
      botId,
      workplace: {
        // The Bot's own folder, not the person's home.
        home: path.join(root, "bot"),
        folders: [{ id: folderId, name: "Work", path: workFolder }],
        currentId: folderId,
      },
      cwd: workFolder,
      protectedWriteRoots: async () => [path.join(root, "protected")],
      ...(isCommand ? { isolation: "srt" as const, commandIsolation: async () => true } : {}),
      outsideReads: {
        personalRoots: ["Desktop", "Documents", "Downloads"].map((name) => path.join(home, name)),
        readTool: !isCommand,
        rememberFolder: true,
      },
      settings: {
        levels: PermissionLevelsSchema.parse(
          Object.fromEntries(CategorySchema.options.map((category) => [category, level])),
        ),
        network: { allowAll: false, domains: [] },
        sandboxCommandMode: "allow",
      },
      request,
      signal: AbortSignal.timeout(10_000),
      ...(routine ? { routineRun: true as const } : {}),
      ...(routine === "own" || routine === "fed" ? { routineOwnWords: true as const } : {}),
      ...(routine === "own" ? { routineUntouched: true as const } : {}),
      ...rest,
    });
    return routine ? applyRoutineAutoApprove(result, true, { isolated: true, isCommand }) : result;
  };
  const cat = (target: string): PolicyRequest => ({
    category: "run_command",
    command: `cat '${target}'`,
  });
  const sh = (command: string): PolicyRequest => ({ category: "run_command", command });
  const search = (target: string): PolicyRequest => ({
    category: "read_file",
    path: target,
    enumerates: true,
  });
  const list = (target: string): PolicyRequest => ({ category: "list_dir", path: target });
  const grant = GrantSchema.parse({
    id: "00000000-0000-4000-8000-000000000023",
    botId,
    category: "read_file",
    scope: { kind: "folder", path: documents },
    createdAt: "2026-12-23T00:00:00.000Z",
    revokedAt: null,
  });

  // What the new card stores: this computer's folder, for looking only.
  const remembered = (folder: string) =>
    GrantSchema.parse({ ...grant, scope: { kind: "folder", path: folder, target: "local" } });
  const read = (target: string): PolicyRequest => ({ category: "read_file", path: target });
  const inside = path.join(reports, "may.csv");
  // Nothing is there: asked about all the same, or the answer would say what the person keeps.
  const missing = path.join(documents, "missing.txt");
  // Named like a key, but the file is a presentation.
  const slides = path.join(documents, "talk.key");
  // As the app describes a run that a group, a routine or a messaging app started.
  const notOffered = {
    outsideReads: { personalRoots: [documents], readTool: true, rememberFolder: false },
  };

  /** The last item is the folder the card offers, where it is not the top of Documents. */
  const cases: [string, PolicyRequest, Extra, string, string?][] = [
    // File tools.
    ["list/unnamed", list(documents), {}, ASK],
    ["list/unnamed-yolo", list(documents), { yolo: true }, ASK],
    ["list/named", list(documents), { userReferencedPaths: [documents] }, NAMED],
    ["list/inside-named", list(reports), { userReferencedPaths: [documents] }, NAMED],
    ["list/parent-of-named", list(documents), { userReferencedPaths: [reports] }, ASK],
    ["list/home-named", list(home), { userReferencedPaths: [home] }, ASK],
    ["list/drive-named", list(drive), { userReferencedPaths: [drive] }, ASK],
    ["list/held-folder", list(documents), { grants: [{ ...grant, category: "list_dir" }] }, HELD],
    ["list/remembered-folder", list(reports), { grants: [remembered(reports)] }, HELD],
    ["list/parent-of-remembered", list(documents), { grants: [remembered(reports)] }, ASK],
    ["read/one-file", read(report), {}, ASK_FILE],
    ["read/one-file-yolo", read(report), { yolo: true }, ASK_FILE],
    ["read/one-file-in-subfolder", read(inside), {}, ASK_FILE, reports],
    ["read/one-file-not-offered", read(report), notOffered, ASK],
    ["read/remembered-folder", read(report), { grants: [remembered(documents)] }, HELD],
    ["read/inside-remembered", read(inside), { grants: [remembered(documents)] }, HELD],
    ["read/beside-remembered", read(report), { grants: [remembered(reports)] }, ASK_FILE],
    // The grants of 0.3.0 keep answering.
    ["read/held-folder", read(report), { grants: [grant] }, HELD],
    ["read/key", read(key), {}, KEY],
    ["read/key-in-remembered", read(key), { grants: [remembered(documents)] }, KEY],
    ["read/other-key-ending", read(path.join(documents, "server.key")), {}, KEY],
    ["read/keynote", read(slides), {}, ASK_FILE],
    ["read/keynote-in-remembered", read(slides), { grants: [remembered(documents)] }, HELD],
    ["search/remembered-folder", search(documents), { grants: [remembered(documents)] }, HELD],
    // Somebody else's request (an app's contact): no grant answers it and none is offered.
    [
      "read/contact-remembered",
      read(report),
      { externalRequest: true, outsideReads: undefined, grants: [remembered(documents)] },
      KEY,
    ],
    [
      "read/one-file-named",
      { category: "read_file", path: report },
      { userReferencedPaths: [report] },
      NAMED,
    ],
    [
      "read/one-file-elsewhere-in-home",
      { category: "read_file", path: path.join(home, "code", "a.txt") },
      {},
      OFFLINE,
    ],
    // Today: "always" is narrowed to "ask" outside the work folders before this question.
    ["list/always-level", list(documents), { level: "always" }, ASK],
    // A routine has nobody to answer: the person's own runs as in 0.3.0. Home and a disk ask once
    // text from outside has reached it.
    ["list/routine", list(documents), { routine: "own" }, OFFLINE],
    ["search/routine", search(documents), { routine: "own" }, OFFLINE],
    ["read/routine", { category: "read_file", path: report }, { routine: "own" }, OFFLINE],
    ["read/routine-key", { category: "read_file", path: key }, { routine: "own" }, AUTO],
    ["read/routine-held-key", read(key), { routine: "own", grants: [grant] }, HELD],
    ["list/routine-project", list(path.join(home, "Projects")), { routine: "own" }, OFFLINE],
    ["list/routine-home", list(home), { routine: "own" }, OFFLINE],
    ["list/routine-drive", list(drive), { routine: "own" }, OFFLINE],
    ["search/routine-home", search(home), { routine: "own" }, AUTO],
    // As in 0.3.0: a drive without the personal folders was searched without a card.
    [
      "search/routine-drive",
      search(drive),
      { routine: "own" },
      platform === "win32" ? OFFLINE : AUTO,
    ],
    ["list/routine-home-fed", list(home), { routine: "fed" }, ASK],
    ["list/routine-drive-fed", list(drive), { routine: "fed" }, ASK],
    ["search/routine-home-fed", search(home), { routine: "fed" }, ASK],
    ["search/routine-drive-fed", search(drive), { routine: "fed" }, ASK],
    ["list/routine-event", list(documents), { routine: "event" }, ASK],
    ["search/routine-event", search(documents), { routine: "event" }, ASK],
    ["read/routine-event", { category: "read_file", path: report }, { routine: "event" }, ASK],
    [
      "read/routine-event-remembered",
      read(report),
      { routine: "event", grants: [remembered(documents)] },
      HELD,
    ],
    // A key is asked about there each time, remembered folder and auto-approve or not.
    [
      "read/routine-event-key-in-remembered",
      read(key),
      { routine: "event", grants: [remembered(documents)] },
      ASK_KEY,
    ],
    // Its own folder is in the person's home as well; the rest of the app's data keeps asking.
    ["list/own-folder", list(own), { botData }, OFFLINE],
    ["search/own-folder", search(own), { botData }, OFFLINE],
    ["list/link-out-of-own-folder", list(path.join(own, "link")), { botData }, ASK],
    ["list/skill-programs", list(path.join(appData, "skill-envs", "a1")), { botData }, OFFLINE],
    ["search/skill-programs", search(path.join(appData, "skill-envs", "a1")), { botData }, OFFLINE],
    // Decided for 0.4.0: Pi Bot's own data is closed to file tools, not offered with a card.
    ["list/app-data", list(appData), { botData }, "deny:sensitive_path"],
    ["search/app-data", search(appData), { botData }, "deny:sensitive_path"],
    ["list/other-bot", list(path.join(appData, "bots", "b")), { botData }, "deny:sensitive_path"],
    // Today: a work folder does not answer for home or a disk root; folders inside it do.
    ["list/home-as-work-folder", list(home), { workFolder: home }, ASK],
    ["list/home-as-work-folder-always", list(home), { workFolder: home, level: "always" }, ASK],
    [
      "list/inside-home-as-work-folder",
      list(documents),
      { workFolder: home, level: "always" },
      "allow:permission_always",
    ],
    ["list/drive-as-work-folder", list(drive), { workFolder: drive }, ASK],
    ["list/drive-as-work-folder-always", list(drive), { workFolder: drive, level: "always" }, ASK],
  ];
  // The answer goes to a messenger group: its own files are read, private ones asked each time.
  const files = path.join(own, "attachments");
  const shared = path.join(files, "group.txt");
  const priv = path.join(files, "private.txt");
  const session = path.join(own, "sessions", "a.jsonl");
  const inGroup: Extra = {
    botData: { ...botData, closed: [path.join(own, "sessions")] },
    attachmentsRoot: files,
    messengerGroup: { name: "Guests", files: [shared] },
  };
  const topic = (privateTopic?: true): PolicyRequest => ({
    category: "read_messages",
    target: folderId,
    scopeValid: true,
    ...(privateTopic ? { privateTopic } : {}),
  });
  const PRIVATE = "ask:messenger_group_private_confirmation";
  cases.push(
    ["messenger-group/session", read(session), inGroup, "deny:sensitive_path"],
    ["messenger-group/own-file", read(shared), inGroup, "allow:bot_attachment"],
    ["messenger-group/private-file", read(priv), inGroup, PRIVATE],
    ["messenger-group/private-file-yolo", read(priv), { ...inGroup, yolo: true }, PRIVATE],
    ["messenger-group/list-files", list(files), inGroup, PRIVATE],
    ["messenger-group/private-topic", topic(true), { ...inGroup, level: "always" }, PRIVATE],
    ["messenger-group/private-topic-yolo", topic(true), { ...inGroup, yolo: true }, PRIVATE],
    [
      "messenger-group/private-topic-routine",
      topic(true),
      { ...inGroup, routine: "event" },
      PRIVATE,
    ],
    // Everywhere else as before.
    ["private-chat/file", read(priv), { botData, attachmentsRoot: files }, "allow:bot_attachment"],
  );
  // The POSIX sandbox only; Windows commands are judged by windows-runtime.ts.
  if (platform !== "win32")
    cases.push(
      ["command/one-file", cat(report), {}, ASK_FILE],
      ["command/one-file-yolo", cat(report), { yolo: true }, ASK_FILE],
      ["command/one-file-always", cat(report), { level: "always" }, ASK_FILE],
      ["command/one-file-in-subfolder", cat(inside), {}, ASK_FILE, reports],
      ["command/remembered-folder", cat(report), { grants: [remembered(documents)] }, OFFLINE],
      ["command/beside-remembered", cat(report), { grants: [remembered(reports)] }, ASK_FILE],
      ["command/key", cat(key), {}, ASK],
      ["command/key-in-remembered", cat(key), { grants: [remembered(documents)] }, KEY],
      ["command/keynote", cat(slides), {}, ASK_FILE],
      ["command/keynote-in-remembered", cat(slides), { grants: [remembered(documents)] }, OFFLINE],
      [
        "command/files-of-two-folders",
        { category: "run_command", command: `cat '${report}' '${inside}'` },
        {},
        ASK,
      ],
      ["command/one-file-routine", cat(report), { routine: "own" }, OFFLINE],
      ["command/one-file-routine-event", cat(report), { routine: "event" }, ASK],
      ["command/held-folder", cat(report), { grants: [grant] }, OFFLINE],
      ["command/missing-file", cat(missing), {}, ASK_FILE],
      ["command/missing-file-yolo", cat(missing), { yolo: true }, ASK_FILE],
      ["command/missing-file-always", cat(missing), { level: "always" }, ASK_FILE],
      ["command/missing-named", cat(missing), { userReferencedPaths: [missing] }, SANDBOXED],
      ["command/missing-remembered", cat(missing), { grants: [remembered(documents)] }, OFFLINE],
      ["command/missing-folder", cat(path.join(documents, "missing", "a.txt")), {}, ASK],
      ["command/missing-key", cat(path.join(documents, "missing.pem")), {}, ASK],
      ["command/missing-routine", cat(missing), { routine: "own" }, SANDBOXED],
      ["command/missing-routine-event", cat(missing), { routine: "event" }, ASK],
      ["command/missing-elsewhere", cat(path.join(home, "missing.txt")), {}, SANDBOXED],
      ["command/missing-after-cd", sh(`cd ${work} && cat ${missing}`), {}, ASK_FILE],
      [
        "command/missing-in-three-folders",
        sh(
          ["Documents", "Desktop", "Downloads"]
            .map((name) => `cat ${path.join(home, name, "missing.txt")} 2>/dev/null`)
            .join(" || "),
        ),
        {},
        ASK,
      ],
      ["command/named-file", cat(report), { userReferencedPaths: [report] }, OFFLINE],
      ["command/inside-named-folder", cat(report), { userReferencedPaths: [documents] }, OFFLINE],
      [
        "command/sibling-of-named",
        cat(path.join(documents, "salary.csv")),
        { userReferencedPaths: [report] },
        ASK_FILE,
      ],
      ["command/similar-name", cat(`${report}.bak`), { userReferencedPaths: [report] }, ASK_FILE],
      [
        "command/parent-of-named",
        { category: "run_command", command: `ls '${documents}'` },
        { userReferencedPaths: [report] },
        ASK,
      ],
      [
        "command/named-and-unnamed",
        {
          category: "run_command",
          command: `cat '${report}' '${path.join(documents, "salary.csv")}'`,
        },
        { userReferencedPaths: [report] },
        ASK_FILE,
      ],
      // Home, a disk root and folders in home ask through a command as through the file tools.
      ["command/home", sh(`ls '${home}'`), {}, ASK],
      ["command/home-yolo", sh(`ls '${home}'`), { yolo: true }, ASK],
      ["command/home-named", sh(`ls '${home}'`), { userReferencedPaths: [home] }, ASK],
      ["command/home-find", sh(`find ${home} -maxdepth 2`), {}, ASK],
      ["command/home-cd", sh(`cd ${home} && ls`), {}, ASK],
      ["command/home-variable", sh(`D=${home}; ls "$D"`), {}, ASK],
      ["command/home-pipe", sh(`ls ${home} | head -20`), {}, ASK],
      ["command/home-relative", sh("ls ../person"), {}, ASK],
      ["command/disk-root", sh("ls /"), {}, ASK],
      ["command/home-as-work-folder", sh("ls"), { workFolder: home }, "allow:readonly_command"],
      ["command/project", sh(`ls ${path.join(home, "project")}`), {}, ASK],
      [
        "command/project-named",
        sh(`ls ${path.join(home, "project")}`),
        { userReferencedPaths: [path.join(home, "project")] },
        OFFLINE,
      ],
      [
        "command/project-routine",
        sh(`ls ${path.join(home, "project")}`),
        { routine: "own" },
        OFFLINE,
      ],
      // The person's own routine answers as in 0.3.0 until text from outside reaches it.
      ["command/home-routine", sh(`ls ${home}`), { routine: "own" }, "allow:sandbox_contained"],
      [
        "command/home-search-routine",
        sh(`grep -r a ${home}`),
        { routine: "own" },
        "allow:sandbox_contained",
      ],
      ["command/disk-root-routine", sh("ls /"), { routine: "own" }, "allow:sandbox_contained"],
      ["command/home-routine-fed", sh(`ls ${home}`), { routine: "fed" }, ASK],
      ["command/home-search-routine-fed", sh(`grep -r a ${home}`), { routine: "fed" }, ASK],
      ["command/home-routine-event", sh(`ls ${home}`), { routine: "event" }, ASK],
      // Going to work in another project: asked once, and the card offers that folder.
      [
        "command/other-project",
        sh(`cd ${path.join(home, "project")} && npm test`),
        {},
        ASK_FILE,
        path.join(home, "project"),
      ],
      [
        "command/other-project-remembered",
        sh(`cd ${path.join(home, "project")} && npm test`),
        { grants: [remembered(path.join(home, "project"))] },
        OFFLINE,
      ],
      // Looking elsewhere from there, or a `cd` that goes nowhere, offers nothing.
      ["command/other-project-parent", sh(`cd ${path.join(home, "project")} && ls ..`), {}, ASK],
      ["command/look-after-cd", sh(`cd . && ls ${path.join(home, "project")}`), {}, ASK],
      [
        "command/route-in-code",
        sh(`node -e "app.get('/personal-matrix', h)"`),
        {},
        "allow:readonly_command",
      ],
      ["command/personal-glob", sh(`ls ${documents}/*; npm test`), {}, ASK],
      ["command/separator-in-code", sh(`node -e "'a/b'.split('/')"`), {}, "allow:readonly_command"],
      ["command/separator-argument", sh("tr '/' '_' < notes.txt"), {}, "allow:sandbox_contained"],
      [
        "command/back-to-parent",
        sh("cd src; npm test; cd ..; npm test"),
        {},
        "allow:sandbox_contained",
      ],
      ["command/caches", sh(`ls ${path.join(home, ".npm")}`), {}, OFFLINE],
      ["command/work-folder", sh(`cd ${work} && npm test`), {}, "allow:sandbox_contained"],
      // Naming a key file does not answer the question about keys.
      ["command/named-key", cat(key), { userReferencedPaths: [key] }, KEY],
    );
  const wrong: string[] = [];
  try {
    for (const [name, request, extra, wanted, folder = documents] of cases) {
      const result = await run(request, extra);
      const got = `${result.decision}:${result.reason}`;
      const scope = result.grantScope;
      const offers = result.canRemember || !!scope;
      const offersFolder =
        result.canRemember &&
        scope?.kind === "folder" &&
        scope.path === folder &&
        (result.wholePersonalFolder === true) === (folder === documents);
      if (
        got !== wanted ||
        ((wanted === ASK || wanted === KEY) && offers) ||
        (wanted === ASK_FILE && !offersFolder)
      )
        wrong.push(
          `${platform}/${name}: got ${got}, expected ${wanted}${offers ? `, offers ${JSON.stringify(scope)}` : ""}`,
        );
    }
  } finally {
    policy.dispose();
  }
  if (wrong.length) throw new Error(`Personal folders:\n${wrong.join("\n")}`);
}
