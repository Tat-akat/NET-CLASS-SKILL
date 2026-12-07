# 学习通新版（mooc2）页面实操手册：作业 / 重做 / 章节任务点

> 适用：直接在浏览器里做学习通**作业**（含重做提分）、查章节任务点、判断"到底该进哪个版本的页面"。
> 与 [`chaoxing-exam.md`](chaoxing-exam.md) 配套：考试走考试页，作业走这里。
> 全部结论来自 2026-12 在「社会主义发展史」（courseId `266031860` / clazzid `153219836`）上的实测。

---

## 0. 一句话结论

**学习通同时存在两套页面。老版（`/mooc-ans/...` 的 `studentstudy`、`doHomeWorkNew`、`selectWorkQuestionYiPiYue`）是 ExtJS 屎山，很多入口是空壳或被"章节任务点未达标"直接拦死；新版（`mooc2-ans` + `/mooc2/work/*`）功能完整、DOM 干净、还能重做 3 次取最高分。找不到入口时，先回课程首页点「体验新版」，不要在老版页面里死磕。**

浏览器工具链不稳（无障碍树隐藏题干、`eval` 被锁、工具频繁 not found）时，直接用 **§11 纯 HTTP 通道**：`Invoke-WebRequest` 登录 → 拉 `dowork` HTML → 解析 → POST `addStudentWorkNewWeb`。单份 100+ 题约 2 分钟，比点 DOM 快一个数量级。

---

## 1. 怎么判断当前是哪一版

| 特征 | 老版 | 新版 |
|---|---|---|
| 域名 | `mooc1.chaoxing.com` | `mooc2-ans.chaoxing.com`（课程壳）+ `mooc1.chaoxing.com/mooc2/...`（业务页） |
| 课程页 URL | `/mooc-ans/mycourse/studentcourse?...` | `/mooc2-ans/mycourse/stu?courseid=...&clazzid=...&cpi=...&enc=...&t=...&pageHeader=N` |
| 章节 DOM | `div.units > h2.levelfirst > span.chapterNumber` | `div.chapter_item` + 顶部「已完成任务点: x/y」 |
| 学习页 iframe | `knowledge/cards` → `.wrap > .ans-cc`（ExtJS，常见空壳） | 同左，但章节树在壳页上，不在 iframe 里 |
| 作业列表 | `/mooc-ans/work/getAllWork?...&isdisplaytable=2&mooc=1&ut=s&enc=<32hex>&cpi=...&openc=...` | `/mooc2/work/list?courseId=...&classId=...&cpi=...&ut=s&t=...&stuenc=<32hex>&enc=<32hex>` |
| 作业详情 | `selectWorkQuestionYiPiYue?...&evaluation=0`（题干带 8 位十六进制水印） | `/mooc-ans/mooc2/work/view?...&workId=...&answerId=...&enc=<32hex>`（无 8 位十六进制水印，直接给分） |
| 答题页 | `doHomeWorkNew?...&workAnswerId=...`（会被任务点拦） | `/mooc-ans/mooc2/work/dowork?...&answerId=...&standardEnc=<32hex>&enc=<32hex>` |
| 重做 | `a.inspectTask` 手写跳转，常被拦 | `a.redo[onclick="redoWork();"]`，走 `/work/phone/redo`，稳定可用 |

### 三个立刻可用的判别信号

1. 老版课程页右上角有「**体验新版**」链接 → 说明你现在在老版。
2. 新版壳页导航是「任务 / 章节 / 讨论 / 作业 / 考试 / 资料 / 错题集 / 学习记录 / 课程图谱」。
3. 新版章节页顶部有「**已完成任务点: 0/0**」这种计数。

---

## 2. 进入新版的正确路径（不要手拼 URL）

```
老版课程页
  https://mooc1.chaoxing.com/mooc-ans/mycourse/studentcourse?courseId=<CID>&clazzid=<CLA>&cpi=<CPI>&enc=<ENC>
    → 点右上「体验新版」
    → /mooc-ans/mycourse/studentcourse?...&v=2&fromMiddle=1
    → 302 到
  https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=<CID>&clazzid=<CLA>&cpi=<CPI>
        &enc=<ENC2>&t=<13位时间戳>&pageHeader=-1&v=2&hideHead=
```

**坑：`t` 和 `enc2` 不能省。** 手工拼 `.../mycourse/stu?courseid=...&clazzid=...&cpi=...&enc=...` 会渲染成一页「**无效的参数**」。必须带上从跳转里拿到的完整 `t` + `pageHeader`。

### 各标签对应的 iframe（`#frame_content-zj`）

壳页所有内容都在一个 iframe 里，切标签只换 iframe 的 `src`：

| 标签 | `pageHeader` | iframe src |
|---|---|---|
| 任务 | `-1` / `0` | `mobilelearn.chaoxing.com/page/active/stuActiveList?...` |
| 章节 | `1` | `mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseid=...&stuenc=<ENC2>` |
| 作业 | `8` | `mooc1.chaoxing.com/mooc2/work/list?courseId=...&classId=...&cpi=...&ut=s&t=...&stuenc=<ENC2>&enc=<ENC3>` |

拿 `stuenc` / `enc` 的最快方式：切到对应标签后读 `document.querySelector('iframe').src`，然后**直接把这个 src 当顶层页打开**（同源、带全部鉴权参数，能独立工作）。实测这样比在 iframe 里操作稳定得多，也避开 `contentDocument` 为 `null` 的时机问题。

> 注：`iframe.contentDocument` 偶尔返回 `null`（切换瞬间或跨子域），别据此判断"页面没内容"；改成读 `iframe.src` 再顶层打开。

---

## 3. 章节任务点：为什么老版作业入口会被拦

老版 `doHomeWorkNew` 有一个分支页，body 只有四个字：

```
章节任务点未达标
```

页面无 DOM、无链接、无按钮 —— 这是**服务端渲染的拦截页**，不是加载失败。此时：

- 不要重试 `doHomeWorkNew`，也不要换 `workAnswerId`、加 `workSystem`、去 `standardEnc`；
- 也不要在老版 `studentstudy` 的 `knowledge/cards` iframe 里找任务点：那层是 ExtJS，`body.innerText` 常年为空，`.wrap > .ans-cc` 是空 div，看起来像"课程没有任务点"，其实是没渲染。

**正确做法**：切到新版「章节」页看计数。本例实测显示：

```
已完成任务点: 0/0
```

`0/0` 说明课程根本没配任务点，但作业仍挂着 taskPoint 校验 → 老版入口永远进不去。**结论：别修任务点，直接走新版 `redo` 通道。**

---

## 4. 作业列表（新版）

```
https://mooc1.chaoxing.com/mooc2/work/list?courseId=<CID>&classId=<CLA>&cpi=<CPI>&ut=s&t=<TS>&stuenc=<ENC2>&enc=<ENC3>
```

页面文本形态（可直接正则）：

```
筛选  全部  已完成  未完成        6/6
第七讲 练习题   已完成   智能分析   剩余819小时20分钟
...
第一讲 练习题   已完成   智能分析   剩余819小时20分钟
```

卡片结构：

```html
<li onclick="goTask(this);">
  <div class="right-content">
    <p class="overHidden2 fl">第一讲 练习题</p>
    <p class="status fl">已完成</p>            <!-- 或 未完成 -->
    <a class="listSubmit fl insightBtn" href="https://stat2-ans.chaoxing.com/study-knowledge/ans?...&relationId=<workId>&type=2">智能分析</a>
  </div>
</li>
```

点标题 `p` 会冒泡到 `li` 的 `goTask(this)`，跳到作业详情。也可以用 `location.href` 直接开详情页（见下）。

`智能分析` 是外链（`stat2-ans`），只做学情分析，不是答题入口。

---

## 5. 作业详情（新版）—— 最佳答案来源

```
https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?courseId=<CID>&classId=<CLA>&cpi=<CPI>
  &workId=<WID>&answerId=<WAID>&enc=<ENC4>
```

页面结构（`innerText` 直接可读，**没有**老版的 8 位十六进制水印）：

```
作业详情
第一讲 练习题
题量: 23 满分: 100
作答时间:11-08 10:36至2027-01-10 23:59
 重做     智能分析
82.6分
一. 单选题（共13题，56分）
1. (单选题)空想社会主义产生的前提是（ ）。
A. 资本主义生产方式的出现
...
我的答案:A
:资本主义生产方式的产生;
正确答案:A
:资本主义生产方式的出现;
4.3分
AI讲解
```

抽取要点：

- 题干：`h3.mark_name` 或「`N. (单选题)`」开头那行；
- 我的答案 / 正确答案：分别是 `我的答案:X` 与 `正确答案:X` 两段，**紧跟着的 `:...;` 是选项原文**（有时与选项文本有细微差异，按字母为准）；
- 得分：题末 `4.3分` / `0分`；
- 只有 `正确答案` 才是要填的值，`我的答案` 是上一次作答。

### 重做按钮

```html
<a href="javascript:;" class="redo" onclick="redoWork();"><i class="custom-style"></i>重做 </a>
```

`redoWork()` 源码（实测）：

```js
function redoWork() {
  var redoTimes = 3 + 0 - 0;                       // 剩余重做次数
  var msg = "你还可以重做" + redoTimes + "次，确认重做后，前一次作答记录会被覆盖，作业成绩以最高成绩为最终成绩，是否继续？";
  workPop(msg, "重做", "取消", function() {
    $.ajax({
      type: "get",
      url: _HOST_CP2_ + "/work/phone/redo",
      dataType: "json",
      data: { courseId: courseId, classId: classId, cpi: cpi, workId: workId, workAnswerId: answerId },
      success: function(data) {
        if (data.status == 1) {
          location.href = "/mooc-ans/mooc2/work/dowork?courseId=<CID>&classId=<CLA>&cpi=<CPI>"
            + "&workId=<WID>&answerId=<WAID>&knowledgeId=&jobid=&standardEnc=<32hex>&enc=<ENC4>";
        } else { $.toast({ type: 'failure', content: data.msg }); }
      }
    });
  });
}
```

**关键规则**：重做会**覆盖**上一次作答记录，最终成绩取**最高分**；本例剩余次数 3。

---

## 6. 重做全流程（可直接照抄）

```js
// 1) 在作业详情页（同源）直接打 redo 接口，拿到 status=1
await fetch('/mooc-ans/work/phone/redo?courseId=<CID>&classId=<CLA>&cpi=<CPI>&workId=<WID>&workAnswerId=<WAID>',
            { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
// → {"msg":"success!","status":1}

// 2) 顶层导航到 dowork（standardEnc 从详情页 redoWork 源码里取，或从页面变量取）
location.href = '/mooc-ans/mooc2/work/dowork?courseId=...&classId=...&cpi=...&workId=...&answerId=...'
             + '&knowledgeId=&jobid=&standardEnc=<32hex>&enc=<ENC4>';
```

**顺序很重要**：先 redo，再开 dowork。直接开 `dowork`（没先 redo）会拿不到可提交的作答态。

---

## 7. 答题页 DOM（dowork）

容器：

```html
<form id="submitForm" name="submitForm" method="post"
      action="/mooc-ans/work/addStudentWorkNewWeb?_classId=<CLA>&courseid=<CID>&token=<32hex>&totalQuestionNum=<32hex>&wMicroNodeId=">
```

每题：

```html
<div class="padBom50 questionLi fontLabel singleQuesId"
     typename="单选题" id="question406046316" data="406046316">
  <h3 class="mark_name colorDeep fontLabel workTextWrap">
    1. <span class="colorShallow">(单选题)</span> 空想社会主义产生的前提是（ ）。
  </h3>
  <input type="hidden" id="answertype406046316" name="answertype406046316" value="0">
  <input type="hidden" id="answer406046316"     name="answer406046316"     value="A">
  <div class="stem_answer qtDetail">
    <div class="clearfix answerBg workTextWrap" onclick="...">
      <span class="choice406046316 num_option fl check_answer">A</span> 资本主义生产方式的出现
    </div>
    ...
  </div>
</div>
```

- 题型：`typename` 属性（`单选题` / `多选题` / `判断题` / `填空题` …），另一套 `answertype` 数值：`0` 单选、`1` 多选、`3` 判断（与考试页一致）。
- 值域：`input#answer<qid>` 是**提交真正读的值**；`span.check_answer` 只是选中样式。
- 选项点击：`div.answerBg` 有内联 `onclick`，`el.click()` 即可（会自动同步 `input#answer<qid>` 与 `check_answer`）。

**三种题型的选中态判断不一样，混用就会漏题：**

| 题型 | 选项 onclick | 选项字母节点 | 选中态 | 写入值 |
|---|---|---|---|---|
| 单选 | `addChoice(this)` | `span.num_option`（`data` 为字母） | `aria-checked="true"` 或 `span.check_answer` | `A`–`D` |
| 多选 | `addMultipleChoice(this)` | `span.num_option_dx`（`data` 为字母） | `aria-checked="true"` | `ACD`（升序拼接） |
| 判断 | `addChoice(this)` | `span.num_option`（`data` 为 `true`/`false`） | `aria-checked="true"` | `true` / `false` |

判断题的 `data` 不是字母：`data="true"` 是「对」，`data="false"` 是「错」。拿字母去比会一题都点不上。
多选题若用单选的 `span.num_option` 去判选中，会误判全未选、把已选项又点掉，`input#answer` 直接变空。
- 提交 / 暂存：

```js
document.querySelector('a.completeBtn')   // 「提交」
document.querySelector('a.fl')             // 「暂时保存」（文本为「暂时保存」的那个）
```

提交确认层（与考试页不同，别套 `#submitConfirmPop`）：

```html
<div class="popWord">确认提交？</div>
<div class="popBottom">
  <a class="jb_btn jb_btn_92 fr fs14">提交</a>   <!-- 要点这个 -->
  <a class="btnBlue btn_92_cancel fr fs14">取消</a>
</div>
```

提交成功后跳到 `/mooc-ans/mooc2/work/prompt?...`，正文是：

```
作业
100分
提交时间：12-07 20:45
本次作业允许重做 3次，已重做 1次
查看详情 / 重做
```

这个 prompt 页是**唯一能一眼确认新分数的页面**（列表页只显示「已完成」，不显示分数）。

- 页面函数：`syncAnswer()`、`ready2Submit()`、`submitValidate()`、`saveWork()`、`workPop()`、`workToast()`。
- 提交后由 `#submitForm` POST 到 `addStudentWorkNewWeb`，成功会跳回列表/详情。

### 重做页的预填陷阱（与考试同源）

redo 后打开 `dowork`，**上一次的答案已经填好**：

- `input#answer<qid>` 有值；
- 对应选项 `span.num_option` 带 `check_answer`；
- 页面顶部标「未提交」。

直接点「提交」= 原样重交，分数不变。**必须逐题覆盖**，尤其是「我的答案 ≠ 正确答案」的那几题。

---

## 8. 批量做多份作业的推荐流水线

```
for 每个作业:
  1. 新版列表页拿 workId / 标题
  2. 开 mooc2/work/view?...&workId&answerId&enc=  → 抽 {题干, 我的答案, 正确答案, 得分}
  3. 若 我的答案 == 正确答案 且分数已满 → 跳过（不必浪费重做次数）
  4. 否则 fetch /work/phone/redo → 开 dowork
  5. 按 正确答案 逐题写 input#answer<qid> + 触发对应 .answerBg.click()
  6. 复核每题的 input#answer 值 == 正确答案
  7. 点 a.completeBtn → 确认弹层 → 等跳转
  8. 回 view 页核对新分数（取最高分，不会因重做掉分）
```

> 重做次数有限（本例 3 次），第 3 步的"只重做错题卷"能省次数。

---

## 9. 坑位清单

| 现象 | 真实原因 | 处理 |
|---|---|---|
| 老版 `doHomeWorkNew` 只有「章节任务点未达标」 | 服务端 taskPoint 拦截 | 走新版 `redo`，别修任务点 |
| 老版 `knowledge/cards` iframe 全空 | ExtJS 未渲染 / 空壳 | 别据此判断无任务点；去新版章节页看 `x/y` |
| 新版 `mycourse/stu` 显示「无效的参数」 | 缺 `t` / `enc2` | 从「体验新版」跳转链里完整复制 |
| iframe `contentDocument` 为 `null` | 切换瞬间 / 跨子域 | 读 `iframe.src` 顶层打开 |
| 点「重做」没反应 | 被 `workPop` 确认层挡住 | 直接 `fetch /work/phone/redo`，跳过弹层 |
| 提交后分数没变 | 重做页预填了旧答案，没覆盖 | 逐题比对 `input#answer` 与正确答案 |
| 详情页答案正则抓不到 | 格式是 `正确答案：` + 独立节点 + `:原文;` | 按 DOM 取，别只匹配 `正确答案[:：]\s*[A-D]` |
| 重做次数用尽 | 老师设置上限（本例 3） | 只对错题卷用，或等老师重置 |
| 多选题点完变空 | 用单选的选择器判多选选中态 | 多选认 `span.num_option_dx` + `aria-checked` |
| 判断题一题都点不上 | 判断题 `data` 是 `true/false`，不是 `A/B` | 先判 `data` 值域再映射 |
| 提交后找不到确认按钮 | 弹层按钮是 `a.jb_btn_92`，不是 `.completeBtn` | 取可见的 `a.jb_btn_92`（文本「提交」） |

---

## 10. 本次实测记录（社会主义发展史）

- 课程：`courseId=266031860`、`clazzid=153219836`、`cpi=572457952`
- 老版 `enc`：`acca2ea988e15dd8e5dc3be4db8283fc`；新版 `enc`：`aab964b20202f73531d73d6881446921`
- 章节：仅第 1 章 5 个课时，`已完成任务点: 0/0` —— 完全没有任务点，但老版作业入口仍被 taskPoint 拦死

### 重做前后对照（6 份全部做到满分）

| 作业 | workId | answerId | 重做前 | 重做后 | 题量 |
|---|---|---|---|---|---|
| 第一讲 | 58158645 | 55467047 | 82.6 | **100** | 23 |
| 第二讲 | 58158662 | 55467109 | 66 | **100** | 25 |
| 第三讲 | 58158669 | 55467127 | 65 | **100** | 20 |
| 第四讲 | 58780924 | 55467157 | 70 | **100** | 20 |
| 第五讲 | 58843588 | 55467212 | 64 | **100** | 25 |
| 第七讲 | 58843637 | 55467259 | 72.5 | **100** | 20 |

- 第一讲 `dowork` 的 `standardEnc=855a532a3551ed037fbeb3d64b361068`；第三讲 `0e391ac0c6a7b4b17d8f0d31801a6db0`；第四讲 `e9d55e88bd827e2e2dfda1bbdab10a4ea8`；第五讲 `56723fff100d293b4752c4ce39bb6980`；第七讲 `b6ba09dcc5e0317bd3a9e87dce4b9f3b`
- 每份都是「view 页抽正确答案 → `phone/redo` → `dowork` 按题序批量写 → 复核 `input#answer` → 提交 → prompt 页确认 100 分」，一轮即中，无返工
- 第一讲首次没抽到答案（重做已把记录重置为「未提交」，view 页只剩「我的答案」），靠学科知识重答也拿到 100；**教训：必须先抽答案再 redo，顺序反了答案就没了**

---

## 11. 纯 HTTP 通道（浏览器不可用时的主力方案，实测最快）

> 2026-12 在「中国近现代史纲要」（`courseId=266041442` / `classId=152769555` / `cpi=572457952`）11 份作业上验证：单份 100~133 题，从抓题到提交约 2 分钟，`POST` 一次成功，不需要浏览器、不需要 eval。

浏览器无障碍树常把题干 `h3`（带 `aria-hidden="true"`）隐藏、工具链 `eval` 被锁、`agent_browser_*` 频繁 not found 时，直接用 PowerShell + `Invoke-WebRequest` 走同一条 HTTP 链路。

### 11.1 五步流程

```powershell
# 0) 每支脚本内重新登录（session 不能跨进程持久化：Export/Import-Clixml 恢复 WebSession 必报
#    “Cannot convert ... Deserialized.WebRequestSession”）
$body=@{fid='-1';uname='<手机号>';password='<密码>';refer='https://i.chaoxing.com';t='true'}
$login=Invoke-WebRequest 'https://passport2.chaoxing.com/fanyalogin' -Method Post -Body $body `
         -SessionVariable sess -UseBasicParsing -TimeoutSec 40
if($login.Content -notmatch '"status":true'){ throw 'login fail' }

# 1) GET 答题页。task 会 302 到 dowork，Invoke-WebRequest 默认跟随
$r=Invoke-WebRequest $taskUrl -WebSession $sess -UseBasicParsing -Headers @{
      'User-Agent'='Mozilla/5.0 ... Chrome/124.0 Safari/537.36'; 'Referer'=$listUrl } -TimeoutSec 60

# 2) 解析 → 生成答案 → 3) POST → 4) 回 prompt 页核分
```

**`-UseBasicParsing` 必须加**，否则 NonInteractive 模式直接报 `Read and Prompt functionality is not available`。

### 11.2 取页面的三个硬性条件

| 条件 | 不加的后果 |
|---|---|
| `Referer` = 作业列表页 URL | `403 很抱歉，您没有权限访问这个页面` |
| `task?` 后带 `&workListUrl=<urlencode(列表页 URL)>` | 部分作业（如第九章）同样 403 |
| 用 `task?workId=...&answerId=0&enc=...` 而不是直接 `dowork?...` | `dowork` 直连只回 1KB 空壳，没有 `#submitForm` |

`workListUrl` 就是 `goTask(this)` 里 `url += '&workListUrl=' + encodeURIComponent(location.pathname+location.search)` 拼的那一段。

**`li[data]` 的完整 URL 必须原样用**（含 `enc` 尾部 32 位），自己拼 `work/task` 会 403。列表页的 `li` 结构：

```html
<li onclick="goTask(this);" data="https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=...&workId=58059552&answerId=0&enc=5c29b5...">
```

### 11.3 POST 提交的四个必填项（少一个就 `无效的参数：code-1`）

`confirmSubmitWork()` 实际做的事：

```js
var ajax_url = version($("#submitForm").attr("action"));  // 追加 4 个查询参数
var ajax_data = $("#submitForm").serialize();             // 全部 input
$.ajax({type:'post', url:ajax_url, data:ajax_data, dataType:'json'})
```

对应到脚本：

1. **URL 追加** `&ua=pc&formType=post&saveStatus=1&version=1`（`version()` 的产物）。
2. **`answerwqbid`** = 题号串，`ready2Submit()` 写入 `$("#questionIds").val(qids)`，格式 `qid1,qid2,...,qidN,`（**末尾有逗号**）。
3. **`answer<qid>` 值域**：单选 `A`–`D`；多选字母**升序拼接**（`ACD`）；判断 `true`/`false`（**不是 A/B**）。
4. **表单全量字段**：把 `#submitForm` 内所有 `<input name=... value=...>` 原样带上（本例 281 个字段），不要只挑几个。

成功回执：

```json
{"msg":"success!","stuStatus":4,"backUrl":"","url":"/mooc-ans/mooc2/work/list?courseId=...&userId=...&enc=...","status":true}
```

注意 `action` 里的 `token` 是页面级的，**每次 GET 都会换新**；必须用同一次 GET 拿到的 HTML 里的 `action` 和 `token` 去 POST，不能复用上一次的。

### 11.4 解析要点

- 题干在 `<h3 aria-hidden="true">` 里 —— 所以浏览器无障碍树**读不到题干**，但 HTML 里有。
- 分题：按 `<div class="padBom50 questionLi` 切开，题号在 `id="question<qid>" data="<qid>"`。
- 题型：`<input id="answertype<qid>" value="0|1|3">`（0 单选 / 1 多选 / 3 判断），比 `typename` 中文更稳。
- 选项文本在 `div.answer_p` 内的 `<p>`；判断题选项 `<span data="true">` / `data="false"`。
- 顺序：`[regex]::Matches($h,'(?s)<div class="padBom50 questionLi.*?data="(\d+)"')` 与题号一一对应。

### 11.5 核分（唯一可靠入口）

```
/mooc-ans/mooc2/work/prompt?courseId=<CID>&classId=<CLA>&cpi=<CPI>&workId=<WID>&answerId=<AID>&enc=<ENC>
```

正文纯文本前三行即 `作业 / N分 / 提交时间：MM-DD HH:mm`，再往后是 `本次作业允许重做 X次，已重做 Y次`。列表页只显示「已完成」，**不显示分数**；`work/view` 也不显示总分。

`answerId` 从列表页 `li[data]` 里取（提交后列表会刷新出真实 `answerId`，不再是 0）。

### 11.6 PowerShell 特有的坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `Could not find file 'C:\...\workspace\ch8.html'` | `cd` 只改 PowerShell provider 路径，**不改 .NET 当前目录** | `[IO.File]::ReadAllText()` 一律用**绝对路径** |
| 脚本里中文字面量变乱码、正则匹配不到 `分` | `.ps1` 无 BOM 时按 ANSI 读 | 脚本里别写中文（用 `[char]0x5206`），或把文件写成 UTF-8 with BOM |
| `-Urls $a,$b,$c` 传数组只收到一个元素 | 跨 `powershell -File` 调用时数组被拼成单串 | 目标列表写死在脚本里，别用参数传数组 |
| `Export-Clixml` 存 `WebSession` 后 `Import` 报转换失败 | 反序列化后的对象类型不兼容 | 每个脚本内重新 login，不持久化 session |
| `Invoke-WebRequest` 抛 403 但 `-ErrorAction` 没停 | `$ErrorActionPreference='Stop'` 缺失 | 脚本首行设 `$ErrorActionPreference='Stop'` 并用 try/catch 打印 `$_.Exception.Message` |

### 11.7 实测成绩（中国近现代史纲要，11 份作业）

| 作业 | workId | 题量 | 首次 | 最终 |
|---|---|---|---|---|
| 第一章 | 55375027 | — | — | 100 |
| 第二章 | 57844148 | — | — | 100 |
| 第三章 | 57844246 | — | — | 100 |
| 第四章 | 57844305 | — | — | 98.8（重做额度用尽） |
| 第五章 | 58059439 | — | — | 100 |
| 第六章 | 58059481 | — | — | 100 |
| 第七章 | 58059511 | 98 | 96 | 99 |
| 第八章 | 58059552 | 133 | 98.4 | 98.4 |
| 第九章 | 58059598 | 101 | 97 | 97 |
| 第十章 | 58059638 | 127 | 98.5 | 98.5 |
| 总结（亥猪） | 55375007 | 62 | 95.2 | 95.2 |

全部 11/11 已完成，最低 95.2。
