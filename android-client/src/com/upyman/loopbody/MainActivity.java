package com.upyman.loopbody;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.provider.MediaStore;
import android.speech.RecognizerIntent;
import org.json.JSONObject;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.content.ContentResolver;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.FileInputStream;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final int MEDIA_REQUEST = 20;
    private static final int SPEECH_ACTIVITY = 25, SPEECH_PERMISSION = 26;
    private PermissionRequest pendingMedia;
    private static final int PICK_IMAGE = 21, CAPTURE_IMAGE = 22, CAMERA_FILE_PERMISSION = 23, SAVE_APK = 24;
    private ValueCallback<Uri[]> pendingFile;
    private Uri cameraOutput;
    private final ExecutorService updateWorker = Executors.newSingleThreadExecutor();
    private File pendingExport;
    private boolean checkingUpdate, manualUpdateRequested;
    private static final String UPDATE_URL = TrustedUrl.HOME + "__android_check_update";
    private static final String DICTATION_URL = TrustedUrl.HOME + "__android_dictation";
    private boolean speechPending;
    // Inject the Android-specific entry into the currently deployed mobile menu. No JavaScript bridge.
    private static final String UPDATE_MENU_JS =
        "(function(){if(window.__loopAndroidMenu)return;window.__loopAndroidMenu=true;" +
        "function add(){var m=document.querySelector('.more-menu');if(!m||m.querySelector('[data-loop-update]'))return;" +
        "var a=document.createElement('a');a.setAttribute('data-loop-update','');a.href='" + UPDATE_URL + "';" +
        "a.textContent='检查更新';a.style.gap='10px';a.style.padding='10px 12px';m.appendChild(a);}" +
        "new MutationObserver(add).observe(document.documentElement,{subtree:true,childList:true});add();})()";
    private static final int BACKGROUND = Color.rgb(23, 24, 25);
    private WebView webView;
    private View errorView;
    private TextView errorText;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
                return insets;
            });
        }
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        errorView = createErrorPanel();
        root.addView(errorView, new FrameLayout.LayoutParams(-1, -1));
        errorView.setVisibility(View.GONE);
        setContentView(root);
        configureWebView();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
        webView.loadUrl(TrustedUrl.HOME);
        UpdateJob.schedule(this);
        checkUpdates(false);
    }

    private void configureWebView() {
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSafeBrowsingEnabled(true);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!TrustedUrl.isAppUrl(view.getUrl()) || pendingFile != null || isFinishing()
                        || params.getMode() != FileChooserParams.MODE_OPEN || !imageOnly(params.getAcceptTypes())) {
                    callback.onReceiveValue(null);
                    return true;
                }
                pendingFile = callback;
                if (params.isCaptureEnabled()) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) launchCamera();
                    else requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_FILE_PERMISSION);
                } else launchAlbum(params.getAcceptTypes());
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> requestMedia(request));
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMedia == request) pendingMedia = null;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (DICTATION_URL.equals(url)) {
                    if (request.isForMainFrame() && request.hasGesture() && TrustedUrl.isAppUrl(view.getUrl())) startSpeech();
                    return true;
                }
                if (UPDATE_URL.equals(url)) {
                    if (request.isForMainFrame() && request.hasGesture() && TrustedUrl.isAppUrl(view.getUrl())) checkUpdates(true);
                    return true;
                }
                if (TrustedUrl.isAppUrl(url)) return false;
                if (request.isForMainFrame() && request.hasGesture() && TrustedUrl.isExternalHttps(url)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                    } catch (ActivityNotFoundException unavailable) {
                        Toast.makeText(MainActivity.this, "没有可用的浏览器", Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (TrustedUrl.isAppUrl(url) || (!request.isForMainFrame() && url.startsWith("data:image/"))) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (TrustedUrl.isAppUrl(url)) view.evaluateJavascript("window.loopBodyAndroidSpeech=true;" + UPDATE_MENU_JS, null);
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (pendingFile != null) finishFile(null);
                if (!TrustedUrl.isAppUrl(url)) {
                    view.stopLoading();
                    showError("已阻止不受信任的页面。");
                }
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                showError("无法验证服务器证书，请检查连接或联系管理员。");
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError("暂时无法连接 Loop Body，请检查网络后重试。");
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) showError("服务器暂不可用，请稍后重试。");
            }
        });
    }

    private View createErrorPanel() {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        panel.setPadding(padding, padding, padding, padding);
        panel.setBackgroundColor(BACKGROUND);
        TextView title = new TextView(this);
        title.setText("Loop Body");
        title.setTextSize(25);
        title.setTypeface(null, Typeface.BOLD);
        panel.addView(title, new LinearLayout.LayoutParams(-2, -2));
        errorText = new TextView(this);
        errorText.setTextColor(Color.LTGRAY);
        errorText.setGravity(Gravity.CENTER);
        panel.addView(errorText, new LinearLayout.LayoutParams(-1, -2));
        Button retry = new Button(this);
        retry.setText("重新连接");
        retry.setOnClickListener(view -> {
            errorView.setVisibility(View.GONE);
            webView.loadUrl(TrustedUrl.HOME);
        });
        panel.addView(retry, new LinearLayout.LayoutParams(-2, -2));
        return panel;
    }

    private void showError(String message) {
        errorText.setText(message);
        errorView.setVisibility(View.VISIBLE);
    }

    private void handleBack() {
        if (errorView.getVisibility() == View.VISIBLE) finish();
        else if (webView.canGoBack()) webView.goBack();
        else finish();
    }

    private String trustedMediaPermission(PermissionRequest request) {
        String[] resources = request.getResources();
        if (resources.length != 1 || !TrustedUrl.isAppOrigin(request.getOrigin().toString())
                || !TrustedUrl.isAppUrl(webView.getUrl())) return null;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0])) return Manifest.permission.CAMERA;
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) return Manifest.permission.RECORD_AUDIO;
        return null;
    }
    private void requestMedia(PermissionRequest request) {
        String permission = trustedMediaPermission(request);
        if (permission == null || pendingMedia != null || speechPending || isFinishing() || isDestroyed()) {
            request.deny();
        } else if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.getResources());
        } else {
            pendingMedia = request;
            requestPermissions(new String[]{permission}, MEDIA_REQUEST);
        }
    }
    private void speechResult(String text, String error) {
        speechPending = false;
        if (webView == null || isFinishing() || isDestroyed() || !TrustedUrl.isAppUrl(webView.getUrl())) return;
        webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('loopbody-android-speech',{detail:{text:"
                + JSONObject.quote(text == null ? "" : text) + ",error:" + JSONObject.quote(error == null ? "" : error) + "}}))", null);
    }
    private void startSpeech() {
        if (speechPending) return;
        if (pendingMedia != null || pendingFile != null || isFinishing() || isDestroyed()) { speechResult("", "请结束当前操作后再试"); return; }
        speechPending = true;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) launchSpeech();
        else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, SPEECH_PERMISSION);
    }
    private void launchSpeech() {
        try {
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "请描述饮食、训练或身体记录");
            startActivityForResult(intent, SPEECH_ACTIVITY);
        } catch (RuntimeException e) { speechResult("", "系统语音识别不可用，请使用键盘语音输入"); }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == SPEECH_PERMISSION) {
            if (!speechPending) return;
            if (grantResults.length == 1 && grantResults[0] == PackageManager.PERMISSION_GRANTED) launchSpeech();
            else speechResult("", "未获得麦克风权限，请在系统设置授权");
            return;
        }
        if (requestCode == CAMERA_FILE_PERMISSION) {
            if (pendingFile == null) return;
            if (grantResults.length == 1 && grantResults[0] == PackageManager.PERMISSION_GRANTED) launchCamera();
            else { finishFile(null); Toast.makeText(this, "请授权相机后再拍照", Toast.LENGTH_SHORT).show(); }
            return;
        }
        if (requestCode != MEDIA_REQUEST || pendingMedia == null) return;
        PermissionRequest request = pendingMedia;
        pendingMedia = null;
        if (grantResults.length == 1 && grantResults[0] == PackageManager.PERMISSION_GRANTED && trustedMediaPermission(request) != null) {
            request.grant(request.getResources());
        } else {
            request.deny();
        }
    }

    private static boolean imageOnly(String[] types) {
        if (types == null || types.length == 0) return false;
        boolean found = false;
        for (String value : types) for (String type : value.split(",")) {
            if (type.trim().isEmpty()) continue;
            if (!type.trim().startsWith("image/")) return false;
            found = true;
        }
        return found;
    }

    private void launchAlbum(String[] accepted) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            java.util.List<String> filters = new java.util.ArrayList<>();
            for (String value : accepted) for (String type : value.split(","))
                if (type.trim().startsWith("image/")) filters.add(type.trim());
            if (!filters.isEmpty() && !filters.contains("image/*"))
                intent.putExtra(Intent.EXTRA_MIME_TYPES, filters.toArray(new String[0]));
            startActivityForResult(intent, PICK_IMAGE);
        } catch (RuntimeException e) { finishFile(null); Toast.makeText(this, "无法打开相册", Toast.LENGTH_SHORT).show(); }
    }

    private void launchCamera() {
        try {
            cameraOutput = PhotoProvider.create(this);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutput);
            intent.setClipData(ClipData.newRawUri("拍照", cameraOutput));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent, CAPTURE_IMAGE);
        } catch (Exception e) {
            finishFile(null);
            Toast.makeText(this, "无法打开系统相机", Toast.LENGTH_SHORT).show();
        }
    }

    private void finishFile(Uri result) {
        ValueCallback<Uri[]> callback = pendingFile;
        pendingFile = null;
        if (cameraOutput != null) {
            revokeUriPermission(cameraOutput, Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (!cameraOutput.equals(result)) getContentResolver().delete(cameraOutput, null, null);
            cameraOutput = null;
        }
        if (callback != null) callback.onReceiveValue(result == null ? null : new Uri[]{result});
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == SPEECH_ACTIVITY) {
            if (!speechPending) return;
            java.util.ArrayList<String> results = resultCode == RESULT_OK && data != null
                ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            if (results != null && !results.isEmpty()) speechResult(results.get(0), "");
            else speechResult("", resultCode == RESULT_CANCELED ? "已取消语音输入" : "没有识别到语音，请重试");
            return;
        }
        if (requestCode == SAVE_APK) {
            File selected = pendingExport;
            pendingExport = null;
            if (resultCode == RESULT_OK && selected != null && data != null && data.getData() != null) {
                Uri destination = data.getData();
                updateWorker.execute(() -> {
                    try (InputStream input = new FileInputStream(selected); OutputStream output = getContentResolver().openOutputStream(destination)) {
                        if (output == null) throw new java.io.IOException("保存失败");
                        byte[] buffer = new byte[8192]; int count;
                        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                        runOnUiThread(() -> Toast.makeText(this, "APK 已保存，可在文件管理器中安装", Toast.LENGTH_LONG).show());
                    } catch (Exception e) { runOnUiThread(() -> Toast.makeText(this, "APK 保存失败", Toast.LENGTH_LONG).show()); }
                });
            }
            return;
        }
        if (requestCode != PICK_IMAGE && requestCode != CAPTURE_IMAGE) return;
        if (pendingFile == null) return;
        Uri chosen = null;
        if (resultCode == RESULT_OK && TrustedUrl.isAppUrl(webView.getUrl())) {
            if (requestCode == CAPTURE_IMAGE && cameraOutput != null) {
                try (android.content.res.AssetFileDescriptor image = getContentResolver().openAssetFileDescriptor(cameraOutput, "r")) {
                    if (image != null && image.getLength() > 0) chosen = cameraOutput;
                } catch (Exception ignored) {}
            } else if (requestCode == PICK_IMAGE && data != null) {
                Uri candidate = data.getData();
                try {
                    if (candidate != null && ContentResolver.SCHEME_CONTENT.equals(candidate.getScheme())
                            && !PhotoProvider.AUTHORITY.equals(candidate.getAuthority())
                            && checkUriPermission(candidate, android.os.Process.myPid(), android.os.Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED) {
                        String mime = getContentResolver().getType(candidate);
                        if (mime != null && mime.startsWith("image/")) chosen = candidate;
                    }
                } catch (RuntimeException ignored) {}
            }
        }
        finishFile(chosen);
    }

    private void checkUpdates(boolean manual) {
        if (checkingUpdate) { if (manual) { manualUpdateRequested = true; Toast.makeText(this, "正在检查更新…", Toast.LENGTH_SHORT).show(); } return; }
        if (!manual && !UpdateManager.due(this)) return;
        checkingUpdate = true;
        if (manual) Toast.makeText(this, "正在检查 GitHub 更新…", Toast.LENGTH_SHORT).show();
        updateWorker.execute(() -> {
            UpdateManager.Result result = UpdateManager.check(getApplicationContext(), manual, null);
            runOnUiThread(() -> {
                checkingUpdate = false;
                if (isFinishing() || isDestroyed()) return;
                boolean show = manual || manualUpdateRequested;
                manualUpdateRequested = false;
                if (!show) return;
                AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("检查更新")
                    .setMessage(result.message).setNegativeButton("关闭", null);
                if (result.apk != null) dialog.setPositiveButton("保存 APK", (d, which) -> {
                    pendingExport = result.apk;
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    save.addCategory(Intent.CATEGORY_OPENABLE);
                    save.setType("application/vnd.android.package-archive");
                    save.putExtra(Intent.EXTRA_TITLE, result.apk.getName());
                    try { startActivityForResult(save, SAVE_APK); }
                    catch (RuntimeException e) { pendingExport = null; Toast.makeText(this, "无法打开文件保存界面", Toast.LENGTH_SHORT).show(); }
                });
                dialog.show();
            });
        });
    }

    @Override protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        checkUpdates(false);
    }

    @Override public void onBackPressed() { handleBack(); }

    @Override protected void onStop() {
        CookieManager.getInstance().flush();
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (pendingMedia != null) { pendingMedia.deny(); pendingMedia = null; }
        if (pendingFile != null) finishFile(null);
        updateWorker.shutdownNow();
        CookieManager.getInstance().flush();
        webView.stopLoading();
        webView.destroy();
        super.onDestroy();
    }
}
