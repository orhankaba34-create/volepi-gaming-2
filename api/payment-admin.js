const crypto = require('node:crypto');
const payment = require('./testnet-payment');

module.exports = async function(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const password = process.env.VOLEPI_ADMIN_PASSWORD || '';
  const adminKey = process.env.PI_TEST_ADMIN_KEY || '';

  if (password.length < 24 || adminKey.length < 24)
    return res.status(503).send('Admin configuration incomplete');

  const hash = s => crypto.createHash('sha256').update(s).digest();

  const expected = 'Basic ' +
    Buffer.from('admin:' + password).toString('base64');

  if (!crypto.timingSafeEqual(
    hash(req.headers.authorization || ''),
    hash(expected)
  )) {
    res.setHeader('WWW-Authenticate', 'Basic realm="VolePi Payment Admin"');
    return res.status(401).send('Admin login required');
  }

  if (req.method === 'POST') {
    if (
      req.headers.origin !== 'https://volepi-gaming-2.vercel.app' ||
      req.headers['x-volepi-confirm'] !== 'testnet-payment' ||
      req.body?.confirm !== true
    ) {
      return res.status(403).json({error:'Confirmation required'});
    }

    return payment({
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + adminKey
      },
      body: {
        uid: req.body.uid
      }
    }, res);
  }

  if (req.method !== 'GET')
    return res.status(405).send('Method not allowed');

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;',
    '<':'&lt;',
    '>':'&gt;',
    '"':'&quot;',
    "'":'&#39;'
  }[c]));

  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.upstash.io') ||
      url.username || url.password || url.port || !token
    ) throw Error('Redis configuration');

    const redis = async commands => {
      const r = await fetch(url.origin + '/pipeline', {
        method:'POST',
        headers:{
          Authorization:'Bearer ' + token,
          'Content-Type':'application/json'
        },
        body:JSON.stringify(commands),
        redirect:'error',
        signal:AbortSignal.timeout(7000)
      });

      const data = await r.json();

      if (!r.ok || !Array.isArray(data) ||
          data.length !== commands.length ||
          data.some(x => !x || x.error))
        throw Error('Database unavailable');

      return data.map(x => x.result);
    };

    const [scan] = await redis([
      ['SSCAN','volepi:users','0','COUNT',100]
    ]);

    const ids = scan[1].slice(0,100);

    const users = ids.length ? await redis(
      ids.map(id => [
        'HGET','volepi:user:' + id,'username'
      ])
    ) : [];

    const options = ids.map((id,i) =>
      '<option value="' + esc(id) + '">' +
      esc(users[i] || 'Unknown') +
      ' (' + esc(id.slice(0,8)) + ')' +
      '</option>'
    ).join('');

    const nonce = crypto.randomBytes(24).toString('base64');

    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'nonce-" +
      nonce +
      "'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    );

    res.setHeader('Content-Type','text/html; charset=utf-8');

    return res.status(200).send(`
<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VolePi Payment Admin</title>
<style>
*{box-sizing:border-box}
body{
  background:#140d25;
  color:white;
  font:16px system-ui;
  padding:20px;
  margin:0
}
h1,h2{color:#ffd66b}
.card{
  background:#281b40;
  padding:20px;
  border-radius:16px;
  margin:20px 0
}
select,button{
  width:100%;
  padding:15px;
  margin:12px 0;
  border:0;
  border-radius:12px;
  font-size:16px
}
button{
  background:#ffd66b;
  color:#140d25;
  font-weight:bold
}
button:disabled{opacity:.5}
pre{
  white-space:pre-wrap;
  overflow-wrap:anywhere
}
a{color:#ffd66b}
</style>
</head>
<body>

<h1>π VolePi Payment Admin</h1>
<p>Private Testnet Payment Panel</p>

<div class="card">
<h2>Pi Testnet</h2>
<p>Amount: 0.01 Test-Pi</p>
<p>Maximum: 5 different wallets</p>
<p>No Mainnet payments</p>
</div>

<div class="card">
<h2>Select user</h2>

<select id="uid">
<option value="">Select a user</option>
${options}
</select>

<button id="send">Send 0.01 Test-Pi</button>

<pre id="result">Waiting for confirmation...</pre>
</div>

<a href="/api/admin">Back to Admin</a>

<script nonce="${nonce}">
const button = document.getElementById('send');
const result = document.getElementById('result');

button.onclick = async () => {
  const uid = document.getElementById('uid').value;

  if (!uid) {
    result.textContent = 'Select a user first.';
    return;
  }

  if (!confirm('Send 0.01 Test-Pi to selected user?'))
    return;

  button.disabled = true;
  result.textContent = 'Processing payment...';

  try {
    const r = await fetch('/api/payment-admin', {
      method:'POST',
      credentials:'same-origin',
      headers:{
        'Content-Type':'application/json',
        'X-VolePi-Confirm':'testnet-payment'
      },
      body:JSON.stringify({
        uid,
        confirm:true
      })
    });

    const data = await r.json();

    result.textContent = JSON.stringify(data,null,2);

    if (r.ok && data.success) {
      result.textContent =
        'Payment completed!\\n' +
        JSON.stringify(data,null,2);
    }
  } catch(e) {
    result.textContent =
      'Connection error. Check payment status before retrying.';
  }
};
</script>
</body>
</html>
    `);

  } catch(e) {
    return res.status(502).send('Database unavailable');
  }
};