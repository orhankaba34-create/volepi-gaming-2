const crypto = require('node:crypto');

module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST')
    return res.status(405).json({error:'Method not allowed'});

  const {accessToken, adId, action} = req.body || {};

  if (typeof accessToken !== 'string' ||
      !accessToken || accessToken.length > 8192)
    return res.status(401).json({error:'Sign in required'});

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    const apiKey = process.env.PI_API_KEY;

    if (url.protocol !== 'https:' ||
        !url.hostname.endsWith('.upstash.io') ||
        url.username || url.password ||
        url.port || !token || !apiKey)
      throw Error('Configuration unavailable');

    async function redis(command) {
      const r = await fetch(url.origin, {
        method:'POST',
        headers:{
          Authorization:'Bearer ' + token,
          'Content-Type':'application/json'
        },
        body:JSON.stringify(command),
        signal:AbortSignal.timeout(10000)
      });

      const data = await r.json();
      if (!r.ok || data.error) throw Error('Database unavailable');
      return data.result;
    }

    const auth = await fetch('https://api.minepi.com/v2/me', {
      headers:{Authorization:'Bearer ' + accessToken},
      signal:AbortSignal.timeout(10000)
    });

    if (!auth.ok)
      return res.status(401).json({error:'Pi verification failed'});

    const user = await auth.json();

    if (typeof user.uid !== 'string' || !user.uid)
      return res.status(401).json({error:'Invalid user'});

    const hash = value =>
      crypto.createHash('sha256').update(value).digest('hex');

    const uid = hash(user.uid);
    const day = new Date().toISOString().slice(0,10);
    const dailyKey = 'volepi:ads:daily:' + uid + ':' + day;
    const xpKey = 'volepi:ads:xp:' + uid;

    if (action === 'status') {
      const values = await redis(['MGET',dailyKey,xpKey]);
      return res.json({
        watched:Number(values[0] || 0),
        bonusXP:Number(values[1] || 0),
        limit:5
      });
    }

    if (action !== 'claim' ||
        typeof adId !== 'string' ||
        !adId || adId.length > 4096)
      return res.status(400).json({error:'Invalid ad'});

    const verify = await fetch(
      'https://api.minepi.com/v2/ads_network/status/' +
      encodeURIComponent(adId), {
        headers:{Authorization:'Key ' + apiKey},
        signal:AbortSignal.timeout(10000)
      }
    );

    if (!verify.ok)
      return res.status(403).json({error:'Ad verification unavailable'});

    const ad = await verify.json();

    if (ad.mediator_ack_status !== 'granted' ||
        ad.identifier !== adId)
      return res.status(403).json({error:'Ad not verified'});

    const script = `
      local count = tonumber(redis.call('GET', KEYS[2]) or '0')
      local xp = tonumber(redis.call('GET', KEYS[3]) or '0')

      if redis.call('EXISTS', KEYS[1]) == 1 or count >= 5 then
        return {0,count,xp}
      end

      redis.call('SET', KEYS[1], ARGV[1])
      count = redis.call('INCR', KEYS[2])
      redis.call('EXPIRE', KEYS[2], 172800)
      xp = redis.call('INCRBY', KEYS[3], 50)

      return {1,count,xp}
    `;

    const result = await redis([
      'EVAL', script, 3,
      'volepi:ads:used:' + hash(adId),
      dailyKey, xpKey, uid
    ]);

    return res.json({
      rewarded:result[0] === 1,
      watched:result[1],
      bonusXP:result[2],
      limit:5
    });

  } catch(e) {
    return res.status(503).json({
      error:'Reward service temporarily unavailable'
    });
  }
};