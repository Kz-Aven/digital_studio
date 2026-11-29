function randomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const arr = new Uint8Array(6);
  crypto.getRandomValues(arr);
  const chars = [
    letters[arr[0] % letters.length],
    digits[arr[1] % digits.length],
    all[arr[2] % all.length],
    all[arr[3] % all.length]
  ];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = arr[4 + (i % 2)] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function nowBj() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

function authCheck(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || request.headers.get('x-admin-key') || '';
  const expected = env && env.STATS_ACCESS_KEY;
  if (!expected) return { ok: false, status: 503, msg: '尚未配置环境变量 STATS_ACCESS_KEY，请先在 Cloudflare Pages 后台设置密码。' };
  if (key !== expected) return { ok: false, status: 401, msg: '访问密码无效，请携带正确的 ?key=参数 访问。' };
  const kv = env && env.DIAGNOSIS_KV;
  if (!kv) return { ok: false, status: 503, msg: '尚未绑定 KV 命名空间 DIAGNOSIS_KV，请先在 Cloudflare Pages 设置中绑定。' };
  return { ok: true, key, kv };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = authCheck(request, env);
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (!auth.ok) return new Response(JSON.stringify({ ok: false, error: auth.msg }), { status: auth.status, headers });

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), { status: 400, headers });
  }

  const rawStore = await auth.kv.get('course_codes_v1');
  const store = rawStore ? JSON.parse(rawStore) : {};
  const action = body.action || '';
  const ts = nowBj();

  if (action === 'create') {
    const count = Math.min(100, Math.max(1, Number(body.count) || 1));
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 80) : '';
    const maxDevices = Math.min(10, Math.max(1, Number(body.maxDevices) || 3));
    const created = [];
    for (let i = 0; i < count; i++) {
      let code = randomCode();
      while (store[code]) code = randomCode();
      store[code] = {
        code,
        note: count > 1 ? (note ? `${note} #${i + 1}` : `批量发卡 #${i + 1}`) : (note || '微信直购'),
        maxDevices,
        devices: [],
        revoked: false,
        createdAt: ts,
        firstUsedAt: '',
        lastUsedAt: ''
      };
      created.push(code);
    }
    await auth.kv.put('course_codes_v1', JSON.stringify(store));
    return new Response(JSON.stringify({ ok: true, created }), { status: 200, headers });
  }

  if (action === 'revoke' || action === 'restore' || action === 'reset_devices') {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!store[code]) return new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404, headers });
    if (action === 'revoke') store[code].revoked = true;
    if (action === 'restore') store[code].revoked = false;
    if (action === 'reset_devices') store[code].devices = [];
    await auth.kv.put('course_codes_v1', JSON.stringify(store));
    return new Response(JSON.stringify({ ok: true, entry: store[code] }), { status: 200, headers });
  }

  return new Response(JSON.stringify({ ok: false, error: 'unknown_action' }), { status: 400, headers });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = authCheck(request, env);
  if (!auth.ok) {
    return new Response(auth.msg, { status: auth.status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const rawStore = await auth.kv.get('course_codes_v1');
  const store = rawStore ? JSON.parse(rawStore) : {};
  const list = Object.values(store).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  const total = list.length;
  const activated = list.filter((x) => x.firstUsedAt && !x.revoked).length;
  const revoked = list.filter((x) => x.revoked).length;

  const esc = (s) => String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  const rowsHtml = list.map((item) => {
    const statusText = item.revoked ? '<span style="color:#a93422;font-weight:700;">已停用</span>' : (item.firstUsedAt ? '<span style="color:#1f6b52;font-weight:700;">已激活</span>' : '<span style="color:#6b6860;">待激活</span>');
    return `<tr>
      <td style="font-family:monospace;font-weight:700;">${esc(item.code)}</td>
      <td>${esc(item.note)}</td>
      <td>${statusText}</td>
      <td>${(item.devices || []).length} / ${item.maxDevices || 3}</td>
      <td>${esc(item.createdAt)}</td>
      <td>${esc(item.firstUsedAt || '-')}</td>
      <td style="white-space:nowrap;">
        <button class="sm-btn" onclick="copyDelivery('${esc(item.code)}')">复制发客话术</button>
        <button class="sm-btn" onclick="doAction('reset_devices','${esc(item.code)}')">重置设备</button>
        ${item.revoked
          ? `<button class="sm-btn" onclick="doAction('restore','${esc(item.code)}')">恢复</button>`
          : `<button class="sm-btn danger" onclick="doAction('revoke','${esc(item.code)}')">停用</button>`}
      </td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>课程授权码发码后台 · 文钊先生</title>
  <style>
    body{margin:0;background:#eeede8;color:#16140f;font-family:"PingFang SC","Microsoft YaHei",sans-serif;padding:24px;}
    .wrap{max-width:1180px;margin:0 auto;}
    .top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px;}
    h1{margin:0;font-size:23px;}
    .nav-link{color:#c8402b;font-size:13.5px;font-weight:700;text-decoration:none;}
    .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:20px;}
    .stat{background:#f7f6f2;border:1px solid #d6d4cc;border-radius:4px;padding:16px;}
    .stat span{display:block;font-size:12px;color:#6b6860;}
    .stat strong{font-size:24px;font-family:monospace;}
    .card{background:#f7f6f2;border:1px solid #d6d4cc;border-radius:4px;padding:20px;margin-bottom:18px;}
    .form-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;}
    input,select{padding:9px 12px;border:1px solid #d6d4cc;border-radius:4px;font-size:13.5px;background:#fff;}
    .btn{padding:9px 16px;border:1px solid #16140f;background:#16140f;color:#f7f6f2;border-radius:4px;font-size:13.5px;font-weight:600;cursor:pointer;}
    .btn:hover{background:#c8402b;border-color:#c8402b;}
    .btn-ghost{background:#fff;color:#16140f;}
    .sm-btn{padding:4px 8px;border:1px solid #d6d4cc;background:#fff;border-radius:3px;font-size:12px;cursor:pointer;margin-right:4px;}
    .sm-btn.danger{color:#a93422;border-color:#e6b8b0;}
    .out{margin-top:12px;padding:12px;background:#1c1915;color:#f7f6f2;border-radius:4px;font-family:monospace;font-size:13px;white-space:pre-wrap;display:none;}
    table{width:100%;border-collapse:collapse;background:#fff;font-size:12.5px;}
    th,td{border:1px solid #d6d4cc;padding:8px 10px;text-align:left;}
    th{background:#e2e0d8;}
    .table-wrap{overflow-x:auto;}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <h1>实战课授权码发码后台 · 文钊先生</h1>
      <a class="nav-link" href="/api/diagnosis-stats?key=${encodeURIComponent(auth.key)}">切换到埋点数据看板 →</a>
    </div>

    <div class="stats">
      <div class="stat"><span>累计签发授权码</span><strong>${total}</strong></div>
      <div class="stat"><span>已激活有效码</span><strong style="color:#1f6b52;">${activated}</strong></div>
      <div class="stat"><span>已停用</span><strong style="color:#a93422;">${revoked}</strong></div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 12px;font-size:15px;">快速发码</h3>
      <div class="form-row">
        <input id="inpNote" placeholder="客户备注，例如：佛山五金厂陈总 99元" style="min-width:260px;flex:1;" />
        <select id="selCount">
          <option value="1">生成 1 个专属码</option>
          <option value="20">批量生成 20 个</option>
          <option value="50">批量生成 50 个</option>
        </select>
        <button class="btn" onclick="createCodes()">立即生成授权码</button>
      </div>
      <div id="createdOut" class="out"></div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 12px;font-size:15px;">已签发授权码明细</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>授权码</th><th>备注</th><th>状态</th><th>已绑设备</th><th>签发时间</th><th>首次激活</th><th>操作</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="7">暂无授权码，点击上方按钮生成第 1 个</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  </div>
  <script>
    const ADMIN_KEY = ${JSON.stringify(auth.key)};
    async function createCodes() {
      const note = document.getElementById('inpNote').value;
      const count = Number(document.getElementById('selCount').value);
      const res = await fetch('/api/course-admin?key=' + encodeURIComponent(ADMIN_KEY), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', count, note })
      }).then(r => r.json());
      if (!res.ok) { alert('生成失败：' + (res.error || '未知错误')); return; }
      const out = document.getElementById('createdOut');
      out.style.display = 'block';
      if (res.created.length === 1) {
        const code = res.created[0];
        const msg = buildDeliveryMsg(code);
        out.textContent = msg;
        if (navigator.clipboard) navigator.clipboard.writeText(msg).catch(() => {});
        setTimeout(() => location.reload(), 1600);
      } else {
        out.textContent = res.created.join('\\n');
        if (navigator.clipboard) navigator.clipboard.writeText(res.created.join('\\n')).catch(() => {});
      }
    }
    function buildDeliveryMsg(code) {
      return '老板你好，感谢信任，我是文钊先生。这是你的《企业 AI 业务流落地实战》专属授权码：\\n\\n授权码：' + code + '\\n课程入口：https://digital-studio-dbr.pages.dev/ai-course/\\n\\n打开第 2 至第 6 课任意一节，粘贴授权码即可一次性解锁全部课程，最多支持 3 台设备同步查看。学习过程中有任何自家业务卡点，随时微信直接问我。';
    }
    function copyDelivery(code) {
      const msg = buildDeliveryMsg(code);
      if (navigator.clipboard) navigator.clipboard.writeText(msg).then(() => alert('已复制发给客户的授权码话术，直接粘贴到微信发送即可！'));
    }
    async function doAction(action, code) {
      const res = await fetch('/api/course-admin?key=' + encodeURIComponent(ADMIN_KEY), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, code })
      }).then(r => r.json());
      if (res.ok) location.reload();
      else alert('操作失败');
    }
  </script>
</body>
</html>`;

  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
