const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cron = require('node-cron');
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');
const path = require('path');

const PORT = process.env.PORT || 3000;
const APP_PASSWORD = process.env.APP_PASSWORD;
const JWT_SECRET = process.env.JWT_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHECK_INTERVAL_MINUTES = Math.max(10, Number(process.env.CHECK_INTERVAL_MINUTES || 30));
if (!APP_PASSWORD || !JWT_SECRET) {
  console.error('Configure APP_PASSWORD e JWT_SECRET nas variáveis de ambiente.');
  process.exit(1);
}

const db = new Database(process.env.DB_PATH || './data/prices.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, title TEXT,
 image TEXT, store TEXT, price REAL, currency TEXT DEFAULT 'BRL',
 target REAL, last_checked TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 last_error TEXT
);
CREATE TABLE IF NOT EXISTS history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL,
 price REAL NOT NULL, checked_at TEXT DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);
const app = express();
app.use(express.json({limit:'1mb'}));
app.use(express.static(path.join(__dirname,'public')));

function auth(req,res,next) {
 const h=req.headers.authorization||'';
 try { req.user=jwt.verify(h.replace(/^Bearer\s+/i,''),JWT_SECRET); next(); }
 catch { res.status(401).json({error:'Faça login para continuar.'}); }
}
app.post('/api/login',(req,res)=>{
 if(req.body.password!==APP_PASSWORD) return res.status(401).json({error:'Senha incorreta.'});
 res.json({token:jwt.sign({ok:true},JWT_SECRET,{expiresIn:'30d'})});
});
async function fetchProduct(url) {
 const parsed=new URL(url);
 if(!['http:','https:'].includes(parsed.protocol)) throw new Error('Link inválido.');
 const response=await axios.get(url,{
  timeout:18000, maxRedirects:5,
  headers:{'User-Agent':'Mozilla/5.0 (compatible; PriceMonitor/1.0; +https://example.com)','Accept-Language':'pt-BR,pt;q=0.9,en;q=0.8'}
 });
 const html=response.data;
 const $=cheerio.load(html);
 const metas=[
  $('meta[property="og:title"]').attr('content'),
  $('meta[name="twitter:title"]').attr('content'),
  $('title').first().text()
 ].filter(Boolean);
 let title=metas[0]||'Produto sem título';
 let image=$('meta[property="og:image"]').attr('content')||$('meta[name="twitter:image"]').attr('content')||'';
 let price=null, currency='BRL';
 const candidates=[
  $('meta[property="product:price:amount"]').attr('content'),
  $('meta[property="og:price:amount"]').attr('content'),
  $('meta[itemprop="price"]').attr('content'),
  $('[itemprop="price"]').first().attr('content')
 ];
 for(const c of candidates){const n=parsePrice(c);if(n>0){price=n;break;}}
 function walk(obj){
  if(!obj||typeof obj!=='object') return;
  if(Array.isArray(obj)){obj.forEach(walk);return;}
  const t=String(obj['@type']||'').toLowerCase();
  if(t.includes('product')){
   if(obj.name && title==='Produto sem título') title=obj.name;
   if(obj.image && !image) image=Array.isArray(obj.image)?obj.image[0]:obj.image;
   const offers=Array.isArray(obj.offers)?obj.offers[0]:obj.offers;
   if(offers){
    const n=parsePrice(offers.price||offers.lowPrice);
    if(n>0 && price===null) price=n;
    if(offers.priceCurrency) currency=offers.priceCurrency;
   }
  }
  for(const v of Object.values(obj)) if(v&&typeof v==='object') walk(v);
 }
 $('script[type="application/ld+json"]').each((_,el)=>{
  try{walk(JSON.parse($(el).contents().text()));}catch{}
 });
 if(price===null){
  const text=$('body').text().replace(/\s+/g,' ');
  const m=text.match(/(?:R\$\s?)([\d.]+,\d{2})/);
  if(m) price=parsePrice(m[1]);
 }
 if(image){try{image=new URL(image,response.request.res.responseUrl||url).href;}catch{}}
 return {title:String(title).trim().slice(0,250),image,store:parsed.hostname.replace(/^www\./,''),price,currency};
}
function parsePrice(v){
 if(v===undefined||v===null) return null;
 let s=String(v).trim().replace(/[^\d,.-]/g,'');
 if(s.includes(',')&&s.includes('.')) s=s.replace(/\./g,'').replace(',','.');
 else if(s.includes(',')) s=s.replace(',','.');
 const n=Number(s); return Number.isFinite(n)&&n>0?n:null;
}
async function telegram(method,payload){
 if(!TELEGRAM_BOT_TOKEN) return null;
 const r=await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`,payload,{timeout:12000});
 return r.data;
}
async function sendAlert(message){
 const row=db.prepare("SELECT value FROM settings WHERE key='telegram_chat_id'").get();
 if(row?.value) await telegram('sendMessage',{chat_id:row.value,text:message,parse_mode:'HTML',disable_web_page_preview:true});
}
app.get('/api/products',auth,(req,res)=>{
 const rows=db.prepare('SELECT * FROM products ORDER BY created_at DESC').all();
 res.json(rows);
});
app.post('/api/products',auth,async(req,res)=>{
 try{
  const url=String(req.body.url||'').trim();
  if(!url) return res.status(400).json({error:'Informe o link do produto.'});
  const data=await fetchProduct(url);
  const target=parsePrice(req.body.target);
  const result=db.prepare(`INSERT INTO products(url,title,image,store,price,currency,target,last_checked,last_error)
   VALUES(@url,@title,@image,@store,@price,@currency,@target,CURRENT_TIMESTAMP,NULL)`)
   .run({url,title:data.title,image:data.image,store:data.store,price:data.price,currency:data.currency,target});
  const id=result.lastInsertRowid;
  if(data.price) db.prepare('INSERT INTO history(product_id,price) VALUES(?,?)').run(id,data.price);
  res.json({id,...data,url,target,notice:data.price===null?'Produto cadastrado, mas não foi possível identificar o preço automaticamente.':''});
 }catch(e){res.status(400).json({error:'Não consegui ler essa página: '+(e.message||'erro desconhecido')});}
});
app.patch('/api/products/:id',auth,(req,res)=>{
 const id=Number(req.params.id), target=req.body.target===null||req.body.target===''?null:parsePrice(req.body.target);
 const info=db.prepare('UPDATE products SET target=? WHERE id=?').run(target,id);
 if(!info.changes) return res.status(404).json({error:'Produto não encontrado.'});
 res.json({ok:true});
});
app.delete('/api/products/:id',auth,(req,res)=>{
 db.prepare('DELETE FROM history WHERE product_id=?').run(req.params.id);
 db.prepare('DELETE FROM products WHERE id=?').run(req.params.id);
 res.json({ok:true});
});
app.get('/api/products/:id/history',auth,(req,res)=>{
 res.json(db.prepare('SELECT price,checked_at FROM history WHERE product_id=? ORDER BY id DESC LIMIT 100').all(req.params.id));
});
app.get('/api/telegram/status',auth,(req,res)=>{
 const row=db.prepare("SELECT value FROM settings WHERE key='telegram_chat_id'").get();
 res.json({configured:!!row?.value,botReady:!!TELEGRAM_BOT_TOKEN});
});
app.post('/api/telegram/connect',auth,async(req,res)=>{
 try{
  if(!TELEGRAM_BOT_TOKEN) return res.status(400).json({error:'O administrador ainda precisa configurar TELEGRAM_BOT_TOKEN no servidor.'});
  const updates=await telegram('getUpdates',{limit:100,timeout:0});
  const chats=(updates.result||[]).map(u=>u.message?.chat).filter(c=>c&&c.type==='private');
  const chat=chats[chats.length-1];
  if(!chat) return res.status(400).json({error:'Ainda não encontrei uma conversa. Abra seu bot no Telegram e envie /start; depois tente novamente.'});
  db.prepare("INSERT INTO settings(key,value) VALUES('telegram_chat_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(chat.id));
  await sendAlert('✅ <b>Telegram conectado!</b> Você receberá aqui os alertas de alteração de preços.');
  res.json({ok:true});
 }catch(e){res.status(400).json({error:'Falha ao conectar Telegram: '+e.message});}
});
async function checkOne(p){
 try{
  const data=await fetchProduct(p.url);
  if(data.price){
   if(p.price!==null && p.price!==data.price){
    const diff=data.price-p.price, pct=(diff/p.price)*100;
    const arrow=diff<0?'📉':'📈';
    await sendAlert(`${arrow} <b>Preço alterado!</b>\n${escapeHtml(data.title||p.title)}\nAnterior: ${money(p.price)}\nAtual: <b>${money(data.price)}</b> (${pct>0?'+':''}${pct.toFixed(2)}%)\n${p.url}`);
   }
   if(p.target && data.price<=p.target && (!p.price || p.price>p.target)){
    await sendAlert(`🎯 <b>Preço-alvo atingido!</b>\n${escapeHtml(data.title||p.title)}\nAtual: <b>${money(data.price)}</b>\nMeta: ${money(p.target)}\n${p.url}`);
   }
   db.prepare('INSERT INTO history(product_id,price) VALUES(?,?)').run(p.id,data.price);
   db.prepare(`UPDATE products SET title=?,image=?,store=?,price=?,currency=?,last_checked=CURRENT_TIMESTAMP,last_error=NULL WHERE id=?`)
    .run(data.title,data.image,data.store,data.price,data.currency,p.id);
  } else {
   db.prepare('UPDATE products SET last_checked=CURRENT_TIMESTAMP,last_error=? WHERE id=?').run('Preço não encontrado na página.',p.id);
  }
 }catch(e){db.prepare('UPDATE products SET last_checked=CURRENT_TIMESTAMP,last_error=? WHERE id=?').run(String(e.message).slice(0,250),p.id);}
}
function money(n){return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n);}
function escapeHtml(s){return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
async function checkAll(){
 const rows=db.prepare('SELECT * FROM products').all();
 for(const p of rows) await checkOne(p);
}
cron.schedule(`*/${CHECK_INTERVAL_MINUTES} * * * *`,checkAll);
app.post('/api/check-now',auth,async(req,res)=>{await checkAll();res.json({ok:true});});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`Monitor de Preços rodando na porta ${PORT}`));
