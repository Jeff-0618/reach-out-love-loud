# 裹着心的光 — Christmas Interactive Puzzle System (`/game`)

Search & Light 站的线上互动系统：手机扫码领取拼图 → 云端数据库确认 → 大荧幕上的历史画作温柔点亮 → 全部完成后画作与经文完整揭晓。
本模块**独立**加入现有静态站（`reach-out-love-loud`），不改动原有 Darkness / Lost / Search & Light 概念演示。

| 路由 | 用途 |
| --- | --- |
| `/game` | 玩家（手机）。用卡片上的**登录二维码**进入（`/game#j=<token>`）；页面只有：名字、组别、扫描按钮、本组进度、扫描记录 |
| `/game/screen` | 大荧幕（16:9，投影/LED）。默认就是正式活动（`formal`）；`?calm=1` 减少动态；`?mute=1` 静音 |
| `/game/admin` | 管理员（口令保护） |

## 大荧幕的拼图概念（jigsaw tiles）

* **真正的拼图形状**：每个人的格子是带凸起（tab）和凹口（blank）的拼图块，相邻两块的凹凸完全吻合（`assets/js/jigsaw.mjs`，经典贝塞尔拼图边；画作四周保持平直）。合拢时各组拼块的外缘凹凸互相咬合。
* **每组一块拼块**：55 人分 7 组（9、9、8、8、8、8、5）→ 画作被切成 7 块。切块、块内每个人的格子（A1…A7）由
  `assets/js/puzzle-layout.mjs` 按“组 + 拼图归属”确定性计算，大荧幕和后台地图用同一份布局。
* **一开始只有迷雾**：拼块彼此分开、缩小、轻微倾斜，中间留出大空隙；块里是暗色迷雾，画作完全看不见，只显示组名和每个人的位置标签。
* **点亮一块拼图 = 点亮那一格**：该格对应的那一角画作显出真彩色，伴随暖光、涟漪、光粒和铃声；该组全部点亮时拼块边缘变亮并响两声提示音。
* **全部点亮后才合拢**：所有拼块滑到一起（约 4 秒，带上升的铺底音与铃声，接缝处有一线光），合成完整画作，随后经文与解释淡入。
* 刷新页面 / 断网重连：已点亮的格子立即恢复，不重复播放；已完成的游戏直接显示合拢后的画作。后台重置：拼块重新分开，亮处渐渐暗下去。
* 重播、聚光灯、彩排预览（后台“大荧幕遥控”）都按这套拼块工作。

## 架构

```
手机 / 大荧幕 / 管理员 (纯静态页面, 无构建步骤, Vercel 托管)
        │  HTTPS  POST {SUPABASE_URL}/rest/v1/rpc/game_*     (只用公开的 anon / publishable key)
        ▼
Supabase PostgreSQL ── public.game_* 函数 (SECURITY DEFINER, 在函数内部校验玩家 token / 管理员会话)
                       └─ game.* 表 (不对外暴露, 全部开启 RLS 且无策略)
```

* **唯一事实来源 = PostgreSQL**。`localStorage` 只保存“我是谁”（join token），从不保存领取状态。
* 所有规则（原子领取、幂等、换代、限流、审计）都在 `supabase/migrations/20261202000000_game_core.sql` 里。
  浏览器里**没有任何服务端密钥**；不需要 Vercel 环境变量。
* 实时同步：大荧幕每秒轮询完整状态（`game_state`，50 块拼图约 7 KB），失败自动退避重连，恢复后重新读取完整状态；
  不依赖一次性 WebSocket 消息。数据库在每次变更后还会尝试发一条 Supabase Realtime broadcast（`game:<slug>`，可选加速，当前前端未订阅）。
* 技术选择说明：未使用 Next.js —— 现有站是无构建的静态站；独立子目录 + 纯 ES 模块 + 数据库函数，
  可以在**不改 Vercel 项目设置**的情况下以 Preview 部署，且不影响现有页面。

## 固定二维码卡（正式活动，55 个座位）

每个**座位**有两个永远不变的二维码，可以提前印好：

| 码 | 内容 | 用途 |
| --- | --- | --- |
| ① 登录码 | `/game#j=<32 位密钥>` | 本人扫一次，手机就变成这个座位；以后任何时候再扫，都回到**同一个**账号 |
| ② 拼图码 | `/game#p=<32 位密钥>` | 其他玩家扫它，点亮这个座位持有的那一块 |

* 密钥保存在 `game.seat_keys`（座位号 → 登录密钥 / 拼图密钥 / 8 位短代码），迁移时预先生成 120 个座位。正式活动（`formal`）**只使用这些固定密钥**。
* **重置、重置并开始、重新分组、人数 45→48→40，都不会改变任何一张卡**（`tests/game/cards.test.mjs` 逐项验证）。拼图码属于“持有人的座位”，而不是会被重新洗牌的拼图编号。
* 卡片上**不写组别**（人数变了组别可能变），组别在手机里显示；多出来的座位用事先多印的备用卡。
* 主持人后台**没有**「重新生成二维码」按钮（防误触）；数据库里的 `game_admin_regen_join / regen_qr` 函数仍在，只有技术人员用 SQL 才能换一张已印的卡（服务器要求输入 `REGEN`）。
* 后台「总览 → 开场前检查」显示**二维码指纹**（所有座位密钥的 SHA-256 前 8 位）；打印页每页页眉印着同一个指纹，两处一致 = 手里的卡就是系统现在认的那一批。
* 5 人 Demo 已退役：网页和后台不再显示它（数据库里的 `game_admin_init_demo` 只给本地测试用）。后台已**没有**「初始化」按钮（重新初始化会重洗「谁找谁」、清空名字），活动数据由技术人员用 SQL（`game.init_event`）创建。
* **务必保持域名** `reach-out-love-loud.vercel.app` 不变：二维码里编码的是完整网址。
* 登录码就是账号钥匙：谁拿着那张卡，就能进入那个账号。请把登录码发给本人，不要拍照外传；拼图码可以给任何人看。

## 参与匹配与备用卡

`20261206090000_active_roster_reserves.sql` 支持在不重新初始化活动的情况下设置实际参加匹配的座位。拼图总数、座位分组、持有的拼图、登录码、拼图码及短码均保持原样；参与者只寻找其他组已启用的参与者，组内各人的目标会分散到多个其他组。没有启用的备用卡不出现在寻找目标中，拼图仍可由主持人手动点亮。

由数据库管理员在未开始且没有领取进度时调用 `game.configure_active_roster(event_uuid, active_seats)`；也可使用需管理员会话的 `game_admin_configure_roster`。函数校验活动状态和全部二维码，拒绝会丢失进度的调整，不会重建活动或改玩家姓名。

临时来宾使用原备用卡：后台「玩家 / 排障」选择该卡 →「新朋友到场：启用备用卡」。系统把来宾插入一组未完成的跨组配对，已完成的进度不变。后台结果会显示两张线索卡的新领取人，工作人员应同时调整实体线索卡。若备用拼图已经手动点亮，须先撤回；若没有可调整的未完成配对，系统会拒绝启用，由主持人安排。全场总数始终保持 55 块。重置只清进度，保留已启用名单和配对。

## 当天不掉链子：重置 / 开始

* 「**重置并立即开始**」：清空进度并立刻进入「进行中」，没有“扫了却不亮”的空档。彩排后、开场前用它。
* 「重置（回到未开始）」：之后必须再按「开始」，期间玩家扫码会被挡住——后台会用红色横幅提醒。
* 手机在重置前停留在旧一轮时：服务器返回新的轮次号，手机**自动用新一轮重试一次**，玩家不需要重扫（已在浏览器里实测：旧一轮的扫描 → `stale_generation` → 自动重试 → 成功并点亮）。
* 总览页「开场前检查」一眼看：数据校验、二维码是否固定、游戏状态、大荧幕在线且同步、玩家手机在线数。
* 万一手机或网络出问题：后台「手动点亮」、「代为领取」、手机端 8 位短代码都走同一套服务器验证。
## 数据库设计（`game` schema）

| 表 | 关键字段 |
| --- | --- |
| `events` | `id`, `slug`(`demo` / `formal`), `name` |
| `game_sessions` | `event_id`(唯一), `mode`(`demo`/`formal`), `status`(`lobby`/`running`/`paused`/`completed`/`ended`), `active_generation`, `version`, `started_at`, `completed_at`, `config` |
| `groups` | `(event_id, id)`, `name`, `color` |
| `participants` | `id`, `event_id`, `seq`, `display_name`, `group_id`, `participant_code`, `age_band`, `clue`, **`join_token`**(身份凭证), `holder_piece_id`, `target_player_id`, `auth_ref` |
| `puzzle_pieces` | `id`, `event_id`, `piece_no`, `owner_group_id`(需要它的组), `holder_player_id`(唯一持有人), **`qr_token`**(二维码里的随机密钥), `short_code`(手动输入), `position`, `status`, `claimed_at`, `claimed_by`, `claimed_via` |
| `claims` | 每一次扫描（含被拦截）：`generation`, `piece_id`, `scanner_player_id`, `outcome`, `request_id`, `superseded`, `created_at` |
| `admin_audit` | 管理员每个修改动作 |
| `admin_credentials` / `admin_sessions` / `admin_login_failures` | 管理员口令（加盐哈希）/ 12 小时会话（只存哈希）/ 登录失败锁定 |
| `screen_heartbeats` | 大荧幕心跳（Admin 的“画面同步状态”） |

四种互不相同的东西：**玩家身份凭证**（`join_token`）、**对外展示的 QR**（`qr_token`，不是可预测的 ID）、
**拼图 ID**（`piece_no`/uuid）、**拼图归属组别**（`owner_group_id`）与**持有人**（`holder_player_id`）。

### 领取算法（`game_claim`）
1. 校验 join token → 玩家；2. `SELECT … FOR UPDATE` 锁住本活动的 session 行（同一活动的领取被串行化）；
3. 幂等：同一 `(玩家, request_id)` 直接返回第一次的结果；4. 限流（10 秒 ≥15 次拒绝）；
5. 校验 `generation`（重置后旧一轮的请求→`stale_generation`）；6. 活动必须 `running`；
7. 二维码/短代码必须属于本活动；8. 不能扫自己；9. 拼图必须属于本组（错组**不消耗**二维码）；
10. `UPDATE … WHERE status='available'`（条件更新）+ 部分唯一索引 `claims_one_success_per_piece` 兜底；
11. 全部领取 → `status=completed`。

### 拼图分配规则（`game.init_event`）
参与者按组连续排列；“拼图归属槽位”用同样的组顺序排列后**整体旋转 k = 最大组人数**。只要最大组 ≤ 总人数的一半，就保证
① 没有人持有自己组的拼图，② 每组恰好拥有“组员数”块拼图。不满足时直接报 `INFEASIBLE`。初始化末尾会运行
`game.validate_event`（唯一编号、唯一持有人、归属组合法、无孤儿拼图、每组数量正确、token 不重复、坐标合法），失败则整个事务回滚。
人数、组数完全可配置（已测试 4×7=28、9×5=45、5 组 20 人、不等分 5 组、2 组）。

## 部署（Supabase + Vercel）

1. **Supabase**：新建免费项目 → SQL Editor 依次执行
   * `supabase/migrations/20261202000000_game_core.sql`
   * `supabase/migrations/20261204000000_game_hints.sql`（第 4 关「提示」：主持人分步向全部玩家开放「要找的人」的卡号 / 名字；可重复执行）
   * `select game.set_admin_passcode('<你自己设定的、≥10 位的管理员口令>');`
2. 把项目的 **Project URL** 与 **anon / publishable key**（公开值）填进 `game/assets/js/config.js` 并提交。
   *不要*填 `service_role` / secret key。
3. 推送分支到 GitHub → Vercel 自动生成 Preview（现有项目无需改设置）。
   若 Preview 受 Vercel “Deployment Protection” 保护，手机会被要求登录：在 Vercel 项目 Settings → Deployment Protection 关闭对 Preview 的保护，
   或测试通过后把该分支合并到 `main`（新增的只是 `/game/*` 新页面）。
4. （仅本地开发）打开 `/game/admin` → 口令登录 → 选 `demo` 活动（由技术人员用 SQL / 本地 `dev/server.mjs` 先建好）→ ▶ 开始 → “打印 QR 卡 / 复制加入链接”发给 5 位测试者。

## 正式活动：55 个座位 · 7 组

线上的 `formal` 活动现在是 **55 个座位、7 组（A 9、B 9、C 8、D 8、E 8、F 8、G 5）**。后台**不再提供**初始化 / 改人数组数的功能：人数、分组、名字、「谁找谁」、二维码都已固定，主持人只能「重置」（只清扫码进度，不改名字、不改谁找谁、不改二维码）。如果将来真的要改人数或分组，由技术人员用 SQL 调用 `game.init_event`（会重新洗牌「谁找谁」、清空名字，已印卡片的颜色和卡号要对得上 `cardcode.mjs`）。
**座位 → 组别按已印好的卡固定**（`game/assets/js/cardcode.mjs` 的 `printedSeatGroups`）：座位 1–45 永远是 A1–A8、B1–B8、C1–C8、D1–D7、E1–E7、F1–F7；46–50 = D8、E8、F8、A9、B9（补印）；51–55 = G1–G5（新增的第 7 组）。
「打印二维码卡」页可按座位范围补印；大荧幕地址 `/game/screen?e=formal`。实际到场人数少于座位数时，空座位持有的拼图由主持人在后台「手动点亮」。画作上的拼图“种子位置”由 `layoutSeeds(n)` 自动均匀分布。
**导出 Excel 名单**：后台「玩家 / 排障」页顶部的按钮（设置页的导出行里也有）会下载一份 CSV（Excel 直接打开）：卡号、姓名、组别、要找的卡号、要找的人姓名、要找的人组别、「A2 找 F7」，按组和卡号排序。名字是玩家自己在手机上输入的，没输入时显示默认的「玩家 NN」。

## 多设备同时在线：怎样保持顺畅

实测（2026-12-05，线上 Supabase，50 部手机每 3 秒 + 1～2 块大荧幕每秒 + 50 人在同一瞬间扫码）：一次请求中位数约 40 毫秒、p95 约 60 毫秒，无任何错误；50 个同时领取在 0.5 秒内全部成功；满载时数据库每秒只用约 2% 的一个核。所以瓶颈从来不在数据库，而在“设备自己别添乱”：

* **手机和后台不用 `setInterval`**，改用 `game/assets/js/poller.mjs`：同一设备永远只有一个请求在途（网慢时不会越堆越多）、±15% 随机抖动（50 部手机不会在同一瞬间一起问）、服务器变慢或断网时自动放慢 / 指数退避（手机最长 8 秒、后台最长 6 秒），恢复后第一次成功就回到 3 秒；锁屏或页面隐藏时不发请求，亮屏后 0.4 秒内补一次。
* **后台**只在数据真的变了才重画页面（时钟类字段不算变化；在线灯做了分档），不再每 3 秒重建一次整个页面（不丢滚动位置、不吞点击）；活动列表每 15 秒才取一次；非「记录」页只取最近 80 条扫描；导出扫描记录时才取全部。
* **大荧幕**：背景天空画布封顶 1600×900（CSS 拉伸，肉眼无差别）、20 帧/秒；`game/assets/js/frame-governor.mjs` 监测帧率，**持续低于 20 帧/秒**（旧投影电脑 / 无独显）会自动切到「安静模式」并在大荧幕的状态栏显示“已自动简化动画”（不会被保存；主持人按 `C` 可自己切换）。后台页面与大荧幕页面都会申请屏幕常亮（Wake Lock），电脑不会中途变暗或休眠。
* 压力测试脚本：`node dev/loadtest.mjs micro`（进程内数据库每个调用的耗时）、`node dev/loadtest.mjs http --local http://localhost:8787 --phones 50`（本地）；对线上要自己提供临时测试活动的 token 文件，**不要对 `formal` / `demo` 做压测**。

## 本地开发与测试

```powershell
cd dev ; npm install            # 只需一次；PGlite = 进程内 Postgres，运行与线上相同的迁移 SQL
cd .. ; npm run test:game       # 数据库 + 画作模型测试
node dev/server.mjs             # http://localhost:8787  (/dev/links 列出测试用加入链接)
```

## 已知限制
* 二维码可被拍照复制，无法在技术上保证线下互动真的完成；UI 已提示“先互动、再扫码”，正式活动可增加持有人确认。
* 真实相机扫码依赖手机浏览器 + HTTPS（iOS Safari / Android Chrome 均可）；相机失败可用 8 位短代码，走同一服务端验证。
* 管理员口令连续错误 8 次会锁定 5 分钟（也会短暂挡住真正的管理员）。
* 并发测试在 PGlite（单连接）里被串行化；真正的多连接并发需要在已部署的 Supabase 上用 `tests/game/live-concurrency.mjs` 验证。

* 登录码没有绑定设备：拿到那张卡（或其照片）的人就能登录那个座位。已做的保护：换账号前手机会先询问；后台没有换卡按钮（只有 SQL 能换已印的卡，且服务器要求 `REGEN`）；登录码只发给本人。如需更严（例如首次登录后锁定设备），属于后续可选功能，**尚未实现**。
* Supabase 免费项目长时间无人使用会被暂停：活动前一天打开一次后台确认能登录。

## 素材与许可
见 `game/ASSETS.md`。
