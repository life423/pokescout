package app.pokescout;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The hosted Pokescout sits behind Azure's sign-in gate. A browser passes it with a cookie, but the gate
 * only gives an app a token (Easy Auth's X-ZUMO-AUTH), which must ride on every request. The WebView can't
 * add a header itself, so this fetches the page and its files for it, with the token (page scripts add it to
 * their own requests: see GateScript). Without a token the WebView loads as usual and the gate sends it to
 * sign in, which GoogleSignIn catches.
 */
final class GateSession {
    static final String HEADER = "X-ZUMO-AUTH";
    /** The gate's session lasts 8 hours (Easy Auth's default); sign in again a little before that. */
    static final long FRESH_MS = 7 * 60 * 60_000L;
    private static final int MAX_REDIRECTS = 5;

    private final SharedPreferences store;
    private final Uri server;

    GateSession(Context context, Uri server) {
        this.store = context.getSharedPreferences("gate", Context.MODE_PRIVATE);
        this.server = server;
    }

    String token() { return store.getString("token", null); }
    boolean fresh() { return token() != null && System.currentTimeMillis() - store.getLong("since", 0) < FRESH_MS; }
    void save(String token) { store.edit().putString("token", token).putLong("since", System.currentTimeMillis()).apply(); }
    void clear() { store.edit().clear().apply(); }

    boolean isServer(Uri url) {
        return url != null && server.getScheme() != null && server.getScheme().equalsIgnoreCase(url.getScheme())
            && server.getEncodedAuthority() != null && server.getEncodedAuthority().equalsIgnoreCase(url.getEncodedAuthority());
    }

    interface Expired { void signInAgain(); }

    /** A GET to the server, carrying the token; null hands the request back to the WebView. */
    WebResourceResponse fetch(WebResourceRequest request, Expired expired) {
        String token = token();
        String method = request.getMethod();
        if (token == null || !isServer(request.getUrl()) || !("GET".equals(method) || "HEAD".equals(method))) return null;
        try {
            String url = request.getUrl().toString();
            for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setRequestMethod(method);
                connection.setConnectTimeout(30_000);
                connection.setReadTimeout(60_000);
                for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                    // HttpURLConnection unzips only what it asked to be zipped.
                    if (!"Accept-Encoding".equalsIgnoreCase(header.getKey())) connection.setRequestProperty(header.getKey(), header.getValue());
                }
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) connection.setRequestProperty("Cookie", cookies);
                connection.setRequestProperty(HEADER, token);
                int status = connection.getResponseCode();
                List<String> setCookies = connection.getHeaderFields().get("Set-Cookie");
                if (setCookies != null) for (String cookie : setCookies) CookieManager.getInstance().setCookie(url, cookie);
                if (status == 401) { connection.disconnect(); expired.signInAgain(); return null; }
                if (status >= 300 && status < 400) {
                    String location = connection.getHeaderField("Location");
                    connection.disconnect();
                    if (location == null) return null;
                    Uri target = Uri.parse(new URL(new URL(url), location).toString());
                    // The gate turned the token down (it expired): it sends the request to sign in.
                    if (!isServer(target) || target.getPath() != null && target.getPath().startsWith("/.auth/")) { expired.signInAgain(); return null; }
                    url = target.toString(); // WebView can't take a redirect from here, so follow it.
                    continue;
                }
                return response(connection, status);
            }
        } catch (IOException ignored) {
            // Let the WebView try it itself, and show its own error if the network is down.
        }
        return null;
    }

    private static WebResourceResponse response(HttpURLConnection connection, int status) throws IOException {
        String type = connection.getContentType();
        String mime = type == null ? null : type.split(";")[0].trim();
        String charset = null;
        if (type != null) for (String part : type.split(";")) {
            String p = part.trim();
            if (p.toLowerCase().startsWith("charset=")) charset = p.substring(8).replace("\"", "");
        }
        Map<String, String> headers = new HashMap<>();
        for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
            String name = header.getKey();
            if (name == null || header.getValue().isEmpty()) continue;
            String lower = name.toLowerCase();
            if (lower.equals("set-cookie") || lower.equals("content-encoding") || lower.equals("content-length") || lower.equals("transfer-encoding")) continue;
            headers.put(name, String.join(", ", header.getValue()));
        }
        InputStream body = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        if (body == null) body = new java.io.ByteArrayInputStream(new byte[0]);
        String reason = connection.getResponseMessage();
        return new WebResourceResponse(mime, charset, status, reason == null || reason.isEmpty() ? "OK" : reason, headers, body);
    }
}
