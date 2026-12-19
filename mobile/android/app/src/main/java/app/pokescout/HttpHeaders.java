package app.pokescout;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** HTTP field names are case-insensitive; Set-Cookie values must stay separate. */
final class HttpHeaders {
    private HttpHeaders() {}

    static List<String> values(Map<String, List<String>> fields, String name) {
        List<String> result = new ArrayList<>();
        for (Map.Entry<String, List<String>> field : fields.entrySet()) {
            if (field.getKey() != null && field.getKey().equalsIgnoreCase(name) && field.getValue() != null)
                result.addAll(field.getValue());
        }
        return result;
    }
}
