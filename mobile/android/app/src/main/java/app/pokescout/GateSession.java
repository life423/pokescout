package app.pokescout;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * The hosted Pokescout sits behind Azure's sign-in gate. A browser passes it with a cookie, but the gate
 * only gives an app a token (Easy Auth's X-ZUMO-AUTH), which must ride on every request. The WebView can't
 * add a header itself, so this fetches the page and its files for it, with the token. Each page also gets a
 * script (served from here, so the site's content policy allows it) that adds the token to the page's own
 * fetch and XMLHttpRequest calls and starts a new sign-in when the gate turns the token down. Without a
 * token the WebView loads as usual and the gate sends it to sign in, which GoogleSignIn catches.
 */
final class GateSession {
    static final String HEADER = "X-ZUMO-AUTH";
    /** The gate's session lasts 8 hours (Easy Auth's default); sign in again a little before that. */
    static final long FRESH_MS = 7 * 60 * 60_000L;
    private static final int MAX_REDIRECTS = 5;
    /** Answered here, never by the server. */
    static final String SCRIPT_PATH = "/__pokescout-app/gate.js";
    /** Set by the page script: takes a renewed token without reloading the page. */
    private static final String RENEW = "__pokescoutRenew";
    private static final Pattern HEAD = Pattern.compile("<head(\\s[^>]*)?>", Pattern.CASE_INSENSITIVE);

    private final SharedPreferences store;
    private final Uri server;

    GateSession(Context context, Uri server) {
        this.store = context.getSharedPreferences("gate", Context.MODE_PRIVATE);
        this.server = server;
    }

    String token() { return store.getString("token", null); }
    boolean fresh() { return freshFor() > 0; }
    /** How long until the token should be renewed; 0 without one. */
    long freshFor() { return token() == null ? 0 : Math.max(0, store.getLong("since", 0) + FRESH_MS - System.currentTimeMillis()); }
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
        if (SCRIPT_PATH.equals(request.getUrl().getPath())) return script(token);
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
                for (String cookie : HttpHeaders.values(connection.getHeaderFields(), "Set-Cookie")) CookieManager.getInstance().setCookie(url, cookie);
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

    /**
     * Adds the token to the page's own requests to the server. A 401 from the gate (not Pokescout's own JSON
     * 401, which its sign-in page handles) means the token expired: heading for the gate's sign-in makes
     * GoogleSignIn sign in again, inside the app.
     */
    static String scriptSource(String token) {
        return "(() => {\n"
            + "  let token = " + JSONObject.quote(token) + ";\n"
            + "  const header = " + JSONObject.quote(HEADER) + ";\n"
            + "  const ours = url => { try { return new URL(url, location.href).origin === location.origin; } catch { return false; } };\n"
            + "  let renewing = false;\n"
            + "  window." + RENEW + " = next => { token = next; renewing = false; return true; };\n"
            + "  const expired = (status, type) => { if (status === 401 && !/json/.test(type || \"\") && !renewing) { renewing = true; location.assign(\"/.auth/login/google\"); } };\n"
            + "  const fetch = window.fetch;\n"
            + "  window.fetch = function (input, init) {\n"
            + "    if (!ours(input instanceof Request ? input.url : String(input))) return fetch.call(this, input, init);\n"
            + "    const request = new Request(input, init); request.headers.set(header, token);\n"
            + "    return fetch.call(this, request).then(response => { expired(response.status, response.headers.get(\"content-type\")); return response; });\n"
            + "  };\n"
            + "  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;\n"
            + "  XMLHttpRequest.prototype.open = function (method, url, ...rest) { this.toServer = ours(url); return open.call(this, method, url, ...rest); };\n"
            + "  XMLHttpRequest.prototype.send = function (body) {\n"
            + "    if (this.toServer) { this.setRequestHeader(header, token); this.addEventListener(\"loadend\", () => expired(this.status, this.getResponseHeader(\"content-type\"))); }\n"
            + "    return send.call(this, body);\n"
            + "  };\n"
            + "})();\n";
    }

    /** Hands a renewed token to the open page. Evaluates to true only where the page script is running. */
    static String renewSource(String token) {
        return "typeof window." + RENEW + " === \"function\" && window." + RENEW + "(" + JSONObject.quote(token) + ")";
    }

    private static WebResourceResponse script(String token) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/javascript", "utf-8", 200, "OK", headers,
            new ByteArrayInputStream(scriptSource(token).getBytes(StandardCharsets.UTF_8)));
    }

    /** The script goes first in the page's head, so it runs before the page's own scripts. */
    static String withScript(String html) {
        String tag = "<script src=\"" + SCRIPT_PATH + "\"></script>";
        Matcher head = HEAD.matcher(html);
        return head.find() ? html.substring(0, head.end()) + tag + html.substring(head.end()) : tag + html;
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
        if (body == null) body = new ByteArrayInputStream(new byte[0]);
        if (status == 200 && "text/html".equalsIgnoreCase(mime)) {
            ByteArrayOutputStream page = new ByteArrayOutputStream();
            try (InputStream in = body) {
                byte[] buffer = new byte[8192];
                for (int read; (read = in.read(buffer)) > 0; ) page.write(buffer, 0, read);
            }
            String html = withScript(page.toString(charset == null ? "UTF-8" : charset));
            charset = "UTF-8";
            body = new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8));
        }
        String reason = connection.getResponseMessage();
        return new WebResourceResponse(mime, charset, status, reason == null || reason.isEmpty() ? "OK" : reason, headers, body);
    }
}
