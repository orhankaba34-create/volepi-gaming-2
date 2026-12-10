module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST')
    return res.status(405).json({error:'Method not allowed'});

  const token = req.body?.accessToken;

  if (typeof token !== 'string' || !token || token.length > 8192)
    return res.status(400).json({error:'Invalid token'});

  let user;

  try {
    const r = await fetch('https://api.minepi.com/v2/me', {
      headers: {Authorization: 'Bearer ' + token},
      signal: AbortSignal.timeout(10000)
    });

    if (!r.ok)
      return res.status(r.status === 401 || r.status === 403 ? 401 : 502).json({error:'Pi verification failed'});

    user = await r.json();

    if (typeof user.uid !== 'string' || !user.uid || typeof user.username !== 'string' || !user.username)
      return res.status(401).json({error:'Invalid identity'});

  } catch (e) {
    return res.status(502).json({error:'Pi verification unavailable'});
  }
const walletScopeGranted =
  Array.isArray(user.credentials?.scopes) &&
  user.credentials.scopes.includes('wallet_address');

console.info('VOLEPI_AUTH_CHECK', {
  uid: user.uid,
  walletScopeGranted
});
  let registered = false;

  try {
    const url = new URL((process.env.UPSTASH_REDIS_REST_URL || '').trim());
    const secret = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();

    if (url.protocol !== 'https:' || !url.hostname.endsWith('.upstash.io') || url.username || url.password || url.port || !secret)
      throw Error('Invalid Redis configuration');

    const now = new Date().toISOString();
    const key = 'volepi:user:' + user.uid;

    const r = await fetch(url.origin + '/pipeline', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify([
        ['HSETNX', key, 'createdAt', now],
        ['HSET', key, 'uid', user.uid, 'username', user.username, 'lastLogin', now],
        ['SADD', 'volepi:users', user.uid]
      ]),
      redirect: 'error',
      signal: AbortSignal.timeout(7000)
    });

    if (r.ok) {
      const data = await r.json();
      registered = Array.isArray(data) && data.length === 3 && data.every(x => x && Number.isInteger(x.result) && !x.error);

      if (!registered)
        console.warn('VolePi Redis command failure');
    } else {
      console.warn('VolePi Redis HTTP', r.status);
    }

  } catch (e) {
    console.warn('VolePi Redis unavailable', e.name);
  }

  return res.status(200).json({
    uid: user.uid,
username: user.username,
    registered,
    ...(registered ? {} : {warning:'Pi verified; database registration pending'})
  });
};
