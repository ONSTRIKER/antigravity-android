package com.agy.runtime;

import android.content.Context;
import android.net.Network;
import android.util.Log;

import com.agy.net.DnsCollector;
import com.agy.util.AtomicFileWriter;

import java.io.File;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Materializes {@code files/etc/resolv.conf} and {@code files/etc/hosts}
 * (read by {@code language_server} via the {@code etc//resolv.conf} and
 * {@code etc//hosts} binary patches with {@code cwd = getFilesDir()}).
 *
 * On IPv4-only Wi-Fi networks (no global IPv6 default route on the active
 * Android network), gRPC-Go's {@code pick_first} balancer for voice-to-text
 * ({@code StreamAudioTranscription}) tries returned IPv6 AAAA records first and
 * immediately fails with {@code connect: network is unreachable}. Writing
 * freshly resolved IPv4 records for Google Antigravity / ASR API hosts into
 * {@code files/etc/hosts} makes Go's pure-Go resolver return reachable IPv4
 * endpoints directly while reverting cleanly on IPv6-capable cellular networks.
 */
public final class NetworkConfigWriter {

    private static final String TAG = "NetworkConfigWriter";
    private static final int MAX_V4_PER_HOST = 4;

    private static final String[] GOOGLE_GRPC_HOSTS = new String[]{
            "aicode.googleapis.com",
            "businessaicode.googleapis.com",
            "cloudcode-pa.googleapis.com",
            "daily-cloudcode-pa.googleapis.com",
            "autopush-cloudcode-pa.googleapis.com",
            "speech.googleapis.com",
            "us-speech.googleapis.com",
            "generativelanguage.googleapis.com",
            "aiplatform.googleapis.com",
            "oauth2.googleapis.com",
            "www.googleapis.com"
    };

    private static final AtomicLong GENERATION = new AtomicLong(0L);
    private static final ExecutorService HOSTS_EXECUTOR = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "AgyHostsPin");
            t.setDaemon(true);
            return t;
        }
    });

    private NetworkConfigWriter() {
    }

    public static void write(Context appContext) {
        final Context ctx = appContext.getApplicationContext();
        final File etc = new File(ctx.getFilesDir(), "etc");
        if (!etc.exists() && !etc.mkdirs()) {
            Log.w(TAG, "cannot create " + etc);
            return;
        }

        final boolean hasIpv6 = DnsCollector.hasActiveIpv6DefaultRoute(ctx);
        StringBuilder resolv = new StringBuilder();
        resolv.append("options timeout:2 attempts:2\n");
        for (String ip : DnsCollector.collectDnsServers(ctx)) {
            resolv.append("nameserver ").append(ip).append('\n');
        }
        AtomicFileWriter.writeText(new File(etc, "resolv.conf"), resolv.toString());

        final long gen = GENERATION.incrementAndGet();
        final String baseHosts = hasIpv6
                ? "127.0.0.1 localhost\n::1 ip6-localhost\n"
                : "127.0.0.1 localhost\n";
        AtomicFileWriter.writeText(new File(etc, "hosts"), baseHosts);

        if (hasIpv6) {
            Log.i(TAG, "active network has IPv6 default route; using clean hosts");
            return;
        }

        Log.i(TAG, "active network is IPv4-only; pinning IPv4 endpoints in etc/hosts");
        HOSTS_EXECUTOR.execute(new Runnable() {
            @Override
            public void run() {
                if (GENERATION.get() != gen) {
                    return;
                }
                int count = writeIpv4PinnedHosts(ctx, etc, gen);
                if (count == 0 && GENERATION.get() == gen) {
                    try {
                        Thread.sleep(2500L);
                    } catch (InterruptedException ignored) {
                        return;
                    }
                    if (GENERATION.get() == gen && !DnsCollector.hasActiveIpv6DefaultRoute(ctx)) {
                        writeIpv4PinnedHosts(ctx, etc, gen);
                    }
                }
            }
        });
    }

    private static int writeIpv4PinnedHosts(Context ctx, File etc, long gen) {
        Network active = DnsCollector.getActiveNetwork(ctx);
        Map<String, List<String>> resolved = new LinkedHashMap<>();
        for (String host : GOOGLE_GRPC_HOSTS) {
            if (GENERATION.get() != gen) {
                return 0;
            }
            List<String> v4s = resolveIpv4(active, host);
            if (!v4s.isEmpty()) {
                resolved.put(host, v4s);
            }
        }
        if (resolved.isEmpty() || GENERATION.get() != gen) {
            return 0;
        }
        StringBuilder sb = new StringBuilder();
        sb.append("127.0.0.1 localhost\n");
        for (Map.Entry<String, List<String>> entry : resolved.entrySet()) {
            String host = entry.getKey();
            for (String ip : entry.getValue()) {
                sb.append(ip).append(' ').append(host).append('\n');
            }
        }
        AtomicFileWriter.writeText(new File(etc, "hosts"), sb.toString());
        Log.i(TAG, "pinned IPv4 hosts for " + resolved.size() + " Google API endpoints");
        return resolved.size();
    }

    private static List<String> resolveIpv4(Network active, String host) {
        List<String> out = new ArrayList<>();
        try {
            InetAddress[] addrs = (active != null)
                    ? active.getAllByName(host)
                    : InetAddress.getAllByName(host);
            if (addrs != null) {
                for (InetAddress addr : addrs) {
                    if (addr instanceof Inet4Address) {
                        String ip = addr.getHostAddress();
                        if (ip != null && !ip.isEmpty() && !out.contains(ip)) {
                            out.add(ip);
                            if (out.size() >= MAX_V4_PER_HOST) {
                                break;
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return out;
    }
}
