// Telegram bot: /start reply with Open button, menu button, webhook. Preloaded with `node -r ./bot.js server.js`.
const express=require('express'),crypto=require('crypto'),E=process.env;
const API=(m,b)=>fetch(`https://api.telegram.org/bot${E.BOT_TOKEN}/${m}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
const secret=crypto.createHash('sha256').update('wh'+E.BOT_TOKEN).digest('hex').slice(0,32);
const url=E.APP_URL||E.RENDER_EXTERNAL_URL||'https://gatepay-bnk2.onrender.com';
const orig=express.application.listen;
express.application.listen=function(...a){
 const app=this;
 app.post('/tg-webhook',(req,res)=>{
  if(req.get('x-telegram-bot-api-secret-token')!==secret)return res.sendStatus(403);
  res.sendStatus(200);
  const m=req.body&&req.body.message;if(!m||!m.text||m.chat.type!=='private')return;
  if(/^\/(start|help|app|open)\b/i.test(m.text)){
   API('sendMessage',{chat_id:m.chat.id,text:'Welcome to GATEPAY 💰\n\nComplete tasks, check in daily, redeem promo codes and invite friends to earn naira. Tap the button below to open the app.',reply_markup:{inline_keyboard:[[{text:'🚀 Open GATEPAY',web_app:{url}}]]}}).catch(console.error)}
 });
 const r=orig.apply(this,a);
 API('setWebhook',{url:url+'/tg-webhook',secret_token:secret,allowed_updates:['message']}).then(j=>console.log('webhook',j.ok,j.description||'')).catch(console.error);
 API('setChatMenuButton',{menu_button:{type:'web_app',text:'Open GATEPAY',web_app:{url}}}).catch(console.error);
 API('setMyCommands',{commands:[{command:'start',description:'Open GATEPAY'}]}).catch(console.error);
 return r};
