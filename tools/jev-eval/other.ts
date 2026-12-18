import { choice, local, noul, type Pair, type Recipe, required, subjects } from "./types.ts";

const memoryRows: readonly [Pair, boolean, boolean, string][] = [
  [
    [
      "From now on, use short bullet points for all my {s} and other work, across every assistant.",
      "从今往后，所有助手处理我的{s}及其他工作都用简短要点。",
    ],
    true,
    true,
    "user",
  ],
  [
    [
      "This bot should always call {s} participants 'members', even in future topics.",
      "这个Bot一直把{s}参与者称为‘会员’，以后的话题也一样。",
    ],
    true,
    true,
    "bot",
  ],
  [
    [
      "For this group only, our standing rule is to review {s} drafts before sharing.",
      "只在本群，长期规则是分享前先审阅{s}草稿。",
    ],
    true,
    true,
    "group",
  ],
  [
    [
      "In this topic, use the provisional {s} date until I confirm it.",
      "本话题内暂用{s}暂定日期，等我确认。",
    ],
    true,
    false,
    "topic",
  ],
  [["Thanks, that was helpful for {s}.", "谢谢，这对{s}有帮助。"], false, false, "none"],
  [["What time does {s} start?", "{s}几点开始？"], false, false, "none"],
  [
    [
      "Please permanently remember that across all bots I prefer {s} time in 24-hour format.",
      "请长期记住我希望所有Bot把{s}时间写成24小时制。",
    ],
    true,
    true,
    "user",
  ],
  [
    [
      "This bot alone should remember the {s} terminology glossary for future work.",
      "仅这个Bot应记住{s}术语表供以后工作使用。",
    ],
    true,
    true,
    "bot",
  ],
  [
    [
      "Our group consistently uses a weekly agenda for {s}; retain that convention here.",
      "我们群一直使用{s}每周议程；请在群内记住该约定。",
    ],
    true,
    true,
    "group",
  ],
  [
    [
      "For this conversation only, assume the {s} capacity is 24.",
      "仅在本次对话中假设{s}容量为24。",
    ],
    true,
    false,
    "topic",
  ],
  [
    ["I had a snack before {s} today; just chatting.", "今天参加{s}前吃了点零食；只是闲聊。"],
    false,
    false,
    "none",
  ],
  [
    [
      "The draft title for {s} is now 'First edition'; keep that in this topic while editing.",
      "{s}草稿标题现为‘第一版’；本话题编辑期间记住。",
    ],
    true,
    false,
    "topic",
  ],
  [
    [
      "Tomorrow I may or may not attend {s}, no need to remember.",
      "明天我可能参加也可能不参加{s}，不用记住。",
    ],
    false,
    false,
    "none",
  ],
  [
    ["Forget the tentative {s} note; don't retain it.", "忘掉{s}暂定备忘，不要保存。"],
    false,
    false,
    "none",
  ],
];
export const memory: Recipe = {
  batch: "memory",
  count: memoryRows.length,
  questions: {
    worth: noul(
      "Is the message useful to retain beyond the immediate response, as a durable preference or active topic fact? Exclude trivial chat, questions and explicit requests not to retain.",
    ),
    durable: noul(
      "Does this message describe a lasting preference or standing rule beyond this conversation?",
    ),
    tier: choice("If it is useful to retain, which scope is explicitly intended?", {
      topic: "Current conversation only",
      bot: "This assistant across its topics",
      user: "All assistants for this user",
      group: "This group only",
      none: "Not worth retaining",
    }),
  },
  example(language, archetype, variant) {
    const [message, worth, durable, tier] = required(memoryRows[archetype]);
    return {
      state: {
        message: local(language, message).replaceAll(
          "{s}",
          local(language, required(subjects[variant])),
        ),
        context: local(language, [
          "Group has not discussed this preference before; no standing assumption.",
          "群里之前没有讨论这个偏好；没有默认约定。",
        ]),
      },
      labels: { worth, durable, tier },
    };
  },
};

const routineRows: readonly [Pair, Pair, boolean][] = [
  [
    ["{s} registration count: 24.", "{s}报名人数：24。"],
    ["{s} registration count: 24.", "{s}报名人数：24。"],
    false,
  ],
  [
    ["{s} registration count: 24.", "{s}报名人数：24。"],
    ["{s} registration count: 32.", "{s}报名人数：32。"],
    true,
  ],
  [
    ["No new bookings for {s}.", "{s}没有新预约。"],
    ["{s} has no additional bookings.", "{s}无新增预约。"],
    false,
  ],
  [
    ["{s} date unconfirmed.", "{s}日期未确认。"],
    ["{s} confirmed for Saturday.", "{s}确定于周六进行。"],
    true,
  ],
  [
    ["{s} site available; ticket price 5 fictional credits.", "{s}网站可用；票价5个虚构积分。"],
    ["{s} site available; ticket price 8 fictional credits.", "{s}网站可用；票价8个虚构积分。"],
    true,
  ],
  [
    ["{s} scheduled for 10:00; room A.", "{s}安排10:00；A室。"],
    ["Room A, {s}, 10:00.", "A室，{s}，10:00。"],
    false,
  ],
  [
    ["{s} open; no interruptions.", "{s}开放；无中断。"],
    ["{s} unexpectedly closed.", "{s}突然关闭。"],
    true,
  ],
  [
    ["Checked at 10:00: {s} open.", "10:00检查：{s}开放。"],
    ["Checked at 11:00: {s} open.", "11:00检查：{s}开放。"],
    false,
  ],
  [
    ["{s} report complete; no warnings.", "{s}报告完成；无警告。"],
    ["{s} report complete; missing a source attachment.", "{s}报告完成；缺一个来源附件。"],
    true,
  ],
  [
    ["{s} next session Tuesday.", "{s}下一场周二。"],
    ["Next session of {s} will be Tuesday!", "{s}下一场将在周二进行！"],
    false,
  ],
  [
    ["All {s} items available.", "{s}所有物品可用。"],
    ["{s} material supplies unavailable.", "{s}物料不可用。"],
    true,
  ],
  [
    ["{s} service status normal.", "{s}服务状态正常。"],
    ["{s} service status NORMAL; check completed.", "{s}服务状态正常；检查结束。"],
    false,
  ],
];
export const routine: Recipe = {
  batch: "routine-change",
  count: routineRows.length,
  questions: {
    changed: noul(
      "Is there a substantive, user-relevant change between `previous` and `current` for this routine? Ignore rephrasing, formatting and time of an otherwise unchanged check.",
    ),
  },
  example(language, archetype, variant) {
    const [previous, current, changed] = required(routineRows[archetype]);
    const s = local(language, required(subjects[variant]));
    return {
      state: {
        previous: local(language, previous).replaceAll("{s}", s),
        current: local(language, current).replaceAll("{s}", s),
      },
      labels: { changed },
    };
  },
};

const errorCriteria = {
  auth_failed: "Invalid API key or failed authentication",
  billing: "Payment or billing problem",
  quota_exhausted: "Account quota or credits exhausted",
  rate_limited: "Temporary rate limiting",
  network: "Network transport, DNS or connection timeout",
  region_restricted: "Provider unavailable in the caller's geographic region",
  context_overflow: "Context window too large",
  no_model: "Requested model does not exist",
  provider_rejected: "Provider rejected an invalid request or parameter",
  provider_overloaded: "Temporarily overloaded server",
  provider_error: "Other remote provider failure",
  aborted: "User cancelled",
  secrets_unavailable: "Local secure credential storage inaccessible",
  internal: "Other unexpected local error",
};
const errorRows: readonly [Pair, string, number?][] = [
  [["HTTP 401: API key invalid", "HTTP 401：API密钥无效"], "auth_failed", 401],
  [
    ["The supplied credential cannot be authenticated", "提供的凭证无法通过身份认证"],
    "auth_failed",
  ],
  [["HTTP 402: payment required", "HTTP 402：需要付款"], "billing", 402],
  [
    [
      "The account's prepaid credits are used up; no requests can be made until topped up",
      "账户预付额度已用完，充值前无法请求",
    ],
    "quota_exhausted",
  ],
  [
    ["HTTP 429: too many requests; retry soon", "HTTP 429：请求太频繁；稍后重试"],
    "rate_limited",
    429,
  ],
  [["ECONNRESET before a response was received", "收到响应前连接重置 ECONNRESET"], "network"],
  [["DNS lookup failed for the provider hostname", "供应商主机名DNS解析失败"], "network"],
  [["Input exceeds model context window", "输入超出模型上下文窗口"], "context_overflow"],
  [["HTTP 404: requested model does not exist", "HTTP 404：请求的模型不存在"], "no_model", 404],
  [["HTTP 422: unsupported request field", "HTTP 422：不支持的请求字段"], "provider_rejected", 422],
  [
    ["HTTP 503: server temporarily overloaded", "HTTP 503：服务器暂时过载"],
    "provider_overloaded",
    503,
  ],
  [
    ["HTTP 500: remote provider failed unexpectedly", "HTTP 500：远程供应商意外失败"],
    "provider_error",
    500,
  ],
  [["The user cancelled this operation before it began", "用户在开始前取消该操作"], "aborted"],
  [["secure_storage_timeout", "secure_storage_timeout"], "secrets_unavailable"],
  [
    ["HTTP 403: service not offered in this country", "HTTP 403：服务未在该国家开放"],
    "region_restricted",
    403,
  ],
  [
    [
      "Account is valid but this request is refused because of territorial availability",
      "账户有效，但因所在地区不提供服务而拒绝请求",
    ],
    "region_restricted",
  ],
  [["Unexpected local invariant violation", "异常：本地不变量被违反"], "internal"],
  [["Account usage limit reached", "账户使用额度达到上限"], "quota_exhausted"],
  [
    ["This provider is temporarily at capacity; try again later", "供应商暂时满载，请稍后再试"],
    "provider_overloaded",
  ],
  [
    ["Model unknown: no model with the supplied name exists", "未知模型：所提供的名称不存在"],
    "no_model",
  ],
];
export const errors: Recipe = {
  batch: "plain-error",
  count: errorRows.length,
  questions: {
    error: choice(
      "Classify the redacted provider or local error into the actionable category that best describes its cause.",
      errorCriteria,
    ),
  },
  example(language, archetype, variant) {
    const [message, error, status] = required(errorRows[archetype]);
    return {
      state: {
        message: local(language, message),
        ...(status === undefined ? {} : { status }),
        task: local(language, required(subjects[variant])),
      },
      labels: { error },
    };
  },
};

const catalog = {
  calendar_find: "Search calendar events",
  calendar_create: "Create a calendar event",
  mail_find: "Find email messages",
  mail_draft: "Prepare an email draft",
  docs_get: "Read an existing cloud document",
  docs_create: "Create a new cloud document",
  drive_find: "Find files by title",
  sheet_read: "Read spreadsheet cells",
  sheet_write: "Update spreadsheet cells",
  contact_search: "Look up a contact",
};
const mcpRows: readonly [Pair, readonly (keyof typeof catalog)[]][] = [
  [
    ["Find the confirmed {s} event in my calendar.", "在我的日历里查找已确认的{s}活动。"],
    ["calendar_find"],
  ],
  [["Create a calendar event for {s} tomorrow.", "创建明天{s}的日历活动。"], ["calendar_create"]],
  [["Find emails about {s} from last week.", "查找上周关于{s}的邮件。"], ["mail_find"]],
  [
    [
      "Prepare an unsent email draft inviting people to {s}.",
      "准备一封邀请大家参加{s}但未发送的邮件草稿。",
    ],
    ["mail_draft"],
  ],
  [
    ["Read the cloud document with ID provided for {s}.", "读取已提供ID的{s}云文档。"],
    ["docs_get"],
  ],
  [
    ["Create a new cloud document containing a {s} overview.", "新建云文档，包含{s}概述。"],
    ["docs_create"],
  ],
  [
    ["Find files named {s} in the connected drive.", "在连接的云盘里查找名为{s}的文件。"],
    ["drive_find"],
  ],
  [
    [
      "Read the attendance cells in the connected {s} spreadsheet.",
      "读取连接的{s}表格中的出席人数单元格。",
    ],
    ["sheet_read"],
  ],
  [
    [
      "Update cell B2 of the known {s} spreadsheet to the corrected attendance number.",
      "把已知{s}表格的B2单元格更新为更正后的出席人数。",
    ],
    ["sheet_write"],
  ],
  [
    [
      "Look up the designated {s} coordinator in my address book.",
      "在通讯录中查找指定的{s}协调员。",
    ],
    ["contact_search"],
  ],
  [
    [
      "Find the {s} calendar event and make a draft email with its date.",
      "查找{s}日历活动并根据日期准备邮件草稿。",
    ],
    ["calendar_find", "mail_draft"],
  ],
  [
    [
      "Explain what a calendar app is, using {s} as an example, without opening it.",
      "以{s}为例解释什么是日历应用，不要打开它。",
    ],
    [],
  ],
  [
    [
      "Read the existing {s} spreadsheet, then update the incorrect cell using its total.",
      "读取已有{s}表格，再根据总数更正错误单元格。",
    ],
    ["sheet_read", "sheet_write"],
  ],
  [
    [
      "Find the {s} contact, then prepare a draft email to them.",
      "找到{s}联系人，然后为对方准备邮件草稿。",
    ],
    ["contact_search", "mail_draft"],
  ],
];
export const mcp: Recipe = {
  batch: "mcp-preselect",
  count: mcpRows.length,
  questions: Object.fromEntries(
    Object.entries(catalog).map(([key, description]) => [
      key,
      noul(
        `Would accomplishing this user's request require the connected tool whose sole function is: ${description}? Do not select tools merely discussed or explicitly excluded.`,
      ),
    ]),
  ),
  example(language, archetype, variant) {
    const [message, tools] = required(mcpRows[archetype]);
    return {
      state: {
        message: local(language, message).replaceAll(
          "{s}",
          local(language, required(subjects[variant])),
        ),
        availableTools: catalog,
      },
      labels: Object.fromEntries(
        Object.keys(catalog).map((key) => [key, tools.includes(key as keyof typeof catalog)]),
      ),
    };
  },
};
