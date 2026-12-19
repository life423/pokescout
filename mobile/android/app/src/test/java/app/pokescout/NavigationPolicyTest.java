package app.pokescout;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public class NavigationPolicyTest {
    @Test public void securePagesStayInTheWebViewAndAppHandoffsAreBlocked() {
        assertFalse(NavigationPolicy.block("https"));
        assertFalse(NavigationPolicy.block("HTTPS"));
        assertFalse(NavigationPolicy.block("blob"));
        assertTrue(NavigationPolicy.block("intent"));
        assertTrue(NavigationPolicy.block("mailto"));
        assertTrue(NavigationPolicy.block("http"));
        assertTrue(NavigationPolicy.block(null));
    }
}
