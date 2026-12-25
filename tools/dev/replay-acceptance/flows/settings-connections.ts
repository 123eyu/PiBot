import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

// Use a seeded test copy. No connections are installed, enabled or granted, and no key is loaded.
const dom = `
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const scrub = text => (text ?? "").replace(/\\s+/g, " ").trim().replace(/^＋ */, "");
  const controlLabel = el => {
    const label = el.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll("input, textarea, select").forEach(control => control.remove());
    return label?.textContent;
  };
  const labels = el => [el.getAttribute("aria-label"), el.getAttribute("placeholder"),
    document.getElementById(el.getAttribute("aria-labelledby"))?.textContent,
    controlLabel(el), el.innerText].map(scrub);
  const matches = (el, names, prefix) => labels(el).some(text =>
    names.some(name => text === name || (prefix && text.startsWith(name + " "))));
  const find = (selector, names, prefix = false) => [...document.querySelectorAll(selector)]
    .filter(visible).find(el => matches(el, names, prefix));
  const fieldset = names => [...document.querySelectorAll("fieldset")].filter(visible).find(el =>
    names.includes(scrub(el.querySelector(":scope > legend")?.textContent)));
  const set = (el, value) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
`;

export default async function settingsConnections(
  page: Page,
  step: FlowStepFn,
  _env: FlowScriptEnv,
) {
  const json = JSON.stringify;
  const labels = (key: string, vars?: Record<string, string | number>) =>
    json(page.texts(key, vars));
  const evaluate = <T>(body: string) => page.eval<T>(`(() => { ${dom} ${body} })()`);
  const assert = async (condition: string, error: string) => {
    if (!(await evaluate<boolean>(`return Boolean(${condition});`))) throw new Error(error);
  };
  const wait = async (condition: string, error: string, attempts = 45) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await evaluate<boolean>(`return Boolean(${condition});`)) return;
      await page.settle(150);
    }
    throw new Error(error);
  };
  const click = async (
    key: string,
    selector = "button,[role=tab],[role=menuitem],summary",
    prefix = false,
  ) => {
    await assert(
      `(() => {
      const el = find(${json(selector)}, ${labels(key)}, ${prefix});
      if (!el || el.matches(":disabled")) return false;
      el.scrollIntoView({block:"center"}); el.click(); return true;
    })()`,
      `Control unavailable: ${key}`,
    );
    await page.settle();
  };
  const section = async (name: string) => {
    const button = `[data-settings-section="${name}"]`;
    const active = `document.querySelector(${json(`${button}[aria-current="page"]`)})`;
    if (!(await evaluate<boolean>(`return Boolean(${active});`))) await page.pointer(button);
    await wait(active, `Settings section did not open: ${name}`);
  };
  const subpage = "dialog[data-settings-screen][open] [data-settings-subpage]:not([hidden])";
  const back = (name: string) => click(`settings.${name}`, `${subpage} button`);
  const chooseRadio = async (key: string, value: string) => {
    const field = `fieldset(${labels(key)})`;
    await wait(`${field} && !${field}.matches(":disabled")`, `Radio group unavailable: ${key}`);
    await assert(
      `(() => {
      const option = [...(${field}?.querySelectorAll('input[type=radio]') ?? [])].find(el => el.value === ${json(value)});
      if (!option || option.matches(":disabled")) return false;
      option.click(); return true;
    })()`,
      `Radio unavailable: ${key}=${value}`,
    );
    await wait(
      `${field}?.querySelector('input:checked')?.value === ${json(value)}`,
      `Radio not selected: ${key}=${value}`,
    );
  };
  const fieldSelector = (key: string) => `find("input, textarea", ${labels(key)})`;
  const value = (key: string) => evaluate<string>(`return ${fieldSelector(key)}.value;`);
  const fill = async (key: string, next: string, blur = false) => {
    const field = fieldSelector(key);
    await wait(`${field} && !${field}.disabled`, `Field unavailable: ${key}`);
    await assert(
      `(() => {
      const el = ${field};
      if (!el || el.disabled) return false;
      set(el, ${json(next)});
      if (${blur}) el.blur();
      return true;
    })()`,
      `Field unavailable: ${key}`,
    );
    await page.settle();
  };
  const status = (key: string) =>
    `find('[role="switch"]', ${labels(key)})?.getAttribute("aria-checked")`;
  const dismissSettings = async () => {
    await click("setup.close", "dialog[data-settings-screen] button");
    await wait(
      `!document.querySelector("dialog[data-settings-screen][open]")`,
      "Settings stayed open",
    );
  };

  await page.waitForApp();
  for (let index = 0; index < 3; index++) await page.key("Escape");
  await step("open-settings", async () => {
    await page.pointer("[data-settings-trigger]");
    await wait(
      `Boolean(document.querySelector('dialog[data-settings-screen][open]')) && !document.querySelector('dialog[data-settings-screen]').getAnimations().some(animation => animation.playState === "running")`,
      "Settings opening animation did not settle",
    );
    await section("general");
    await wait(
      'visible(document.querySelector("#settings-language")) && visible(document.querySelector("#settings-theme"))',
      "General preference rows missing",
    );
  });
  if (!(await page.eval(`!!document.querySelector("dialog[data-settings-screen][open]")`))) return;

  await step("general-language", async () => {
    const before = await evaluate<string>(
      `return document.querySelector("#settings-language input:checked")?.value;`,
    );
    if (!before) throw new Error("Cannot read the current language");
    try {
      for (const [option, lang] of [
        ["en", "en"],
        ["zh", "zh-CN"],
        ["system", undefined],
      ] as const) {
        await chooseRadio("language.label", option);
        if (lang)
          await wait(`document.documentElement.lang === ${json(lang)}`, "Language was not applied");
      }
    } finally {
      await chooseRadio("language.label", before);
    }
  });
  await step("general-appearance", async () => {
    const before = await evaluate<string>(
      `return document.querySelector("#settings-theme input:checked")?.value;`,
    );
    if (!before) throw new Error("Cannot read the current appearance");
    try {
      for (const option of ["dark", "light", "system"]) {
        await chooseRadio("theme.label", option);
        if (option !== "system")
          await wait(
            `document.documentElement.dataset.theme === ${json(option)}`,
            "Appearance was not applied",
          );
      }
    } finally {
      await chooseRadio("theme.label", before);
    }
  });

  await step("data-network-proxy-validation", async () => {
    await section("dataNetwork");
    await page.waitFor("network.enabled");
    await click("settings.proxy.expand");
    await wait(
      `${status("network.enabled")} !== null && ${status("network.enabled")} !== undefined`,
      "Proxy switch unavailable",
    );
    if ((await evaluate<string>(`return ${status("network.enabled")};`)) === "true")
      return "Fixture proxy is on; left enabled.";
    const before = await value("network.address");
    try {
      await fill("network.address", "not a url");
      await click("network.enabled", '[role="switch"]');
      await page.waitFor("network.invalid");
      await assert(`${status("network.enabled")} === "false"`, "Invalid proxy was enabled");
      await assert(
        `find("button", ${labels("network.test")})?.disabled`,
        "Proxy test should stay disabled",
      );
    } finally {
      await fill("network.address", before, true);
    }
  });
  await step("data-network-background-limit", async () => {
    const select = 'document.querySelector("#settings-background-limit select")';
    await wait(`visible(${select}) && !${select}.disabled`, "Background time limit unavailable");
    const before = await evaluate<string>(`return ${select}.value;`);
    await evaluate(`set(${select}, "custom");`);
    await wait(
      `visible(${fieldSelector("settings.backgroundCustom")})`,
      "Custom time limit unavailable",
    );
    const minutes = await value("settings.backgroundCustom");
    try {
      for (const invalid of ["20", "1441"]) {
        await fill("settings.backgroundCustom", invalid, true);
        await page.waitFor("settings.backgroundLimitInvalid");
      }
    } finally {
      await fill("settings.backgroundCustom", minutes, true);
      await evaluate(`set(${select}, ${json(before)});`);
    }
  });
  await step("data-network-cleanup-validation", async () => {
    const before = await value("settings.runCleanupDays");
    try {
      await fill("settings.runCleanupDays", "0");
      await page.waitFor("settings.runCleanupInvalid");
    } finally {
      await fill("settings.runCleanupDays", before);
    }
  });

  await step("models-providers", async () => {
    await section("models");
    await click("settings.modelCatalog");
    await page.waitFor("models.search");
    for (const group of ["all", "common", "fast", "subscription", "local", "other"]) {
      await click(`models.groupShort.${group}`, `${subpage} fieldset button`);
      await assert(
        `!!document.querySelector('${subpage} button[aria-pressed] strong')`,
        `Empty catalog group: ${group}`,
      );
    }
    await fill("models.search", "olla");
    await page.waitFor("Ollama");
    await assert(
      `[...document.querySelectorAll('button[aria-pressed] strong')].filter(visible).every(el => /olla/i.test(el.textContent))`,
      "Provider search did not filter tiles",
    );
    await back("models");
  });
  await step("models-search-service-options", async () => {
    await click("search.provider", "dialog[data-settings-screen] main button", true);
    for (const provider of ["keyless", "brave", "tavily", "searxng"])
      await page.waitFor(`search.${provider}`);
    await page.waitFor("search.detail.keyless");
    await assert(
      `[...document.querySelectorAll('input[type="password"]')].filter(visible).every(input => !input.value)`,
      "A stored search key was revealed",
    );
  });

  await step("memory-about-you", async () => {
    await assert(
      `!find("dialog nav button", ${labels("memorySettings.title")})`,
      "Memory is still a Settings category",
    );
    await dismissSettings();
    await page.pointer("[data-app-menu-trigger]");
    await click("appMenu.aboutYou");
    await wait(
      `visible(document.querySelector('dialog[open][data-app-dialog="about-you"] [data-memory-scope="user"][data-memory-owner="user"]'))`,
      "About You did not open the user memory scope",
    );
  });
  await step("memory-export", async () => {
    await click("memorySettings.moreMenu");
    await page.eval(`(() => {
      const click = HTMLAnchorElement.prototype.click;
      window.__memoryExport = {downloaded:false, restore: () => HTMLAnchorElement.prototype.click = click};
      HTMLAnchorElement.prototype.click = function() {
        if (this.download === "pibot-memory-user.md" && this.href.startsWith("blob:")) {
          window.__memoryExport.downloaded = true;
          return;
        }
        click.call(this);
      };
    })()`);
    try {
      await click("memorySettings.export");
      await wait(
        "window.__memoryExport.downloaded",
        "User memory export did not generate a Markdown download",
      );
    } finally {
      await page.eval("window.__memoryExport.restore(); delete window.__memoryExport;");
    }
    await page.key("Escape");
  });

  await step("permissions-domain-allowlist", async () => {
    await page.pointer("[data-settings-trigger]");
    await section("permissions");
    await click("permissions.network", "dialog[data-settings-screen] main button", true);
    await page.waitFor("permissions.allowNetwork");
    const before = await evaluate<string>(`return ${status("permissions.allowNetwork")};`);
    if (!before) throw new Error("Command network switch unavailable");
    const domainCountLabel = labels("permissions.domainsCount", { count: 0 });
    await assert(
      `(() => {
      const prefixes = ${domainCountLabel}.map(text => text.split(" · ")[0]);
      const row = find(${json(`${subpage} button`)}, prefixes, true);
      if (!row) return false;
      row.click(); return true;
    })()`,
      "Allowed websites page missing",
    );
    await page.waitFor("permissions.domain");
    for (const invalid of ["not a domain!", "https://example.com/path"]) {
      await fill("permissions.domain", invalid);
      await click("permissions.addDomain");
      await page.waitFor("permissions.domainInvalid");
    }
    const domain = "regression.example.com";
    const remove = `find("button", ${labels("permissions.removeDomain", { domain })})`;
    if (await evaluate<boolean>(`return Boolean(${remove});`))
      throw new Error("Domain fixture already exists");
    try {
      await fill("permissions.domain", domain);
      await click("permissions.addDomain");
      await wait(remove, "Allowed website was not added");
    } finally {
      await evaluate(`${remove}?.click();`);
      await wait(`!${remove}`, "Allowed website was not removed");
    }
    await back("permissions");
    await click("permissions.network", "dialog[data-settings-screen] main button", true);
    await assert(
      `${status("permissions.allowNetwork")} === ${json(before)}`,
      "Network access changed during allowlist editing",
    );
    await back("permissions");
  });
  await step("permissions-docker-confirm", async () => {
    await click("permissions.advanced", "dialog[data-settings-screen] main button", true);
    const before = await evaluate<string>(
      `return fieldset(${labels("docker.title")})?.querySelector("input:checked")?.value;`,
    );
    if (!before) throw new Error("Docker settings unavailable");
    if (before !== "disabled") return "Fixture Docker runtime is already enabled; left unchanged.";
    await chooseRadio("docker.title", "desktop");
    await page.waitFor("docker.confirm");
    await click("common.cancel");
    await assert(
      `fieldset(${labels("docker.title")})?.querySelector("input:checked")?.value === "disabled"`,
      "Cancelled Docker runtime stayed selected",
    );
  });
  await step("permissions-command-path-validation", async () => {
    try {
      await assert(
        `(() => {
          const label = [...document.querySelectorAll(${json(`${subpage} strong > span`)})].find(el =>
            visible(el) && ${labels("permissions.paths")}.includes(scrub(el.textContent)));
          const edit = [...(label?.closest("strong")?.parentElement?.parentElement?.querySelectorAll('button[aria-expanded]') ?? [])]
            .find(el => ${labels("permissions.edit")}.includes(scrub(el.innerText)));
          if (!edit || edit.disabled) return false;
          edit.click(); return true;
        })()`,
        "Search path editor control is missing",
      );
      await wait(
        `visible(${fieldSelector("permissions.paths")})`,
        "Search path editor did not open",
      );
      const before = await value("permissions.paths");
      try {
        await fill("permissions.paths", "relative/bin");
        await evaluate(`${fieldSelector("permissions.paths")}.blur();`);
        await page.waitFor("permissions.pathsInvalid");
      } finally {
        await fill("permissions.paths", before, true);
      }
      const pathWarning = `find('${subpage} [role="alert"]', ${labels("permissions.pathsInvalid")})`;
      await wait(`!${pathWarning}`, "The warning stayed after restoring the saved path list");
    } finally {
      await back("permissions");
    }
  });
  await step("permissions-account-form", async () => {
    await click("credentials.title", "dialog[data-settings-screen] main button", true);
    const add = `find(${json(`${subpage} button`)}, ${labels("credentials.add")})`;
    const platform = await page.eval<string>("window.pibot?.platform ?? 'other'");
    const os = ["darwin", "win32", "linux"].includes(platform) ? platform : "other";
    const unavailable = `find(${json(`${subpage} [role="alert"] strong`)}, ${labels(`keychain.error.title.${os}`)})`;
    await wait(
      `(${add} && !${add}.disabled) || (${add}?.disabled && ${unavailable})`,
      "Saved account storage did not settle",
      180,
    );
    if (await evaluate<boolean>(`return Boolean(${add}?.disabled);`))
      return "Protected storage unavailable; Add account is disabled with the system-storage explanation.";
    await click("credentials.add", `${subpage} button`);
    await page.waitFor("credentials.bots");
    await click("credentials.cancel", `${subpage} button`);
  });

  await step("computer-page", async () => {
    await section("computer");
    for (const key of [
      "computerUse.blocklist.title",
      "computerUse.blocklist.always",
      "computerUse.blocklist.mine",
    ])
      await page.waitFor(key);
    await click("computerUse.blocklist.add");
    await fill("computerUse.picker.search", "zzzz-no-such-app");
    await page.waitFor("computerUse.picker.noMatch", 12_000);
    await page.key("Escape");
    await assert(
      `!${fieldSelector("computerUse.picker.search")}`,
      "Application picker stayed open",
    );
  });
  await step("routines-settings", async () => {
    await section("routines");
    await page.waitFor("routines.missed");
    await click("routines.missed", 'button[aria-haspopup="listbox"]');
    for (const policy of ["catchup", "skip", "ask"])
      await assert(
        `!!find('[role="option"]', ${labels(`routines.missed.${policy}`)})`,
        `Missing routine policy: ${policy}`,
      );
    await page.key("Escape");
    const before = await evaluate<string>(`return ${status("routines.awayRule")};`);
    if (!before) throw new Error("Pause-when-away is unavailable");
    try {
      await click("routines.awayRule", '[role="switch"]');
      await wait(
        `${status("routines.awayRule")} === ${json(before === "true" ? "false" : "true")}`,
        "Pause-when-away did not update",
      );
    } finally {
      if ((await evaluate<string>(`return ${status("routines.awayRule")};`)) !== before)
        await click("routines.awayRule", '[role="switch"]');
      await wait(
        `${status("routines.awayRule")} === ${json(before)}`,
        "Pause-when-away was not restored",
      );
    }
  });
  await step("remote-off", async () => {
    await section("remote");
    await page.waitFor("remote.enabled");
    await assert(`${status("remote.enabled")} === "false"`, "Seeded remote access is on");
    await page.waitFor("remote.status.off");
    await click("settings.remotePrivacy", "dialog[data-settings-screen] main button");
    await page.waitFor("remote.stun.inactive");
    await back("remote");
    await click("settings.remoteAdvanced", "dialog[data-settings-screen] main button", true);
    const relay = `fieldset(${labels("remote.relay")})`;
    await assert(
      `${relay}?.querySelector("input:checked")?.value === "official"`,
      "Fixture relay is not official",
    );
    try {
      await chooseRadio("remote.relay", "custom");
      await page.waitFor("remote.address");
    } finally {
      await chooseRadio("remote.relay", "official");
    }
    await back("remote");
    await assert(
      `${status("remote.enabled")} === "false"`,
      "Remote access was enabled unexpectedly",
    );
  });

  const tab = async (id: string) => {
    const selector = `([...document.querySelectorAll('button[role="tab"]')].filter(visible).find(tab =>
      ${labels(`connections.tab.${id}`)}.includes(scrub([...tab.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(" ")))))`;
    await assert(
      `(() => {
      const tab = ${selector};
      if (!tab) return false;
      tab.click(); return true;
    })()`,
      `Connections tab unavailable: ${id}`,
    );
    await wait(
      `${selector}?.getAttribute("aria-selected") === "true"`,
      `Connections tab inactive: ${id}`,
    );
  };
  await step("connections-tabs", async () => {
    await dismissSettings();
    await page.pointer("[data-connectors-trigger]");
    await page.waitFor("connections.subtitle");
    for (const id of ["apps", "mcp", "skills", "knowledge"]) await tab(id);
    await tab("apps");
    for (const key of [
      "builtinApps.calendar.name",
      "builtinApps.contacts.name",
      "connections.library.open",
    ])
      await page.waitFor(key);
    if (await page.has("connectors.available"))
      throw new Error("Removed online catalog is visible");
  });
  await step("connections-add-menu", async () => {
    await click("connections.add", 'button[aria-haspopup="menu"]');
    for (const id of ["bringOver", "mcp", "plugin", "skill"])
      await assert(
        `!!find('[role="menuitem"]', ${labels(`connections.add.${id}`)}, true)`,
        `Add menu option absent: ${id}`,
      );
    await page.key("Escape");
  });
  await step("connections-bring-over-empty", async () => {
    await tab("skills");
    if (await page.has("connections.empty.look")) await page.waitFor("connections.empty.body");
  });
  await step("connections-secrets-form", async () => {
    await tab("apps");
    await click("connections.add", 'button[aria-haspopup="menu"]');
    await click("connections.tokens.title", '[role="menuitem"]');
    await page.waitFor("connectors.secrets.subtitle");
    await click("connectors.secrets.new", "dialog[open] button", true);
    await fill("connectors.secrets.name", "bad name");
    await assert(
      `find('dialog[open] button', ${labels("connectors.secrets.save")})?.disabled`,
      "Invalid token name could be saved",
    );
    await click("connectors.secrets.cancel", "dialog[open] button");
    await click("connections.tokens.done", "dialog[open] button");
  });
  await step("connections-import-preview", async () => {
    const openImport = async () => {
      await click("connections.add", 'button[aria-haspopup="menu"]');
      await click("connections.add.plugin", '[role="menuitem"]', true);
      await page.waitFor("connectors.json");
    };
    const importButton = `find('dialog[open] button', ${labels("connections.drawer.importOnly")})`;
    await openImport();
    await fill("connectors.json", '{"mcpServers": {broken');
    await click("connectors.preview", "dialog[open] button");
    await page.waitFor("connectors.paste.error.json");
    await fill(
      "connectors.json",
      JSON.stringify({ mcpServers: { "regression-echo": { command: "echo", args: ["hello"] } } }),
    );
    await click("connectors.preview", "dialog[open] button");
    await page.waitFor("regression-echo");
    await page.waitFor("connections.drawer.status.unconnected");
    await assert(`!!${importButton}`, "Preview no longer offers import without enabling");
    await click("common.cancel", "dialog[open] button");
    await openImport();
    // The classifier treats system utilities as sensitive even with a non-mutating argument.
    await fill(
      "connectors.json",
      JSON.stringify({
        mcpServers: {
          "regression-sensitive-preview-only": { command: "systemctl", args: ["--version"] },
        },
      }),
    );
    await click("connectors.preview", "dialog[open] button");
    await page.waitFor("connectors.commandDangerous");
    await click("common.cancel", "dialog[open] button");
  });
}
