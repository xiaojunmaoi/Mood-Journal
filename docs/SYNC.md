# Android 与网页同步内测

Web 与 Android 构建使用同一个 Supabase 项目。没有同步配置时，应用采用本机模式。

两端打包同一版 Supabase 官方认证 SDK，继续用现有 Supabase 账号访问云端日记。网页将登录会话保存在当前标签页，Android 使用系统密钥库保护登录会话。已登录的设备离线写入可继续保存在本机，联网后自动同步。

## 配置内测环境

1. 在 Supabase 内测项目应用 [数据库迁移](../supabase/migrations/202612030001_journal_sync.sql)。数据库按登录用户隔离日记，照片桶为私有。执行 [数据库回归](../supabase/tests/journal_sync.sql) 校验权限和同步协议。
2. 启用 Supabase 的邮箱和密码登录，并开启邮箱确认。在 Auth 的 URL Configuration 中，将 Site URL 设置为公开访问的网页地址，供邮箱确认后返回。接入自定义 SMTP 后，在 Auth 的 Email Templates 中设置下方中文验证码模板。使用默认邮件服务内测时，项目团队成员也可以在相应验证框粘贴邮件中的原始链接。
3. 使用 Supabase CLI 部署 `supabase functions deploy journal-account --no-verify-jwt --project-ref <project-ref>`。该函数通过 Auth 服务校验访问令牌并核对近期邮箱验证时间。函数使用平台注入的服务端密钥。
4. 将 `.env.example` 复制为 `.env`，填入项目 URL 和 `sb_publishable_…` 公开密钥。Vercel 的 Preview 和 Production 环境也需要配置这两个变量，保存后重新部署。GitHub Actions 的 Android 同步包使用同名仓库变量。管理密钥仅供服务端使用。

## 中文验证码邮件

找回密码时，先在网页填邮箱和新密码，再在原页面输入验证码。密码重置后，用户需要用新密码登录。

在 **Reset password** 中将主题设为「心晴密码重置验证码」，并保存以下正文。

```html
<h2>重置心晴密码</h2>
<p>请回到心晴的找回密码页面，输入以下验证码。</p>
<p style="font-size: 24px; letter-spacing: 4px;"><strong>{{ .Token }}</strong></p>
<p>验证码仅可使用一次，请勿分享。如果你没有申请重置密码，可以忽略这封邮件。</p>
```

在 **Confirm sign up** 中将主题设为「心晴注册验证码」，并保存以下正文。

```html
<h2>验证心晴注册邮箱</h2>
<p>请回到心晴的注册页面，输入以下验证码以完成注册。</p>
<p style="font-size: 24px; letter-spacing: 4px;"><strong>{{ .Token }}</strong></p>
<p>验证码仅可使用一次，请勿分享。如果你没有注册心晴，可以忽略这封邮件。</p>
```

在 **Magic link or OTP** 中将主题设为「心晴账号验证验证码」。该邮件用于清空云端日记、注销账号等需要验证邮箱的操作。

```html
<h2>验证心晴账号</h2>
<p>请回到心晴，在邮箱验证码输入框内填写以下验证码。</p>
<p style="font-size: 24px; letter-spacing: 4px;"><strong>{{ .Token }}</strong></p>
<p>验证码仅可使用一次，请勿分享。如果你没有发起账号验证，可以忽略这封邮件。</p>
```

## 构建

PC 网页使用 `npm run build`，发布 `dist/`。配置同步后，未登录时会先看到独立的登录页。用邮箱和密码登录后，账号日记和照片自动同步，另一端下次打开时会自动拉取。

Android 在 GitHub Actions 运行 **Android APK**，勾选 `sync_preview`。固定签名配置使用 GitHub Actions Secrets：

- `ANDROID_SYNC_KEYSTORE_BASE64`
- `ANDROID_SYNC_STORE_PASSWORD`
- `ANDROID_SYNC_KEY_ALIAS`
- `ANDROID_SYNC_KEY_PASSWORD`

工作流输出 `xinqing-1.4.5-sync-preview.apk`、签名和 SHA256。同步包的包名为 `com.xiaojunmaoi.xinqing.sync.preview`。

签名密钥保留在发布机时，同时勾选 `sync_preview` 和 `local_signing`。工作流输出待签名的 APK。用原有同步版签名密钥在发布机签名并通过 `apksigner verify` 后，再分发安装包。

有 JDK 21 和 Android SDK 的开发机也可执行：

```powershell
npm ci
npm run android:sync
.\android\gradlew.bat -p android assembleSyncPreview
```

Gradle 读取 `ANDROID_SYNC_KEYSTORE`、`ANDROID_SYNC_STORE_PASSWORD`、`ANDROID_SYNC_KEY_ALIAS` 和 `ANDROID_SYNC_KEY_PASSWORD`。本机缺少签名配置时使用本机调试签名。

## 验收

- 运行 `npm run check`、`npm test`、`npm run build` 和 `node tests/sync-browser-check.cjs`。浏览器检查使用两个隔离会话和本地模拟后端，覆盖安卓离线给已同步的照片日记添加定位、恢复网络后在网页查看地点和足迹。可通过 `BROWSER_BIN` 指定 Chromium 或 Edge 可执行文件。
- 安装实际构建的 APK，在手机和 PC 网页登录同一测试账号。手机保存带照片的日记，PC 自动收到后修改及删除，手机自动收到结果。
- 关闭手机网络并保存新日记，恢复网络后检查 PC 是否收到恰好一份。额外验证同篇并发编辑、另一个账号的隔离和云端清空后的旧设备。
- 单篇日记删除会撤回关联照片的读取权限。清空云端或注销会清理对应的照片对象。
