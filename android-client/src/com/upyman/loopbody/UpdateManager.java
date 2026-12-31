package com.upyman.loopbody;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Network;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.URL;
import java.net.HttpURLConnection;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;

final class UpdateManager {
    private static final long DAY = 24L * 60 * 60 * 1000;
    private static final long RETRY = 60L * 60 * 1000;
    static SharedPreferences prefs(Context context) { return context.getSharedPreferences("android_updates", Context.MODE_PRIVATE); }
    static boolean due(Context context) {
        SharedPreferences p = prefs(context);
        long now = System.currentTimeMillis(), checked = p.getLong("checked",0), attempted = p.getLong("attempted",0);
        return (checked <= 0 || now < checked || now - checked >= DAY) && (attempted <= 0 || now < attempted || now - attempted >= RETRY);
    }
    static synchronized UpdateResult check(Context context, boolean manual, Network network) {
        if (!manual && !due(context)) return new UpdateResult("已检查", null);
        SharedPreferences prefs = prefs(context);
        prefs.edit().putLong("attempted",System.currentTimeMillis()).apply();
        try {
            PackageManager pm = context.getPackageManager();
            PackageInfo current = pm.getPackageInfo(context.getPackageName(), signatureFlags());
            String currentVersion = current.versionName;
            JSONArray releases;
            try {
                releases = new JSONArray(fetchReleases(network));
            } catch (IOException | org.json.JSONException unavailable) {
                return UpdateResult.releaseCheckFailed(unavailable);
            }
            JSONObject selected = null;
            String best = currentVersion;
            for (int i=0;i<releases.length();i++) {
                JSONObject release = releases.getJSONObject(i);
                if (release.optBoolean("draft") || release.optBoolean("prerelease")) continue;
                JSONArray assets = release.optJSONArray("assets");
                if (assets == null) continue;
                for (int j=0;j<assets.length();j++) {
                    JSONObject asset = assets.getJSONObject(j);
                    String name = asset.optString("name"), candidate = ReleasePolicy.version(name);
                    long size = asset.optLong("size",-1);
                    if (candidate == null || ReleasePolicy.compare(candidate,best) <= 0 || size <= 0 || size > ReleasePolicy.MAX_APK
                        || !"uploaded".equals(asset.optString("state"))
                        || !ReleasePolicy.allowedAsset(asset.optString("browser_download_url"),name,release.optString("tag_name"))) continue;
                    selected = asset; best = candidate;
                }
            }
            if (selected == null) {
                prefs.edit().putLong("checked",System.currentTimeMillis()).apply();
                return new UpdateResult("当前版本 " + currentVersion + "，已是最新可用 APK。", null);
            }
            File directory = new File(context.getFilesDir(),"updates");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法创建更新目录");
            File apk = new File(directory, selected.getString("name"));
            File part = new File(directory, selected.getString("name").replace(".apk", ".part.apk"));
            try {
                if (apk.isFile() && verify(pm,current,apk,best,selected)) {
                    prefs.edit().putLong("checked",System.currentTimeMillis()).apply();
                    return new UpdateResult("版本 " + best + " 已下载并通过签名校验，可保存 APK 后安装。",apk);
                }
                if (apk.exists()) apk.delete();
                if (part.exists()) part.delete();
                try {
                    download(selected.getString("browser_download_url"),part,selected.getLong("size"),network);
                } catch (IOException unavailable) {
                    if (UpdateResult.downloadConnectionFailed(unavailable)) return UpdateResult.releaseCheckFailed(unavailable);
                    throw unavailable;
                }
                if (!verify(pm,current,part,best,selected)) throw new IOException("APK 签名、版本或完整性校验未通过；不会提供该安装包。");
                if (!part.renameTo(apk)) throw new IOException("无法保存更新包");
                File[] previous = directory.listFiles();
                if (previous != null) for (File old : previous) if (!old.equals(apk) && ReleasePolicy.version(old.getName()) != null) old.delete();
                prefs.edit().putLong("checked",System.currentTimeMillis()).apply();
                return new UpdateResult("新版本 " + best + " 已下载并验证。选择保存 APK，随后在系统文件管理器中确认安装。", apk);
            } finally { if (part.exists()) part.delete(); }
        } catch (Exception e) {
            return UpdateResult.failed(e);
        }
    }

    private static int signatureFlags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }
    private static Signature[] signatures(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 && info.signingInfo != null
            ? info.signingInfo.getApkContentsSigners() : info.signatures;
    }
    private static long code(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }
    private static boolean verify(PackageManager pm, PackageInfo current, File file, String expectedVersion, JSONObject asset) throws Exception {
        if (file.length() != asset.getLong("size")) return false;
        String digest = asset.optString("digest","");
        if (!digest.isEmpty() && !"null".equals(digest)) {
            if (!digest.matches("sha256:[0-9a-fA-F]{64}")) return false;
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try (InputStream input = new FileInputStream(file)) {
                byte[] buffer = new byte[8192]; int n;
                while ((n=input.read(buffer))!=-1) sha.update(buffer,0,n);
            }
            StringBuilder hash = new StringBuilder();
            for (byte value : sha.digest()) hash.append(String.format(java.util.Locale.ROOT,"%02x",value & 255));
            if (!digest.substring(7).equalsIgnoreCase(hash.toString())) return false;
        }
        PackageInfo info = pm.getPackageArchiveInfo(file.getAbsolutePath(), signatureFlags());
        if (info == null || !current.packageName.equals(info.packageName) || !expectedVersion.equals(info.versionName) || code(info) <= code(current)) return false;
        Signature[] a = signatures(current), b = signatures(info);
        return a != null && b != null && a.length > 0 && a.length == b.length
            && new HashSet<>(Arrays.asList(a)).equals(new HashSet<>(Arrays.asList(b)));
    }
    private static HttpURLConnection connection(String url, Network network) throws IOException {
        URL target = new URL(url);
        HttpURLConnection conn = (HttpURLConnection)(network == null ? target.openConnection() : network.openConnection(target));
        conn.setInstanceFollowRedirects(false);
        conn.setRequestProperty("User-Agent","LoopBody-Android");
        conn.setConnectTimeout(15000); conn.setReadTimeout(25000);
        return conn;
    }
    private static String fetchReleases(Network network) throws IOException {
        HttpURLConnection conn = connection(ReleasePolicy.RELEASES,network);
        conn.setRequestProperty("Accept","application/vnd.github+json");
        try {
            int status = conn.getResponseCode();
            if (status != 200) throw new IOException("GitHub 返回 HTTP " + status);
            try (InputStream input = conn.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int count; long bytes = 0;
                while ((count=input.read(buffer))!=-1) {
                    bytes += count; if (bytes>4L*1024*1024) throw new IOException("发布列表过大");
                    output.write(buffer,0,count);
                }
                return output.toString("UTF-8");
            }
        } finally { conn.disconnect(); }
    }
    private static void download(String url, File file, long expected, Network network) throws IOException {
        for (int hop=0;hop<5;hop++) {
            HttpURLConnection conn = connection(url,network);
            try {
                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = conn.getHeaderField("Location");
                    if (!ReleasePolicy.allowedRedirect(location)) throw new IOException("不受信任的 APK 下载地址");
                    url = location; continue;
                }
                if (status != 200) throw new UpdateResult.ReleaseUnavailableException("APK 下载 HTTP " + status);
                try (InputStream input = conn.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                    byte[] buffer = new byte[8192]; long bytes=0; int n;
                    while ((n=input.read(buffer))!=-1) {
                        if (Thread.currentThread().isInterrupted()) throw new IOException("下载已取消");
                        bytes += n; if (bytes>expected || bytes>ReleasePolicy.MAX_APK) throw new IOException("APK 大小异常");
                        out.write(buffer,0,n);
                    }
                    if (bytes != expected) throw new IOException("APK 下载不完整");
                }
                return;
            } finally { conn.disconnect(); }
        }
        throw new IOException("APK 下载重定向过多");
    }
}
