# 5 分钟走查路线

想确认这仓库到底能不能用、值不值得留，按下面顺序看，每步都能独立验证。

## 1. 先跑测试（30 秒，不需要网络）

```powershell
cd NET-CLASS-SKILL
node tests/selftest.js        # 26 通过
node tests/e2e.js             # 8 通过（9 个检查点）
node tests/handler-compat.js  # 8 通过
```

零依赖，直接 `node` 就能跑。三项全绿说明：匹配算法、长轮询协议、OCS 处理器兼容都没问题。

## 2. 看桥接怎么接进 OCS（2 分钟）

| 文件 | 看什么 |
|---|---|
| `bin/tiku-server.js` | 打印的 JSON 就是 OCS「题库配置」；`type: "GM_xmlhttpRequest"` 是硬要求 |
| `lib/server.js` | `POST /tiku` 挂起 → `agent/answer` 唤醒，长轮询的核心 20 行 |
| `lib/matcher.js` | 从 OCS 搬来的匹配逻辑，注意多选 `===` 拼接 |

## 3. 看实战手册（2 分钟）

- `references/chaoxing-mooc2.md` §11 —— **纯 HTTP 通道**，本轮最大的效率跃迁：
  100+ 题的作业从「点 DOM」变成「一次 GET + 一次 POST」，2 分钟一份。
- 同文件 §11.3 —— POST 四个必填项，少一个就 `无效的参数：code-1`，这是踩过的坑。
- `references/chaoxing-exam.md` —— 考试流程 + 10 分钟交卷闸门。

## 4. 看数据（1 分钟）

README 的「状态」表：

- 社会主义发展史：6 份作业，82.6 / 66 / 65 / 70 / 64 / 72.5 → 全部重做至 **100**
- 中国近现代史纲要：11 份作业 **11/11 完成**，100 × 5、99、98.8、98.5、98.4、97、95.2

## 5. 可继续的方向

| 方向 | 说明 |
|---|---|
| 自动抄答案 | `work/view` 已能解析「正确答案」，可做成 `redo → 按正确答案回填` 一键脚本 |
| 并发 | 目前单队列串行；多课程并行需要按 `courseId` 分桶 |
| 判断题归一化 | 三处页面（考试/作业/重做）`data` 值域不同，已收进 `lib/matcher.js`，可再收敛一处 |
| 判分反馈 | `work/prompt` 只给总分；若要错题定位，得解析 `work/view` 的逐题得分 |

## 注意

- 仓库里**不含**任何账号、学号、cookie；手册里的个人信息已替换为占位符。
- `vendor/ocsjs/` 只是源码快照，用于对照「官方匹配算法到底怎么写的」，不参与运行。