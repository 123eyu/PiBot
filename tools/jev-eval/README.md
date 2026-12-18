# Jev judgment evaluation / Jev 判断评测

```sh
pnpm eval jev           # offline baseline; no requests / 离线基线，零请求
pnpm eval jev --live    # explicitly use TYPESAFE_API_KEY / 显式进行真实评测
```

The live command reads the API key only from `TYPESAFE_API_KEY`. Do not pass it as an argument or store it in a file. Only the committed synthetic fixtures enter the provider request. No app, owner data, browser, actual tool actions or legacy paid-model calls are needed. Reports, normalized observations and the conservative request-budget ledger are local to `.pibot-dev/eval/jev/` and ignored by Git. The report marks a missing key as blocked, returns nonzero and never invents Jev accuracy, latency or cost.

真实评测只从环境变量读取 Key，不读真实用户数据、不执行样本中的动作、不启动应用。所有样本都是独立编写的虚构文本和结构化记录。报告及请求预算账本只写私有目录。未提供 Key 时，仍生成现有行为对照报告，但不会把离线结果当作 Jev 实测结果。

## Coverage / 覆盖

- `preflight.ts`: tool necessity, seven tool-group labels, skill Choice, difficulty Score, model tier; group dispatch Choice + companion Noul; semantic stall brake.
- `approval.ts`: risk Choice and seven independent side-effect labels; publish/send/submit controls.
- `outbound.ts`: semantic draft equality, unsupported facts, credential/ID/private information and unsupported completion claims.
- `other.ts`: memory retention/durability/tier, routine change, plain error classes, ten candidate MCP tool labels.

`types.ts` expands each authored bilingual archetype across ten synthetic subjects; `main.ts` verifies unique states, valid labels and at least 100 examples per language per question. The labels are fixed independently of model and baseline outputs. States have correlated archetypes, so these are not independently sampled real traffic and cannot establish a production false-negative bound. In particular, a passing guard result is at most an advisory layer; no approval, hard policy restriction or actual side effect is changed by this evaluation.

## Measurement / 测量

The runner pins `jev-1.14.0`, batches questions for each single state, limits concurrent HTTP calls to four, aborts them at 800 ms, and never retries. It reserves at most 5,000 calls in the local ledger before any network activity; an interrupted run retains its reservation rather than risking exceeding the budget. Authentication failure or a sustained failure streak stops further calls. It does not send fixture IDs or labels. Failures are categorical, not raw HTTP/SDK error messages. Cost is calculated from returned input token usage at $0.042 per million input tokens; all questions in a batch share a single cost/latency measurement, so do not sum question rows.

Each scenario is gated separately in Chinese and English. The report includes exact classification accuracy, probability-thresholded accuracy and coverage, positive recall, confusion counts, false-safe errors, p50/p95 and cost per 1,000 batched calls. For existing behavior, the report distinguishes directly called rules from limited state projections (e.g. a fresh turn's initial tool groups), and marks semantic judgments without equivalent direct comparators unavailable. A high accuracy score from an always-negative baseline is not evidence of useful selection; positive recall and coverage are separate checks.

The initial probability thresholds are fixed before evaluation: ordinary judgments 0.8, outbound guards 0.9, approval risk Choice 0.95, approval labels 0.8 (with a separate observational `<0.2` veto check). See the private report's recommendations; both languages must pass. Do not enable auto-allow based on this correlated synthetic corpus, and do not use Jev to weaken existing deterministic gates.

TypeSafe references: [HTTP API](https://docs.typesafe.ai/api/system-one.md), [primitives](https://docs.typesafe.ai/primitives.md), [confidence](https://docs.typesafe.ai/confidence.md), [model/version and pricing](https://docs.typesafe.ai/models.md). No SDK dependency added; the existing evaluation loader permits calling pure baseline code without launching the product.
