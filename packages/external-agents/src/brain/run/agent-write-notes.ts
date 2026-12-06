// What an external agent is told when Pi Bot handled one of its file changes outside its folders
// instead of letting it try (its sandbox would refuse the write). Sent as the next prompt of the
// turn, like the note of a command Pi Bot ran for it.

const RESULT_CHARS = 2_000;
const MAX_LISTED = 8;

const shown = (path: string) => (path.length > 1_000 ? `${path.slice(0, 1_000)}…` : path);

/** Pi Bot wrote (or tried to write) the whole file for the agent. */
export function wroteForAgentNote(
  path: string,
  bytes: number,
  result: { text: string; isError?: boolean },
  language: "zh" | "en",
) {
  const detail =
    result.text.length > RESULT_CHARS ? `${result.text.slice(0, RESULT_CHARS)}…` : result.text;
  if (result.isError)
    return language === "zh"
      ? `[Pi Bot] 你要写的文件在工作文件夹以外，你自己写不到那里，所以拒绝了你的那次写入；经 Pi Bot 放行后，Pi Bot 替你写入时没有成功。不要再自己写这个文件。\n文件：${shown(path)}\n结果：\n${detail}`
      : `[Pi Bot] The file you asked to write is outside your work folder, which you cannot write to, so your write was refused. Pi Bot allowed it, but its write for you did not succeed. Do not write this file again yourself.\nFile: ${shown(path)}\nResult:\n${detail}`;
  return language === "zh"
    ? `[Pi Bot] 你要写的文件在工作文件夹以外，你自己写不到那里，所以拒绝了你的那次写入；经 Pi Bot 放行后，Pi Bot 已替你写好（${bytes} 字节）。不要再自己写这个文件，接着往下做。\n文件：${shown(path)}`
    : `[Pi Bot] The file you asked to write is outside your work folder, which you cannot write to, so your write was refused. Pi Bot allowed it and wrote it for you (${bytes} bytes). Do not write this file again yourself; carry on.\nFile: ${shown(path)}`;
}

/** Pi Bot's own write for the agent was refused (the person declined its card, or policy). */
export function writeRefusedForAgentNote(path: string, language: "zh" | "en") {
  return language === "zh"
    ? `[Pi Bot] 你要写的文件在工作文件夹以外，你自己写不到那里；Pi Bot 替你写入的请求没有被允许，文件没有写。不要再试着写这个文件，换个做法或告诉用户需要什么。\n文件：${shown(path)}`
    : `[Pi Bot] The file you asked to write is outside your work folder, which you cannot write to, and Pi Bot's write for you was not allowed, so the file was not written. Do not try to write it again; take another approach or tell the user what you need.\nFile: ${shown(path)}`;
}

/** The agent asked to create a file that already exists outside its folders, without replacing. */
export function existsForAgentNote(path: string, language: "zh" | "en") {
  return language === "zh"
    ? `[Pi Bot] 你要新建的文件在工作文件夹以外，而且已经存在；你没有要求覆盖，所以 Pi Bot 没有替你写。需要覆盖就明确说要覆盖。\n文件：${shown(path)}`
    : `[Pi Bot] The file you asked to create is outside your work folder and already exists; you did not ask to overwrite it, so Pi Bot did not write it for you. Ask to overwrite it explicitly if that is what you need.\nFile: ${shown(path)}`;
}

/** A partial edit, delete or move outside the agent's folders: nobody can make it for the agent. */
export function outsideChangeNote(paths: readonly string[], language: "zh" | "en") {
  const listed = paths.slice(0, MAX_LISTED).map(shown).join("\n");
  return language === "zh"
    ? `[Pi Bot] 这些文件在你的工作文件夹以外，你改不了它们（局部修改、删除和移动都不行），所以拒绝了你的那次修改。如果确实要改，请用户在 Pi Bot 里把它所在的文件夹加为工作文件夹，然后再改。\n${listed}`
    : `[Pi Bot] These files are outside your work folder, so you cannot change them (no partial edits, deletes or moves), and your change was refused. If it must be changed, ask the user to add its folder as a work folder in Pi Bot, then try again.\n${listed}`;
}
