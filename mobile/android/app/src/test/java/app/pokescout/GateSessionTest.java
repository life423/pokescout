package app.pokescout;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class GateSessionTest {
    private static final String TAG = "<script src=\"" + GateSession.SCRIPT_PATH + "\"></script>";

    @Test
    public void theTokenScriptGoesFirstInTheHeadSoItRunsBeforeThePagesOwnScripts() {
        assertEquals("<!DOCTYPE html><html><HEAD lang=\"en\">" + TAG + "<script type=\"module\" src=\"/a.js\"></script></head></html>",
            GateSession.withScript("<!DOCTYPE html><html><HEAD lang=\"en\"><script type=\"module\" src=\"/a.js\"></script></head></html>"));
    }

    @Test
    public void aPageWithoutAHeadStillGetsTheScriptFirst() {
        assertEquals(TAG + "<p>hi</p>", GateSession.withScript("<p>hi</p>"));
    }

    @Test
    public void aHeaderElementIsNotTheHead() {
        assertEquals("<header></header><head>" + TAG + "</head>", GateSession.withScript("<header></header><head></head>"));
    }
}
