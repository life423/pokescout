package app.pokescout;

import android.os.Bundle;
import android.webkit.CookieManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GoogleSignIn.class);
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
}
