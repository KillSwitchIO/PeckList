package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.content.Context;
import androidx.test.core.app.ApplicationProvider;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * A client certificate goes only to the host it was picked for. One remembered pick used to answer
 * any host that asked: a page the server sent the WebView on to, or an address a request of the
 * app's own was redirected to, was told who the person is (2026-12-24 review).
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ClientCertTest {

    private Context context;

    @Before
    public void fresh() {
        context = ApplicationProvider.getApplicationContext();
        context.getSharedPreferences("pecklist.clientcert", Context.MODE_PRIVATE).edit().clear().commit();
        ServerChoice.set(context, "https://tasks.example.com");
    }

    @Test
    public void aPickIsForItsHostAndPortOnly() {
        ClientCert.remember(context, "tasks.example.com", 443, "mine");
        assertEquals("mine", ClientCert.alias(context, "tasks.example.com", 443));
        // No port given is 443, and a host's case does not matter.
        assertEquals("mine", ClientCert.alias(context, "Tasks.Example.com", -1));
        assertNull(ClientCert.alias(context, "elsewhere.example.net", 443));
        assertNull(ClientCert.alias(context, "tasks.example.com", 8443));
    }

    @Test
    public void aPickFromBeforeMovesToTheServerAndNowhereElse() {
        context.getSharedPreferences("pecklist.clientcert", Context.MODE_PRIVATE).edit().putString("alias", "old").commit();
        assertNull(ClientCert.alias(context, "elsewhere.example.net", 443));
        assertEquals("old", ClientCert.alias(context, "tasks.example.com", 443));
        // Moved, not copied: it answers for the server alone from then on.
        assertNull(ClientCert.alias(context, "elsewhere.example.net", 443));
        assertEquals("old", ClientCert.alias(context, "tasks.example.com", 443));
    }

    @Test
    public void movingToAnotherServerKeepsOnlyThePickMadeForIt() {
        ClientCert.remember(context, "tasks.example.com", 443, "mine");
        ClientCert.remember(context, "new.example.org", 8443, "other");
        ClientCert.forgetAllBut(context, "https://new.example.org:8443");
        assertNull(ClientCert.alias(context, "tasks.example.com", 443));
        assertEquals("other", ClientCert.alias(context, "new.example.org", 8443));
        ClientCert.forget(context);
        assertNull(ClientCert.alias(context, "new.example.org", 8443));
    }
}
