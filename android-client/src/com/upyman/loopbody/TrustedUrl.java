package com.upyman.loopbody;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

final class TrustedUrl {
    static final String HOME = "https://nas.upyman.com:9573/loop-body/";
    private static final String HOST = "nas.upyman.com";

    static boolean isAppUrl(String value) {
        URI uri = parseHttps(value);
        if (uri == null || !HOST.equalsIgnoreCase(uri.getHost()) || uri.getPort() != 9573) return false;
        String path = uri.getPath();
        String raw = uri.getRawPath().toLowerCase(Locale.ROOT);
        if (raw.contains("%2f") || raw.contains("%5c") || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) return false;
        for (String segment : path.split("/")) {
            if (segment.equals(".") || segment.equals("..")) return false;
        }
        return path.equals("/loop-body") || path.startsWith("/loop-body/");
    }

    static boolean isAppOrigin(String value) {
        URI uri = parseHttps(value);
        return uri != null && HOST.equalsIgnoreCase(uri.getHost()) && uri.getPort() == 9573
            && (uri.getPath().isEmpty() || uri.getPath().equals("/")) && uri.getQuery() == null && uri.getFragment() == null;
    }

    static boolean isExternalHttps(String value) {
        URI uri = parseHttps(value);
        return uri != null && !HOST.equalsIgnoreCase(uri.getHost());
    }

    private static URI parseHttps(String value) {
        try {
            if (value == null) return null;
            URI uri = new URI(value);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getRawUserInfo() == null ? uri : null;
        } catch (URISyntaxException e) {
            return null;
        }
    }
}
