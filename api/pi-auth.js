module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST')
    return res.status(405).json({error: 'Method not allowed'});

  const token = req.body?.accessToken;

  if (typeof token !== 'string' || !token || token.length > 8192)
    return res.status(400).json({error: 'Invalid token'});

  try {
    const result = await fetch('https://api.minepi.com/v2/me', {
      headers: {Authorization: 'Bearer ' + token},
      signal: AbortSignal.timeout(10000)
    });

    if (!result.ok)
      return res.status(401).json({error: 'Verification failed'});

    const user = await result.json();

    if (typeof user.username !== 'string' || typeof user.uid !== 'string')
      return res.status(401).json({error: 'Invalid identity'});

    const url = process.env.UPSTASH_REDIS_REST_URL;
    const secret = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (!url || !secret)
      return res.status(503).json({error: 'Database not configured'});

    const now = new Date().toISOString();
    const key = 'volepi:user:' + user.uid;

    const saved = await fetch(url + '/pipeline', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify([
        ['HSETNX', key, 'createdAt', now],
        ['HSET', key, 'uid', user.uid,
          'username', user.username,
          'lastLogin', now],
        ['SADD', 'volepi:users', user.uid]
      ]),
      signal: AbortSignal.timeout(10000)
    });

    if (!saved.ok)
      return res.status(503).json({error: 'Database unavailable'});

    const data = await saved.json();

    if (!Array.isArray(data) || data.length !== 3 ||
        data.some(item => item.error))
      return res.status(503).json({error: 'Registration failed'});

    return res.status(200).json({
      username: user.username
    });

  } catch (err) {
    console.error('VolePi auth:', err.name, err.cause?.code || '');
    return res.status(502).json({error: 'Service unavailable'});
  }
};
