package com.upyman.loopbody;
public final class ReleasePolicyTest {
    public static void main(String[] args) {
        if (ReleasePolicy.compare("1.10.0","1.9.9") <= 0 || ReleasePolicy.compare("1.0.2","1.0.3") >= 0 || ReleasePolicy.compare("1.0.3","1.0.3") != 0) throw new AssertionError();
        if (!"1.0.3".equals(ReleasePolicy.version("LoopBody-1.0.3.apk")) || ReleasePolicy.version("../LoopBody-1.0.3.apk") != null || ReleasePolicy.version("LoopBody-1.0.3-beta.apk") != null) throw new AssertionError();
        String path="https://github.com/" + ReleasePolicy.REPO + "/releases/download/1.0.3/LoopBody-1.0.3.apk";
        if (!ReleasePolicy.allowedAsset(path,"LoopBody-1.0.3.apk","1.0.3") || ReleasePolicy.allowedAsset(path.replace("github.com","github.com.evil.test"),"LoopBody-1.0.3.apk","1.0.3")) throw new AssertionError();
        if (!ReleasePolicy.allowedRedirect("https://release-assets.githubusercontent.com/id?token=x") || ReleasePolicy.allowedRedirect("http://release-assets.githubusercontent.com/id") || ReleasePolicy.allowedRedirect("https://release-assets.githubusercontent.com.evil.test/file") || ReleasePolicy.allowedRedirect("https://evil.test/file")) throw new AssertionError();
        System.out.println("Release allowlist and semantic versions: 12 checks passed");
    }
}
