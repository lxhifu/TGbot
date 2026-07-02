/**
 * Telegram 多租户私聊代理机器人 v3.0 (Cloudflare Workers 版)
 * 路由规则：
 * - 注册机器人: /register?bot_id=xxx&token=xxx&admin_id=xxx&secret=xxx
 * - Webhook 接收: /webhook/:bot_id
 * - 人机验证页面: /verify/:bot_id?uid=xxx
 * - 验证回调: /verify-callback/:bot_id
 */

const SESSION_TTL = 600; 
const VERIFICATION_TTL = 2592000; 

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const pathParts = url.pathname.split('/').filter(Boolean);

      // 1. 机器人注册路由（独立于具体机器人实例）
      if (url.pathname === '/register') {
        return handleRegister(url, env);
      }

      // 2. 动态路由解析: [功能类型, 机器人ID]
      if (pathParts.length < 2) {
        return new Response('欢迎使用多租户 TG 代理系统。接口运行正常，请通过 /register 注册机器人。', { status: 200 });
      }

      const [action, botId] = pathParts;

      // 根据 botId 从 KV 获取该机器人的专属配置
      const configStr = await env.nfd.get(`config:${botId}`);
      if (!configStr) {
        return new Response('Bot Not Configured', { status: 404 });
      }
      const botEnv = JSON.parse(configStr); 

      // 3. 分发动态路由
      switch (action) {
        case 'webhook':
          return handleWebhook(request, botId, botEnv, env);
        case 'verify':
          return handleVerifyPage(url, botId, env);
        case 'verify-callback':
          return handleVerifyCallback(request, botId, botEnv, env);
        default:
          return new Response('Action Not Found', { status: 404 });
      }
    } catch (e) {
      return new Response(e.message, { status: 500 });
    }
  }
};

// --- 工具函数 ---
function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function requestTelegram(botEnv, method, body) {
  return fetch(`https://api.telegram.org/bot${botEnv.token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(r => r.json());
}

async function sendMessage(botEnv, msg) {
  return requestTelegram(botEnv, 'sendMessage', msg);
}

// --- 动态逻辑处理 ---
async function handleRegister(url, env) {
  const botId = url.searchParams.get('bot_id');
  const token = url.searchParams.get('token');
  const adminId = url.searchParams.get('admin_id');
  const secret = url.searchParams.get('secret') || Math.random().toString(36).substring(2);

  // 基础校验（防止包含特殊字符导致 Webhook 注册失败）
  if (!botId || !/^[a-zA-Z0-9_]+$/.test(botId)) {
    return new Response('Invalid bot_id. Only letters, numbers, and underscores are allowed.', { status: 400 });
  }
  if (!token || !adminId) {
    return new Response('Missing parameters. Required: bot_id, token, admin_id', { status: 400 });
  }

  const config = { token, admin_id: adminId, secret };
  await env.nfd.put(`config:${botId}`, JSON.stringify(config));

  const webhookUrl = `${url.origin}/webhook/${botId}`;
  const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: webhookUrl, secret_token: secret })
  }).then(res => res.json());

  return new Response(JSON.stringify({ success: true, message: `Bot ${botId} registered`, telegram_response: r }), {
    headers: { 'content-type': 'application/json' }
  });
}

async function handleWebhook(request, botId, botEnv, env) {
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== botEnv.secret) {
    return new Response('Unauthorized', { status: 403 });
  }
  const update = await request.json().catch(() => ({}));
  if (update.message) {
    await onMessage(update.message, botId, botEnv, new URL(request.url).origin, env);
  } else if (update.edited_message) {
    await onEditMessage(update.edited_message, botId, botEnv, env);
  }
  return new Response('Ok');
}

async function onMessage(message, botId, botEnv, origin, env) {
  const chatId = message.chat.id.toString();
  const adminId = botEnv.admin_id;

  if (chatId === adminId) {
    return handleAdminMessage(message, botId, botEnv, env);
  } else {
    const isBlocked = await env.nfd.get(`${botId}:blocked-${chatId}`);
    if (isBlocked) return sendMessage(botEnv, { chat_id: chatId, text: '🚫 您已被管理员拉黑。' });

    const isVerified = await env.nfd.get(`${botId}:verified-${chatId}`);
    if (isVerified) {
      return handleGuestMessage(message, botId, botEnv, env);
    } else {
      return handleVerification(message, chatId, botId, origin, botEnv);
    }
  }
}

async function handleAdminMessage(message, botId, botEnv, env) {
  const text = (message.text || '').trim();
  const reply = message.reply_to_message;

  const getTargetId = async () => {
    if (reply) {
      const guestId = await env.nfd.get(`${botId}:msg-map-${reply.message_id}`);
      if (guestId) return guestId;
    }
    return null;
  };

  if (text === '/del' && reply) {
    const sentInfo = await env.nfd.get(`${botId}:sent-map-${reply.message_id}`);
    if (sentInfo) {
      const [targetChatId, targetMsgId] = sentInfo.split(':');
      const delRes = await requestTelegram(botEnv, 'deleteMessage', { chat_id: targetChatId, message_id: targetMsgId });
      if (delRes.ok) {
        await requestTelegram(botEnv, 'deleteMessage', { chat_id: message.chat.id, message_id: message.message_id });
        await requestTelegram(botEnv, 'deleteMessage', { chat_id: message.chat.id, message_id: reply.message_id });
        return;
      }
    }
  }

  if (text === '/chat' && reply) {
    const targetId = await getTargetId();
    if (targetId) {
      await env.nfd.put(`${botId}:admin_focus`, targetId);
      return sendMessage(botEnv, { chat_id: message.chat.id, text: `🔒 专注模式：已锁定 ${targetId}` });
    }
  }
  if (text === '/exit') {
    await env.nfd.delete(`${botId}:admin_focus`);
    return sendMessage(botEnv, { chat_id: message.chat.id, text: '🔓 已退出专注模式' });
  }

  let targetChatId = reply ? await env.nfd.get(`${botId}:msg-map-${reply.message_id}`) : await env.nfd.get(`${botId}:admin_focus`);
  if (targetChatId) {
    const res = await requestTelegram(botEnv, 'copyMessage', {
      chat_id: targetChatId,
      from_chat_id: message.chat.id,
      message_id: message.message_id
    });
    if (res.ok) {
      await env.nfd.put(`${botId}:sent-map-${message.message_id}`, targetChatId + ':' + res.result.message_id, { expirationTtl: 86400 });
    }
    return res;
  }
}

async function handleGuestMessage(message, botId, botEnv, env) {
  const userId = message.chat.id.toString();
  const fullName = escapeHTML(`${message.from.first_name || ''} ${message.from.last_name || ''}`.trim() || '未知用户');
  
  const sessionKey = `${botId}:active-session-${userId}`;
  if (!(await env.nfd.get(sessionKey))) {
    await sendMessage(botEnv, { 
      chat_id: botEnv.admin_id, 
      text: `👤 <b>${fullName}</b>\n🆔 <code>${userId}</code>`, 
      parse_mode: 'HTML' 
    });
    await env.nfd.put(sessionKey, 'true', { expirationTtl: SESSION_TTL });
  }

  let res;
  if (message.text) {
    res = await sendMessage(botEnv, {
      chat_id: botEnv.admin_id,
      text: `👤 <b>${fullName}:</b>\n${escapeHTML(message.text)}`,
      parse_mode: 'HTML'
    });
  } else {
    res = await requestTelegram(botEnv, 'copyMessage', {
      chat_id: botEnv.admin_id,
      from_chat_id: message.chat.id,
      message_id: message.message_id,
      caption: `👤 <b>${fullName}</b>\n${escapeHTML(message.caption)}`,
      parse_mode: 'HTML'
    });
  }
  if (res?.ok) {
    await env.nfd.put(`${botId}:msg-map-${res.result.message_id}`, userId, { expirationTtl: 172800 });
  }
}

async function onEditMessage(message, botId, botEnv, env) {
  if (message.chat.id.toString() === botEnv.admin_id) {
    const sentInfo = await env.nfd.get(`${botId}:sent-map-${message.message_id}`);
    if (sentInfo) {
      const [targetChatId, targetMsgId] = sentInfo.split(':');
      if (message.text) await requestTelegram(botEnv, 'editMessageText', { chat_id: targetChatId, message_id: targetMsgId, text: message.text });
      else if (message.caption) await requestTelegram(botEnv, 'editMessageCaption', { chat_id: targetChatId, message_id: targetMsgId, caption: message.caption });
    }
  }
}

// --- 动态验证逻辑 ---
async function handleVerification(message, chatId, botId, origin, botEnv) {
  const verifyUrl = `${origin}/verify/${botId}?uid=${chatId}`;
  return sendMessage(botEnv, {
    chat_id: chatId,
    text: '🛡 <b>请进行人机验证</b>\n完成验证后即可发送消息。',
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '🤖 点击验证', web_app: { url: verifyUrl } }]] }
  });
}

function handleVerifyPage(url, botId, env) {
  const uid = url.searchParams.get('uid');
  const siteKey = env.CF_TURNSTILE_SITE_KEY;
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>安全验证</title><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script><script src="https://telegram.org/js/telegram-web-app.js"></script></head><body style="display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f0f2f5;"><div style="text-align:center;background:white;padding:20px;border-radius:10px;box-shadow:0 2px 5px rgba(0,0,0,0.1);"><h3>🤖 请完成安全验证</h3><div class="cf-turnstile" data-sitekey="${siteKey}" data-callback="onVerify"></div></div><script>const tg=window.Telegram.WebApp;tg.ready();function onVerify(token){fetch('/verify-callback/${botId}',{method:'POST',body:JSON.stringify({token,uid:"${uid}"})}).then(r=>{if(r.ok)tg.close();});}</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html;charset=UTF-8' } });
}

async function handleVerifyCallback(request, botId, botEnv, env) {
  const { token, uid } = await request.json().catch(() => ({}));
  const formData = new FormData();
  formData.append('secret', env.CF_TURNSTILE_SECRET_KEY);
  formData.append('response', token);
  formData.append('remoteip', request.headers.get('CF-Connecting-IP'));
  const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: formData }).then(r => r.json());
  if (verifyRes.success) {
    await env.nfd.put(`${botId}:verified-${uid}`, 'true', { expirationTtl: VERIFICATION_TTL });
    await sendMessage(botEnv, { chat_id: uid, text: '✅ 验证通过！现在您可以发送消息了。' });
    return new Response(JSON.stringify({ success: true }), { headers: { 'content-type': 'application/json' } });
  }
  return new Response('Fail', { status: 400 });
}