package com.agy.runtime;

import android.content.Context;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import android.util.Log;

import com.agy.install.EnvInstaller;
import com.agy.util.AssetUnpacker;
import com.agy.util.FileModeUtil;

import java.io.File;
import java.io.IOException;

/** Phase 1: extract + verify the core runtime and the web UI (fail-closed). */
public final class CoreInstaller {

    private static final String TAG = "CoreInstaller";

    private CoreInstaller() {
    }

    public static void installCore(RuntimeManager rm) {
        Context ctx = rm.appContext();
        File runtimeDir = rm.getRuntimeDir();
        String expectedHash = getAssetManifestHash(ctx);
        boolean upToDate = isRuntimeUpToDate(rm, expectedHash);

        if (!upToDate) {
            Log.i(TAG, "extracting assets/runtime (first launch or runtime update)");
            try {
                wipe(rm, runtimeDir);
                AssetUnpacker.unpackTree(ctx.getAssets(), RuntimePaths.RUNTIME_ASSET, runtimeDir);
            } catch (IOException e) {
                throw new IllegalStateException(
                        "cannot unpack assets/runtime into " + runtimeDir
                                + ": " + e.getMessage(), e);
            }
            FileModeUtil.recursiveSetReadableExecutable(rm.getBinDir());
            FileModeUtil.recursiveSetReadableExecutable(rm.getLibDir());
            String manifestError = ManifestVerifier.verifyError(ctx, runtimeDir);
            if (manifestError != null) {
                throw new IllegalStateException(
                        "runtime integrity check failed: " + manifestError);
            }
            writeMarker(rm.getRuntimeDir(), RuntimePaths.RUNTIME_MARKER, expectedHash);
        } else {
            Log.i(TAG, "runtime up to date (manifest hash matched); skipping extract");
        }
        String webToken = buildWebMarkerToken(rm, expectedHash);
        if (!upToDate || !isWebExtracted(rm, webToken)) {
            try {
                AssetUnpacker.unpackTree(ctx.getAssets(), RuntimePaths.WEB_ASSET, rm.getWebDir());
                writeMarker(rm.getWebDir(), RuntimePaths.WEB_MARKER, webToken);
            } catch (IOException e) {
                throw new IllegalStateException(
                        "cannot unpack assets/web into " + rm.getWebDir()
                                + ": " + e.getMessage(), e);
            }
        }
        // Exec bits are set once at extraction (and on every generated bridge), so
        // no recursive chmod is needed on a warm launch.
        rm.writeNetworkConfig();
        rm.startNetworkMonitor();
        OnboardingSeeder.seed(ctx, rm.getAppDataDir(), rm.getProjectsDir());
        // Always ensure fallback shells and open-url shims are installed
        // in runtime/bin immediately regardless of whether the bionic prefix is extracted.
        ShellBridgeInstaller.installFallbackBridges(rm.getBinDir(), ctx);
        ShellBridgeInstaller.installOpenUrlShims(rm.getBinDir(), ctx);
        // If the env prefix survived a previous launch, its bridges are cheap to
        // (re)write now. A fresh env install rewrites them when it finishes.
        if (EnvInstaller.isInstalled(ctx)) {
            ShellBridgeInstaller.install(rm);
        }
    }

    private static boolean isRuntimeUpToDate(RuntimeManager rm, String expectedHash) {
        if (expectedHash == null || expectedHash.isEmpty()) {
            return false;
        }
        File marker = new File(rm.getRuntimeDir(), RuntimePaths.RUNTIME_MARKER);
        File core = new File(rm.getBinDir(), RuntimePaths.CORE_NAME);
        File loader = new File(rm.getBinDir(), RuntimePaths.LOADER_NAME);
        File lseCompat = new File(rm.getLibDir(), "liblse_compat.so");
        File seccompCompat = new File(rm.getLibDir(), "libseccomp_compat.so");
        boolean isArm = RuntimePaths.isArmAbi();
        if (!marker.isFile() || !core.isFile() || !loader.isFile()
                || (isArm && !lseCompat.isFile())
                || (!isArm && !seccompCompat.isFile())) {
            return false;
        }
        try {
            String actual = com.agy.util.IoUtil.readAll(new java.io.FileInputStream(marker), "UTF-8").trim();
            return expectedHash.equals(actual);
        } catch (Exception e) {
            return false;
        }
    }

    private static String getAssetManifestHash(Context ctx) {
        try (java.io.InputStream in = ctx.getAssets().open(RuntimePaths.MANIFEST_ASSET)) {
            return com.agy.util.Sha256.of(in);
        } catch (Exception e) {
            Log.w(TAG, "cannot hash asset manifest: " + e.getMessage());
            return "";
        }
    }

    private static String buildWebMarkerToken(RuntimeManager rm, String runtimeHash) {
        if (runtimeHash == null || runtimeHash.isEmpty()) {
            return "";
        }
        try {
            long lastUpdate = rm.appContext().getPackageManager()
                    .getPackageInfo(rm.appContext().getPackageName(), 0).lastUpdateTime;
            return runtimeHash + ":" + RuntimeConfig.APP_VERSION_CODE + ":" + lastUpdate;
        } catch (Exception e) {
            Log.w(TAG, "cannot read package info for web marker: " + e.getMessage());
            return "";
        }
    }

    private static boolean isWebExtracted(RuntimeManager rm, String expectedToken) {
        if (expectedToken == null || expectedToken.isEmpty()) {
            return false;
        }
        File marker = new File(rm.getWebDir(), RuntimePaths.WEB_MARKER);
        if (!marker.isFile()
                || !new File(rm.getWebDir(), "generated/main.js").isFile()
                || !new File(rm.getWebDir(), "i18n/en.json").isFile()) {
            return false;
        }
        try (java.io.FileInputStream fis = new java.io.FileInputStream(marker)) {
            String actual = com.agy.util.IoUtil.readAll(fis, "UTF-8").trim();
            if (!expectedToken.equals(actual)) {
                Log.i(TAG, "APK or runtime updated; refreshing assets/web");
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static void writeMarker(File dir, String name) {
        writeMarker(dir, name, "1");
    }

    private static void writeMarker(File dir, String name, String content) {
        try {
            com.agy.util.AtomicFileWriter.writeText(new File(dir, name), content + "\n");
        } catch (Exception e) {
            Log.w(TAG, "cannot write marker " + name + ": " + e.getMessage());
        }
    }

    private static void wipe(RuntimeManager rm, File dir) throws IOException {
        StructStat st;
        try {
            st = Os.lstat(dir.getAbsolutePath());
        } catch (ErrnoException e) {
            if (e.errno == OsConstants.ENOENT) {
                return;
            }
            throw new IOException("cannot lstat " + dir + ": " + e.getMessage(), e);
        }

        boolean isSymlink = OsConstants.S_ISLNK(st.st_mode);
        assertSafeToWipe(rm, dir, isSymlink);

        if (isSymlink) {
            unlinkOrThrow(dir);
            return;
        }

        if (OsConstants.S_ISDIR(st.st_mode)) {
            // Ensure directory is readable/writable/searchable before listing or deleting
            // children (handles read-only 0555 trees such as unpacked termux-glibc dirs).
            try {
                Os.chmod(dir.getAbsolutePath(), 0700);
            } catch (ErrnoException ignored) {
                dir.setReadable(true, false);
                dir.setWritable(true, false);
                dir.setExecutable(true, false);
            }
            File[] children = dir.listFiles();
            if (children != null) {
                for (File child : children) {
                    wipe(rm, child);
                }
            }
        } else {
            dir.setWritable(true, false);
        }

        unlinkOrThrow(dir);
    }

    private static void unlinkOrThrow(File target) throws IOException {
        if (target.delete()) {
            return;
        }
        try {
            Os.remove(target.getAbsolutePath());
        } catch (ErrnoException e) {
            if (e.errno == OsConstants.ENOENT) {
                return;
            }
            throw new IOException("cannot delete " + target + " (" + e.getMessage() + ")", e);
        }
    }

    /**
     * Hard safety net: only regenerable state may be wiped. Refuses the app
     * files dir itself, the {@code $HOME/.gemini} user data, any ancestor of it,
     * and anything outside {@code getFilesDir()}.
     *
     * For symlinks, validates the parent directory's canonical path plus the link
     * name so symlinks pointing outside {@code filesDir} or dangling symlinks can
     * be safely unlinked without following their target.
     */
    private static void assertSafeToWipe(RuntimeManager rm, File dir, boolean isSymlink) throws IOException {
        File files = rm.appContext().getFilesDir();
        String filesPath = files.getCanonicalPath();
        String geminiPath = new File(files, RuntimePaths.GEMINI_DIR).getCanonicalPath();
        String target;
        if (isSymlink) {
            File parent = dir.getParentFile();
            if (parent == null) {
                throw new IOException("refusing to wipe root symlink: " + dir);
            }
            target = parent.getCanonicalPath() + File.separator + dir.getName();
        } else {
            target = dir.getCanonicalPath();
        }
        if (!target.startsWith(filesPath + File.separator)) {
            throw new IOException("refusing to wipe outside filesDir: " + dir);
        }
        if (target.equals(geminiPath)
                || target.startsWith(geminiPath + File.separator)
                || geminiPath.startsWith(target + File.separator)) {
            throw new IOException("refusing to wipe user data under .gemini: " + dir);
        }
    }
}
