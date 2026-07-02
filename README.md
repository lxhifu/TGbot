# 🤖 Telegram 多租户私聊代理机器人 (基于 Cloudflare Workers)

这是一个高性能、抗审查的 Telegram 私聊代理机器人。基于 Cloudflare Workers 无服务器架构，支持**单个 Worker 管理无限多个机器人（多租户隔离）**，并内置 Cloudflare Turnstile 人机验证功能，彻底告别垃圾广告。

## ✨ 核心特性

* **🎭 多租户架构**：部署一次代码，可以接入无数个 TG 机器人，每个机器人的数据和对话完全隔离。
* **🛡️ 智能人机验证**：新访客必须通过 Telegram Web App 完成 Turnstile 无感验证，有效防御批量扫号和发卡机器人。
* **🔒 专注模式**：管理员使用 `/chat` 指令可锁定对话对象，连续回复无需每次手动“引用”。
* **🔄 双向消息同步**：支持图片、视频无痕转发；管理员使用 `/del` 指令可实现访客端与管理员端的双向撤回。
* **⚡ 极致抗封锁**：支持绑定自定义域名，完美解决部分地区无法直连 `.workers.dev` 导致的 Web App 验证码卡死问题。

---

## 🛠️ 部署指南 (Step-by-Step)

### 第一阶段：准备工作

1. 注册一个 [Cloudflare](https://dash.cloudflare.com/) 账号。
2. 拥有一个**自定义域名**（托管在 Cloudflare），这对解决手机端 Webview 网络拦截至关重要。
3. 在 Telegram 找 [@BotFather](https://t.me/BotFather) 申请一个 Bot Token。
4. 在 Telegram 找 [@userinfobot](https://t.me/userinfobot) 获取你自己的管理员 UID。

### 第二阶段：配置 Cloudflare Worker

1. **新建 Worker**：进入 Cloudflare 面板 -> `Workers & Pages` -> `创建` -> `创建 Worker`，随便起个名字并部署。
2. **粘贴代码**：点击右上角 `编辑代码`，将本项目 `worker.js` 中的完整代码粘贴进去，点击 `部署`。
3. **绑定 KV 空间**：
   * 在左侧菜单找到 `存储和数据库` -> `KV`，创建一个命名空间（比如叫 `tg-bot-db`）。
   * 回到你的 Worker -> `设置 (Settings)` -> `变量和机密` -> 找到 `KV 命名空间绑定`。
   * **变量名称** 必须填写为 `nfd` (全小写，不可更改)，并在右侧下拉框选中你刚创建的 KV 空间。
4. **绑定自定义域名 (极其重要)**：
   * Worker -> `设置` -> `触发器` -> `自定义域`。
   * 绑定一个你自己的域名，例如 `tgbot.yourdomain.com`。
   > ⚠️ **注意**：如果不绑定自定义域名，部分国家/地区的 Telegram 手机端会因为 DNS 污染无法加载人机验证弹窗。

### 第三阶段：配置 Turnstile 人机验证

1. 在 Cloudflare 面板左侧菜单找到 **Turnstile**。
2. `添加站点`，随便填个名称。**域** 列表里填入你刚刚绑定的自定义域名（例如 `yourdomain.com` 或 `tgbot.yourdomain.com`）。
3. 复制生成的 **Site Key (站点密钥)** 和 **Secret Key (机密)**。
4. 回到 Worker -> `设置` -> `变量和机密`，添加两个变量：
   * `CF_TURNSTILE_SITE_KEY` = 你的 Site Key
   * `CF_TURNSTILE_SECRET_KEY` = 你的 Secret Key
5. 保存并重新部署 Worker。

---

## 🚀 激活与注册机器人

所有配置完成后，你的 Worker 已经准备好接客了！
要接入你的第一个机器人，**只需在浏览器中访问一次特定的 URL**（无需修改代码）。

请将下方链接中的参数替换为你真实的数据：

```text
https://<你的自定义域名>/register?bot_id=<自定义英文代号>&token=<TG_Token>&admin_id=<管理员UID>
