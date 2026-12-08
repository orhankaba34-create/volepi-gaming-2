module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') {
    return res.status(405).json({error:'Method not allowed'});
  }

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (url.protocol !== 'https:' ||
        !url.hostname.endsWith('.upstash.io') ||
        !token) {
      throw Error('Invalid configuration');
    }

    const r = await fetch(url.origin + '/pipeline', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify([
        ['PING'],
        ['SCARD', 'volepi:users']
      ]),
      redirect: 'error',
      signal: AbortSignal.timeout(8000)
    });

    const data = await r.json();

    if (!r.ok || data[0]?.result !== 'PONG' ||
        !Number.isInteger(data[1]?.result)) {
      throw Error('Database unavailable');
    }

    return res.status(200).json({
      connected: true,
      players: data[1].result
    });

  } catch (e) {
    return res.status(503).json({
      connected: false,
      error: 'Database unavailable'
    });
  }
};
