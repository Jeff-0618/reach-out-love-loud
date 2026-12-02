# Builds the Drive workbook (xlsx) with the 5 requested tabs. Contains NO secrets: tokens are never exported.
import sys
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

out = sys.argv[1]
wb = Workbook()
HEAD = PatternFill('solid', fgColor='1D2133'); HF = Font(bold=True, color='EBC78B')

def sheet(title, headers, rows, widths=None, first=False):
    ws = wb.active if first else wb.create_sheet()
    ws.title = title
    ws.append(headers)
    for c in ws[1]:
        c.fill = HEAD; c.font = HF; c.alignment = Alignment(vertical='center', wrap_text=True)
    for r in rows:
        ws.append(r)
    for i, h in enumerate(headers, 1):
        ws.column_dimensions[get_column_letter(i)].width = (widths or {}).get(i, max(14, min(48, len(str(h)) * 2 + 4)))
    ws.freeze_panes = 'A2'
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = Alignment(vertical='top', wrap_text=True)
    return ws

# 1. Participants  (demo layout; real names/ids are exported from Admin after initialisation)
sheet('Participants', ['编号', '显示名称', '组别', '年龄段', '人物线索', '备注'], [
    ['P01', '测试员 1', 'A 琥珀组', '', '找 对应持有人（演示模式由系统自动生成）', '5 人 Demo 默认名单，可在 Admin 改名'],
    ['P02', '测试员 2', 'A 琥珀组', '', '', ''],
    ['P03', '测试员 3', 'B 月白组', '', '', ''],
    ['P04', '测试员 4', 'B 月白组', '', '', ''],
    ['P05', '测试员 5', 'C 松绿组', '', '', ''],
    ['', '', '', '', '', '正式名单：Admin → 导出「参与者 CSV」后粘贴到这里；或在 Admin 粘贴「姓名,组别,年龄段,人物线索」初始化。'],
], {1: 10, 2: 16, 3: 14, 4: 10, 5: 40, 6: 50}, first=True)

# 2. QR Assignment (safe identifiers only)
sheet('QR Assignment', ['参与者ID', '参与者', '所持拼图', '拼图归属组别', 'QR token 标识(仅首尾4位)', '短代码末4位', '加入凭证标识(缩略)', '说明'], [
    ['', '', '', '', '', '', '', '由 Admin →「QR 分配 CSV」导出后粘贴。完整 token 永远不要放进表格；每次重新初始化都会换新。'],
], {1: 12, 2: 14, 3: 10, 4: 14, 5: 24, 6: 12, 7: 20, 8: 60})

# 3. Puzzle Status
sheet('Puzzle Status', ['拼图编号', '归属组别', '持有人', '是否领取', '领取者', '领取时间', '领取方式', '画作种子位置 x,y'], [
    [1, '(随机分配)', '', '否', '', '', '', '0.52, 0.12  顶部天使'],
    [2, '(随机分配)', '', '否', '', '', '', '0.26, 0.50  圣母'],
    [3, '(随机分配)', '', '否', '', '', '', '0.72, 0.40  约瑟'],
    [4, '(随机分配)', '', '否', '', '', '', '0.46, 0.68  婴孩与马槽'],
    [5, '(随机分配)', '', '否', '', '', '', '0.78, 0.84  右下天使'],
    ['', '', '', '', '', '', '', '拼图编号↔位置固定；归属组别/持有人每次初始化随机生成。实时数据以数据库为准，此表只是导出快照。'],
], {1: 10, 2: 14, 3: 14, 4: 10, 5: 14, 6: 22, 7: 10, 8: 38})

# 4. Scan Audit
sheet('Scan Audit', ['扫描时间', '轮次', '参与者', '参与者组', '目标拼图', '结果', '已撤回', '请求ID'], [
    ['', '', '', '', '', '', '', '由 Admin →「扫码记录 CSV」导出后粘贴。结果包括：成功 / 已领取 / 错误组别 / 无效二维码 / 扫自己 / 未开放 / 旧一轮 / 管理员解锁。'],
], {1: 22, 2: 8, 3: 14, 4: 10, 5: 10, 6: 16, 7: 8, 8: 40})

# 5. Testing  (honest results as of 2026-12-02 - see Test Report)
P, U, N = '通过', '未测试', '部分'
tests = [
    [1, '5 个测试身份正确初始化', '自动化 + 浏览器', P, '数据库测试 + Admin 数据校验「全部通过」(本地 PGlite)', ''],
    [2, '5 个 QR Code 互不重复', '自动化', P, '唯一约束 + 测试断言', ''],
    [3, '第一位玩家成功扫描，屏幕点亮一块', '自动化 + 浏览器', P, '手机端短代码 → 服务器 → 大荧幕 1 块点亮 + 铃声计数 1', '真机相机扫描未测'],
    [4, '同一人再次扫描 → 已领取', '自动化 + 浏览器', P, '提示文字与要求一致，进度不增加', ''],
    [5, '另一台手机扫描同一块 → 不能重复', '自动化', P, '同组另一人 → already_claimed', ''],
    [6, '扫错组别 → 不增加进度、不消耗二维码', '自动化 + 浏览器', P, '之后正确的组仍可领取', ''],
    [7, '输入无效二维码 → 错误提示', '自动化 + 浏览器', P, '含 SQL 注入样例/超长字符串', ''],
    [8, '手机刷新后进度保留', '浏览器', P, '进度来自服务器', ''],
    [9, '换手机重新进入有效身份，进度保留', '浏览器', P, '全新页面用加入链接进入，进度一致', '未用真实第二台手机'],
    [10, '两台设备同时领取一块，只有一次成功', '自动化', N, 'PGlite 单连接串行化：1 成功 + 3 已领取', '真正多连接并发需用 tests/game/live-concurrency.mjs 在 Supabase 上验证'],
    [11, '大荧幕刷新后，已点亮区域保留', '浏览器', P, '发现并修复 1 个缺陷（图片晚于状态加载时清零）后通过', ''],
    [12, '五块完成后画作完整揭晓（经文淡入）', '浏览器', P, '全图 + 经文 + 右上角解释均出现', '音效未能在面板中实际听到'],
    [13, 'Admin 重置后可重新演示', '自动化 + 浏览器', P, '重置弹窗：错误确认词按钮禁用，输入 RESET 才执行；旧一轮请求被拒；换代；写入审计', ''],
    ['13b', 'Admin CSV 导出 / QR 卡打印', '浏览器', P, '5 种 CSV 均不含完整 token；QR 卡 5 张 / 10 个二维码', '真实打印/另存 PDF 未测'],
    [14, '相机权限被拒绝有备用方案', '浏览器', P, '浏览器面板真实拒绝相机 → 显示备用提示，可手动输入短代码', ''],
    [15, '音效被阻止不影响扫码', '浏览器', P, '静音/未解锁时扫码与点亮正常', ''],
    [16, '手机窄屏 / 桌面 / 16:9 画面', '浏览器', N, '375×812 与 1600×900 已看；真实投影机未测', ''],
    [17, '断网、重连、恢复状态', '浏览器', P, '断网显示横幅 → 恢复后自动同步，离线期间的点亮静默补上，无重复铃声', ''],
    [18, '管理员页面不可被普通玩家访问', '自动化 + 浏览器', P, '玩家 token / 随机 token 调用所有 admin 函数均 UNAUTHORIZED；页面有口令登录墙', ''],
    ['—', 'Supabase 云端部署 / Vercel Preview', '—', U, '连接器仍待授权，尚未部署', '见交接清单'],
]
sheet('Testing', ['#', '测试案例', '方式', '结果', '证据 / 修复记录', '备注 / 剩余风险'], tests, {1: 5, 2: 38, 3: 16, 4: 10, 5: 56, 6: 46})
wb.save(out)
print('ok', out)
