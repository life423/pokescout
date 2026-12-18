package app.pokescout;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.util.HostMask;

/**
 * Google refuses sign-in inside an app's WebView, so the app opens it in the phone's browser.
 * When it finishes, the server sends the browser to pokescout://signin with a one-time code,
 * and this hands that code to the server inside the app's WebView, which holds the cookie the
 * code is bound to.
 */
public class MainActivity extends BridgeActivity {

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
        // Only a server the app already opens inside itself may finish a sign-in.
        String host = origin.getHost();
        if (!"https".equals(origin.getScheme()) || host == null ||
            !HostMask.Parser.parse(getBridge().getConfig().getAllowNavigation()).matches(host)) return;
        Uri.Builder finish = new Uri.Builder().scheme("https").encodedAuthority(origin.getEncodedAuthority())
            .path("/account/google/app-finish");
        String outcome = link.getQueryParameter("outcome"), code = link.getQueryParameter("code");
        if (outcome != null) finish.appendQueryParameter("outcome", outcome);
        if (code != null) finish.appendQueryParameter("code", code);
        String url = finish.build().toString();
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(url));
        intent.setData(null);
    }
}
