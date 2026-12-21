// Android's WebView paints a grey placeholder (with a play icon) in a <video> until its first frame
// arrives, which shows as a grey flash each time the camera opens. A transparent poster removes the
// placeholder, and the video stays hidden until it is actually playing, so the dark overlay shows instead.
export const BLANK_POSTER = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
