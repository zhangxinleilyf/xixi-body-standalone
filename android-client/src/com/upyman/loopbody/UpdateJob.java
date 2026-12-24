package com.upyman.loopbody;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;

/** Daily, reboot-persistent background update; Android schedules actual execution. */
public final class UpdateJob extends JobService {
    private static final int JOB_ID = 14003;
    private Thread worker;
    static void schedule(Context context) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null || scheduler.getPendingJob(JOB_ID) != null) return;
        scheduler.schedule(new JobInfo.Builder(JOB_ID,new ComponentName(context,UpdateJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(24L*60*60*1000)
            .setPersisted(true).build());
    }
    @Override public boolean onStartJob(JobParameters params) {
        worker = new Thread(() -> {
            UpdateManager.check(getApplicationContext(),false,Build.VERSION.SDK_INT >= 28 ? params.getNetwork() : null);
            if (!Thread.currentThread().isInterrupted()) jobFinished(params,false);
        },"loopbody-update");
        worker.start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) {
        Thread thread = worker; worker = null;
        if (thread != null) thread.interrupt();
        return true;
    }
}
