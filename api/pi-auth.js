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

    return res.status(200).json({username: user.username});

  } catch {
    return res.status(502).json({error: 'Pi API unavailable'});
  }
};
