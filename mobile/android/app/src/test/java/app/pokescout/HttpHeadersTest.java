package app.pokescout;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class HttpHeadersTest {
    @Test public void aReloadNeverAsksWhetherASavedFileIsCurrent() {
        assertFalse(HttpHeaders.passedOn("If-None-Match"));
        assertFalse(HttpHeaders.passedOn("if-modified-since"));
        assertFalse(HttpHeaders.passedOn("accept-encoding"));
        assertTrue(HttpHeaders.passedOn("Accept"));
        assertTrue(HttpHeaders.passedOn("Range"));
    }

    @Test public void cookieHeadersIgnoreCaseAndKeepIndividualCookies() {
        Map<String, List<String>> headers = new LinkedHashMap<>();
        headers.put(null, Arrays.asList("HTTP/1.1 200 OK"));
        headers.put("set-cookie", Arrays.asList("one=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT"));
        headers.put("Set-Cookie", Arrays.asList("two=2"));
        assertEquals(Arrays.asList("one=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT", "two=2"), HttpHeaders.values(headers, "SET-COOKIE"));
    }
}
