module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const limits = {
    reaction: 1000,
    hunt: 3000,
    memory: 180,
    freeKick: 10000
  };

  if (!['GET', 'POST'].includes(req.method))
    return res.status(405).json({error: 'Method not allowed'});

  const game = req.method === 'POST'
    ? req.body?.game
    : req.query?.game;

  if (typeof game !== 'string' ||
      !Object.hasOwn(limits, game))
    return res.status(400).json({error: 'Invalid game'});

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const secret = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (url.protocol !== 'https:' ||
        !url.hostname.endsWith('.upstash.io') ||
        url.username || url.password || url.port || !secret)
      throw Error('Invalid configuration');

    const redis = async commands => {
      const response = await fetch(url.origin + '/pipeline', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + secret,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(commands),
        redirect: 'error',
        signal: AbortSignal.timeout(7000)
      });

      const data = await response.json();

      if (!response.ok ||
          !Array.isArray(data) ||
          data.length !== commands.length ||
          data.some(x => !x || x.error))
        throw Error('Redis unavailable');

      return data.map(x => x.result);
    };

    const key = 'volepi:scores:' + game;

    if (req.method === 'POST') {
      const {accessToken, score} = req.body || {};

      if (typeof accessToken !== 'string' ||
          !accessToken || accessToken.length > 8192)
        return res.status(401).json({error: 'Sign in required'});

      if (!Number.isInteger(score) ||
          score < 0 || score > limits[game])
        return res.status(400).json({error: 'Invalid score'});

      const response = await fetch('https://api.minepi.com/v2/me', {
        headers: {Authorization: 'Bearer ' + accessToken},
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok)
        return res.status(401).json({error: 'Pi verification failed'});

      const user = await response.json();

      if (typeof user.uid !== 'string' || !user.uid)
        return res.status(401).json({error: 'Invalid identity'});

      const [registered] = await redis([
        ['SISMEMBER', 'volepi:users', user.uid]
      ]);

      if (registered !== 1)
        return res.status(403).json({error: 'Registration required'});

      const [allowed] = await redis([
        ['SET', 'volepi:scorelimit:' + game + ':' + user.uid,
         '1', 'NX', 'EX', 2]
      ]);

      if (allowed !== 'OK')
        return res.status(429).json({error: 'Please wait'});

      await redis([
        ['ZADD', key, 'GT', score, user.uid]
      ]);

      return res.status(200).json({
        saved: true,
        verifiedScore: false
      });
    }

    const [ranking] = await redis([
      ['ZREVRANGE', key, 0, 19, 'WITHSCORES']
    ]);

    const players = [];

    for (let i = 0; i < ranking.length; i += 2) {
      players.push({
        rank: i / 2 + 1,
        player: 'Player ' + (i / 2 + 1),
        score: Number(ranking[i + 1])
      });
    }

    return res.status(200).json({
      game,
      players,
      experimental: true
    });

  } catch (e) {
    return res.status(503).json({
      error: 'Score service unavailable'
    });
  }
};
