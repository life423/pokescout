package app.pokescout;

import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The hosted app sits behind Azure's sign-in gate, which sends a signed-out visitor to its own
 * Google sign-in. Google refuses that inside an app's WebView, so the app turns it into its own
 * sign-in instead: the server's app-start opens Google in the phone's browser and hands the
 * result back (see MainActivity and server/accounts/routes.ts).
 */
@CapacitorPlugin(name = "SignInRedirect")
public class SignInRedirect extends Plugin {

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        Uri server = Uri.parse(getBridge().getServerUrl() == null ? "" : getBridge().getServerUrl());
        if (server.getHost() == null || !(isGateLogin(server, url) || isGateLogin(server, googleReturn(url)))) return null;
        String start = server.buildUpon().path("/account/google/app-start").clearQuery().build().toString();
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(start));
        return true;
    }

    /** The gate's own sign-in pages on the server: /.auth/login/... */
    private static boolean isGateLogin(Uri server, Uri url) {
        String path = url == null ? null : url.getPath();
        return url != null && server.getHost().equalsIgnoreCase(url.getHost()) && path != null && path.startsWith("/.auth/login");
    }

    /** The gate usually skips its login page and sends the WebView straight to Google, returning to /.auth/login/google/callback. */
    private static Uri googleReturn(Uri url) {
        if (!"accounts.google.com".equalsIgnoreCase(url.getHost()) || url.isOpaque()) return null;
        String back = url.getQueryParameter("redirect_uri");
        return back == null ? null : Uri.parse(back);
    }
}
