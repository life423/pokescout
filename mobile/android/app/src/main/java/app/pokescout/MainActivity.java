package app.pokescout;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Button;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private View loading;
    private int statusBarColor, navigationBarColor;
    private final Handler loadingClock = new Handler(Looper.getMainLooper());

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GoogleSignIn.class);
        super.onCreate(savedInstanceState);
        showLoading();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { goBack(); }
        });
    }

    /** The page closes what's open or goes back a page (client/src/back.ts). With nothing left to go
     * back to, the app moves to the background instead of closing, so it reopens where it was. */
    private void goBack() {
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web == null || loading != null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("window.__pokescoutBack ? window.__pokescoutBack() : null", answer -> {
            if ("true".equals(answer)) return;
            // Terms and Privacy are plain pages without the app's own Back.
            if (!"false".equals(answer) && web.canGoBack()) web.goBack(); else moveTaskToBack(true);
        });
    }

    /** The hosted app may need time to wake. Keep a clear native status on
     * screen until the first page (or the local error page) finishes loading. */
    private void showLoading() {
        statusBarColor = getWindow().getStatusBarColor();
        navigationBarColor = getWindow().getNavigationBarColor();
        getWindow().setStatusBarColor(Color.rgb(11, 13, 24));
        getWindow().setNavigationBarColor(Color.rgb(11, 13, 24));
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(Color.rgb(11, 13, 24));
        overlay.setClickable(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        int pad = dp(28);
        content.setPadding(pad, pad, pad, pad);
        TextView mark = new TextView(this);
        mark.setText("●"); mark.setTextColor(Color.rgb(245, 243, 255)); mark.setTextSize(15);
        mark.setGravity(Gravity.CENTER);
        GradientDrawable circle = new GradientDrawable(); circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.TRANSPARENT); circle.setStroke(dp(2), Color.rgb(130, 231, 217));
        mark.setBackground(circle);
        content.addView(mark, new LinearLayout.LayoutParams(dp(64), dp(64)));
        TextView title = label("Pokescout", 25, Color.rgb(245, 243, 255));
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams titleLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLayout.topMargin = dp(20); content.addView(title, titleLayout);
        TextView status = label("Opening Pokescout…", 16, Color.rgb(224, 228, 242));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout.LayoutParams statusLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusLayout.topMargin = dp(22); content.addView(status, statusLayout);
        TextView hint = label("This may take a moment.", 14, Color.rgb(196, 200, 219));
        content.addView(hint);
        Button retry = new Button(this);
        retry.setText("Try again"); retry.setTextColor(Color.rgb(11, 13, 24)); retry.setAllCaps(false);
        retry.setMinHeight(dp(48)); retry.setPadding(dp(24), 0, dp(24), 0);
        GradientDrawable retryBackground = new GradientDrawable(); retryBackground.setColor(Color.rgb(140, 223, 244));
        retryBackground.setCornerRadius(dp(10)); retry.setBackground(retryBackground);
        LinearLayout.LayoutParams retryLayout = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48));
        retryLayout.topMargin = dp(20); content.addView(retry, retryLayout); retry.setVisibility(View.GONE);
        retry.setOnClickListener(v -> { retry.setVisibility(View.GONE); hint.setText("This may take a moment.");
            getBridge().getWebView().reload(); loadingClock.postDelayed(() -> { if (loading != null) {
                hint.setText("Taking longer than expected."); retry.setVisibility(View.VISIBLE);
            } }, 30_000); });
        loadingClock.postDelayed(() -> { if (loading != null) {
            hint.setText("Taking longer than expected."); retry.setVisibility(View.VISIBLE);
        } }, 30_000);
        overlay.addView(content, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        loading = overlay;
        addContentView(overlay, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private TextView label(String text, int size, int color) {
        TextView view = new TextView(this); view.setText(text); view.setTextSize(size); view.setTextColor(color); view.setGravity(Gravity.CENTER); return view;
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    void pageReady() {
        if (loading == null) return;
        loadingClock.removeCallbacksAndMessages(null);
        ViewGroup parent = (ViewGroup) loading.getParent();
        if (parent != null) parent.removeView(loading);
        loading = null;
        getWindow().setStatusBarColor(statusBarColor);
        getWindow().setNavigationBarColor(navigationBarColor);
    }

    @Override
    public void onDestroy() {
        loadingClock.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    /**
     * The WebView writes cookies to disk only every so often, so an app closed soon after
     * signing in lost its session. Saving them whenever the app leaves the screen keeps it.
     */
    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
