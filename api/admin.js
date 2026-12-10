const crypto = require('node:crypto');
module.exports = async function(req,res){
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  if(req.method!=='GET')return res.status(405).send('Method not allowed');
  const password=process.env.VOLEPI_ADMIN_PASSWORD||'';
  if(password.length<24)return res.status(503).send('Admin password not configured');
  const hash=s=>crypto.createHash('sha256').update(s).digest();
  const expected='Basic '+Buffer.from('admin:'+password).toString('base64');
  if(!crypto.timingSafeEqual(hash(req.headers.authorization||''),hash(expected))){
    res.setHeader('WWW-Authenticate','Basic realm="VolePi Admin"');
    return res.status(401).send('Admin login required');
  }
  const esc=s=>String(s??'-').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date=s=>s?new Date(s).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'}):'-';
  try{
    const url=new URL(process.env.UPSTASH_REDIS_REST_URL);
    const token=process.env.UPSTASH_REDIS_REST_TOKEN;
    if(url.protocol!=='https:'||!url.hostname.endsWith('.upstash.io')||!token)throw Error();
    const redis=async commands=>{
      const r=await fetch(url.origin+'/pipeline',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(commands),redirect:'error',signal:AbortSignal.timeout(7000)});
      const d=await r.json();
      if(!r.ok||!Array.isArray(d)||d.length!==commands.length||d.some(x=>x.error))throw Error();
      return d.map(x=>x.result);
    };
    const cursor=String(req.query?.cursor||'0');
    if(!/^\d{1,20}$/.test(cursor))return res.status(400).send('Invalid cursor');
    const [total,scan]=await redis([['SCARD','volepi:users'],['SSCAN','volepi:users',cursor,'COUNT',50]]);
    const [next,ids]=scan;
    const users=ids.length?await redis(ids.map(id=>['HMGET','volepi:user:'+id,'username','createdAt','lastLogin'])):[];
    const rows=users.map((u,i)=>'<tr><td>'+esc(u[0])+'<br><small>'+esc(ids[i].slice(0,8))+'</small></td><td>'+esc(date(u[1]))+'</td><td>'+esc(date(u[2]))+'</td></tr>').join('');
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.status(200).send('<!DOCTYPE html><html lang="tr"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VolePi Admin</title><style>*{box-sizing:border-box}body{background:#140d25;color:white;font:16px system-ui;margin:0;padding:18px}h1,h2{color:#ffd66b}.card{background:#281b40;padding:18px;border-radius:16px;margin:15px 0}strong{font-size:48px;color:#ffd66b}table{width:100%;font-size:13px;border-collapse:collapse}td,th{text-align:left;padding:10px 4px;border-bottom:1px solid #493765;overflow-wrap:anywhere}a{color:#ffd66b}small{color:#c5b7d9}</style><h1>π VolePi Admin</h1><small>Özel yönetici paneli</small><div class="card">Toplam kayıtlı kullanıcı<br><strong>'+esc(total)+'</strong></div><div class="card"><h2>Kullanıcılar</h2><table><tr><th>Kullanıcı</th><th>Kayıt tarihi</th><th>Son giriş</th></tr>'+rows+'</table></div><a href="/api/admin">Yenile</a>'+ (String(next)!=='0'?' | <a href="/api/admin?cursor='+esc(next)+'">Sonraki sayfa</a>':'')+'<p><small>İşiniz bitince gizli sekmeyi kapatın.</small></p></html>');
  }catch(e){return res.status(502).send('Veritabani okunamadi');}
};
