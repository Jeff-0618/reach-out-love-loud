# Reach Out · Love Loud

Christmas 2026 圣诞活动互动说明，保留紫金色视觉和「我们爱，因为神先爱我们」（约翰一书 4:19）。

## 内容与互动

- **Registration**：4 组 × 7 人的示范分配；每块拼图唯一且由其他组保管，可查每位组员手上及需要的拼图。
- **Darkness**：极微弱、很小盏的暖色灯；每组恰好 7 颗星星，点击后出现与实际拼图持有人对应的线索。推荐同时 1–2 组，3 组须按场地调整。
- **Lost**：昏暗暖光，比 Darkness 稍亮，房内有障碍物。0–7 号接力支持逐步、自动播放、暂停、重播和任意步骤跳转。
- **Search & Light**：合并的最后一关；找人物、双方同意后完成示范互动、领回拼图并归位。28 块拼图逐步揭晓完整画作。

本网站用于解释活动概念，并非现场报名或参与者管理系统。编号、人物关系与互动任务均为示范；Lost 的 0 号人选、白板任务、现场障碍布局与实际轮转仍待确认。游戏结束后的分享与祷告未另行编写。

## 本地使用

纯 HTML/CSS/JavaScript，无数据库、API、第三方图片或运行时依赖。通过任意静态网页服务器打开 `index.html`；请不要直接用文件协议打开模块版本。另附的 `Reach_Out_Interactive_V3.html` 为可离线直接打开的单文件版本。

运行规则检查（Node.js 18 或更新版本）：

```sh
npm test
```

## Vercel 部署

导入 `Jeff-0618/reach-out-love-loud`，使用仓库内的 `vercel.json`。

- Framework Preset：Other
- Root Directory：仓库根目录
- Build Command：留空
- Install Command：留空
- Output Directory：`.`

无需环境变量。将项目连到该 GitHub 仓库后，后续提交可由 Vercel 自动部署。正式公开链接需以 Vercel 返回并实际验证的部署结果为准。

## 文件

`model.mjs` 保存拼图分配、星星及 Lost 步骤；`app.mjs` 实现互动；`styles.css` 包含手机、平板、桌面及减少动态效果的适配。所有演示状态只保存在当前页面，刷新后重置，不收集参与者资料。

验证记录见 `VALIDATION.md`。
