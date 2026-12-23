package app.pokescout;

import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Signs in inside the app, never in the browser: Google's own account sheet on the phone gives an ID token,
 * which gets the app past both locks. The Azure sign-in gate takes it at /.auth/login/google and answers
 * with its token (kept by GateSession), and Pokescout's owner-only sign-in takes it at
 * /account/google/app-sign-in and sets its session cookie.
 *
 * Whenever the WebView heads for a Google sign-in page (the gate's, or the web app's own sign-in button),
 * this stops it and signs in here instead.
 */
@CapacitorPlugin(name = "GoogleSignIn")
public class GoogleSignIn extends Plugin {
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private Uri server;
    private GateSession gate;
    /** Signs in again before the gate's token runs out while the app stays open. */
    private final Handler clock = new Handler(Looper.getMainLooper());
    private final Runnable renew = this::renewQuietly;
    private boolean busy;
    /** Only the gate's token is being renewed: the open page, and any photos on it, stay. */
    private boolean quiet;
    /** After a refused account, show the account list instead of picking the last one again. */
    private boolean chooseAccount;

    @Override
    public void load() {
        server = Uri.parse(getBridge().getServerUrl());
        gate = new GateSession(getContext(), server);
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url == null || !(gate.isServer(Uri.parse(url)) || url.startsWith(getBridge().getErrorUrl()))) return;
                view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long requestId) {
                        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).pageReady();
                    }
                });
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse launcher = launcherAsset(request);
                if (launcher != null) return launcher;
                WebResourceResponse response = gate.fetch(request, () -> getActivity().runOnUiThread(() -> signIn(!request.isForMainFrame())));
                return response != null ? response : super.shouldInterceptRequest(view, request);
            }
        });
    }

    private WebResourceResponse launcherAsset(WebResourceRequest request) {
        if (!"GET".equals(request.getMethod())) return null;
        Uri url = request.getUrl(), local = Uri.parse(getBridge().getErrorUrl());
        String file = NavigationPolicy.launcherAsset(url.getScheme(), url.getEncodedAuthority(), url.getPath(), local.getScheme(), local.getEncodedAuthority());
        if (file == null || url.getQuery() != null || url.getFragment() != null) return null;
        try {
            String type = file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : "image/png";
            return new WebResourceResponse(type, file.endsWith(".png") ? null : "utf-8", getContext().getAssets().open("public/" + file));
        } catch (IOException ignored) { return null; }
    }

    @Override
    protected void handleOnResume() {
        if (gate.token() != null && !gate.fresh()) renewQuietly();
        else scheduleRenewal();
    }

    @Override
    protected void handleOnPause() {
        clock.removeCallbacks(renew);
    }

    private void scheduleRenewal() {
        clock.removeCallbacks(renew);
        long left = gate.freshFor();
        if (left > 0) clock.postDelayed(renew, left);
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        boolean google = "accounts.google.com".equalsIgnoreCase(url.getHost());
        if (google || isGateLogin(url)) {
            // The page heads for the gate's own sign-in when its token runs out mid-use; a page that never loaded has no script to renew.
            if (google || gate.token() == null) signIn(); else renewQuietly();
            return true;
        }
        // Returning null delegates external links to Capacitor, which launches
        // ACTION_VIEW in the device browser. Keep secure pages in this WebView
        // and refuse schemes that would hand control to another app.
        return NavigationPolicy.block(url.getScheme());
    }

    private boolean isGateLogin(Uri url) {
        return gate.isServer(url) && url.getPath() != null && url.getPath().startsWith("/.auth/login");
    }

    private void signIn() { signIn(false); }
    private void renewQuietly() { signIn(true); }

    private void signIn(boolean keepPage) {
        if (busy) {
            if (!keepPage) quiet = false; // Someone is waiting on the sign-in page itself, so load the app when it finishes.
            return;
        }
        busy = true;
        quiet = keepPage;
        // The account that signed in before is picked without asking (a renewal shows no list);
        // with none yet, or after a refused account, Google's list of the phone's accounts opens.
        ask(!chooseAccount);
    }

    private void ask(boolean returning) {
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        GetGoogleIdOption option = new GetGoogleIdOption.Builder()
            .setServerClientId(getConfig().getString("serverClientId"))
            .setFilterByAuthorizedAccounts(returning)
            .setAutoSelectEnabled(returning)
            .setNonce(Base64.encodeToString(random, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING))
            .build();
        GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
        CredentialManager.create(getContext()).getCredentialAsync(getActivity(), request, new CancellationSignal(), work,
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse result) {
                    Credential credential = result.getCredential();
                    if (credential instanceof CustomCredential && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                        finish(GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken());
                    } else failed("failed");
                }

                @Override
                public void onError(@NonNull GetCredentialException error) {
                    if (returning && error instanceof NoCredentialException) { getActivity().runOnUiThread(() -> ask(false)); return; }
                    failed(error instanceof GetCredentialCancellationException ? "cancelled" : "failed");
                }
            });
    }

    /** Runs on the work thread: both locks, then the app. */
    private void finish(String idToken) {
        try {
            JSONObject gateBody = new JSONObject().put("id_token", idToken);
            Reply gateReply = post("/.auth/login/google", gateBody, null);
            // Locally there is no gate, and the address is not found.
            String token = gateReply.status == 404 ? null : new JSONObject(gateReply.body).getString("authenticationToken");
            Reply app = post("/account/google/app-sign-in", new JSONObject().put("idToken", idToken), token);
            if (app.status == 403) { chooseAccount = true; failed("private"); return; }
            if (app.status != 200) { failed("failed"); return; }
            if (token != null) gate.save(token); else gate.clear();
            chooseAccount = false;
            CookieManager.getInstance().flush();
            getActivity().runOnUiThread(() -> {
                busy = false;
                scheduleRenewal();
                WebView view = getBridge().getWebView();
                String home = server.buildUpon().path("/").clearQuery().build().toString();
                if (!quiet || token == null) { view.loadUrl(home); return; }
                view.evaluateJavascript(GateSession.renewSource(token), kept -> { if (!"true".equals(kept)) view.loadUrl(home); });
            });
        } catch (IOException | JSONException error) {
            failed("failed");
        }
    }

    private void failed(String reason) {
        getActivity().runOnUiThread(() -> {
            busy = false;
            WebView view = getBridge().getWebView();
            String problem = getBridge().getErrorUrl() + "?signin=" + reason, token = gate.token();
            if (!quiet || token == null || "private".equals(reason)) { view.loadUrl(problem); return; }
            // A renewal that didn't work (no signal, or dismissed) keeps the page; its next request asks again.
            view.evaluateJavascript(GateSession.renewSource(token), kept -> { if (!"true".equals(kept)) view.loadUrl(problem); });
        });
    }

    private static final class Reply {
        final int status; final String body;
        Reply(int status, String body) { this.status = status; this.body = body; }
    }

    private Reply post(String path, JSONObject body, String gateToken) throws IOException {
        String url = server.buildUpon().path(path).clearQuery().build().toString();
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(30_000);
        connection.setReadTimeout(30_000);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        // The gate refuses a signed-in POST without a same-origin Referer.
        connection.setRequestProperty("Referer", server.buildUpon().path("/").clearQuery().build().toString());
        String cookies = CookieManager.getInstance().getCookie(url);
        if (cookies != null) connection.setRequestProperty("Cookie", cookies);
        if (gateToken != null) connection.setRequestProperty(GateSession.HEADER, gateToken);
        try (OutputStream out = connection.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
        int status = connection.getResponseCode();
        List<String> setCookies = HttpHeaders.values(connection.getHeaderFields(), "Set-Cookie");
        for (String cookie : setCookies) CookieManager.getInstance().setCookie(url, cookie);
        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        ByteArrayOutputStream text = new ByteArrayOutputStream();
        if (stream != null) try (InputStream in = stream) {
            byte[] buffer = new byte[8192];
            for (int read; (read = in.read(buffer)) > 0; ) text.write(buffer, 0, read);
        }
        return new Reply(status, text.toString("UTF-8"));
    }
}
