package com.upyman.loopbody;

import java.io.File;
import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import javax.net.ssl.SSLException;

/** Result of an update check: validated APK, ordinary message, or trusted manual download. */
final class UpdateResult {
    final String message;
    final File apk;
    final String releasePage;

    UpdateResult(String message, File apk) {
        this(message, apk, null);
    }

    private UpdateResult(String message, File apk, String releasePage) {
        this.message = message;
        this.apk = apk;
        this.releasePage = releasePage;
    }

    static UpdateResult releaseCheckFailed(Exception error) {
        return new UpdateResult(failureMessage(error) + "\n也可以打开 GitHub 发布页，手动下载官方 APK。", null,
            "https://github.com/" + ReleasePolicy.REPO + "/releases");
    }

    static UpdateResult failed(Exception error) {
        return new UpdateResult(failureMessage(error), null);
    }

    static final class ReleaseUnavailableException extends IOException {
        ReleaseUnavailableException(String message) { super(message); }
    }

    static boolean downloadConnectionFailed(IOException error) {
        return error instanceof ReleaseUnavailableException || error instanceof UnknownHostException
            || error instanceof SocketException || error instanceof SocketTimeoutException || error instanceof SSLException;
    }

    private static String failureMessage(Exception error) {
        String detail = error.getMessage();
        return "更新检查失败：" + (detail == null || detail.trim().isEmpty() ? "请检查网络后重试。" : detail);
    }
}
