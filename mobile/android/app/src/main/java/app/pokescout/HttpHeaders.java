package app.pokescout;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** HTTP field names are case-insensitive; Set-Cookie values must stay separate. */
final class HttpHeaders {
    private HttpHeaders() {}

    /** Whether the WebView's own request header goes on to the server. HttpURLConnection unzips only what it asked
     * to be zipped. "Not changed" (304) can't be handed back to the WebView: it would ask again without the
     * token and land on Google's sign-in, so the server is never asked whether a saved file is current. */
    static boolean passedOn(String name) {
        return !("Accept-Encoding".equalsIgnoreCase(name) || "If-None-Match".equalsIgnoreCase(name) || "If-Modified-Since".equalsIgnoreCase(name));
    }

    static List<String> values(Map<String, List<String>> fields, String name) {
        List<String> result = new ArrayList<>();
        for (Map.Entry<String, List<String>> field : fields.entrySet()) {
            if (field.getKey() != null && field.getKey().equalsIgnoreCase(name) && field.getValue() != null)
                result.addAll(field.getValue());
        }
        return result;
    }
}
