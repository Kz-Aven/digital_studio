export async function onRequestPost(context) {
  const { request, env } = context;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), { status: 400, headers });
  }

  const kv = env && env.DIAGNOSIS_KV;
  if (!kv) {
    return new Response(JSON.stringify({ ok: true, stored: false, reason: 'kv_not_bound' }), { status: 200, headers });
  }

  const now = new Date();
  const bjTime = new Date(now.getTime() + 8 * 3600 * 1000);
  const day = bjTime.toISOString().slice(0, 10);
  const ts = bjTime.toISOString().replace('T', ' ').slice(0, 19);

  const safeStr = (v, max = 64) => (typeof v === 'string' ? v.slice(0, max) : '');
  const safeNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  const record = {
    ts,
    day,
    source: safeStr(body.source || 'ai-diagnosis', 32),
    event: safeStr(body.event || 'unknown', 32),
    sid: safeStr(body.sid, 24),
    biz: safeStr(body.biz, 20),
    data: safeStr(body.data, 20),
    pain: safeStr(body.pain, 20),
    orders: safeNum(body.orders),
    ticket: safeNum(body.ticket),
    staff: safeNum(body.staff),
    bossHrs: safeNum(body.bossHrs),
    mobile: Boolean(body.mobile),
    extra: safeStr(body.extra, 40),
    city: safeStr(request.cf && request.cf.city ? String(request.cf.city) : '', 40),
    country: safeStr(request.cf && request.cf.country ? String(request.cf.country) : '', 12)
  };

  try {
    // 1. 更新全局聚合计数
    const summaryRaw = await kv.get('summary_v1');
    const summary = summaryRaw ? JSON.parse(summaryRaw) : {
      totalEvents: 0,
      bySource: {},
      byEvent: {},
      byDay: {},
      byBiz: {},
      byData: {},
      byPain: {}
    };

    summary.totalEvents += 1;
    summary.bySource[record.source] = (summary.bySource[record.source] || 0) + 1;
    summary.byEvent[`${record.source}:${record.event}`] = (summary.byEvent[`${record.source}:${record.event}`] || 0) + 1;
    summary.byDay[day] = (summary.byDay[day] || 0) + 1;

    if (record.source === 'ai-diagnosis' && (record.event === 'diagnose_change' || record.event === 'open_report')) {
      if (record.biz) summary.byBiz[record.biz] = (summary.byBiz[record.biz] || 0) + 1;
      if (record.data) summary.byData[record.data] = (summary.byData[record.data] || 0) + 1;
      if (record.pain) summary.byPain[record.pain] = (summary.byPain[record.pain] || 0) + 1;
    }

    // 2. 更新最近 300 条明细日志
    const recentRaw = await kv.get('recent_v1');
    const recent = recentRaw ? JSON.parse(recentRaw) : [];
    recent.unshift(record);
    if (recent.length > 300) recent.length = 300;

    await Promise.all([
      kv.put('summary_v1', JSON.stringify(summary)),
      kv.put('recent_v1', JSON.stringify(recent))
    ]);

    return new Response(JSON.stringify({ ok: true, stored: true }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: 'kv_write_failed' }), { status: 500, headers });
  }
}
