# Loop Body Android 客户端

安装包 `dist/LoopBody-1.0.2.apk` 可安装在 Android 8.0（API 26）及以上设备。Android 客户端连接 `https://nas.upyman.com:9573/loop-body/`，功能、数据、登录和 TOTP 均使用 NAS 上的当前网页服务，需要联网。

客户端使用 Android WebView，限制应用内部页面为指定 HTTPS 主机、端口和路径，禁止明文连接、混合内容、本地文件访问、原生 JavaScript 桥和第三方 Cookie。证书验证失败会取消连接。Android 申请 INTERNET，并在使用扫码功能时请求 CAMERA；仅指定 HTTPS 源的摄像头请求可获授权，不开放麦克风或任意来源权限。不内置账户密码或 TOTP 密钥。

## 构建

准备 JDK 17、Android SDK 平台 API 35、Android Build Tools 35.0.0，执行以下命令。

```sh
export JAVA_HOME=$(/usr/libexec/java_home -v 17)
export ANDROID_SDK_ROOT=/absolute/path/to/android-sdk
./build-apk.sh
```

也可设置 `ANDROID_BUILD_TOOLS_DIR` 和 `ANDROID_PLATFORM_JAR` 指向独立 SDK 解压位置。脚本执行 URL 安全策略单元测试、编译、对齐、签名以及签名校验。

首次构建会生成本应用独立签名密钥。`.signing/` 下的私钥及密码文件仅本机可读，并已通过 Git 忽略。应妥善备份，用于后续覆盖安装同一应用。签名文件不包含在 APK 交付中。

## 已验证

- 17 项 URL 允许与拒绝测试全部通过。
- APK 签名方案 v2、v3 和 ZIP 对齐验证通过。
- 包名 `com.upyman.loopbody`、版本 `1.0.2`、最低 API 26、目标 API 35。
- 已读取 APK 的实际权限清单，为 INTERNET 和 CAMERA。
- 未连接 Android 真机或模拟器，因此尚未执行系统级安装和真机交互测试。

## 1.0.1 会话保存修复

返回桌面或结束应用进程时，会主动将 WebView Cookie 写入持久存储。公网服务使用 30 天有效的 Secure、HttpOnly 持久会话 Cookie。剩余不超过 10 天时，前台打开或业务访问将期限从本次使用重新计算 30 天；后台状态轮询只同步剩余有效期。主动退出、改密、停用或到期后仍须重新登录。1.0.1 使用原签名，支持直接覆盖 1.0.0；已通过签名和服务器跨客户端重连测试，实际 Android 真机杀进程操作尚未验证。

## 1.0.2 MCP 扫码兼容

同一受信 HTTPS 源可申请摄像头，由 Android 系统请求用户授权。非受信源、音频和其他受保护资源均拒绝。页面进入后台时停止扫码视频流。沿用原签名支持覆盖安装 1.0.1，URL 安全规则 22 项检查及 APK 签名通过；未连接真机，摄像头运行体验仍需实际设备验证。
