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
    return new Response(JSON.stringify({ ok: false, message: '请求格式不正确，请刷新重试。' }), { status: 400, headers });
  }

  const rawCode = typeof body.code === 'string' ? body.code.trim().toUpperCase().replace(/\s+/g, '') : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 64) : '';

  if (!rawCode || rawCode.length < 4) {
    return new Response(JSON.stringify({ ok: false, message: '请输入完整的授权码。' }), { status: 400, headers });
  }

  const kv = env && env.DIAGNOSIS_KV;
  if (!kv) {
    return new Response(JSON.stringify({ ok: false, message: '授权服务尚未完成 KV 绑定，请先联系文钊先生。' }), { status: 503, headers });
  }

  const rawStore = await kv.get('course_codes_v1');
  const store = rawStore ? JSON.parse(rawStore) : {};
  const entry = store[rawCode];

  if (!entry) {
    return new Response(JSON.stringify({ ok: false, message: '授权码无效，请检查字符是否输入完整。' }), { status: 404, headers });
  }
  if (entry.revoked) {
    return new Response(JSON.stringify({ ok: false, message: '该授权码已停用，如有疑问请联系文钊先生。' }), { status: 403, headers });
  }

  const maxDevices = Number(entry.maxDevices) || 3;
  const devices = Array.isArray(entry.devices) ? entry.devices : [];
  const nowBj = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);

  if (deviceId) {
    if (!devices.includes(deviceId)) {
      if (devices.length >= maxDevices) {
        return new Response(JSON.stringify({
          ok: false,
          message: `该授权码已绑定满 ${maxDevices} 台设备，如需更换新设备，请联系文钊先生 重置。`
        }), { status: 403, headers });
      }
      devices.push(deviceId);
    }
  }

  entry.devices = devices;
  if (!entry.firstUsedAt) entry.firstUsedAt = nowBj;
  entry.lastUsedAt = nowBj;
  store[rawCode] = entry;

  await kv.put('course_codes_v1', JSON.stringify(store));

  return new Response(JSON.stringify({
    ok: true,
    code: rawCode,
    boundCount: devices.length,
    maxDevices
  }), { status: 200, headers });
}
