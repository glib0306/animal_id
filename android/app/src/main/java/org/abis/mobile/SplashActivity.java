package org.abis.mobile;

import android.animation.ObjectAnimator;
import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.widget.ProgressBar;

/**
 * Launch screen with the ABIS splash artwork. The bar shows the real time left on this screen
 * (about 1.5 s); then the login screen, which skips to the dashboard when a sign-in is saved.
 */
public class SplashActivity extends Activity {
    private static final long SHOW_MS = 1500;
    private final Handler handler = new Handler();

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Opened again from the launcher while the app is running: just bring it back.
        if (!isTaskRoot() && getIntent() != null && Intent.ACTION_MAIN.equals(getIntent().getAction())) {
            finish();
            return;
        }
        setContentView(R.layout.activity_splash);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        ProgressBar bar = findViewById(R.id.splash_bar);
        ObjectAnimator.ofInt(bar, "progress", 0, 1000).setDuration(SHOW_MS).start();
        handler.postDelayed(this::next, SHOW_MS);
    }

    private void next() {
        if (isFinishing()) return;
        // LoginActivity goes straight on to the dashboard when a sign-in is saved (and handles a forced password change).
        startActivity(new Intent(this, LoginActivity.class));
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
        finish();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
