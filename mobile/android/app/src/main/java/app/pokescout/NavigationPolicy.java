package app.pokescout;

final class NavigationPolicy {
    private NavigationPolicy() {}

    static boolean block(String scheme) {
        return scheme == null || !(scheme.equalsIgnoreCase("https") || scheme.equalsIgnoreCase("data")
            || scheme.equalsIgnoreCase("blob") || scheme.equalsIgnoreCase("about"));
    }

    /** Only the bundled error page's own fixed assets can use the local
     * launcher asset handler; remote origins and arbitrary paths cannot. */
    static String launcherAsset(String scheme, String host, String path, String localScheme, String localHost) {
        if (scheme == null || host == null || localScheme == null || localHost == null ||
            !scheme.equalsIgnoreCase(localScheme) || !host.equalsIgnoreCase(localHost)) return null;
        if ("/launcher.css".equals(path) || "/launcher.js".equals(path) || "/config.js".equals(path) || "/pokeball.png".equals(path))
            return path.substring(1);
        return null;
    }
}
