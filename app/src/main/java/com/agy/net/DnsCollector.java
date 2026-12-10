package com.agy.net;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.IpPrefix;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.RouteInfo;
import android.util.Log;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;

/**
 * Collects DNS servers from the active Android network (falling back to all
 * networks and public resolvers only when the active network reports none).
 * Drops unreachable IPv6 DNS servers whenever the active network has no global
 * IPv6 default route, and exposes {@link #hasActiveIpv6DefaultRoute(Context)}
 * so {@code NetworkConfigWriter} can pin IPv4 entries for gRPC voice/API hosts
 * on IPv4-only Wi-Fi networks.
 */
public final class DnsCollector {

    private static final String TAG = "DnsCollector";

    private DnsCollector() {
    }

    public static Network getActiveNetwork(Context context) {
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            return cm != null ? cm.getActiveNetwork() : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * Returns true iff the active Android default network has both a global
     * (non-link-local, non-loopback) IPv6 address and an IPv6 default route.
     */
    public static boolean hasActiveIpv6DefaultRoute(Context context) {
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) {
                return false;
            }
            Network active = cm.getActiveNetwork();
            if (active == null) {
                return false;
            }
            LinkProperties link = cm.getLinkProperties(active);
            if (link == null) {
                return false;
            }
            boolean hasGlobalV6 = false;
            for (LinkAddress la : link.getLinkAddresses()) {
                if (la == null) {
                    continue;
                }
                InetAddress addr = la.getAddress();
                if (addr instanceof Inet6Address
                        && !addr.isLoopbackAddress()
                        && !addr.isLinkLocalAddress()
                        && !addr.isAnyLocalAddress()) {
                    hasGlobalV6 = true;
                    break;
                }
            }
            if (!hasGlobalV6) {
                return false;
            }
            for (RouteInfo route : link.getRoutes()) {
                if (route == null || !route.isDefaultRoute()) {
                    continue;
                }
                IpPrefix dest = route.getDestination();
                if (dest != null && dest.getAddress() instanceof Inet6Address) {
                    return true;
                }
                InetAddress gw = route.getGateway();
                if (gw instanceof Inet6Address) {
                    return true;
                }
            }
        } catch (SecurityException e) {
            Log.w(TAG, "ACCESS_NETWORK_STATE missing while checking IPv6 route");
        } catch (Throwable t) {
            Log.w(TAG, "IPv6 route check failed: " + t.getMessage());
        }
        return false;
    }

    public static List<String> collectDnsServers(Context context) {
        List<String> ipv4 = new ArrayList<>();
        List<String> ipv6 = new ArrayList<>();
        boolean allowIpv6 = hasActiveIpv6DefaultRoute(context);
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    addDns(ipv4, ipv6, cm.getLinkProperties(active));
                }
                // Only fall back to secondary networks when the active network reported no DNS servers,
                // preventing unreachable cellular IPv6 DNS servers from polluting Wi-Fi resolv.conf.
                if (ipv4.isEmpty() && ipv6.isEmpty()) {
                    for (Network network : cm.getAllNetworks()) {
                        addDns(ipv4, ipv6, cm.getLinkProperties(network));
                    }
                }
            }
        } catch (SecurityException e) {
            Log.w(TAG, "ACCESS_NETWORK_STATE missing; using fallback DNS", e);
        } catch (Exception e) {
            Log.w(TAG, "DNS discovery failed", e);
        }
        List<String> servers = new ArrayList<>(ipv4.size() + ipv6.size());
        servers.addAll(ipv4);
        if (allowIpv6 || ipv4.isEmpty()) {
            servers.addAll(ipv6);
        }
        if (servers.isEmpty()) {
            servers.add("1.1.1.1");
            servers.add("8.8.8.8");
        }
        return servers;
    }

    private static void addDns(List<String> ipv4, List<String> ipv6, LinkProperties link) {
        if (link == null) {
            return;
        }
        for (InetAddress addr : link.getDnsServers()) {
            if (addr == null) {
                continue;
            }
            String ip = addr.getHostAddress();
            if (ip == null || ip.isEmpty() || ip.indexOf('%') >= 0) {
                continue;
            }
            if (addr instanceof Inet4Address) {
                if (!ipv4.contains(ip)) {
                    ipv4.add(ip);
                }
            } else if (addr instanceof Inet6Address) {
                if (!ipv6.contains(ip)) {
                    ipv6.add(ip);
                }
            }
        }
    }
}
