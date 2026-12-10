const crypto = require('node:crypto');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'GET')
    return res.status(405).json({error:'Read only'});

  const password = process.env.VOLEPI_ADMIN_PASSWORD || '';
  const hash = s => crypto.createHash('sha256').update(s).digest();

  if (password.length < 24)
    return res.status(503).json({error:'Admin configuration incomplete'});

  const expected = 'Basic ' +
    Buffer.from('admin:' + password).toString('base64');

  if (!crypto.timingSafeEqual(
    hash(req.headers.authorization || ''),
    hash(expected)
  )) {
    res.setHeader('WWW-Authenticate', 'Basic realm="VolePi Payment Admin"');
    return res.status(401).json({error:'Admin login required'});
  }

  const result = {
    readOnly:true,
    lock:null,
    records:[],
    pending:null
  };

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (url.protocol !== 'https:' ||
        !url.hostname.endsWith('.upstash.io') ||
        url.username || url.password || url.port || !token)
      throw Error('Redis configuration');

    const redis = async (...cmd) => {
      const r = await fetch(url.origin, {
        method:'POST',
        headers:{
          Authorization:'Bearer ' + token,
          'Content-Type':'application/json'
        },
        body:JSON.stringify(cmd),
        redirect:'error',
        signal:AbortSignal.timeout(7000)
      });

      const d = await r.json();

      if (!r.ok || d.error)
        throw Error('Redis unavailable');

      return d.result;
    };

    result.lock = await redis(
      'GET','volepi:testnet:payment:lock'
    );

    const scan = await redis(
      'SSCAN','volepi:users','0','COUNT',100
    );

    const ids = [...new Set([
      result.lock,...scan[1].slice(0,100)
    ])].filter(uid =>
      typeof uid === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(uid)
    );

    result.nextCursor = scan[0];

    for (const uid of ids) {
      const [username,lastLogin] = await redis(
        'HMGET','volepi:user:' + uid,
        'username','lastLogin'
      );

      const [status,paymentId,txid] = await redis(
        'HMGET','volepi:testnet:payment:user:' + uid,
        'status','paymentId','txid'
      );

      result.records.push({
        uid,username,lastLogin,status,paymentId,txid
      });
    }

    result.completedWalletCount = await redis(
      'SCARD','volepi:testnet:payment:wallets'
    );

  } catch {
    result.redisError = 'Redis read failed';
  }

  const apiKey = (process.env.PI_API_KEY || '').trim();

  if (!apiKey)
    return res.status(503).json({
      ...result,error:'Pi API key missing'
    });

  const summarize = p => ({
    identifier:p.identifier,
    uid:p.user_uid,
    network:p.network,
    direction:p.direction,
    amount:p.amount,
    from:p.from_address,
    to:p.to_address,
    status:p.status,
    txid:p.transaction?.txid || null
  });

  const piGet = async path => {
    const r = await fetch(
      'https://api.minepi.com/v2/payments/' + path,
      {
        headers:{Authorization:'Key ' + apiKey},
        redirect:'error',
        signal:AbortSignal.timeout(10000)
      }
    );

    if (!r.ok)
      return {httpStatus:r.status};

    return {
      httpStatus:r.status,
      data:await r.json()
    };
  };

  try {
    const r = await piGet('incomplete_server_payments');
    const list = r.data?.incomplete_server_payments;

    result.pending = {
      httpStatus:r.httpStatus,
      valid:Array.isArray(list),
      payments:Array.isArray(list)
        ? list.map(summarize) : null
    };

    for (const row of result.records) {
      if (typeof row.paymentId !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(row.paymentId))
        continue;

      const p = await piGet(
        encodeURIComponent(row.paymentId)
      );

      row.piPayment = {
        httpStatus:p.httpStatus,
        payment:p.data ? summarize(p.data) : null
      };
    }

  } catch {
    result.piError = 'Pi read failed';
  }

  return res.status(200).json(result);
};