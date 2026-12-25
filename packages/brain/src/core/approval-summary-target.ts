import { win32 } from "node:path";
import {
  describePublishStep,
  looksLikeKeyFile,
  OUTSIDE_READ_NETWORK_REASON,
  OUTSIDE_SHARE_REASON,
  PERSONAL_FILE_READ_CONFIRM,
  type PolicyResult,
  PUBLISH_COMMAND_REASON,
} from "@pibot/policy";
import type { ApprovalPlainSummary } from "@pibot/protocol-base";
import { auditLeaf } from "./audit-fields.ts";

type Text = NonNullable<ApprovalPlainSummary["targetLabel"]>;
type Redactor = { redact(text: string): string };

/** What a card about named files says: which files, where to, and what cannot be taken back. */
export interface FileSummary {
  target?: Text;
  exposure?: Text;
  concerns: ApprovalPlainSummary["concerns"];
  undoable?: false;
}

const SHOWN = 2;
const clip = (text: Text, max: number): Text => ({
  zh: text.zh.slice(0, max),
  en: text.en.slice(0, max),
});

function list(values: readonly string[]): Text | undefined {
  const unique = [...new Set(values.filter(Boolean))];
  if (!unique.length) return undefined;
  const shown = unique.slice(0, SHOWN);
  const rest = unique.length - shown.length;
  return rest > 0
    ? {
        zh: `${shown.join("、")} 等 ${unique.length} 个`,
        en: `${shown.join(", ")} and ${rest} more`,
      }
    : { zh: shown.join("、"), en: shown.join(", ") };
}

const names = (paths: readonly string[], redactor: Redactor) =>
  list(paths.map((path) => auditLeaf(path, redactor).slice(0, 80)));
const hosts = (domains: readonly string[], redactor: Redactor) =>
  list(domains.map((domain) => redactor.redact(domain).slice(0, 80)));

/** The same codes the card's delete sentence goes by; Jev's are only a guess about the command. */
const deletes = (result: PolicyResult) =>
  result.facts.some(
    (fact) =>
      fact.kind === "warning" &&
      /delete|remove_workplace_root/.test(fact.value) &&
      !fact.value.startsWith("jev_"),
  );

/** win32 separators cover both forms, so one test serves every platform's paths. */
const keyFiles = (paths: readonly string[], keynote: readonly string[] = []) =>
  paths.filter((path) => looksLikeKeyFile(path, "win32") && !keynote.includes(path));

function sending(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  const files = names(result.analysis?.reads ?? [], redactor);
  const to = hosts(result.analysis?.domains ?? [], redactor);
  if (!files || !to) return undefined;
  return {
    target: { zh: `把 ${files.zh} 的内容发到 ${to.zh}`, en: `Send ${files.en} to ${to.en}` },
    exposure: { zh: "发出去后不能撤回。", en: "Once sent, this cannot be taken back." },
    concerns: ["files", "privacy"],
    undoable: false,
  };
}

/**
 * The headline for a push or a package release, which name no file. "Version control (git)" said
 * nothing about what the person agrees to.
 */
export function describePublishTarget(result: PolicyResult, redactor: Redactor): Text | undefined {
  if (result.reason !== PUBLISH_COMMAND_REASON) return undefined;
  // The Windows form also takes plain names, so one call serves every platform.
  const step = describePublishStep(result.analysis, "win32");
  if (!step) return undefined;
  if (step.kind === "package_publish")
    return {
      zh: `发布软件包（${step.program}）`,
      en: `Publish a package (${step.program})`,
    };
  const remote = step.remote && redactor.redact(step.remote);
  return remote
    ? { zh: `把本地提交推送到 ${remote}`, en: `Push local commits to ${remote}` }
    : { zh: "把本地提交推送到远端仓库", en: "Push local commits to the remote repository" };
}

function readingOnline(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  const files = names(result.outsideReads ?? [], redactor);
  if (!files) return undefined;
  const to = hosts(result.analysis?.domains ?? [], redactor);
  return {
    target: to
      ? { zh: `读取 ${files.zh}，并访问 ${to.zh}`, en: `Read ${files.en} and connect to ${to.en}` }
      : { zh: `读取 ${files.zh}，并使用网络`, en: `Read ${files.en} and use the network` },
    exposure: {
      zh: "这条命令既能读到文件，又能上网，可能把里面的内容发出去。",
      en: "This command can read the file and use the network, so it could send the contents out.",
    },
    concerns: ["files", "privacy"],
    undoable: false,
  };
}

function sharingEarlier(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  const files = names(
    result.facts.filter((fact) => fact.kind === "read").map((fact) => fact.value),
    redactor,
  );
  if (!files) return undefined;
  return {
    exposure: {
      zh: `这个对话先前读过 ${files.zh}，也读过别人写的内容。允许联网后，文件里的内容可能被发出去。`,
      en: `This chat has read ${files.en} and also content written by others. With network access, what is in those files could be sent out.`,
    },
    concerns: ["files", "privacy"],
    undoable: false,
  };
}

function readingPersonal(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  if (result.grantScope?.kind !== "folder") return undefined;
  const folder = redactor.redact(result.grantScope.path).slice(0, 300);
  if (result.shownFolders)
    return {
      target: { zh: `在 ${folder} 里运行命令`, en: `Run a command in ${folder}` },
      exposure: { zh: `命令能看到的文件夹：${folder}`, en: `Folder it can see: ${folder}` },
      concerns: ["files", "privacy"],
    };
  const files = names(result.outsideReads ?? [], redactor);
  if (!files) return undefined;
  return {
    target: { zh: `读取 ${files.zh}`, en: `Read ${files.en}` },
    exposure: { zh: `所在文件夹：${folder}`, en: `In folder: ${folder}` },
    concerns: ["files", "privacy"],
  };
}

function readingKeys(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  const reads = result.outsideReads ?? (result.path ? [result.path.path] : []);
  const files = names(keyFiles(reads, result.keynoteFiles), redactor);
  if (!files) return undefined;
  return {
    target: { zh: `读取 ${files.zh}`, en: `Read ${files.en}` },
    exposure: {
      zh: `${files.zh} 看起来像密钥或证书，请先确认再给 Bot 看。`,
      en: `${files.en} looks like a key or certificate. Check before letting the Bot see it.`,
    },
    concerns: ["files", "privacy"],
    undoable: false,
  };
}

function writingOutside(result: PolicyResult, redactor: Redactor): FileSummary | undefined {
  const writes = result.outsideWrites ?? [];
  const files = names(writes, redactor);
  if (!files) return undefined;
  const remove = deletes(result);
  const folders = list(writes.map((path) => redactor.redact(win32.dirname(path)).slice(0, 160)));
  return {
    target: remove
      ? {
          zh: `删除工作文件夹外的文件：${files.zh}`,
          en: `Delete outside the work folder: ${files.en}`,
        }
      : {
          zh: `写入工作文件夹外的文件：${files.zh}`,
          en: `Write outside the work folder: ${files.en}`,
        },
    ...(folders
      ? { exposure: { zh: `所在文件夹：${folders.zh}`, en: `In folder: ${folders.en}` } }
      : {}),
    concerns: ["files"],
    ...(remove ? { undoable: false as const } : {}),
  };
}

/** The part of a card's summary that names the files of this call; undefined keeps the general one. */
export function describeFileSummary(
  result: PolicyResult,
  category: string,
  redactor: Redactor,
): FileSummary | undefined {
  const found =
    result.reason === PUBLISH_COMMAND_REASON
      ? sending(result, redactor)
      : result.reason === OUTSIDE_READ_NETWORK_REASON
        ? readingOnline(result, redactor)
        : result.reason === PERSONAL_FILE_READ_CONFIRM
          ? readingPersonal(result, redactor)
          : result.reason === OUTSIDE_SHARE_REASON
            ? sharingEarlier(result, redactor)
            : result.outsideWrites?.length && !result.outsideWritesRemembered
              ? writingOutside(result, redactor)
              : category === "read_file" || category === "run_command"
                ? readingKeys(result, redactor)
                : undefined;
  return (
    found && {
      ...found,
      ...(found.target ? { target: clip(found.target, 300) } : {}),
      ...(found.exposure ? { exposure: clip(found.exposure, 400) } : {}),
    }
  );
}
