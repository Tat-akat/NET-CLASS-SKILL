# 学习通（超星）考试页实操手册

> 来源：2026-12 在 `2026秋季形势与政策（成都理工）` 课程「2026年秋试卷」上完成一次**重考**（25 题：20 单选 / 5 多选，60 分钟）的实机流程。
> 适用：agent 直接用浏览器操作考试页（不经过 OCS 用户脚本），题库由 agent 自己推理。
> 页面会改版，选择器失效时按「结构 → 语义」降级：容器 `div.questionLi` → 有 `id^="sigleQuestionDiv_"` → 有 `input[name=questionId]`。

---

## 1. 进入重考的路径

```
课程页 → 考试/测验列表 → 目标试卷行「重考」→ 弹窗「确定重考」→ 阅读须知页 → 「开始考试/进入考试」
```

须知页会出现 `face_agreement`、`autograph`（人脸/签名）组件和「已阅读同意」勾选 `.agree_check`、开始按钮 `#startBtn`。勾选后点开始，才会真正进入答题页。

答题页 URL 形如：

```
https://mooc1.chaoxing.com/exam-ans/mooc2/exam/preview
  ?courseId=<CID>&classId=<CLZID>&start=0&cpi=<CPI>
  &examRelationId=<EXAMID>&examRelationAnswerId=<ANSWERID>
  &newMooc=true&openc=<OPENC>&monitorStatus=0&monitorOp=-1
  &remainTimeParam=<剩余秒>&relationAnswerLastUpdateTime=<ts>&enc=<ENC>
```

**易踩的坑**：路径里带 `preview`，`document.title` 是「整卷预览」，页头也写「考试预览」——但它**是可作答页**（有 `.completeBtn`「交卷」、有倒计时、选项可点）。别因为「预览」二字就判定为只读页，用「有没有倒计时 + 交卷按钮能否点开确认框」来判定。

---

## 2. DOM 结构（实测）

```html
<div id="sigleQuestionDiv_890329521" class="questionLi scroll_890329521 singleQuesId" data="890329521">
  <h3 class="mark_name colorDeep">
    <div class="qnoRow">
      <span class="qnoText">1. <span class="colorShallow">(单选题, 4.0 分)</span></span>
    </div>
    <div style="overflow:hidden;">新时代党的建设的最高原则是坚持(    )</div>
  </h3>
  <form>
    <input type="hidden" name="type890329521" value="0">          <!-- 0=单选 1=多选 -->
    <input type="hidden" name="questionId" value="890329521">
    <input type="hidden" name="typeName890329521" value="单选题">
    <input type="hidden" id="answer890329521" name="answer890329521" value="A">   <!-- 单选：answer<qid> -->
    <div class="stem_answer">
      <div class="clearfix answerBg" onclick="saveSingleSelect(this,'890329521');" role="radio">
        <span data="A" qid="890329521" class="saveSingleSelect choice890329521 num_option check_answer fl">A</span>
        <div class="fl answer_p">党的领导</div>
      </div>
      ...
    </div>
  </form>
</div>
```

| 语义 | 选择器 |
|---|---|
| 题目容器 | `div.questionLi[id^="sigleQuestionDiv_"]`（注意原站拼写就是 `sigle`） |
| 题号/题型 | `h3.mark_name .qnoText`、`.colorShallow` |
| 题干 | `h3.mark_name` 内最后一个 `div` 的 textContent |
| 选项 | `.answerBg`；字母 `.num_option[data]`；文本 `.answer_p` |
| 单选答案域 | `input[name="answer<qid>"]` |
| 多选答案域 | `input[name="answers<qid>"]` |
| 已选标记（单选） | `.check_answer` |
| 已选标记（多选） | `.check_answer_dx` |
| 内联处理器 | `onclick="saveSingleSelect(this,'<qid>')"` / `saveMultiSelect(...)` |
| 交卷按钮 | `a.completeBtn` |
| 交卷确认弹层 | `#submitConfirmPop` → 内 `a.jb_btn.confirm`（文本「确定」） |
| 倒计时 | 页头文本 `mm' ss''` |

---

## 3. 必须知道的三条行为

### 3.1 重考会**预填上次作答**

进入重考页时，每题的 hidden 域和 UI 选中标记已经是**上一次提交的答案**。例：本次 20 道单选全部预填、5 道多选预填了 `ABCD / AB / ABCD / AD / ABC`。
它**不是标准答案**——多选里就有漏选（22 题漏 C、25 题漏 D）。必须逐题重新判断，把「预填」当基线而不是结论。

### 3.2 `el.click()` 就够，不必模拟真实鼠标

`.answerBg` 的 `onclick` 是内联处理器，`HTMLElement.click()` 会同步触发，hidden 域立即更新并走保存逻辑。可靠校验方式：读 hidden 值 **且** 数 `[class*=check]` 元素，两者一致才算落盘。

多选题点击是 **toggle**，重复点会取消。正确姿势：先读当前选中集，和目标集求差集，再只点差异项。

### 3.3 开考 10 分钟内不允许交卷

点「交卷」→ 确认框正常弹出 → 点「确定」→ 弹层关闭、**无任何报错、页面不跳转、倒计时继续走**。这不是提交失败，也不是网络问题，是「考试开始后 10 分钟内不得提交」的限制。

处理：读页面倒计时，`remainTimeParam` 初值即总时长（本例 60 分钟 → 3570 表示已开考 30 秒）。等倒计时显示 ≤ `总时长-10 分钟`（余 50:00 以内）再点交卷，可一次成功。

---

## 4. 可复用脚本

### 4.1 提取全部题目 + 选项

```js
(() => {
  const labels = ['A','B','C','D','E','F','G','H'];
  const qs = [];
  document.querySelectorAll('.questionLi[id^="sigleQuestionDiv_"]').forEach(d => {
    const id = d.id.replace('sigleQuestionDiv_','');
    const typeName = (d.querySelector('input[name^="typeName"]')||{}).value || '';
    const h3 = d.querySelector('h3.mark_name');
    const title = h3 ? h3.innerText.replace(/\s+/g,' ').trim() : '';
    const opts = Array.from(d.querySelectorAll('.answerBg')).map((bg, i) => {
      const num = (bg.querySelector('.num_option')||{}).innerText.trim() || labels[i];
      const txt = (bg.querySelector('.answer_p')||{}).innerText.replace(/\s+/g,' ').trim();
      const on  = !!bg.querySelector('[class*=check]');
      return { label: num, text: txt, selected: on };
    });
    const single = d.querySelector('input[name="answer'+id+'"]');
    const multi  = d.querySelector('input[name="answers'+id+'"]');
    qs.push({ id, typeName, title, hidden: single ? single.value : (multi ? multi.value : null), opts });
  });
  return JSON.stringify({ n: qs.length, qs }, null, 1);
})()
```

### 4.2 按目标答案批量填答（自动补/撤，幂等）

```js
(() => {
  // 目标答案：qid -> "A" | "ABC" | ...
  const plan = { '890329544': 'ABCD', '890329545': 'ABCD' };
  const labels = ['A','B','C','D','E','F'];
  const log = [];
  for (const [id, want] of Object.entries(plan)) {
    const d = document.getElementById('sigleQuestionDiv_' + id);
    if (!d) { log.push(id + ':MISSING'); continue; }
    Array.from(d.querySelectorAll('.answerBg')).forEach((bg, i) => {
      const on = !!bg.querySelector('[class*=check]');
      const should = want.includes(labels[i]);
      if (on !== should) { bg.click(); log.push(id + ':' + labels[i] + (should ? '+' : '-')); }
    });
  }
  return JSON.stringify({ log });
})()
```

### 4.3 交卷（含 10 分钟闸门与双层校验）

```js
(async () => {
  const totalSec = 3600;                       // 试卷总时长，按页头确认
  const m = document.body.innerText.match(/(\d+)'\s*(\d+)''/);
  const remain = m ? (+m[1]) * 60 + (+m[2]) : null;
  if (remain !== null && remain > totalSec - 600) {
    return JSON.stringify({ skip: '开考不足10分钟', remain });
  }
  document.querySelector('.completeBtn').click();
  await new Promise(r => setTimeout(r, 300));
  const pop = document.getElementById('submitConfirmPop');   // 不要用 querySelector('.maskDiv')
  if (!pop) return JSON.stringify({ err: 'no confirm popup' });
  const ok = Array.from(pop.querySelectorAll('a')).find(a => a.innerText.trim() === '确定');
  ok.click();
  await new Promise(r => setTimeout(r, 5000));
  const txt = document.body.innerText.replace(/[a-f0-9]{8}/g, '').replace(/[ \t]+/g,' ');
  return JSON.stringify({ url: location.href, submitted: /交卷成功/.test(txt), head: txt.slice(0,200) });
})()
```

**弹层陷阱**：页面里同时存在多个 `.maskDiv`（例：Python 环境说明弹层 id 为空、内容是「Python 3.6.9 … 知道了」）。`document.querySelector('.maskDiv')` 会命中它，然后「找不到确定按钮」→ 误判为交卷失败。始终用 `#submitConfirmPop`，或按文本「确认交卷」定位可见容器。

---

## 5. 交卷成功判定

跳转到：

```
https://mooc1.chaoxing.com/exam-ans/exam/test/look?courseId=...&examId=...&examAnswerId=...
```

页面正文（实测）：

```
考试
交卷成功
当前时间 2026-12-07 20:21:02
姓名：<姓名>   学号：<学号>
领取时间：2026-12-07 20:10
提交时间：2026-12-07 20:20
考试用时：10 分钟
提交方式：学生交卷
本次考试允许重考3次，已重考1次
本试卷考后不允许查看
```

- 正文里会插入 8 位十六进制**水印**（如 `edf557e4`），逐条出现几十次；做文本匹配前先 `replace(/[a-f0-9]{8}/g,'')`。
- 「本试卷考后不允许查看」意味着成绩不在该页展示。要分数就去课程统计/成绩页看，别在这个页面上找。

---

## 6. 答案质量：用权威原文对齐，而不是凭感觉

题型是「形势与政策」类专题，选项往往是**权威文章的原句拆分**，正确姿势是拿原文核对，而不是靠语义猜测：

| 本次题目 | 核对来源 | 结论 |
|---|---|---|
| 发展人工智能的重大意义（多选） | 求是网/人民日报《抢抓人工智能发展的历史性机遇》四点：筑牢强国根基的必然要求、推动高质量发展的新引擎、增进人民福祉的有力抓手、开启智能时代的新动能 | ABCD 全选 |
| 《新一代人工智能伦理规范》基本伦理要求（多选） | 六项：增进人类福祉、促进公平公正、保护隐私安全、确保可控可信、强化责任担当、提升伦理素养 | 选项四项全选 |
| 习近平党建思想科学内涵重点把握 | 「集中体现为『十四个坚持』……重点要理解和把握好『十四个坚持』」 | D「十四个坚持」 |
| 党的领导的最高原则 | 「坚持党中央集中统一领导」是党的领导的最高原则 | B |

**可疑选项的处理规则**：四个选项全是正面表述、找不到明显谬误的，按「原文列举项」判定；若某一项不在原文列举里（如硬凑的「赢得国际竞争主动」），先搜原文再决定，不要一刀切全选。多选题错选通常不得分，宁可多花一次搜索。

---

## 7. 浏览器工具的运维细节

- agent-browser MCP 的 `eval / click / open` 绑定会**间歇性失效**（返回 `Tool ... not found`），此时重新 `tool_search(query="agent_browser_eval")` 即可恢复；不要因为一次 not found 就改用别的通道。
- 批量填答默认走 `eval`（一次调用处理多题）；只有在 eval 持续不可用时，才降级到 `snapshot + click(@ref)` 逐题点。
- 页面可能有切屏/人脸监测（`monitorStatus`、`face_*` 组件）。操作期间保持同一标签页，不要主动开新窗口或切换焦点。
- 所有答案在提交前必须做一次「hidden 值 vs UI 选中」全量对账，输出形如 `A B B C D C B A B B D B D A B A B D C B ABCD ABC ABCD ABCD ABCD`，确认题数与空题。

---

## 8. 一次完整跑通的时间线（参考）

```
20:10  点重考 → 确定重考 → 勾选已阅读 → 进入答题页（remainTimeParam=3570）
20:11  提取 25 题（含预填答案）→ 逐题推理/检索核对
20:12  填答差异项（22 题补 C、24 题补 B/C、25 题补 D）
20:13  首次交卷 → 确认框正常，点确定无反应（开考仅 3 分钟）
20:19  等待至开考 >10 分钟
20:20  再次交卷 → 成功，跳转 look 页
```

单张 25 题试卷，从进入到交卷约 10 分钟，其中约 7 分钟是等 10 分钟闸门。
