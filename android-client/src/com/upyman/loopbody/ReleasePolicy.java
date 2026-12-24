package com.upyman.loopbody;

import java.net.URI;
import java.util.regex.Pattern;

/** Strict version and release asset policy; no arbitrary network URLs. */
final class ReleasePolicy {
    static final String REPO = "zhangxinleilyf/xixi-body-standalone";
    static final String RELEASES = "https://api.github.com/repos/" + REPO + "/releases?per_page=30";
    static final long MAX_APK = 128L * 1024 * 1024;
    private static final Pattern APK = Pattern.compile("LoopBody-([0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6})\\.apk");
    static String version(String name) {
        if (name == null) return null;
        java.util.regex.Matcher matcher = APK.matcher(name);
        return matcher.matches() ? matcher.group(1) : null;
    }
    static int compare(String a, String b) {
        String[] left = a.split("\\."), right = b.split("\\.");
        if (left.length != 3 || right.length != 3) throw new IllegalArgumentException("version");
        for (int i=0;i<3;i++) {
            int result = Integer.compare(Integer.parseInt(left[i]), Integer.parseInt(right[i]));
            if (result != 0) return result;
        }
        return 0;
    }
    static boolean allowedAsset(String url, String filename, String tag) {
        if (version(filename) == null || tag == null || !tag.matches("[A-Za-z0-9._-]+")) return false;
        return ("https://github.com/" + REPO + "/releases/download/" + tag + "/" + filename).equals(url);
    }
    static boolean allowedRedirect(String value) {
        try {
            URI uri = URI.create(value);
            String host = uri.getHost();
            return "https".equals(uri.getScheme()) && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443)
                && ("release-assets.githubusercontent.com".equals(host) || "objects.githubusercontent.com".equals(host));
        } catch (RuntimeException e) { return false; }
    }
}
