
const crypto = require('node:crypto');

module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const apiKey = (process.env.PI_API_KEY || '').trim();
  const seed = (process.env.PI_WALLET_SECRET || '').trim();
  const admin = (process.env.PI_TEST_ADMIN_KEY || '').trim();
  const wallet = (process.env.PI_TEST_WALLET_ADDRESS || '').trim();
  let walletMatches = false;

  try {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const decode = s => {
      let bits = '';
      for (const c of s) {
        const n = alphabet.indexOf(c);
        if (n < 0) throw Error('Invalid key');
        bits += n.toString(2).padStart(5, '0');
      }
      return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
    };

    const raw = decode(seed);
    const address = decode(wallet);

    if (raw.length === 35 && address.length === 35 &&
        raw[0] === 144 && address[0] === 48) {
      const privateKey = crypto.createPrivateKey({
        key: Buffer.concat([
          Buffer.from('302e020100300506032b657004220420', 'hex'),
          raw.subarray(1, 33)
        ]),
        format: 'der',
        type: 'pkcs8'
      });

      const publicKey = crypto.createPublicKey(privateKey)
        .export({format:'der', type:'spki'})
        .subarray(-32);

      walletMatches = publicKey.equals(address.subarray(1, 33));
    }
  } catch {}
  if (req.method === 'GET') {
    return res.status(200).json({
      network: 'Pi Testnet',
walletPreview: wallet.slice(0,5) + '...' + wallet.slice(-5),
      walletMatches: walletMatches,
apiKeyConfigured: !!apiKey,
      walletSecretConfigured: /^S[A-Z2-7]{55}$/.test(seed),
      adminConfigured: admin.length >= 24,
      walletConfigured: /^G[A-Z2-7]{55}$/.test(wallet)
    });
  }

  if (req.method !== 'POST')
    return res.status(405).json({error:'Method not allowed'});

  const hash = x => crypto.createHash('sha256').update(x).digest();

  if (admin.length < 24 ||
      !crypto.timingSafeEqual(
        hash(req.headers.authorization || ''),
        hash('Bearer ' + admin)
      ))
    return res.status(403).json({error:'Admin required'});

  if (!walletMatches || !apiKey ||   !/^S[A-Z2-7]{55}$/.test(seed) ||
      !/^G[A-Z2-7]{55}$/.test(wallet))
    return res.status(503).json({error:'Configuration incomplete'});

  const uid = req.body?.uid;

  if (typeof uid !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(uid))
    return res.status(400).json({error:'Invalid user'});

  let redis;
  let locked = false;
  let started = false;

  const lock = 'volepi:testnet:payment:lock';
  const key = 'volepi:testnet:payment:user:' + uid;
  const wallets = 'volepi:testnet:payment:wallets';

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (url.protocol !== 'https:' ||
        !url.hostname.endsWith('.upstash.io') ||
        url.username || url.password || url.port || !token)
      throw Error('Redis configuration');

    redis = async (...command) => {
      const r = await fetch(url.origin, {
        method:'POST',
        headers:{
          Authorization:'Bearer ' + token,
          'Content-Type':'application/json'
        },
        body:JSON.stringify(command),
        redirect:'error',
        signal:AbortSignal.timeout(7000)
      });

      const data = await r.json();

      if (!r.ok || data.error)
        throw Error('Redis unavailable');

      return data.result;
    };

    if (!await redis('SISMEMBER','volepi:users',uid))
      return res.status(404).json({error:'User not registered'});

    if (await redis('SET',lock,uid,'NX') !== 'OK')
      return res.status(409).json({error:'Payment locked'});

    locked = true;

    if (await redis('EXISTS',key))
      return res.status(409).json({error:'Payment already recorded'});

    if (await redis('SCARD',wallets) >= 5)
      return res.status(409).json({error:'Test limit reached'});

    const sdk = await import('pi-backend');
    const PiNetwork = sdk.default.default || sdk.default;
    const pi = new PiNetwork(apiKey, seed);

    const pendingResponse = await pi.getIncompleteServerPayments();
const pending = Array.isArray(pendingResponse)
  ? pendingResponse
  : pendingResponse?.incomplete_server_payments;

    if (!Array.isArray(pending) || pending.length)
      return res.status(409).json({
  error: 'Review pending payments',
  isArray: Array.isArray(pending),
  pendingCount: Array.isArray(pending) ? pending.length : null,
  responseType: typeof pending,
  responseKeys: Object.keys(pending || {})
});
    await redis('HSET',key,'status','creating');
    started = true;

    const paymentId = await pi.createPayment({
      amount:0.01,
      memo:'VolePi Testnet payment test',
      metadata:{purpose:'testnet-verification'},
      uid
    });

    await redis('HSET',key,'paymentId',paymentId);

    const p = await pi.getPayment(paymentId);

    if (p.network !== 'Pi Testnet' ||
        p.direction !== 'app_to_user' ||
        p.user_uid !== uid ||
p.to_address !== 'GCCOI3PKAHLMXIJJF65C4FXE7YMKVN5C4FLL3JKXDJYGKOO2F3TOIOBQ' ||
        p.from_address !== wallet ||
        Number(p.amount) !== 0.01 ||
        !/^G[A-Z2-7]{55}$/.test(p.to_address || ''))
      throw Error('Payment verification failed');

    if (await redis('SISMEMBER',wallets,p.to_address))
      throw Error('Wallet already tested');

    const txid = await pi.submitPayment(paymentId);

    await redis('HSET',key,'txid',txid);

    const completed = await pi.completePayment(paymentId,txid);

    if (!completed.status?.developer_completed ||
        !completed.status?.transaction_verified)
      throw Error('Completion verification failed');

    await redis('SADD',wallets,p.to_address);
    await redis('HSET',key,'status','completed');

    started = false;

    return res.status(200).json({
      success:true,
      network:'Pi Testnet',
      amount:0.01,
      completedWallets:await redis('SCARD',wallets)
    });

  } catch (e) {
    console.error('TESTNET_PAYMENT_ERROR', {
      name: e?.name,
      status: e?.response?.status,
      started: started,
missingScope:
  e?.response?.data?.error === 'missing_scope',
httpMethod: e?.config?.method || null
    });

    return res.status(503).json({
      error:'Payment unavailable',
errorType: e?.name || 'Unknown',
httpStatus: e?.response?.status || null,
      manualReviewRequired:started
    });

  } finally {
    if (locked && !started && redis) {
      try {
        await redis('DEL',lock);
      } catch {}
    }
  }
};
