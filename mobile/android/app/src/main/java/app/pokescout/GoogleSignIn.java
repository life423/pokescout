package app.pokescout;

import android.net.Uri;
import android.os.CancellationSignal;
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
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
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
import java.util.Collections;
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
    private ScriptHandler script;
    private boolean busy;
    /** After a refused account, show the account list instead of picking the last one again. */
    private boolean chooseAccount;

    @Override
    public void load() {
        server = Uri.parse(getBridge().getServerUrl());
        gate = new GateSession(getContext(), server);
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse response = gate.fetch(request, () -> getActivity().runOnUiThread(GoogleSignIn.this::signIn));
                return response != null ? response : super.shouldInterceptRequest(view, request);
            }
        });
        installScript();
    }

    @Override
    protected void handleOnResume() {
        if (gate.token() != null && !gate.fresh()) signIn();
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        boolean google = "accounts.google.com".equalsIgnoreCase(url.getHost());
        if (!google && !isGateLogin(url)) return null;
        signIn();
        return true;
    }

    private boolean isGateLogin(Uri url) {
        return gate.isServer(url) && url.getPath() != null && url.getPath().startsWith("/.auth/login");
    }

    private void signIn() {
        if (busy) return;
        busy = true;
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        GetGoogleIdOption option = new GetGoogleIdOption.Builder()
            .setServerClientId(getConfig().getString("serverClientId"))
            .setFilterByAuthorizedAccounts(false)
            .setAutoSelectEnabled(!chooseAccount)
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
                installScript();
                getBridge().getWebView().loadUrl(server.buildUpon().path("/").clearQuery().build().toString());
            });
        } catch (IOException | JSONException error) {
            failed("failed");
        }
    }

    private void failed(String reason) {
        getActivity().runOnUiThread(() -> {
            busy = false;
            getBridge().getWebView().loadUrl(getBridge().getErrorUrl() + "?signin=" + reason);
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
        List<String> setCookies = connection.getHeaderFields().getOrDefault("Set-Cookie", Collections.emptyList());
        for (String cookie : setCookies) CookieManager.getInstance().setCookie(url, cookie);
        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        ByteArrayOutputStream text = new ByteArrayOutputStream();
        if (stream != null) try (InputStream in = stream) {
            byte[] buffer = new byte[8192];
            for (int read; (read = in.read(buffer)) > 0; ) text.write(buffer, 0, read);
        }
        return new Reply(status, text.toString("UTF-8"));
    }

    /**
     * The page's own requests (fetch and XMLHttpRequest, POSTs included) carry the gate's token too.
     * Only on the server's pages, and only to the server.
     */
    private void installScript() {
        if (script != null) { script.remove(); script = null; }
        String token = gate.token();
        if (token == null || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        String origin = server.getScheme() + "://" + server.getEncodedAuthority();
        String code = "(() => {\n"
            + "  const token = " + JSONObject.quote(token) + ", header = " + JSONObject.quote(GateSession.HEADER) + ";\n"
            + "  const ours = url => { try { return new URL(url, location.href).origin === location.origin; } catch { return false; } };\n"
            + "  const fetch = window.fetch;\n"
            + "  window.fetch = function (input, init) {\n"
            + "    if (!ours(input instanceof Request ? input.url : String(input))) return fetch.call(this, input, init);\n"
            + "    const request = new Request(input, init); request.headers.set(header, token);\n"
            + "    return fetch.call(this, request);\n"
            + "  };\n"
            + "  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;\n"
            + "  XMLHttpRequest.prototype.open = function (method, url, ...rest) { this.toServer = ours(url); return open.call(this, method, url, ...rest); };\n"
            + "  XMLHttpRequest.prototype.send = function (body) { if (this.toServer) this.setRequestHeader(header, token); return send.call(this, body); };\n"
            + "})();";
        script = WebViewCompat.addDocumentStartJavaScript(getBridge().getWebView(), code, Collections.singleton(origin));
    }
}
