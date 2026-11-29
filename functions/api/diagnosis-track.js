async function sha256Short(text) {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function addUniqueBounded(arr, val, limit = 5000) {
  if (!val) return arr;
  if (!arr.includes(val)) {
    arr.push(val);
    if (arr.length > limit) arr.shift();
  }
  return arr;
}

const HIGH_INTENT_EVENTS = new Set([
  'open_report',
  'download_poster',
  'copy_report',
  'copy_wechat',
  'copy_keyword',
  'copy_charter',
  'copy_plan',
  'copy_rule',
  'copy_gate',
  'copy_speech',
  'copy_master_plan',
  'copy_diag_kw',
  'course_unlock'
]);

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

  // 结合 Cloudflare 真实客户端 IP 与 User-Agent 生成不可逆匿名设备指纹（绝不保存明文 IP）
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'unknown';
  const ua = request.headers.get('user-agent') || 'unknown';
  const fpHash = await sha256Short(`${ip}|${ua}`);
  const rawVid = safeStr(body.vid, 40).replace(/[^a-zA-Z0-9_-]/g, '');

  // 主 UV 标识：优先用浏览器持久 vid，同时用匿名 fpHash 防无痕刷量与兜底
  const visitorKey = rawVid ? `B-${rawVid.slice(0, 10).toUpperCase()}` : `F-${fpHash}`;
  const fpKey = `F-${fpHash}`;

  const record = {
    ts,
    day,
    source: safeStr(body.source || 'ai-diagnosis', 32),
    event: safeStr(body.event || 'unknown', 32),
    sid: safeStr(body.sid, 24),
    uid: visitorKey,
    fp: fpKey,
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
    const [summaryRaw, recentRaw, uvRaw] = await Promise.all([
      kv.get('summary_v1'),
      kv.get('recent_v1'),
      kv.get('uv_store_v1')
    ]);

    const summary = summaryRaw ? JSON.parse(summaryRaw) : {
      totalEvents: 0,
      totalPv: 0,
      bySource: {},
      bySourcePv: {},
      byEvent: {},
      byDay: {},
      byDayPv: {},
      byBiz: {},
      byData: {},
      byPain: {}
    };

    // 兼容旧版 summary_v1 字段
    if (typeof summary.totalPv !== 'number') summary.totalPv = 0;
    if (!summary.bySourcePv) summary.bySourcePv = {};
    if (!summary.byDayPv) summary.byDayPv = {};

    const uvStore = uvRaw ? JSON.parse(uvRaw) : {
      allFp: [],
      allBrowser: [],
      highIntentFp: [],
      byDayFp: {},
      bySourceFp: {}
    };

    summary.totalEvents += 1;
    summary.bySource[record.source] = (summary.bySource[record.source] || 0) + 1;
    summary.byEvent[`${record.source}:${record.event}`] = (summary.byEvent[`${record.source}:${record.event}`] || 0) + 1;
    summary.byDay[day] = (summary.byDay[day] || 0) + 1;

    if (record.event === 'pageview') {
      summary.totalPv += 1;
      summary.bySourcePv[record.source] = (summary.bySourcePv[record.source] || 0) + 1;
      summary.byDayPv[day] = (summary.byDayPv[day] || 0) + 1;
    }

    // 独立访客去重统计（按匿名设备指纹 fpKey 为防无痕主口径，同时留存浏览器持久 vid 口径）
    addUniqueBounded(uvStore.allFp, fpKey, 5000);
    if (rawVid) addUniqueBounded(uvStore.allBrowser, visitorKey, 5000);

    if (!uvStore.byDayFp[day]) uvStore.byDayFp[day] = [];
    addUniqueBounded(uvStore.byDayFp[day], fpKey, 3000);

    // 仅保留最近 45 天的按日去重集合，防止 KV 单值体积膨胀
    const allDays = Object.keys(uvStore.byDayFp).sort();
    while (allDays.length > 45) {
      const oldest = allDays.shift();
      delete uvStore.byDayFp[oldest];
    }

    if (!uvStore.bySourceFp[record.source]) uvStore.bySourceFp[record.source] = [];
    addUniqueBounded(uvStore.bySourceFp[record.source], fpKey, 5000);

    if (HIGH_INTENT_EVENTS.has(record.event)) {
      addUniqueBounded(uvStore.highIntentFp, fpKey, 5000);
    }

    if (record.source === 'ai-diagnosis' && (record.event === 'diagnose_change' || record.event === 'open_report')) {
      if (record.biz) summary.byBiz[record.biz] = (summary.byBiz[record.biz] || 0) + 1;
      if (record.data) summary.byData[record.data] = (summary.byData[record.data] || 0) + 1;
      if (record.pain) summary.byPain[record.pain] = (summary.byPain[record.pain] || 0) + 1;
    }

    const recent = recentRaw ? JSON.parse(recentRaw) : [];
    recent.unshift(record);
    if (recent.length > 300) recent.length = 300;

    await Promise.all([
      kv.put('summary_v1', JSON.stringify(summary)),
      kv.put('recent_v1', JSON.stringify(recent)),
      kv.put('uv_store_v1', JSON.stringify(uvStore))
    ]);

    return new Response(JSON.stringify({ ok: true, stored: true }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: 'kv_write_failed' }), { status: 500, headers });
  }
}
