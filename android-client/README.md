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

## 1.0.3 Android AI 记录与更新

- Android WebView 接管图片文件选择；相册通过系统文档选择器，拍照通过系统相机与应用私有、单文件 URI 授权。拒绝非图片文件选择、非受信页面和相册未授权 URI。未开放全相册/存储权限。
- "更多功能" 的 Android 客户端动态添加 "检查更新"，不依赖 NAS 网页另行部署。同源导航拦截启动原生更新，不通过通用 JS 桥。
- GitHub Releases（zhangxinleilyf/xixi-body-standalone）筛选正式版本的 LoopBody-x.y.z.apk，语义版本比较；仅同仓库 HTTPS 资产，大小与可用 SHA-256 校验、包名、versionName、versionCode、安装版本证书一致性检查。通过后下载至应用私有目录，并由用户选择保存 APK 至系统文件夹，不自动安装。
- JobScheduler 注册联网后约每 24 小时后台检查、重启后保留，前台打开时也补检；受 Android 省电与强制停止限制，不能保证严格到点。无需 GitHub Token（公开仓库）。
- 构建使用 JDK 17、Android SDK API 35、Build Tools 35。默认执行 ./build-apk.sh --release，必须提供原发布者的 .signing/loopbody.p12 和 .signing/password.txt，且证书匹配旧版；不会自动生成另一套正式密钥。./build-apk.sh --unsigned 生成待原签名者签名的包；--test-signing 生成独立测试签名包，仅针对未安装旧版的测试设备，不能覆盖官方 1.0.2，也不能接受官方签名的后续更新。不要为测试而卸载已有正式应用。
- 本地编译通过、URL 22 项检查与发版版本及 URL 12 项检查通过、测试 APK v2/v3 签名与 ZIP 对齐通过。未连接 Android 真机或模拟器，系统相册/相机、跨进程任务和真实新版本下载仍需真机验收。

## 1.0.6 移除语音输入

- 应用内不再提供语音输入，不申请录音权限、不调用系统识别服务；旧网页的已废弃入口在 Android 中暂时隐藏。
- 保持拍照、相册、扫码及检查更新。网页也需升级，才能在所有客户端去掉语音入口，并支持历史照片查看。
- 1.0.6-TEST 与先前测试版签名一致；正式覆盖安装仍需要原发布签名。

## 1.2.3 GitHub 更新检查失败时的手动下载入口

- 正式更新列表无法获取或 APK 下载连接失败时，手动检查更新弹窗提供「前往 GitHub 下载」按钮，仅打开本仓库官方 Releases 页面，提示用户使用浏览器下载。
- 保留后台检查静默行为、已有 APK 下载及签名校验、版本比较和完整性保护；签名错误、非法重定向或包不完整不会被作为普通连接失败处理。
- 新版 Android 客户端必须由原发布者使用相同证书签名后方可覆盖安装；仅部署 NAS 或更新 Windows 客户端不会使原有 APK 获得新功能。
