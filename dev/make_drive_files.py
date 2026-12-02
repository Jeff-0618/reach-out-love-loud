# Generates the files that get uploaded to Google Drive (no secrets inside). Usage: python make_drive_files.py <outdir> <repo>
import sys, os, hashlib, html, subprocess, re, shutil
out, repo = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

def page(title, body):
    return ('<html><head><meta charset="utf-8"><title>%s</title></head><body>%s</body></html>' % (html.escape(title), body))

def md_to_html(md):
    try:
        import markdown
        return markdown.markdown(md, extensions=['tables'])
    except Exception:
        # minimal fallback: headings, bullets, paragraphs
        lines, res, inlist = md.splitlines(), [], False
        for l in lines:
            if l.startswith('#'):
                if inlist: res.append('</ul>'); inlist = False
                n = len(l) - len(l.lstrip('#')); res.append('<h%d>%s</h%d>' % (n, html.escape(l.lstrip('# ').strip()), n))
            elif l.startswith(('* ', '- ')):
                if not inlist: res.append('<ul>'); inlist = True
                res.append('<li>%s</li>' % html.escape(l[2:]))
            elif l.strip():
                if inlist: res.append('</ul>'); inlist = False
                res.append('<p>%s</p>' % html.escape(l))
        if inlist: res.append('</ul>')
        return '\n'.join(res)

# 00 README (root)
readme = """
<h1>裹着心的光 — Christmas Event 2026</h1>
<p><b>经文</b>：我们爱，因为神先爱我们。——约翰一书 4:19</p>
<p>在黑夜里，光先临到我们；被爱包裹的心，也学会把爱传出去。</p>
<h2>这个文件夹</h2>
<ul>
<li><b>01 — Registration</b>：报名名单模板（姓名、组别、年龄段、人物线索）</li>
<li><b>02 — QR &amp; Puzzle</b>：参与者 / QR 分配 / 拼图状态 / 扫码审计 / 测试 工作簿（不含任何完整 token）</li>
<li><b>03 — Game Rules &amp; Props</b>：游戏规则与道具清单</li>
<li><b>04 — Artwork &amp; Media</b>：历史画作原图（公有领域）与来源/授权记录</li>
<li><b>05 — Demo &amp; Testing</b>：会议演示流程与测试报告</li>
<li><b>06 — Event Records</b>：活动当晚记录模板</li>
</ul>
<h2>系统</h2>
<ul>
<li>代码：GitHub <code>Jeff-0618/reach-out-love-loud</code>，分支 <code>feature/game-system</code>（模块路径 <code>/game</code>）</li>
<li>实时数据与扫码状态的唯一事实来源是 <b>数据库（Supabase PostgreSQL）</b>；Google Drive 只做资料归档，不是游戏数据库。</li>
<li>安全：玩家加入凭证与二维码完整 token 只存在数据库和打印的 QR 卡上，请勿上传到公开位置或公开表格。</li>
</ul>
<p><i>状态（2026-12-02）：代码与本地测试完成；Supabase / Vercel 云端部署待授权，见 05 — Demo &amp; Testing 的测试报告。</i></p>
"""
open(os.path.join(out, '00_README.html'), 'w', encoding='utf-8').write(page('README — 裹着心的光', readme))

# 01 roster template
open(os.path.join(out, '01_roster_template.csv'), 'w', encoding='utf-8-sig', newline='').write(
    '姓名,组别,年龄段,人物线索\n小明,A,青年,戴着红色围巾\n小红,A,少年,\n阿杰,B,成人,喜欢热可可\n小美,B,成人,\n阿伟,C,青年,\n')

# 03 rules & props
rules = """
<h1>游戏规则与道具</h1>
<h2>三个游戏的衔接</h2>
<ul>
<li><b>Registration</b>：领取卡片、写下特征及祝福、挂上圣诞树，并获得自己的 QR 身份与所持拼图。</li>
<li><b>Darkness</b>（10 分钟）：极微弱、非常小盏的暖色灯；建议两组同时进行；每组寻找属于自己颜色的 7 颗星星，星星里有指定人物线索与互动任务，把线索带到最后一关。</li>
<li><b>Lost</b>（10 分钟）：比 Darkness 稍亮的暖色灯；房间有安全障碍；0–7 号蒙眼传笔及声音引导；最后 7 号引导蒙眼的 0 号完成白板任务。（Demo 可先展示蒙眼画圣诞树及星星作为候选方案；0 号人选、白板任务、障碍布局待确认。）</li>
<li><b>Search &amp; Light</b>（10 分钟）：根据线索找到人物 → 先完成互动任务 → 取得对方 QR Code 并扫描 → 拼图自动在大荧幕点亮 → 全部组别完成后，完整画作揭晓。</li>
</ul>
<h2>Search &amp; Light 规则</h2>
<ol>
<li>每个人持有一块<b>其他组别需要的</b>拼图；每组需要找到与组员数相同数量的拼图。</li>
<li>先与对方完成指定的线下互动，再扫描对方的二维码；二维码可被拍照复制，请诚信使用。</li>
<li>扫错组别不会消耗二维码；已被领取的拼图不能重复领取；不能扫自己。</li>
<li>相机不能用时，输入对方二维码下方的 8 位短代码（同样经服务器验证）。</li>
<li>全部拼图领取完成后，画作完整显现，经文「我们爱，因为神先爱我们」淡入。</li>
</ol>
<p>不包含复杂小组分享、讲道、代祷或额外游戏（不在本次开发范围）。</p>
<h2>道具清单（草案，待确认）</h2>
<ul>
<li>个人 QR 卡（加入二维码 + 拼图二维码 + 短代码）— 由 Admin「打印 QR 卡」生成，只发给本人</li>
<li>Darkness：小暖色灯 × 每组 7 颗星星（内含人物线索与互动任务卡）</li>
<li>Lost：稍亮暖灯、安全障碍物、眼罩 × 8、笔、白板</li>
<li>大荧幕（16:9）+ 电脑/浏览器（Chrome/Edge，全屏）+ 音响</li>
<li>手机（玩家自备）；现场 Wi-Fi 或手机流量</li>
</ul>
"""
open(os.path.join(out, '03_rules_props.html'), 'w', encoding='utf-8').write(page('游戏规则与道具', rules))

# 04 artwork credits
art = """
<h1>画作与素材来源</h1>
<table border="1" cellpadding="4">
<tr><td>画家</td><td>Charles-André van Loo（Carle van Loo，1705–1765）</td></tr>
<tr><td>作品</td><td>L’Adoration des anges（天使的敬拜 / Adoration of the Angels），1751</td></tr>
<tr><td>馆藏</td><td>Musée des Beaux-Arts de Brest（据 Wikimedia Commons 文件页）</td></tr>
<tr><td>文件</td><td>972 × 1529 px，539,734 bytes（竖幅）</td></tr>
<tr><td>来源</td><td>Wikimedia Commons：File:Van LOO Carle 1751 L'adoration des anges.jpg</td></tr>
<tr><td>授权</td><td>Commons 标注 Public domain（公有领域），2026-12-02 取得</td></tr>
</table>
<h2>呈现策略</h2>
<ul>
<li>原画保持 972:1529 的真实比例，从不拉伸成 16:9。</li>
<li>两侧夜空、星点、雾气、杉树与远处灯火是<b>程序生成的延展背景，不属于原画</b>，屏幕底部署名行已说明。</li>
<li>4K 屏上原图会放大约 1.2 倍；若需更高分辨率，需另行取得馆藏高清图（Commons 上 Amiens 的 2158×2864 照片是 CC BY-SA 4.0，且尚未确认与此为同一构图，故未使用）。</li>
</ul>
<h2>程序库与声音</h2>
<ul>
<li>qrcode-generator 2.0.4（MIT）、jsQR 1.4.0（Apache-2.0），均随站点自带，不使用 CDN。</li>
<li>音效为 Web Audio 程序化原创铃声与铺底，不含任何采样。</li>
</ul>
"""
open(os.path.join(out, '04_artwork_credits.html'), 'w', encoding='utf-8').write(page('画作与素材来源', art))
shutil.copyfile(os.path.join(repo, 'game', 'assets', 'img', 'van-loo-1751-adoration-of-the-angels.jpg'), os.path.join(out, 'van-loo-1751-adoration-of-the-angels.jpg'))

# 05 test report + demo run sheet
tr = open(os.path.join(repo, 'docs', 'TEST-REPORT.md'), encoding='utf-8').read()
demo = """
<h1>会议演示流程（5 人 Demo）</h1>
<ol>
<li>管理员打开 /game/admin 登录 →「初始化 5 人 Demo」→「▶ 开始」。</li>
<li>另开 /game/screen，点「开始展示（启用声音）」，按 F 全屏。</li>
<li>5 位测试者用各自的个人加入链接在手机上打开（Admin → 打印 QR 卡 或 复制加入链接）。</li>
<li>先完成线下互动，再扫描对方二维码；相机不能用就输入 8 位短代码。</li>
<li>观察：服务器确认 → 大荧幕对应区域点亮并响一声 → 重复扫描被拒 → 5 块完成后画作与经文完整揭晓。</li>
<li>Admin「全部重置」（输入 RESET）后可重新演示。</li>
</ol>
"""
open(os.path.join(out, '05_demo_and_test_report.html'), 'w', encoding='utf-8').write(page('会议演示流程与测试报告', demo + md_to_html(tr)))

# 06 event log template
open(os.path.join(out, '06_event_log_template.csv'), 'w', encoding='utf-8-sig', newline='').write(
    '时间,环节,事件,负责人,备注\n19:00,Registration,开始,,\n19:20,Darkness,开始,,\n19:35,Lost,开始,,\n19:50,Search & Light,开始,,\n20:05,Search & Light,画作揭晓,,\n')

# 02 workbook
subprocess.check_call([sys.executable, os.path.join(repo, 'dev', 'make_workbook.py'), os.path.join(out, '02_QR_Puzzle_Workbook.xlsx')])

for f in sorted(os.listdir(out)):
    p = os.path.join(out, f)
    h = hashlib.sha256(open(p, 'rb').read()).hexdigest()
    print('%s | %d bytes | sha256:%s:%s' % (f, os.path.getsize(p), h, p.replace('\\', '/')))
