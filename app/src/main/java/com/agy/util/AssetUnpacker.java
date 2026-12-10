package com.agy.util;

import android.content.res.AssetManager;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

/** Recursively copies an asset tree onto the filesystem. */
public final class AssetUnpacker {

    private AssetUnpacker() {
    }

    /**
     * Copies {@code assetDir} into {@code dest}. A leaf asset (no children) is
     * written as a file; a directory is created and recursed. Mirrors the
     * structure-driven walk used by both the runtime and env installers.
     */
    public static void copyTree(AssetManager assets, String assetDir, File dest) throws IOException {
        String[] children = assets.list(assetDir);
        if (children == null || children.length == 0) {
            copyFile(assets, assetDir, dest);
            return;
        }
        if (!dest.isDirectory() && !dest.mkdirs() && !dest.isDirectory()) {
            throw new IOException("cannot create " + dest);
        }
        for (String child : children) {
            copyTree(assets, assetDir + "/" + child, new File(dest, child));
        }
    }

    /**
     * Top-level unpack: refuses an empty/missing asset tree (fail-closed), then
     * delegates to {@link #copyTree}.
     */
    public static void unpackTree(AssetManager assets, String assetDir, File destDir)
            throws IOException {
        String[] children = assets.list(assetDir);
        if (children == null || children.length == 0) {
            throw new IOException("asset tree missing or empty: " + assetDir);
        }
        if (!destDir.exists() && !destDir.mkdirs()) {
            throw new IOException("cannot create " + destDir);
        }
        copyTree(assets, assetDir, destDir);
    }

    public static void copyFile(AssetManager assets, String assetPath, File dest)
            throws IOException {
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("cannot create " + parent);
        }
        int existingMode = -1;
        boolean wasSymlink = false;
        try {
            StructStat st = Os.lstat(dest.getAbsolutePath());
            wasSymlink = OsConstants.S_ISLNK(st.st_mode);
            if (!wasSymlink) {
                existingMode = st.st_mode & 0777;
            }
        } catch (ErrnoException ignored) {
            // Destination does not exist yet.
        }

        // Write via sibling temp file + atomic rename so read-only files (e.g. 0400
        // rish_shizuku.dex required by Android 14+ DexClassLoader) and existing symlinks
        // never fail with EACCES or corrupt symlink targets.
        File tmp = new File(parent, "." + dest.getName() + ".agy-tmp-" + UUID.randomUUID());
        try {
            try (InputStream in = assets.open(assetPath);
                 OutputStream out = new FileOutputStream(tmp)) {
                IoUtil.pipe(in, out);
            }
            if (dest.getName().endsWith(".dex")) {
                chmodQuietly(tmp, 0400);
            } else if (existingMode >= 0) {
                chmodQuietly(tmp, existingMode);
            } else if (dest.getName().endsWith(".so")) {
                chmodQuietly(tmp, 0755);
            }
            try {
                Os.rename(tmp.getAbsolutePath(), dest.getAbsolutePath());
            } catch (ErrnoException e) {
                if (wasSymlink || dest.exists()) {
                    try {
                        Os.remove(dest.getAbsolutePath());
                    } catch (ErrnoException ignored) {
                        dest.delete();
                    }
                }
                if (!tmp.renameTo(dest)) {
                    throw new IOException("cannot replace " + dest + ": " + e.getMessage(), e);
                }
            }
        } catch (IOException | RuntimeException e) {
            tmp.delete();
            throw e;
        }
    }

    private static void chmodQuietly(File file, int mode) {
        try {
            Os.chmod(file.getAbsolutePath(), mode);
        } catch (ErrnoException ignored) {
        }
    }
}
