export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || '';
  const format = url.searchParams.get('format') || 'html';

  const expectedKey = env && env.STATS_ACCESS_KEY;
  if (!expectedKey) {
    return new Response('尚未配置环境变量 STATS_ACCESS_KEY，请先在 Cloudflare Pages 后台设置访问密码。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }

  if (key !== expectedKey) {
    return new Response('访问密码无效，请携带正确的 ?key=参数 访问。', {
      status: 401,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }

  const kv = env && env.DIAGNOSIS_KV;
  if (!kv) {
    return new Response('尚未绑定 KV 命名空间 DIAGNOSIS_KV，请先在 Cloudflare Pages 设置中绑定。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }

  const [summaryRaw, recentRaw] = await Promise.all([
    kv.get('summary_v1'),
    kv.get('recent_v1')
  ]);
  const summary = summaryRaw ? JSON.parse(summaryRaw) : {
    totalEvents: 0, bySource: {}, byEvent: {}, byDay: {}, byBiz: {}, byData: {}, byPain: {}
  };
  const recent = recentRaw ? JSON.parse(recentRaw) : [];

  if (format === 'json') {
    return new Response(JSON.stringify({ summary, recent }, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const LABELS = {
    factory: '加工制造/工厂', trade: 'B2B贸易/批发', hybrid: '产销一体',
    scattered: '微信人脑记为主', excel: 'Excel口径对不上', system: '已有CRM/ERP',
    followup: '询盘慢/漏跟单', inventory: '库存账不清', manual: '报工送货抄录', team: '员工抵触推不动'
  };

  const renderBars = (obj) => {
    const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
    if (!entries.length) return '<p style="color:#6b6860;font-size:13px;">暂无数据</p>';
    return entries.map(([k, v]) => {
      const pct = Math.round((v / total) * 100);
      return `<div style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:3px;">
          <span>${LABELS[k] || k}</span><strong>${v} 次 · ${pct}%</strong>
        </div>
        <div style="height:7px;background:#e2e0d8;border-radius:3px;overflow:hidden;">
          <div style="height:100%;width:${pct}%;background:#c8402b;"></div>
        </div>
      </div>`;
    }).join('');
  };

  const rowsHtml = recent.slice(0, 60).map((r) => `
    <tr>
      <td>${r.ts || ''}</td>
      <td>${r.source || ''}</td>
      <td><strong>${r.event || ''}</strong></td>
      <td>${LABELS[r.biz] || r.biz || '-'}</td>
      <td>${LABELS[r.data] || r.data || '-'}</td>
      <td>${LABELS[r.pain] || r.pain || '-'}</td>
      <td>${r.orders ? `${r.orders}单×${r.ticket}万` : '-'}</td>
      <td>${r.city || r.country || '-'}</td>
    </tr>
  `).join('');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>埋点数据看板 · 文钊先生</title>
  <style>
    body{margin:0;background:#eeede8;color:#16140f;font-family:"PingFang SC","Microsoft YaHei",sans-serif;padding:24px;}
    .wrap{max-width:1160px;margin:0 auto;}
    h1{margin:0 0 6px;font-size:24px;}
    .sub{color:#6b6860;font-size:13px;margin-bottom:20px;}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-bottom:20px;}
    .card{background:#f7f6f2;border:1px solid #d6d4cc;border-radius:4px;padding:18px;}
    .card h3{margin:0 0 12px;font-size:15px;}
    table{width:100%;border-collapse:collapse;background:#f7f6f2;font-size:12.5px;}
    th,td{border:1px solid #d6d4cc;padding:8px 10px;text-align:left;}
    th{background:#e2e0d8;}
    .table-wrap{overflow-x:auto;}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>企业 AI 工具与课程 · 实时埋点看板</h1>
    <div class="sub">累计事件：${summary.totalEvents} 条 · 导出 JSON 可在链接后加 &amp;format=json</div>
    <div class="grid">
      <div class="card"><h3>关键行为漏斗</h3>${renderBars(summary.byEvent)}</div>
      <div class="card"><h3>企业业务形态分布</h3>${renderBars(summary.byBiz)}</div>
      <div class="card"><h3>数据底子分布</h3>${renderBars(summary.byData)}</div>
      <div class="card"><h3>最痛卡点排行</h3>${renderBars(summary.byPain)}</div>
    </div>
    <div class="card">
      <h3>最近 60 条交互明细</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>北京时间</th><th>页面</th><th>事件</th><th>业务形态</th><th>数据底子</th><th>首要卡点</th><th>规模</th><th>地区</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="8">暂无记录</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  </div>
</body>
</html>`;

  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}
