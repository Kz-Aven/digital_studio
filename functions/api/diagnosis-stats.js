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

  const [summaryRaw, recentRaw, uvRaw] = await Promise.all([
    kv.get('summary_v1'),
    kv.get('recent_v1'),
    kv.get('uv_store_v1')
  ]);

  const summary = summaryRaw ? JSON.parse(summaryRaw) : {
    totalEvents: 0, totalPv: 0, bySource: {}, bySourcePv: {}, byEvent: {}, byDay: {}, byDayPv: {}, byBiz: {}, byData: {}, byPain: {}
  };
  const recent = recentRaw ? JSON.parse(recentRaw) : [];
  const uvStore = uvRaw ? JSON.parse(uvRaw) : {
    allFp: [], allBrowser: [], highIntentFp: [], byDayFp: {}, bySourceFp: {}
  };

  const todayBj = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const totalUv = (uvStore.allFp || []).length;
  const browserUv = (uvStore.allBrowser || []).length;
  const todayUv = ((uvStore.byDayFp && uvStore.byDayFp[todayBj]) || []).length;
  const todayPv = (summary.byDayPv && summary.byDayPv[todayBj]) || 0;
  const totalPv = summary.totalPv || 0;
  const highIntentUv = (uvStore.highIntentFp || []).length;
  const intentRate = totalUv ? Math.round((highIntentUv / totalUv) * 100) : 0;

  if (format === 'json') {
    return new Response(JSON.stringify({
      overview: { totalPv, todayPv, totalUv, browserUv, todayUv, totalEvents: summary.totalEvents, highIntentUv, intentRate },
      summary,
      uvBySource: Object.fromEntries(Object.entries(uvStore.bySourceFp || {}).map(([k, v]) => [k, v.length])),
      uvByDay: Object.fromEntries(Object.entries(uvStore.byDayFp || {}).map(([k, v]) => [k, v.length])),
      recent
    }, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const LABELS = {
    factory: '加工制造/工厂', trade: 'B2B贸易/批发', hybrid: '产销一体',
    scattered: '微信人脑记为主', excel: 'Excel口径对不上', system: '已有CRM/ERP',
    followup: '询盘慢/漏跟单', inventory: '库存账不清', manual: '报工送货抄录', team: '员工抵触推不动',
    'ai-course-index': '实战总目录',
    'ai-diagnosis': 'AI 落地自测器',
    'lesson-01': '第 1 课 · 算账选点',
    'lesson-02': '第 2 课 · 理清家底',
    'lesson-03': '第 3 课 · 顺着现场改',
    'lesson-04': '第 4 课 · 控风险立规矩',
    'lesson-05': '第 5 课 · 搞定员工配合',
    'lesson-06': '第 6 课 · 30 天施工图'
  };

  const renderBars = (obj) => {
    const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).slice(0, 12);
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

  // 分页面 PV / UV 对照表
  const pageKeys = Array.from(new Set([
    ...Object.keys(summary.bySource || {}),
    ...Object.keys(summary.bySourcePv || {}),
    ...Object.keys(uvStore.bySourceFp || {})
  ]));
  const pageRows = pageKeys.map((src) => {
    const pv = (summary.bySourcePv && summary.bySourcePv[src]) || 0;
    const uv = ((uvStore.bySourceFp && uvStore.bySourceFp[src]) || []).length;
    const ev = (summary.bySource && summary.bySource[src]) || 0;
    const avg = uv ? (ev / uv).toFixed(1) : '-';
    return `<tr>
      <td><strong>${LABELS[src] || src}</strong></td>
      <td>${pv}</td>
      <td style="color:#1f6b52;font-weight:700;">${uv}</td>
      <td>${ev}</td>
      <td>${avg}</td>
    </tr>`;
  }).join('');

  // 最近 14 天 PV / UV 趋势
  const days = Array.from(new Set([
    ...Object.keys(summary.byDay || {}),
    ...Object.keys(summary.byDayPv || {}),
    ...Object.keys(uvStore.byDayFp || {})
  ])).sort().reverse().slice(0, 14);
  const dayRows = days.map((d) => {
    const dpv = (summary.byDayPv && summary.byDayPv[d]) || 0;
    const duv = ((uvStore.byDayFp && uvStore.byDayFp[d]) || []).length;
    const dev = (summary.byDay && summary.byDay[d]) || 0;
    return `<tr>
      <td>${d}${d === todayBj ? ' · 今日' : ''}</td>
      <td>${dpv}</td>
      <td style="color:#1f6b52;font-weight:700;">${duv}</td>
      <td>${dev}</td>
    </tr>`;
  }).join('');

  const rowsHtml = recent.slice(0, 60).map((r) => `
    <tr>
      <td>${r.ts || ''}</td>
      <td style="font-family:monospace;font-size:11.5px;">${r.fp || r.uid || '-'}</td>
      <td>${LABELS[r.source] || r.source || ''}</td>
      <td><strong>${r.event || ''}</strong></td>
      <td>${LABELS[r.biz] || r.biz || '-'}</td>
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
  <title>实时 PV/UV 埋点看板 · 文钊先生</title>
  <style>
    body{margin:0;background:#eeede8;color:#16140f;font-family:"PingFang SC","Microsoft YaHei",sans-serif;padding:24px;}
    .wrap{max-width:1200px;margin:0 auto;}
    .top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:6px;}
    h1{margin:0;font-size:24px;}
    .nav-link{color:#c8402b;font-size:13.5px;font-weight:700;text-decoration:none;}
    .sub{color:#6b6860;font-size:13px;margin-bottom:20px;}
    .kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;margin-bottom:20px;}
    .kpi{background:#f7f6f2;border:1px solid #d6d4cc;border-top:3px solid #16140f;border-radius:4px;padding:16px 18px;}
    .kpi.accent{border-top-color:#1f6b52;}
    .kpi.red{border-top-color:#c8402b;}
    .kpi span{display:block;font-size:12px;color:#6b6860;}
    .kpi strong{display:block;font-size:28px;font-family:monospace;margin:4px 0;}
    .kpi em{font-style:normal;font-size:12px;color:#3a372f;}
    .grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px;margin-bottom:20px;}
    .grid-4{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px;margin-bottom:20px;}
    .card{background:#f7f6f2;border:1px solid #d6d4cc;border-radius:4px;padding:18px;}
    .card h3{margin:0 0 12px;font-size:15px;}
    table{width:100%;border-collapse:collapse;background:#fff;font-size:12.5px;}
    th,td{border:1px solid #d6d4cc;padding:8px 10px;text-align:left;}
    th{background:#e2e0d8;}
    .table-wrap{overflow-x:auto;}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <h1>企业 AI 实战与自测器 · 实时 PV / UV 看板</h1>
      <a class="nav-link" href="/api/course-admin?key=${encodeURIComponent(key)}">切换到授权码发码后台 →</a>
    </div>
    <div class="sub">UV 采用「浏览器持久标识 + 匿名 IP/UA 哈希指纹」双校验防无痕重复；导出 JSON 可在链接末尾加 &amp;format=json</div>

    <div class="kpi-grid">
      <div class="kpi">
        <span>累计页面浏览 PV</span>
        <strong>${totalPv}</strong>
        <em>今日新增 PV：${todayPv}</em>
      </div>
      <div class="kpi accent">
        <span>累计独立访客 UV · 匿名设备指纹去重</span>
        <strong style="color:#1f6b52;">${totalUv}</strong>
        <em>今日 UV：${todayUv} · 浏览器持久标识：${browserUv}</em>
      </div>
      <div class="kpi red">
        <span>高意向转化 UV · 摘要/复制/解锁</span>
        <strong style="color:#c8402b;">${highIntentUv}</strong>
        <em>占总独立访客比例：${intentRate}%</em>
      </div>
      <div class="kpi">
        <span>累计交互事件总数</span>
        <strong>${summary.totalEvents}</strong>
        <em>人均交互深度：${totalUv ? (summary.totalEvents / totalUv).toFixed(1) : '0'} 次/人</em>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>各页面 PV / UV 留存对照</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>页面</th><th>PV</th><th>独立 UV</th><th>总交互</th><th>人均交互</th></tr></thead>
            <tbody>${pageRows || '<tr><td colspan="5">暂无数据</td></tr>'}</tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h3>最近 14 天 PV / UV 趋势</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>日期</th><th>PV</th><th>独立 UV</th><th>总交互</th></tr></thead>
            <tbody>${dayRows || '<tr><td colspan="4">暂无数据</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="grid-4">
      <div class="card"><h3>关键行为漏斗</h3>${renderBars(summary.byEvent)}</div>
      <div class="card"><h3>企业业务形态分布</h3>${renderBars(summary.byBiz)}</div>
      <div class="card"><h3>数据底子分布</h3>${renderBars(summary.byData)}</div>
      <div class="card"><h3>最痛卡点排行</h3>${renderBars(summary.byPain)}</div>
    </div>

    <div class="card">
      <h3>最近 60 条访客交互明细</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>北京时间</th><th>匿名访客 ID</th><th>页面</th><th>事件</th><th>业务形态</th><th>首要卡点</th><th>规模</th><th>地区</th></tr></thead>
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
