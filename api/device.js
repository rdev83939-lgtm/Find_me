const crypto = require('crypto');

async function redis(...cmd) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`Redis error ${r.status}`);
  return (await r.json()).result;
}

function authorized(req) {
  const key = process.env.DEVICE_KEY;
  if (!key || key.length < 16) return false;
  const hash = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${key}`));
}

// All device actions take &device=<name>
// GET  ?action=devices   -> names of phones that have checked in
// GET  ?action=location  -> dashboard reads last location
// GET  ?action=poll      -> phone fetches and clears the pending command
// POST ?action=command   -> dashboard sends {command}
// POST ?action=location  -> phone uploads {lat, lng, accuracy, battery}
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const { action } = req.query;
  const body = req.body || {};
  const device = req.query.device || 'phone';
  if (!/^[A-Za-z0-9 _-]{1,32}$/.test(device)) return res.status(400).json({ error: 'Bad device name' });
  const k = (name) => `${name}:${device}`;
  try {
    if (req.method === 'GET' && action === 'devices') {
      return res.json({ devices: (await redis('SMEMBERS', 'devices')).sort() });
    }
    if (req.method === 'GET' && action === 'location') {
      const raw = await redis('GET', k('location'));
      const seen = await redis('GET', k('seen'));
      return res.json({ location: raw ? JSON.parse(raw) : null, seen: Number(seen) || null });
    }
    if (req.method === 'GET' && action === 'poll') {
      await redis('SADD', 'devices', device);
      await redis('SET', k('seen'), Date.now());
      return res.json({ command: await redis('GETDEL', k('command')) });
    }
    if (req.method === 'POST' && action === 'command') {
      if (!['locate', 'ring'].includes(body.command)) {
        return res.status(400).json({ error: 'Unknown command' });
      }
      await redis('SET', k('command'), body.command, 'EX', 600);
      return res.json({ ok: true });
    }
    if (req.method === 'POST' && action === 'location') {
      const { lat, lng, accuracy, battery } = body;
      if (![lat, lng, accuracy, battery].every(Number.isFinite)) {
        return res.status(400).json({ error: 'Bad location' });
      }
      await redis('SET', k('location'), JSON.stringify({ lat, lng, accuracy, battery, time: Date.now() }));
      return res.json({ ok: true });
    }
    return res.status(404).json({ error: 'Not found' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
};
