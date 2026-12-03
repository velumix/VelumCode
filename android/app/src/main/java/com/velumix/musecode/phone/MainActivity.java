package com.velumix.musecode.phone;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognizerIntent;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.PopupMenu;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.ScanContract;
import com.journeyapps.barcodescanner.ScanOptions;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends AppCompatActivity {
    private WebView web;
    private View welcome;
    private View progress;
    private SharedPreferences preferences;
    private volatile DesktopAddress desktop;
    private String connectionUrl;
    private boolean loadFailed;
    private boolean resumed;
    private volatile boolean usbProbeRunning;
    private final ExecutorService usbProbeExecutor = Executors.newSingleThreadExecutor();
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private static final String CLOSE_OPEN_PANEL_JS =
            "(function(){"
            + "var open=document.querySelector('dialog[open],[role=\"dialog\"],#phone-sessions,.phone-settings,.correction-composer');"
            + "if(!open)return false;"
            + "var ev=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true,cancelable:true});"
            + "var target=document.activeElement&&document.activeElement!==document.body?document.activeElement:open;"
            + "target.dispatchEvent(ev);"
            + "if(!ev.defaultPrevented){"
            + "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true,cancelable:true}));"
            + "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true,cancelable:true}));"
            + "}"
            + "if(open.tagName==='DIALOG'&&open.open){open.dispatchEvent(new Event('cancel',{cancelable:true}));}"
            + "return true;"
            + "})()";
    static final String SHORTCUT_LIVE = "com.velumix.musecode.phone.SHORTCUT_LIVE";
    static final String SHORTCUT_KANBAN = "com.velumix.musecode.phone.SHORTCUT_KANBAN";
    static final String SHORTCUT_SCAN_QR = "com.velumix.musecode.phone.SHORTCUT_SCAN_QR";
    static final String SHORTCUT_USB = "com.velumix.musecode.phone.SHORTCUT_USB";
    static final String PREF_KEEP_SCREEN_ON = "keep_screen_on";
    static final String PREF_APP_LOCK = "app_lock_enabled";
    private static final long LOCK_GRACE_MS = 2L * 60L * 1000L;

    private volatile boolean updateBusy;
    private File pendingUpdateApk;
    private String pendingSessionId;
    private String pendingPanel;
    private ShareIntake.SharedPayload pendingShare;
    private Uri pendingCameraUri;
    private long lastPausedAtMs;
    private long lastUnlockedAtMs;
    private boolean unlockInFlight;
    private boolean awaitingUnlock;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<Intent> voiceLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                if (result.getResultCode() != RESULT_OK || result.getData() == null) return;
                java.util.ArrayList<String> matches = result.getData()
                        .getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                if (matches == null || matches.isEmpty()) return;
                String spoken = matches.get(0);
                if (spoken == null || spoken.trim().isEmpty()) return;
                pendingShare = new ShareIntake.SharedPayload(spoken.trim(), null, null, 0);
                deliverPendingShare();
            });
    private final ActivityResultLauncher<Uri> cameraCaptureLauncher = registerForActivityResult(
            new ActivityResultContracts.TakePicture(), captured -> {
                Uri uri = pendingCameraUri;
                pendingCameraUri = null;
                if (!Boolean.TRUE.equals(captured) || uri == null) return;
                ingestSharedImageUri(uri, null);
            });
    private final ActivityResultLauncher<Intent> unlockLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                unlockInFlight = false;
                if (result.getResultCode() == RESULT_OK) {
                    awaitingUnlock = false;
                    lastUnlockedAtMs = System.currentTimeMillis();
                    if (web != null && desktop != null && !loadFailed) {
                        web.setVisibility(View.VISIBLE);
                    }
                    hapticConfirm();
                } else {
                    moveTaskToBack(true);
                }
            });
    private final ActivityResultLauncher<String> notificationPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), granted -> {
                if (granted) {
                    preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_ENABLED, true).apply();
                    syncNotificationWatcher(false);
                    Toast.makeText(this, R.string.alerts_enabled_toast, Toast.LENGTH_SHORT).show();
                } else {
                    preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_ENABLED, false).apply();
                    BotNotificationService.stop(this);
                    Toast.makeText(this, R.string.alerts_denied_toast, Toast.LENGTH_LONG).show();
                }
            });
    private final ActivityResultLauncher<Intent> installPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                File apk = pendingUpdateApk;
                pendingUpdateApk = null;
                if (apk != null && apk.isFile() && AppUpdater.canInstallPackages(this)) {
                    launchApkInstaller(apk);
                }
            });
    private ValueCallback<Uri[]> pictureCallback;
    private String pictureOrigin;
    private WebView pictureView;
    private boolean pictureInFlight;
    private final ActivityResultLauncher<PickVisualMediaRequest> picturePicker = registerForActivityResult(
            new ActivityResultContracts.PickVisualMedia(), this::finishPicture);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable connectionTimeout = () -> showOffline(R.string.offline_description);
    private final Runnable usbRetry = this::probeUsbAndReconnect;
    private final Runnable networkHealthCheck = this::probeActiveHealthAndFailover;
    private final ActivityResultLauncher<ScanOptions> scanner = registerForActivityResult(new ScanContract(), result -> {
        if (result.getContents() != null) acceptAddress(result.getContents());
        else if (result.getOriginalIntent() != null
                && result.getOriginalIntent().getBooleanExtra(Intents.Scan.MISSING_CAMERA_PERMISSION, false)) {
            Toast.makeText(this, R.string.camera_denied, Toast.LENGTH_LONG).show();
        }
    });

    @Override protected void onCreate(Bundle state) {
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES);
        super.onCreate(state);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView()).setAppearanceLightStatusBars(false);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView()).setAppearanceLightNavigationBars(false);
        setContentView(R.layout.activity_main);
        View root = findViewById(R.id.root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets keyboard = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
        preferences = getSharedPreferences("desktop", MODE_PRIVATE);
        applyKeepScreenAwake();
        BotNotificationService.ensureChannels(this);
        web = findViewById(R.id.web);
        welcome = findViewById(R.id.welcome);
        progress = findViewById(R.id.progress);
        configureWebView();
        findViewById(R.id.primary).setOnClickListener(v -> scan());
        findViewById(R.id.paste_link).setOnClickListener(v -> enterAddress());
        findViewById(R.id.tailscale).setOnClickListener(v -> openTailscale());
        findViewById(R.id.usb).setOnClickListener(v -> connectUsb());
        findViewById(R.id.check_updates).setOnClickListener(v -> checkForAppUpdate(true));
        findViewById(R.id.voice_button).setOnClickListener(v -> startVoiceInput());
        findViewById(R.id.connection_menu).setOnClickListener(this::showMenu);
        registerNetworkObserver();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (web != null && web.getVisibility() == View.VISIBLE
                        && desktop != null && desktop.contains(web.getUrl())) {
                    web.evaluateJavascript(CLOSE_OPEN_PANEL_JS, value -> {
                        if (!"true".equals(value) && !isFinishing() && !isDestroyed()) {
                            // Keep the WebView and drafts alive when returning to the launcher.
                            moveTaskToBack(true);
                        }
                    });
                    return;
                }
                moveTaskToBack(true);
            }
        });
        acceptSessionIntent(getIntent());
        acceptShareIntent(getIntent());
        boolean launchScan = SHORTCUT_SCAN_QR.equals(getIntent().getAction());
        boolean launchUsb = SHORTCUT_USB.equals(getIntent().getAction());
        acceptShortcutPanel(getIntent());
        if (acceptUsbIntent(getIntent())) {
            scheduleStartupUpdateCheck();
            return;
        }
        String saved = preferences.getString("origin", null);
        if (saved != null && !launchUsb) {
            try { connect(DesktopAddress.parse(saved)); }
            catch (IllegalArgumentException e) { preferences.edit().remove("origin").apply(); }
        }
        if (launchScan) {
            handler.post(this::scan);
        } else if (launchUsb) {
            acceptAddress(DesktopAddress.USB_ORIGIN);
        }
        scheduleStartupUpdateCheck();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptSessionIntent(intent);
        acceptShareIntent(intent);
        acceptShortcutPanel(intent);
        if (SHORTCUT_SCAN_QR.equals(intent.getAction())) {
            scan();
            return;
        }
        if (SHORTCUT_USB.equals(intent.getAction())) {
            acceptAddress(DesktopAddress.USB_ORIGIN);
            return;
        }
        if (!acceptUsbIntent(intent)) {
            applyPendingSession();
            applyPendingPanel();
            deliverPendingShare();
        }
    }

    private void acceptShortcutPanel(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (SHORTCUT_LIVE.equals(action)) {
            pendingPanel = "live";
        } else if (SHORTCUT_KANBAN.equals(action)) {
            pendingPanel = "kanban";
        }
    }

    private void applyPendingPanel() {
        String panel = pendingPanel;
        if (panel == null || web == null || desktop == null
                || web.getVisibility() != View.VISIBLE || !desktop.contains(web.getUrl())) {
            return;
        }
        pendingPanel = null;
        String js = "(function(){window.dispatchEvent(new CustomEvent('velum-open-panel',{detail:"
                + JSONObject.quote(panel) + ",cancelable:true}));})()";
        web.evaluateJavascript(js, null);
    }

    private void acceptShareIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String sharedText = ShareIntake.extractSharedText(intent);
        Uri imageUri = ShareIntake.extractSharedImageUri(intent);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.removeExtra(Intent.EXTRA_SUBJECT);
        intent.removeExtra(Intent.EXTRA_STREAM);
        if (imageUri != null) {
            ingestSharedImageUri(imageUri, sharedText);
        } else if (sharedText != null) {
            pendingShare = new ShareIntake.SharedPayload(sharedText, null, null, 0);
            deliverPendingShare();
        }
    }

    private void ingestSharedImageUri(Uri imageUri, String companionText) {
        updateExecutor.execute(() -> {
            ShareIntake.SharedPayload payload = null;
            String failure = null;
            try {
                payload = ShareIntake.readSharedImage(getApplicationContext(), imageUri, companionText);
            } catch (IOException e) {
                failure = e.getMessage();
            }
            final ShareIntake.SharedPayload ready = payload;
            final String error = failure;
            handler.post(() -> {
                if (isFinishing() || isDestroyed()) return;
                if (ready != null && !ready.isEmpty()) {
                    pendingShare = ready;
                    deliverPendingShare();
                } else if (error != null) {
                    Toast.makeText(this, getString(R.string.share_image_failed, error), Toast.LENGTH_LONG).show();
                }
            });
        });
    }

    void deliverPendingShare() {
        ShareIntake.SharedPayload payload = pendingShare;
        if (payload == null || payload.isEmpty() || web == null || desktop == null
                || web.getVisibility() != View.VISIBLE || !desktop.contains(web.getUrl())) {
            return;
        }
        pendingShare = null;
        try {
            JSONObject detail = new JSONObject();
            if (payload.text != null && !payload.text.isEmpty()) detail.put("text", payload.text);
            if (payload.imageDataUrl != null && !payload.imageDataUrl.isEmpty()) {
                detail.put("imageName", payload.imageName != null ? payload.imageName : "photo.png");
                detail.put("imageDataUrl", payload.imageDataUrl);
                detail.put("imageSize", payload.imageSize);
            }
            String js = "(function(){"
                    + "var d=" + detail.toString() + ";"
                    + "var ev=new CustomEvent('velum-share-draft',{detail:d,cancelable:true});"
                    + "window.dispatchEvent(ev);"
                    + "if(!ev.defaultPrevented&&d.text){"
                    + "var ta=document.querySelector('.phone-composer textarea');"
                    + "if(ta){"
                    + "var setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;"
                    + "var next=ta.value?(ta.value+'\\n'+d.text):d.text;"
                    + "setter.call(ta,next.slice(0,16000));"
                    + "ta.dispatchEvent(new Event('input',{bubbles:true}));"
                    + "ta.focus();"
                    + "}"
                    + "}"
                    + "})()";
            web.evaluateJavascript(js, null);
            hapticConfirm();
            Toast.makeText(this, R.string.share_added_toast, Toast.LENGTH_SHORT).show();
        } catch (org.json.JSONException ignored) { }
    }

    private void startVoiceInput() {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PROMPT, getString(R.string.voice_prompt));
        try {
            hapticConfirm();
            voiceLauncher.launch(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.voice_unavailable, Toast.LENGTH_LONG).show();
        }
    }

    private void takePhotoForChat() {
        try {
            Uri uri = ShareIntake.createCameraCaptureUri(this);
            pendingCameraUri = uri;
            cameraCaptureLauncher.launch(uri);
        } catch (IOException | ActivityNotFoundException | SecurityException e) {
            pendingCameraUri = null;
            Toast.makeText(this, R.string.camera_capture_unavailable, Toast.LENGTH_LONG).show();
        }
    }

    private void acceptSessionIntent(Intent intent) {
        if (intent == null) return;
        String sessionId = intent.getStringExtra(BotNotificationService.EXTRA_SESSION_ID);
        intent.removeExtra(BotNotificationService.EXTRA_SESSION_ID);
        if (sessionId == null) return;
        String trimmed = sessionId.trim();
        if (!trimmed.isEmpty() && trimmed.length() <= 200) {
            pendingSessionId = trimmed;
        }
    }

    private void applyPendingSession() {
        String sessionId = pendingSessionId;
        if (sessionId == null || web == null || desktop == null
                || web.getVisibility() != View.VISIBLE || !desktop.contains(web.getUrl())) {
            return;
        }
        pendingSessionId = null;
        String quoted = JSONObject.quote(sessionId);
        String js = "(function(){"
                + "var id=" + quoted + ";"
                + "try{localStorage.setItem('velum-phone-session',id);}catch(e){}"
                + "var ev=new CustomEvent('velum-select-session',{detail:id,cancelable:true});"
                + "window.dispatchEvent(ev);"
                + "if(!ev.defaultPrevented){location.reload();}"
                + "})()";
        web.evaluateJavascript(js, null);
    }

    private boolean acceptUsbIntent(Intent intent) {
        String value = intent.getStringExtra("muse_usb_url");
        intent.removeExtra("muse_usb_url");
        if (value == null) return false;
        try {
            DesktopAddress address = DesktopAddress.parse(value);
            if (!address.usb && !address.lan && !address.tunnel) return false;
            connect(address);
            return true;
        } catch (IllegalArgumentException e) { return false; }
    }

    private void connectUsb() {
        if (desktop != null && desktop.usb) {
            acceptAddress(DesktopAddress.USB_ORIGIN);
            return;
        }
        new AlertDialog.Builder(this).setTitle(R.string.usb_title).setMessage(R.string.usb_help)
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.connect, (dialog, which) -> acceptAddress(DesktopAddress.USB_ORIGIN)).show();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = web.getSettings();
        // The existing phone UI needs JavaScript; no native JS bridge is exposed.
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(true);
        settings.setUserAgentString(settings.getUserAgentString() + " VelumCodeAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.setBackgroundColor(getColor(R.color.muse_background));
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (desktop != null && desktop.contains(request.getUrl().toString())) return false;
                if (request.isForMainFrame() && request.hasGesture()) openBrowser(request.getUrl());
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String scheme = request.getUrl().getScheme();
                if (("https".equals(scheme) || "http".equals(scheme))
                        && (desktop == null || !desktop.contains(request.getUrl().toString()))) {
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                if (view != web) return;
                cancelPicture();
                if (desktop != null && desktop.contains(url)) {
                    loadFailed = false;
                    progress.setVisibility(View.VISIBLE);
                    handler.removeCallbacks(connectionTimeout);
                    handler.postDelayed(connectionTimeout, 25000);
                }
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (view != web || desktop == null || !desktop.contains(url)) return;
                handler.removeCallbacks(connectionTimeout);
                progress.setVisibility(View.GONE);
                if (!loadFailed && desktop != null && desktop.contains(url)) {
                    welcome.setVisibility(View.GONE);
                    web.setVisibility(View.VISIBLE);
                    connectionUrl = desktop.origin + "/";
                    web.clearHistory();
                    CookieManager.getInstance().flush();
                    ((TextView) findViewById(R.id.desktop_name)).setText(connectionLabel(desktop));
                    applyPendingSession();
                    applyPendingPanel();
                    deliverPendingShare();
                    syncNotificationWatcher(true);
                    BotDashboardWidgetProvider.triggerRefresh(MainActivity.this);
                }
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && desktop != null && desktop.contains(request.getUrl().toString())) showOffline(R.string.offline_description);
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && desktop != null && desktop.contains(request.getUrl().toString())) showOffline(R.string.offline_description);
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler callback, SslError error) {
                callback.cancel();
                showOffline(R.string.tls_error);
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                cancelPicture();
                // Android may reclaim the renderer in the background. The phone
                // UI persists unsent drafts and reconnects from the saved origin.
                handler.removeCallbacks(connectionTimeout);
                if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
                view.destroy();
                web = null;
                handler.post(() -> { if (!isFinishing() && !isDestroyed()) recreate(); });
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (view != web || desktop == null || !desktop.contains(view.getUrl())
                        || params.getMode() != FileChooserParams.MODE_OPEN || pictureInFlight) {
                    callback.onReceiveValue(null);
                    return true;
                }
                pictureCallback = callback;
                pictureOrigin = desktop.origin;
                pictureView = view;
                pictureInFlight = true;
                try {
                    picturePicker.launch(new PickVisualMediaRequest.Builder()
                            .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
                } catch (ActivityNotFoundException | IllegalStateException e) {
                    pictureInFlight = false;
                    cancelPicture();
                    Toast.makeText(MainActivity.this, R.string.picture_unavailable, Toast.LENGTH_LONG).show();
                }
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
            @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, android.os.Message result) {
                if (!gesture) return false;
                WebView popup = new WebView(MainActivity.this);
                popup.getSettings().setAllowFileAccess(false);
                popup.getSettings().setAllowContentAccess(false);
                popup.setWebViewClient(new WebViewClient() {
                    private boolean handled;
                    private void open(WebView view, String url) {
                        if (handled || "about:blank".equals(url)) return;
                        handled = true;
                        view.stopLoading();
                        openBrowser(Uri.parse(url));
                        view.destroy();
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        open(view, request.getUrl().toString());
                        return true;
                    }
                    @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                        open(view, url);
                    }
                });
                ((WebView.WebViewTransport) result.obj).setWebView(popup);
                result.sendToTarget();
                return true;
            }
        });
    }

    private void scan() {
        scanner.launch(new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt(getString(R.string.scan_prompt)).setBeepEnabled(false)
                .setBarcodeImageEnabled(false).setOrientationLocked(false));
    }

    private void cancelPicture() {
        ValueCallback<Uri[]> callback = pictureCallback;
        pictureCallback = null;
        pictureOrigin = null;
        pictureView = null;
        if (callback != null) callback.onReceiveValue(null);
    }

    // Only the user's selected content URI is returned to the requesting desktop.
    // General WebView file/content access remains disabled.
    void finishPicture(Uri uri) {
        pictureInFlight = false;
        ValueCallback<Uri[]> callback = pictureCallback;
        boolean current = pictureView == web && web != null && desktop != null
                && desktop.origin.equals(pictureOrigin) && desktop.contains(web.getUrl());
        pictureCallback = null;
        pictureOrigin = null;
        pictureView = null;
        if (callback == null) return;
        if (uri == null || !current) { callback.onReceiveValue(null); return; }
        try {
            String type = "content".equals(uri.getScheme()) ? getContentResolver().getType(uri) : null;
            if ("image/png".equals(type) || "image/jpeg".equals(type) || "image/webp".equals(type)) {
                callback.onReceiveValue(new Uri[]{uri});
                return;
            }
        } catch (SecurityException | IllegalArgumentException ignored) { }
        callback.onReceiveValue(null);
        Toast.makeText(this, R.string.picture_invalid, Toast.LENGTH_LONG).show();
    }

    void acceptAddress(String input) {
        final DesktopAddress address;
        try { address = DesktopAddress.parse(input); }
        catch (IllegalArgumentException e) { new AlertDialog.Builder(this).setMessage(R.string.invalid_link).setPositiveButton(android.R.string.ok, null).show(); return; }
        if (desktop != null && !desktop.origin.equals(address.origin)) {
            new AlertDialog.Builder(this).setTitle(R.string.switch_title).setMessage(R.string.switch_message)
                    .setNegativeButton(R.string.cancel, null).setPositiveButton(R.string.connect, (dialog, which) -> connect(address)).show();
        } else connect(address);
    }

    private void connect(DesktopAddress address) {
        cancelPicture();
        Runnable load = () -> {
            desktop = address;
            connectionUrl = address.navigationUrl();
            // Persist only the origin (and its transport failover slot). The one-use QR invitation stays in memory.
            TransportFailover.remember(preferences, address);
            findViewById(R.id.connection_bar).setVisibility(View.VISIBLE);
            ((TextView) findViewById(R.id.desktop_name)).setText(connectionLabel(address));
            loadConnection();
        };
        if (address.url.contains("#pair=") && web != null && address.contains(web.getUrl())) {
            // A fresh scan replaces any expired or declined pending claim.
            web.evaluateJavascript("sessionStorage.removeItem('muse-pair-claim')", ignored -> load.run());
        } else load.run();
    }

    private void loadConnection() {
        if (connectionUrl == null || web == null) return;
        cancelPicture();
        handler.removeCallbacks(usbRetry);
        ((TextView) findViewById(R.id.desktop_name)).setText(R.string.connecting);
        loadFailed = false;
        welcome.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        progress.setVisibility(View.VISIBLE);
        handler.removeCallbacks(connectionTimeout);
        handler.postDelayed(connectionTimeout, 25000);
        web.loadUrl(connectionUrl);
    }

    private String connectionLabel(DesktopAddress address) {
        if (address.usb) return getString(R.string.usb_connected);
        if (address.lan) return getString(R.string.lan_connected, address.hostname);
        if (address.tunnel) return getString(R.string.tunnel_connected);
        return address.hostname;
    }

    private void registerNetworkObserver() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm == null) return;
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    handler.post(() -> onNetworkChanged());
                }
                @Override public void onLost(Network network) {
                    handler.post(() -> onNetworkChanged());
                }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    handler.post(() -> onNetworkChanged());
                }
            };
            cm.registerDefaultNetworkCallback(cb);
            connectivityManager = cm;
            networkCallback = cb;
        } catch (RuntimeException ignored) { }
    }

    private void onNetworkChanged() {
        if (!resumed || desktop == null || isFinishing() || isDestroyed()) return;
        if (loadFailed) {
            scheduleUsbRetry(300);
        } else if (TransportFailover.isEnabled(preferences)
                && !"robolectric".equalsIgnoreCase(Build.FINGERPRINT)) {
            handler.removeCallbacks(networkHealthCheck);
            handler.postDelayed(networkHealthCheck, 700);
        }
    }

    private void scheduleUsbRetry(long delayMs) {
        handler.removeCallbacks(usbRetry);
        if (resumed && loadFailed && desktop != null && !isFinishing() && !isDestroyed()) {
            handler.postDelayed(usbRetry, delayMs);
        }
    }

    private void probeUsbAndReconnect() {
        DesktopAddress target = desktop;
        if (!resumed || !loadFailed || target == null || isFinishing() || isDestroyed() || usbProbeRunning) return;
        usbProbeRunning = true;
        final boolean allowFailover = TransportFailover.isEnabled(preferences);
        try {
            usbProbeExecutor.execute(() -> {
                DesktopAddress best = null;
                try {
                    best = TransportFailover.findBestForOffline(
                            preferences, target, allowFailover, TransportFailover.LIVE_PROBE);
                } finally {
                    usbProbeRunning = false;
                }
                final DesktopAddress chosen = best;
                handler.post(() -> {
                    if (!resumed || !loadFailed || desktop == null || !desktop.origin.equals(target.origin) || isFinishing() || isDestroyed()) return;
                    if (chosen == null) {
                        scheduleUsbRetry(2500);
                    } else if (chosen.origin.equals(target.origin)) {
                        loadConnection();
                    } else {
                        switchToFailover(chosen);
                    }
                });
            });
        } catch (RuntimeException ignored) {
            usbProbeRunning = false;
        }
    }

    private void probeActiveHealthAndFailover() {
        DesktopAddress target = desktop;
        if (!resumed || loadFailed || target == null || isFinishing() || isDestroyed()
                || usbProbeRunning || !TransportFailover.isEnabled(preferences)) return;
        usbProbeRunning = true;
        try {
            usbProbeExecutor.execute(() -> {
                DesktopAddress failover = null;
                try {
                    failover = TransportFailover.findFailoverOnNetworkChange(
                            preferences, target, true, TransportFailover.LIVE_PROBE);
                } finally {
                    usbProbeRunning = false;
                }
                final DesktopAddress chosen = failover;
                handler.post(() -> {
                    if (!resumed || loadFailed || chosen == null || desktop == null
                            || !desktop.origin.equals(target.origin) || isFinishing() || isDestroyed()) return;
                    switchToFailover(chosen);
                });
            });
        } catch (RuntimeException ignored) {
            usbProbeRunning = false;
        }
    }

    void switchToFailover(DesktopAddress next) {
        if (next == null || isFinishing() || isDestroyed()) return;
        cancelPicture();
        desktop = next;
        connectionUrl = next.origin + "/";
        TransportFailover.remember(preferences, next);
        findViewById(R.id.connection_bar).setVisibility(View.VISIBLE);
        ((TextView) findViewById(R.id.desktop_name)).setText(connectionLabel(next));
        hapticConfirm();
        Toast.makeText(this, getString(R.string.failover_switched_toast, connectionLabel(next)), Toast.LENGTH_SHORT).show();
        loadConnection();
        syncNotificationWatcher(false);
    }

    private void showOffline(int message) {
        if (isFinishing() || isDestroyed() || web == null) return;
        loadFailed = true;
        handler.removeCallbacks(connectionTimeout);
        web.stopLoading();
        progress.setVisibility(View.GONE);
        web.setVisibility(View.GONE);
        welcome.setVisibility(View.VISIBLE);
        ((TextView) findViewById(R.id.desktop_name)).setText(R.string.connection_offline);
        ((TextView) findViewById(R.id.welcome_title)).setText(R.string.offline_title);
        int description = message;
        if (message == R.string.offline_description && desktop != null) {
            if (desktop.usb) description = R.string.usb_offline;
            else if (desktop.lan) description = R.string.lan_offline;
            else if (desktop.tunnel) description = R.string.tunnel_offline;
        }
        ((TextView) findViewById(R.id.welcome_description)).setText(description);
        Button primary = findViewById(R.id.primary);
        primary.setText(R.string.retry);
        primary.setOnClickListener(v -> loadConnection());
        ((Button) findViewById(R.id.paste_link)).setText(R.string.scan_another);
        findViewById(R.id.paste_link).setOnClickListener(v -> scan());
        scheduleUsbRetry(2000);
    }

    private void enterAddress() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(R.string.link_hint);
        input.setAutofillHints((String[]) null);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        android.widget.FrameLayout container = new android.widget.FrameLayout(this);
        container.setPadding(padding, 0, padding, 0);
        container.addView(input);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle(R.string.link_title).setMessage(R.string.link_help)
                .setView(container).setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.connect, null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            try { DesktopAddress.parse(input.getText().toString()); }
            catch (IllegalArgumentException e) { input.setError(getString(R.string.invalid_link)); return; }
            acceptAddress(input.getText().toString()); dialog.dismiss();
        }));
        dialog.show();
    }

    private void showMenu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor);
        menu.getMenu().add(R.string.reload).setOnMenuItemClickListener(item -> { loadConnection(); return true; });
        menu.getMenu().add(R.string.take_photo_menu).setOnMenuItemClickListener(item -> { takePhotoForChat(); return true; });
        menu.getMenu().add(R.string.scan_another).setOnMenuItemClickListener(item -> { scan(); return true; });
        menu.getMenu().add(R.string.paste_link).setOnMenuItemClickListener(item -> { enterAddress(); return true; });
        menu.getMenu().add(R.string.usb_title).setOnMenuItemClickListener(item -> { connectUsb(); return true; });
        menu.getMenu().add(R.string.open_tailscale).setOnMenuItemClickListener(item -> { openTailscale(); return true; });
        java.util.List<DesktopAddress> savedRoutes = TransportFailover.savedEndpoints(preferences, desktop);
        if (savedRoutes.size() > 1) {
            menu.getMenu().add(getString(R.string.saved_routes_menu, savedRoutes.size()))
                    .setOnMenuItemClickListener(item -> { showSavedRoutesDialog(savedRoutes); return true; });
        }
        boolean failoverOn = TransportFailover.isEnabled(preferences);
        menu.getMenu().add(failoverOn ? R.string.failover_menu_on : R.string.failover_menu_off)
                .setOnMenuItemClickListener(item -> { toggleFailover(); return true; });
        boolean alertsActive = isAlertsEnabled() && BotNotificationService.hasNotificationPermission(this);
        menu.getMenu().add(alertsActive ? R.string.alerts_menu_on : R.string.alerts_menu_off)
                .setOnMenuItemClickListener(item -> { toggleAlerts(); return true; });
        boolean keepAwake = preferences.getBoolean(PREF_KEEP_SCREEN_ON, false);
        menu.getMenu().add(keepAwake ? R.string.keep_awake_on : R.string.keep_awake_off)
                .setOnMenuItemClickListener(item -> { toggleKeepScreenAwake(); return true; });
        boolean appLock = preferences.getBoolean(PREF_APP_LOCK, false);
        menu.getMenu().add(appLock ? R.string.app_lock_on : R.string.app_lock_off)
                .setOnMenuItemClickListener(item -> { toggleAppLock(); return true; });
        menu.getMenu().add(R.string.check_updates).setOnMenuItemClickListener(item -> { checkForAppUpdate(true); return true; });
        menu.getMenu().add(R.string.forget).setOnMenuItemClickListener(item -> {
            new AlertDialog.Builder(this).setTitle(R.string.forget).setMessage(R.string.forget_message)
                    .setNegativeButton(R.string.cancel, null).setPositiveButton(R.string.forget, (dialog, which) -> forgetDesktop()).show();
            return true;
        });
        menu.show();
    }

    private void showSavedRoutesDialog(java.util.List<DesktopAddress> routes) {
        String[] labels = new String[routes.size()];
        for (int i = 0; i < routes.size(); i++) {
            DesktopAddress route = routes.get(i);
            String label = connectionLabel(route);
            labels[i] = (desktop != null && desktop.origin.equals(route.origin))
                    ? getString(R.string.saved_route_active, label)
                    : label;
        }
        new AlertDialog.Builder(this)
                .setTitle(R.string.saved_routes_title)
                .setItems(labels, (dialog, which) -> {
                    DesktopAddress chosen = routes.get(which);
                    if (desktop == null || !desktop.origin.equals(chosen.origin)) {
                        connect(chosen);
                    } else {
                        loadConnection();
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private void toggleFailover() {
        boolean next = !TransportFailover.isEnabled(preferences);
        TransportFailover.setEnabled(preferences, next);
        hapticConfirm();
        Toast.makeText(this, next ? R.string.failover_enabled_toast : R.string.failover_disabled_toast, Toast.LENGTH_SHORT).show();
    }

    private void applyKeepScreenAwake() {
        boolean on = preferences != null && preferences.getBoolean(PREF_KEEP_SCREEN_ON, false);
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void toggleKeepScreenAwake() {
        boolean next = !preferences.getBoolean(PREF_KEEP_SCREEN_ON, false);
        preferences.edit().putBoolean(PREF_KEEP_SCREEN_ON, next).apply();
        applyKeepScreenAwake();
        hapticConfirm();
        Toast.makeText(this, next ? R.string.keep_awake_on_toast : R.string.keep_awake_off_toast, Toast.LENGTH_SHORT).show();
    }

    private void toggleAppLock() {
        boolean current = preferences.getBoolean(PREF_APP_LOCK, false);
        if (current) {
            preferences.edit().putBoolean(PREF_APP_LOCK, false).apply();
            awaitingUnlock = false;
            hapticConfirm();
            Toast.makeText(this, R.string.app_lock_disabled_toast, Toast.LENGTH_SHORT).show();
            return;
        }
        KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) {
            Toast.makeText(this, R.string.app_lock_unavailable, Toast.LENGTH_LONG).show();
            return;
        }
        preferences.edit().putBoolean(PREF_APP_LOCK, true).apply();
        lastUnlockedAtMs = System.currentTimeMillis();
        hapticConfirm();
        Toast.makeText(this, R.string.app_lock_enabled_toast, Toast.LENGTH_SHORT).show();
    }

    @SuppressWarnings("deprecation")
    private void maybeRequireUnlock() {
        if (preferences == null || !preferences.getBoolean(PREF_APP_LOCK, false) || unlockInFlight) return;
        long now = System.currentTimeMillis();
        boolean withinGrace = lastUnlockedAtMs > 0
                && (lastPausedAtMs == 0 || (now - lastPausedAtMs) < LOCK_GRACE_MS);
        if (withinGrace && !awaitingUnlock) return;
        KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) return;
        Intent confirm = km.createConfirmDeviceCredentialIntent(
                getString(R.string.app_lock_title),
                getString(R.string.app_lock_subtitle));
        if (confirm == null) return;
        awaitingUnlock = true;
        unlockInFlight = true;
        if (web != null) web.setVisibility(View.INVISIBLE);
        try {
            unlockLauncher.launch(confirm);
        } catch (ActivityNotFoundException e) {
            unlockInFlight = false;
            awaitingUnlock = false;
            if (web != null && !loadFailed) web.setVisibility(View.VISIBLE);
        }
    }

    private void hapticConfirm() {
        View root = findViewById(R.id.root);
        if (root != null) {
            root.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK);
        }
    }

    private void forgetDesktop() {
        cancelPicture();
        pendingSessionId = null;
        BotNotificationService.stop(this);
        BotNotificationService.clearAllNotifications(this);
        BotDashboardWidgetProvider.clear(this);
        handler.removeCallbacks(connectionTimeout);
        handler.removeCallbacks(usbRetry);
        handler.removeCallbacks(networkHealthCheck);
        web.stopLoading();
        web.loadUrl("about:blank");
        web.clearHistory();
        web.clearCache(true);
        WebStorage.getInstance().deleteAllData();
        preferences.edit().clear().apply();
        CookieManager.getInstance().removeAllCookies(removed -> {
            CookieManager.getInstance().flush();
            recreate();
        });
    }

    private void openTailscale() {
        Intent launch = getPackageManager().getLaunchIntentForPackage("com.tailscale.ipn");
        if (launch != null) startActivity(launch);
        else openBrowser(Uri.parse("https://play.google.com/store/apps/details?id=com.tailscale.ipn"));
    }

    private void openBrowser(Uri uri) {
        if (!("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) || uri.getHost() == null) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { Toast.makeText(this, R.string.no_browser, Toast.LENGTH_LONG).show(); }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        BotNotificationService.setAppForeground(this, true);
        maybeRequireUnlock();
        if (web != null) {
            web.onResume();
            if (loadFailed && desktop != null) loadConnection();
            else if (desktop != null && web.getVisibility() == View.VISIBLE) {
                syncNotificationWatcher(false);
            }
        }
    }
    @Override protected void onPause() {
        resumed = false;
        lastPausedAtMs = System.currentTimeMillis();
        BotNotificationService.setAppForeground(this, false);
        handler.removeCallbacks(usbRetry);
        handler.removeCallbacks(networkHealthCheck);
        if (web != null) web.onPause();
        super.onPause();
    }

    private boolean isAlertsEnabled() {
        return preferences != null && preferences.getBoolean(BotNotificationService.PREF_ALERTS_ENABLED, true);
    }

    private void syncNotificationWatcher(boolean promptIfNeeded) {
        if (desktop == null || !isAlertsEnabled()) {
            BotNotificationService.stop(this);
            return;
        }
        if (BotNotificationService.hasNotificationPermission(this)) {
            if (!"robolectric".equalsIgnoreCase(Build.FINGERPRINT)) {
                BotNotificationService.sync(this, desktop.origin, true);
            }
            return;
        }
        if (promptIfNeeded
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && !"robolectric".equalsIgnoreCase(Build.FINGERPRINT)
                && !preferences.getBoolean(BotNotificationService.PREF_ALERTS_PROMPTED, false)) {
            preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_PROMPTED, true).apply();
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    private void toggleAlerts() {
        boolean currentlyActive = isAlertsEnabled() && BotNotificationService.hasNotificationPermission(this);
        if (currentlyActive) {
            preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_ENABLED, false).apply();
            BotNotificationService.stop(this);
            BotNotificationService.clearAllNotifications(this);
            Toast.makeText(this, R.string.alerts_disabled_toast, Toast.LENGTH_SHORT).show();
            return;
        }
        preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_ENABLED, true).apply();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && !BotNotificationService.hasNotificationPermission(this)) {
            preferences.edit().putBoolean(BotNotificationService.PREF_ALERTS_PROMPTED, true).apply();
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
            return;
        }
        if (desktop != null) {
            BotNotificationService.sync(this, desktop.origin, true);
        }
        Toast.makeText(this, R.string.alerts_enabled_toast, Toast.LENGTH_SHORT).show();
    }
    @Override protected void onStop() { CookieManager.getInstance().flush(); super.onStop(); }
    private void scheduleStartupUpdateCheck() {
        if ("robolectric".equalsIgnoreCase(android.os.Build.FINGERPRINT)) return;
        updateExecutor.execute(() -> {
            AppUpdater.cleanupCache(getApplicationContext());
            ShareIntake.cleanupCameraCache(getApplicationContext());
        });
        handler.postDelayed(() -> checkForAppUpdate(false), 3000);
    }

    private void checkForAppUpdate(boolean manual) {
        if (updateBusy || isFinishing() || isDestroyed()) return;
        updateBusy = true;
        if (manual) Toast.makeText(this, R.string.checking_updates, Toast.LENGTH_SHORT).show();
        try {
            updateExecutor.execute(() -> {
                AppUpdater.ReleaseInfo found = null;
                String failure = null;
                try {
                    found = AppUpdater.checkForUpdate(BuildConfig.VERSION_CODE);
                } catch (IOException e) {
                    failure = e.getMessage();
                } finally {
                    updateBusy = false;
                }
                final AppUpdater.ReleaseInfo release = found;
                final String error = failure;
                handler.post(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    if (release != null) {
                        promptInstallUpdate(release);
                    } else if (manual) {
                        if (error != null) {
                            Toast.makeText(this, getString(R.string.update_failed, error), Toast.LENGTH_LONG).show();
                        } else {
                            Toast.makeText(this, getString(R.string.update_up_to_date, BuildConfig.VERSION_NAME), Toast.LENGTH_SHORT).show();
                        }
                    }
                });
            });
        } catch (RuntimeException ignored) {
            updateBusy = false;
        }
    }

    private void promptInstallUpdate(AppUpdater.ReleaseInfo release) {
        String message = release.notes.isEmpty()
                ? getString(R.string.update_available_body, release.versionName)
                : release.notes;
        new AlertDialog.Builder(this)
                .setTitle(getString(R.string.update_available_title, release.versionName))
                .setMessage(message)
                .setNegativeButton(R.string.update_later, null)
                .setPositiveButton(R.string.update_now, (dialog, which) -> downloadAndInstallUpdate(release))
                .show();
    }

    private void downloadAndInstallUpdate(AppUpdater.ReleaseInfo release) {
        if (updateBusy || isFinishing() || isDestroyed()) return;
        updateBusy = true;
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(getString(R.string.update_available_title, release.versionName))
                .setMessage(getString(R.string.update_downloading, 0))
                .setCancelable(false)
                .create();
        dialog.show();
        try {
            updateExecutor.execute(() -> {
                File apk = null;
                String failure = null;
                try {
                    apk = AppUpdater.downloadAndVerify(getApplicationContext(), release, percent -> handler.post(() -> {
                        if (!isFinishing() && !isDestroyed() && dialog.isShowing()) {
                            dialog.setMessage(percent >= 100
                                    ? getString(R.string.update_verifying)
                                    : getString(R.string.update_downloading, percent));
                        }
                    }));
                } catch (IOException e) {
                    failure = e.getMessage();
                } finally {
                    updateBusy = false;
                }
                final File verifiedApk = apk;
                final String error = failure;
                handler.post(() -> {
                    if (dialog.isShowing()) dialog.dismiss();
                    if (isFinishing() || isDestroyed()) return;
                    if (verifiedApk == null) {
                        Toast.makeText(this, getString(R.string.update_failed, error != null ? error : "unknown error"), Toast.LENGTH_LONG).show();
                        return;
                    }
                    if (!AppUpdater.canInstallPackages(this)) {
                        pendingUpdateApk = verifiedApk;
                        new AlertDialog.Builder(this)
                                .setTitle(R.string.update_permission_title)
                                .setMessage(R.string.update_permission_message)
                                .setNegativeButton(R.string.cancel, (d, w) -> pendingUpdateApk = null)
                                .setPositiveButton(R.string.open_settings, (d, w) -> {
                                    try { installPermissionLauncher.launch(AppUpdater.unknownSourcesIntent(this)); }
                                    catch (ActivityNotFoundException e) {
                                        pendingUpdateApk = null;
                                        Toast.makeText(this, getString(R.string.update_failed, e.getMessage()), Toast.LENGTH_LONG).show();
                                    }
                                })
                                .show();
                        return;
                    }
                    launchApkInstaller(verifiedApk);
                });
            });
        } catch (RuntimeException e) {
            updateBusy = false;
            if (dialog.isShowing()) dialog.dismiss();
        }
    }

    private void launchApkInstaller(File apk) {
        try {
            startActivity(AppUpdater.installApkIntent(this, apk));
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, getString(R.string.update_failed, e.getMessage()), Toast.LENGTH_LONG).show();
        }
    }

    @Override protected void onDestroy() {
        resumed = false;
        cancelPicture();
        if (connectivityManager != null && networkCallback != null) {
            try { connectivityManager.unregisterNetworkCallback(networkCallback); }
            catch (RuntimeException ignored) { }
            networkCallback = null;
        }
        handler.removeCallbacksAndMessages(null);
        usbProbeExecutor.shutdownNow();
        updateExecutor.shutdownNow();
        if (web != null) { web.stopLoading(); web.destroy(); }
        super.onDestroy();
    }
}
