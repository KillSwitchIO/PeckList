package com.pecklist.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.InetAddress;
import org.junit.Test;

public class LocalNetworkTest {

    /** A literal address: no lookup happens. */
    private static boolean local(String address) throws Exception {
        return LocalNetwork.isLocal(InetAddress.getByName(address));
    }

    @Test
    public void homeAndOfficeAddressesAreLocal() throws Exception {
        assertTrue(local("192.168.1.20"));
        assertTrue(local("10.0.0.5"));
        assertTrue(local("172.16.4.1"));
        assertTrue(local("172.31.255.254"));
        assertTrue(local("169.254.10.10"));
    }

    @Test
    public void carrierGradeNatAndTailscaleAddressesAreLocal() throws Exception {
        assertTrue(local("100.64.0.1"));
        assertTrue(local("100.127.255.254"));
        assertFalse(local("100.63.255.255"));
        assertFalse(local("100.128.0.1"));
    }

    @Test
    public void ipv6UniqueLocalAndLinkLocalAreLocal() throws Exception {
        assertTrue(local("fd12:3456:789a::1"));
        assertTrue(local("fc00::1"));
        assertTrue(local("fe80::1"));
        assertFalse(local("2001:4860:4860::8888"));
    }

    @Test
    public void theInternetAndThePhoneItselfAreNot() throws Exception {
        assertFalse(local("8.8.8.8"));
        assertFalse(local("172.32.0.1"));
        assertFalse(local("192.169.0.1"));
        assertFalse(local("127.0.0.1"));
        assertFalse(local("::1"));
        assertFalse(local("0.0.0.0"));
    }
}
