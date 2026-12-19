package app.pokescout;

import static org.junit.Assert.assertEquals;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class HttpHeadersTest {
    @Test public void cookieHeadersIgnoreCaseAndKeepIndividualCookies() {
        Map<String, List<String>> headers = new LinkedHashMap<>();
        headers.put(null, Arrays.asList("HTTP/1.1 200 OK"));
        headers.put("set-cookie", Arrays.asList("one=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT"));
        headers.put("Set-Cookie", Arrays.asList("two=2"));
        assertEquals(Arrays.asList("one=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT", "two=2"), HttpHeaders.values(headers, "SET-COOKIE"));
    }
}
