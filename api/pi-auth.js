
module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST')
    return res.status(405).json({error:'Method not allowed'});

  const token = req.body?.accessToken;

  if (typeof token !== 'string' || !token || token.length > 8192)
    return res.status(400).json({error:'Invalid token'});

  let stage = 'Pi API';

  try {
    const response = await fetch(
      'https://api.minepi.com/v2/me',
      {
        headers: {
          Authorization: 'Bearer ' + token
        },
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!response.ok)
      return res.status(401).json({
        error: 'Pi API HTTP ' + response.status
      });

    const user = await response.json();

    if (typeof user.uid !== 'string' ||
        typeof user.username !== 'string')
      return res.status(401).json({
        error:'Invalid identity'
      });

    stage = 'Upstash configuration';

    const url = (process.env.UPSTASH_REDIS_REST_URL || '')
      .trim().replace(/\/+$/, '');

    const secret = (process.env.UPSTASH_REDIS_REST_TOKEN || '')
      .trim();

    if (!url.startsWith('https://') || !secret)
      return res.status(503).json({
        error:'Upstash configuration invalid'
      });

    stage = 'Upstash connection';

    const now = new Date().toISOString();
    const key = 'volepi:user:' + user.uid;

    const saved = await fetch(url + '/pipeline', {
      method:'POST',
      headers:{
        Authorization:'Bearer ' + secret,
        'Content-Type':'application/json'
      },
      body:JSON.stringify([
        ['HSETNX',key,'createdAt',now],
        ['HSET',key,'uid',user.uid,
          'username',user.username,'lastLogin',now],
        ['SADD','volepi:users',user.uid]
      ]),
      signal:AbortSignal.timeout(10000)
    });

    if (!saved.ok)
      return res.status(503).json({
        error:'Upstash HTTP ' + saved.status
      });

    const data = await saved.json();

    if (!Array.isArray(data) || data.length !== 3 ||
        data.some(item => item.error))
      return res.status(503).json({
        error:'Upstash registration failed'
      });

    return res.status(200).json({
      username:user.username
    });

  } catch(e) {
    return res.status(502).json({
      error:stage + ': ' + e.name
    });
  }
};
