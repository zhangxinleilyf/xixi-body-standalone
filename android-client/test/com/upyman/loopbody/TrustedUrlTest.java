package com.upyman.loopbody;

public final class TrustedUrlTest {
    public static void main(String[] args) {
        String[] allowed = {
            "https://nas.upyman.com:9573/loop-body/", "https://nas.upyman.com:9573/loop-body",
            "https://nas.upyman.com:9573/loop-body/#home/2026-12-20",
            "https://nas.upyman.com:9573/loop-body/api/plugins/xixi-body/ui/img/food/%E7%B1%B3%E9%A5%AD.jpg"
        };
        String[] rejected = {
            "http://nas.upyman.com:9573/loop-body/", "https://nas.upyman.com.evil.test:9573/loop-body/",
            "https://nas.upyman.com:9573/git/", "https://nas.upyman.com:9573/loop-body-other/",
            "https://nas.upyman.com:9573/loop-body/../git/", "https://nas.upyman.com:9573/loop-body/%2e%2e/git/",
            "https://nas.upyman.com:9573/loop-body/%2f../git/", "https://nas.upyman.com:443/loop-body/",
            "https://user@nas.upyman.com:9573/loop-body/", "file:///data/secret", "javascript:alert(1)"
        };
        for (String value : allowed) if (!TrustedUrl.isAppUrl(value)) throw new AssertionError("Rejected " + value);
        for (String value : rejected) if (TrustedUrl.isAppUrl(value)) throw new AssertionError("Allowed " + value);
        if (!TrustedUrl.isExternalHttps("https://pubmed.ncbi.nlm.nih.gov/2305711/")) throw new AssertionError();
        if (TrustedUrl.isExternalHttps("https://nas.upyman.com:9573/git/")) throw new AssertionError();
        if (!TrustedUrl.isAppOrigin("https://nas.upyman.com:9573")) throw new AssertionError();
        if (!TrustedUrl.isAppOrigin("https://nas.upyman.com:9573/")) throw new AssertionError();
        if (TrustedUrl.isAppOrigin("https://nas.upyman.com:9573/loop-body/")) throw new AssertionError();
        if (TrustedUrl.isAppOrigin("https://nas.upyman.com.evil.test:9573")) throw new AssertionError();
        if (TrustedUrl.isAppOrigin("http://nas.upyman.com:9573")) throw new AssertionError();
        System.out.println("URL allowlist: " + (allowed.length + rejected.length + 7) + " checks passed");
    }
}
