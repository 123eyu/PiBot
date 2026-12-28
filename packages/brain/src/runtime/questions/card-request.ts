// A request to *show a choice* is not authority to manufacture a pending operation.
// A real tool approval always comes from policy, never this path.
export function asksForCard(text: string) {
  const words = text.trim();
  if (/(?:复述|翻译|解释|不要(?:给|发|弹|问)|不用(?:给|发|弹|问)|["“”「」])/u.test(words))
    return false;
  const card =
    /(?:选择|确认|审批|决定|提问|权限请求|授权|选项)(?:卡片?|框|弹窗)|\b(?:approval|choice|confirmation)\s+(?:card|prompt|dialog)\b/iu;
  const ask =
    /(?:给我|发我|发个|提供|弹出|展示|显示|生成|发起|发一|发送|来个|来一|出个|出一|问我|让我选|请用|用一|模拟|演示|测试|\b(?:ask|show|give|send|display|present|simulate)\b)/iu;
  const binary =
    /(?:同意|允许|是)(?:或(?:是|者)?|还是|和|与|\/|、)?(?:不同意|不允许|拒绝|否)|(?:yes\s*(?:or|\/)\s*no|allow\s*(?:or|\/)\s*deny)/iu;
  return (
    ask.test(words) &&
    (card.test(words) ||
      binary.test(words) ||
      /(?:一?[个张份次]|模拟|演示)(?:[^。！？]{0,28})审批(?:[。！？，,.\s]|$)/u.test(words))
  );
}

// A standalone card without an underlying action is just a demonstration.
// Leave questions about a particular subject to the constrained question turn.
export function demonstrationCard(text: string) {
  if (!asksForCard(text) || !/(?:审批|授权|权限|确认卡|选择卡)/u.test(text)) return;
  const rest = text.replace(
    /(?:同意|不同意|允许|拒绝|不允许|请求|请|模拟|演示|测试|给我|发我|提供|展示|显示|生成|发起|弹出|发送|来|出|发|一|个|张|次|份|审批|确认|权限|授权|选择|卡片?|或是|或者|或|还是|和|与|的|有|让|我|选|吧|一下|[\s\p{P}])/gu,
    "",
  );
  if (rest) return;
  const consent = /同意/u.test(text);
  const yes = consent ? "同意" : "允许",
    no = consent ? "不同意" : "拒绝";
  return {
    prompt: "这是普通选择，不会启动任务或改变设置。你怎么选？",
    options: [
      { id: "yes", label: yes, description: "只记录肯定选择。" },
      { id: "no", label: no, description: "只记录否定选择。" },
    ],
    recommendedId: "no",
  };
}

export function requestAfterStop(text: string, stopReason?: string | null) {
  if (stopReason !== "user_stopped") return false;
  return !/^(?:请)?(?:接着写|继续(?:吧|执行|刚才的任务|上一个任务|上次的任务|写)?|恢复上一个任务|resume|continue)[。!！.\s]*$/iu.test(
    text.trim(),
  );
}

export function permissionChoice(text: string) {
  return /(?:允许|拒绝|授权|权限|审批|批准|\b(?:allow|deny|permission|approve|grant)\b)/iu.test(
    text,
  );
}
