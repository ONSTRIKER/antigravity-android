package com.agy.core;

import android.app.Service;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import com.agy.runtime.RuntimeManager;

import java.io.File;
import java.util.concurrent.TimeUnit;

/**
 * Foreground host for the patched core (language_server). Holds a wake lock,
 * streams the process log to files/logs/core.log, and publishes serverUrl once
 * ready.
 */
public final class CoreServerService extends Service {

    private static final String TAG = "CoreServer";

    private RuntimeManager runtime;
    private WakeLockHolder wakeLock;
    private OpenUrlWatcher openUrlWatcher;
    private CoreEventWatcher coreEventWatcher;
    private CoreProcessSupervisor supervisor;
    private com.agy.log.LogRingBuffer logBuffer;
    private com.agy.gateway.SystemGatewayServer gatewayServer;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean destroyed;

    @Override
    public void onCreate() {
        super.onCreate();
        runtime = new RuntimeManager(this);
        logBuffer = new com.agy.log.LogRingBuffer();
        gatewayServer = new com.agy.gateway.SystemGatewayServer(this, logBuffer, com.agy.BuildConfig.GATEWAY_PORT);
        gatewayServer.start();

        Log.i(TAG, "state paths: HOME=" + getFilesDir().getAbsolutePath()
                + " appData=" + runtime.getAppDataDir().getAbsolutePath()
                + " projects=" + runtime.getProjectsDir().getAbsolutePath()
                + " runtime=" + runtime.getRuntimeDir().getAbsolutePath());
        CoreRuntimeState.httpsPort = runtime.getHttpsPort();
        CoreRuntimeState.csrfToken = runtime.getCsrfToken();
        CoreRuntimeState.restarting = false;
        CoreRuntimeState.lastError = null;
        CoreRuntimeState.serverUrl = null;

        ForegroundNotification.start(this);
        wakeLock = new WakeLockHolder();
        wakeLock.acquire(this);

        openUrlWatcher = new OpenUrlWatcher(this);
        openUrlWatcher.start();

        coreEventWatcher = new CoreEventWatcher(this);

        supervisor = new CoreProcessSupervisor(this, runtime, openUrlWatcher, coreEventWatcher, logBuffer,
                this::onSupervisorTerminated);
        supervisor.start();

        startBackgroundDaemon();
        nudgeShizukuIfStopped();
        try {
            ProactiveAlarmReceiver.restorePersistedAlarms(this);
        } catch (Throwable ignored) {
        }
    }

    /**
     * Best-effort belt-and-suspenders Shizuku auto-start nudge after boot/service start.
     * Checks if rish is already reachable; if not and Shizuku is installed, broadcasts the
     * documented moe.shizuku.privileged.api.START intent (supported by thedjchi/Shizuku
     * v13.7.0+ with WRITE_SECURE_SETTINGS) so Shizuku starts automatically once Wi-Fi is up.
     */
    private void nudgeShizukuIfStopped() {
        new Thread(() -> {
            try {
                Thread.sleep(8000);
                if (destroyed) {
                    return;
                }
                try {
                    getPackageManager().getPackageInfo("moe.shizuku.privileged.api", 0);
                } catch (Exception notInstalled) {
                    return;
                }
                File filesDir = getFilesDir();
                File prefix = new File(filesDir, "usr");
                File rishBin = new File(prefix, "bin/rish");
                if (rishBin.isFile()) {
                    ProcessBuilder pb = new ProcessBuilder(
                            "/system/bin/sh",
                            rishBin.getAbsolutePath(),
                            "-c",
                            "echo ok");
                    pb.directory(filesDir);
                    pb.redirectErrorStream(true);
                    pb.environment().put("PREFIX", prefix.getAbsolutePath());
                    pb.environment().put("RISH_APPLICATION_ID", getPackageName());
                    pb.environment().put("AGY_APPLICATION_ID", getPackageName());
                    Process p = pb.start();
                    boolean finished = p.waitFor(5, TimeUnit.SECONDS);
                    if (finished && p.exitValue() == 0) {
                        return;
                    }
                    if (!finished) {
                        p.destroyForcibly();
                    }
                }
                if (destroyed) {
                    return;
                }
                Log.i(TAG, "Shizuku not running; broadcasting moe.shizuku.privileged.api.START");
                Intent startIntent = new Intent("moe.shizuku.privileged.api.START");
                startIntent.setPackage("moe.shizuku.privileged.api");
                sendBroadcast(startIntent);
            } catch (Throwable t) {
                Log.w(TAG, "Shizuku auto-start nudge skipped: " + t.getMessage());
            }
        }, "ShizukuBootNudge").start();
    }

    private void startBackgroundDaemon() {
        new Thread(() -> {
            try {
                // Give runtime environment a brief moment to stabilize
                Thread.sleep(1500);
                if (destroyed) {
                    return;
                }
                File filesDir = getFilesDir();
                File prefix = new File(filesDir, "usr");
                com.agy.runtime.ShellBridgeInstaller.repairPluginLaunchers(prefix, filesDir);
                File pythonBin = new File(prefix, "bin/python3");
                File daemonScript = new File(prefix, "bin/agy-daemon");
                if (pythonBin.canExecute() && daemonScript.isFile()) {
                    Log.i(TAG, "Starting autonomous background daemon via Bionic python3...");
                    ProcessBuilder pb = new ProcessBuilder(
                            pythonBin.getAbsolutePath(),
                            daemonScript.getAbsolutePath(),
                            "start");
                    pb.directory(filesDir);
                    configureBionicDaemonEnv(pb, filesDir, prefix);
                    pb.start();
                }
            } catch (Exception e) {
                Log.w(TAG, "Failed to start agy-daemon: " + e.getMessage());
            }
        }, "AgyDaemonStarter").start();
    }

    private void stopBackgroundDaemon() {
        try {
            File filesDir = getFilesDir();
            File prefix = new File(filesDir, "usr");
            File pythonBin = new File(prefix, "bin/python3");
            File daemonScript = new File(prefix, "bin/agy-daemon");
            if (pythonBin.canExecute() && daemonScript.isFile()) {
                Log.i(TAG, "Stopping autonomous background daemon...");
                ProcessBuilder pb = new ProcessBuilder(
                        pythonBin.getAbsolutePath(),
                        daemonScript.getAbsolutePath(),
                        "stop");
                pb.directory(filesDir);
                configureBionicDaemonEnv(pb, filesDir, prefix);
                Process p = pb.start();
                if (!p.waitFor(1500, TimeUnit.MILLISECONDS)) {
                    Log.w(TAG, "agy-daemon stop timed out after 1500ms; destroying forcibly");
                    p.destroyForcibly();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to stop agy-daemon: " + e.getMessage());
        }
    }

    private void configureBionicDaemonEnv(ProcessBuilder pb, File filesDir, File prefix) {
        java.util.Map<String, String> env = pb.environment();
        env.put("HOME", filesDir.getAbsolutePath());
        env.put("PREFIX", prefix.getAbsolutePath());
        env.put("AGY_APPLICATION_ID", getPackageName());
        env.put("LD_LIBRARY_PATH", new File(prefix, "lib").getAbsolutePath());
        env.put("PATH", new File(prefix, "bin").getAbsolutePath()
                + ":" + new File(filesDir, "runtime/bin").getAbsolutePath()
                + ":/system/bin");
        env.put("SSL_CERT_FILE", new File(prefix, "etc/tls/cert.pem").getAbsolutePath());
        env.put("OPENSSL_CONF", new File(prefix, "etc/tls/openssl.cnf").getAbsolutePath());
    }

    private void onSupervisorTerminated() {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (destroyed) {
                    return;
                }
                CoreRuntimeState.serverUrl = null;
                CoreRuntimeState.restarting = false;
                CoreProcessSupervisor.clearCoreStateFile(getFilesDir());
                if (CoreRuntimeState.lastError == null) {
                    CoreRuntimeState.lastError = "core supervisor stopped unexpectedly";
                }
                if (wakeLock != null) {
                    wakeLock.release();
                }
                if (runtime != null) {
                    runtime.stopNetworkMonitor();
                }
                if (openUrlWatcher != null) {
                    openUrlWatcher.stop();
                }
                ForegroundNotification.update(CoreServerService.this,
                        "Core stopped — open app to retry");
            }
        });
    }

    @Override
    public void onDestroy() {
        stopBackgroundDaemon();
        if (gatewayServer != null) {
            gatewayServer.stop();
        }
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        // Intentional stop: the watchdog must not treat the exit as a crash.
        if (supervisor != null) {
            supervisor.stop();
        }
        if (openUrlWatcher != null) {
            openUrlWatcher.stop();
        }
        if (wakeLock != null) {
            wakeLock.release();
        }
        if (runtime != null) {
            runtime.stopNetworkMonitor();
        }
        CoreRuntimeState.serverUrl = null;
        CoreRuntimeState.lastError = null;
        CoreRuntimeState.restarting = false;
        CoreProcessSupervisor.clearCoreStateFile(getFilesDir());
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
