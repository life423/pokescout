package app.pokescout;

final class NavigationPolicy {
    private NavigationPolicy() {}

    static boolean block(String scheme) {
        return scheme == null || !(scheme.equalsIgnoreCase("https") || scheme.equalsIgnoreCase("data")
            || scheme.equalsIgnoreCase("blob") || scheme.equalsIgnoreCase("about"));
    }
}
