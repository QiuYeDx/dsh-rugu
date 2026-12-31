<div align="center">

**简体中文** · [English](https://github.com/QiuYeDx/dsh-rugu/blob/main/README.en.md) · [繁體中文](https://github.com/QiuYeDx/dsh-rugu/blob/main/README.zh-TW.md) · [日本語](https://github.com/QiuYeDx/dsh-rugu/blob/main/README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/QiuYeDx/dsh-rugu/main/packages/dsh/assets/banner-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/QiuYeDx/dsh-rugu/main/packages/dsh/assets/banner-light.webp">
  <img src="https://raw.githubusercontent.com/QiuYeDx/dsh-rugu/main/packages/dsh/assets/banner-light.webp" width="720" alt="如故 · dsh-rugu — DeepSeek Harness 的人设记忆插件与记忆星图">
</picture>

[![npm](https://img.shields.io/npm/v/dsh-rugu?color=cb3837)](https://www.npmjs.com/package/dsh-rugu)
<a href="https://github.com/QiuYeDx/dsh-rugu/blob/main/packages/dsh/package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.16-43853d" alt="Node.js ≥ 22.16"></a>
<a href="https://github.com/QiuYeDx/dsh-rugu/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-4774a5" alt="MIT"></a>
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/qiuyedx/dsh-rugu)

[快速开始](#快速开始) · [工作原理](#工作原理) · [隐私与花费](#隐私与花费) · [接入 QQ](#接入-qq) · [更新日志](https://github.com/QiuYeDx/dsh-rugu/blob/main/CHANGELOG.md) · [交流与反馈](#交流与反馈)

</div>

**如故（`dsh-rugu`）为 DeepSeek Harness（DSH）里的同一个角色保留一份长期记忆。** 每个会话仍然独立。换个窗口，甚至从 QQ 回到桌面，角色也能想起一件事是谁说的、当时在哪儿、还有谁在场。

> **周一 · QQ 群**　「周六的读书会改到下午三点，地点还是老书店。」<br>
> **周五 · DSH 桌面**　「明天读书会几点来着？」<br>
> **可能的回答**　「下午三点。周一群里改过时间，地方没变，还是老书店。」

如故目前处于**公开测试阶段**。只用 DSH 桌面就能开始，不需要 QQ、独立显卡或向量服务。

## 快速开始

### 1. 安装插件

在 DSH 的「插件」页添加 `dsh-rugu`，或在终端执行以下命令。两种方式任选其一，安装后重启 DSH。

```bash
dsh plugin --profile desktop add dsh-rugu
```

插件需要 Node.js ≥ 22.16，DSH 桌面版自带运行环境。请避免同时安装 `dsh-persona-memory`，两个插件会冲突。

### 2. 完成首次设置

打开 **DSH → 设置 → 如故**。阅读数据说明并勾选「我知道了」，设置角色和称呼，确认后台模型与嵌入选项，最后完成向导。角色信息可以留空，QQ 可以跳过。**向导完成前不会记录对话。**

第一次试用可以把嵌入设为「先不用」。后台整理默认跟随 DSH 选中的提供商和模型。只有点「试一下」才会发送测试请求，可能[产生费用](#隐私与花费)。

### 3. 新建对话，选对预设

在 DSH 新建任务，**发送第一条消息前**，将「Agent 预设」切换为 **「人设聊天」**。如果在向导里改过名字，选择你起的名字。

「标准模式」、DSH 自带的「聊天模式」和已有对话都不会读写如故记忆。建议保留 DSH 的默认预设，避免把编程等任务也记进来。

### 确认记忆生效了

| 操作 | 发送的消息 |
| --- | --- |
| 在「人设聊天」里明确要求记录，等角色确认 | 记一下，我给新望远镜取名叫「薄荷糖」。 |
| 用同一预设**另开一个对话** | 我给新望远镜取了什么名字？ |

能答出「薄荷糖」，就验证了跨会话回想。明确要求记录的内容可以当场写入，普通聊天会分批整理。

<details>
<summary>没有想起来？按顺序检查这几项</summary>

1. 两个对话都要用如故的预设新建。名称后有「还没设置好」时，先完成向导。
2. 打开如故首页，检查「入口 → DSH 桌面」是否显示「在记」，再到「场合」确认记录已开启。
3. 到「设置 → 模型」测试后台模型。若首页提示某个对话暂停，去「设置 → 诊断」查看原因并恢复。更多排查步骤在「帮助」里。

</details>

## 工作原理

| 环节 | 如故做了什么 |
| --- | --- |
| 记录来源 | 保留原话、说话人、时间、场合和在场者。查看一条事实时，可以在原文保留期内回到对话核对。 |
| 跟进近况 | 工作记忆跟踪最近的对话、承诺和未完成的事，换个入口也能接着聊。 |
| 回想往事 | 回复前按字面、人物与事件、时间、在场者检索。启用嵌入后，还能按语义匹配。 |
| 判断能说多少 | 结合当前听众、消息来源、敏感程度和场合规则，判断哪些细节适合提起。 |
| 夜间整理 | 对照原话纠错，更新人物印象和事件脉络，积累角色使用工具时学到的经验。 |

角色也能主动调用四个工具。`memory_note` 记下一件事，`memory_recall` 查找往事，`memory_look` 按结果标记或时间段展开细节，`memory_fix` 纠正错误。详见[记忆链路图解](https://github.com/QiuYeDx/dsh-rugu/blob/main/docs/图解.md)。

在仅限主人访问的管理页里，可以通过星图浏览记忆，在「记忆」中修改或撤销一条事实，在「记忆 → 人物」里合并或拆分身份。换电脑用「设置 → 备份」里的 `.pmpack` 备份包，批量编辑记忆用「设置 → 导入导出」。

## 隐私与花费

**本机保存的内容。** 默认数据目录是 `~/.dsh/persona-memory/`，卸载插件会保留数据。原话默认保存两年，到期后提炼出的事实和经历仍会保留。在「场合」里关掉一个群或对话后，如故在这里不再记录或回想。已有记忆仍可在「记忆」里隐藏、忘掉或彻底删除。

**模型能看到的内容。** 回想出的内容可能进入聊天模型的上下文。后台整理会把对话片段发给所选服务商。模型可能误判哪些事可以转述，涉及敏感信息时，请提前关闭相关场合的记录，避免只靠口头叮嘱保密。

**提炼没成功怎么办？** 在如故的「设置 → 诊断」查看格式异常的段数。原话保留时，如故会自动重试。确认提炼模型已可用后，也可以先提前试 1 段，检查结果再补一小批。补整理会把原话和相关背景交给当时用于提炼的模型，可能计费。

**费用从哪里来。** 后台模型通过 DSH 调用，默认有每日上限，可在「设置 → 花费」查看用量。切换 DSH 默认模型后，后续后台任务会把需要整理的内容交给新提供商。可以在「设置 → 后台模型」固定模型、为第一眼或提炼单独指定模型，或停用后台模型。升级会保留原来明确指定的模型与回退策略。想取消这些例外，选择「全部跟随 DSH」。停用后仍可记录和检索原话，自动提炼会暂停。详见[花费与预算](https://github.com/QiuYeDx/dsh-rugu/blob/main/docs/花费.md)。

| 嵌入方式 | 适合的情况 | 数据与资源 |
| --- | --- | --- |
| 先不用 | 先试用，按原词查找 | 无需下载模型，换个说法可能找不到 |
| 本机 [Ollama](https://ollama.com/download) | 希望按意思查找，向量在本机计算 | 可用 CPU，在设置中下载 0.6B 或 4B 模型 |
| 外部服务 | 已有兼容 OpenAI 的 `/v1/embeddings` 接口 | 记忆文本会发给该服务，可能另行计费 |

<details>
<summary>本机资源占用参考</summary>

以下为作者在 16 GB 显存的 NVIDIA 显卡上测得的参考值。CPU 内存为估算值，实际占用取决于硬件和模型配置。

| 本机模型 | 模型文件 | 显存 | 使用 CPU 时的内存（估计） |
| --- | --- | --- | --- |
| 0.6B | 0.64 GB | 约 1.9 GB | 约 1 GB |
| 4B | 2.5 GB | 2.8–4.2 GB | 约 3 GB |

默认的自适应策略可以在显存紧张时切换到 CPU。向量索引常驻内存，记忆库和备份另占磁盘空间。作者使用六天后，含向量的库约 50 MB，本机备份约 55 MB。

</details>

## 接入 QQ

如故通过第三方桥接 [dsh-qq](https://github.com/h-D-ACE/dsh-qq) 读取消息。**接入前请告知参与者**，启用的群和私聊中所有人的发言都可能被记录，包括桥接里已有的近期消息。第三方桥接有封号风险，建议使用单独的账号。

1. 将桥接设为二代模式（`reserved2` 或 `simulation`），在首次设置或「设置 → 接入」中选择桥接目录。
2. 核对记录范围。向导默认勾选所有列出的群。桥接未设群白名单时，新加入的群也可能被记录。之后可在「场合」逐个调整。
3. 点击「看看要改什么…」，预览并应用记忆工具白名单补丁，然后彻底退出并重启 DSH。补丁可还原，QQ 端无需选择预设。

其他平台或桥接可参考[适配器开发指南](https://github.com/QiuYeDx/dsh-rugu/blob/main/docs/写适配器.md)。

## 升级

在 DSH 的「插件」页更新并重启。迁移旧库前，如故会创建并验证本机快照。首次启动可能稍慢，详情见[更新日志](https://github.com/QiuYeDx/dsh-rugu/blob/main/CHANGELOG.md)和[发行记录](https://github.com/QiuYeDx/dsh-rugu/releases)。

**旧版可能只能以只读方式打开新库。恢复快照会丢失快照之后新增的记忆。** 回退前请另外保存当前数据。

<details>
<summary>从 0.1.x 升级后的变化与回退步骤</summary>

升级后，带有「别外传」叮嘱的经历仍可被回想，模型会收到具体哪些细节不应转述的提示。对绝不能再提的内容，请使用「隐藏」或「忘掉」。

1. 在如故「设置 → 备份」里下载标有「升级数据之前」的备份包。
2. 退出 DSH，把 `~/.dsh/persona-memory/` 改名留存。安装 0.1.5，更早版本没有导入功能。
3. 启动 DSH，完成首次设置，在「设置 → 备份」导入刚才的备份包，选择「整体恢复」。

</details>

<details>
<summary>管理页与长会话优化一览</summary>

<p align="center">
  <a href="https://github.com/QiuYeDx/dsh-rugu/blob/main/CHANGELOG.md"><img src="https://raw.githubusercontent.com/QiuYeDx/dsh-rugu/main/packages/dsh/assets/update-021.webp" width="480" alt="管理页提速、长会话优化、后台整理与对话恢复。点击查看更新日志。"></a>
</p>

</details>

<details>
<summary>公开测试范围与设计参考</summary>

命令行安装和首次设置向导已在全新环境验证。Windows 上也已验证 DSH 重启、旧库升级和管理页自查。通过桌面版「插件」页安装、全新安装后的完整聊天与提炼、真实外部嵌入服务及新版 QQ 桥接仍需更多实测。各版本的兼容性记录见[更新日志](https://github.com/QiuYeDx/dsh-rugu/blob/main/CHANGELOG.md)。

如故在对照原文纠错、积累工具使用经验、对比有无记忆时的表现等方面，参考了 Anthropic 的《Components of agent memory》。项目独立开发，与 Anthropic 无隶属关系。

</details>

## 开发与贡献

[`rugu-core`](https://github.com/QiuYeDx/dsh-rugu/blob/main/packages/core/README.md) 实现与宿主无关的记忆核心，[`dsh-rugu`](https://github.com/QiuYeDx/dsh-rugu/blob/main/packages/dsh/package.json) 负责 DSH 集成、管理页和入口适配。欢迎提交复现用例、适配器和文档翻译。

在仓库根目录使用 Node.js ≥ 22.16 运行以下检查。

```bash
npm ci --ignore-scripts
npm test
npm run check
node scripts/gen-signatures.mjs --check
```

- **本地联调**　`node packages/dsh/scripts/install.mjs` 默认只预演，不修改 DSH。
- **实现与评测**　[模块与接口](https://github.com/QiuYeDx/dsh-rugu/blob/main/docs/实现/模块与接口.md) · [查询性能与复测](https://github.com/QiuYeDx/dsh-rugu/blob/main/docs/查询性能.md) · [有无记忆对比评测](https://github.com/QiuYeDx/dsh-rugu/blob/main/packages/core/test/eval/memory-eval.js)
- **维护文档**　修改根目录各语言的 README 后，运行 `npm run readme` 从简体中文版生成 npm 包说明。请勿直接编辑 `packages/dsh/README.md`。

## 交流与反馈

- [提交问题或建议](https://github.com/QiuYeDx/dsh-rugu/issues)时，请附上操作系统、DSH 和如故版本、复现步骤及预期结果。请用虚构对话复现，移除账号、聊天原文、密钥和本机路径。
- QQ 交流群 **1130276670**

[MIT 许可证](https://github.com/QiuYeDx/dsh-rugu/blob/main/LICENSE) · QiuYeDx
