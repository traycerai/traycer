package com.traycer.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * Which hosts a host page view's proxy carries to the computer: the ones the
 * view sends through it, and nothing else.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 26)
public class HostPageProxyTest {
    @Test
    public void carriesTheUnspecifiedHostsAServerPrints() {
        assertTrue(HostPageProxy.PROXIED_HOST_RULES.contains("0.0.0.0"));
        assertTrue(HostPageProxy.PROXIED_HOST_RULES.contains("[::]"));
        assertTrue(new HostPageProxy.Target("0.0.0.0", 8000).isLoopback());
        assertTrue(new HostPageProxy.Target("[::]", 8000).isLoopback());
    }

    @Test
    public void admitsEveryHostTheViewSendsThroughIt() {
        for (String rule : HostPageProxy.PROXIED_HOST_RULES) {
            String host = rule.startsWith("*.") ? "app" + rule.substring(1) : rule;
            assertTrue(rule, new HostPageProxy.Target(host, 80).isLoopback());
        }
    }

    @Test
    public void refusesEveryOtherHost() {
        String[] hosts = {
            "0.0.0.1", "[::2]", "example.com", "localhost.example.com", "10.0.2.2",
        };
        for (String host : hosts) {
            assertFalse(host, new HostPageProxy.Target(host, 80).isLoopback());
        }
    }
}
