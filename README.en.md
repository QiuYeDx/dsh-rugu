<div align="center">

[简体中文](README.md) · **English** · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/dsh/assets/icon.svg">
  <img src="packages/dsh/assets/icon-light.svg" width="88" alt="Rugu">
</picture>

# Rugu · 如故

**Long-term memory for DeepSeek Harness agents**

[![npm](https://img.shields.io/npm/v/dsh-rugu?color=cb3837)](https://www.npmjs.com/package/dsh-rugu)
<a href="packages/dsh/package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.16-43853d" alt="Node.js ≥ 22.16"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4774a5" alt="MIT"></a>
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/qiuyedx/dsh-rugu)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Privacy and costs](#privacy-and-costs) · [Connect QQ](#connect-qq) · [Changelog](CHANGELOG.md) · [Community](#community)

</div>

**Rugu (`dsh-rugu`) gives one agent a shared history across separate conversations.** An agent can pick up a thread from a QQ group when you open a new chat in DeepSeek Harness (DSH). It can recall who said what, where the conversation took place, and who else was there.

> **Monday · QQ group** “Saturday's book club has moved to 3 pm. Same bookstore.”<br>
> **Friday · DSH desktop** “What time is book club tomorrow?”<br>
> **Example reply** “3 pm. The group changed the time on Monday. We're still meeting at the bookstore.”

Rugu is in **public beta**. You can start with DSH desktop alone. QQ, a dedicated GPU, and an embedding service are all optional.

## Quick start

### 1. Install the plugin

Add `dsh-rugu` from the DSH Plugins page (插件), or run the following command. Restart DSH after installation.

```bash
dsh plugin --profile desktop add dsh-rugu
```

The plugin requires Node.js ≥ 22.16. DSH desktop bundles the runtime. Avoid installing `dsh-persona-memory` alongside Rugu because the two plugins conflict.

### 2. Finish setup

Open **Settings → Rugu** (设置 → 如故). Review the data notice, check 我知道了, and follow the wizard. You can leave the persona fields blank and skip QQ. **Recording starts only after you finish setup.**

For a first run, choose 先不用 to skip embeddings. The wizard tests the suggested background model with real requests that [may incur charges](#privacy-and-costs).

### 3. Start a new chat with the Rugu preset

Create a task in DSH. **Before sending the first message**, open Agent presets (Agent 预设) and select **人设聊天** (Persona Chat), or the name you chose during setup.

Existing chats and chats started with 标准模式 (Standard) or the built-in 聊天模式 (Chat) have no access to Rugu memory. Keep your usual default preset so coding sessions stay separate.

### Verify recall across chats

| Step | Message to send |
| --- | --- |
| Ask the agent to save a detail and wait for confirmation. | Please remember that I named my new telescope Peppermint. |
| Open **another chat** with the same preset. | What did I name my new telescope? |

If the answer is “Peppermint,” recall worked across sessions. The agent can save an explicit request immediately. Rugu processes ordinary conversation in batches.

<details>
<summary>What if the agent can't remember?</summary>

1. Check that both chats started with the Rugu preset. If its name ends in 还没设置好, finish the wizard first.
2. On the Rugu home page, look for 在记 (recording) under 入口 → DSH 桌面. Check that recording is enabled for the conversation under 场合.
3. Test the background model under 设置 → 模型. If the home page flags a paused conversation, open 设置 → 诊断 to investigate and resume it. See 帮助 for more troubleshooting steps.

</details>

## How it works

| Stage | What Rugu does |
| --- | --- |
| Capture | Records the original words, speaker, time, setting, and audience. You can trace a fact back to the message while the original is still available. |
| Working memory | Keeps recent exchanges, promises, and unfinished tasks in view across channels. |
| Recall | Finds relevant memories by wording, people and events, time, and who was present. Embeddings add semantic search. |
| Disclosure | Considers the source, current audience, sensitivity, and local rules when deciding which details to share. |
| Nightly review | Checks facts against original messages, revises impressions of people, connects events, and saves lessons from tool use. |

The agent can save a note with `memory_note`, search with `memory_recall`, inspect a result or time range with `memory_look`, and correct an error with `memory_fix`. See the [architecture diagrams](docs/图解.md) for the full flow.

The owner can explore the memory map (记忆 → 星图), edit or undo a correction (记忆), and merge or split identities (记忆 → 人物). To move data to another computer, use a `.pmpack` file from 设置 → 备份. For bulk edits, use 设置 → 导入导出.

## Privacy and costs

**Local storage.** Rugu keeps data in `~/.dsh/persona-memory/` by default. Uninstalling the plugin leaves that directory intact. Original messages expire after two years by default. Derived facts and experiences can remain. Switching off a conversation under 场合 stops both recording and recall there. To manage existing memories, use Hide, Forget, or Permanently Delete (隐藏、忘掉、彻底删除).

**What providers receive.** Recalled memories can enter the chat model's context. Background processing sends conversation excerpts to the selected provider. The model can misjudge what to share. For sensitive conversations, disable recording in advance instead of relying on a request for discretion.

**Billing.** Background calls go through DSH and have a daily limit by default. Check usage under 设置 → 花费. If the background model is misconfigured, Rugu may fall back to a more expensive chat model. Under 设置 → 模型 you can disable fallback or turn off the background model. With it off, you can still record and search messages, but automatic extraction pauses. See [costs and limits](docs/花费.md).

| Embedding option | When to use it | Trade-offs |
| --- | --- | --- |
| None (先不用) | Try Rugu without downloading a model | Rephrased queries may miss matches |
| Local [Ollama](https://ollama.com/download) | Search by meaning with local embeddings | Download a 0.6B or 4B model in settings. Both can run on CPU. |
| External service | Use an OpenAI-compatible `/v1/embeddings` endpoint | The service receives memory text and may bill separately. |

<details>
<summary>Local resource usage</summary>

The author measured GPU use on an NVIDIA card with 16 GB of VRAM. CPU memory figures are estimates. Usage varies by hardware and configuration.

| Local model | Download | VRAM | Estimated RAM on CPU |
| --- | --- | --- | --- |
| 0.6B | 0.64 GB | ~1.9 GB | ~1 GB |
| 4B | 2.5 GB | 2.8–4.2 GB | ~3 GB |

The default adaptive policy can switch to CPU when VRAM is scarce. The vector index stays in memory. After six days of use, the author's database took about 50 MB including vectors, plus 55 MB for local backups.

</details>

## Connect QQ

Rugu reads messages through [dsh-qq](https://github.com/h-D-ACE/dsh-qq), a third-party bridge. **Inform participants before connecting.** Rugu can record everyone's messages in enabled groups and private chats, including recent history already saved by the bridge. Third-party bridges carry a risk of account suspension. Use a separate account.

1. Enable second-generation mode (`reserved2` or `simulation`) in the bridge. Select its directory in the wizard or under 设置 → 接入.
2. Review the groups. The wizard selects all listed groups by default. If the bridge has no group allowlist, Rugu may also record groups you join later. Adjust individual conversations under 场合.
3. Select 看看要改什么… to preview and apply the reversible tool allowlist patch. Fully quit and restart DSH. QQ needs no preset selection.

For other platforms or bridges, see the [adapter guide](docs/写适配器.md).

## Upgrading

Update through the DSH Plugins page and restart. Rugu creates and verifies a local snapshot before migrating an older database. The first start may take longer. See the [changelog](CHANGELOG.md) and [releases](https://github.com/QiuYeDx/dsh-rugu/releases).

**Older versions may only open an upgraded database in read-only mode. Restoring a snapshot discards newer memories.** Keep a separate copy of current data before rolling back.

<details>
<summary>Changes and rollback after upgrading from 0.1.x</summary>

The agent can now recall an event even when someone asked it to keep part of the event private. The model receives a reminder about which details to withhold. Use 隐藏 or 忘掉 for anything it should never mention again.

1. Under 设置 → 备份, download the backup marked 升级数据之前.
2. Quit DSH and rename `~/.dsh/persona-memory/` to preserve the current data. Install 0.1.5, the first version with backup import.
3. Start DSH, complete setup, import the downloaded package under 设置 → 备份, and select 整体恢复 (full restore).

</details>

<details>
<summary>Beta coverage and design notes</summary>

The command-line installation and setup wizard have been tested in a clean environment. DSH restart, database migration, and the admin self-check have also been tested on Windows. More testing is welcome for installation from the desktop Plugins page, end-to-end recall on fresh installs, external embedding providers, and newer QQ bridges.

Rugu draws on Anthropic's *Components of agent memory* for ideas such as checking facts against sources, remembering lessons from tool use, and comparing behavior with and without memory. Rugu is an independent project with no affiliation to Anthropic.

</details>

## Development and contributions

[`rugu-core`](packages/core/README.md) implements host-independent memory. [`dsh-rugu`](packages/dsh/package.json) integrates it with DSH, the admin UI, and channel adapters. Reproducible examples, new adapters, and translations are welcome.

Run these commands from the repository root with Node.js ≥ 22.16.

```bash
npm ci --ignore-scripts
npm test
npm run check
node scripts/gen-signatures.mjs --check
```

- **Local testing** — `node packages/dsh/scripts/install.mjs` previews changes without modifying DSH by default.
- **Technical references** — [Modules and interfaces](docs/实现/模块与接口.md) · [Query benchmarks](docs/查询性能.md) · [Memory evaluation](packages/core/test/eval/memory-eval.js). Detailed guides and the admin UI are primarily in Simplified Chinese.
- **Documentation** — Keep the root READMEs in sync. Run `npm run readme` to generate the npm README from the Simplified Chinese README. Avoid editing `packages/dsh/README.md` directly.

## Community

[Open an issue](https://github.com/QiuYeDx/dsh-rugu/issues) with your OS, DSH and Rugu versions, steps to reproduce, and expected behavior. Use fictional conversations and remove account details, private messages, credentials, and local paths. You can also join the [QQ community](README.md#交流与反馈).

[MIT License](LICENSE) · QiuYeDx
