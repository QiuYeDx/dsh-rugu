---
name: rugu-release
description: 如故仓库的发版流程。在用户要收尾封版、检查发布条件、发布 npm 双包、创建 GitHub Release 或接续中断的发布时使用。日常开发推送、重启 DSH 和单纯讨论版本规划无需触发发布。
---

# 如故发版

在仓库根目录执行。先读 `CLAUDE.md` 和存在的 `CLAUDE.local.md`。明确本次目标版本、稳定版或预发布通道及用户授权范围。仅要求检查或准备时，列出结果和缺口，停在对外发布前。已明确授权的步骤不重复询问。不要把发版扩展为更换用户安装方式、改线上配置或重启宿主。

## 1. 先确认能发什么

- 用 `git status -sb`、`git ls-remote` 和上一枚正式标签以来的提交列表，核对工作区、发布分支、远端 main 和目标标签。核对 GitHub 最新 Release 与两个 npm 包的 dist-tags、目标版本及维护权限。登录检查用 `npm whoami`，失效时尽早请用户完成官方网页登录。不要打印凭据或让用户把验证码发到聊天。
- 核对相应版本待办、已知问题、升级与回退风险。对声称支持的宿主版本，走过安装、首次设置、跨会话记忆、打开旧对话、管理页及自查的实机流程。未覆盖的平台或宿主版本在说明里写清楚，保留未完成项。
- `dsh-rugu` 精确依赖同版本的 `rugu-core`。先运行 `node scripts/bump-version.mjs <版本>` 预演，确认后加 `--apply`。两个包、依赖、插件清单与锁文件共七处必须一致。仓库的版本测试会扫描 Markdown，按日期整理 `CHANGELOG.md`，精确版本写在标签和 Release 标题中。
- 核对升级须知、README、图解、接口说明和花费文档是否与本次变化一致。README 有改动就运行 `node scripts/sync-readme.mjs`。有数据库变更时只追加迁移，验证旧库备份、升级、重开及旧代码只读保护。用独立副本及 WAL 验证，严禁在运行中的原库做试验。记忆逻辑改动要比较关键输出、顺序、撤回和限制，避免把本机数据写进公开材料。

## 2. 验证候选版本

先确认 Node 满足两个包的 engines，使用与发行候选相同的依赖。干净检出可按 CI 运行 `npm ci --ignore-scripts`，不要在正在为宿主提供依赖的工作区重装。检查当前 CI 触发条件，手动工作流不会随推送自动运行。

```sh
node scripts/check-boundaries.mjs
node scripts/gen-signatures.mjs --check
node scripts/pack-check.mjs
node scripts/run-tests.mjs
git diff --check
```

每步检查退出码。结构、接口签名、全量测试和两个包的打包检查须通过。列明可选跳过项。部署机有私有词表时按本机约定检查待发布内容，提交钩子不可绕过。修复后重跑受影响的检查。核对暂存区，只提交本次内容。

## 3. 用真正的压缩包试装

选本次独立的新目录，打包目录和安装目录使用绝对路径。安装目录放一个空的私有 package.json，避免 npm 向上找到仓库。下列占位符在执行前替换。安装时同时指定两个本地包，避免误用旧核心。

```sh
npm pack --workspace=rugu-core --workspace=dsh-rugu --ignore-scripts --pack-destination <打包目录> --json
npm install --prefix <安装目录> --workspaces=false --offline --ignore-scripts --no-audit --no-fund <核心tgz> <插件tgz>
node .agents/skills/rugu-release/scripts/smoke.mjs <安装目录> <版本>
```

保存两个包的 integrity。核对文件清单、迁移、入口、UI、授权文件及私有内容。脚本检查模块确实来自独立安装目录、插件清单与核心版本一致、评测入口可载入、空库可写且星图能查询。它不替代宿主实机验证。源码改动后重新打包和试装。

## 4. 分两次验证和发布

推送候选分支，复核远端 SHA、两个包的现有版本和维护者。使用第 3 步验过的原始 tgz，稳定版通道用 `latest`，预发布版明确指定其他通道。

**提前告诉用户要分别确认两个包。** 登录、发布核心、发布插件可能各弹一次安全密钥验证。`npm whoami` 成功只证明登录有效，核心包的确认也不能代替插件包的确认。两次发布之间可能要等几分钟，提前提醒用户保留浏览器。

- 用户就绪后再在交互终端中运行命令。出现 `Press ENTER to open in the browser` 时按回车，立即告知用户当前包名和版本，请本人在最新的 npm 页面验证。本次发布验证页约 5 分钟后失效，实际以 npm 提示为准。保留终端会话，等待命令退出。不要并行发包或在验证仍有效时重复打开页面。
- 若 `npm whoami --registry=https://registry.npmjs.org/` 返回 401，先运行 `npm login --auth-type=web --registry=https://registry.npmjs.org/` 并复核账号。发布过程中出现认证挑战时先看当前终端的提示，避免误判为登录失效。

**逐行执行以下命令。每次发布后均须等到该包通过核验，下一步才能开始。**

```sh
npm publish <核心tgz> --registry=https://registry.npmjs.org/ --access public --tag <通道> --ignore-scripts
node .agents/skills/rugu-release/scripts/wait-npm.mjs rugu-core <版本> <打包目录> <通道>
npm publish <插件tgz> --registry=https://registry.npmjs.org/ --access public --tag <通道> --ignore-scripts
node .agents/skills/rugu-release/scripts/wait-npm.mjs dsh-rugu <版本> <打包目录> <通道>
```

## 5. 区分已受理、已可见和可安装

- `npm publish` 显示 `+ 包名@版本`、`being processed` 或 HTTP 202 时，npm 已受理。公共仓库可能仍显示旧版。此时只轮询，不重发。先等目标版本出现，再请求标准 tarball 地址，避免过早请求产生 404 缓存。
- [等待脚本](scripts/wait-npm.mjs)只读公共 npm，按本地 tgz 计算 SHA-512，核对远端版本、通道、插件的精确核心依赖和标准地址下载内容。最多等约 10 分钟。退出码 0 才通过，2 表示到时仍未确认，1 表示配置、内容或请求异常。遇到非零退出先诊断，不能据此判断需要重新发布。
- 即使 `latest` 已更新，标准下载地址仍可能暂时返回 404。本次遇到 `Cache-Control: max-age=300` 和 `Age: 229`，需再等约 71 秒。按实际缓存剩余时间等待。加查询参数能下载仅可用于诊断，最终仍需用普通地址验证。
- 两个包均通过后，在另一个独立目录以全新缓存**只装插件**，让 npm 自动解析核心。核对锁文件中两个版本和 integrity 与封版包一致。PowerShell 读取含空键的 package-lock.json 时用 `ConvertFrom-Json -AsHashtable`。在仓库根目录执行以下命令。

```sh
npm install --prefix <新安装目录> --cache <空缓存目录> --registry=https://registry.npmjs.org/ --workspaces=false --prefer-online --ignore-scripts --no-audit --no-fund dsh-rugu@<版本>
node .agents/skills/rugu-release/scripts/smoke.mjs <新安装目录> <版本>
npm view rugu-core@<通道> version --registry=https://registry.npmjs.org/ --prefer-online
npm view dsh-rugu@<通道> version --registry=https://registry.npmjs.org/ --prefer-online
```

按仓库惯例快进或合并 main，创建附注标签 `v<版本>`，核对标签解引用后的提交，推送并发布 GitHub Release。说明变化、安装、备份、回退限制及兼容性。若 GitHub 已提前发布，核对原发布说明再更新同一 Release，移除「等待 npm」提示并补上安装命令和两个包的链接。DSH 插件列表可能稍晚刷新，可提示用户指定精确版本并重启。

## 中断后接续

- 认证回调 `/-/v1/done` 返回 404 可能表示验证页面过期。区分认证回调、版本查询和压缩包下载三类 404。先核对命令退出状态和远端版本，若已受理或结果不明，先等待并追查。确认未受理且版本不存在时，等用户就绪后仅为失败的包重新发起验证。不要转发带认证参数的链接或原始日志。
- 已存在且摘要相同的包直接复用，摘要不同则停止并报告，不能覆盖版本、移动已有标签或擅自撤包。版本已存在但通道不符时单独核对 dist-tag，不要重发同版本。
- 核心已发而插件未发时只续发插件。两个包都已发而标签或 Release 未完成时只补缺失步骤。不要把未上线的包写成用户已经可以更新。
- 最终列出两个包的版本和可用性、提交与标签、安装验证、跳过项和遗留风险。区分 npm 发布、GitHub 发布与本机上线，分别报告。
