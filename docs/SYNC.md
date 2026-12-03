# Android 与网页同步内测

Web 与 Android 构建使用同一个 Supabase 项目。没有同步配置时，应用采用本机模式。

## 配置内测环境

1. 在 Supabase 内测项目应用 [数据库迁移](../supabase/migrations/202612030001_journal_sync.sql)。数据库按登录用户隔离日记，照片桶为私有。执行 [数据库回归](../supabase/tests/journal_sync.sql) 校验权限和同步协议。
2. 启用 Supabase 邮箱登录。使用默认邮件服务内测时，请使用 Supabase 项目团队的邮箱，在心晴登录框粘贴原始邮件链接。配置自定义 SMTP 后，可把登录和注册确认模板改为发送 `{{ .Token }}` 验证码，并可向外部测试邮箱发信。
3. 使用 Supabase CLI 部署 `supabase functions deploy journal-account --no-verify-jwt --project-ref <project-ref>`。该函数通过 Auth 服务校验访问令牌并核对近期邮箱验证时间。函数使用平台注入的服务端密钥。
4. 将 `.env.example` 复制为 `.env`，填入项目 URL 和 `sb_publishable_…` 公开密钥。Vercel 预览环境和 GitHub Actions 仓库变量也使用同一对值。管理密钥仅供服务端使用。

## 构建

PC 网页使用 `npm run build`，发布 `dist/`。打开「我的手帐 → 账号与同步」，验证邮箱后选择「打开账号日记并同步」。

Android 在 GitHub Actions 运行 **Android APK**，勾选 `sync_preview`。固定签名配置使用 GitHub Actions Secrets：

- `ANDROID_SYNC_KEYSTORE_BASE64`
- `ANDROID_SYNC_STORE_PASSWORD`
- `ANDROID_SYNC_KEY_ALIAS`
- `ANDROID_SYNC_KEY_PASSWORD`

工作流输出 `xinqing-1.4.0-sync-preview.apk`、签名和 SHA256。同步包的包名为 `com.xiaojunmaoi.xinqing.sync.preview`。

有 JDK 21 和 Android SDK 的开发机也可执行：

```powershell
npm ci
npm run android:sync
.\android\gradlew.bat -p android assembleSyncPreview
```

Gradle 读取 `ANDROID_SYNC_KEYSTORE`、`ANDROID_SYNC_STORE_PASSWORD`、`ANDROID_SYNC_KEY_ALIAS` 和 `ANDROID_SYNC_KEY_PASSWORD`。本机缺少签名配置时使用本机调试签名。

## 验收

- 运行 `npm run check`、`npm test`、`npm run build` 和 `node tests/sync-browser-check.cjs`。浏览器检查使用两个隔离会话和本地模拟后端。可通过 `BROWSER_BIN` 指定 Chromium 或 Edge 可执行文件。
- 安装实际构建的 APK，在手机和 PC 网页登录同一测试账号。手机保存带照片的日记，PC 查看后修改及删除，手机拉取结果。
- 关闭手机网络并保存新日记，恢复网络后检查 PC 是否收到恰好一份。额外验证同篇并发编辑、另一个账号的隔离和云端清空后的旧设备。
- 单篇日记删除会撤回关联照片的读取权限。清空云端或注销会清理对应的照片对象。
