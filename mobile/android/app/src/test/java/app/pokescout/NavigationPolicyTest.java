package app.pokescout;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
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

    @Test public void offlineAssetsAreLimitedToTheLocalOriginAndKnownFiles() {
        assertEquals("launcher.css", NavigationPolicy.launcherAsset("https", "app.pokescout", "/launcher.css", "https", "app.pokescout"));
        assertEquals("launcher.js", NavigationPolicy.launcherAsset("https", "app.pokescout", "/launcher.js", "https", "app.pokescout"));
        assertNull(NavigationPolicy.launcherAsset("https", "example.com", "/launcher.css", "https", "app.pokescout"));
        assertNull(NavigationPolicy.launcherAsset("https", "app.pokescout:444", "/launcher.css", "https", "app.pokescout"));
        assertNull(NavigationPolicy.launcherAsset("https", "app.pokescout", "/../launcher.css", "https", "app.pokescout"));
        assertNull(NavigationPolicy.launcherAsset("https", "app.pokescout", "/config.json", "https", "app.pokescout"));
    }
}
