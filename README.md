# 心晴 · 情绪日记与自我关怀

用一个表情记下心情，用照片和文字写日记。心晴支持电脑和手机浏览器，也提供 Android 同步内测包。

[打开网页版](https://moodjournal-pi.vercel.app/#account) · [安装包与版本说明](docs/RELEASES.md)

![快记拼贴首页的电脑版和手机版](docs/images/current/xinqing-collage-home.jpg)

首页采用「快记拼贴」，将心情记录、图文日记、情绪趋势和自然声放在同一个看板里。登录页采用可暂停的动态湖景，手机端将表单放在风景下方。[查看双端登录页](docs/images/current/xinqing-panorama-login.jpg)

## 核心功能

- **快速记录**　选好心情后，在弹窗里补充影响因素和一句话，或仅保存心情。
- **图文手帐**　每篇最多 9 张照片，支持草稿恢复、影集浏览和备份。
- **情绪回顾**　查看近 7 天、近 30 天或自定义日期范围内的心情趋势和常见影响因素。
- **自我关怀**　用自然声、呼吸练习或散步建议休息片刻，也可以在「骏马特调」收录喜欢的饮品配方。

使用同一账号登录网页或 Android 同步内测包，已保存的账号日记和照片会自动同步。访客日记、草稿、关怀记录和酒单保存在本机。

## 本地开发

需要 Node.js 22+。

```bash
npm ci
npm run dev
```

浏览器打开 `http://127.0.0.1:4173`。项目使用原生 HTML、CSS 和 JavaScript，Capacitor 用于移动端打包。`npm test` 运行单元测试，`npm run build` 生成 `dist/`。

[同步配置](docs/SYNC.md) · [Android](docs/ANDROID.md) · [iOS](docs/IOS.md) · [素材与许可](assets/CREDITS.md)
