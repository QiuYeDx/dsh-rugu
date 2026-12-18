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

## 4. 仅在授权范围内发布

1. 推送候选分支，复核远端 SHA。发布前再次核对两个包的目标版本、登录身份和目标 registry，使用刚才验过的 tgz。稳定版用 latest，预发布版用约定的其他 dist-tag。
2. **先发核心，再发插件**。用 `npm publish <核心tgz> --access public --tag <通道>`。从目标仓库读取 `npm view rugu-core@<版本> version dist.integrity`，确认版本可下载且摘要相同，再发布插件。核对 `npm view dsh-rugu@<版本> version dependencies dist.integrity` 和两个 dist-tag。
3. 在另一个干净目录仅安装 `dsh-rugu@<版本>`，让 npm 自行解析核心，再运行同一冒烟脚本。检查用户安装说明。DSH 插件界面更新存在延迟时，可提示用户选精确版本并重启。
4. 按仓库惯例让 main 和发布分支指向通过检查的提交，使用快进或已有的合并流程。创建附注标签 `v<版本>`，核对其解析后的提交，推送标签并发布 GitHub Release。说明用户可感知的变化、安装、备份、回退限制及兼容性。核实 Release 链接、预发布标记和版本。

## 中断后接续

- 权限、网络或二次验证失败时先重新查询远端。版本缺失与查询失败分开判断。已存在且摘要相同的包直接复用，摘要不同则停止并报告，不能覆盖版本、移动已有标签或擅自撤包。
- 核心已发而插件未发时只续发插件。两个包都已发而标签或 Release 未完成时只补缺失步骤。不要把未上线的包写成用户已经可以更新。
- 最终列出两个包的版本和可用性、提交与标签、安装验证、跳过项和遗留风险。区分 npm 发布、GitHub 发布与本机上线，分别报告。
