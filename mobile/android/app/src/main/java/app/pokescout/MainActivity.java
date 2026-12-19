package app.pokescout;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import com.getcapacitor.BridgeActivity;

/**
 * Google refuses sign-in inside an app's WebView, so the app opens it in the phone's browser.
 * When it finishes, the server sends the browser to pokescout://signin with a one-time code,
 * and this hands that code to the server inside the app's WebView, which holds the cookie the
 * code is bound to.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SignInRedirect.class);
        super.onCreate(savedInstanceState);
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

    /** BridgeActivity also calls this with the launch intent once the WebView is ready. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        finishSignIn(intent);
    }

    private void finishSignIn(Intent intent) {
        Uri link = intent == null ? null : intent.getData();
        if (link == null || !"pokescout".equals(link.getScheme()) || !"signin".equals(link.getHost()) || getBridge() == null) return;
        Uri origin = Uri.parse(link.getQueryParameter("origin") == null ? "" : link.getQueryParameter("origin"));
        // Only the server the app opens may finish a sign-in.
        Uri server = Uri.parse(getBridge().getServerUrl() == null ? "" : getBridge().getServerUrl());
        if (origin.getScheme() == null || !origin.getScheme().equals(server.getScheme()) ||
            origin.getEncodedAuthority() == null || !origin.getEncodedAuthority().equalsIgnoreCase(server.getEncodedAuthority())) return;
        Uri.Builder finish = new Uri.Builder().scheme(server.getScheme()).encodedAuthority(origin.getEncodedAuthority())
            .path("/account/google/app-finish");
        String outcome = link.getQueryParameter("outcome"), code = link.getQueryParameter("code");
        if (outcome != null) finish.appendQueryParameter("outcome", outcome);
        if (code != null) finish.appendQueryParameter("code", code);
        String url = finish.build().toString();
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(url));
        intent.setData(null);
    }
}
