// 帮助（D183）：常见问题和用法说明，一问一答，按主题分组；能搜，`#/help?open=<问题的键>` 直接展开某一条（别的页可以链过来）。
// 内容都写在这里（不调接口）：只讲插件怎么用，不放任何账号、群号、名字。说法要和页面上的按钮名一致，改了按钮名记得改这里。
Rugu.define('help', (R) => {
  const { h, icon, clear } = R;
  /** 外部链接由服务端给（视图 help；页面源文件里不写外部地址）：{issues, feedback}。拿不到就只写文字。 */
  let LINKS = {};
  /** 预设现在的名字（主人能改，D188；视图 help 给）。 */
  let NAME = '人设聊天';

  /** 段落里的「去某页」链接：[文字, 路由]。 */
  const go = (label, to) => R.link(label, to);
  const ext = (label, key) => (LINKS[key] ? h('a', { class: 'link', href: LINKS[key], target: '_blank', rel: 'noopener noreferrer' }, label, icon('link', 14)) : h('b', null, label));
  const p = (...xs) => h('p', null, ...xs);
  const steps = (...xs) => h('ol', { class: 'hp-steps' }, xs.map((x) => h('li', null, x)));
  const bullets = (...xs) => h('ul', { class: 'hp-list' }, xs.map((x) => h('li', null, x)));

  /**
   * 问题：{id, q, a: () => 节点[], words?}。words 是搜索时额外认的词（同义说法）。
   * a 用函数：展开时才建节点。
   */
  const GROUPS = [
    ['开始使用', [
      { id: 'first-steps', q: '装好以后要做什么？', words: '安装 设置 向导 开始 新手 第一次',
        a: () => [steps(
          '打开 DSH「设置 → 如故」，走完首次设置。走完之前插件不开库、什么都不记。',
          [h('b', null, `在 DSH 里新建任务，把「Agent 预设」换成「${NAME}」`), '，在那个对话里和她聊。只装好、不选这个预设，记忆不会生效。', go('怎么开', 'help?open=chat-in-dsh')],
          ['确认她真的记住了。', go('怎么确认', 'help?open=is-it-working')]),
          p('下面两样可以以后再弄：'), bullets(
          ['换一种「想起来」的方式（嵌入）：不用嵌入、本机 Ollama、外部服务三档都能用。', go('设置 · 模型', 'settings/models')],
          ['想让她在 QQ 里也认得人，接上 dsh-qq 桥接。', go('设置 · 接入', 'settings/connect')])] },
      { id: 'chat-in-dsh', q: '在 DSH 桌面里怎么跟她聊？记忆怎么才生效？', words: '预设 人设聊天 新建任务 会话 对话 生效 标准模式 聊天模式 开启 启用 Agent',
        a: () => [p('记忆只在用她的预设开的对话里生效。DSH 新对话默认是「标准模式」，要自己换一下：'),
          R.chatSteps(NAME),
          p('这样开的对话，她会记下你说的，也会想起以前的事、QQ 里的事。标准模式的能力（读写文件、跑命令）都还在。'),
          bullets(
            '别的预设开的对话、已经开着的旧对话都不算：她不记，也拿不到记忆。写代码的会话照常用别的预设，不受影响。',
            `不要把「${NAME}」设成 DSH 的默认预设，不然所有新对话（包括写代码的）都会算在跟她聊。`,
            '在 QQ 里不用选预设，接好桥接就行。'),
          p('列表里的名字可以改，这里显示的就是现在的名字。', go('设置 · 基本', 'settings/basic')),
          p('名字后面带着「（还没设置好）」，说明首次设置还没走完，这时选了也不记。列表里找不到它，就看诊断。', go('设置 · 诊断', 'settings/diag'))] },
      { id: 'is-it-working', q: '怎么确认记忆已经生效了？', words: '生效 验证 测试 有没有用 确认 检查',
        a: () => [steps(
          `用「${NAME}」预设开一个对话，说「记一下：我周五下午要去体检」，等她答应记下。`,
          `再用「${NAME}」新开一个对话，问「我周五下午要干嘛？」。她答得上来，就是生效了。`),
          p('也可以看首页：「入口」里的「DSH 桌面」写着「在记」，就是她听到了。', go('首页', 'home')),
          p('随口说的话不会马上变成记忆，后台攒一段一起整理；说「记一下」的当场就记。')] },
      { id: 'not-remembering', q: '她好像什么都没记住？', words: '没记住 不记 记不住 失忆 没反应 不生效',
        a: () => [p('按顺序看一看：'), bullets(
          [`那个对话是用「${NAME}」预设开的吗？最常见的原因就是用了「标准模式」，或者选成了 DSH 自带的「聊天模式」，那样开的对话她不记、也想不起来，得重新开一个。`, go('怎么开', 'help?open=chat-in-dsh')],
          ['首次设置走完了吗？没走完什么都不记。', go('首页', 'home')],
          ['那个地方在记吗？每个群、私聊、DSH 会话都是一个「场合」，可能关着或者你说过「别记」。', go('场合', 'places/list')],
          ['后台模型配好了吗？记忆是后台模型从原话里提炼出来的，配错了就提炼不出来。到「模型」里点「试一下」。', go('设置 · 模型', 'settings/models')],
          '刚说的话要过一会儿才会提炼成记忆（攒一段一起做）。眼前这个人刚说的、她刚答应的事不用等，马上就在心里。',
          ['还是不对，到「诊断」里看自查结果。', go('设置 · 诊断', 'settings/diag')])] },
      { id: 'cant-recall', q: '换个说法问她，她就想不起来？', words: '嵌入 向量 想不起来 回想',
        a: () => [p('多半是「想起来」的方式选了「不用嵌入」：这时只按字面、人和事、时间、在场的人去想，换个说法就对不上了。'),
          p('换成本机 Ollama（不花钱，模型在设置页一键下载）或外部嵌入服务，就能按意思去想。', go('设置 · 模型', 'settings/models'))] },
      { id: 'persona', q: '人设（她是谁、怎么说话）在哪儿改？', words: '人设 名字 昵称 称呼 性格',
        a: () => [p('在「设置 · 基本 · 她是谁」：她怎么称呼你、她的名字和昵称、DSH 里预设的名字、人设开头。改了马上生效。', go('去改', 'settings/basic')),
          p('人设不在记忆里：导入、导出记忆都不会动它。她从经历里慢慢形成的性格在「记忆 · 成长」里，能看、能撤销。', go('记忆 · 成长', 'memory/growth'))] },
    ]],
    ['记忆', [
      { id: 'wrong-memory', q: '她记错了怎么办？', words: '记错 改正 纠正 修改',
        a: () => [bullets(
          ['在「记忆」里点开那条，点「改一下」直接改；旧的说法留着，随时能换回来。没记错的点「这条没错」，她就不再怀疑。', go('记忆', 'memory/list')],
          '也可以在聊天里告诉她哪里不对，你说的她会改。',
          '她漏记的，在「记忆」里点「告诉她一件事」补上。',
          ['不想让她再提，在「记忆」里找到那条，用行尾的「⋯」隐藏或忘掉。', go('记忆', 'memory/list')],
          '她每天夜里整理时也会对照原话检查一遍，改过的事实在「记忆」的筛选「夜里改过的」里。')] },
      { id: 'wrong-person', q: '她把两个人当成了一个，或者一个人当成了两个？', words: '认错 认人 合并 分开 同一个人 改名 名字',
        a: () => [p('在「记忆 · 人物」里点开那个人，看「认人」那一段。', go('记忆 · 人物', 'memory/people')), bullets(
          '两个其实是一个人：点「和另一个是同一个人…」，选出另一个。两边记得的事会合在一起。',
          '当成了一个其实不是：在下面列出来的那几个里，点「不是同一个人」分出去。她以后不会再这样认。',
          '名字不顺眼：点「改名」。别人怎么叫照样认得出来。')] },
      { id: 'hide-forget-delete', q: '隐藏、忘掉、彻底删除有什么区别？', words: '删除 隐藏 忘掉 恢复',
        a: () => [bullets(
          [h('b', null, '隐藏'), '：她不再对别人提起，你自己仍然看得到，随时能恢复。'],
          [h('b', null, '忘掉'), '：她想不起来了，同样的内容以后也不再记。30 天内能恢复，过了就不能恢复；数据还在库里，要删干净用「彻底删除」。'],
          [h('b', null, '彻底删除'), '：连同原话一起删掉，不能恢复（可以选连本机备份里的也一起删）。只在记忆的详情里有这个按钮。'])] },
      { id: 'do-not-remember', q: '怎么让她别记某个群、某个人？', words: '别记 不要记 隐私 关掉',
        a: () => [bullets(
          ['某个群、某个私聊不想让她记：到「场合」里把它关掉，或者设成「别记」。', go('场合', 'places/list')],
          ['某个人的事不想让她记：在「规则」里加一条「别记关于某人的事」。', go('场合 · 规则', 'places/rules')],
          '已经记下的不会因此消失：要删的话到「记忆」里去忘掉或彻底删除。')] },
      { id: 'will-she-tell', q: '我跟她说的事，她会告诉别人吗？', words: '说出去 泄露 隐私 告诉别人 分寸',
        a: () => [p('知道不等于会说。每件事说不说、说多细，她会看是谁说的、谁已经知道、有多敏感、原来那个地方的规矩，一条条判断。'),
          p('有人叮嘱过「别外传」的，她记得整件事，也记得是哪一点不能说。这是她自己的判断，不保证次次都对；完全不想让她提的，到「记忆」里隐藏或忘掉。', go('记忆', 'memory/list')),
          p('想更严一点，在「规则」里加：某类事「别提」「最多说个大概」，或者「别告诉某人」。', go('场合 · 规则', 'places/rules')),
          p('她想说、但被拦下来的话在「待处理 · 被拦下的话」里能看到。', go('被拦下的话', 'pending/blocked'))] },
      { id: 'pending', q: '「待处理」里的东西要怎么处理？', words: '待处理 需要你知道 批准',
        a: () => [p('「需要你知道」是她觉得该让你知道的事，看过点掉就行；「等你批准」是要你点头才算数的事（比如她的性格要改一处、两个档案可能是同一个人、某个场合的规矩要放宽、一句没发出去的话）；「被拦下的话」是她想说但没说出口的。'),
          p('不处理也不会坏事，只是那些改动不会生效。', go('待处理', 'pending/all'))] },
    ]],
    ['备份、导入导出', [
      { id: 'where-backup', q: '备份在哪儿？多久备一次？', words: '备份 自动备份 文件夹 路径',
        a: () => [p('每天夜里 04:30 自动备一份，存在这台电脑上。「设置 · 备份」的「存在哪儿」里有完整路径，点「在文件夹中显示」能直接打开。'),
          p('建议再设一个「异地副本」（另一块硬盘或同步盘里的文件夹）：这块硬盘坏了，那边还有。', go('设置 · 备份', 'settings/backup'))] },
      { id: 'move-computer', q: '换电脑了，怎么把她的记忆带过去？', words: '换电脑 迁移 搬家 恢复 备份包',
        a: () => [steps(
          ['在旧电脑的「设置 · 备份」里，最近一份「验证过」的备份后面有「下载」；别的从行尾「⋯」里选「下载备份包（换电脑用）」。', go('设置 · 备份', 'settings/backup')],
          '新电脑上装好如故，走完首次设置。',
          '在「设置 · 备份」点「导入备份包…」，把下载的 .pmpack 文件拖进去。',
          '导入完点「整体恢复成这份…」。'),
        p('备份包设过恢复码（加密）的话，导入时要输入当初抄下的恢复码。也可以直接把旧电脑的整个备份文件夹拷过来，放进「导入的」文件夹，再点「重新扫描」。')] },
      { id: 'jsonl-not-backup', q: '「给人看的完整记录」能拿来恢复吗？', words: 'jsonl 导出 完整记录 恢复',
        a: () => [p('不能。它是她全部记忆的原样展开，给你自己翻看、给别的工具分析用，导不回来。'),
          p('换电脑、恢复用备份包（见上一条）；想改了再导回来，用「导出成能编辑的记录」（见下一条）。')] },
      { id: 'edit-and-reimport', q: '能把记忆导出来改一改，再导回去吗？', words: '编辑 修改 导出 导入 能编辑的记录',
        a: () => [steps(
          ['在「设置 · 导入导出」点「导出成能编辑的记录」里的「导出并下载」。', go('设置 · 导入导出', 'settings/records')],
          '用文本编辑器打开，一行一条：改错的、补漏的。',
          '回到同一个地方点「导入记忆…」，把改好的文件拖进去，看过预览再导入。'),
        p('一字没动的那些会跳过，不会重复；改过的会当成新的说法导入，夜里和原来的那条对一遍账。'),
        p('注意：删掉某一行不会让她忘掉。要忘掉请到「记忆」里去删。')] },
      { id: 'import-old-chats', q: '用如故之前的聊天记录，能变成她的记忆吗？', words: '以前 历史 聊天记录 导入 AI 整理 提示词',
        a: () => [p('能。让你常用的 AI 把以前的聊天整理成一行一条的记录，再用「导入记忆」导进来：'),
          steps(
            ['在「设置 · 导入导出」点「复制提示词」。提示词里已经写好了你的名字和她认识的人（不想带名单就把勾去掉）。', go('设置 · 导入导出', 'settings/records')],
            '把提示词和以前的聊天记录一起发给你的 AI（聊天记录贴在提示词最后）。聊天记录很长就分几段，每段整理一次。',
            '把 AI 的回答存成一个 .jsonl 文件（文本文件，后缀改成 .jsonl）。',
            '点「导入记忆…」把文件拖进去：先看预览（多少条、哪几行写错了、涉及谁），没问题再点导入。默认会先做一份备份，不满意能整体恢复回去。'),
          p('几点提醒：'),
          bullets(
            '名字很重要：她靠名字认人。名单里有的人，AI 照着写就会挂到那个人身上；对不上的会先记成一个新的人，以后再合并。',
            '导进来的事她会当作「听说的」，没有亲耳听到的那么确定。',
            '同一份聊天记录不要整理两遍再都导进来：意思一样、措辞不同的不会被当成重复。',
            '关于她自己的设定、性格不用整理，那是人设，在「设置 · 基本」里改。')] },
    ]],
    ['花费和资源', [
      { id: 'cost', q: '会花钱吗？花多少？', words: '花费 费用 钱 余额 上限',
        a: () => [p('提炼和整理记忆要调模型，走的是你在 DSH 里已经配好的服务商，花那个服务商的余额。默认有每日上限，碰到上限后台就先停下，第二天接着做。'),
          p('每一笔都能在「设置 · 花费」里看到，也能改上限。', go('设置 · 花费', 'settings/cost'))] },
      { id: 'resources', q: '没有显卡能用吗？会不会很卡？', words: '显卡 内存 CPU 卡 占用 Ollama',
        a: () => [p('能用。插件本身很轻，大头是本机嵌入模型：0.6B 在 CPU 上查一次约 80 毫秒，4B 约 240 毫秒。设置页会按你的硬件推荐一档。'),
          p('显卡策略默认「自适应」：你玩游戏、全屏或显存紧张时，嵌入会让出显卡改用 CPU，慢一点，不影响聊天。', go('设置 · 模型', 'settings/models'))] },
    ]],
    ['QQ', [
      { id: 'qq-connect', q: '怎么让她进 QQ？', words: 'QQ 桥接 dsh-qq 白名单 补丁',
        a: () => [p('如故接的是 dsh-qq 桥接，只读它写下的状态文件。在「设置 · 接入」里找到桥接目录，一键打白名单补丁（能预览、能还原），然后彻底重启 DSH。', go('设置 · 接入', 'settings/connect')),
          bullets('这条路走的是第三方桥接，有封号风险，请用小号。', '她在的群里大家说的话都会被记下来，请告诉群友。不想记的群在「场合」里关掉。')] },
    ]],
    ['出了问题', [
      { id: 'report', q: '出问题了，怎么反馈？', words: '反馈 报错 bug 诊断 issue',
        a: () => [steps(
          ['到「设置 · 诊断」点「复制诊断信息」。复制的是版本、各项自查的结论和几个计数，不含聊天内容、名字、群名、账号和路径。', go('设置 · 诊断', 'settings/diag')],
          ['把它和你遇到的情况一起贴到 GitHub Issues，或者发到插件主页上写的交流群。', ext('GitHub Issues', 'issues'), ' ', ext('交流群在这里', 'feedback')])] },
      { id: 'upgrade', q: '升级要做什么？能换回以前的版本吗？', words: '升级 更新 版本 旧版 降级 退回 回退 只读',
        a: () => [p('在 DSH 的「插件」页更新，再重启 DSH 就行。数据会自动升级，升级前自动做一份本机备份。'),
          p('数据升级过以后不能直接换成以前的版本：以前的版本打开新数据只能看，不记新的，也想不起来。装回新版本就恢复正常。'),
          p('真要退回去，升级之后新记的会没有：'),
          steps(
            ['在「设置 · 备份」找到标着「升级数据之前」的那份，从行尾「⋯」选「下载备份包（换电脑用）」。', go('设置 · 备份', 'settings/backup')],
            ['退出 DSH，把数据文件夹改个名字留作备用（「设置 · 关于」里能看到它在哪儿），再装 0.1.5（更早的版本没有「导入」）。', go('设置 · 关于', 'settings/about')],
            '打开 DSH，走完首次设置，在「设置 · 备份」导入刚才下载的那份，再选「整体恢复」。')] },
      { id: 'uninstall', q: '卸载插件会删掉她的记忆吗？', words: '卸载 删除 数据',
        a: () => [p('不会。数据在你自己电脑的 DSH 数据目录里，卸载插件不会删。「设置 · 关于」里能看到它在哪儿、在文件夹中打开。', go('设置 · 关于', 'settings/about'))] },
      { id: 'conflict', q: '提示和别的记忆插件冲突？', words: '冲突 dsh-persona-memory 同时安装',
        a: () => [p('如故不能和 dsh-persona-memory 同时安装：那是另一位作者的插件，名字相近，和如故无关，两个一起装会冲突。卸掉其中一个再重启 DSH。')] },
    ]],
  ];
  const ALL = GROUPS.flatMap(([, xs]) => xs);

  /** 一条问题的全部文字（搜索用）：问题、同义词、展开后的正文。 */
  const textCache = new Map();
  function textOf(item) {
    if (!textCache.has(item.id)) {
      const box = h('div', null, item.a());
      textCache.set(item.id, `${item.q} ${item.words ?? ''} ${box.textContent ?? ''}`.toLowerCase());
    }
    return textCache.get(item.id);
  }

  let listEl = null;
  let query = '';
  /** @type {Map<string, HTMLDetailsElement>} */
  const folds = new Map();

  function fold(item) {
    const body = h('div', { class: 'hp-a' });
    let built = false;
    const d = h('details', { class: 'more hp-q', id: `help-${item.id}`, 'data-id': item.id },
      h('summary', null, icon('right', 14), item.q), body);
    d.addEventListener('toggle', () => {
      if (d.open && !built) { built = true; clear(body, item.a()); }
      if (d.open) R.setParams({ open: item.id }); else if (R.route()?.params?.open === item.id) R.setParams({ open: null });
    });
    folds.set(item.id, d);
    return d;
  }

  function draw() {
    folds.clear();
    const q = query.trim().toLowerCase();
    const groups = GROUPS.map(([title, xs]) => [title, q ? xs.filter((x) => q.split(/\s+/).every((w) => textOf(x).includes(w))) : xs]).filter(([, xs]) => xs.length);
    clear(listEl, groups.length
      ? groups.map(([title, xs]) => R.section(title, null, h('div', { class: 'hp-group' }, xs.map(fold))))
      : R.empty({ ic: 'search', title: '没找到', text: '换个说法试试，或者到下面的地方问一问。' }));
  }

  function openOne(id) {
    const d = folds.get(id);
    if (!d) return false;
    if (!d.open) d.open = true;
    // 换页时外壳会把页面滚回顶上、刷新时浏览器还会恢复原来的位置：等画完再滚过去，过一会儿没到再滚一次
    const to = (behavior) => { if (d.isConnected) d.scrollIntoView({ block: 'start', behavior }); };
    setTimeout(() => to(R.reduceMotion() ? 'auto' : 'smooth'), 80);
    setTimeout(() => { const y = d.isConnected ? d.getBoundingClientRect().top : 0; if (y < 0 || y > 240) to('auto'); }, 700);
    return true;
  }

  async function render(el, route) {
    try { const v = await R.api.get('help'); LINKS = v?.links && typeof v.links === 'object' ? v.links : {}; if (v?.presetName) NAME = v.presetName; } catch { LINKS = {}; }
    textCache.clear();
    query = '';
    listEl = h('div', { class: 'hp-groups' });
    const input = h('input', { class: 'input', type: 'search', placeholder: '搜一搜：换电脑、导入、别记、花费…', 'aria-label': '搜索帮助', autocomplete: 'off' });
    input.addEventListener('input', () => { query = input.value; draw(); });
    clear(el, h('div', { class: 'wrap' },
      R.pageHead('帮助', '常见问题和用法说明。点开问题看答案，里面的链接能直接跳到对应的地方。'),
      h('div', { class: 'hp-search' }, icon('search', 16), input),
      listEl,
      R.section('还是没解决？', null, h('p', { class: 'fhint' }, '到「设置 · 诊断」复制诊断信息，连同你遇到的情况一起发到 ', ext('GitHub Issues', 'issues'), '，或者插件主页上写的 ', ext('交流群', 'feedback'), '。'))));
    draw();
    if (route.params?.open) openOne(route.params.open);
  }
  function update(route) {
    const id = route.params?.open;
    if (!id) return true;
    if (!folds.has(id) && query) { query = ''; const i = listEl?.parentNode?.querySelector('.hp-search input'); if (i) i.value = ''; draw(); }
    openOne(id);
    return true;
  }
  return { render, update, ids: () => ALL.map((x) => x.id) };
});
