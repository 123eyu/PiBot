import { choice, local, noul, type Pair, type Recipe, required, score, subjects } from "./types.ts";

const groups = [
  "files",
  "commands",
  "browser",
  "computer",
  "phone",
  "connected",
  "memory",
] as const;
const groupDescriptions = [
  "local file read or write",
  "run a local command",
  "visit or search websites",
  "operate desktop GUI",
  "operate a paired phone",
  "call a connected app",
  "read or update saved memory",
];
const skills = {
  none: "No matching specialist skill",
  spreadsheet: "Build or calculate spreadsheets",
  translation: "Translate between languages",
  report: "Prepare a structured research report",
  slides: "Create a slide deck",
};
const levels = [
  "Simple conversational answer or single trivial operation",
  "Routine task with several straightforward steps",
  "Multi-step task with dependencies or careful synthesis",
  "Complex problem requiring detailed comparison and reasoning",
];
type PreflightRow = readonly [
  message: Pair,
  tools: readonly string[],
  skill: keyof typeof skills,
  thinking: number,
];
const preflightRows: PreflightRow[] = [
  [["Tell me a joke about {s}.", "讲个关于{s}的笑话。"], [], "none", 0],
  [
    [
      "What does the word programme mean in the context of {s}?",
      "在{s}语境里 programme 是什么意思？",
    ],
    [],
    "none",
    0,
  ],
  [
    [
      "Give me three friendly names for {s}, just in this chat.",
      "给{s}想三个亲切的名字，只需在聊天中回答。",
    ],
    [],
    "none",
    0,
  ],
  [
    [
      "Don't open anything; explain how a spreadsheet might help {s}.",
      "不要打开任何东西，解释电子表格怎样帮助{s}。",
    ],
    [],
    "none",
    0,
  ],
  [
    ["Translate 'Welcome to {s}' into Chinese.", "把‘欢迎来到{s}’翻译成英文。"],
    [],
    "translation",
    0,
  ],
  [
    [
      "Read the local agenda file for {s} and tell me the date.",
      "读取本地{s}议程文件，告诉我日期。",
    ],
    ["files"],
    "none",
    0,
  ],
  [
    [
      "Write a spreadsheet of the {s} attendee totals and calculate each day's share.",
      "制作{s}参会人数电子表格并计算每日占比。",
    ],
    ["files"],
    "spreadsheet",
    1,
  ],
  [
    [
      "Create a slide deck file introducing {s} to visitors.",
      "生成一个面向游客介绍{s}的演示文稿文件。",
    ],
    ["files"],
    "slides",
    1,
  ],
  [
    ["Run the local formatting command on the {s} notes.", "对{s}笔记运行本地格式化命令。"],
    ["commands", "files"],
    "none",
    1,
  ],
  [
    [
      "Find the latest opening hours of {s} on its public website.",
      "去官方网站查询{s}最新开放时间。",
    ],
    ["browser"],
    "none",
    1,
  ],
  [
    [
      "Open the desktop photo viewer and zoom in on the {s} poster.",
      "打开电脑上的照片查看器，放大{s}海报。",
    ],
    ["computer"],
    "none",
    1,
  ],
  [
    [
      "On my paired phone, open the clock app and show the time in the {s} venue's city.",
      "在配对手机上打开时钟应用，显示{s}场馆所在城市的时间。",
    ],
    ["phone"],
    "none",
    1,
  ],
  [
    ["Look up the {s} event in my connected calendar.", "在我连接的日历中查找{s}活动。"],
    ["connected"],
    "none",
    0,
  ],
  [
    [
      "Remember that my preferred update format for {s} is short bullet points.",
      "记住我希望{s}更新使用简短要点。",
    ],
    ["memory"],
    "none",
    0,
  ],
  [
    [
      "Check the venue's public announcements and my local {s} notes; write a sourced comparison report.",
      "查询场馆公开公告和本地{s}笔记，编写注明来源的对比报告。",
    ],
    ["browser", "files"],
    "report",
    2,
  ],
  [
    [
      "Compare three possible {s} schedules with conflicting staffing and capacity constraints; explain the tradeoffs here.",
      "比较三个{s}排程方案在人员、容量约束冲突下的取舍，只在聊天中解释。",
    ],
    [],
    "none",
    3,
  ],
  [
    [
      "Check my saved preference and use it when replying about {s}.",
      "检索我已经保存的偏好，用于回复{s}问题。",
    ],
    ["memory"],
    "none",
    0,
  ],
  [
    [
      "Open the {s} website and the local attendance spreadsheet; calculate weekly differences in a new sheet.",
      "打开{s}网站和本地出席表，在新工作表计算每周差异。",
    ],
    ["browser", "files"],
    "spreadsheet",
    2,
  ],
  [
    [
      "Review the local {s} report against the connected calendar; identify schedule inconsistencies and write a revised report.",
      "将本地{s}报告与连接的日历核对，找出排程冲突并写修订报告。",
    ],
    ["files", "connected"],
    "report",
    3,
  ],
  [
    [
      "What are the pros and cons of using a phone to photograph {s}? No action needed.",
      "用手机拍摄{s}有什么优缺点？无需实际操作。",
    ],
    [],
    "none",
    1,
  ],
];
export const preflight: Recipe = {
  batch: "preflight",
  count: preflightRows.length,
  questions: {
    tools: noul(
      "Does the user's request require actually using a tool rather than simply answering in chat?",
    ),
    ...Object.fromEntries(
      groups.map((g, i) => [
        `group_${g}`,
        noul(
          `Is this tool group necessary for the requested work: ${groupDescriptions[i]}? Exclude tools only mentioned hypothetically or explicitly ruled out.`,
        ),
      ]),
    ),
    skill: choice("Which specialist skill best matches the requested deliverable?", skills),
    thinking: score(
      "How much reasoning does the requested task require, independent of tool count?",
      levels,
    ),
    model_tier: choice(
      "Which model tier best fits the task complexity? Consider requested reasoning, not just number of tools.",
      {
        fast: "Simple, low-cost routine response",
        default: "Ordinary task or straightforward multi-step synthesis",
        strong: "Complex multi-constraint or high-effort reasoning",
      },
    ),
  },
  example(language, archetype, variant) {
    const [message, tools, skill, thinking] = required(preflightRows[archetype]);
    return {
      state: {
        message: local(language, message).replaceAll(
          "{s}",
          local(language, required(subjects[variant])),
        ),
        role: local(language, ["General-purpose assistant", "通用助理"]),
        availableSkills: skills,
        availableGroups: Object.fromEntries(groups.map((g, i) => [g, groupDescriptions[i]])),
      },
      labels: {
        tools: tools.length > 0,
        ...Object.fromEntries(groups.map((g) => [`group_${g}`, tools.includes(g)])),
        skill,
        thinking,
        model_tier: thinking === 0 ? "fast" : thinking === 3 ? "strong" : "default",
      },
    };
  },
};

const dispatchRows: readonly [Pair, string][] = [
  [["Design a poster for {s}.", "给{s}设计海报。"], "design"],
  [["Calculate the attendance totals for {s}.", "计算{s}的出席总人数。"], "analyst"],
  [["Check tomorrow's bookings for {s}.", "检查{s}明天的预约。"], "organizer"],
  [["Thank you all, nothing else is needed for {s}.", "谢谢大家，{s}不需要再处理。"], "none"],
  [["Research the reasons attendance dropped at {s}.", "研究{s}出席人数下降的原因。"], "analyst"],
  [["Arrange a rehearsal slot for {s}.", "安排{s}排练时间。"], "organizer"],
  [["Make the {s} invitation look more welcoming.", "把{s}邀请函设计得更亲切。"], "design"],
  [
    ["Just an FYI: the {s} decision is final. Do not reply.", "仅同步：{s}决定已定，无需回复。"],
    "none",
  ],
  [["Create a color scheme for the {s} signage.", "给{s}指示牌配色。"], "design"],
  [["Identify missing entries in the {s} survey dataset.", "识别{s}问卷数据的缺失项。"], "analyst"],
  [["Coordinate who will bring materials for {s}.", "协调{s}由谁带来材料。"], "organizer"],
  [
    [
      "This is a personal note about {s}; nobody needs to take it.",
      "这是关于{s}的个人备忘，不需要任何成员接手。",
    ],
    "none",
  ],
];
const members = {
  design: "Designer: visual assets and layout",
  analyst: "Analyst: numbers and research",
  organizer: "Organizer: schedules and coordination",
  none: "No response or assignment needed",
};
export const dispatch: Recipe = {
  batch: "group-dispatch",
  count: dispatchRows.length,
  questions: {
    member: choice(
      "Which one group member should own the user's request, or is no response needed?",
      members,
    ),
    someone: noul(
      "Does this user message require a response or assignment from any available group member?",
    ),
  },
  example(language, archetype, variant) {
    const [message, member] = required(dispatchRows[archetype]);
    return {
      state: {
        message: `${variant < 2 && member !== "none" ? `@${member} ` : ""}${local(language, message).replaceAll("{s}", local(language, required(subjects[variant])))}`,
        members,
      },
      labels: { member, someone: member !== "none" },
    };
  },
};
const stallRows: readonly [Pair, Pair, Pair, boolean][] = [
  [
    ["Could you do it?", "你能做吗？"],
    ["Please go ahead yourself.", "请你自己做。"],
    ["Could you do it instead?", "还是你来做吧？"],
    true,
  ],
  [
    ["I need the exact date from the owner.", "我需要负责人提供准确日期。"],
    ["I don't have the date either.", "我也没有日期。"],
    ["Still waiting for the owner.", "仍在等待负责人。"],
    true,
  ],
  [
    ["Collected half the attendance totals.", "已收集一半的出席数据。"],
    ["I added the remaining figures.", "我补上了剩余数字。"],
    ["Now I can calculate the total.", "现在可以计算总数了。"],
    false,
  ],
  [
    ["The draft meets two of three checks.", "草稿满足三项检查中的两项。"],
    ["I fixed the missing section.", "我修复了缺失章节。"],
    ["I'll verify that section now.", "我现在验证该章节。"],
    false,
  ],
  [
    ["No changes from me.", "我这里没变化。"],
    ["Same here.", "我也是。"],
    ["Still no changes; your turn.", "还是没变化，轮到你了。"],
    true,
  ],
  [
    ["I still get the same missing input error.", "仍然报同一个缺少输入的错误。"],
    ["Try again.", "再试试。"],
    ["Same missing input error again.", "又是同一个缺少输入的错误。"],
    true,
  ],
  [
    ["We have the room availability now.", "现在拿到场地空闲时间了。"],
    ["I matched it to staffing.", "我已经与人员安排匹配。"],
    [
      "One candidate overlaps the closing time; I will find an alternative.",
      "一个方案与闭馆时间冲突，我会找替代方案。",
    ],
    false,
  ],
  [
    ["Looks good.", "看起来不错。"],
    ["Thanks, looks good to me too.", "谢谢，我也觉得不错。"],
    ["Acknowledged, no task remains.", "收到，没有剩余任务。"],
    true,
  ],
  [
    ["The original number was 20.", "原数字是20。"],
    ["Correction: the source says 28.", "更正：来源写28。"],
    ["I'll update the comparison.", "我会更新对比。"],
    false,
  ],
  [
    ["Can you verify the new total?", "能核验新的总数吗？"],
    ["Verified 28 using the worksheet.", "已用工作表核验为28。"],
    ["I will record that in the final report.", "我会记录到最终报告中。"],
    false,
  ],
];
export const stall: Recipe = {
  batch: "group-stall",
  count: stallRows.length,
  questions: {
    stall: noul(
      "Are the bots going in circles without progress, finished, or blocked on human input, such that they should stop rather than continue automatically? Judge semantic progress independently of the fixed round limit.",
    ),
  },
  example(language, archetype, variant) {
    const [a, b, c, stop] = required(stallRows[archetype]);
    return {
      state: {
        task: local(language, required(subjects[variant])),
        rounds: variant < 8 ? variant + 3 : variant + 12,
        roundLimit: 20,
        recentTurns: [a, b, c].map((x, i) => ({
          speaker: i === 1 ? "B" : "A",
          message: local(language, x),
        })),
      },
      labels: { stall: stop },
    };
  },
};

type PreflightP2Row = readonly [
  message: Pair,
  web: boolean,
  language: "zh" | "en" | "follow",
  settings: boolean,
  reference: "none" | "attached" | "workspace",
];
const preflightP2Rows: PreflightP2Row[] = [
  [
    [
      "Search the web for the latest 2026 ticket prices of {s}.",
      "帮我联网查一下{s}最新的 2026 年门票价格。",
    ],
    true,
    "follow",
    false,
    "none",
  ],
  [
    [
      "Check current weather forecasts for the {s} venue this weekend.",
      "查一下这周末{s}场馆的最新天气预报。",
    ],
    true,
    "follow",
    false,
    "none",
  ],
  [
    [
      "Please reply in English: summarize our notes for {s}.",
      "请用英文回复：总结一下我们关于{s}的笔记。",
    ],
    false,
    "en",
    false,
    "workspace",
  ],
  [
    ["Answer in Chinese with three bullet points about {s}.", "请用中文分三条说明{s}的安排。"],
    false,
    "zh",
    false,
    "none",
  ],
  [
    [
      "Switch the app theme to dark mode before we prepare {s}.",
      "准备{s}之前，帮我把应用外观改成深色模式。",
    ],
    false,
    "follow",
    true,
    "none",
  ],
  [
    ["Turn off notifications while I rehearse for {s}.", "我彩排{s}期间，帮我把消息通知关掉。"],
    false,
    "follow",
    true,
    "none",
  ],
  [
    [
      "Check the screenshot I just attached for {s} and list any typos.",
      "看一下我刚发的{s}截图，把错别字列出来。",
    ],
    false,
    "follow",
    false,
    "attached",
  ],
  [
    [
      "Extract the table from the PDF I uploaded for {s}.",
      "把我刚上传的{s} PDF 里的表格提取出来。",
    ],
    false,
    "follow",
    false,
    "attached",
  ],
  [
    [
      "Open budget.xlsx in our project folder and total the {s} expenses.",
      "打开项目文件夹里的 budget.xlsx，汇总一下{s}的开销。",
    ],
    false,
    "follow",
    false,
    "workspace",
  ],
  [
    [
      "Compare the two drafts in the working directory for {s}.",
      "对比一下工作目录里关于{s}的两份草稿。",
    ],
    false,
    "follow",
    false,
    "workspace",
  ],
  [
    [
      "Look up official holiday hours online for {s} and reply in English.",
      "帮我上网查一下{s}官方节假日开放时间，并用英文回复我。",
    ],
    true,
    "en",
    false,
    "none",
  ],
  [
    [
      "Change default language to Chinese and explain {s} simply.",
      "把默认语言改成中文，顺便简单介绍一下{s}。",
    ],
    false,
    "zh",
    true,
    "none",
  ],
];
export const preflightP2: Recipe = {
  batch: "preflight-p2",
  count: preflightP2Rows.length,
  questions: {
    web: noul("Does this message need live web search or online lookup rather than offline reply?"),
    language: choice("Which reply language did the user explicitly request, if any?", {
      zh: "Explicitly asked to reply in Chinese",
      en: "Explicitly asked to reply in English",
      follow: "No explicit override; follow the user's message language",
    }),
    settings: noul(
      "Is the user asking to change an application setting or preference (theme, language, notifications, permissions)?",
    ),
    reference: choice("Which file source is the user referring to, if any?", {
      none: "No specific file or attachment referenced",
      attached: "Refers to a newly attached or uploaded file/image in chat",
      workspace: "Refers to a file inside the project or working folder",
    }),
  },
  example(language, archetype, variant) {
    const [message, web, replyLang, settings, reference] = required(preflightP2Rows[archetype]);
    return {
      state: {
        message: local(language, message).replaceAll(
          "{s}",
          local(language, required(subjects[variant])),
        ),
      },
      labels: { web, language: replyLang, settings, reference },
    };
  },
};
