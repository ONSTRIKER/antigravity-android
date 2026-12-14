package com.agy.shell;

import android.content.Context;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.util.Locale;
import java.util.Map;

/** Runs a shell command through the bundled rish bridge, with piped-fd su fallback on rooted devices. */
public final class RishExecutor {

    private static final String[] SU_CANDIDATES = new String[]{
            "/system/bin/su",
            "/system/xbin/su",
            "/sbin/su",
            "/debug_ramdisk/su",
            "/su/bin/su"
    };

    private final Context appContext;
    private final RishLocator locator;

    public RishExecutor(Context context) {
        this.appContext = context.getApplicationContext();
        this.locator = new RishLocator(context);
    }

    /** Returns an executable su binary path on rooted devices, or null on non-root devices. */
    public static String findSuBinary() {
        for (String path : SU_CANDIDATES) {
            File f = new File(path);
            if (f.isFile() && f.canExecute()) {
                return f.getAbsolutePath();
            }
        }
        return null;
    }

    private static boolean isShizukuUnavailable(String text) {
        if (text == null) return false;
        String lower = text.toLowerCase(Locale.US);
        return lower.contains("server is not running")
                || lower.contains("shizuku")
                || lower.contains("failed to connect")
                || lower.contains("deadobjectexception")
                || lower.contains("permission denied");
    }

    /** Runs `cmd` via Shizuku rish first, falling back to Android 17 Binder-safe piped-fd su if rooted. */
    public String exec(String cmd) {
        if (cmd == null || cmd.trim().isEmpty()) {
            return "error: empty command";
        }
        File rish = locator.rishBinary();
        if (!rish.isFile() || !rish.canExecute()) {
            String suOut = tryExecViaSu(cmd);
            if (suOut != null) {
                return suOut;
            }
            if (!rish.isFile()) {
                return "error: bundled rish not found at " + rish.getAbsolutePath();
            }
            return "error: rish not executable: " + rish.getAbsolutePath()
                    + " (Shizuku may be unavailable)";
        }
        ProcessBuilder pb = new ProcessBuilder(
                rish.getAbsolutePath(),
                "-c",
                "env -u LD_LIBRARY_PATH " + cmd);
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.remove("LD_LIBRARY_PATH");
        env.put("RISH_APPLICATION_ID", appContext.getPackageName());
        pb.directory(appContext.getFilesDir());
        Process process = null;
        try {
            process = pb.start();
            try {
                if (process.getOutputStream() != null) {
                    process.getOutputStream().close();
                }
            } catch (Exception ignored) {}
            StringBuilder out = new StringBuilder();
            BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()));
            String line;
            while ((line = reader.readLine()) != null) {
                out.append(line).append('\n');
            }
            int code = process.waitFor();
            String text = out.toString().trim();
            if (code != 0 && (text.isEmpty() || isShizukuUnavailable(text))) {
                String suOut = tryExecViaSu(cmd);
                if (suOut != null) {
                    return suOut;
                }
            }
            if (code != 0 && text.isEmpty()) {
                return "error: rish exited " + code;
            }
            return text;
        } catch (Exception e) {
            String suOut = tryExecViaSu(cmd);
            if (suOut != null) {
                return suOut;
            }
            return "error: " + e.getMessage();
        } finally {
            if (process != null) {
                process.destroy();
            }
        }
    }

    /** Executes `cmd` via piped-fd su (stdin closed immediately to avoid Android 17 Binder PTY 2147483646). */
    private String tryExecViaSu(String cmd) {
        String suBin = findSuBinary();
        if (suBin == null) {
            return null;
        }
        ProcessBuilder pb = new ProcessBuilder(
                suBin,
                "-c",
                "env -u LD_LIBRARY_PATH " + cmd);
        pb.redirectErrorStream(true);
        pb.environment().remove("LD_LIBRARY_PATH");
        pb.directory(appContext.getFilesDir());
        Process process = null;
        try {
            process = pb.start();
            try {
                if (process.getOutputStream() != null) {
                    process.getOutputStream().close();
                }
            } catch (Exception ignored) {}
            StringBuilder out = new StringBuilder();
            BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()));
            String line;
            while ((line = reader.readLine()) != null) {
                out.append(line).append('\n');
            }
            int code = process.waitFor();
            if (code == 0) {
                return out.toString().trim();
            }
            return null;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (process != null) {
                process.destroy();
            }
        }
    }
}
