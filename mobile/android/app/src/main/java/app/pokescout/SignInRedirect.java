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
        String path = url.getPath();
        if (server.getHost() == null || !server.getHost().equalsIgnoreCase(url.getHost()) || path == null || !path.startsWith("/.auth/login")) return null;
        String start = server.buildUpon().path("/account/google/app-start").clearQuery().build().toString();
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(start));
        return true;
    }
}
