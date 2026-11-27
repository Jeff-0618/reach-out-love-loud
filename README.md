# Reach Out · Love Loud

Christmas 2026 圣诞活动互动说明，保留紫金色视觉和「我们爱，因为神先爱我们」（约翰一书 4:19）。

正式网站：https://reach-out-love-loud.vercel.app/

## 3D 房间演示

Darkness 可直接点选立体星星，Lost 可观察人物绕开示范障碍、传笔、摘眼罩和返回 0 号的完整过程。左右拖动或用按钮旋转、俯视及复位。手机可纵向滚动页面。

可随时切换到简图与编号列表。设备不支持 WebGL 时，自动使用简图；规则说明及其余互动仍可使用。3D 场景为玩法示意，尺寸、路线与灯光不代表实际场地设计。

3D 引擎 Three.js 0.187.0 随网站一并提供，不依赖外部 CDN。许可证见 `vendor/THREE-LICENSE.txt`；WebGL 引擎仅在房间位于可视区域且有动画或交互时重绘。

## 内容与互动

- **Registration**：4 组 × 7 人的示范分配；每块拼图唯一且由其他组保管，可查每位组员手上及需要的拼图。
- **Darkness**：极微弱、很小盏的暖色灯；每组恰好 7 颗星星，点击后出现与实际拼图持有人对应的线索。推荐同时 1–2 组，3 组须按场地调整。
- **Lost**：昏暗暖光，比 Darkness 稍亮，房内有障碍物。0–7 号接力支持逐步、自动播放、暂停、重播和任意步骤跳转。
- **Search & Light**：合并的最后一关；找人物、双方同意后完成示范互动、领回拼图并归位。28 块拼图逐步揭晓完整画作。

本网站用于解释活动概念，并非现场报名或参与者管理系统。编号、人物关系与互动任务均为示范；Lost 的 0 号人选、白板任务、现场障碍布局与实际轮转仍待确认。游戏结束后的分享与祷告未另行编写。

## 本地使用

纯静态 HTML/CSS/JavaScript，无数据库、API 或第三方图片。通过任意静态网页服务器打开 `index.html`；请不要直接用文件协议打开模块版本。3D 完整包包含所有本地资源。较早的 `Reach_Out_Interactive_V3.html` 为二维离线单文件版本。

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
