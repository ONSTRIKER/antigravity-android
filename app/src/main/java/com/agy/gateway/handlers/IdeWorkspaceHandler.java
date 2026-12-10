package com.agy.gateway.handlers;

import android.content.Context;
import android.os.Environment;
import android.util.Log;

import com.agy.install.EnvPaths;
import com.agy.util.AtomicFileWriter;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Embedded Antigravity IDE Workspace & Git backend handler.
 *
 * Exposed both via {@code SystemGatewayServer} ({@code command: "ide"}) and
 * token-authenticated {@code AndroidBridge.ideInvoke(...)}. Strictly jails all
 * file operations to canonicalized user workspace roots and never uses shell
 * string interpolation for Git operations.
 */
public final class IdeWorkspaceHandler {

    private static final String TAG = "IdeWorkspaceHandler";
    private static final long MAX_TEXT_FILE_BYTES = 2L * 1024L * 1024L;
    private static final long MAX_SEARCH_FILE_BYTES = 1L * 1024L * 1024L;
    private static final int MAX_TREE_ENTRIES = 1500;
    private static final int MAX_FLAT_FILES = 3000;
    private static final int MAX_SEARCH_RESULTS = 200;
    private static final int GIT_TIMEOUT_SEC = 15;
    private static final int CODE_SERVER_TIMEOUT_SEC = 35;
    private static final int DEFAULT_CODE_SERVER_PORT = 18080;
    private static final int MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;
    private static final AtomicBoolean CODE_SERVER_INSTALLING = new AtomicBoolean(false);

    private static final Set<String> IGNORED_DIRS = new HashSet<>(Arrays.asList(
            ".git", "node_modules", ".gradle", "build", "__pycache__",
            ".kotlin", ".idea", ".cache", ".npm", "dist", ".next",
            "venv", ".venv", "assistant-venv", "target", ".dart_tool"
    ));

    private static final Set<String> BLOCKED_CREDENTIAL_NAMES = new HashSet<>(Arrays.asList(
            ".git-credentials",
            "jetski-standalone-oauth-token",
            "plugin-secrets.json",
            "hosts.yml"
    ));

    private final Context appContext;

    public IdeWorkspaceHandler(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public JSONObject handle(JSONObject payload) {
        if (payload == null) {
            payload = new JSONObject();
        }
        String action = payload.optString("action", "").trim().toLowerCase(Locale.US);
        try {
            switch (action) {
                case "roots":
                    return handleRoots();
                case "tree":
                    return handleTree(payload);
                case "files":
                    return handleFiles(payload);
                case "read":
                    return handleRead(payload);
                case "write":
                    return handleWrite(payload);
                case "create":
                    return handleCreate(payload);
                case "rename":
                    return handleRename(payload);
                case "delete":
                    return handleDelete(payload);
                case "search":
                    return handleSearch(payload);
                case "git_status":
                    return handleGitStatus(payload);
                case "git_diff":
                    return handleGitDiff(payload);
                case "git_stage":
                    return handleGitStage(payload, true);
                case "git_unstage":
                    return handleGitStage(payload, false);
                case "git_discard":
                    return handleGitDiscard(payload);
                case "git_commit":
                    return handleGitCommit(payload);
                case "git_log":
                    return handleGitLog(payload);
                case "codeserver_status":
                    return handleCodeServerStatus(payload);
                case "codeserver_start":
                    return handleCodeServerStart(payload, false);
                case "codeserver_restart":
                    return handleCodeServerStart(payload, true);
                case "codeserver_stop":
                    return handleCodeServerStop(payload);
                case "codeserver_install":
                    return handleCodeServerInstall(payload);
                default:
                    return errorJson("unknown ide action: " + action);
            }
        } catch (Throwable t) {
            Log.w(TAG, "ide action '" + action + "' failed: " + t.getMessage());
            return errorJson(t.getMessage() != null ? t.getMessage() : "ide error");
        }
    }

    private List<File> getAllowedRoots() {
        List<File> roots = new ArrayList<>();
        File filesDir = appContext.getFilesDir();
        addIfDir(roots, new File(filesDir, "projects"));
        addIfDir(roots, new File(filesDir, ".gemini/antigravity-app/scratch"));
        addIfDir(roots, new File(filesDir, ".gemini/config"));
        addIfDir(roots, new File(filesDir, "scripts"));
        addIfDir(roots, new File(filesDir, "home"));
        try {
            File ext = Environment.getExternalStorageDirectory();
            if (ext != null) {
                addIfDir(roots, new File(ext, "Documents"));
            }
        } catch (Throwable ignored) {
        }
        return roots;
    }

    private static void addIfDir(List<File> list, File f) {
        if (f != null && f.isDirectory()) {
            try {
                File canon = f.getCanonicalFile();
                if (!list.contains(canon)) {
                    list.add(canon);
                }
            } catch (IOException ignored) {
            }
        }
    }

    private File resolveSafePath(String rawPath) throws IOException {
        if (rawPath == null || rawPath.trim().isEmpty()) {
            throw new IOException("path is required");
        }
        File candidate = new File(rawPath.trim()).getCanonicalFile();
        String canonPath = candidate.getPath();

        // Refuse reading/writing credential files
        String name = candidate.getName().toLowerCase(Locale.US);
        if (BLOCKED_CREDENTIAL_NAMES.contains(name)) {
            throw new IOException("access denied: protected credential file");
        }
        if (canonPath.endsWith("/.gemini/config/config.json")) {
            throw new IOException("access denied: system protected config");
        }

        for (File root : getAllowedRoots()) {
            String rootPath = root.getPath();
            if (canonPath.equals(rootPath) || canonPath.startsWith(rootPath + File.separator)) {
                return candidate;
            }
        }
        throw new IOException("path outside allowed workspace roots");
    }

    private boolean isExactAllowedRoot(File f) {
        try {
            String canon = f.getCanonicalPath();
            for (File r : getAllowedRoots()) {
                if (canon.equals(r.getCanonicalPath())) {
                    return true;
                }
            }
        } catch (IOException ignored) {
        }
        return false;
    }

    private JSONObject handleRoots() throws Exception {
        Map<String, JSONObject> seen = new LinkedHashMap<>();
        File filesDir = appContext.getFilesDir();
        File[] containers = new File[]{
                new File(filesDir, ".gemini/antigravity-app/scratch"),
                new File(filesDir, "projects"),
                safeExternalDocuments()
        };

        for (File container : containers) {
            if (container == null || !container.isDirectory()) {
                continue;
            }
            File[] children = container.listFiles();
            if (children == null) {
                continue;
            }
            Arrays.sort(children, new Comparator<File>() {
                @Override
                public int compare(File a, File b) {
                    return a.getName().compareToIgnoreCase(b.getName());
                }
            });
            for (File child : children) {
                if (!child.isDirectory() || child.getName().startsWith(".")) {
                    continue;
                }
                String canon = child.getCanonicalPath();
                if (seen.containsKey(canon)) {
                    continue;
                }
                JSONObject item = new JSONObject();
                item.put("name", child.getName());
                item.put("path", canon);
                item.put("parent", container.getName());
                boolean isGit = new File(child, ".git").exists();
                item.put("isGit", isGit);
                if (isGit) {
                    String br = quickGitBranch(child);
                    if (!br.isEmpty()) {
                        item.put("branch", br);
                    }
                }
                seen.put(canon, item);
            }
        }

        // Also expose scripts & .gemini/config as convenient workspaces
        for (File extra : new File[]{new File(filesDir, "scripts"), new File(filesDir, ".gemini/config")}) {
            if (extra.isDirectory()) {
                String canon = extra.getCanonicalPath();
                if (!seen.containsKey(canon)) {
                    JSONObject item = new JSONObject();
                    item.put("name", extra.getName());
                    item.put("path", canon);
                    item.put("parent", "antigravity");
                    item.put("isGit", false);
                    seen.put(canon, item);
                }
            }
        }

        JSONArray arr = new JSONArray();
        for (JSONObject v : seen.values()) {
            arr.put(v);
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("workspaces", arr);
        return res;
    }

    private File safeExternalDocuments() {
        try {
            File ext = Environment.getExternalStorageDirectory();
            return ext != null ? new File(ext, "Documents") : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private JSONObject handleTree(JSONObject payload) throws Exception {
        File dir = resolveSafePath(payload.optString("path", ""));
        if (!dir.isDirectory()) {
            return errorJson("not a directory: " + dir.getPath());
        }
        String rootStr = payload.optString("root", dir.getPath());
        File rootDir = resolveSafePath(rootStr);
        int maxDepth = Math.max(1, Math.min(payload.optInt("depth", 2), 4));

        Map<String, String> gitMap = new HashMap<>();
        if (new File(rootDir, ".git").exists() && payload.optBoolean("includeGit", true)) {
            gitMap = loadGitStatusMap(rootDir);
        }

        int[] counter = new int[]{0};
        JSONArray entries = buildTree(dir, rootDir, maxDepth, 1, counter, gitMap);

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("path", dir.getPath());
        res.put("root", rootDir.getPath());
        res.put("entries", entries);
        res.put("truncated", counter[0] >= MAX_TREE_ENTRIES);
        return res;
    }

    private JSONArray buildTree(File dir, File rootDir, int maxDepth, int curDepth,
                                int[] counter, Map<String, String> gitMap) throws Exception {
        JSONArray arr = new JSONArray();
        File[] children = dir.listFiles();
        if (children == null) {
            return arr;
        }
        Arrays.sort(children, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                boolean ad = a.isDirectory();
                boolean bd = b.isDirectory();
                if (ad != bd) {
                    return ad ? -1 : 1;
                }
                return a.getName().compareToIgnoreCase(b.getName());
            }
        });

        String rootPrefix = rootDir.getCanonicalPath() + File.separator;
        for (File f : children) {
            if (counter[0] >= MAX_TREE_ENTRIES) {
                break;
            }
            String name = f.getName();
            if (f.isDirectory() && IGNORED_DIRS.contains(name)) {
                continue;
            }
            if (BLOCKED_CREDENTIAL_NAMES.contains(name.toLowerCase(Locale.US))) {
                continue;
            }
            String fullPath;
            try {
                fullPath = f.getCanonicalPath();
            } catch (IOException e) {
                continue;
            }
            if (!fullPath.startsWith(rootPrefix) && !fullPath.equals(rootDir.getCanonicalPath())) {
                continue;
            }
            String relPath = fullPath.startsWith(rootPrefix)
                    ? fullPath.substring(rootPrefix.length()).replace('\\', '/')
                    : name;

            counter[0]++;
            JSONObject node = new JSONObject();
            node.put("name", name);
            node.put("path", fullPath);
            node.put("relPath", relPath);
            node.put("isDir", f.isDirectory());
            node.put("mtime", f.lastModified());

            if (f.isDirectory()) {
                File[] sub = f.listFiles();
                boolean hasKids = sub != null && sub.length > 0;
                node.put("hasChildren", hasKids);
                if (curDepth < maxDepth && hasKids) {
                    node.put("children", buildTree(f, rootDir, maxDepth, curDepth + 1, counter, gitMap));
                }
            } else {
                node.put("size", f.length());
                String gs = gitMap.get(relPath);
                if (gs != null && !gs.isEmpty()) {
                    node.put("gitStatus", gs);
                }
            }
            arr.put(node);
        }
        return arr;
    }

    private JSONObject handleFiles(JSONObject payload) throws Exception {
        File rootDir = resolveSafePath(payload.optString("root", payload.optString("path", "")));
        if (!rootDir.isDirectory()) {
            return errorJson("not a directory");
        }
        String rootPrefix = rootDir.getCanonicalPath() + File.separator;
        JSONArray files = new JSONArray();
        collectFlatFiles(rootDir, rootPrefix, files, 0);

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("root", rootDir.getPath());
        res.put("files", files);
        res.put("truncated", files.length() >= MAX_FLAT_FILES);
        return res;
    }

    private void collectFlatFiles(File dir, String rootPrefix, JSONArray out, int depth) {
        if (depth > 12 || out.length() >= MAX_FLAT_FILES) {
            return;
        }
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        Arrays.sort(children, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                return a.getName().compareToIgnoreCase(b.getName());
            }
        });
        for (File f : children) {
            if (out.length() >= MAX_FLAT_FILES) {
                return;
            }
            String name = f.getName();
            if (f.isDirectory()) {
                if (!IGNORED_DIRS.contains(name)) {
                    collectFlatFiles(f, rootPrefix, out, depth + 1);
                }
            } else {
                if (BLOCKED_CREDENTIAL_NAMES.contains(name.toLowerCase(Locale.US))) {
                    continue;
                }
                try {
                    String canon = f.getCanonicalPath();
                    if (canon.startsWith(rootPrefix)) {
                        String rel = canon.substring(rootPrefix.length()).replace('\\', '/');
                        JSONObject item = new JSONObject();
                        item.put("path", canon);
                        item.put("relPath", rel);
                        item.put("name", name);
                        out.put(item);
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }

    private JSONObject handleRead(JSONObject payload) throws Exception {
        File f = resolveSafePath(payload.optString("path", ""));
        if (!f.isFile()) {
            return errorJson("file not found: " + f.getPath());
        }
        long size = f.length();
        if (size > MAX_TEXT_FILE_BYTES) {
            JSONObject res = new JSONObject();
            res.put("ok", true);
            res.put("path", f.getPath());
            res.put("name", f.getName());
            res.put("size", size);
            res.put("mtime", f.lastModified());
            res.put("tooLarge", true);
            res.put("isBinary", false);
            res.put("content", "");
            return res;
        }

        byte[] raw = readAllBytes(f);
        boolean isBin = looksBinary(raw);
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("path", f.getPath());
        res.put("name", f.getName());
        res.put("size", size);
        res.put("mtime", f.lastModified());
        res.put("isBinary", isBin);
        res.put("tooLarge", false);
        res.put("language", detectLanguage(f.getName()));
        res.put("content", isBin ? "" : new String(raw, StandardCharsets.UTF_8));
        return res;
    }

    private JSONObject handleWrite(JSONObject payload) throws Exception {
        File f = resolveSafePath(payload.optString("path", ""));
        if (f.isDirectory()) {
            return errorJson("cannot write to directory");
        }
        String content = payload.optString("content", "");
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_TEXT_FILE_BYTES) {
            return errorJson("content exceeds 2 MiB limit");
        }
        File parent = f.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            return errorJson("cannot create parent directory");
        }
        AtomicFileWriter.writeText(f, content);
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("path", f.getPath());
        res.put("size", f.length());
        res.put("mtime", f.lastModified());
        return res;
    }

    private JSONObject handleCreate(JSONObject payload) throws Exception {
        File target = resolveSafePath(payload.optString("path", ""));
        boolean isDir = payload.optBoolean("isDir", false);
        if (target.exists()) {
            return errorJson("already exists: " + target.getName());
        }
        if (isDir) {
            if (!target.mkdirs()) {
                return errorJson("failed to create directory");
            }
        } else {
            File parent = target.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) {
                return errorJson("failed to create parent directory");
            }
            AtomicFileWriter.writeText(target, payload.optString("content", ""));
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("path", target.getPath());
        res.put("isDir", isDir);
        return res;
    }

    private JSONObject handleRename(JSONObject payload) throws Exception {
        File src = resolveSafePath(payload.optString("from", payload.optString("path", "")));
        File dst = resolveSafePath(payload.optString("to", payload.optString("newPath", "")));
        if (!src.exists()) {
            return errorJson("source not found");
        }
        if (isExactAllowedRoot(src)) {
            return errorJson("cannot rename workspace root");
        }
        if (dst.exists()) {
            return errorJson("destination already exists");
        }
        File parent = dst.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        if (!src.renameTo(dst)) {
            return errorJson("rename failed");
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("from", src.getPath());
        res.put("to", dst.getPath());
        return res;
    }

    private JSONObject handleDelete(JSONObject payload) throws Exception {
        File target = resolveSafePath(payload.optString("path", ""));
        if (!target.exists()) {
            return errorJson("path not found");
        }
        if (isExactAllowedRoot(target)) {
            return errorJson("cannot delete workspace root");
        }
        if (!deleteRecursively(target)) {
            return errorJson("delete failed");
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("deleted", target.getPath());
        return res;
    }

    private static boolean deleteRecursively(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) {
                    if (!deleteRecursively(k)) {
                        return false;
                    }
                }
            }
        }
        return f.delete();
    }

    private JSONObject handleSearch(JSONObject payload) throws Exception {
        File rootDir = resolveSafePath(payload.optString("root", payload.optString("path", "")));
        if (!rootDir.isDirectory()) {
            return errorJson("not a directory");
        }
        String query = payload.optString("query", "");
        if (query.isEmpty()) {
            JSONObject empty = new JSONObject();
            empty.put("ok", true);
            empty.put("results", new JSONArray());
            empty.put("truncated", false);
            return empty;
        }
        boolean isRegex = payload.optBoolean("regex", false);
        boolean caseSensitive = payload.optBoolean("caseSensitive", false);
        int maxResults = Math.max(1, Math.min(payload.optInt("maxResults", 150), MAX_SEARCH_RESULTS));

        int flags = caseSensitive ? 0 : Pattern.CASE_INSENSITIVE;
        Pattern pattern = Pattern.compile(isRegex ? query : Pattern.quote(query), flags);

        String rootPrefix = rootDir.getCanonicalPath() + File.separator;
        JSONArray results = new JSONArray();
        searchDir(rootDir, rootPrefix, pattern, maxResults, results, 0);

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("query", query);
        res.put("results", results);
        res.put("truncated", results.length() >= maxResults);
        return res;
    }

    private void searchDir(File dir, String rootPrefix, Pattern pattern, int maxResults,
                           JSONArray results, int depth) {
        if (depth > 12 || results.length() >= maxResults) {
            return;
        }
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (File f : children) {
            if (results.length() >= maxResults) {
                return;
            }
            String name = f.getName();
            if (f.isDirectory()) {
                if (!IGNORED_DIRS.contains(name)) {
                    searchDir(f, rootPrefix, pattern, maxResults, results, depth + 1);
                }
                continue;
            }
            if (BLOCKED_CREDENTIAL_NAMES.contains(name.toLowerCase(Locale.US))) {
                continue;
            }
            if (f.length() > MAX_SEARCH_FILE_BYTES || f.length() == 0) {
                continue;
            }
            searchFile(f, rootPrefix, pattern, maxResults, results);
        }
    }

    private void searchFile(File f, String rootPrefix, Pattern pattern, int maxResults, JSONArray results) {
        try {
            byte[] head = readHeadBytes(f, 512);
            if (looksBinary(head)) {
                return;
            }
            String canon = f.getCanonicalPath();
            String rel = canon.startsWith(rootPrefix) ? canon.substring(rootPrefix.length()).replace('\\', '/') : f.getName();

            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
                String line;
                int lineNum = 0;
                while ((line = br.readLine()) != null) {
                    lineNum++;
                    Matcher m = pattern.matcher(line);
                    if (m.find()) {
                        JSONObject hit = new JSONObject();
                        hit.put("path", canon);
                        hit.put("relPath", rel);
                        hit.put("line", lineNum);
                        hit.put("col", m.start() + 1);
                        String preview = line.trim();
                        if (preview.length() > 180) {
                            preview = preview.substring(0, 180) + "...";
                        }
                        hit.put("preview", preview);
                        results.put(hit);
                        if (results.length() >= maxResults) {
                            return;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    // -----------------------------------------------------------------------
    // Git Integration (argv-only, zero shell interpolation)
    // -----------------------------------------------------------------------
    private JSONObject handleGitStatus(JSONObject payload) throws Exception {
        File root = resolveSafePath(payload.optString("root", payload.optString("path", "")));
        if (!new File(root, ".git").exists()) {
            JSONObject res = new JSONObject();
            res.put("ok", true);
            res.put("isGit", false);
            return res;
        }
        GitResult r = runGit(root, Arrays.asList("status", "--porcelain=v1", "-b"));
        if (r.exitCode != 0) {
            return errorJson("git status failed: " + r.stderr);
        }

        String branch = "";
        JSONArray staged = new JSONArray();
        JSONArray unstaged = new JSONArray();
        JSONArray untracked = new JSONArray();

        String[] lines = r.stdout.split("\n");
        for (String line : lines) {
            if (line.isEmpty()) {
                continue;
            }
            if (line.startsWith("## ")) {
                String b = line.substring(3).trim();
                int dots = b.indexOf("...");
                branch = dots > 0 ? b.substring(0, dots) : b;
                continue;
            }
            if (line.length() < 4) {
                continue;
            }
            char x = line.charAt(0);
            char y = line.charAt(1);
            String rel = unquoteGitPath(line.substring(3).trim());
            int arrow = rel.indexOf(" -> ");
            if (arrow >= 0) {
                rel = rel.substring(arrow + 4);
            }
            String full = new File(root, rel).getCanonicalPath();

            if (x == '?' && y == '?') {
                JSONObject it = new JSONObject();
                it.put("relPath", rel);
                it.put("path", full);
                it.put("status", "?");
                untracked.put(it);
                continue;
            }
            if (x != ' ' && x != '?') {
                JSONObject it = new JSONObject();
                it.put("relPath", rel);
                it.put("path", full);
                it.put("status", String.valueOf(x));
                staged.put(it);
            }
            if (y != ' ' && y != '?') {
                JSONObject it = new JSONObject();
                it.put("relPath", rel);
                it.put("path", full);
                it.put("status", String.valueOf(y));
                unstaged.put(it);
            }
        }

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("isGit", true);
        res.put("branch", branch);
        res.put("staged", staged);
        res.put("unstaged", unstaged);
        res.put("untracked", untracked);
        return res;
    }

    private JSONObject handleGitDiff(JSONObject payload) throws Exception {
        File root = resolveSafePath(payload.optString("root", ""));
        String relPath = sanitizeRelPath(payload.optString("relPath", ""));
        boolean staged = payload.optBoolean("staged", false);
        File target = resolveSafePath(new File(root, relPath).getPath());

        String original = "";
        GitResult headRes = runGit(root, Arrays.asList("show", "HEAD:" + relPath));
        if (headRes.exitCode == 0) {
            original = headRes.stdout;
        }

        String modified = "";
        if (staged) {
            GitResult idxRes = runGit(root, Arrays.asList("show", ":" + relPath));
            if (idxRes.exitCode == 0) {
                modified = idxRes.stdout;
            }
        } else if (target.isFile() && target.length() <= MAX_TEXT_FILE_BYTES) {
            byte[] raw = readAllBytes(target);
            if (!looksBinary(raw)) {
                modified = new String(raw, StandardCharsets.UTF_8);
            }
        }

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("path", target.getPath());
        res.put("relPath", relPath);
        res.put("staged", staged);
        res.put("language", detectLanguage(target.getName()));
        res.put("original", original);
        res.put("modified", modified);
        return res;
    }

    private JSONObject handleGitStage(JSONObject payload, boolean stage) throws Exception {
        File root = resolveSafePath(payload.optString("root", ""));
        String relPath = payload.optString("relPath", "").trim();
        GitResult r;
        if (stage) {
            List<String> args = relPath.isEmpty()
                    ? Arrays.asList("add", "-A")
                    : Arrays.asList("add", "--", sanitizeRelPath(relPath));
            r = runGit(root, args);
        } else {
            List<String> args = relPath.isEmpty()
                    ? Arrays.asList("reset", "HEAD")
                    : Arrays.asList("reset", "HEAD", "--", sanitizeRelPath(relPath));
            r = runGit(root, args);
        }
        if (r.exitCode != 0) {
            return errorJson((stage ? "git add" : "git reset") + " failed: " + r.stderr);
        }
        return handleGitStatus(payload);
    }

    private JSONObject handleGitDiscard(JSONObject payload) throws Exception {
        File root = resolveSafePath(payload.optString("root", ""));
        String relPath = sanitizeRelPath(payload.optString("relPath", ""));
        GitResult r = runGit(root, Arrays.asList("checkout", "--", relPath));
        if (r.exitCode != 0) {
            return errorJson("git discard failed: " + r.stderr);
        }
        return handleGitStatus(payload);
    }

    private JSONObject handleGitCommit(JSONObject payload) throws Exception {
        File root = resolveSafePath(payload.optString("root", ""));
        String message = payload.optString("message", "").trim();
        if (message.isEmpty()) {
            return errorJson("commit message is required");
        }
        GitResult r = runGit(root, Arrays.asList("commit", "-m", message));
        if (r.exitCode != 0) {
            return errorJson("git commit failed: " + (r.stderr.isEmpty() ? r.stdout : r.stderr));
        }
        JSONObject res = handleGitStatus(payload);
        res.put("commitOutput", r.stdout.trim());
        return res;
    }

    private JSONObject handleGitLog(JSONObject payload) throws Exception {
        File root = resolveSafePath(payload.optString("root", ""));
        int limit = Math.max(1, Math.min(payload.optInt("limit", 25), 100));
        GitResult r = runGit(root, Arrays.asList(
                "log", "-n", String.valueOf(limit),
                "--format=%h\u001f%ad\u001f%an\u001f%s", "--date=short"
        ));
        if (r.exitCode != 0) {
            return errorJson("git log failed: " + r.stderr);
        }
        JSONArray commits = new JSONArray();
        for (String line : r.stdout.split("\n")) {
            if (line.isEmpty()) {
                continue;
            }
            String[] p = line.split("\u001f", 4);
            if (p.length >= 4) {
                JSONObject c = new JSONObject();
                c.put("hash", p[0]);
                c.put("date", p[1]);
                c.put("author", p[2]);
                c.put("subject", p[3]);
                commits.put(c);
            }
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("commits", commits);
        return res;
    }

    private String quickGitBranch(File repoDir) {
        try {
            GitResult r = runGit(repoDir, Arrays.asList("rev-parse", "--abbrev-ref", "HEAD"));
            return r.exitCode == 0 ? r.stdout.trim() : "";
        } catch (Exception e) {
            return "";
        }
    }

    private Map<String, String> loadGitStatusMap(File repoDir) {
        Map<String, String> map = new HashMap<>();
        try {
            GitResult r = runGit(repoDir, Arrays.asList("status", "--porcelain=v1"));
            if (r.exitCode != 0) {
                return map;
            }
            for (String line : r.stdout.split("\n")) {
                if (line.length() < 4) {
                    continue;
                }
                String code = line.substring(0, 2).trim();
                String rel = unquoteGitPath(line.substring(3).trim());
                int arrow = rel.indexOf(" -> ");
                if (arrow >= 0) {
                    rel = rel.substring(arrow + 4);
                }
                map.put(rel, code.isEmpty() ? "M" : code);
            }
        } catch (Exception ignored) {
        }
        return map;
    }

    private GitResult runGit(File cwd, List<String> gitArgs) throws Exception {
        File filesDir = appContext.getFilesDir();
        File prefix = EnvPaths.prefix(appContext);
        File gitBin = new File(prefix, "bin/git");
        String exe = gitBin.isFile() ? gitBin.getAbsolutePath() : "git";

        List<String> cmd = new ArrayList<>();
        cmd.add(exe);
        cmd.add("-c");
        cmd.add("safe.directory=*");
        cmd.addAll(gitArgs);

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(cwd);
        Map<String, String> env = pb.environment();
        env.put("HOME", filesDir.getAbsolutePath());
        env.put("PREFIX", prefix.getAbsolutePath());
        env.put("LD_LIBRARY_PATH", new File(prefix, "lib").getAbsolutePath());
        env.remove("LD_PRELOAD");
        env.put("PATH", new File(prefix, "bin").getAbsolutePath() + ":/system/bin");
        env.put("GIT_CONFIG_NOSYSTEM", "1");
        env.put("GIT_ATTR_NOSYSTEM", "1");
        env.put("GIT_EXEC_PATH", new File(prefix, "libexec/git-core").getAbsolutePath());
        env.put("GIT_TEMPLATE_DIR", new File(prefix, "share/git-core/templates").getAbsolutePath());
        env.put("GODEBUG", "netdns=cgo");
        File cert = new File(prefix, "etc/tls/cert.pem");
        if (cert.isFile()) {
            env.put("SSL_CERT_FILE", cert.getAbsolutePath());
            env.put("GIT_SSL_CAINFO", cert.getAbsolutePath());
        }

        Process proc = pb.start();
        try {
            proc.getOutputStream().close();
        } catch (Exception ignored) {
        }

        ByteArrayOutputStream outBuf = new ByteArrayOutputStream();
        ByteArrayOutputStream errBuf = new ByteArrayOutputStream();
        Thread tOut = startDrainThread(proc.getInputStream(), outBuf);
        Thread tErr = startDrainThread(proc.getErrorStream(), errBuf);

        boolean finished = proc.waitFor(GIT_TIMEOUT_SEC, TimeUnit.SECONDS);
        if (!finished) {
            proc.destroyForcibly();
            return new GitResult(-1, "", "git command timed out");
        }
        tOut.join(2000);
        tErr.join(2000);

        return new GitResult(
                proc.exitValue(),
                new String(outBuf.toByteArray(), StandardCharsets.UTF_8),
                new String(errBuf.toByteArray(), StandardCharsets.UTF_8).trim()
        );
    }

    private static Thread startDrainThread(final InputStream in, final ByteArrayOutputStream out) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                byte[] buf = new byte[8192];
                int total = 0;
                try {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        int keep = Math.min(n, MAX_GIT_OUTPUT_BYTES - total);
                        if (keep > 0) {
                            out.write(buf, 0, keep);
                            total += keep;
                        }
                    }
                } catch (Exception ignored) {
                }
            }
        }, "IdeGitDrain");
        t.setDaemon(true);
        t.start();
        return t;
    }

    private static final class GitResult {
        final int exitCode;
        final String stdout;
        final String stderr;

        GitResult(int exitCode, String stdout, String stderr) {
            this.exitCode = exitCode;
            this.stdout = stdout;
            this.stderr = stderr;
        }
    }

    private static String sanitizeRelPath(String raw) throws IOException {
        String s = raw == null ? "" : raw.trim().replace('\\', '/');
        while (s.startsWith("./")) {
            s = s.substring(2);
        }
        if (s.isEmpty() || s.startsWith("/") || s.contains("..") || s.startsWith("-")) {
            throw new IOException("invalid relative path: " + raw);
        }
        return s;
    }

    private static String unquoteGitPath(String s) {
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            return s.substring(1, s.length() - 1);
        }
        return s;
    }

    private static byte[] readAllBytes(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream((int) Math.min(f.length(), MAX_TEXT_FILE_BYTES));
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        }
    }

    private static byte[] readHeadBytes(File f, int max) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[max];
            int n = in.read(buf);
            if (n <= 0) {
                return new byte[0];
            }
            return n == max ? buf : Arrays.copyOf(buf, n);
        }
    }

    private static boolean looksBinary(byte[] data) {
        int check = Math.min(data.length, 4096);
        for (int i = 0; i < check; i++) {
            if (data[i] == 0) {
                return true;
            }
        }
        return false;
    }

    private static String detectLanguage(String fileName) {
        String lower = fileName.toLowerCase(Locale.US);
        if (lower.equals("dockerfile")) return "dockerfile";
        if (lower.equals("makefile")) return "plaintext";
        int dot = lower.lastIndexOf('.');
        if (dot < 0) return "plaintext";
        String ext = lower.substring(dot + 1);
        switch (ext) {
            case "js": case "mjs": case "cjs": case "jsx": return "javascript";
            case "ts": case "tsx": return "typescript";
            case "py": return "python";
            case "java": return "java";
            case "kt": case "kts": return "kotlin";
            case "json": case "jsonc": return "json";
            case "html": case "htm": return "html";
            case "css": return "css";
            case "scss": return "scss";
            case "less": return "less";
            case "md": case "markdown": return "markdown";
            case "xml": case "svg": case "plist": return "xml";
            case "yml": case "yaml": return "yaml";
            case "sh": case "bash": case "zsh": return "shell";
            case "sql": return "sql";
            case "c": case "h": return "c";
            case "cpp": case "cc": case "cxx": case "hpp": return "cpp";
            case "go": return "go";
            case "rs": return "rust";
            case "rb": return "ruby";
            case "php": return "php";
            case "swift": return "swift";
            case "dart": return "dart";
            case "gradle": case "groovy": return "groovy";
            case "properties": case "ini": case "conf": case "env": return "ini";
            case "gs": return "javascript";
            default: return "plaintext";
        }
    }

    private static int validateCodeServerPort(int rawPort) {
        if (rawPort == 0) {
            return DEFAULT_CODE_SERVER_PORT;
        }
        if (rawPort < 1024 || rawPort > 65535
                || rawPort == 45157 || rawPort == 45158
                || (rawPort >= 45160 && rawPort <= 45163)) {
            return DEFAULT_CODE_SERVER_PORT;
        }
        return rawPort;
    }

    private JSONObject handleCodeServerStatus(JSONObject payload) throws Exception {
        int port = validateCodeServerPort(payload.optInt("port", DEFAULT_CODE_SERVER_PORT));
        List<String> args = Arrays.asList("status", "--port", String.valueOf(port), "--json");
        JSONObject res = runCodeServerCli(args, 10);
        if (CODE_SERVER_INSTALLING.get()) {
            res.put("installing", true);
        }
        return res;
    }

    private JSONObject handleCodeServerStart(JSONObject payload, boolean restart) throws Exception {
        int port = validateCodeServerPort(payload.optInt("port", DEFAULT_CODE_SERVER_PORT));
        List<String> args = new ArrayList<>();
        args.add(restart ? "restart" : "start");
        args.add("--port");
        args.add(String.valueOf(port));
        String folderRaw = payload.optString("folder", "").trim();
        if (!folderRaw.isEmpty()) {
            File safeDir = resolveSafePath(folderRaw);
            if (safeDir.isDirectory()) {
                args.add("--folder");
                args.add(safeDir.getAbsolutePath());
            }
        }
        String theme = payload.optString("theme", "").trim().toLowerCase(Locale.US);
        if ("dark".equals(theme) || "light".equals(theme)) {
            args.add("--theme");
            args.add(theme);
        }
        args.add("--json");
        return runCodeServerCli(args, CODE_SERVER_TIMEOUT_SEC);
    }

    private JSONObject handleCodeServerStop(JSONObject payload) throws Exception {
        int port = validateCodeServerPort(payload.optInt("port", DEFAULT_CODE_SERVER_PORT));
        return runCodeServerCli(Arrays.asList("stop", "--port", String.valueOf(port), "--json"), 15);
    }

    private JSONObject handleCodeServerInstall(JSONObject payload) throws Exception {
        final boolean force = payload.optBoolean("force", false);
        if (!CODE_SERVER_INSTALLING.compareAndSet(false, true)) {
            JSONObject busy = new JSONObject();
            busy.put("ok", true);
            busy.put("installing", true);
            busy.put("stage", "Installation already in progress...");
            return busy;
        }
        Thread installer = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    List<String> args = new ArrayList<>();
                    args.add("install");
                    if (force) {
                        args.add("--force");
                    }
                    args.add("--json");
                    runCodeServerCli(args, 600);
                } catch (Throwable t) {
                    Log.w(TAG, "code-server install failed: " + t.getMessage());
                } finally {
                    CODE_SERVER_INSTALLING.set(false);
                }
            }
        }, "IdeCodeServerInstaller");
        installer.setDaemon(true);
        installer.start();

        JSONObject started = new JSONObject();
        started.put("ok", true);
        started.put("installing", true);
        started.put("stage", "Starting native code-server installation...");
        started.put("percent", 2);
        return started;
    }

    private JSONObject runCodeServerCli(List<String> cliArgs, int timeoutSec) throws Exception {
        File filesDir = appContext.getFilesDir();
        File prefix = EnvPaths.prefix(appContext);
        File python = new File(prefix, "bin/python3");
        File script = new File(prefix, "bin/agy-code-server");
        if (!python.isFile() || !script.isFile()) {
            JSONObject missing = new JSONObject();
            missing.put("ok", true);
            missing.put("installed", false);
            missing.put("running", false);
            missing.put("error", "agy-code-server helper not installed yet");
            return missing;
        }

        List<String> cmd = new ArrayList<>();
        cmd.add(python.getAbsolutePath());
        cmd.add("-B");
        cmd.add(script.getAbsolutePath());
        cmd.addAll(cliArgs);

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(filesDir);
        Map<String, String> env = pb.environment();
        env.put("HOME", filesDir.getAbsolutePath());
        env.put("PREFIX", prefix.getAbsolutePath());
        env.put("LD_LIBRARY_PATH", new File(prefix, "lib").getAbsolutePath());
        env.remove("LD_PRELOAD");
        env.put("PATH", new File(prefix, "bin").getAbsolutePath() + ":/system/bin");
        env.put("GIT_CONFIG_NOSYSTEM", "1");
        env.put("GODEBUG", "netdns=cgo");
        env.put("PYTHONDONTWRITEBYTECODE", "1");
        File cert = new File(prefix, "etc/tls/cert.pem");
        if (cert.isFile()) {
            env.put("SSL_CERT_FILE", cert.getAbsolutePath());
            env.put("CURL_CA_BUNDLE", cert.getAbsolutePath());
            env.put("GIT_SSL_CAINFO", cert.getAbsolutePath());
        }

        Process proc = pb.start();
        try {
            proc.getOutputStream().close();
        } catch (Exception ignored) {
        }

        ByteArrayOutputStream outBuf = new ByteArrayOutputStream();
        ByteArrayOutputStream errBuf = new ByteArrayOutputStream();
        Thread tOut = startDrainThread(proc.getInputStream(), outBuf);
        Thread tErr = startDrainThread(proc.getErrorStream(), errBuf);

        boolean finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS);
        if (!finished) {
            proc.destroyForcibly();
            return errorJson("code-server manager timed out");
        }
        tOut.join(2000);
        tErr.join(2000);

        String stdout = new String(outBuf.toByteArray(), StandardCharsets.UTF_8).trim();
        String stderr = new String(errBuf.toByteArray(), StandardCharsets.UTF_8).trim();
        if (!stdout.isEmpty()) {
            // Take the last JSON line if any informational lines preceded it
            String[] lines = stdout.split("\n");
            for (int i = lines.length - 1; i >= 0; i--) {
                String line = lines[i].trim();
                if (line.startsWith("{") && line.endsWith("}")) {
                    try {
                        return new JSONObject(line);
                    } catch (Exception ignored) {
                    }
                }
            }
        }
        if (proc.exitValue() == 0) {
            JSONObject ok = new JSONObject();
            ok.put("ok", true);
            ok.put("output", stdout);
            return ok;
        }
        return errorJson(!stderr.isEmpty() ? stderr : ("code-server exited " + proc.exitValue()));
    }

    private static JSONObject errorJson(String msg) {
        JSONObject err = new JSONObject();
        try {
            err.put("ok", false);
            err.put("error", msg != null ? msg : "unknown error");
        } catch (Exception ignored) {
        }
        return err;
    }
}
