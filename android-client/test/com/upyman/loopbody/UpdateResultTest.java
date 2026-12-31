package com.upyman.loopbody;

import java.io.File;
import java.io.IOException;

public final class UpdateResultTest {
    private static void check(boolean value, String detail) {
        if (!value) throw new AssertionError(detail);
    }
    public static void main(String[] args) {
        UpdateResult failed = UpdateResult.releaseCheckFailed(new IOException("GitHub 返回 HTTP 503"));
        check("https://github.com/zhangxinleilyf/xixi-body-standalone/releases".equals(failed.releasePage), "GitHub 检查失败须提供固定官方发布页");
        check(failed.apk == null && failed.message.contains("HTTP 503"), "检查失败保留原因，不提供未经验证的APK");
        UpdateResult noMessage = UpdateResult.releaseCheckFailed(new IOException());
        check(noMessage.message.contains("请检查网络后重试") && noMessage.releasePage != null, "无错误详情时仍可手动下载");
        UpdateResult signatureFailure = UpdateResult.failed(new IOException("APK 签名、版本或完整性校验未通过"));
        check(signatureFailure.releasePage == null && signatureFailure.apk == null, "签名失败不能被伪装成普通网络失败");
        File verifiedApk = new File("LoopBody-1.2.3.apk");
        UpdateResult success = new UpdateResult("已经验证", verifiedApk);
        check(success.apk == verifiedApk && success.releasePage == null, "已验证APK仍走原保存流程");
        UpdateResult latest = new UpdateResult("当前版本已是最新", null);
        check(latest.apk == null && latest.releasePage == null, "正常无更新时不显示失败下载入口");
        check(UpdateResult.downloadConnectionFailed(new java.net.UnknownHostException("api.github.com")), "APK 下载时 DNS 失败同样可手动下载");
        check(UpdateResult.downloadConnectionFailed(new java.net.SocketTimeoutException("timeout")), "APK 下载超时同样可手动下载");
        check(UpdateResult.downloadConnectionFailed(new java.net.SocketException("Connection reset")), "APK 下载连接中断同样可手动下载");
        check(UpdateResult.downloadConnectionFailed(new UpdateResult.ReleaseUnavailableException("APK 下载 HTTP 503")), "GitHub APK HTTP 失败同样可手动下载");
        check(!UpdateResult.downloadConnectionFailed(new IOException("不受信任的 APK 下载地址")), "非法重定向不能变成网络降级入口");
        check(!UpdateResult.downloadConnectionFailed(new IOException("APK 下载不完整")), "完整性失败不显示下载降级入口");
        System.out.println("Update result actions: 12 checks passed");
    }
}
