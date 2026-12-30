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

// GET  ?action=location  -> dashboard reads last location
// GET  ?action=poll      -> phone fetches and clears the pending command
// POST ?action=command   -> dashboard sends {command}
// POST ?action=location  -> phone uploads {lat, lng, accuracy, battery}
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const { action } = req.query;
  const body = req.body || {};
  try {
    if (req.method === 'GET' && action === 'location') {
      const raw = await redis('GET', 'location');
      const seen = await redis('GET', 'seen');
      return res.json({ location: raw ? JSON.parse(raw) : null, seen: Number(seen) || null });
    }
    if (req.method === 'GET' && action === 'poll') {
      await redis('SET', 'seen', Date.now());
      return res.json({ command: await redis('GETDEL', 'command') });
    }
    if (req.method === 'POST' && action === 'command') {
      if (!['locate', 'ring'].includes(body.command)) {
        return res.status(400).json({ error: 'Unknown command' });
      }
      await redis('SET', 'command', body.command, 'EX', 600);
      return res.json({ ok: true });
    }
    if (req.method === 'POST' && action === 'location') {
      const { lat, lng, accuracy, battery } = body;
      if (![lat, lng, accuracy, battery].every(Number.isFinite)) {
        return res.status(400).json({ error: 'Bad location' });
      }
      await redis('SET', 'location', JSON.stringify({ lat, lng, accuracy, battery, time: Date.now() }));
      return res.json({ ok: true });
    }
    return res.status(404).json({ error: 'Not found' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
};
